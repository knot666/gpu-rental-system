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
const dbName = 'gridline_emergency_' + randomBytes(6).toString('hex') + '_test';
const runtimeRole = 'gridline_emergency_' + randomBytes(6).toString('hex');
const workerRole = runtimeRole + '_worker';
const password = 'BillingTest-' + randomBytes(16).toString('hex');
const origin = 'http://localhost:5173';
const hashPassword = promisify(scrypt);

let maintenance, pool, runtime, app, base, admin;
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

test('专门授权、枚举、原因和证据校验，普通管理员只读元数据', async () => {
  const owner = await createAccount('student', 1000000), ordinary = await createAccount('admin');
  const order = await buy(owner);
  assert.equal((await call(emergencyPath, owner)).status, 403);
  const list = await call(emergencyPath, ordinary);
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.ok(list.body.items.some(row => row.id === order.id));
  assert.equal((await end(order, ordinary)).status, 403);
  assert.equal((await end(order, owner)).status, 403);
  for (const invalid of [{ category: 'resource_competition' }, { reason: '' }, { evidence: ' ' }, { confirm: false }]) {
    assert.equal((await end(order, admin, { ...reason, ...invalid })).status, 400);
  }
  assert.equal((await pool.query('SELECT status FROM hourly_rentals WHERE id=$1', [order.id])).rows[0].status, 'active');
  const result = await end(order);
  assert.equal(result.status, 201, JSON.stringify(result.body));
  assert.equal((await call(`${emergencyPath}/${order.id}/emergency-quote`, admin)).status, 409);
  await assert.rejects(runtime.query('SELECT 1 FROM rental_emergency_actions LIMIT 1'), { code: '42501' });
  await assert.rejects(runtime.query('SELECT 1 FROM rental_emergency_keys LIMIT 1'), { code: '42501' });
});

test('小时和独立无卡实际秒费、真实管理员审计、保留权益和原键查询', async () => {
  for (const mode of ['hour', 'none']) {
    const owner = await createAccount('student', 1000000), order = await buy(owner, mode);
    await delay(3000);
    const quote = await call(`${emergencyPath}/${order.id}/emergency-quote`, admin);
    assert.equal(quote.status, 200, JSON.stringify(quote.body));
    const key = randomUUID(), result = await end(order, admin, reason, key);
    assert.equal(result.status, 201, JSON.stringify(result.body));
    assert.equal(result.body.mode, mode);
    assert.deepEqual((await end(order, admin, reason, key)).body, result.body);
    assert.deepEqual((await call(emergencyPath + '/emergency-result?key=' + key, admin)).body, result.body);
    assert.equal((await end(order, admin, { ...reason, evidence: '不同证据' }, key)).status, 409);
    assert.equal((await end(order)).status, 409);
    const state = (await pool.query(`SELECT r.posted_minor=round(r.cost_units/360000000000) AS exact,
      i.retained_until=r.ended_at+interval '360 hours' AS retained,a.active,a.storage_holder
      FROM hourly_rentals r JOIN rental_instances i ON i.id=r.instance_id JOIN rental_allocations a ON a.rental_id=r.id WHERE r.id=$1`, [order.id])).rows[0];
    assert.deepEqual(state, { exact: true, retained: true, active: false, storage_holder: true });
    const transactions = await pool.query('SELECT actor_user_id FROM wallet_transactions WHERE rental_id=$1', [order.id]);
    assert.ok(transactions.rows.every(row => row.actor_user_id === admin.id));
    assert.equal((await pool.query("SELECT count(*)::int count FROM notice_events WHERE object_id=$1 AND kind='emergency_ended'", [order.id])).rows[0].count, 1);
    assert.deepEqual((await pool.query('SELECT * FROM reconciliation_findings()')).rows, []);
  }
});

