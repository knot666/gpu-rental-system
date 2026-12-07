import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { importAudit, persistEvent, safeErrorCode } from '../apps/api/dist/operations/audit.js';

const connectionString = process.env.RENTAL_WORKER_DATABASE_URL;
if (!connectionString) throw new Error('缺少受限 Worker 数据库连接');
const pool = new pg.Pool({ connectionString, max: 1, connectionTimeoutMillis: 3000,
  query_timeout: 20000, options: '-c statement_timeout=15000 -c lock_timeout=3000' });
const shutdown = new globalThis.AbortController();
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => shutdown.abort());
try {
  while (!shutdown.signal.aborted) {
    try {
      await importAudit(pool);
      const result = await pool.query("SELECT reconciliation_run(NULL,$1,'Worker 启动及周期恢复核对') AS result", [randomUUID()]);
      const count = result.rows[0].result.findings.length;
      persistEvent({ component: 'reconciliation', operation: 'reconciliation', outcome: count ? 'error' : 'ok', detail: { findings: count } });
      await pool.query('SELECT operational_heartbeat($1,$2,$3)', ['reconciliation', count === 0, { findings: count }]);
    } catch (error) {
      persistEvent({ component: 'reconciliation', operation: 'reconciliation', outcome: 'error', errorCode: safeErrorCode(error) });
    }
    try { await delay(30000, undefined, { signal: shutdown.signal }); }
    catch { break; }
  }
} finally { await pool.end(); }
