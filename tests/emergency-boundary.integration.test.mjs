import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID, scrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { URLSearchParams } from 'node:url';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const source = process.env.TEST_DATABASE_URL;
if (!source) throw new Error('无卡测试需要隔离 PostgreSQL 18 TEST_DATABASE_URL');
const input = new URL(source);
assert.match(input.pathname, /^\/[a-z0-9_]+_test$/);
const dbName = 'gridline_em_boundary_' + randomBytes(6).toString('hex') + '_test';
const runtimeRole = 'gridline_em_boundary_' + randomBytes(6).toString('hex');
const workerRole = runtimeRole + '_worker';
const password = 'BillingTest-' + randomBytes(16).toString('hex');
const origin = 'http://localhost:5173';
const hashPassword = promisify(scrypt);

let maintenance, pool, runtime, worker, app, base, admin;
const auditDirectory = mkdtempSync(join(tmpdir(), 'gridline-emergency-audit-'));
process.env.OPERATIONAL_AUDIT_DIR = auditDirectory;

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
      targetUserId: id, amountMinor: String(balance), reason: '账单专用隔离测试',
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
  worker = new pg.Pool({ connectionString: url.href });
  url.username = runtimeRole;
  url.password = secret;
  runtime = new pg.Pool({ connectionString: url.href });
  process.env.DATABASE_URL = url.href;
  process.env.APP_ORIGIN = origin;
  process.env.SESSION_SECRET = randomBytes(48).toString('hex');
  process.env.ENABLE_INTERNAL_RENTAL = 'true';
  process.env.ENABLE_INTERNAL_DAILY_RENTAL = 'true';
  process.env.ENABLE_INTERNAL_IMAGES = 'true';
  const { start } = await import('../apps/api/dist/main.js');
  app = await start(0);
  base = await app.getUrl();
  admin = await createAccount('admin');
  await pool.query('INSERT INTO auth_emergency_grants(user_id,granted_by) VALUES($1,$1)', [admin.id]);
});


const emergencyPath = '/admin/operations/rentals';
const reason = { category: 'platform_failure', reason: '隔离测试平台故障', evidence: 'TEST-INCIDENT-9-3', confirm: true };
async function buy(owner, mode = 'hour', server = 's01') {
  const spec = { mode, gpu: mode === 'none' ? 0 : 1, cpu: 1, memoryGiB: 1, storageGiB: 2, ...(mode === 'day' ? { days: 3 } : {}) };
  const quote = await call('/student/rentals/quote/' + server + '?' + new URLSearchParams(spec), owner);
  assert.equal(quote.status, 200, JSON.stringify(quote.body));
  const result = await call('/student/rentals', owner, { ...spec, serverId: server,
    priceVersionId: quote.body.priceVersionId, templateVersionId: quote.body.templateVersionId });
  assert.equal(result.status, 201, JSON.stringify(result.body));
  return result.body;
}
async function end(order, actor = admin, body = reason, key) {
  return call(`${emergencyPath}/${order.id}/emergency-end`, actor, body, key);
}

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
    await fixture.query(`UPDATE wallet_transactions SET occurred_at=occurred_at+$2::interval
      WHERE rental_id=$1 AND kind='daily_prepay'`,[rentalId,offset]);
    await fixture.query(`UPDATE wallet_audit a SET occurred_at=t.occurred_at FROM wallet_transactions t
      WHERE a.transaction_id=t.id AND t.rental_id=$1 AND t.kind='daily_prepay'`,[rentalId]);
    // Validate the complete shifted order before changing trigger definitions.
    await fixture.query('SET CONSTRAINTS ALL IMMEDIATE');
    await fixture.query('ALTER TABLE hourly_rentals ENABLE TRIGGER rental_day_terms_no_update');
    await fixture.query('ALTER TABLE wallet_transactions ENABLE TRIGGER wallet_transactions_immutable');
    await fixture.query('ALTER TABLE wallet_audit ENABLE TRIGGER wallet_audit_immutable');
    await fixture.query('ALTER TABLE rental_day_blocks ENABLE TRIGGER rental_day_blocks_immutable');
    await fixture.query('ALTER TABLE rental_day_recognition_entries ENABLE TRIGGER rental_day_recognition_immutable');
    await fixture.query('COMMIT');
  } finally { await fixture.query('ROLLBACK'); fixture.release(); }
}

