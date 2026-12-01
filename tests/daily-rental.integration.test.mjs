import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID, scrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { setTimeout } from 'node:timers/promises';
import { URLSearchParams } from 'node:url';
import { after, before, test } from 'node:test';
import pg from 'pg';

const source = process.env.TEST_DATABASE_URL;
if (!source) throw new Error('日租测试需要隔离 PostgreSQL 18 TEST_DATABASE_URL');
const input = new URL(source);
assert.match(input.pathname, /^\/[a-z0-9_]+_test$/);
const dbName = 'gridline_daily_' + randomBytes(6).toString('hex') + '_test';
const runtimeRole = 'gridline_daily_' + randomBytes(6).toString('hex');
const password = 'DailyTest-' + randomBytes(16).toString('hex');
const origin = 'http://localhost:5173';
const hashPassword = promisify(scrypt);
const dimensions = { gpu: 1, cpu: 1, memoryGiB: 1, storageGiB: 1 };

let maintenance, pool, runtime, app, base, admin;

async function login(email) {
  const csrf = await fetch(base + '/api/v1/auth/csrf');
  const response = await fetch(base + '/api/v1/auth/login', {
    method: 'POST',
    headers: {
      Cookie: csrf.headers.getSetCookie()[0].split(';')[0], Origin: origin,
      'X-CSRF-Token': (await csrf.json()).csrfToken, 'Content-Type': 'application/json',
    },
    body: JSON.stringify({ email, password }),
  });
  const identity = await response.json();
  assert.equal(response.status, 201, JSON.stringify(identity));
  return { csrf: identity.csrfToken, cookie: response.headers.getSetCookie()[0].split(';')[0] };
}

