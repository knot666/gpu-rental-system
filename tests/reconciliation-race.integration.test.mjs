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
if (!source) throw new Error('对账竞态测试需要隔离 PostgreSQL 18 TEST_DATABASE_URL');
const input = new URL(source);
assert.match(input.pathname, /^\/[a-z0-9_]+_test$/);
const dbName = 'gridline_race_' + randomBytes(6).toString('hex') + '_test';
const runtimeRole = 'gridline_race_' + randomBytes(6).toString('hex');
const password = 'BillingTest-' + randomBytes(16).toString('hex');
const origin = 'http://localhost:5173';
const hashPassword = promisify(scrypt);

let maintenance, pool, runtime, app, base, admin;

const auditDirectory = mkdtempSync(join(tmpdir(), 'gridline-reconciliation-audit-'));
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
});


const purchaseSql = `SELECT rental_purchase($1,$2,$3,$4,$5,$6,$7::bigint,$8::bigint,
  $9,$10,NULL::integer,NULL::uuid,NULL::uuid) AS result`;

async function purchaseParameters(owner) {
  const spec = { mode: 'hour', gpu: 1, cpu: 1, memoryGiB: 1, storageGiB: 2 };
  const quote = await call('/student/rentals/quote/s03?' + new URLSearchParams(spec), owner);
  assert.equal(quote.status, 200, JSON.stringify(quote.body));
  return [owner.id, 's03', 1, 1, 1, 2, quote.body.priceVersionId,
    quote.body.templateVersionId, randomBytes(32), randomBytes(32)];
}

async function assertBlockedBy(waitingPid, blockingPid) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const result = await pool.query('SELECT $2::int=ANY(pg_blocking_pids($1)) AS blocked',
      [waitingPid, blockingPid]);
    if (result.rows[0].blocked) return;
    await delay(20);
  }
  assert.fail(`business transaction ${waitingPid} did not wait for ${blockingPid}`);
}

test('真实购买先执行，对账等待其提交并读取完整成交，随后冻结保留成交及旧键重放', async () => {
  const owner = await createAccount('student', 1000000);
  const parameters = await purchaseParameters(owner);
  const buyer = await runtime.connect(), checker = await runtime.connect();
  let checking;
  try {
    await buyer.query('BEGIN');
    await buyer.query("SET LOCAL statement_timeout='10s'");
    const purchased = (await buyer.query(purchaseSql, parameters)).rows[0].result;
    checking = checker.query('SELECT reconciliation_run($1,$2,$3) AS result',
      [admin.id, randomUUID(), '真实购买先执行']);
    await assertBlockedBy(checker.processID, buyer.processID);
    await buyer.query('COMMIT');
    assert.deepEqual((await checking).rows[0].result.findings, []);
    assert.equal((await pool.query('SELECT count(*)::int count FROM hourly_rentals WHERE id=$1',
      [purchased.id])).rows[0].count, 1);

    const corruption = await pool.connect();
    try {
      await corruption.query('BEGIN');
      await corruption.query('SET LOCAL session_replication_role=replica');
      await corruption.query('UPDATE wallet_accounts SET balance_minor=balance_minor+1 WHERE user_id=$1', [owner.id]);
      await corruption.query('COMMIT');
    } finally { await corruption.query('ROLLBACK'); corruption.release(); }
    const frozen = await checker.query('SELECT reconciliation_run($1,$2,$3) AS result',
      [admin.id, randomUUID(), '成交后检测派生余额差异']);
    assert.ok(frozen.rows[0].result.findings.some(item => item.rule === 'wallet_balance' && item.scope_id === owner.id));
    assert.deepEqual((await buyer.query(purchaseSql, parameters)).rows[0].result, purchased);
    assert.equal((await pool.query('SELECT status FROM hourly_rentals WHERE id=$1', [purchased.id])).rows[0].status, 'active');
  } finally {
    await buyer.query('ROLLBACK');
    await checking?.catch(() => undefined);
    buyer.release(); checker.release();
  }
});

test('真实对账冻结先执行，新购买等待冻结提交后准确拒绝，已有成交原键仍重放', async () => {
  const owner = await createAccount('student', 1000000);
  const parameters = await purchaseParameters(owner);
  const existing = (await runtime.query(purchaseSql, parameters)).rows[0].result;
  const corruption = await pool.connect();
  try {
    await corruption.query('BEGIN');
    await corruption.query('SET LOCAL session_replication_role=replica');
    await corruption.query('UPDATE wallet_accounts SET balance_minor=balance_minor+1 WHERE user_id=$1', [owner.id]);
    await corruption.query('COMMIT');
  } finally { await corruption.query('ROLLBACK'); corruption.release(); }
  const buyer = await runtime.connect(), checker = await runtime.connect();
  let buying;
  try {
    await checker.query('BEGIN');
    const frozen = await checker.query('SELECT reconciliation_run($1,$2,$3) AS result',
      [admin.id, randomUUID(), '真实冻结先执行']);
    assert.ok(frozen.rows[0].result.findings.some(item => item.rule === 'wallet_balance' && item.scope_id === owner.id));
    const newParameters = [...parameters];
    newParameters[8] = randomBytes(32);
    buying = buyer.query(purchaseSql, newParameters).then(
      result => ({ result }), error => ({ error }));
    await assertBlockedBy(buyer.processID, checker.processID);
    await checker.query('COMMIT');
    const outcome = await buying;
    assert.equal(outcome.error?.code, '55000', JSON.stringify(outcome));
    assert.equal((await pool.query('SELECT count(*)::int count FROM hourly_rentals WHERE user_id=$1',
      [owner.id])).rows[0].count, 1);
    assert.deepEqual((await buyer.query(purchaseSql, parameters)).rows[0].result, existing);
  } finally {
    await checker.query('ROLLBACK');
    await buying;
    buyer.release(); checker.release();
  }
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
  rmSync(auditDirectory, { recursive: true, force: true });
});
