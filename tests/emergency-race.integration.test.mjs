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
const dbName = 'gridline_em_race_' + randomBytes(6).toString('hex') + '_test';
const runtimeRole = 'gridline_em_race_' + randomBytes(6).toString('hex');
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

async function waitForBusinessWait(blockerPid, functionName) {
  for (let attempt = 0; attempt < 150; attempt++) {
    const waiting = await pool.query(`SELECT pid FROM pg_stat_activity
      WHERE datname=current_database() AND query LIKE $2
      AND $1::integer=ANY(pg_blocking_pids(pid))`,
    [blockerPid, '%' + functionName + '%']);
    if (waiting.rowCount) return;
    await delay(20);
  }
  assert.fail('The real business request did not reach its blocking database lock');
}

for (const change of ['revoke', 'disable', 'demote']) {
  test(`真实紧急请求等待业务锁后${change}，锁后权限检查拒绝且无结算`, async () => {
    const operator = await createAccount('admin');
    const owner = await createAccount('student', 1000000);
    const order = await buy(owner, 'day');
    await pool.query('INSERT INTO auth_emergency_grants(user_id,granted_by) VALUES($1,$2)', [operator.id, admin.id]);
    const blocker = await pool.connect();
    let request;
    try {
      await blocker.query('BEGIN');
      await blocker.query("SELECT 1 FROM server_capacity WHERE id='s01' FOR UPDATE");
      request = end(order, operator);
      await waitForBusinessWait(blocker.processID, 'rental_emergency_end');
      if (change === 'revoke') {
        await pool.query('UPDATE auth_emergency_grants SET revoked_at=clock_timestamp() WHERE user_id=$1', [operator.id]);
      } else if (change === 'disable') {
        await pool.query('UPDATE auth_users SET disabled_at=clock_timestamp() WHERE id=$1', [operator.id]);
      } else {
        // The grant has a role FK. Removing it is part of a legitimate demotion.
        await pool.query('DELETE FROM auth_emergency_grants WHERE user_id=$1', [operator.id]);
        await pool.query("UPDATE auth_user_roles SET role='student' WHERE user_id=$1", [operator.id]);
      }
      await blocker.query('COMMIT');
      const denied = await request;
      assert.equal(denied.status, 403, JSON.stringify(denied.body));
      assert.equal(denied.body.code, 'EMERGENCY_FORBIDDEN');
      assert.equal((await pool.query('SELECT status FROM hourly_rentals WHERE id=$1', [order.id])).rows[0].status, 'active');
      assert.equal((await pool.query('SELECT count(*)::int count FROM rental_emergency_actions WHERE rental_id=$1', [order.id])).rows[0].count, 0);
      assert.equal((await end(order)).status, 201);
    } finally {
      await blocker.query('ROLLBACK');
      await request;
      blocker.release();
    }
  });
}

for (const first of ['normal', 'emergency']) {
  test(`真实${first}结束先提交，竞争者等待后保留唯一退款通知和结算`, async () => {
    const owner = await createAccount('student', 1000000);
    const order = await buy(owner, 'day');
    const winner = await runtime.connect();
    let loser;
    try {
      await winner.query('BEGIN');
      if (first === 'normal') {
        await winner.query('SELECT rental_end_request($1,$2,$3,$4,$5)',
          [owner.id, order.id, 'terminate', randomBytes(32), randomBytes(32)]);
        loser = end(order);
        await waitForBusinessWait(winner.processID, 'rental_emergency_end');
      } else {
        await winner.query('SELECT rental_emergency_end($1,$2,$3,$4,$5,$6,$7,$8)',
          [admin.id, order.id, reason.category, reason.reason, reason.evidence, randomBytes(32), randomBytes(32), randomUUID()]);
        loser = call('/student/rentals/' + order.id + '/end', owner, { reason: 'terminate' });
        await waitForBusinessWait(winner.processID, 'rental_end_request');
      }
      await winner.query('COMMIT');
      const result = await loser;
      if (first === 'normal') assert.equal(result.status, 409, JSON.stringify(result.body));
      else assert.ok([201, 409].includes(result.status), JSON.stringify(result.body));
      const state = (await pool.query(`SELECT r.end_reason,
        (SELECT count(*)::int FROM wallet_transactions t WHERE t.rental_id=r.id AND t.kind='daily_refund') refunds,
        (SELECT count(*)::int FROM notice_events n WHERE n.object_id=r.id::text AND n.kind IN ('daily_ended','emergency_ended')) notices,
        (SELECT count(*)::int FROM rental_emergency_actions a WHERE a.rental_id=r.id) emergency_actions
        FROM hourly_rentals r WHERE r.id=$1`, [order.id])).rows[0];
      assert.deepEqual(state, { end_reason: first === 'normal' ? 'terminate' : 'emergency',
        refunds: 1, notices: 1, emergency_actions: first === 'normal' ? 0 : 1 });
      assert.deepEqual((await pool.query('SELECT * FROM reconciliation_findings()')).rows, []);
    } finally {
      await winner.query('ROLLBACK');
      await loser;
      winner.release();
    }
  });
}

test('两名获授权管理员竞争同一订单，后到者不能重复退款或覆盖审计', async () => {
  const owner = await createAccount('student', 1000000);
  const secondAdmin = await createAccount('admin');
  await pool.query('INSERT INTO auth_emergency_grants(user_id,granted_by) VALUES($1,$2)', [secondAdmin.id, admin.id]);
  const order = await buy(owner, 'day');
  const winner = await runtime.connect();
  const secondKey = randomUUID();
  let secondRequest;
  try {
    await winner.query('BEGIN');
    const firstAction = await winner.query('SELECT rental_emergency_end($1,$2,$3,$4,$5,$6,$7,$8) AS result',
      [admin.id, order.id, reason.category, reason.reason, reason.evidence, randomBytes(32), randomBytes(32), randomUUID()]);
    assert.equal(firstAction.rows[0].result.status, 'ended');
    const secondReason = { ...reason, category: 'severe_state_error', evidence: 'TEST-SECOND-OPERATOR' };
    secondRequest = end(order, secondAdmin, secondReason, secondKey);
    await waitForBusinessWait(winner.processID, 'rental_emergency_end');
    await winner.query('COMMIT');
    const rejected = await secondRequest;
    assert.equal(rejected.status, 409, JSON.stringify(rejected.body));
    assert.equal(rejected.body.code, 'STATE_CHANGED');
    assert.equal((await call(emergencyPath + '/emergency-result?key=' + secondKey, secondAdmin)).status, 404);
    const audit = await pool.query(`SELECT a.actor_user_id,a.category,a.evidence,
      (SELECT count(*)::int FROM wallet_transactions t WHERE t.rental_id=r.id AND t.kind='daily_refund') refunds,
      (SELECT count(*)::int FROM notice_events n WHERE n.object_id=r.id::text AND n.kind='emergency_ended') notices,
      (SELECT count(*)::int FROM rental_emergency_keys k WHERE k.rental_id=r.id) accepted_keys
      FROM hourly_rentals r JOIN rental_emergency_actions a ON a.rental_id=r.id WHERE r.id=$1`, [order.id]);
    assert.deepEqual(audit.rows, [{ actor_user_id: admin.id, category: reason.category, evidence: reason.evidence,
      refunds: 1, notices: 1, accepted_keys: 1 }]);
    assert.deepEqual((await pool.query('SELECT * FROM reconciliation_findings()')).rows, []);
  } finally {
    await winner.query('ROLLBACK');
    await secondRequest;
    winner.release();
  }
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
