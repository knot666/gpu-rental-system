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
const workerRole = runtimeRole + '_worker';
const password = 'DailyTest-' + randomBytes(16).toString('hex');
const origin = 'http://localhost:5173';
const hashPassword = promisify(scrypt);
const dimensions = { gpu: 1, cpu: 1, memoryGiB: 1, storageGiB: 1 };

let maintenance, pool, runtime, workerConnectionString, app, base, admin;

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
  return { id, email, ...session };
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
  await pool.query("CREATE ROLE " + workerRole + " LOGIN PASSWORD '" + secret + "'");
  await pool.query('GRANT gridline_rental_worker TO ' + workerRole);
  url.username = workerRole;
  url.password = secret;
  workerConnectionString = url.href;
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
    await maintenance.query('DROP ROLE IF EXISTS ' + runtimeRole + ', ' + workerRole);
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
  assert.equal((await call(path + '/' + rid + '/end', student, { reason:'shutdown' })).status, 409);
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
  const stillSelectable = (await quote(student, 's01', 1)).body;
  assert.notEqual(stillSelectable.templateVersionId, previousTemplate.templateVersionId);
  assert.equal((await pool.query('SELECT version FROM rental_template_versions WHERE id=$1',[previousTemplate.templateVersionId])).rows[0].version,1);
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
  assert.equal(due.rows.some(row => row.id===rentalId), true);
});

async function shiftDailyOrder(rentalId, offset) {
  const fixture = await pool.connect();
  try {
    await fixture.query('BEGIN');
    await fixture.query('ALTER TABLE hourly_rentals DISABLE TRIGGER rental_day_terms_no_update');
    await fixture.query('ALTER TABLE rental_day_blocks DISABLE TRIGGER rental_day_blocks_immutable');
    await fixture.query('ALTER TABLE rental_day_recognition_entries DISABLE TRIGGER rental_day_recognition_immutable');
    await fixture.query('ALTER TABLE wallet_transactions DISABLE TRIGGER wallet_transactions_immutable');
    await fixture.query('ALTER TABLE wallet_audit DISABLE TRIGGER wallet_audit_immutable');
    await fixture.query(`UPDATE hourly_rentals SET starts_at=starts_at+$2::interval,
      scheduled_end_at=scheduled_end_at+$2::interval, paid_through=paid_through+$2::interval,
      accounted_through=accounted_through+$2::interval WHERE id=$1`, [rentalId,offset]);
    await fixture.query(`UPDATE rental_day_blocks SET starts_at=starts_at+$2::interval,
      ends_at=ends_at+$2::interval WHERE rental_id=$1`, [rentalId,offset]);
    await fixture.query(`UPDATE rental_day_recognition_entries SET occurred_at=occurred_at+$2::interval
      WHERE rental_id=$1`, [rentalId,offset]);
    await fixture.query('ALTER TABLE hourly_rentals ENABLE TRIGGER rental_day_terms_no_update');
    await fixture.query(`UPDATE wallet_transactions SET occurred_at=occurred_at+$2::interval
      WHERE rental_id=$1 AND kind='daily_prepay'`,[rentalId,offset]);
    await fixture.query(`UPDATE wallet_audit a SET occurred_at=t.occurred_at FROM wallet_transactions t
      WHERE a.transaction_id=t.id AND t.rental_id=$1 AND t.kind='daily_prepay'`,[rentalId]);
    await fixture.query('ALTER TABLE wallet_transactions ENABLE TRIGGER wallet_transactions_immutable');
    await fixture.query('ALTER TABLE wallet_audit ENABLE TRIGGER wallet_audit_immutable');
    await fixture.query('ALTER TABLE rental_day_blocks ENABLE TRIGGER rental_day_blocks_immutable');
    await fixture.query('ALTER TABLE rental_day_recognition_entries ENABLE TRIGGER rental_day_recognition_immutable');
    await fixture.query('COMMIT');
  } finally { await fixture.query('ROLLBACK'); fixture.release(); }
}

async function createDaily(student, days, serverId='s03', spec=dimensions) {
  const { body } = await quote(student, serverId, days, spec);
  const order = await call(path, student, body);
  assert.equal(order.status, 201, JSON.stringify(order.body));
  return order.body;
}

async function frozenAmounts(id) {
  return (await pool.query('SELECT amount_minor FROM rental_day_blocks WHERE rental_id=$1 ORDER BY day_index', [id]))
    .rows.map(row => BigInt(row.amount_minor));
}

async function settlementState(id) {
  const { rows: [state] } = await pool.query(`SELECT r.status,r.end_reason,r.ended_at,r.posted_minor,r.refunded_minor,
    i.run_state,i.data_state,i.retained_until,a.active, u.occupied_gpu, w.balance_minor,w.reserved_minor,
    c.gpu_occupied,c.cpu_occupied,c.memory_gib_occupied,c.storage_gib_occupied,
    (SELECT count(*)::int FROM rental_audit WHERE rental_id=r.id AND event='end') AS ends,
    (SELECT count(*)::int FROM wallet_transactions WHERE rental_id=r.id AND kind='daily_refund') AS refunds
    FROM hourly_rentals r JOIN rental_instances i ON i.id=r.instance_id JOIN rental_allocations a ON a.rental_id=r.id
    JOIN server_capacity c ON c.id=r.server_id JOIN student_gpu_usage u ON u.user_id=r.user_id
    JOIN wallet_accounts w ON w.user_id=r.user_id WHERE r.id=$1`, [id]);
  return state;
}