test('日租三运行态按当前块剩余精确秒退款，账单和唯一事务通知可复核', async () => {
  for (const state of ['gpu_running', 'cpu_running', 'stopped']) {
    const owner = await createAccount('student', 1000000), order = await buy(owner, 'day');
    if (state !== 'gpu_running') {
      const switched = await call('/student/rentals/' + order.id + '/runtime', owner, { runState: state, runtimeVersion: '1' });
      assert.equal(switched.status, 201, JSON.stringify(switched.body));
    }
    const result = await end(order);
    assert.equal(result.status, 201, JSON.stringify(result.body));
    const verified = await pool.query(`SELECT r.refunded_minor=(a.refund_breakdown->>'currentRefundMinor')::bigint+
      (a.refund_breakdown->>'futureRefundMinor')::bigint AS refund,
      (a.refund_breakdown->>'currentRefundMinor')::bigint=round(r.daily_price*100*
        (a.refund_breakdown->>'remainingSeconds')::numeric/86400) AS rounding,
      r.posted_minor+r.refunded_minor=r.prepaid_minor AS conserved
      FROM hourly_rentals r JOIN rental_emergency_actions a ON a.rental_id=r.id WHERE r.id=$1`, [order.id]);
    assert.deepEqual(verified.rows[0], { refund: true, rounding: true, conserved: true });
    assert.equal((await pool.query("SELECT count(*)::int count FROM notice_events WHERE object_id=$1 AND kind IN ('daily_ended','emergency_ended')", [order.id])).rows[0].count, 1);
    const billing = await call('/wallet/me/orders/' + order.id, owner);
    assert.equal(billing.status, 200, JSON.stringify(billing.body));
    assert.equal(billing.body.emergency.category, 'platform_failure');
    assert.deepEqual((await pool.query('SELECT * FROM reconciliation_findings()')).rows, []);
  }
});

test('等待业务锁后撤销专门授权，命令重新鉴权并保持订单不变', async () => {
  const operator = await createAccount('admin'), owner = await createAccount('student', 1000000), order = await buy(owner);
  await pool.query('INSERT INTO auth_emergency_grants(user_id,granted_by) VALUES($1,$2)', [operator.id, admin.id]);
  const lock = await pool.connect();
  let request;
  try {
    await lock.query('BEGIN');
    await lock.query("SELECT 1 FROM server_capacity WHERE id='s01' FOR UPDATE");
    request = end(order, operator);
    await delay(250);
    await pool.query('UPDATE auth_emergency_grants SET revoked_at=clock_timestamp() WHERE user_id=$1', [operator.id]);
    await lock.query('COMMIT');
    assert.equal((await request).status, 403);
    assert.equal((await pool.query('SELECT status FROM hourly_rentals WHERE id=$1', [order.id])).rows[0].status, 'active');
  } finally { await lock.query('ROLLBACK'); lock.release(); }
  assert.equal((await end(order)).status, 201);
});

test('最大长度原因和证据可提交，结束后恢复保留数据仍通过历史对账', async () => {
  const owner = await createAccount('student', 1000000), order = await buy(owner, 'day');
  const body = { ...reason, reason: '因'.repeat(500), evidence: '证'.repeat(2000) };
  const ended = await end(order, admin, body);
  assert.equal(ended.status, 201, JSON.stringify(ended.body));
  const detail = await call(`${emergencyPath}/${order.id}`, admin);
  assert.equal(detail.body.reason, body.reason);
  assert.equal(detail.body.evidence, body.evidence);
  assert.equal(detail.body.before_state, undefined);
  assert.deepEqual(detail.body.audit.before, { status: 'active', runState: 'gpu_running', dataState: 'active_data' });
  assert.deepEqual(detail.body.audit.after, { status: 'ended', runState: 'stopped', dataState: 'retained' });
  assert.deepEqual(detail.body.audit.released, { gpu: 1, cpu: 1, memoryGiB: 1 });
  assert.equal(detail.body.audit.notice.state, 'pending');
  assert.match(detail.body.audit.notice.eventId, /^[0-9a-f-]{36}$/);
  const spec = { mode: 'none', gpu: 0, cpu: 1, memoryGiB: 1, storageGiB: 2 };
  const quote = await call('/student/rentals/restore-quote/' + order.instanceId + '?' + new URLSearchParams(spec), owner);
  assert.equal(quote.status, 200, JSON.stringify(quote.body));
  const restored = await call('/student/rentals/' + order.instanceId + '/restore', owner,
    { ...spec, priceVersionId: quote.body.priceVersionId, templateVersionId: quote.body.templateVersionId });
  assert.equal(restored.status, 201, JSON.stringify(restored.body));
  assert.deepEqual((await call(`${emergencyPath}/${order.id}`, admin)).body.audit, detail.body.audit);
  assert.deepEqual((await pool.query('SELECT * FROM reconciliation_findings()')).rows, []);
  assert.equal((await end(restored.body)).status, 201);
});

