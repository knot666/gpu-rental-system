import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID, scrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readdir, copyFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join, dirname, basename } from 'node:path';
import { URLSearchParams } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { before, after, test } from 'node:test';
import pg from 'pg';
import { databaseSummary } from '../scripts/backup.mjs';

const source = new URL(process.env.TEST_DATABASE_URL);
assert.match(source.pathname, /^\/[a-z0-9_]+_test$/);
const repository = resolve('.');
const database = 'gridline_emergency_upgrade_' + randomBytes(6).toString('hex') + '_test';
const runtimeRole = 'gridline_emergency_upgrade_' + randomBytes(6).toString('hex');
const workerRole = runtimeRole + '_worker';
const password = 'SyntheticUpgrade-' + randomBytes(16).toString('hex');
const origin = 'http://localhost:5173';
const hashPassword = promisify(scrypt);
let temporary, maintenance, pool, app, base, connectionString, workerConnectionString, admin, student;

async function call(path, account, body) {
  const response = await fetch(base + '/api/v1' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Cookie: account.cookie, Origin: origin, 'X-CSRF-Token': account.csrf,
      'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

async function account(role) {
  const id = randomUUID(), email = randomUUID() + '@example.test', salt = randomBytes(32);
  const digest = await hashPassword(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const encoded = ['scrypt', 16384, 8, 1, salt.toString('base64'), digest.toString('base64')].join('$');
  await pool.query('INSERT INTO auth_users(id,email,password_hash) VALUES($1,$2,$3)', [id, email, encoded]);
  await pool.query('INSERT INTO auth_user_roles(user_id,role) VALUES($1,$2)', [id, role]);
  const csrf = await fetch(base + '/api/v1/auth/csrf');
  const response = await fetch(base + '/api/v1/auth/login', {
    method: 'POST',
    headers: { Cookie: csrf.headers.getSetCookie()[0].split(';')[0], Origin: origin,
      'X-CSRF-Token': (await csrf.json()).csrfToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(response.status, 201);
  const identity = await response.json();
  return { id, csrf: identity.csrfToken, cookie: response.headers.getSetCookie()[0].split(';')[0] };
}

async function buy(mode, storageGiB = 2) {
  const spec = { mode, gpu: mode === 'none' ? 0 : 1, cpu: 1, memoryGiB: 1, storageGiB,
    ...(mode === 'day' ? { days: 2 } : {}) };
  const quote = await call('/student/rentals/quote/s03?' + new URLSearchParams(spec), student);
  assert.equal(quote.status, 200, JSON.stringify(quote.body));
  const order = await call('/student/rentals', student, { ...spec, serverId: 's03',
    priceVersionId: quote.body.priceVersionId, templateVersionId: quote.body.templateVersionId });
  assert.equal(order.status, 201, JSON.stringify(order.body));
  return order.body;
}

async function summary() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const result = await databaseSummary(client);
    await client.query('COMMIT');
    return result.tables.filter(row => row.table !== 'schema_migrations');
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

async function migrateStep(version) {
  const directory = join(repository, 'db', 'migrations');
  const migration = (await readdir(directory)).find(name => name.startsWith(String(version).padStart(3, '0') + '_'));
  assert.ok(migration, `Migration ${version} must exist`);
  await copyFile(join(directory, migration), join(temporary, 'db', 'migrations', migration));
  execFileSync(process.execPath, [join(repository, 'scripts', 'migrate.mjs')],
    { cwd: temporary, env: { ...process.env, MIGRATION_DATABASE_URL: connectionString }, stdio: 'pipe' });
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM schema_migrations')).rows[0].count, version);
}

before(async () => {
  temporary = await mkdtemp(join(tmpdir(), 'gridline-emergency-upgrade-'));
  process.env.OPERATIONAL_AUDIT_DIR = join(temporary, 'audit');
  const migrationDirectory = join(temporary, 'db', 'migrations');
  await mkdir(migrationDirectory, { recursive: true });
  const files = (await readdir(join(repository, 'db', 'migrations')))
    .filter(name => /^\d{3}_.+\.sql$/.test(name) && Number(name.slice(0, 3)) <= 29);
  assert.equal(files.length, 29);
  await Promise.all(files.map(name => copyFile(join(repository, 'db', 'migrations', name), join(migrationDirectory, name))));
  const url = new URL(source);
  url.pathname = '/postgres';
  maintenance = new pg.Client({ connectionString: url.href });
  await maintenance.connect();
  await maintenance.query('CREATE DATABASE ' + database);
  url.pathname = '/' + database;
  connectionString = url.href;
  pool = new pg.Pool({ connectionString });
  execFileSync(process.execPath, [join(repository, 'scripts', 'migrate.mjs')],
    { cwd: temporary, env: { ...process.env, MIGRATION_DATABASE_URL: connectionString }, stdio: 'pipe' });
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM schema_migrations')).rows[0].count, 29);
  assert.ok((await pool.query("SELECT to_regprocedure('reconciliation_findings()') AS function")).rows[0].function);
  const secret = randomBytes(32).toString('hex');
  await pool.query("CREATE ROLE " + runtimeRole + " LOGIN PASSWORD '" + secret + "'");
  await pool.query('GRANT gridline_runtime TO ' + runtimeRole);
  await pool.query("CREATE ROLE " + workerRole + " LOGIN PASSWORD '" + secret + "'");
  await pool.query('GRANT gridline_rental_worker TO ' + workerRole);
  url.username = workerRole;
  url.password = secret;
  workerConnectionString = url.href;
  url.username = runtimeRole;
  process.env.DATABASE_URL = url.href;
  process.env.APP_ORIGIN = origin;
  process.env.SESSION_SECRET = randomBytes(48).toString('hex');
  process.env.ENABLE_INTERNAL_RENTAL = 'true';
  process.env.ENABLE_INTERNAL_DAILY_RENTAL = 'true';
  process.env.ENABLE_INTERNAL_IMAGES = 'true';
  const { start } = await import('../apps/api/dist/main.js');
  app = await start(0);
  base = await app.getUrl();
  admin = await account('admin');
  student = await account('student');
  const grant = await call('/admin/wallet/grants', admin,
    { targetUserId: student.id, amountMinor: '10000000', reason: '029 升级历史合成数据' });
  assert.equal(grant.status, 201, JSON.stringify(grant.body));
});

test('029 真实日租退款、恢复、清理及镜像历史升级 030 后摘要不变且业务可用', async () => {
  const daily = await buy('day');
  const dailyHistory = (await pool.query(`SELECT r.posted_minor,
    (SELECT sum(e.amount_minor)::text FROM rental_day_recognition_entries e
      WHERE e.rental_id=r.id AND e.account='revenue') AS recognized
    FROM hourly_rentals r WHERE r.id=$1`, [daily.id])).rows[0];
  assert.equal(dailyHistory.posted_minor, '0');
  assert.ok(BigInt(dailyHistory.recognized) > 0n);

  const refunded = await buy('day');
  const refund = await call('/student/rentals/' + refunded.id + '/end', student, { reason: 'terminate' });
  assert.equal(refund.status, 201, JSON.stringify(refund.body));
  assert.ok((await pool.query("SELECT 1 FROM wallet_transactions WHERE rental_id=$1 AND kind='daily_refund' AND amount_minor>0", [refunded.id])).rowCount);

  const original = await buy('none', 500);
  const image = await call('/student/images', student, { instanceId: original.instanceId, name: '升级前镜像快照' });
  assert.equal(image.status, 201, JSON.stringify(image.body));
  assert.equal((await call('/student/rentals/' + original.id + '/end', student, { reason: 'shutdown' })).status, 201);
  const restoreSpec = { mode: 'none', gpu: 0, cpu: 1, memoryGiB: 1, storageGiB: 500 };
  const quoted = await call('/student/rentals/restore-quote/' + original.instanceId + '?' + new URLSearchParams(restoreSpec), student);
  assert.equal(quoted.status, 200, JSON.stringify(quoted.body));
  const restored = await call('/student/rentals/' + original.instanceId + '/restore', student,
    { ...restoreSpec, priceVersionId: quoted.body.priceVersionId, templateVersionId: quoted.body.templateVersionId });
  assert.equal(restored.status, 201, JSON.stringify(restored.body));
  assert.equal(restored.body.instanceId, original.instanceId);
  assert.notEqual(restored.body.id, original.id);
  assert.deepEqual((await pool.query('SELECT storage_holder FROM rental_allocations WHERE rental_id=$1',
    [original.id])).rows, [{ storage_holder: false }]);

  const cleaned = await buy('hour');
  assert.equal((await call('/student/rentals/' + cleaned.id + '/end', student, { reason: 'shutdown' })).status, 201);
  const deleted = await call('/student/rentals/' + cleaned.instanceId + '/delete-retained', student, { confirm: true });
  assert.equal(deleted.status, 201, JSON.stringify(deleted.body));
  assert.equal((await pool.query('SELECT data_state FROM rental_instances WHERE id=$1', [cleaned.instanceId])).rows[0].data_state, 'cleaned');
  await delay(4500);
  await pool.query('SELECT image_bill($1)', [student.id]);
  assert.ok((await pool.query("SELECT 1 FROM wallet_transactions WHERE kind='image_charge' AND amount_minor>0")).rowCount > 0);
  const before = await summary();
  await migrateStep(30);
  const afterUpgrade = await summary();
  const previousTables = new Set(before.map(row => row.table));
  assert.deepEqual(afterUpgrade.filter(row => previousTables.has(row.table)), before);
  assert.deepEqual((await pool.query('SELECT * FROM reconciliation_findings()')).rows, []);

  const checked = await call('/admin/reconciliation/runs', admin, { reason: '029 升级后核验历史状态' });
  assert.equal(checked.status, 201, JSON.stringify(checked.body));
  assert.deepEqual(checked.body.findings, []);
  assert.equal((await call('/admin/reconciliation', student)).status, 403);
  assert.equal((await call('/admin/reconciliation/runs', student, { reason: '学生越权' })).status, 403);
  assert.equal((await call('/student/rentals/' + restored.body.id, student)).status, 200);
  const purchased = await buy('none');
  assert.ok(purchased.id);
  const { runImageWorkerOnce } = await import('../apps/api/dist/worker/image-worker.js');
  const worked = await runImageWorkerOnce(workerConnectionString);
  assert.ok(worked.some(result => result.userId === student.id && result.status === 'billed'), JSON.stringify(worked));
  assert.deepEqual((await pool.query('SELECT * FROM reconciliation_findings()')).rows, []);
  const worker = new pg.Client({ connectionString: workerConnectionString });
  await worker.connect();
  try {
    await assert.rejects(worker.query('SELECT * FROM wallet_transactions'), /permission denied/);
  } finally {
    await worker.end();
  }
  await pool.query('INSERT INTO auth_emergency_grants(user_id,granted_by) VALUES($1,$1)', [admin.id]);
  const emergency = await call('/admin/operations/rentals/' + daily.id + '/emergency-end', admin, {
    category: 'platform_failure', reason: '升级后对旧日租执行平台故障处置',
    evidence: '合成升级验收故障记录', confirm: true,
  });
  assert.equal(emergency.status, 201, JSON.stringify(emergency.body));
  const ended = (await pool.query('SELECT status,refunded_minor FROM hourly_rentals WHERE id=$1', [daily.id])).rows[0];
  assert.equal(ended.status, 'ended');
  assert.ok(BigInt(ended.refunded_minor) > 0n);
  const refundTransactions = await pool.query(
    "SELECT actor_user_id FROM wallet_transactions WHERE rental_id=$1 AND kind='daily_refund'", [daily.id]);
  assert.deepEqual(refundTransactions.rows, [{ actor_user_id: admin.id }]);
  const notices = await pool.query(`SELECT n.recipient_id FROM notice_events n
    JOIN notice_outbox o ON o.event_id=n.id
    WHERE n.kind='emergency_ended' AND n.object_id=$1`, [daily.id]);
  assert.deepEqual(notices.rows, [{ recipient_id: student.id }]);
  const retained = (await pool.query(`SELECT i.data_state,
    extract(epoch FROM i.retained_until-r.ended_at)::text AS retained_seconds
    FROM rental_instances i JOIN hourly_rentals r ON r.instance_id=i.id WHERE r.id=$1`, [daily.id])).rows[0];
  assert.equal(retained.data_state, 'retained');
  assert.equal(Number(retained.retained_seconds), 360 * 3600);
  assert.deepEqual((await pool.query('SELECT * FROM reconciliation_findings()')).rows, []);
  console.log(JSON.stringify({ upgradeVerification: { from: 29, to: 30, preservedTables: before.length,
    historicalRentals: before.find(row => row.table === 'hourly_rentals').rows,
    historicalWalletTransactions: before.find(row => row.table === 'wallet_transactions').rows,
    findings: 0, imageWorker: worked } }));
});

test('030 历史订单、交易与紧急审计升级 031 后保持原样且可由运营统计复算', async () => {
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM schema_migrations')).rows[0].count, 30);
  const before = await summary();
  const oldTables = new Set(before.map(row => row.table));
  assert.ok(before.some(row => row.table === 'rental_emergency_actions' && row.rows === '1'));
  await migrateStep(31);
  assert.deepEqual((await summary()).filter(row => oldTables.has(row.table)), before);
  assert.deepEqual((await pool.query('SELECT * FROM reconciliation_findings()')).rows, []);
  const analytics = await call('/admin/analytics', admin);
  assert.equal(analytics.status, 200, JSON.stringify(analytics.body));
  assert.equal((await call('/admin/analytics', student)).status, 403);
  const expected = (await pool.query(`SELECT
    (SELECT count(*) FROM hourly_rentals)::text AS "rentalCount",
    (SELECT count(*) FROM hourly_rentals WHERE status='ended' AND end_reason<>'emergency')::text AS "normalEnds",
    (SELECT count(*) FROM rental_emergency_actions)::text AS "emergencyEnds",
    ((SELECT coalesce(sum(amount_minor),0) FROM wallet_transactions WHERE kind IN ('rental_charge','image_charge'))
      +(SELECT coalesce(sum(amount_minor),0) FROM rental_day_recognition_entries WHERE account='revenue')
      -(SELECT coalesce(sum(revenue_refund_minor),0) FROM rental_emergency_actions))::text AS "revenueMinor",
    (SELECT -sum(e.amount_minor) FROM wallet_entries e JOIN wallet_transactions t ON t.id=e.transaction_id
      WHERE e.side='wallet' AND t.kind IN ('rental_charge','image_charge','daily_prepay','daily_refund'))::text AS "netSpendMinor"`)).rows[0];
  for (const [key, value] of Object.entries(expected)) {
    assert.equal(String(analytics.body.summary[key]), value, key);
  }
  const businessTables = new Set(['hourly_rentals', 'rental_allocations', 'rental_emergency_actions',
    'wallet_accounts', 'wallet_transactions', 'wallet_entries', 'rental_day_recognition_entries']);
  assert.deepEqual((await summary()).filter(row => businessTables.has(row.table)),
    before.filter(row => businessTables.has(row.table)));
  console.log(JSON.stringify({ upgradeVerification: { from: 30, to: 31, preservedTables: oldTables.size,
    historicalRentals: before.find(row => row.table === 'hourly_rentals').rows,
    historicalWalletTransactions: before.find(row => row.table === 'wallet_transactions').rows, findings: 0 } }));
});

after(async () => {
  await app?.close();
  await pool?.end();
  if (maintenance) {
    await maintenance.query('DROP DATABASE IF EXISTS ' + database + ' WITH (FORCE)');
    await maintenance.query('DROP ROLE IF EXISTS ' + runtimeRole + ', ' + workerRole);
    await maintenance.end();
  }
  if (temporary) {
    const cleanup = await realpath(temporary);
    assert.equal(dirname(cleanup), await realpath(tmpdir()));
    assert.ok(basename(cleanup).startsWith('gridline-emergency-upgrade-'));
    await rm(cleanup, { recursive: true, force: true });
  }
});
