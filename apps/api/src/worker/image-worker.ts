import { observeWorker } from '../operations/audit';
/** Aggregate image billing scan. Database account locks make retries idempotent. */
import { Pool } from 'pg';

export async function runImageWorkerOnce(connectionString: string, limit = 100, signal?: AbortSignal) {
  const pool = new Pool({ connectionString, max: 2, connectionTimeoutMillis: 3000,
    query_timeout: 3500, options: '-c statement_timeout=3000 -c lock_timeout=2000' });
  try {
    return await observeWorker(pool, 'image', async () => {
    const due = await pool.query<{ user_id: string; frozen: boolean; claim_token: string }>('SELECT * FROM image_due_users($1)',[limit]);
    const results: { userId: string; status: string }[] = [];
    for (const row of due.rows) {
      if (signal?.aborted) break;
      try {
        const sql = row.frozen ? 'SELECT image_resume($1) AS result' : 'SELECT image_bill($1) AS result';
        const result = await pool.query<{ result: { frozen?: boolean; resumed?: boolean } }>(sql,[row.user_id]);
        await pool.query('SELECT image_billing_attempt_finished($1,$2,true)',[row.user_id,row.claim_token]);
        results.push({userId:row.user_id,status:row.frozen
          ? result.rows[0].result.resumed ? 'resumed' : 'frozen'
          : result.rows[0].result.frozen ? 'frozen' : 'billed'});
      } catch (error) {
        console.error('镜像计费任务失败',row.user_id,error);
        try { await pool.query('SELECT image_billing_attempt_finished($1,$2,false)',[row.user_id,row.claim_token]); }
        catch (markError) { console.error('镜像计费重试状态更新失败',row.user_id,markError); }
        results.push({userId:row.user_id,status:'error'});
      }
    }
    return results;
  });
  } finally { await pool.end(); }
}
