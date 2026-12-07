import { observeWorker } from '../operations/audit';
import { Pool } from 'pg';

export async function runNoticeWorkerOnce(connectionString: string, limit = 100, signal?: AbortSignal) {
  if (signal?.aborted) return [];
  const pool = new Pool({ connectionString, max: 4, connectionTimeoutMillis: 3000,
    query_timeout: 3500, options: '-c statement_timeout=3000 -c lock_timeout=2000' });
  const results: { id: string; status: string }[] = [];
  try {
    return await observeWorker(pool, 'notice', async () => {
    const claimed = await pool.query<{ event_id: string; attempt: number }>('SELECT * FROM notice_claim($1)', [limit]);
    for (const row of claimed.rows) {
      if (signal?.aborted) break;
      try {
        const finished = await pool.query<{ done: boolean }>('SELECT notice_finish($1,$2,true,NULL) AS done', [row.event_id,row.attempt]);
        results.push({ id: row.event_id, status: finished.rows[0].done ? 'sent' : 'stale' });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        console.error('站内通知投递失败',row.event_id,error);
        try { await pool.query('SELECT notice_finish($1,$2,false,$3)', [row.event_id,row.attempt,reason.slice(0,1000)]); }
        catch (markError) { console.error('通知投递失败记录失败',row.event_id,markError); }
        results.push({ id: row.event_id, status: 'failed' });
      }
    }
    return results;
  });
  } finally { await pool.end(); }
}