test('精确冻结日价.006、块分配[1,0,1]的第二块10%紧急退款为2分并实际投递', async () => {
  await pool.query(`INSERT INTO catalog_price_versions
    (server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly)
    VALUES('s01',clock_timestamp(),1,.006,0,0,0)`);
  const owner = await createAccount('student', 1000000);
  const order = await buy(owner, 'day');
  assert.deepEqual((await pool.query('SELECT amount_minor FROM rental_day_blocks WHERE rental_id=$1 ORDER BY day_index',
    [order.id])).rows.map(row => row.amount_minor), ['1', '0', '1']);
  await shiftDailyOrder(order.id, '-95040 seconds');
  assert.deepEqual((await pool.query('SELECT * FROM reconciliation_findings()')).rows, []);
  const ended = await end(order, admin, { ...reason, reason: '故'.repeat(500) });
  assert.equal(ended.status, 201, JSON.stringify(ended.body));
  assert.equal(ended.body.refundBreakdown.dayIndex, 2);
  assert.equal(ended.body.refundBreakdown.currentRefundMinor, '1');
  assert.equal(ended.body.refundBreakdown.futureRefundMinor, '1');
  assert.equal(ended.body.refundedMinor, '2');
  assert.equal(ended.body.postedMinor, '0');
  const detail = await call('/wallet/me/orders/' + order.id, owner);
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  assert.equal(detail.body.emergency.revenueRefundMinor, '1');
  assert.equal(detail.body.refundedMinor, '2');
  assert.equal(detail.body.chargedMinor, '0');
  assert.deepEqual((await pool.query('SELECT * FROM reconciliation_findings()')).rows, []);
  const noticeRole = 'gridline_em_notice_' + randomBytes(5).toString('hex');
  const secret = randomBytes(24).toString('hex');
  await pool.query(`CREATE ROLE ${noticeRole} LOGIN PASSWORD '${secret}'`);
  await pool.query('GRANT gridline_notice_worker TO ' + noticeRole);
  try {
    const url = new URL(process.env.DATABASE_URL);
    url.username = noticeRole; url.password = secret;
    const { runNoticeWorkerOnce } = await import('../apps/api/dist/worker/notice-worker.js');
    await runNoticeWorkerOnce(url.href);
    const delivered = (await pool.query(`SELECT i.id FROM notice_inbox i JOIN notice_events e ON e.id=i.event_id
      WHERE e.object_id=$1 AND e.kind='emergency_ended' AND e.recipient_id=$2`, [order.id, owner.id])).rows;
    assert.equal(delivered.length, 1);
    const inbox = await call('/student/notification-center', owner);
    assert.equal(inbox.status, 200, JSON.stringify(inbox.body));
    assert.ok(JSON.stringify(inbox.body).includes(order.id));
    await runNoticeWorkerOnce(url.href);
    assert.equal((await pool.query(`SELECT count(*)::int count FROM notice_inbox i JOIN notice_events e ON e.id=i.event_id
      WHERE e.object_id=$1 AND e.kind='emergency_ended'`, [order.id])).rows[0].count, 1);
  } finally { await pool.query('DROP ROLE ' + noticeRole); }
});

test('精确日块开始按未开始整块退款，前后微秒按冻结价格比例', async () => {
  const owner = await createAccount('student', 1000000);
  const order = await buy(owner, 'day');
  for (const [day, future] of [[1, '2'], [2, '1'], [3, '1']]) {
    const exact = (await pool.query(`SELECT rental_emergency_refund(r,b.starts_at) result
      FROM hourly_rentals r JOIN rental_day_blocks b ON b.rental_id=r.id WHERE r.id=$1 AND b.day_index=$2`,
    [order.id, day])).rows[0].result;
    assert.equal(exact.currentRefundMinor, '0');
    assert.equal(exact.futureRefundMinor, future);
    assert.equal(exact.totalRefundMinor, future);
  }
  const sides = (await pool.query(`SELECT
    rental_emergency_refund(r,b.starts_at-interval '1 microsecond') before,
    rental_emergency_refund(r,b.starts_at+interval '1 microsecond') after
    FROM hourly_rentals r JOIN rental_day_blocks b ON b.rental_id=r.id WHERE r.id=$1 AND b.day_index=2`,
  [order.id])).rows[0];
  assert.equal(sides.before.currentRefundMinor, '0');
  assert.equal(sides.before.futureRefundMinor, '1');
  assert.equal(sides.after.currentRefundMinor, '1');
  assert.equal(sides.after.futureRefundMinor, '1');
  assert.equal((await end(order)).status, 201);
});

