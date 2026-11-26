import { readFileSync } from 'node:fs';
import pg from 'pg';

const [migration, confirmation] = process.argv.slice(2);
if (!['001_auth.sql', '002_auth_runtime.sql'].includes(migration)) throw new Error('只允许显式回滚身份迁移');
if (!process.env.MIGRATION_DATABASE_URL) throw new Error('缺少 MIGRATION_DATABASE_URL');
const client = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
await client.connect();
try {
  const dbName = (await client.query('SELECT current_database() AS name')).rows[0].name;
  if (!/_(dev|test)$/.test(dbName) || confirmation !== dbName) throw new Error('仅允许在 *_dev 或 *_test 库回滚，并须再次输入准确库名');
  const version = Number((await client.query('SHOW server_version_num')).rows[0].server_version_num);
  if (version < 180000 || version >= 190000) throw new Error('回滚要求 PostgreSQL 18.x');
  await client.query('SELECT pg_advisory_lock(7349501)');
  await client.query('BEGIN');
  try {
    const applied = await client.query('SELECT 1 FROM schema_migrations WHERE name=$1 FOR UPDATE', [migration]);
    if (!applied.rowCount) throw new Error('该迁移未应用');
    const later = await client.query('SELECT 1 FROM schema_migrations WHERE name > $1 LIMIT 1', [migration]);
    if (later.rowCount) throw new Error('请先回滚后续迁移');
    await client.query(readFileSync(`db/rollbacks/${migration}`, 'utf8'));
    await client.query('DELETE FROM schema_migrations WHERE name=$1', [migration]);
    await client.query('COMMIT');
    process.stdout.write(`已在 ${dbName} 回滚 ${migration}\n`);
  } catch (error) { await client.query('ROLLBACK'); throw error; }
} finally {
  await client.query('SELECT pg_advisory_unlock(7349501)').catch(() => undefined);
  await client.end();
}
