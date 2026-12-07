import { observeWorker } from '../operations/audit';
/** Repeatable simulated sampler and separate idle-reclaim claim processor. */
import { Pool } from 'pg';

function sample(rentalId: string, seq: bigint, runState: string) {
  if (runState !== 'gpu_running') return { util: 0, active: false, memory: 0, read: false, write: false };
  let hash = 2166136261;
  for (const char of rentalId) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  const phase = Number((seq + BigInt(hash % 720)) % 720n);
  const active = phase >= 360;
  return { util: active ? 10 + (hash % 71) : 0, active, memory: 256 + (hash % 8192), read: active && phase % 4 === 0, write: active && phase % 7 === 0 };
}

export async function runMonitorWorkerOnce(connectionString: string, limit = 100, signal?: AbortSignal) {
  const pool = new Pool({ connectionString, max: 4, connectionTimeoutMillis: 3000,
    query_timeout: 3500, options: '-c statement_timeout=3000 -c lock_timeout=2000' });
  const results: { id: string; status: string }[] = [];
  try {
    return await observeWorker(pool, 'monitor', async () => {
    // Preserve PostgreSQL microseconds; node-postgres Date would truncate the first sample below starts_at.
    const targets = await pool.query<{id:string;seq:string;sampled_at:string;run_state:string}>(
      'SELECT id,seq,sampled_at::text,run_state FROM monitor_sample_targets($1)',[limit]);
    for (const row of targets.rows) {
      if (signal?.aborted) break;
      const values = sample(row.id,BigInt(row.seq),row.run_state);
      try {
        const recorded = await pool.query<{accepted:boolean}>('SELECT monitor_record($1,$2,$3,$4,$5,$6,$7,$8,true,true,true,true,true) AS accepted',
          [row.id,row.seq,row.sampled_at,values.util,values.active,values.memory,values.read,values.write]);
        if (!recorded.rows[0].accepted) {
          await pool.query('SELECT monitor_mark_failure($1,NULL,$2)',[row.id,`采样被拒绝：序号 ${row.seq}`]);
          results.push({id:row.id,status:'sample_rejected'});
        }
      } catch (error) {
        console.error('模拟监测采样失败',row.id,error);
        try { await pool.query('SELECT monitor_mark_failure($1,NULL,$2)',[row.id,error instanceof Error?error.message:String(error)]); }
        catch (markError) { console.error('监测采样故障审计失败',row.id,markError); }
        results.push({id:row.id,status:'sample_error'});
      }
    }
    const claims = await pool.query<{id:string;attempt:string}>('SELECT * FROM monitor_due_ids($1)',[limit]);
    for (const row of claims.rows) {
      if (signal?.aborted) break;
      try {
        const result = await pool.query<{result:{status:string}}>('SELECT monitor_process($1,$2) AS result',[row.id,row.attempt]);
        results.push({id:row.id,status:result.rows[0].result.status});
      } catch (error) {
        console.error('空闲回收失败',row.id,error);
        try { await pool.query('SELECT monitor_mark_failure($1,$2,$3)',
          [row.id,row.attempt,error instanceof Error?error.message:String(error)]); }
        catch (markError) { console.error('监测故障审计失败',row.id,markError); }
        results.push({id:row.id,status:'error'});
      } finally {
        try { await pool.query('SELECT monitor_release_claim($1,$2)',[row.id,row.attempt]); }
        catch (error) { console.error('监测租约释放失败',row.id,error); }
      }
    }
    return results;
  });
  } finally { await pool.end(); }
}
