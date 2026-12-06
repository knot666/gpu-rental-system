import { runMonitorWorkerOnce } from '../apps/api/dist/worker/monitor-worker.js';
import { setTimeout as delay } from 'node:timers/promises';
const url=process.env.RENTAL_WORKER_DATABASE_URL;
if(!url) throw new Error('缺少 RENTAL_WORKER_DATABASE_URL');
const shutdown=new globalThis.AbortController();
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>shutdown.abort());
while(!shutdown.signal.aborted){
 try { const result=await runMonitorWorkerOnce(url,100,shutdown.signal);if(result.length)process.stdout.write(`${JSON.stringify(result)}\n`); }
 catch(error){console.error('监测扫描失败，将在下一轮重试',error)}
 try { await delay(30000,undefined,{signal:shutdown.signal}); } catch { break; }
}
