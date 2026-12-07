import { observeWorker } from '../operations/audit';
/** One bounded retention pass. Every claim commits before the domain transaction. */
import { Pool } from 'pg';

export async function runRetentionWorkerOnce(connectionString:string,limit=100,signal?:AbortSignal) {
  const pool=new Pool({connectionString,max:4,connectionTimeoutMillis:3000,
    query_timeout:3500,options:'-c statement_timeout=3000 -c lock_timeout=2000'});
  const results:{kind:string;id:string;status:string}[]=[];
  try {
    return await observeWorker(pool, 'retention', async () => {
    await pool.query('SELECT retention_scan($1)',[limit]);
    const notices=await pool.query<{notice_id:string;attempt:number}>(
      'SELECT * FROM retention_claim_notices($1)',[limit]);
    for(const notice of notices.rows) {
      if(signal?.aborted) break;
      try {
        const done=await pool.query<{done:boolean}>(
          'SELECT retention_finish_notice($1,$2,true,NULL) AS done',[notice.notice_id,notice.attempt]);
        results.push({kind:'notice',id:notice.notice_id,status:done.rows[0].done?'sent':'stale'});
      } catch(error) {
        const detail=error instanceof Error?error.message:String(error);
        console.error('保留提醒投递失败',notice.notice_id,error);
        try { await pool.query('SELECT retention_finish_notice($1,$2,false,$3)',
          [notice.notice_id,notice.attempt,detail.slice(0,1000)]); }
        catch(markError){console.error('保留提醒失败记录失败',notice.notice_id,markError);}
        results.push({kind:'notice',id:notice.notice_id,status:'error'});
      }
    }
    const claims=await pool.query<{instance_id:string;attempt:string}>(
      'SELECT * FROM retention_claim_cleanup($1)',[limit]);
    for(const claim of claims.rows) {
      if(signal?.aborted) break;
      try {
        const done=await pool.query<{result:{dataState:string}}>(
          'SELECT retention_process_cleanup($1,$2) AS result',[claim.instance_id,claim.attempt]);
        results.push({kind:'cleanup',id:claim.instance_id,status:done.rows[0].result.dataState});
      } catch(error) {
        const detail=error instanceof Error?error.message:String(error);
        console.error('保留到期清理失败',claim.instance_id,error);
        try { await pool.query('SELECT retention_cleanup_failure($1,$2,$3)',
          [claim.instance_id,claim.attempt,detail]); }
        catch(markError){console.error('清理失败告警记录失败',claim.instance_id,markError);}
        results.push({kind:'cleanup',id:claim.instance_id,status:'error'});
      }
    }
    return results;
  });
  } finally {await pool.end();}
}
