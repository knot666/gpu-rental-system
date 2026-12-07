import { runNoticeWorkerOnce } from '../apps/api/dist/worker/notice-worker.js';
import { setTimeout as delay } from 'node:timers/promises';

const url = process.env.NOTICE_WORKER_DATABASE_URL;
if (!url) throw new Error('缺少 NOTICE_WORKER_DATABASE_URL（独立受限 Worker 账号）');
const interval = Math.max(1000,Math.min(30000,Number(process.env.NOTICE_WORKER_POLL_MS)||3000));
const shutdown = new globalThis.AbortController();
for (const name of ['SIGINT','SIGTERM']) process.once(name,()=>shutdown.abort());
while (!shutdown.signal.aborted) {
  try {
    const results = await runNoticeWorkerOnce(url,100,shutdown.signal);
    if (results.length) process.stdout.write(`${JSON.stringify(results)}\n`);
  } catch (error) { console.error('通知任务扫描失败，将在下一轮重试',error); }
  try { await delay(interval,undefined,{signal:shutdown.signal}); } catch { break; }
}