async function call(path, account, body, key = randomUUID()) {
  const response = await fetch(base + '/api/v1' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Cookie: account.cookie, Origin: origin, 'X-CSRF-Token': account.csrf,
      'Content-Type': 'application/json', 'Idempotency-Key': key,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

async function createAccount(role, balance = 0) {
  const id = randomUUID(), email = randomUUID() + '@example.test', salt = randomBytes(32);
  const digest = await hashPassword(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const encoded = ['scrypt', 16384, 8, 1, salt.toString('base64'), digest.toString('base64')].join('$');
  await pool.query('INSERT INTO auth_users(id,email,password_hash) VALUES($1,$2,$3)', [id, email, encoded]);
  await pool.query('INSERT INTO auth_user_roles(user_id,role) VALUES($1,$2)', [id, role]);
  const session = await login(email);
  if (balance > 0) {
    const grant = await call('/admin/wallet/grants', admin, {
      targetUserId: id, amountMinor: String(balance), reason: '日租专用隔离测试',
    });
    assert.equal(grant.status, 201, JSON.stringify(grant.body));
  }
  return { id, ...session };
}

before(async () => {
  const url = new URL(source);
  url.pathname = '/postgres';
  maintenance = new pg.Client({ connectionString: url.href });
  await maintenance.connect();
  await maintenance.query('CREATE DATABASE ' + dbName);
  url.pathname = '/' + dbName;
  pool = new pg.Pool({ connectionString: url.href });
  execFileSync(process.execPath, ['scripts/migrate.mjs'], { env: { ...process.env, MIGRATION_DATABASE_URL: url.href } });
  const secret = randomBytes(32).toString('hex');
  await pool.query("CREATE ROLE " + runtimeRole + " LOGIN PASSWORD '" + secret + "'");
  await pool.query('GRANT gridline_runtime TO ' + runtimeRole);
  url.username = runtimeRole;
  url.password = secret;
  runtime = new pg.Pool({ connectionString: url.href });
  process.env.DATABASE_URL = url.href;
  process.env.APP_ORIGIN = origin;
  process.env.SESSION_SECRET = randomBytes(48).toString('hex');
  process.env.ENABLE_INTERNAL_RENTAL = 'true';
  process.env.ENABLE_INTERNAL_DAILY_RENTAL = 'true';
  const { start } = await import('../apps/api/dist/main.js');
  app = await start(0);
  base = await app.getUrl();
  admin = await createAccount('admin');
});

after(async () => {
  await app?.close();
  await runtime?.end();
  await pool?.end();
  if (maintenance) {
    await maintenance.query('DROP DATABASE IF EXISTS ' + dbName + ' WITH (FORCE)');
    await maintenance.query('DROP ROLE IF EXISTS ' + runtimeRole);
    await maintenance.end();
  }
});

const path = '/student/rentals';
async function quote(account, serverId, days, spec = dimensions) {
  const query = new URLSearchParams({ ...spec, mode: 'day', days });
  const response = await call(path + '/quote/' + serverId + '?' + query, account);
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return {
    snapshot: response.body,
    body: { ...spec, mode: 'day', days, serverId, priceVersionId: response.body.priceVersionId,
      templateVersionId: response.body.templateVersionId },
  };
}

async function grantFixture(account, startsAt, expiresAt, client = pool) {
  const request = randomUUID();
  await client.query(`INSERT INTO quota_requests(id,user_id,extra_gpu,reason,status,created_at,decided_at,decided_by,decision_reason)
     VALUES($1,$2,1,'fixture','approved',$3,$3,$4,'fixture')`, [request, account.id, startsAt, admin.id]);
  await client.query('INSERT INTO quota_grants(request_id,user_id,extra_gpu,starts_at,expires_at) VALUES($1,$2,1,$3,$4)',
    [request, account.id, startsAt, expiresAt]);
  return request;
}

async function checkoutBlocked() {
  for (let i = 0; i < 50; i++) {
    const result = await pool.query(`SELECT 1 FROM pg_stat_activity
      WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'SELECT rental_purchase(%'`);
    if (result.rowCount) return;
    await setTimeout(20);
  }
  assert.fail('购买未在要求的数据库行锁等待');
}

test('两日按连续 24h 成交：日块价格和总预扣可对账，原键重放及实例入口不可改规格', async () => {
  const student = await createAccount('student', 10000000);
  await pool.query(`INSERT INTO catalog_price_versions(server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly)
    VALUES('s03',clock_timestamp(),6,10.0149,0,0,0)`);
  const { body, snapshot } = await quote(student, 's03', 2);
  assert.equal(snapshot.dailyMaxDays, 30);
  assert.equal(snapshot.dayCount, 2);
  assert.equal(snapshot.dayPrepaidMinor, '2003');
  assert.equal(snapshot.dayQuotaCovers, true);
  const key = randomUUID();
  const order = await call(path, student, body, key);
  assert.equal(order.status, 201, JSON.stringify(order.body));
  const rid = order.body.id;
  assert.equal(order.body.mode, 'day');
  assert.equal(order.body.prepaidMinor, '2003');
  assert.equal(Date.parse(order.body.scheduledEndAt) - Date.parse(order.body.startsAt), 48 * 60 * 60 * 1000);
  const blocks = (await pool.query(`SELECT day_index,amount_minor,price_version_id,starts_at,ends_at
    FROM rental_day_blocks WHERE rental_id=$1 ORDER BY day_index`, [rid])).rows;
  assert.deepEqual(blocks.map(row => row.price_version_id), [snapshot.priceVersionId, snapshot.priceVersionId]);
  assert.deepEqual(blocks.map(row => row.amount_minor), ['1001', '1002']);
  assert.deepEqual(blocks.map(row => row.ends_at - row.starts_at), [86400000, 86400000]);
  assert.equal(+blocks[1].starts_at, +blocks[0].ends_at);
  const ledger = (await pool.query(`SELECT t.amount_minor,w.amount_minor AS wallet,p.amount_minor AS platform,
    i.result->>'platformAccount' AS bucket FROM wallet_transactions t
    JOIN wallet_entries w ON w.transaction_id=t.id AND w.side='wallet'
    JOIN wallet_entries p ON p.transaction_id=t.id AND p.side='platform'
    JOIN wallet_idempotency i ON i.transaction_id=t.id
    WHERE t.rental_id=$1 AND t.kind='daily_prepay'`, [rid])).rows;
  assert.deepEqual(ledger, [{ amount_minor:'2003', wallet:'-2003', platform:'2003', bucket:'deferred' }]);
  const recognition = await pool.query('SELECT account,amount_minor FROM rental_day_recognition_entries WHERE rental_id=$1 ORDER BY account', [rid]);
  assert.deepEqual(recognition.rows, [{ account:'deferred',amount_minor:'-1001' }, { account:'revenue',amount_minor:'1001' }]);
  assert.deepEqual((await call(path, student, body, key)).body, order.body);
  assert.equal((await call(path, student, { ...body, days:3 }, key)).status, 409);
  assert.equal((await call(path, student, { ...body, mode:'hour' }, key)).status, 409);
  assert.deepEqual((await call(path + '/purchase-result?key=' + key, student)).body, order.body);
  const wallet = (await call('/wallet/me', student)).body;
  assert.equal(wallet.balanceMinor, '9997997');
  assert.equal(wallet.reservedMinor, '0');
  const history = (await call('/wallet/me/records', student)).body.records;
  assert.equal(history.filter(row => row.rentalId === rid && row.kind === 'daily_prepay').length, 1);
  const detail = (await call(path + '/' + rid, student)).body;
  assert.equal(detail.scheduledEndAt, order.body.scheduledEndAt);
  assert.equal(detail.dayCount, 2);
  assert.equal((await call(path + '/' + rid + '/end', student, { reason:'terminate' })).status, 409);
  await assert.rejects(pool.query('UPDATE hourly_rentals SET gpu=2 WHERE id=$1', [rid]), /日租成交日块及四维规格不可改写/);
  await assert.rejects(pool.query('UPDATE rental_day_blocks SET amount_minor=0 WHERE rental_id=$1', [rid]));
  await assert.rejects(runtime.query('SELECT * FROM rental_day_blocks'), /permission denied/);
  assert.equal((await call(path + '/' + rid, student)).body.status, 'active');
});

test('日租半开区间拒绝途中增额失效；月末日块按秒，截止点本身不占配额', async () => {
  const student = await createAccount('student', 10000000);
  const now = Date.now();
  await grantFixture(student, new Date(now - 86400000), new Date(now + 12 * 3600000));
  const { body, snapshot } = await quote(student, 's01', 2, { ...dimensions, gpu:3 });
  assert.equal(snapshot.availableGpu, 3);
  assert.equal(snapshot.dayQuotaCovers, false);
  const capacity = await pool.query("SELECT gpu_occupied,cpu_occupied,memory_gib_occupied,storage_gib_occupied FROM server_capacity WHERE id='s01'");
  assert.equal((await call(path, student, body)).body.code, 'GPU_QUOTA_EXCEEDED');
  assert.deepEqual((await pool.query("SELECT gpu_occupied,cpu_occupied,memory_gib_occupied,storage_gib_occupied FROM server_capacity WHERE id='s01'")).rows, capacity.rows);
  assert.equal((await call('/wallet/me', student)).body.balanceMinor, '10000000');
  assert.deepEqual((await call(path, student)).body.rentals, []);

  const fixture = await createAccount('student');
  const start = '2027-01-31 23:59:00+08';
  const stop = '2027-02-02 23:59:00+08';
  await grantFixture(fixture, start, stop);
  const boundary = await pool.query(`SELECT rental_day_quota_covers($1,3,$2,$3) AS exact,
    rental_day_quota_covers($1,3,$2,$3::timestamptz+interval '1 microsecond') AS late,
    $2::timestamptz+2*interval '86400 seconds'=$3::timestamptz AS fixed_day`, [fixture.id, start, stop]);
  assert.deepEqual(boundary.rows[0], { exact:true, late:false, fixed_day:true });
});

test('价格与配额变化在锁后重验，报价失败不留下部分扣款和容量', async () => {
  const student = await createAccount('student', 10000000);
  const now = Date.now();
  const grant = await grantFixture(student, new Date(now - 86400000), new Date(now + 5 * 86400000));
  const spec = { ...dimensions, gpu:3 };
  const { body } = await quote(student, 's01', 2, spec);
  const lock = await pool.connect();
  let buy;
  try {
    await lock.query('BEGIN');
    await lock.query('SELECT quota_lock_account($1)', [student.id]);
    await lock.query("UPDATE quota_grants SET expires_at=clock_timestamp()+interval '4 hours' WHERE request_id=$1", [grant]);
    buy = call(path, student, body);
    await checkoutBlocked();
    await lock.query('COMMIT');
  } finally { await lock.query('ROLLBACK'); lock.release(); }
  assert.equal((await buy).body.code, 'GPU_QUOTA_EXCEEDED');
  const terms = (await quote(student, 's01', 1)).body;
  const parent = await pool.connect();
  try {
    await parent.query('BEGIN');
    await parent.query("SELECT 1 FROM server_capacity WHERE id='s01' FOR UPDATE");
    await parent.query(`INSERT INTO catalog_price_versions(server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly)
      VALUES('s01',clock_timestamp(),8,39,0,0,0)`);
    buy = call(path, student, terms);
    await checkoutBlocked();
    await parent.query('COMMIT');
  } finally { await parent.query('ROLLBACK'); parent.release(); }
  assert.equal((await buy).body.code, 'RESELECT_REQUIRED');
  const previousTemplate = (await quote(student, 's01', 1)).body;
  await pool.query(`INSERT INTO rental_template_versions(code,version,title)
    VALUES('gridline-ubuntu',2,'Ubuntu test fixture')`);
  const staleTemplate = await call(path, student, previousTemplate);
  assert.equal(staleTemplate.status, 409);
  assert.equal(staleTemplate.body.code, 'RESELECT_REQUIRED');
  assert.match(staleTemplate.body.message, /报价模板版本已变化/);
  assert.equal((await call('/wallet/me', student)).body.balanceMinor, '10000000');
  assert.deepEqual((await call(path, student)).body.rentals, []);
});

test('天数上限与余额失败原子；购买入口必须单独启用', async () => {
  const student = await createAccount('student');
  const { body } = await quote(student, 's01', 1);
  process.env.ENABLE_INTERNAL_DAILY_RENTAL = 'false';
  try { assert.equal((await call(path, student, body)).status, 403); }
  finally { process.env.ENABLE_INTERNAL_DAILY_RENTAL = 'true'; }
  await pool.query("UPDATE server_capacity SET daily_rental_max_days=2 WHERE id='s01'");
  assert.equal((await call(path, student, { ...body, days:0 })).status, 400);
  assert.equal((await call(path, student, { ...body, days:3 })).status, 409);
  const insufficient = await call(path, student, body);
  assert.equal(insufficient.status, 409);
  assert.match(insufficient.body.message, /余额不足/);
  assert.deepEqual((await call(path, student)).body.rentals, []);
  assert.equal((await call('/wallet/me', student)).body.balanceMinor, '0');
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM wallet_transactions WHERE target_user_id=$1', [student.id])).rows[0].count, 0);
});

test('日租与小时并发抢最后一张卡，只允许一个有效订单', async () => {
  const student = await createAccount('student', 10000000);
  const other = await createAccount('student', 10000000);
  await pool.query("UPDATE server_capacity SET gpu_total=gpu_occupied+1 WHERE id='s01'");
  const { body } = await quote(student, 's01', 1);
  const hourly = { ...body, mode:'hour' };
  delete hourly.days;
  const attempts = await Promise.all(Array.from({length:100}, (_, i) => i % 2 === 0
    ? call(path, student, body) : call(path, other, hourly)));
  assert.equal(attempts.filter(result => result.status === 201).length, 1, JSON.stringify(attempts.find(result => result.status >= 500)));
  assert.equal(attempts.filter(result => result.status === 409).length, 99);
  const state = await pool.query("SELECT gpu_total,gpu_occupied FROM server_capacity WHERE id='s01'");
  assert.equal(state.rows[0].gpu_total, state.rows[0].gpu_occupied);
});


async function rentalRuntimeSnapshot(rentalId) {
  const { rows } = await pool.query(`
    SELECT r.id,r.status,r.entitlement_version,r.scheduled_end_at,r.daily_price,r.day_count,r.prepaid_minor,
      i.run_state,i.runtime_version,i.data_state,i.data_version,
      a.active,a.gpu,a.cpu,a.memory_gib,a.storage_gib,
      s.gpu_occupied,s.cpu_occupied,s.memory_gib_occupied,s.storage_gib_occupied,
      w.balance_minor,w.reserved_minor,rental_booked_gpu(r.user_id,clock_timestamp()) AS quota_occupied,
      (SELECT count(*) FROM wallet_transactions WHERE rental_id=r.id) AS transaction_count,
      (SELECT count(*) FROM rental_day_recognition_entries WHERE rental_id=r.id) AS recognition_count
    FROM hourly_rentals r JOIN rental_instances i ON i.id=r.instance_id
    JOIN rental_allocations a ON a.rental_id=r.id JOIN server_capacity s ON s.id=r.server_id
    JOIN wallet_accounts w ON w.user_id=r.user_id WHERE r.id=$1`, [rentalId]);
  const { run_state, runtime_version, ...invariants } = rows[0];
  return { runState:run_state, runtimeVersion:runtime_version, invariants };
}

test('日租三态切换、幂等和旧版本并发，不改变占用、配额、账务或截止', async () => {
  const student = await createAccount('student', 10000000);
  const purchase = await call(path, student, (await quote(student, 's03', 2)).body);
  assert.equal(purchase.status, 201, JSON.stringify(purchase.body));
  const rentalId = purchase.body.id;
  const resource = path + '/' + rentalId;
  const start = await rentalRuntimeSnapshot(rentalId);
  assert.equal(start.runState, 'gpu_running');
  assert.equal(start.runtimeVersion, '1');

  const firstKey = randomUUID();
  const firstBody = { runState:'cpu_running', runtimeVersion:'1' };
  const results = await Promise.all([
    call(resource + '/runtime', student, firstBody, firstKey),
    call(resource + '/runtime', student, firstBody, firstKey),
  ]);
  assert.equal(results[0].status, 201);
  assert.deepEqual(results[1], results[0]);
  assert.equal(results[0].body.runState, 'cpu_running');
  assert.equal((await call(resource, student)).body.runtimeVersion, '2');
  assert.equal((await call(resource + '/runtime', student, { ...firstBody, runState:'stopped' }, firstKey)).body.code, 'IDEMPOTENCY_CONFLICT');
  assert.equal((await call(resource + '/runtime', student, { ...firstBody, runState:'stopped' })).status, 409);
  assert.deepEqual((await rentalRuntimeSnapshot(rentalId)).invariants, start.invariants);

  const stopped = await call(resource + '/runtime', student, { runState:'stopped', runtimeVersion:'2' });
  assert.equal(stopped.status, 201);
  assert.equal(stopped.body.runState, 'stopped');
  assert.match(stopped.body.scheduledEndAt, /T/);
  assert.deepEqual((await rentalRuntimeSnapshot(rentalId)).invariants, start.invariants);

  const next = await Promise.all([
    call(resource + '/runtime', student, { runState:'gpu_running', runtimeVersion:'3' }),
    call(resource + '/runtime', student, { runState:'cpu_running', runtimeVersion:'3' }),
  ]);
  assert.deepEqual(next.map(response => response.status).sort(), [201,409]);
  const actual = (await call(resource, student)).body;
  if (actual.runState === 'cpu_running') {
    assert.equal((await call(resource + '/runtime', student, { runState:'gpu_running', runtimeVersion:'4' })).status, 201);
  }
  const final = await rentalRuntimeSnapshot(rentalId);
  assert.equal(final.runState, 'gpu_running');
  assert.deepEqual(final.invariants, start.invariants);
  assert.deepEqual((await call(resource + '/runtime', student, firstBody, firstKey)).body, results[0].body);
  const events = await pool.query("SELECT detail FROM rental_audit WHERE event='runtime_switch' AND rental_id=$1 ORDER BY occurred_at", [rentalId]);
  assert.deepEqual(events.rows.map(row => row.detail.runtimeVersion),
    actual.runState === 'gpu_running' ? ['2','3','4'] : ['2','3','4','5']);
});

test('日租切换只允许有效本人订单，锁等待跨截止拒绝，空闲日租不会进入小时处理', async () => {
  const student = await createAccount('student', 10000000);
  const outsider = await createAccount('student', 10000000);
  await pool.query("UPDATE server_capacity SET gpu_total=greatest(gpu_total,gpu_occupied+2) WHERE id='s03'");
  const terms = (await quote(student, 's03', 1)).body;
  const purchased = await call(path, student, terms);
  assert.equal(purchased.status, 201, JSON.stringify(purchased.body));
  const rentalId = purchased.body.id;
  const body = { runState:'cpu_running', runtimeVersion:'1' };
  const resource = path + '/' + rentalId + '/runtime';
  assert.equal((await call(resource, outsider, body)).status, 404);
  assert.equal((await call(resource, admin, body)).status, 403);
  assert.equal((await call(resource, student, { ...body, runtimeVersion:'9223372036854775808' })).status, 400);
  assert.equal((await call(resource, student, { ...body, runState:'invalid' })).status, 400);
  process.env.ENABLE_INTERNAL_DAILY_RENTAL = 'false';
  try { assert.equal((await call(resource, student, body)).status, 403); }
  finally { process.env.ENABLE_INTERNAL_DAILY_RENTAL = 'true'; }
  await assert.rejects(runtime.query('SELECT * FROM rental_runtime_operations'), /permission denied/);
  await assert.rejects(runtime.query("UPDATE rental_instances SET run_state='stopped' WHERE user_id=$1", [student.id]), /permission denied/);

  const spec = { ...terms };
  delete spec.days;
  const hour = await call(path, outsider, { ...spec, mode:'hour' });
  assert.equal(hour.status, 201, JSON.stringify(hour.body));
  const hourSwitch = await call(path + '/' + hour.body.id + '/runtime', outsider, body);
  assert.equal(hourSwitch.status, 409);
  assert.match(hourSwitch.body.message, /仅日租/);

  // 调整测试订单的时间，不改变应用时钟或生产数据。测试截止点附近的真实锁等待。
  const fixture = await pool.connect();
  try {
    await fixture.query('BEGIN');
    await fixture.query('ALTER TABLE hourly_rentals DISABLE TRIGGER rental_day_terms_no_update');
    await fixture.query(`WITH cutoff AS (SELECT clock_timestamp() + interval '3 seconds' AS at)
      UPDATE hourly_rentals r SET starts_at=cutoff.at-interval '24 hours', scheduled_end_at=cutoff.at,
        paid_through=cutoff.at, accounted_through=cutoff.at-interval '24 hours'
      FROM cutoff WHERE r.id=$1`, [rentalId]);
    await fixture.query('ALTER TABLE hourly_rentals ENABLE TRIGGER rental_day_terms_no_update');
    await fixture.query('COMMIT');
  } finally { await fixture.query('ROLLBACK'); fixture.release(); }
  const original = await rentalRuntimeSnapshot(rentalId);
  const { rows: [aged] } = await pool.query(`SELECT starts_at < clock_timestamp()-interval '5 hours' AS long_running,
    scheduled_end_at > clock_timestamp() AS in_term FROM hourly_rentals WHERE id=$1`, [rentalId]);
  assert.deepEqual(aged, {long_running:true,in_term:true});
  const dailyClaims = await pool.query('SELECT id FROM rental_due_ids(100)');
  assert.equal(dailyClaims.rows.some(row => row.id===rentalId), false);
  const lock = await pool.connect();
  let switching;
  try {
    await lock.query('BEGIN');
    await lock.query('SELECT quota_lock_account($1)', [student.id]);
    switching = call(resource, student, body);
    let blocked = false;
    for (let i=0; i<75 && !blocked; i++) {
      blocked = (await pool.query(`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
        AND wait_event_type='Lock' AND query LIKE 'SELECT rental_switch_runtime(%'`)).rowCount > 0;
      if (!blocked) await setTimeout(20);
    }
    assert.equal(blocked, true);
    await lock.query(`SELECT pg_sleep(greatest(extract(epoch FROM scheduled_end_at-clock_timestamp()),0)::double precision+0.03)
      FROM hourly_rentals WHERE id=$1`, [rentalId]);
    await lock.query('COMMIT');
  } finally { await lock.query('ROLLBACK'); lock.release(); }
  const expired = await switching;
  assert.equal(expired.status, 409);
  assert.match(expired.body.message, /不在有效日租期/);
  assert.equal((await rentalRuntimeSnapshot(rentalId)).runState, original.runState);
  assert.equal((await rentalRuntimeSnapshot(rentalId)).runtimeVersion, '1');
  assert.deepEqual((await call(resource, student, body)).body.code, 'RESELECT_REQUIRED');
  assert.deepEqual((await pool.query("SELECT count(*)::int AS count FROM rental_audit WHERE rental_id=$1 AND event='runtime_switch'", [rentalId])).rows, [{count:0}]);
  assert.equal((await pool.query('SELECT active FROM rental_allocations WHERE rental_id=$1', [rentalId])).rows[0].active, true);
  const due = await pool.query('SELECT id FROM rental_due_ids(100)');
  assert.equal(due.rows.some(row => row.id===rentalId), false);
});
