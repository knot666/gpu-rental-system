import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { open, readFile, unlink } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import pg from 'pg';

const magic = Buffer.from('GLBK0001');
const identifier = value => '"' + value.replaceAll('"', '""') + '"';
const sha256 = value => createHash('sha256').update(value).digest('hex');

function encryptionKey(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/i.test(value)) {
    throw new Error('BACKUP_KEY_HEX must contain exactly 64 hexadecimal characters');
  }
  return Buffer.from(value, 'hex');
}

function databaseUrl(value, database) {
  const url = new URL(value);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || url.pathname === '/') {
    throw new Error('A PostgreSQL connection URL with a database is required');
  }
  if (database) url.pathname = '/' + database;
  return url;
}

function postgresEnvironment(url) {
  // Credentials travel only in the child environment, never command arguments or files.
  const env = {};
  for (const name of ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return { ...env, PGHOST: url.hostname.replace(/^\[|\]$/g, ''), PGPORT: url.port || '5432',
    PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: decodeURIComponent(url.pathname.slice(1)), PGSSLMODE: url.searchParams.get('sslmode') || 'prefer',
    PGCONNECT_TIMEOUT: '10' };
}

async function runPostgres(executable, args, url, input) {
  return new Promise((accept, reject) => {
    const output = [];
    const child = spawn(executable, args, { env: postgresEnvironment(url), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    child.stdout.on('data', chunk => output.push(chunk));
    // PostgreSQL diagnostics may contain private row values. Do not propagate them to logs.
    child.stderr.resume();
    child.on('error', () => reject(new Error('PostgreSQL utility could not be started')));
    child.stdin.on('error', () => reject(new Error('PostgreSQL utility input failed')));
    child.on('close', code => {
      if (code === 0) accept(Buffer.concat(output));
      else reject(new Error(`PostgreSQL utility failed with exit code ${code}`));
    });
    child.stdin.end(input);
  });
}

async function requirePostgres18(client) {
  const result = await client.query('SHOW server_version_num');
  const version = Number(result.rows[0].server_version_num);
  if (version < 180000 || version >= 190000) throw new Error('Backup and restore require PostgreSQL 18');
}

export async function databaseSummary(client) {
  await client.query("SET LOCAL TIME ZONE 'UTC'");
  const tables = (await client.query(`SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p') ORDER BY c.relname`)).rows;
  const tableSummaries = [];
  for (const { name } of tables) {
    const result = await client.query(`SELECT count(*)::text AS rows,
      encode(sha256(convert_to(coalesce(string_agg(row_digest,'' ORDER BY row_digest),''),'UTF8')),'hex') AS sha256
      FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_digest
        FROM public.${identifier(name)} t) hashed`);
    tableSummaries.push({ table: name, ...result.rows[0] });
  }
  const constraints = (await client.query(`SELECT c.relname AS table,k.conname AS name,k.contype AS type,
    pg_get_constraintdef(k.oid) AS definition,k.condeferrable AS deferrable,k.condeferred AS deferred,k.convalidated AS validated
    FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' ORDER BY c.relname,k.conname`)).rows;
  const triggers = (await client.query(`SELECT c.relname AS table,t.tgname AS name,t.tgenabled AS enabled,
    pg_get_triggerdef(t.oid) AS definition FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal
    ORDER BY c.relname,t.tgname`)).rows;
  return { tables: tableSummaries, constraints, triggers };
}

async function createBackupCore({ connectionString, outputPath, keyHex, pgDumpPath = 'pg_dump' }) {
  const key = encryptionKey(keyHex);
  const url = databaseUrl(connectionString);
  const client = new pg.Client({ connectionString: url.href });
  let file;
  let dump;
  let created = false;
  let completed = false;
  try {
    // Exclusive creation refuses existing artifacts and protects them from accidental replacement.
    file = await open(outputPath, 'wx', 0o600);
    created = true;
    await client.connect();
    await requirePostgres18(client);
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const snapshot = (await client.query('SELECT pg_export_snapshot() AS snapshot')).rows[0].snapshot;
    const summary = await databaseSummary(client);
    dump = await runPostgres(pgDumpPath, ['--format=custom', '--compress=6', '--no-owner', `--snapshot=${snapshot}`], url);
    await client.query('COMMIT');
    const manifest = { format: 'gridline-pg18-aes256gcm', version: 1, createdAt: new Date().toISOString(),
      dumpBytes: dump.length, dumpSha256: sha256(dump), summary };
    const metadata = Buffer.from(JSON.stringify(manifest));
    const size = Buffer.alloc(4); size.writeUInt32BE(metadata.length);
    const authenticatedHeader = Buffer.concat([magic, size, metadata]);
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(authenticatedHeader);
    const ciphertext = Buffer.concat([cipher.update(dump), cipher.final()]);
    const encrypted = Buffer.concat([authenticatedHeader, nonce, ciphertext, cipher.getAuthTag()]);
    await file.writeFile(encrypted);
    await file.sync();
    completed = true;
    return { outputPath, encryptedBytes: encrypted.length, dumpSha256: manifest.dumpSha256,
      tables: summary.tables.map(({ table, rows }) => ({ table, rows })) };
  } finally {
    key.fill(0);
    dump?.fill(0);
    await client.end().catch(() => undefined);
    await file?.close();
    if (created && !completed) await unlink(outputPath).catch(() => undefined);
  }
}

async function authenticateBackup(inputPath, keyHex) {
  const key = encryptionKey(keyHex);
  try {
    const encrypted = await readFile(inputPath);
    if (encrypted.length < 40 || !encrypted.subarray(0,8).equals(magic)) throw new Error('Invalid backup format');
    const metadataSize = encrypted.readUInt32BE(8);
    const headerEnd = 12 + metadataSize;
    if (metadataSize > 16 * 1024 * 1024 || headerEnd + 28 >= encrypted.length) throw new Error('Truncated backup');
    const decipher = createDecipheriv('aes-256-gcm', key, encrypted.subarray(headerEnd,headerEnd+12));
    decipher.setAAD(encrypted.subarray(0,headerEnd));
    decipher.setAuthTag(encrypted.subarray(-16));
    let dump;
    try {
      dump = Buffer.concat([decipher.update(encrypted.subarray(headerEnd+12,-16)),decipher.final()]);
    } catch {
      throw new Error('Backup authentication failed');
    }
    const manifest = JSON.parse(encrypted.subarray(12,headerEnd).toString('utf8'));
    if (manifest.format !== 'gridline-pg18-aes256gcm' || manifest.version !== 1 ||
        dump.length !== manifest.dumpBytes || sha256(dump) !== manifest.dumpSha256) {
      throw new Error('Backup manifest verification failed');
    }
    return { manifest, dump };
  } finally {
    key.fill(0);
  }
}

async function restoreBackupCore({ connectionString, inputPath, keyHex, targetDatabase,
  pgRestorePath = 'pg_restore' }) {
  // Authenticate the complete archive before even connecting to the target server.
  const { manifest, dump } = await authenticateBackup(inputPath, keyHex);
  const target = targetDatabase || `gridline_restore_${randomBytes(6).toString('hex')}_test`;
  if (!/^[a-z][a-z0-9_]{0,55}_test$/.test(target)) throw new Error('Restore target must be a new isolated _test database');
  const maintenance = new pg.Client({ connectionString: databaseUrl(connectionString,'postgres').href });
  const restoredUrl = databaseUrl(connectionString,target);
  const restored = new pg.Client({ connectionString: restoredUrl.href });
  let created = false;
  let verified = false;
  try {
    await maintenance.connect();
    await requirePostgres18(maintenance);
    if ((await maintenance.query('SELECT 1 FROM pg_database WHERE datname=$1',[target])).rowCount) {
      throw new Error('Restore target already exists');
    }
    await maintenance.query(`CREATE DATABASE ${identifier(target)} TEMPLATE template0`);
    created = true;
    await runPostgres(pgRestorePath, ['--single-transaction','--exit-on-error','--no-owner','--dbname',target], restoredUrl, dump);
    await restored.connect();
    await restored.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const summary = await databaseSummary(restored);
    if (JSON.stringify(summary) !== JSON.stringify(manifest.summary)) throw new Error('Restored summary or constraints differ from the backup snapshot');
    if (summary.constraints.some(constraint => !constraint.validated)) throw new Error('Restored database contains unvalidated constraints');
    const findings = (await restored.query('SELECT * FROM reconciliation_findings()')).rows;
    if (findings.length) throw new Error(`Restored reconciliation found ${findings.length} differences`);
    await restored.query('SET CONSTRAINTS ALL IMMEDIATE');
    await restored.query('COMMIT');
    verified = true;
    return { database: target, dumpSha256: manifest.dumpSha256, reconciliationFindings: 0,
      constraintCount: summary.constraints.length, triggerCount: summary.triggers.length,
      tables: summary.tables.map(({ table, rows }) => ({ table, rows })) };
  } finally {
    dump.fill(0);
    await restored.end().catch(() => undefined);
    try {
      if (created && !verified) await maintenance.query(`DROP DATABASE ${identifier(target)} WITH (FORCE)`);
    } finally {
      await maintenance.end().catch(() => undefined);
    }
  }
}

export async function createBackup(options) {
  return auditedBackup('backup', () => createBackupCore(options));
}

export async function restoreBackup(options) {
  return auditedBackup('restore', () => restoreBackupCore(options));
}

async function auditedBackup(operation, work) {
  const { persistEvent, safeErrorCode } = await import('../apps/api/dist/operations/audit.js');
  try {
    const result = await work();
    persistEvent({ component: 'backup', operation, outcome: 'ok', detail: {
      dumpSha256: result.dumpSha256, tableCount: result.tables.length,
      ...(operation === 'restore' ? { reconciliationFindings: result.reconciliationFindings, constraintCount: result.constraintCount } : {}),
    } });
    return result;
  } catch (error) {
    persistEvent({ component: 'backup', operation, outcome: 'error', errorCode: safeErrorCode(error) });
    throw error;
  }
}

async function main() {
  const [command, path, targetDatabase] = process.argv.slice(2);
  const common = { connectionString: process.env.BACKUP_DATABASE_URL, keyHex: process.env.BACKUP_KEY_HEX };
  if (!path || !['create','restore'].includes(command)) throw new Error('Use backup.mjs create <encrypted-file> or restore <encrypted-file> [new_database_test]');
  const result = command === 'create'
    ? await createBackup({ ...common, outputPath: path, pgDumpPath: process.env.PG_DUMP_PATH || 'pg_dump' })
    : await restoreBackup({ ...common, inputPath: path, targetDatabase, pgRestorePath: process.env.PG_RESTORE_PATH || 'pg_restore' });
  process.stdout.write(JSON.stringify(result) + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    // Deliberately omit raw libpq errors, environment values and process command lines.
    process.stderr.write(`Backup operation failed (${error instanceof Error && /^(Backup|Invalid backup|Truncated backup|Restore target|Restored|Use backup|BACKUP_KEY|PostgreSQL utility|Backup and restore)/.test(error.message) ? error.message : 'database or file operation'})\n`);
    process.exitCode = 1;
  });
}