test('日租退租按冻结日块退款，冲突/重放只结算一次，失败时全部回滚',async () => {
  const student=await createAccount('student',10000000);
  const outsider=await createAccount('student',10000000);
  await pool.query("UPDATE server_capacity SET gpu_total=gpu_occupied+4 WHERE id='s03'");
  const order=await createDaily(student,3);
  const id=order.id, detail=path+'/'+id, key=randomUUID();
  const [first,second,third]=await frozenAmounts(id);
  await shiftDailyOrder(id,'-25 hours');
  const aging=await pool.query("SELECT rental_process_due($1) AS result",[id]);
  assert.equal(aging.rows[0].result.status,'active');
  const expectedPosted=(first+second).toString(), expectedRefund=third.toString();
  assert.equal((await call(detail+'/end-quote',outsider)).status,404);
  assert.equal((await call(detail+'/end-quote',admin)).status,403);
  assert.equal((await call(detail+'/end',outsider,{ reason:'terminate' })).status,404);
  const preview=await call(detail+'/end-quote',student);
  assert.equal(preview.status,200);
  assert.equal(preview.body.unstartedDays,1);
  assert.equal(preview.body.refundedMinor,expectedRefund);
  assert.equal(preview.body.postedMinor,expectedPosted);
  const before=await settlementState(id);

  await pool.query(`CREATE FUNCTION reject_test_refund() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'injected refund failure'; END $$;
    CREATE TRIGGER reject_test_refund BEFORE INSERT ON wallet_transactions FOR EACH ROW
    WHEN(NEW.kind='daily_refund') EXECUTE FUNCTION reject_test_refund()`);
  try {
    assert.equal((await call(detail+'/end',student,{ reason:'terminate' },key)).status,500);
    assert.deepEqual(await settlementState(id),before);
  } finally {
    await pool.query('DROP TRIGGER reject_test_refund ON wallet_transactions; DROP FUNCTION reject_test_refund()');
  }

  const results=await Promise.all([key,key,randomUUID()].map(operation=>call(detail+'/end',student,{ reason:'terminate' },operation)));
  for (const end of results) {
    assert.equal(end.status,201,JSON.stringify(end.body));
    assert.deepEqual(end.body,results[0].body);
  }
  assert.equal(results[0].body.reason,'terminate');
  assert.equal(results[0].body.refundedMinor,expectedRefund);
  assert.deepEqual((await call(path+'/end-result?key='+key,student)).body,results[0].body);
  assert.equal((await call(detail+'/end',student,{ reason:'shutdown' },key)).status,409);
  const ended=await settlementState(id);
  assert.equal(ended.ended_at.getTime()+360*3600000,ended.retained_until.getTime());
  assert.deepEqual(ended, {
    ...before, status:'ended',end_reason:'terminate',ended_at:ended.ended_at,posted_minor:expectedPosted,
    refunded_minor:expectedRefund,run_state:'stopped',data_state:'retained',retained_until:ended.retained_until,
    active:false,occupied_gpu:before.occupied_gpu-1,balance_minor:(BigInt(before.balance_minor)+third).toString(),
    gpu_occupied:before.gpu_occupied-1,cpu_occupied:before.cpu_occupied-1,memory_gib_occupied:before.memory_gib_occupied-1,
    ends:1,refunds:1,
  });
  const ledger=(await pool.query(`SELECT w.amount_minor AS wallet,p.amount_minor AS platform,i.result->>'platformAccount' AS bucket
    FROM wallet_transactions t JOIN wallet_entries w ON w.transaction_id=t.id AND w.side='wallet'
    JOIN wallet_entries p ON p.transaction_id=t.id AND p.side='platform'
    JOIN wallet_idempotency i ON i.transaction_id=t.id
    WHERE t.rental_id=$1 AND t.kind='daily_refund'`,[id])).rows;
  assert.deepEqual(ledger,[{ wallet:expectedRefund,platform:(-third).toString(),bucket:'deferred' }]);
  const history=(await call('/wallet/me/records',student)).body.records;
  assert.equal(history.filter(row=>row.kind==='daily_refund' && row.rentalId===id).length,1);
  assert.equal((await call(detail,student)).body.refundedMinor,expectedRefund);
});