test('等待服务器锁跨过固有到期，紧急结束重验时刻并由真实Worker按到期结算', async () => {
  const owner = await createAccount('student', 1000000);
  const order = await buy(owner, 'day');
  const offset = (await pool.query(`SELECT
    (clock_timestamp()+interval '2 seconds'-scheduled_end_at)::text value FROM hourly_rentals WHERE id=$1`,
  [order.id])).rows[0].value;
  await shiftDailyOrder(order.id, offset);
  const blocker = await pool.connect();
  let request;
  try {
    await blocker.query('BEGIN');
    await blocker.query("SELECT 1 FROM server_capacity WHERE id='s01' FOR UPDATE");
    request = end(order);
    let waiting = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      const blocked = await pool.query(`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
        AND query LIKE '%rental_emergency_end%' AND $1::int=ANY(pg_blocking_pids(pid))`, [blocker.processID]);
      if (blocked.rowCount) { waiting = true; break; }
      await delay(20);
    }
    assert.ok(waiting, 'Emergency command must actually be waiting before expiry');
    await delay(2200);
    await blocker.query('COMMIT');
    const denied = await request;
    assert.equal(denied.status, 409, JSON.stringify(denied.body));
    assert.equal(denied.body.code, 'STATE_CHANGED');
    assert.equal((await pool.query('SELECT count(*)::int count FROM rental_emergency_actions WHERE rental_id=$1',
      [order.id])).rows[0].count, 0);
    await pool.query('SELECT rental_process_due($1)', [order.id]);
    const final = (await pool.query(`SELECT status,end_reason,refunded_minor,
      ended_at=scheduled_end_at exact_end FROM hourly_rentals WHERE id=$1`, [order.id])).rows[0];
    assert.deepEqual(final, { status: 'ended', end_reason: 'expired', refunded_minor: '0', exact_end: true });
    assert.equal((await end(order)).status, 409);
    assert.deepEqual((await pool.query('SELECT * FROM reconciliation_findings()')).rows, []);
  } finally {
    await blocker.query('ROLLBACK');
    await request;
    blocker.release();
  }
});

test('小时及无卡在两段价格与真实恢复豁免后紧急结束，按独立时间乘法核对费用', async () => {
  for (const [mode, server] of [['hour', 's03'], ['none', 's02']]) {
    await pool.query(`INSERT INTO catalog_price_versions
      (server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly)
      VALUES($1,clock_timestamp(),9,20,6,3,2)`, [server]);
    const owner = await createAccount('student', 1000000);
    const order = await buy(owner, mode, server);
    // Recreate a missed Worker window without waiting through the original reservation.
    await pool.query(`UPDATE hourly_rentals SET paid_through=starts_at+interval '1 second',
      status='billing_pending',billing_pending_since=clock_timestamp() WHERE id=$1`, [order.id]);
    const price = (await pool.query(`INSERT INTO catalog_price_versions
      (server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly)
      SELECT server_id,starts_at+interval '250 milliseconds',18,20,12,6,4 FROM hourly_rentals WHERE id=$1
      RETURNING id`, [order.id])).rows[0].id;
    await delay(1100);
    const recovery = (await worker.query('SELECT rental_recover($1) AS result', [order.id])).rows[0].result;
    assert.equal(recovery.status, 'active', JSON.stringify(recovery));
    const before = (await pool.query('SELECT * FROM rental_waived_periods WHERE rental_id=$1', [order.id])).rows;
    assert.equal(before.length, 1);
    assert.ok(before[0].ends_at > before[0].starts_at);
    const result = await end(order);
    assert.equal(result.status, 201, JSON.stringify(result.body));
    const exact = (await pool.query(`SELECT r.cost_units,r.posted_minor,
      extract(epoch FROM (p.effective_at-r.starts_at))*10000000000*(9*r.gpu+6*r.cpu+3*r.memory_gib+2*r.storage_gib)
      +(extract(epoch FROM (w.starts_at-p.effective_at))+extract(epoch FROM (r.ended_at-w.ends_at)))
       *10000000000*(18*r.gpu+12*r.cpu+6*r.memory_gib+4*r.storage_gib) AS oracle,
      w.starts_at>p.effective_at AND r.ended_at>w.ends_at AS ordered
      FROM hourly_rentals r JOIN rental_waived_periods w ON w.rental_id=r.id
      JOIN catalog_price_versions p ON p.id=$2 WHERE r.id=$1`, [order.id, price])).rows[0];
    assert.equal(exact.ordered, true);
    assert.equal(exact.cost_units.split('.')[0], exact.oracle.split('.')[0]);
    assert.equal(BigInt(exact.posted_minor), (BigInt(exact.oracle.split('.')[0]) + 180000000000n) / 360000000000n);
    assert.deepEqual((await pool.query('SELECT * FROM rental_waived_periods WHERE rental_id=$1', [order.id])).rows, before);
    assert.deepEqual((await pool.query('SELECT * FROM reconciliation_findings()')).rows, []);
  }
});

after(async () => {
  await app?.close();
  await runtime?.end();
  await worker?.end();
  await pool?.end();
  if (maintenance) {
    await maintenance.query('DROP DATABASE IF EXISTS ' + dbName + ' WITH (FORCE)');
    await maintenance.query('DROP ROLE IF EXISTS ' + runtimeRole + ', ' + workerRole);
    await maintenance.end();
  }
  rmSync(auditDirectory, { recursive: true, force: true });
});
