import { observeWorker } from '../operations/audit';
/** 受限账号运行的单次租借任务扫描；重复执行由订单行锁及累计账务状态去重。 */
import { Pool } from 'pg';
export async function runRentalWorkerOnce(connectionString: string, limit = 100, signal?: AbortSignal) {
  // Bound connection and server-side lock waits so shutdown cannot hang on a queued transaction.
  const pool = new Pool({ connectionString, max: 4, connectionTimeoutMillis: 3000,
    query_timeout: 3500, options: '-c statement_timeout=3000 -c lock_timeout=2000' });
  try {
    return await observeWorker(pool, 'rental', async () => {
    const due = await pool.query<{ id: string; attempt: string }>('SELECT * FROM rental_due_ids($1)',[limit]);
    const results: { id: string; status: string }[] = [];
    for (const row of due.rows) {
      if (signal?.aborted) break;
      try {
        const result = await pool.query<{ result: { status: string } }>('SELECT rental_process_due($1) AS result',[row.id]);
        results.push({ id: row.id, status: result.rows[0].result.status });
      } catch (error) {
        console.error('租借任务处理失败',row.id,error);
        // 原账务命令已经回滚；独立事务保全权益并持久记录事件。数据库全不可用时仅能记录进程日志。
        try {
          await pool.query('SELECT rental_mark_worker_failure($1,$2,$3)',
            [row.id,row.attempt,error instanceof Error ? error.message : String(error)]);
        } catch (markError) { console.error('租借待核事件持久化失败',row.id,markError); }
        results.push({ id: row.id, status: 'error' });
      } finally {
        try { await pool.query('SELECT rental_release_claim($1,$2)',[row.id,row.attempt]); }
        catch (error) { console.error('租借任务租约释放失败',row.id,error); }
      }
    }
    return results;
  });
  } finally { await pool.end(); }
}
