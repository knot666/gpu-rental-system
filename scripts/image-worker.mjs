import { runImageWorkerOnce } from '../apps/api/dist/worker/image-worker.js';
import { setTimeout as delay } from 'node:timers/promises';
const url=process.env.IMAGE_WORKER_DATABASE_URL;
if(!url) throw new Error('缺少 IMAGE_WORKER_DATABASE_URL（独立受限 Worker 账号）');
const interval=Math.max(1000,Math.min(30000,Number(process.env.IMAGE_WORKER_POLL_MS)||3000));
const shutdown=new globalThis.AbortController();
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>shutdown.abort());
while(!shutdown.signal.aborted){
 try { const result=await runImageWorkerOnce(url,100,shutdown.signal);
  if(result.length)process.stdout.write(`${JSON.stringify(result)}\n`);
 }catch(error){console.error('镜像扫描失败，将在下一轮重试',error)}
 if(shutdown.signal.aborted)break;
 try{await delay(interval,undefined,{signal:shutdown.signal})}catch{break}
}
