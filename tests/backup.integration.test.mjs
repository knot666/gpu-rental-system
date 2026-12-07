import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID, scrypt } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { URLSearchParams } from 'node:url';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { before, after, test } from 'node:test';
import pg from 'pg';
import { createBackup, restoreBackup, databaseSummary } from '../scripts/backup.mjs';

const source = new URL(process.env.TEST_DATABASE_URL);
assert.match(source.pathname, /^\/[a-z0-9_]+_test$/);
const database = 'gridline_backup_' + randomBytes(6).toString('hex') + '_test';
const runtimeRole = 'gridline_backup_' + randomBytes(6).toString('hex');
const keyHex = randomBytes(32).toString('hex');
const password = 'SyntheticBackup-' + randomBytes(20).toString('hex');
const origin = 'http://localhost:5173';
const hashPassword = promisify(scrypt);
const targets = new Set();
let maintenance, pool, app, base, admin, directory, archive, connectionString, backupResult;

async function call(path, account, body) {
  const response = await fetch(base + '/api/v1' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Cookie: account.cookie, Origin: origin, 'X-CSRF-Token': account.csrf,
      'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json();
  assert.ok(response.ok, JSON.stringify(result));
  return result;
}

async function account(role, balance = 0) {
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
  const result = { id, csrf: identity.csrfToken, cookie: response.headers.getSetCookie()[0].split(';')[0] };
  if (balance) await call('/admin/wallet/grants', admin,
    { targetUserId: id, amountMinor: String(balance), reason: '合成数据加密备份恢复演练' });
  return result;
}

async function buy(owner, mode, storageGiB = 2) {
  const spec = { mode, gpu: mode === 'none' ? 0 : 1, cpu: 1, memoryGiB: 1, storageGiB,
    ...(mode === 'day' ? { days: 2 } : {}) };
  const quote = await call('/student/rentals/quote/s03?' + new URLSearchParams(spec), owner);
  return call('/student/rentals', owner, { ...spec, serverId: 's03',
    priceVersionId: quote.priceVersionId, templateVersionId: quote.templateVersionId });
}

function target() {
  const name = 'gridline_restore_' + randomBytes(6).toString('hex') + '_test';
  targets.add(name);
  return name;
}

function restoreOptions(inputPath = archive, targetDatabase = target()) {
  return { connectionString, inputPath, keyHex, targetDatabase, pgRestorePath: process.env.PG_RESTORE_PATH };
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'gridline-backup-'));
  process.env.OPERATIONAL_AUDIT_DIR = join(directory, 'audit');
  archive = join(directory, 'snapshot.gcm');
  const url = new URL(source);
  url.pathname = '/postgres';
  maintenance = new pg.Client({ connectionString: url.href });
  await maintenance.connect();
  await maintenance.query('CREATE DATABASE ' + database);
  url.pathname = '/' + database;
  connectionString = url.href;
  pool = new pg.Pool({ connectionString });
  execFileSync(process.execPath, ['scripts/migrate.mjs'],
    { env: { ...process.env, MIGRATION_DATABASE_URL: connectionString }, stdio: 'pipe' });
  const secret = randomBytes(32).toString('hex');
  await pool.query("CREATE ROLE " + runtimeRole + " LOGIN PASSWORD '" + secret + "'");
  await pool.query('GRANT gridline_runtime TO ' + runtimeRole);
  url.username = runtimeRole;
  url.password = secret;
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
  const owner = await account('student', 1000000);
  for (const mode of ['hour', 'none', 'day']) {
    const rental = await buy(owner, mode, mode === 'none' ? 500 : 2);
    if (mode === 'none') {
      await call('/student/images', owner, { instanceId: rental.instanceId, name: 'Encrypted restore fixture' });
      await delay(4500);
      await pool.query('SELECT image_bill($1)', [owner.id]);
    }
    await call('/student/rentals/' + rental.id + '/end', owner, { reason: mode === 'day' ? 'terminate' : 'shutdown' });
  }
  await buy(owner, 'none');
  assert.equal((await pool.query('SELECT * FROM reconciliation_findings()')).rowCount, 0);
  assert.equal((await pool.query("SELECT count(DISTINCT rental_mode)::int AS count FROM hourly_rentals")).rows[0].count, 3);
  assert.ok((await pool.query("SELECT 1 FROM wallet_transactions WHERE kind='daily_refund'")).rowCount > 0);
  assert.ok((await pool.query("SELECT 1 FROM wallet_transactions WHERE kind='image_charge'")).rowCount > 0);
  backupResult = await createBackup({ connectionString, outputPath: archive, keyHex,
    pgDumpPath: process.env.PG_DUMP_PATH });
});