test('对账冻结拒绝紧急破坏已有权益，修复后同键可成功', async () => {
  const owner = await createAccount('student', 1000000), order = await buy(owner), key = randomUUID();
  const fixture = await pool.connect();
  try {
    await fixture.query('BEGIN');
    await fixture.query("SET LOCAL session_replication_role='replica'");
    await fixture.query('UPDATE wallet_accounts SET balance_minor=balance_minor+1 WHERE user_id=$1', [owner.id]);
    await fixture.query('COMMIT');
  } finally { await fixture.query('ROLLBACK'); fixture.release(); }
  const frozen = await call('/admin/reconciliation/runs', admin, { reason: '隔离差异冻结测试' });
  assert.equal(frozen.status, 201, JSON.stringify(frozen.body));
  const rejected = await end(order, admin, reason, key);
  assert.equal(rejected.status, 409);
  assert.equal(rejected.body.code, 'RECONCILIATION_REQUIRED');
  const state = await pool.query(`SELECT r.status,a.active FROM hourly_rentals r
    JOIN rental_allocations a ON a.rental_id=r.id WHERE r.id=$1`, [order.id]);
  assert.deepEqual(state.rows[0], { status: 'active', active: true });
  const repaired = await call('/admin/reconciliation/repairs', admin, { reason: '权威账本重建派生余额' });
  assert.equal(repaired.status, 201, JSON.stringify(repaired.body));
  const result = await end(order, admin, reason, key);
  assert.equal(result.status, 201, JSON.stringify(result.body));
});

test('通知插入失败整笔回滚，同键重试与正常结束竞争无重复', async () => {
  const owner = await createAccount('student', 1000000), order = await buy(owner, 'day'), key = randomUUID();
  const before = (await pool.query('SELECT row_to_json(r) value FROM hourly_rentals r WHERE id=$1', [order.id])).rows;
  await pool.query(`CREATE FUNCTION emergency_notice_test_failure() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.kind='emergency_ended' THEN RAISE EXCEPTION 'test notice failure'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER emergency_notice_test_failure BEFORE INSERT ON notice_events FOR EACH ROW EXECUTE FUNCTION emergency_notice_test_failure()`);
  try {
    assert.equal((await end(order, admin, reason, key)).status, 500);
    assert.deepEqual((await pool.query('SELECT row_to_json(r) value FROM hourly_rentals r WHERE id=$1', [order.id])).rows, before);
    assert.equal((await pool.query('SELECT count(*)::int count FROM rental_emergency_actions WHERE rental_id=$1', [order.id])).rows[0].count, 0);
  } finally { await pool.query('DROP TRIGGER emergency_notice_test_failure ON notice_events; DROP FUNCTION emergency_notice_test_failure()'); }
  const results = await Promise.all([end(order, admin, reason, key), call('/student/rentals/' + order.id + '/end', owner, { reason: 'terminate' })]);
  assert.ok(results.some(result => result.status === 201));
  assert.ok(results.every(result => [201, 409].includes(result.status)), JSON.stringify(results));
  assert.ok((await pool.query("SELECT count(*)::int count FROM wallet_transactions WHERE rental_id=$1 AND kind='daily_refund'", [order.id])).rows[0].count <= 1);
  assert.deepEqual((await pool.query('SELECT * FROM reconciliation_findings()')).rows, []);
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
  rmSync(auditDirectory, { recursive: true, force: true });
});