test('退租恰逢第二日开始时退第二日及之后，Worker 重复也不认列已退日块', async () => {
  const student=await createAccount('student',10000000);
  const order=await createDaily(student,3);
  const [first,second,third]=await frozenAmounts(order.id);
  const result=await pool.query(`SELECT rental_settle_day_locked(r,r.user_id,b.starts_at) AS receipt
    FROM hourly_rentals r JOIN rental_day_blocks b ON b.rental_id=r.id AND b.day_index=2 WHERE r.id=$1`,[order.id]);
  assert.equal(result.rows[0].receipt.postedMinor,first.toString());
  assert.equal(result.rows[0].receipt.refundedMinor,(second+third).toString());
  assert.equal((await pool.query('SELECT rental_process_due($1) AS receipt',[order.id])).rows[0].receipt.status,'ended');
  assert.equal((await settlementState(order.id)).refunds,1);
});

test('真实 Worker 到期结清已停用用户的全部日块，重复任务保持原截止和存储',async () => {
  const student=await createAccount('student',10000000);
  const order=await createDaily(student,3);
  const reminder=(await pool.query("SELECT target_at FROM notice_events WHERE object_id=$1 AND kind='daily_expiring'",[order.id])).rows;
  assert.equal(reminder.length,1);
  assert.equal(reminder[0].target_at.getTime(),new Date(order.scheduledEndAt).getTime());
  await shiftDailyOrder(order.id,'-73 hours');
  const cutoff=(await call(path+'/'+order.id,student)).body.scheduledEndAt;
  const before=await settlementState(order.id);
  await pool.query('UPDATE auth_users SET disabled_at=clock_timestamp() WHERE id=$1',[student.id]);
  assert.equal((await call(path+'/'+order.id+'/end',student,{ reason:'terminate' })).status,401);
  await assert.rejects(runtime.query('SELECT rental_lock_existing_quota_account($1)',[student.id]),/permission denied/);
  const { runRentalWorkerOnce }=await import('../apps/api/dist/worker/rental-worker.js');
  assert.equal((await runRentalWorkerOnce(workerConnectionString)).find(row=>row.id===order.id)?.status,'ended');
  assert.equal((await runRentalWorkerOnce(workerConnectionString)).some(row=>row.id===order.id),false);
  const ended=await settlementState(order.id);
  const notices=(await pool.query("SELECT target_at FROM notice_events WHERE object_id=$1 AND kind='daily_ended'",[order.id])).rows;
  assert.equal(notices.length,1);
  assert.equal(notices[0].target_at.getTime(),new Date(cutoff).getTime());
  assert.deepEqual(ended,{
    ...before,status:'ended',end_reason:'expired',ended_at:new Date(cutoff),posted_minor:order.prepaidMinor,
    run_state:'stopped',data_state:'retained',retained_until:new Date(Date.parse(cutoff)+360*3600000),
    active:false,occupied_gpu:before.occupied_gpu-1,gpu_occupied:before.gpu_occupied-1,
    cpu_occupied:before.cpu_occupied-1,memory_gib_occupied:before.memory_gib_occupied-1,ends:1,
  });
  await pool.query('UPDATE auth_users SET disabled_at=NULL WHERE id=$1',[student.id]);
  Object.assign(student,await login(student.email));
  const late=await call(path+'/'+order.id+'/end',student,{ reason:'terminate' });
  assert.equal(late.body.reason,'expired');
  assert.equal(late.body.endedAt,cutoff);
});

test('Worker 离线及旧业主撤角色时，售罄报价与新购仍可原子交接',async () => {
  const owner=await createAccount('student',10000000);
  const buyer=await createAccount('student',10000000);
  // 隔离测试库仅留一张可供新购 GPU，并把 CPU 和内存总量也压到同样边界。
  await pool.query(`UPDATE server_capacity SET gpu_total=gpu_occupied+1,cpu_total=cpu_occupied+1,
    memory_gib_total=memory_gib_occupied+1 WHERE id='s02'`);
  const due=await createDaily(owner,1,'s02');
  await shiftDailyOrder(due.id,'-25 hours');
  await pool.query("DELETE FROM auth_user_roles WHERE user_id=$1 AND role='student'",[owner.id]);
  const before=await settlementState(due.id);
  const { body,snapshot }=await quote(buyer,'s02',1);
  assert.deepEqual({gpu:snapshot.available.gpu,cpu:snapshot.available.cpu,memoryGiB:snapshot.available.memoryGiB},
    {gpu:1,cpu:1,memoryGiB:1});
  assert.equal((await quote(buyer,'s02',1,{ ...dimensions,storageGiB:snapshot.available.storageGiB+1 })).snapshot.available.storageGiB,
    snapshot.available.storageGiB);
  const key=randomUUID();
  const rejected=await call(path,buyer,{ ...body,storageGiB:snapshot.available.storageGiB+1 },key);
  assert.equal(rejected.status,409);
  assert.deepEqual(await settlementState(due.id),before);
  const bought=await call(path,buyer,body,key);
  assert.equal(bought.status,201,JSON.stringify(bought.body));
  const after=await settlementState(due.id);
  assert.equal(after.status,'ended');
  assert.equal(after.end_reason,'expired');
  assert.equal(after.refunds,0);
  assert.equal(after.gpu_occupied,before.gpu_occupied);
  assert.equal(after.storage_gib_occupied,before.storage_gib_occupied+1);
});