test('PG18 encrypted archive restores real multimode orders, refund, image charge, constraints and zero reconciliation findings', async () => {
  const options = restoreOptions();
  const result = await restoreBackup(options);
  assert.equal(result.reconciliationFindings, 0);
  assert.ok(result.constraintCount > 50);
  assert.ok(result.triggerCount > 10);
  assert.deepEqual(result.tables, backupResult.tables);
  const url = new URL(connectionString);
  url.pathname = '/' + result.database;
  const restored = new pg.Client({ connectionString: url.href });
  await restored.connect();
  try {
    await restored.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const summary = await databaseSummary(restored);
    await restored.query('COMMIT');
    assert.equal(summary.tables.find(row => row.table === 'hourly_rentals').rows, '4');
    await assert.rejects(restored.query("UPDATE wallet_transactions SET amount_minor=amount_minor+1"), /immutable|不可|禁止/i);
    await assert.rejects(restored.query('UPDATE server_capacity SET gpu_occupied=-1'), /check constraint/);
    assert.equal((await restored.query('SELECT * FROM reconciliation_findings()')).rowCount, 0);
    console.log(JSON.stringify({ backupVerification: result }));
  } finally {
    await restored.end();
  }
});

test('wrong key, ciphertext, header, tag and truncation reject before connecting or invoking pg_restore', async () => {
  const original = await readFile(archive);
  const headerEnd = 12 + original.readUInt32BE(8);
  const variants = [
    { name: 'wrong-key', bytes: original, keyHex: randomBytes(32).toString('hex') },
    { name: 'ciphertext', bytes: Buffer.from(original), flip: headerEnd + 13 },
    { name: 'header', bytes: Buffer.from(original), flip: 25 },
    { name: 'tag', bytes: Buffer.from(original), flip: original.length - 1 },
    { name: 'truncated', bytes: original.subarray(0, original.length - 10) },
  ];
  for (const variant of variants) {
    if (variant.flip !== undefined) variant.bytes[variant.flip] ^= 1;
    const path = join(directory, variant.name + '.gcm');
    await writeFile(path, variant.bytes);
    const options = restoreOptions(path);
    await assert.rejects(restoreBackup({ ...options, keyHex: variant.keyHex || keyHex,
      connectionString: 'postgresql://invalid:invalid@127.0.0.1:1/unreachable_test',
      pgRestorePath: join(directory, 'must-never-execute') }), /authentication|Truncated|Invalid backup/);
    assert.equal((await maintenance.query('SELECT 1 FROM pg_database WHERE datname=$1',
      [options.targetDatabase])).rowCount, 0);
  }
});

test('existing targets and existing backup files are refused and preserved', async () => {
  const name = target();
  await maintenance.query('CREATE DATABASE ' + name);
  const url = new URL(connectionString);
  url.pathname = '/' + name;
  const sentinel = new pg.Client({ connectionString: url.href });
  await sentinel.connect();
  try {
    await sentinel.query("CREATE TABLE sentinel(value text); INSERT INTO sentinel VALUES('keep')");
    await assert.rejects(restoreBackup(restoreOptions(archive, name)), /already exists/);
    assert.equal((await sentinel.query('SELECT value FROM sentinel')).rows[0].value, 'keep');
  } finally {
    await sentinel.end();
  }
  const before = await readFile(archive);
  await assert.rejects(createBackup({ connectionString, outputPath: archive, keyHex,
    pgDumpPath: process.env.PG_DUMP_PATH }), /EEXIST/);
  assert.deepEqual(await readFile(archive), before);
});

test('restore utility failure removes only its newly created target', async () => {
  const options = restoreOptions();
  await assert.rejects(restoreBackup({ ...options, pgRestorePath: join(directory, 'missing-pg-restore') }),
    /utility could not be started/);
  assert.equal((await maintenance.query('SELECT 1 FROM pg_database WHERE datname=$1',
    [options.targetDatabase])).rowCount, 0);
});

test('CLI failures omit keys and database passwords and leave no plaintext archive', async () => {
  const secret = 'PasswordShouldNeverBePrinted';
  const wrongKey = randomBytes(32).toString('hex');
  const result = spawnSync(process.execPath, ['scripts/backup.mjs', 'restore', archive, target()], {
    env: { ...process.env, BACKUP_DATABASE_URL: 'postgresql://synthetic:' + secret + '@127.0.0.1:1/backup_test',
      BACKUP_KEY_HEX: wrongKey }, encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /authentication failed/);
  assert.ok(!result.stderr.includes(secret));
  assert.ok(!result.stderr.includes(keyHex));
  assert.ok(!result.stderr.includes(wrongKey));
  assert.equal(result.stdout, '');
  assert.ok(!(await readFile(archive)).includes(Buffer.from(password)));
});

after(async () => {
  await app?.close();
  await pool?.end();
  if (maintenance) {
    for (const name of targets) await maintenance.query('DROP DATABASE IF EXISTS ' + name + ' WITH (FORCE)');
    await maintenance.query('DROP DATABASE IF EXISTS ' + database + ' WITH (FORCE)');
    await maintenance.query('DROP ROLE IF EXISTS ' + runtimeRole);
    await maintenance.end();
  }
  if (directory) {
    const cleanup = await realpath(directory);
    assert.equal(dirname(cleanup), await realpath(tmpdir()));
    assert.ok(basename(cleanup).startsWith('gridline-backup-'));
    await rm(cleanup, { recursive: true, force: true });
  }
});
