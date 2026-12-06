import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID, scrypt as scryptCallback } from 'node:crypto';
import pg from 'pg';
import { performance } from 'node:perf_hooks';
import { setTimeout, clearTimeout } from 'node:timers';
const source=process.env.TEST_DATABASE_URL;
if (!source) throw new Error('租借集成测试要求独立 PostgreSQL 18 TEST_DATABASE_URL');
process.env.ENABLE_INTERNAL_RENTAL='true';process.env.APP_ORIGIN='http://localhost:5173';process.env.SESSION_SECRET='catalog-integration-secret-'.repeat(3);
const password='TestPassword-2026!';
let owner,maintenance,pool,runtime,worker,workerConnectionString,app,base,role,workerRole,student,admin,studentAuth,adminAuth;
async function seed(kind) {
 const id=randomUUID(),email=`rental.${kind}.${randomBytes(6).toString('hex')}@example.test`,salt=randomBytes(32);
 const encoded=await new Promise((resolve,reject)=>scryptCallback(password,salt,64,{N:16384,r:8,p:1,maxmem:64*1024*1024},(e,d)=>e?reject(e):resolve(d)));
 await pool.query('INSERT INTO auth_users(id,email,password_hash) VALUES($1,$2,$3)',[id,email,`scrypt$16384$8$1$${salt.toString('base64')}$${encoded.toString('base64')}`]);
 await pool.query('INSERT INTO auth_user_roles(user_id,role) VALUES($1,$2)',[id,kind]);return {id,email};
}
async function login(user) {
 const initial=await fetch(`${base}/api/v1/auth/csrf`),data=await initial.json();
 const response=await fetch(`${base}/api/v1/auth/login`,{method:'POST',headers:{Cookie:initial.headers.getSetCookie()[0].split(';')[0],Origin:process.env.APP_ORIGIN,'X-CSRF-Token':data.csrfToken,'Content-Type':'application/json'},body:JSON.stringify({email:user.email,password})});
 assert.equal(response.status,201);return {cookie:response.headers.getSetCookie()[0].split(';')[0],csrf:(await response.json()).csrfToken};
}
async function call(path,auth,body,key=randomUUID()) {
 const response=await fetch(`${base}/api/v1/student/rentals${path}`,{method:body===undefined?'GET':'POST',headers:{Cookie:auth.cookie,...(body===undefined?{}:{Origin:process.env.APP_ORIGIN,'X-CSRF-Token':auth.csrf,'Content-Type':'application/json','Idempotency-Key':key})},body:body===undefined?undefined:JSON.stringify(body)});
 return {status:response.status,data:await response.json()};
}
before(async()=>{
 const input=new URL(source);assert.match(input.pathname,/^\/[a-z0-9_]+_test$/);
 owner=`gridline_rental_${randomBytes(6).toString('hex')}_test`;
 const url=new URL(source);url.pathname='/postgres';maintenance=new pg.Client({connectionString:url.toString()});await maintenance.connect();await maintenance.query(`CREATE DATABASE ${owner}`);
 input.pathname=`/${owner}`;pool=new pg.Pool({connectionString:input.toString()});
 execFileSync(process.execPath,['scripts/migrate.mjs'],{env:{...process.env,MIGRATION_DATABASE_URL:input.toString()}});
 role=`gridline_rental_it_${randomBytes(5).toString('hex')}`;const secret=randomBytes(32).toString('hex');
 await pool.query(`CREATE ROLE ${role} LOGIN PASSWORD '${secret}'`);await pool.query(`GRANT gridline_runtime TO ${role}`);
 input.username=role;input.password=secret;process.env.DATABASE_URL=input.toString();runtime=new pg.Pool({connectionString:process.env.DATABASE_URL});
 workerRole=`gridline_rental_worker_${randomBytes(5).toString('hex')}`;const workerSecret=randomBytes(32).toString('hex');
 await pool.query(`CREATE ROLE ${workerRole} LOGIN PASSWORD '${workerSecret}'`);await pool.query(`GRANT gridline_rental_worker TO ${workerRole}`);
 input.username=workerRole;input.password=workerSecret;worker=new pg.Pool({connectionString:input.toString()});
 workerConnectionString=input.toString();
 student=await seed('student');admin=await seed('admin');
 const {start}=await import('../apps/api/dist/main.js');app=await start(0);base=await app.getUrl();
 studentAuth=await login(student);adminAuth=await login(admin);
 const response=await fetch(`${base}/api/v1/admin/wallet/grants`,{method:'POST',headers:{Cookie:adminAuth.cookie,Origin:process.env.APP_ORIGIN,'X-CSRF-Token':adminAuth.csrf,'Content-Type':'application/json','Idempotency-Key':randomUUID()},body:JSON.stringify({targetUserId:student.id,amountMinor:'100000',reason:'租借测试'})});
 assert.equal(response.status,201,await response.text());
});
after(async()=>{await app?.close();await runtime?.end();await worker?.end();await pool?.end();if(maintenance){if(owner)await maintenance.query(`DROP DATABASE IF EXISTS ${owner} WITH (FORCE)`);if(role)await maintenance.query(`DROP ROLE IF EXISTS ${role}`);if(workerRole)await maintenance.query(`DROP ROLE IF EXISTS ${workerRole}`);await maintenance.end();}});
test('模拟监测五小时证据、越权、重领和结算幂等',async()=>{
 const quote=(await call('/quote/s01?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',studentAuth)).data;
 const order=await call('',studentAuth,{mode:'hour',serverId:'s01',gpu:1,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:quote.priceVersionId,templateVersionId:quote.templateVersionId});
 assert.equal(order.status,201,JSON.stringify(order.data));const id=order.data.id;
 const empty=await call(`/${id}/monitor`,studentAuth);assert.equal(empty.status,200);assert.equal(empty.data.evidence.eligible,false);
 const other=await seed('student');const otherAuth=await login(other);assert.equal((await call(`/${id}/monitor`,otherAuth)).status,404);
 await assert.rejects(runtime.query('SELECT * FROM monitor_samples'),/permission denied/);
 const start=new Date(Date.now()-5*3600000-10000);
 await pool.query('UPDATE hourly_rentals SET starts_at=$2,accounted_through=$2,paid_through=clock_timestamp()+interval \'2 minutes\' WHERE id=$1',[id,start]);
 // The migration owner injects historical evidence in this isolated database; production Worker records one sample/minute.
 const first=new Date(Date.now()-5*3600000);
 await pool.query(`INSERT INTO monitor_samples(rental_id,seq,sampled_at,compute_util,compute_active,memory_mib,memory_read_active,memory_write_active,
  util_valid,compute_valid,memory_valid,read_valid,write_valid)
  SELECT $1,g+1,$2::timestamptz+g*interval '1 minute',0,false,1024,false,false,true,true,true,true,true
  FROM generate_series(0,299) g`,[id,first]);
 const before=await pool.query('SELECT monitor_evidence($1) AS evidence',[id]);
 assert.equal(before.rows[0].evidence.eligible,false);
 await pool.query(`INSERT INTO monitor_samples(rental_id,seq,sampled_at,compute_util,compute_active,memory_mib,memory_read_active,memory_write_active,
  util_valid,compute_valid,memory_valid,read_valid,write_valid)
  VALUES($1,301,$2,0,false,1024,false,false,true,true,true,true,true)`,[id,new Date(first.getTime()+300*60000)]);
 const claim=await worker.query('SELECT * FROM monitor_due_ids(10)');const picked=claim.rows.find(row=>row.id===id);assert.ok(picked);
 const processed=await worker.query('SELECT monitor_process($1,$2) AS result',[id,picked.attempt]);assert.equal(processed.rows[0].result.status,'ended');
 const again=await worker.query('SELECT monitor_process($1,$2) AS result',[id,picked.attempt]);assert.equal(again.rows[0].result.status,'skipped');
 const row=(await pool.query('SELECT status,end_reason,ended_at FROM hourly_rentals WHERE id=$1',[id])).rows[0];
 assert.equal(row.end_reason,'idle_reclaimed');assert.equal(row.status,'ended');
 const instance=(await pool.query('SELECT data_state,retained_until FROM rental_instances WHERE id=(SELECT instance_id FROM hourly_rentals WHERE id=$1)',[id])).rows[0];
 assert.equal(instance.data_state,'retained');assert.equal(instance.retained_until.getTime()-row.ended_at.getTime(),15*86400000);
 assert.equal((await pool.query("SELECT count(*)::int AS n FROM rental_audit WHERE rental_id=$1 AND event='idle_reclaimed'",[id])).rows[0].n,1);
 assert.equal((await pool.query('SELECT amount_minor FROM rental_reservations WHERE rental_id=$1',[id])).rows[0].amount_minor,'0');
});
test('缺测、失效、活动和时间戳冲突清零，监测故障不改账务状态',async()=>{
 const quote=(await call('/quote/s01?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',studentAuth)).data;
 const order=await call('',studentAuth,{mode:'hour',serverId:'s01',gpu:1,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:quote.priceVersionId,templateVersionId:quote.templateVersionId});
 assert.equal(order.status,201,JSON.stringify(order.data));const id=order.data.id;
 const origin=new Date(Date.now()-11*60000);
 await pool.query('UPDATE hourly_rentals SET starts_at=$2,accounted_through=$2 WHERE id=$1',[id,new Date(origin.getTime()-1000)]);
 const insert=async(seq,minutes,util=0,compute=false,memory=1024,read=false,write=false)=>pool.query(`INSERT INTO monitor_samples(rental_id,seq,sampled_at,compute_util,compute_active,memory_mib,memory_read_active,memory_write_active,util_valid,compute_valid,memory_valid,read_valid,write_valid)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8,$4::numeric IS NOT NULL,$5::boolean IS NOT NULL,$6::bigint IS NOT NULL,$7::boolean IS NOT NULL,$8::boolean IS NOT NULL)`,[id,seq,new Date(origin.getTime()+minutes*60000),util,compute,memory,read,write]);
 const evidence=async()=>(await pool.query('SELECT monitor_evidence($1) AS e',[id])).rows[0].e;
 await insert(1,0);await insert(2,1);await insert(3,3);assert.equal((await evidence()).reason,'missing_or_stale');
 await insert(4,9);assert.equal((await evidence()).idleSeconds,0);
 await insert(5,10,null,false,1024,false,false);assert.equal((await evidence()).reason,'invalid_metrics');
 await insert(6,10.5,25,true,1024,false,false);assert.equal((await evidence()).reason,'activity');
 await insert(7,10.7,0,false,1024,false,false);assert.equal((await evidence()).reason,'idle');
 await insert(8,10.7,10,false,1024,false,false);assert.equal((await evidence()).reason,'conflict');
 const late=await worker.query('SELECT monitor_record($1,2,$2,1,false,1024,false,false,true,true,true,true,true) AS accepted',
  [id,new Date(origin.getTime()+60000)]);
 assert.equal(late.rows[0].accepted,false);assert.equal((await evidence()).reason,'late_or_conflicting_sequence');
 const monitor=await call(`/${id}/monitor`,studentAuth);assert.equal(monitor.status,200);
 assert.ok(monitor.data.samples.some(sample=>sample.conflict));
 await pool.query('INSERT INTO monitor_claims(rental_id,attempts) VALUES($1,1)',[id]);
 await worker.query('SELECT monitor_mark_failure($1,1,$2)',[id,'模拟故障']);
 assert.equal((await evidence()).reason,'worker_error');
 const alertResponse=await fetch(`${base}/api/v1/admin/monitor-alerts`,{headers:{Cookie:adminAuth.cookie}});
 assert.equal(alertResponse.status,200);
 assert.ok((await alertResponse.json()).alerts.some(alert=>alert.rentalId===id&&alert.resolvedAt===null&&alert.phase==='reclaim'&&alert.attempts>=1&&alert.nextAction));
 assert.equal((await fetch(`${base}/api/v1/admin/monitor-alerts`,{headers:{Cookie:studentAuth.cookie}})).status,403);
 assert.equal((await pool.query('SELECT status FROM hourly_rentals WHERE id=$1',[id])).rows[0].status,'active');
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM rental_incidents WHERE rental_id=$1',[id])).rows[0].n,0);
 await call(`/${id}/end`,studentAuth,{});
});
test('干扰事件发生后，新样本须重新积满五小时',async()=>{
 const quote=(await call('/quote/s01?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',studentAuth)).data;
 const order=await call('',studentAuth,{mode:'hour',serverId:'s01',gpu:1,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:quote.priceVersionId,templateVersionId:quote.templateVersionId});
 assert.equal(order.status,201);const id=order.data.id,first=new Date(Date.now()-5*3600000);
 await pool.query('UPDATE hourly_rentals SET starts_at=$2,accounted_through=$2 WHERE id=$1',[id,new Date(first.getTime()-1000)]);
 await pool.query(`INSERT INTO monitor_events(rental_id,occurred_at,reason) VALUES($1,$2,'late_or_conflicting_sequence')`,[id,new Date(first.getTime()+3600000)]);
 await pool.query(`INSERT INTO monitor_samples(rental_id,seq,sampled_at,compute_util,compute_active,memory_mib,memory_read_active,memory_write_active,util_valid,compute_valid,memory_valid,read_valid,write_valid)
  SELECT $1,g+1,$2::timestamptz+g*interval '1 minute',0,false,1024,false,false,true,true,true,true,true FROM generate_series(0,300) g`,[id,first]);
 const afterLate=(await pool.query('SELECT monitor_evidence($1) AS e',[id])).rows[0].e;
 assert.equal(afterLate.eligible,false);assert.ok(new Date(afterLate.idleSince).getTime()>first.getTime()+3600000);
 await pool.query(`INSERT INTO monitor_events(rental_id,occurred_at,reason) VALUES($1,$2,'worker_error')`,[id,new Date(first.getTime()+2*3600000)]);
 const afterFailure=(await pool.query('SELECT monitor_evidence($1) AS e',[id])).rows[0].e;
 assert.equal(afterFailure.eligible,false);assert.ok(new Date(afterFailure.idleSince).getTime()>first.getTime()+2*3600000);
 assert.ok(!(await worker.query('SELECT * FROM monitor_due_ids(10)')).rows.some(row=>row.id===id));
 await call(`/${id}/end`,studentAuth,{});
});
test('禁用学生仍由系统空闲回收并记系统原因',async()=>{
 const quote=(await call('/quote/s01?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',studentAuth)).data;
 const order=await call('',studentAuth,{mode:'hour',serverId:'s01',gpu:1,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:quote.priceVersionId,templateVersionId:quote.templateVersionId});
 assert.equal(order.status,201);const id=order.data.id,first=new Date(Date.now()-5*3600000);
 await pool.query('UPDATE hourly_rentals SET starts_at=$2,accounted_through=$2,paid_through=clock_timestamp()+interval \'2 minutes\' WHERE id=$1',[id,new Date(first.getTime()-1000)]);
 await pool.query(`INSERT INTO monitor_samples(rental_id,seq,sampled_at,compute_util,compute_active,memory_mib,memory_read_active,memory_write_active,util_valid,compute_valid,memory_valid,read_valid,write_valid)
  SELECT $1,g+1,$2::timestamptz+g*interval '1 minute',0,false,1024,false,false,true,true,true,true,true FROM generate_series(0,300) g`,[id,first]);
 await pool.query('UPDATE auth_users SET disabled_at=clock_timestamp() WHERE id=$1',[student.id]);
 try {const claim=(await worker.query('SELECT * FROM monitor_due_ids(10)')).rows.find(row=>row.id===id);assert.ok(claim);
  assert.equal((await worker.query('SELECT monitor_process($1,$2) AS result',[id,claim.attempt])).rows[0].result.status,'ended');
  assert.equal((await pool.query('SELECT end_reason FROM hourly_rentals WHERE id=$1',[id])).rows[0].end_reason,'idle_reclaimed');
 } finally {await pool.query('UPDATE auth_users SET disabled_at=NULL WHERE id=$1',[student.id]);}
});
test('采样目标按最久未采轮转且序号时刻来自同一时钟',async()=>{
 const ids=[];for(let n=0;n<2;n++){
  const quote=(await call('/quote/s01?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',studentAuth)).data;
  const order=await call('',studentAuth,{mode:'hour',serverId:'s01',gpu:1,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:quote.priceVersionId,templateVersionId:quote.templateVersionId});
  assert.equal(order.status,201);ids.push(order.data.id);
 }
 const started=new Date(Date.now()-2*60000),tick=new Date(Date.now()-60000);
 for(const id of ids)await pool.query('UPDATE hourly_rentals SET starts_at=$2,accounted_through=$2 WHERE id=$1',[id,started]);
 const first=(await worker.query('SELECT * FROM monitor_sample_targets(1,$1)',[tick])).rows[0];assert.ok(ids.includes(first.id));
 assert.equal(new Date(first.sampled_at).getTime(),started.getTime()+(Number(first.seq)-1)*60000);
 await worker.query('SELECT monitor_record($1,$2,$3,0,false,1024,false,false,true,true,true,true,true)',[first.id,first.seq,first.sampled_at]);
 const next=(await worker.query('SELECT * FROM monitor_sample_targets(1,$1)',[new Date(tick.getTime()+60000)])).rows[0];
 assert.equal(next.id,ids.find(id=>id!==first.id));
 for(const id of ids)await call(`/${id}/end`,studentAuth,{});
});
test('真实监测 Worker 单轮产生样本并回收合格订单',async()=>{
 const {runMonitorWorkerOnce}=await import('../apps/api/dist/worker/monitor-worker.js');
 const quote=(await call('/quote/s01?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',studentAuth)).data;
 const body={mode:'hour',serverId:'s01',gpu:1,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:quote.priceVersionId,templateVersionId:quote.templateVersionId};
 const fresh=await call('',studentAuth,body),due=await call('',studentAuth,body);
 assert.equal(fresh.status,201);assert.equal(due.status,201);
 const first=new Date(Date.now()-5*3600000-5000);
 await pool.query('UPDATE hourly_rentals SET starts_at=$2,accounted_through=$2,paid_through=clock_timestamp()+interval \'2 minutes\' WHERE id=$1',[due.data.id,first]);
 await pool.query(`INSERT INTO monitor_samples(rental_id,seq,sampled_at,compute_util,compute_active,memory_mib,memory_read_active,memory_write_active,util_valid,compute_valid,memory_valid,read_valid,write_valid)
  SELECT $1,g+1,$2::timestamptz+g*interval '1 minute',0,false,1024,false,false,true,true,true,true,true FROM generate_series(0,300) g`,[due.data.id,first]);
 const targets=(await worker.query('SELECT * FROM monitor_sample_targets(100)')).rows;
 const results=await runMonitorWorkerOnce(workerConnectionString);
 assert.ok(results.some(item=>item.id===due.data.id&&item.status==='ended'),JSON.stringify(results));
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM monitor_samples WHERE rental_id=$1',[fresh.data.id])).rows[0].n,1,JSON.stringify({fresh:fresh.data.id,due:due.data.id,targets,results}));
 assert.equal((await pool.query('SELECT end_reason FROM hourly_rentals WHERE id=$1',[due.data.id])).rows[0].end_reason,'idle_reclaimed');
 await call(`/${fresh.data.id}/end`,studentAuth,{});
});
test('三十天分钟样本仍保留原 idleSince 且判定时间有界',async()=>{
 const quote=(await call('/quote/s01?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',studentAuth)).data;
 const order=await call('',studentAuth,{mode:'hour',serverId:'s01',gpu:1,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:quote.priceVersionId,templateVersionId:quote.templateVersionId});
 assert.equal(order.status,201);const id=order.data.id;
 assert.equal((await call(`/${id}/end`,studentAuth,{})).data.status,'ended');
 const first=new Date(Date.now()-43200*60000);
 await pool.query('UPDATE hourly_rentals SET starts_at=$2 WHERE id=$1',[id,new Date(first.getTime()-1000)]);
 await pool.query(`INSERT INTO monitor_samples(rental_id,seq,sampled_at,compute_util,compute_active,memory_mib,memory_read_active,memory_write_active,util_valid,compute_valid,memory_valid,read_valid,write_valid)
  SELECT $1,g+1,$2::timestamptz+g*interval '1 minute',0,false,1024,false,false,true,true,true,true,true FROM generate_series(0,43200) g`,[id,first]);
 const durations=[];for(let n=0;n<3;n++){
  const started=performance.now();const evidence=(await pool.query('SELECT monitor_evidence($1) AS e',[id])).rows[0].e;
  durations.push(performance.now()-started);
  assert.equal(evidence.eligible,true);assert.equal(new Date(evidence.idleSince).getTime(),first.getTime());
 }
 console.log(JSON.stringify({monitorSamples:43201,evidenceMs:durations.map(value=>Math.round(value))}));
 assert.ok(Math.max(...durations)<2000,`月历史证据重算过慢：${durations}`);
 await assert.rejects(runtime.query('SELECT * FROM monitor_state'),/permission denied/);
 await assert.rejects(runtime.query('SELECT monitor_evidence($1)',[id]),/permission denied/);
 assert.equal((await call(`/${id}/monitor`,studentAuth)).status,200);
 const latest=new Date(first.getTime()+43200*60000);
 await pool.query("INSERT INTO monitor_events(rental_id,occurred_at,reason) VALUES($1,$2,'worker_error')",[id,new Date(latest.getTime()-4*3600000)]);
 const reset=(await pool.query('SELECT monitor_evidence($1) AS e',[id])).rows[0].e;
 assert.equal(reset.eligible,false);assert.ok(new Date(reset.idleSince).getTime()>latest.getTime()-4*3600000);
 await pool.query(`INSERT INTO monitor_samples(rental_id,seq,sampled_at,compute_util,compute_active,memory_mib,memory_read_active,memory_write_active,util_valid,compute_valid,memory_valid,read_valid,write_valid)
  VALUES($1,43202,$2,10,false,1024,false,false,true,true,true,true,true)`,[id,latest]);
 assert.equal((await pool.query('SELECT monitor_evidence($1) AS e',[id])).rows[0].e.reason,'conflict');
 await pool.query(`INSERT INTO monitor_samples(rental_id,seq,sampled_at,compute_util,compute_active,memory_mib,memory_read_active,memory_write_active,util_valid,compute_valid,memory_valid,read_valid,write_valid)
  VALUES($1,43203,$2,0,false,1024,false,false,true,true,true,true,true),
        ($1,43204,$3,25,true,1024,false,false,true,true,true,true,true)`,
  [id,new Date(latest.getTime()+60000),new Date(latest.getTime()+120000)]);
 assert.equal((await pool.query('SELECT monitor_evidence($1,$2) AS e',[id,new Date(latest.getTime()+120000)])).rows[0].e.reason,'activity');
 const stale=(await pool.query('SELECT monitor_evidence($1,$2) AS e',[id,new Date(latest.getTime()+5*60000)])).rows[0].e;
 assert.equal(stale.reason,'missing_or_stale');assert.equal(stale.eligible,false);
});
test('小时主动退租与空闲 Worker 竞争只释放一次',async()=>{
 const quote=(await call('/quote/s01?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',studentAuth)).data;
 const order=await call('',studentAuth,{mode:'hour',serverId:'s01',gpu:1,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:quote.priceVersionId,templateVersionId:quote.templateVersionId});
 assert.equal(order.status,201,JSON.stringify(order.data));const id=order.data.id;
 const first=new Date(Date.now()-5*3600000);
 await pool.query('UPDATE hourly_rentals SET starts_at=$2,accounted_through=$2,paid_through=clock_timestamp()+interval \'2 minutes\' WHERE id=$1',[id,new Date(first.getTime()-1000)]);
 await pool.query(`INSERT INTO monitor_samples(rental_id,seq,sampled_at,compute_util,compute_active,memory_mib,memory_read_active,memory_write_active,util_valid,compute_valid,memory_valid,read_valid,write_valid)
  SELECT $1,g+1,$2::timestamptz+g*interval '1 minute',0,false,2048,false,false,true,true,true,true,true FROM generate_series(0,300) g`,[id,first]);
 const claim=(await worker.query('SELECT * FROM monitor_due_ids(10)')).rows.find(row=>row.id===id);assert.ok(claim);
 const [auto,manual]=await Promise.all([worker.query('SELECT monitor_process($1,$2) AS result',[id,claim.attempt]),call(`/${id}/end`,studentAuth,{reason:'terminate'})]);
 assert.ok(['ended','skipped'].includes(auto.rows[0].result.status));assert.equal(manual.status,201);assert.equal(manual.data.status,'ended');
 assert.equal((await pool.query("SELECT count(*)::int AS n FROM rental_audit WHERE rental_id=$1 AND event='end'",[id])).rows[0].n,1);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM rental_allocations WHERE rental_id=$1 AND active=false',[id])).rows[0].n,1);
 assert.equal((await pool.query('SELECT amount_minor FROM rental_reservations WHERE rental_id=$1',[id])).rows[0].amount_minor,'0');
});
test('日租和独立无卡只展示适用监测，不被空闲命令回收',async()=>{
 const {runMonitorWorkerOnce}=await import('../apps/api/dist/worker/monitor-worker.js');
 const previous=process.env.ENABLE_INTERNAL_DAILY_RENTAL;process.env.ENABLE_INTERNAL_DAILY_RENTAL='true';
 try {
  for(const mode of ['day','none']){
   const gpu=mode==='none'?0:1;
   const quote=(await call(`/quote/s01?gpu=${gpu}&cpu=1&memoryGiB=1&storageGiB=1&mode=${mode}${mode==='day'?'&days=1':''}`,studentAuth)).data;
   const order=await call('',studentAuth,{mode,serverId:'s01',gpu,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:quote.priceVersionId,templateVersionId:quote.templateVersionId,...(mode==='day'?{days:1}:{})});
   assert.equal(order.status,201,JSON.stringify(order.data));const id=order.data.id;
   assert.equal((await call(`/${id}/monitor`,studentAuth)).data.mode,mode);
   if(mode==='day')for(const state of ['stopped','cpu_running']){
    await pool.query('UPDATE rental_instances SET run_state=$2 WHERE id=(SELECT instance_id FROM hourly_rentals WHERE id=$1)',[id,state]);
    await pool.query('DELETE FROM monitor_samples WHERE rental_id=$1',[id]);
    await runMonitorWorkerOnce(workerConnectionString);
    const sample=(await pool.query('SELECT compute_util,compute_active,memory_mib,memory_read_active,memory_write_active FROM monitor_samples WHERE rental_id=$1',[id])).rows[0];
    assert.ok(sample);assert.equal(Number(sample.compute_util),0);assert.equal(sample.compute_active,false);
    assert.equal(sample.memory_mib,'0');assert.equal(sample.memory_read_active,false);assert.equal(sample.memory_write_active,false);
   }
   await pool.query('INSERT INTO monitor_claims(rental_id,attempts,lease_until) VALUES($1,1,clock_timestamp()+interval \'30 seconds\')',[id]);
   assert.equal((await worker.query('SELECT monitor_process($1,1) AS result',[id])).rows[0].result.status,'skipped');
   assert.equal((await pool.query('SELECT status FROM hourly_rentals WHERE id=$1',[id])).rows[0].status,'active');
   await call(`/${id}/end`,studentAuth,{reason:'terminate'});
  }
 } finally { if(previous===undefined)delete process.env.ENABLE_INTERNAL_DAILY_RENTAL;else process.env.ENABLE_INTERNAL_DAILY_RENTAL=previous; }
});
test('三模式报价只读，首购幂等与终结释放',async()=>{
 const quote=await call('/quote/s01?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',studentAuth);
 assert.equal(quote.status,200,JSON.stringify(quote.data));assert.equal(quote.data.mode,'hour');
 assert.equal(typeof quote.data.balanceMinor,'string');assert.equal(typeof quote.data.availableMinor,'string');
 const body={mode:'hour',serverId:'s01',gpu:1,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:quote.data.priceVersionId,templateVersionId:quote.data.templateVersionId};
 const key=randomUUID();const purchase=await call('',studentAuth,body,key);
 assert.equal(purchase.status,201,JSON.stringify(purchase.data));
 const initial=(await call(`/${purchase.data.id}`,studentAuth)).data;
 assert.equal(initial.status,'active');assert.equal(initial.runState,'gpu_running');assert.equal(initial.dataState,'active_data');
 assert.equal(initial.entitlementState,'active');assert.equal(initial.billingState,'normal');
 assert.equal(initial.serverName,'Compute S-01');assert.equal(initial.gpuModel,'RTX 4090');assert.equal(initial.endedAt,null);
 assert.equal(typeof purchase.data.reservedMinor,'string');assert.equal(typeof initial.postedMinor,'string');
 assert.equal(typeof initial.reservedMinor,'string');assert.equal(typeof initial.accruedCost,'string');
 assert.equal(typeof initial.estimatedHourlyPrice,'string');assert.ok(initial.costSnapshotAt);
 const balanceResponse=await fetch(`${base}/api/v1/wallet/me`,{headers:{Cookie:studentAuth.cookie}});
 assert.equal(balanceResponse.status,200);const balanceBody=await balanceResponse.json();
 assert.equal(BigInt(balanceBody.availableMinor),BigInt(balanceBody.balanceMinor)-BigInt(balanceBody.reservedMinor));
 assert.equal(balanceBody.reservedMinor,initial.reservedMinor);assert.match(balanceBody.spentMinor,/^\d+$/);
 const reservationResponse=await fetch(`${base}/api/v1/wallet/me/reservation-events`,{headers:{Cookie:studentAuth.cookie}});
 assert.equal(reservationResponse.status,200);
 assert.ok((await reservationResponse.json()).events.some(event=>event.rentalId===initial.id&&BigInt(event.deltaMinor)>0n));
 assert.equal(initial.entitlementVersion,'1');assert.equal(initial.runtimeVersion,'1');assert.equal(initial.dataVersion,'1');
 assert.equal(String((await pool.query('SELECT initial_price_version_id FROM hourly_rentals WHERE id=$1',[purchase.data.id])).rows[0].initial_price_version_id),String(quote.data.priceVersionId));
 await assert.rejects(pool.query('UPDATE hourly_rentals SET initial_price_version_id=initial_price_version_id+1 WHERE id=$1',[purchase.data.id]),/订单初始价格版本不可改写/);
 assert.deepEqual((await call('',studentAuth,body,key)).data,purchase.data);
 assert.equal((await call('',studentAuth,{...body,gpu:2},key)).status,409);
 assert.equal((await call(`/purchase-result?key=${encodeURIComponent(key)}`,studentAuth)).data.id,purchase.data.id);
 assert.equal((await call('',studentAuth,{...body,mode:'day'})).status,400);
 const records=await call('',studentAuth);assert.equal(records.data.rentals.length,1);
 const endKey=randomUUID();const ended=await call(`/${purchase.data.id}/end`,studentAuth,{reason:'terminate'},endKey);
 assert.equal(ended.status,201,JSON.stringify(ended.data));assert.equal(ended.data.status,'ended');
 assert.equal(ended.data.reason,'terminate');
 const finished=(await call(`/${purchase.data.id}`,studentAuth)).data;
 const releasedEvents=(await (await fetch(`${base}/api/v1/wallet/me/reservation-events`,{headers:{Cookie:studentAuth.cookie}})).json()).events;
 assert.ok(releasedEvents.some(event=>event.rentalId===initial.id&&BigInt(event.deltaMinor)<0n));
 assert.equal(finished.runState,'stopped');assert.equal(finished.dataState,'retained');
 assert.equal(finished.entitlementState,'ended');assert.equal(finished.billingState,'settled');
 assert.ok(finished.endedAt);
 assert.ok(BigInt(finished.entitlementVersion)>BigInt(initial.entitlementVersion));
 assert.equal(finished.runtimeVersion,'2');assert.equal(finished.dataVersion,'2');
 assert.equal((await call(`/${purchase.data.id}/end`,studentAuth,{reason:'terminate'},endKey)).data.status,'ended');
 assert.equal((await call(`/${purchase.data.id}/end`,studentAuth,{reason:'shutdown'},endKey)).status,409);
 assert.equal((await call(`/end-result?key=${encodeURIComponent(endKey)}`,studentAuth)).data.reason,'terminate');
 assert.equal((await call(`/${purchase.data.id}/end`,studentAuth,{})).data.status,'ended');
 const server=(await pool.query("SELECT gpu_occupied,cpu_occupied,memory_gib_occupied,storage_gib_occupied FROM server_capacity WHERE id='s01'")).rows[0];
 assert.deepEqual(server,{gpu_occupied:5,cpu_occupied:36,memory_gib_occupied:144,storage_gib_occupied:1261});
 const wallet=(await pool.query('SELECT balance_minor,reserved_minor FROM wallet_accounts WHERE user_id=$1',[student.id])).rows[0];assert.equal(wallet.reserved_minor,'0');
 await assert.rejects(runtime.query('UPDATE server_capacity SET gpu_occupied=0'),/permission denied/);
 await assert.rejects(runtime.query('UPDATE hourly_rentals SET status=\'ended\''),/permission denied/);
});
test('100 请求竞争单卡，只有一笔成功；Worker 重领不双扣',async()=>{
 await pool.query("UPDATE server_capacity SET gpu_total=6 WHERE id='s01'");
 const quote=(await call('/quote/s01?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',studentAuth)).data;
 const body={mode:'hour',serverId:'s01',gpu:1,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:quote.priceVersionId,templateVersionId:quote.templateVersionId};
 const started=performance.now();const results=await Promise.all(Array.from({length:100},async()=>{const began=performance.now();return {...await call('',studentAuth,body),latencyMs:performance.now()-began}}));
 const elapsed=performance.now()-started;const success=results.filter(item=>item.status===201),failed=results.filter(item=>item.status===409);
 assert.equal(success.length,1);assert.equal(failed.length,99,JSON.stringify(results.filter(item=>![201,409].includes(item.status))));
 const rid=success[0].data.id;
 assert.equal((await pool.query("SELECT gpu_occupied FROM server_capacity WHERE id='s01'")).rows[0].gpu_occupied,6);
 assert.equal((await pool.query("SELECT count(*)::int AS n FROM hourly_rentals WHERE status='active'")).rows[0].n,1);
 // 可控数据库时钟夹具：缩短本轮 paid_through，模拟 Worker 到期领取。
 await pool.query("UPDATE hourly_rentals SET paid_through=clock_timestamp(),accounted_through=starts_at WHERE id=$1",[rid]);
 const tick=await worker.query('SELECT rental_advance($1,NULL,false) AS result',[rid]);
 assert.equal(tick.rows[0].result.status,'active');
 const before=(await pool.query('SELECT posted_minor,paid_through FROM hourly_rentals WHERE id=$1',[rid])).rows[0];
 const repeated=await worker.query('SELECT rental_advance($1,NULL,false) AS result',[rid]);
 assert.equal(repeated.rows[0].result.status,'active');
 const afterTick=(await pool.query('SELECT posted_minor,paid_through FROM hourly_rentals WHERE id=$1',[rid])).rows[0];
 assert.equal(afterTick.posted_minor,before.posted_minor);
 assert.equal(afterTick.paid_through.toISOString(),before.paid_through.toISOString());
 const ended=await call(`/${rid}/end`,studentAuth,{});assert.equal(ended.status,201,JSON.stringify(ended.data));
 assert.equal(ended.data.status,'ended');
 const entries=(await pool.query('SELECT coalesce(sum(e.amount_minor),0)::bigint AS n FROM wallet_entries e JOIN wallet_transactions t ON t.id=e.transaction_id WHERE t.kind=\'rental_charge\' AND e.side=\'wallet\' AND e.user_id=$1',[student.id])).rows[0].n;
 const account=(await pool.query('SELECT balance_minor,reserved_minor FROM wallet_accounts WHERE user_id=$1',[student.id])).rows[0];
 assert.equal(account.reserved_minor,'0');assert.equal(BigInt(account.balance_minor),100000n+BigInt(entries));
 const p95=results.map(item=>item.latencyMs).sort((a,b)=>a-b)[94];assert.ok(p95<5000);
 console.log(JSON.stringify({concurrency:100,success:success.length,conflicts:failed.length,elapsedMs:Math.round(elapsed),p95Ms:Math.round(p95),successRate:success.length/100}));
});
test('跨服务器配额与 GPU/CPU/内存/存储四维具体缺口，拒绝均全回滚',async()=>{
 const q=(await call('/quote/s03?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',studentAuth)).data;
 const baseBody={mode:'hour',serverId:'s03',gpu:1,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:q.priceVersionId,templateVersionId:q.templateVersionId};
 const one=await call('',studentAuth,baseBody);assert.equal(one.status,201,JSON.stringify(one.data));
 const two=await call('',studentAuth,baseBody);assert.equal(two.status,201,JSON.stringify(two.data));
 const otherQuote=(await call('/quote/s01?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',studentAuth)).data;
 const quota=await call('',studentAuth,{...baseBody,serverId:'s01',priceVersionId:otherQuote.priceVersionId});assert.equal(quota.status,409);assert.match(quota.data.message,/配额/);
 const before=(await pool.query('SELECT count(*)::int AS n FROM hourly_rentals')).rows[0].n;
 for(const [field,size,expected] of [['gpu',9,'GPU'],['cpu',1000,'CPU'],['memoryGiB',1000,'内存'],['storageGiB',10000,'存储']]){
  const failed=await call('',studentAuth,{...baseBody,serverId:'s01',priceVersionId:otherQuote.priceVersionId,[field]:size});assert.equal(failed.status,409,JSON.stringify(failed));
  // 账户配额检查发生在四维容量之后，故每一维报告具体缺口。
  assert.match(failed.data.message,new RegExp(expected));
 }
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM hourly_rentals')).rows[0].n,before);
 for(const order of [one,two])assert.equal((await call(`/${order.data.id}/end`,studentAuth,{})).data.status,'ended');
});
test('分段价格精确累积；最终舍入及双分录与钱包快照一致',async()=>{
 await pool.query(`INSERT INTO catalog_price_versions(server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly) VALUES('s03',clock_timestamp(),10000,300,.25,.06,.02)`);
 const q=(await call('/quote/s03?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',studentAuth)).data;
 const order=await call('',studentAuth,{mode:'hour',serverId:'s03',gpu:1,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:q.priceVersionId,templateVersionId:q.templateVersionId});
 assert.equal(order.status,201,JSON.stringify(order.data));
 const rid=order.data.id;
 // 控制价格切换时间：隔离库迁移账号插入后续不可变版本；正式管理命令另保证 24h 提前通知。
 const newPrice=(await pool.query(`INSERT INTO catalog_price_versions(server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly)
 VALUES('s03',clock_timestamp()+interval '100 milliseconds',20000,300,.25,.06,.02) RETURNING effective_at`)).rows[0].effective_at;
 await new Promise(resolve=>setTimeout(resolve,180));
 const start=(await pool.query('SELECT starts_at FROM hourly_rentals WHERE id=$1',[rid])).rows[0].starts_at;
 const end=new Date();const units=Number((await pool.query('SELECT rental_cost_units($1,$2) AS units',[rid,end])).rows[0].units);
 const oldRate=(10000+.25+.06+.02)*10000,newRate=(20000+.25+.06+.02)*10000;
 const expected=(newPrice-start)*1000*oldRate+(end-newPrice)*1000*newRate;
 assert.ok(Math.abs(units-expected)<oldRate*1000*5,`价格段 ${units} / ${expected}`);
 const ended=await call(`/${rid}/end`,studentAuth,{});assert.equal(ended.status,201,JSON.stringify(ended.data));
 const posted=(await pool.query('SELECT cost_units,posted_minor FROM hourly_rentals WHERE id=$1',[rid])).rows[0];
 assert.ok(Number(posted.posted_minor)>0,'测试须实际触发 Wallet 005 序列链');
 const chargeRows=(await (await fetch(`${base}/api/v1/wallet/me/records`,{headers:{Cookie:studentAuth.cookie}})).json()).records;
 assert.ok(chargeRows.some(row=>row.kind==='rental_charge'&&row.rentalId===rid&&BigInt(row.amountMinor)<0n));
 assert.equal(Number(posted.posted_minor),Math.floor(Number(posted.cost_units)/360000000000+0.5));
 const rows=(await pool.query(`SELECT e.transaction_id,sum(e.amount_minor)::bigint AS net,count(*)::int AS n FROM wallet_entries e JOIN wallet_transactions t ON t.id=e.transaction_id WHERE t.kind='rental_charge' GROUP BY e.transaction_id`)).rows;
 assert.ok(rows.every(row=>row.net==='0'&&row.n===2));
 const account=(await pool.query('SELECT balance_minor,reserved_minor FROM wallet_accounts WHERE user_id=$1',[student.id])).rows[0];
 const net=(await pool.query(`SELECT (SELECT coalesce(sum(amount_minor),0) FROM wallet_entries WHERE user_id=$1)+
 (SELECT 0) AS n`,[student.id])).rows[0].n;
 assert.equal(account.balance_minor,net);assert.equal(account.reserved_minor,'0');
});
test('账本故障待核保权益，退租受理时刻与恢复后唯一终结',async()=>{
 const quote=(await call('/quote/s01?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',studentAuth)).data;
 const order=await call('',studentAuth,{mode:'hour',serverId:'s01',gpu:1,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:quote.priceVersionId,templateVersionId:quote.templateVersionId});
 assert.equal(order.status,201,JSON.stringify(order.data));
 const rid=order.data.id;
 // 仅隔离测试库由迁移账号故障注入暂时破坏钱包快照；运行角色不能执行该操作。
 await pool.query('ALTER TABLE wallet_accounts DISABLE TRIGGER wallet_snapshot_account');
 await pool.query('ALTER TABLE wallet_accounts DISABLE TRIGGER wallet_sequence_snapshot');
 await pool.query('UPDATE wallet_accounts SET balance_minor=balance_minor+1 WHERE user_id=$1',[student.id]);
 await pool.query('ALTER TABLE wallet_accounts ENABLE TRIGGER wallet_snapshot_account');
 await pool.query('ALTER TABLE wallet_accounts ENABLE TRIGGER wallet_sequence_snapshot');
 const pending=await call(`/${rid}/end`,studentAuth,{});assert.equal(pending.status,201,JSON.stringify(pending.data));
 assert.equal(pending.data.status,'billing_pending');assert.ok(pending.data.acceptedEndAt);
 const pendingRead=(await call(`/${rid}`,studentAuth)).data;
 assert.equal(pendingRead.entitlementState,'active');assert.equal(pendingRead.billingState,'pending');
 const protectedRow=(await pool.query('SELECT status,paid_through,accepted_end_at FROM hourly_rentals WHERE id=$1',[rid])).rows[0];
 assert.equal(protectedRow.status,'billing_pending');assert.equal(protectedRow.accepted_end_at.getTime(),new Date(pending.data.acceptedEndAt).getTime());
 assert.equal((await pool.query('SELECT active FROM rental_allocations WHERE rental_id=$1',[rid])).rows[0].active,true);
 const otherQuote=(await call('/quote/s03?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',studentAuth)).data;
 const rejected=await call('',studentAuth,{mode:'hour',serverId:'s03',gpu:1,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:otherQuote.priceVersionId,templateVersionId:otherQuote.templateVersionId});
 assert.equal(rejected.status,409);assert.match(rejected.data.message,/待核/);
 await pool.query('UPDATE wallet_accounts SET balance_minor=balance_minor-1 WHERE user_id=$1',[student.id]);
 const recovered=await worker.query('SELECT rental_recover($1) AS result',[rid]);assert.equal(recovered.rows[0].result.status,'ended');
 assert.equal((await worker.query('SELECT rental_recover($1) AS result',[rid])).rows[0].result.status,'ended');
 const final=(await pool.query('SELECT ended_at,status FROM hourly_rentals WHERE id=$1',[rid])).rows[0];
 assert.equal(final.ended_at.toISOString(),protectedRow.accepted_end_at.toISOString());
 assert.equal(final.status,'ended');
});
test('Worker 逾期 5/30 分钟告警升级并保留容量与冻结；恢复豁免无保障区间',async()=>{
 const quote=(await call('/quote/s01?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',studentAuth)).data;
 const order=await call('',studentAuth,{mode:'hour',serverId:'s01',gpu:1,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:quote.priceVersionId,templateVersionId:quote.templateVersionId});
 assert.equal(order.status,201,JSON.stringify(order.data));const rid=order.data.id;
 // 将已保障窗口平移到过去；触发器仍守住付费截止先于订单开始这一结构约束。
 await pool.query("UPDATE hourly_rentals SET starts_at=clock_timestamp()-interval '7 minutes',accounted_through=clock_timestamp()-interval '7 minutes',paid_through=clock_timestamp()-interval '6 minutes' WHERE id=$1",[rid]);
 const first=await worker.query('SELECT rental_advance($1,NULL,false) AS result',[rid]);assert.equal(first.rows[0].result.status,'billing_pending');
 assert.equal((await pool.query('SELECT severity FROM rental_incidents WHERE rental_id=$1',[rid])).rows[0].severity,'warning');
 const hold=(await pool.query('SELECT amount_minor FROM rental_reservations WHERE rental_id=$1',[rid])).rows[0].amount_minor;
 await pool.query("UPDATE hourly_rentals SET billing_pending_since=clock_timestamp()-interval '31 minutes' WHERE id=$1",[rid]);
 const second=await worker.query('SELECT rental_advance($1,NULL,false) AS result',[rid]);assert.equal(second.rows[0].result.status,'billing_pending');
 assert.equal((await pool.query('SELECT severity FROM rental_incidents WHERE rental_id=$1',[rid])).rows[0].severity,'responsibility');
 await pool.query("UPDATE hourly_rentals SET billing_pending_since=clock_timestamp()-interval '62 minutes' WHERE id=$1",[rid]);
 await pool.query("UPDATE rental_incidents SET ack_deadline=clock_timestamp()-interval '1 minute' WHERE rental_id=$1",[rid]);
 assert.equal((await worker.query('SELECT rental_advance($1,NULL,false) AS result',[rid])).rows[0].result.status,'billing_pending');
 assert.equal((await pool.query("SELECT count(*)::int AS n FROM rental_incident_actions WHERE rental_id=$1 AND action='alert'",[rid])).rows[0].n,3);
 const unauthorized=await fetch(`${base}/api/v1/admin/rental-incidents`,{headers:{Cookie:studentAuth.cookie}});assert.equal(unauthorized.status,403);
 const incidentList=await fetch(`${base}/api/v1/admin/rental-incidents`,{headers:{Cookie:adminAuth.cookie}});assert.equal(incidentList.status,200);
 const incident=(await incidentList.json()).incidents.find(item=>item.rentalId===rid);
 assert.equal(incident.severity,'responsibility');assert.ok(incident.assignedTo);assert.ok(incident.ackDeadline);
 const ack=await fetch(`${base}/api/v1/admin/rental-incidents/${rid}/ack`,{method:'POST',headers:{Cookie:adminAuth.cookie,Origin:process.env.APP_ORIGIN,'X-CSRF-Token':adminAuth.csrf,'Content-Type':'application/json'},body:JSON.stringify({reason:'值班已确认，等待账本恢复'})});
 const ackBody=await ack.json();assert.equal(ack.status,201,JSON.stringify(ackBody));
 assert.equal(ackBody.assignedTo,admin.id);
 assert.equal((await pool.query('SELECT amount_minor FROM rental_reservations WHERE rental_id=$1',[rid])).rows[0].amount_minor,hold);
 assert.equal((await pool.query('SELECT active FROM rental_allocations WHERE rental_id=$1',[rid])).rows[0].active,true);
 await pool.query(`INSERT INTO catalog_price_versions(server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly) VALUES('s01',clock_timestamp()+interval '30 seconds',10000,156,.25,.06,.02)`);
 const recoveredResponse=await fetch(`${base}/api/v1/admin/rental-incidents/${rid}/retry`,{method:'POST',headers:{Cookie:adminAuth.cookie,Origin:process.env.APP_ORIGIN,'X-CSRF-Token':adminAuth.csrf,'Content-Type':'application/json'},body:JSON.stringify({reason:'账本核对后发起幂等恢复'})});
 const recoveredBody=await recoveredResponse.json();assert.equal(recoveredResponse.status,201,JSON.stringify(recoveredBody));const recovered={rows:[{result:recoveredBody}]};
 assert.equal(recovered.rows[0].result.status,'active',JSON.stringify(recovered.rows[0].result));
 assert.ok((await pool.query('SELECT acknowledged_at,closed_at FROM rental_incidents WHERE rental_id=$1',[rid])).rows[0].closed_at);
 assert.ok(new Date(recovered.rows[0].result.paidThrough)>new Date());
 const reserved=(await pool.query('SELECT z.amount_minor,r.posted_minor,r.paid_through FROM rental_reservations z JOIN hourly_rentals r ON r.id=z.rental_id WHERE r.id=$1',[rid])).rows[0];
 const precise=(await pool.query('SELECT ceil(rental_cost_units(id,paid_through)/360000000000)::bigint AS n FROM hourly_rentals WHERE id=$1',[rid])).rows[0].n;
 assert.equal(BigInt(reserved.amount_minor),BigInt(precise)-BigInt(reserved.posted_minor));
 assert.ok(BigInt(reserved.amount_minor)>8000n,'价格边界后一半窗口须纳入新价上界');
 const waiver=(await pool.query('SELECT starts_at,ends_at FROM rental_waived_periods WHERE rental_id=$1',[rid])).rows[0];
 assert.ok(waiver.ends_at>waiver.starts_at);
 assert.equal((await pool.query('SELECT active FROM rental_allocations WHERE rental_id=$1',[rid])).rows[0].active,true);
 assert.equal((await call(`/${rid}/end`,studentAuth,{})).data.status,'ended');
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM rental_audit WHERE rental_id=$1 AND event=\'escalate\'',[rid])).rows[0].n,3);
});

test('短余额仅获可付整数秒，确证不足终结并保留存储',async()=>{
 const shortUser=await seed('student'),auth=await login(shortUser);
 const response=await fetch(`${base}/api/v1/admin/wallet/grants`,{method:'POST',headers:{Cookie:adminAuth.cookie,Origin:process.env.APP_ORIGIN,'X-CSRF-Token':adminAuth.csrf,'Content-Type':'application/json','Idempotency-Key':randomUUID()},body:JSON.stringify({targetUserId:shortUser.id,amountMinor:'1000',reason:'短额测试'})});
 assert.equal(response.status,201,await response.text());
 const quote=(await call('/quote/s03?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',auth)).data;
 const body={mode:'hour',serverId:'s03',gpu:1,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:quote.priceVersionId,templateVersionId:quote.templateVersionId};
 const purchase=await call('',auth,body);assert.equal(purchase.status,201,JSON.stringify(purchase.data));
 const rid=purchase.data.id;
 const duration=(new Date(purchase.data.paidThrough)-new Date(purchase.data.startsAt))/1000;
 assert.equal(duration,1);
 const reserve=(await pool.query('SELECT amount_minor FROM rental_reservations WHERE rental_id=$1',[rid])).rows[0].amount_minor;
 assert.ok(BigInt(reserve)>0n && BigInt(reserve)<=1000n);
 // 等待可控的一秒真实时间，确保完整短额窗口发生费用。
 await new Promise(resolve=>setTimeout(resolve,1100));
 const result=(await worker.query('SELECT rental_advance($1,NULL,false) AS result',[rid])).rows[0].result;
 assert.equal(result.status,'ended',JSON.stringify(result));
 const wallet=(await pool.query('SELECT balance_minor,reserved_minor FROM wallet_accounts WHERE user_id=$1',[shortUser.id])).rows[0];
 assert.ok(BigInt(wallet.balance_minor)>=0n);assert.equal(wallet.reserved_minor,'0');
 assert.equal((await pool.query('SELECT active FROM rental_allocations WHERE rental_id=$1',[rid])).rows[0].active,false);
 assert.equal((await pool.query('SELECT data_state FROM rental_instances WHERE id=$1',[purchase.data.instanceId])).rows[0].data_state,'retained');
 const repeated=await call(`/${rid}/end`,auth,{reason:'terminate'});
 assert.equal(repeated.status,201,JSON.stringify(repeated));assert.equal(repeated.data.reason,'balance_insufficient');
 assert.equal((await pool.query('SELECT end_reason FROM hourly_rentals WHERE id=$1',[rid])).rows[0].end_reason,'balance_insufficient');
});
test('待核退租晚于保障截止：受理时刻结束，故障空窗豁免，Worker 租约崩溃重领',async()=>{
 const quote=(await call('/quote/s01?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',studentAuth)).data;
 const order=await call('',studentAuth,{mode:'hour',serverId:'s01',gpu:1,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:quote.priceVersionId,templateVersionId:quote.templateVersionId});
 assert.equal(order.status,201,JSON.stringify(order.data));const rid=order.data.id;
 await pool.query(`UPDATE hourly_rentals SET starts_at=clock_timestamp()-interval '7 minutes',
  accounted_through=clock_timestamp()-interval '7 minutes',paid_through=clock_timestamp()-interval '6 minutes',
  accepted_end_at=clock_timestamp()-interval '2 minutes',status='billing_pending',
  billing_pending_since=clock_timestamp()-interval '6 minutes' WHERE id=$1`,[rid]);
 const [first,second]=await Promise.all([worker.query('SELECT * FROM rental_due_ids(100)'),worker.query('SELECT * FROM rental_due_ids(100)')]);
 assert.deepEqual([...first.rows,...second.rows].map(row=>row.id),[rid],'并行扫描仅领取一次');
 assert.deepEqual((await worker.query('SELECT * FROM rental_due_ids(100)')).rows,[],'未过期租约不得抢领');
 await pool.query("UPDATE rental_worker_claims SET lease_until=clock_timestamp()-interval '1 second' WHERE rental_id=$1",[rid]);
 const stolen=(await worker.query('SELECT * FROM rental_due_ids(100)')).rows[0];
 assert.equal(stolen.id,rid,'模拟 Worker 崩溃后到期重领');
 const priorAttempt=[...first.rows,...second.rows][0].attempt;
 assert.equal((await worker.query('SELECT rental_release_claim($1,$2) AS released',[rid,priorAttempt])).rows[0].released,false,'旧 Worker 不得解除新租约');
 assert.deepEqual((await worker.query('SELECT * FROM rental_due_ids(100)')).rows,[],'旧 Worker 释放后仍应保留新租约');
 const before=(await pool.query('SELECT accepted_end_at,paid_through FROM hourly_rentals WHERE id=$1',[rid])).rows[0];
 const recovered=(await worker.query('SELECT rental_recover($1) AS result',[rid])).rows[0].result;
 assert.equal(recovered.status,'ended',JSON.stringify(recovered));
 const after=(await pool.query(`SELECT status,ended_at,posted_minor,
  floor(rental_cost_units(id,ended_at)/360000000000+0.5)::bigint AS exact_posted
  FROM hourly_rentals WHERE id=$1`,[rid])).rows[0];
 assert.equal(after.ended_at.toISOString(),before.accepted_end_at.toISOString());
 assert.ok(after.ended_at>before.paid_through);
 assert.equal(after.posted_minor,after.exact_posted,'终结只收保障期成本');
 const waived=(await pool.query('SELECT starts_at,ends_at FROM rental_waived_periods WHERE rental_id=$1',[rid])).rows[0];
 assert.equal(waived.starts_at.toISOString(),before.paid_through.toISOString());
 assert.equal(waived.ends_at.toISOString(),before.accepted_end_at.toISOString());
 assert.equal((await pool.query('SELECT active FROM rental_allocations WHERE rental_id=$1',[rid])).rows[0].active,false);
 assert.equal((await worker.query('SELECT rental_recover($1) AS result',[rid])).rows[0].result.status,'ended');
});
test('H=120/A=40 提前续保，20 分钟按比例累计计费并保持同一订单',async()=>{
 const grant=await fetch(`${base}/api/v1/admin/wallet/grants`,{method:'POST',headers:{Cookie:adminAuth.cookie,Origin:process.env.APP_ORIGIN,'X-CSRF-Token':adminAuth.csrf,'Content-Type':'application/json','Idempotency-Key':randomUUID()},body:JSON.stringify({targetUserId:student.id,amountMinor:'1000000',reason:'长时段价格验证'})});
 assert.equal(grant.status,201);
 await pool.query('UPDATE rental_billing_policy SET horizon_seconds=120,advance_seconds=40 WHERE singleton');
 const quote=(await call('/quote/s01?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',studentAuth)).data;
 const order=await call('',studentAuth,{mode:'hour',serverId:'s01',gpu:1,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:quote.priceVersionId,templateVersionId:quote.templateVersionId});
 assert.equal(order.status,201,JSON.stringify(order.data));const rid=order.data.id;
 try {
  await pool.query("UPDATE hourly_rentals SET starts_at=clock_timestamp()-interval '25 seconds',accounted_through=clock_timestamp()-interval '25 seconds',paid_through=clock_timestamp()+interval '35 seconds' WHERE id=$1",[rid]);
  const claimed=(await worker.query('SELECT * FROM rental_due_ids(100)')).rows;
  assert.ok(claimed.some(row=>row.id===rid),'A=40 秒须在截止前领取');
  const before=(await pool.query('SELECT paid_through FROM hourly_rentals WHERE id=$1',[rid])).rows[0].paid_through;
  const advanced=(await worker.query('SELECT rental_advance($1,NULL,false) AS result',[rid])).rows[0].result;
  assert.equal(advanced.status,'active');
  const row=(await pool.query(`SELECT paid_through,posted_minor,z.amount_minor,
   ceil(rental_cost_units(r.id,r.paid_through)/360000000000)::bigint AS covered
   FROM hourly_rentals r JOIN rental_reservations z ON z.rental_id=r.id WHERE r.id=$1`,[rid])).rows[0];
  assert.ok(row.paid_through>before);assert.ok((row.paid_through-new Date())/1000>=119);
  assert.equal(BigInt(row.amount_minor),BigInt(row.covered)-BigInt(row.posted_minor));
  await worker.query('SELECT rental_release_claim($1,$2)',[rid,claimed.find(row=>row.id===rid).attempt]);
  await pool.query(`INSERT INTO catalog_price_versions(server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly)
   SELECT server_id,clock_timestamp()-interval '30 minutes',gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly
   FROM catalog_price_versions WHERE id=$1`,[quote.priceVersionId]);
  await pool.query("UPDATE hourly_rentals SET starts_at=clock_timestamp()-interval '20 minutes',accounted_through=clock_timestamp()-interval '20 minutes',paid_through=clock_timestamp() WHERE id=$1",[rid]);
  const start=(await pool.query('SELECT starts_at FROM hourly_rentals WHERE id=$1',[rid])).rows[0].starts_at;
  const rate=(await pool.query(`SELECT (p.gpu_hourly+p.cpu_hourly+p.memory_gib_hourly+p.storage_gib_hourly) AS n
   FROM catalog_price_versions p WHERE p.server_id='s01' AND p.effective_at<=$1 ORDER BY p.effective_at DESC,p.id DESC LIMIT 1`,[start])).rows[0].n;
  const twenty=(await worker.query('SELECT rental_advance($1,NULL,false) AS result',[rid])).rows[0].result;
  assert.equal(twenty.status,'active');
  const computed=(await pool.query(`SELECT r.posted_minor,r.accounted_through,r.starts_at,
   floor(rental_cost_units(r.id,r.accounted_through)/360000000000)::bigint AS expected
   FROM hourly_rentals r WHERE id=$1`,[rid])).rows[0];
  assert.ok((computed.accounted_through-computed.starts_at)/60000>=20);
  assert.equal(computed.posted_minor,computed.expected);
  assert.ok(BigInt(computed.posted_minor)>BigInt(Math.floor(Number(rate)*100/3)) - 3n);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM hourly_rentals WHERE id=$1',[rid])).rows[0].n,1);
 } finally {await pool.query('UPDATE rental_billing_policy SET horizon_seconds=60,advance_seconds=30 WHERE singleton');await call(`/${rid}/end`,studentAuth,{});}
});
test('新消费先续保临近订单，跨服务器多单 Worker 按保障截止和 ID 领取',async()=>{
 const q1=(await call('/quote/s01?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',studentAuth)).data;
 const q2=(await call('/quote/s03?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',studentAuth)).data;
 const body=(serverId,q)=>({mode:'hour',serverId,gpu:1,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:q.priceVersionId,templateVersionId:q.templateVersionId});
 const first=await call('',studentAuth,body('s01',q1));assert.equal(first.status,201,JSON.stringify(first.data));
 await pool.query("UPDATE hourly_rentals SET paid_through=clock_timestamp()+interval '20 seconds' WHERE id=$1",[first.data.id]);
 const old=(await pool.query('SELECT paid_through FROM hourly_rentals WHERE id=$1',[first.data.id])).rows[0].paid_through;
 const second=await call('',studentAuth,body('s03',q2));assert.equal(second.status,201,JSON.stringify(second.data));
 const current=(await pool.query('SELECT paid_through FROM hourly_rentals WHERE id=$1',[first.data.id])).rows[0].paid_through;
 assert.ok(current>old,'购买第二单前须先在原订单连续续保');
 await pool.query("UPDATE hourly_rentals SET paid_through=clock_timestamp()+interval '10 seconds' WHERE id=$1",[first.data.id]);
 await pool.query("UPDATE hourly_rentals SET paid_through=clock_timestamp()+interval '20 seconds' WHERE id=$1",[second.data.id]);
 const due=(await worker.query('SELECT * FROM rental_due_ids(100)')).rows;
 assert.deepEqual(due.slice(0,2).map(row=>row.id),[first.data.id,second.data.id]);
 for(const claim of due) {assert.equal((await worker.query('SELECT rental_recover($1) AS result',[claim.id])).rows[0].result.status,'active');await worker.query('SELECT rental_release_claim($1,$2)',[claim.id,claim.attempt]);}
 const account=(await pool.query('SELECT balance_minor,reserved_minor FROM wallet_accounts WHERE user_id=$1',[student.id])).rows[0];
 const sum=(await pool.query('SELECT coalesce(sum(amount_minor),0)::bigint AS n FROM rental_reservations WHERE user_id=$1',[student.id])).rows[0].n;
 assert.equal(account.reserved_minor,sum);assert.ok(BigInt(account.balance_minor)>=BigInt(account.reserved_minor));
 assert.equal((await call(`/${first.data.id}/end`,studentAuth,{})).data.status,'ended');
 assert.equal((await call(`/${second.data.id}/end`,studentAuth,{})).data.status,'ended');
});
async function grant(user,amount='100000') {
 const response=await fetch(`${base}/api/v1/admin/wallet/grants`,{method:'POST',headers:{Cookie:adminAuth.cookie,Origin:process.env.APP_ORIGIN,'X-CSRF-Token':adminAuth.csrf,'Content-Type':'application/json','Idempotency-Key':randomUUID()},body:JSON.stringify({targetUserId:user.id,amountMinor:amount,reason:'租借边界测试'})});
 const text=await response.text();assert.equal(response.status,201,text);return JSON.parse(text);
}
async function purchaseOn(serverId,auth=studentAuth,gpu=1,key=randomUUID()) {
 const q=(await call(`/quote/${serverId}?gpu=${gpu}&cpu=1&memoryGiB=1&storageGiB=1`,auth)).data;
 const body={mode:'hour',serverId,gpu,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:q.priceVersionId,templateVersionId:q.templateVersionId};
 return {q,body,key,result:await call('',auth,body,key)};
}
test('等待钱包锁跨过定价生效边界必须重新确认价格',async()=>{
 const q=(await call('/quote/s01?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',studentAuth)).data;
 const body={mode:'hour',serverId:'s01',gpu:1,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:q.priceVersionId,templateVersionId:q.templateVersionId};
 const lock=await pool.connect();await lock.query('BEGIN');
 try {
  await lock.query('SELECT 1 FROM wallet_accounts WHERE user_id=$1 FOR UPDATE',[student.id]);
  await pool.query(`INSERT INTO catalog_price_versions(server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly)
   VALUES('s01',clock_timestamp()+interval '400 milliseconds',12,156,.25,.06,.02)`);
  const pending=call('',studentAuth,body);
  await new Promise(resolve=>setTimeout(resolve,520));await lock.query('COMMIT');
  const result=await pending;assert.equal(result.status,409,JSON.stringify(result));assert.match(result.data.message,/价格/);
 } finally {await lock.query('ROLLBACK');lock.release();}
});
test('首购 H 与未来价格分段冻结；续保从旧 paid_through 再延 H',async()=>{
 await pool.query('UPDATE rental_billing_policy SET horizon_seconds=120,advance_seconds=40 WHERE singleton');
 await pool.query("UPDATE server_capacity SET gpu_total=5 WHERE id='s02'");
 const user=await seed('student'),auth=await login(user);await grant(user,'100');
 const q=(await call('/quote/s02?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',auth)).data;
 await pool.query(`INSERT INTO catalog_price_versions(server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly)
  VALUES('s02',clock_timestamp()+interval '8 seconds',100,540,.25,.06,.02)`);
 const result=await call('',auth,{mode:'hour',serverId:'s02',gpu:1,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:q.priceVersionId,templateVersionId:q.templateVersionId});
 assert.equal(result.status,201,JSON.stringify(result));const rid=result.data.id;
 try {
  const seconds=(new Date(result.data.paidThrough)-new Date(result.data.startsAt))/1000;
  assert.ok(seconds>=8&&seconds<120,`分段高价应缩短保障 ${seconds}`);
  const row=(await pool.query(`SELECT z.amount_minor,ceil(rental_cost_units(r.id,r.paid_through)/360000000000)::bigint AS upper
   FROM hourly_rentals r JOIN rental_reservations z ON z.rental_id=r.id WHERE r.id=$1`,[rid])).rows[0];
  assert.equal(row.amount_minor,row.upper);
  // 独立足额账户验证 H 配置和旧截止延伸，无需等待真实两分钟。
  const full=await purchaseOn('s03');assert.equal(full.result.status,201,JSON.stringify(full.result));
  try {
   assert.equal((new Date(full.result.data.paidThrough)-new Date(full.result.data.startsAt))/1000,120);
   await pool.query("UPDATE hourly_rentals SET paid_through=clock_timestamp()+interval '35 seconds' WHERE id=$1",[full.result.data.id]);
   const previous=(await pool.query('SELECT paid_through FROM hourly_rentals WHERE id=$1',[full.result.data.id])).rows[0].paid_through;
   const renewed=(await worker.query('SELECT rental_advance($1,NULL,false) AS result',[full.result.data.id])).rows[0].result;
   assert.equal(renewed.status,'active');
   assert.equal((new Date(renewed.paidThrough)-previous)/1000,120);
  } finally {await call(`/${full.result.data.id}/end`,studentAuth,{});}
 } finally {await call(`/${rid}/end`,auth,{});await pool.query('UPDATE rental_billing_policy SET horizon_seconds=60,advance_seconds=30 WHERE singleton');}
});
test('幂等键按行为者和操作隔离；容量延迟约束检查删除及迁移前后服务器',async()=>{
 await pool.query("UPDATE server_capacity SET gpu_total=8 WHERE id='s01'");
 const key=randomUUID(),first=await purchaseOn('s01',studentAuth,1,key);
 assert.equal(first.result.status,201,JSON.stringify(first.result));
 const other=await seed('student'),otherAuth=await login(other);await grant(other);
 const second=await purchaseOn('s01',otherAuth,1,key);assert.equal(second.result.status,201,JSON.stringify(second.result));
 try {
  assert.equal((await call('',studentAuth,{...first.body,gpu:2},key)).status,409);
  assert.equal((await call(`/${first.result.data.id}/end`,studentAuth,{reason:'shutdown'},key)).status,201);
  await assert.rejects(pool.query('DELETE FROM rental_allocations WHERE rental_id=$1',[second.result.data.id]),/容量计数与分配不一致/);
  await assert.rejects(pool.query("UPDATE rental_allocations SET server_id='s02' WHERE rental_id=$1",[second.result.data.id]),/容量计数与分配不一致/);
  assert.equal((await pool.query('SELECT server_id FROM rental_allocations WHERE rental_id=$1',[second.result.data.id])).rows[0].server_id,'s01');
 } finally {await call(`/${second.result.data.id}/end`,otherAuth,{});}
});
test('并发恢复单次豁免；迟到退租记录首次受理、豁免费用与保留终点',async()=>{
 const order=await purchaseOn('s01');assert.equal(order.result.status,201,JSON.stringify(order.result));const rid=order.result.data.id;
 await pool.query(`UPDATE hourly_rentals SET starts_at=clock_timestamp()-interval '7 minutes',accounted_through=clock_timestamp()-interval '7 minutes',
 paid_through=clock_timestamp()-interval '6 minutes',status='billing_pending',billing_pending_since=clock_timestamp()-interval '6 minutes' WHERE id=$1`,[rid]);
 const [a,b]=await Promise.all([worker.query('SELECT rental_recover($1) AS result',[rid]),worker.query('SELECT rental_recover($1) AS result',[rid])]);
 assert.equal(a.rows[0].result.status,'active');assert.equal(b.rows[0].result.status,'active');
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM rental_waived_periods WHERE rental_id=$1',[rid])).rows[0].n,1);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM rental_audit WHERE rental_id=$1 AND event=\'recover\'',[rid])).rows[0].n,1);
 const late=await purchaseOn('s03');assert.equal(late.result.status,201,JSON.stringify(late.result));
 try {
  await pool.query(`UPDATE hourly_rentals SET starts_at=clock_timestamp()-interval '7 minutes',accounted_through=clock_timestamp()-interval '7 minutes',
   paid_through=clock_timestamp()-interval '6 minutes' WHERE id=$1`,[late.result.data.id]);
  const response=await call(`/${late.result.data.id}/end`,studentAuth,{reason:'terminate'});
  assert.equal(response.status,201,JSON.stringify(response));assert.equal(response.data.status,'ended');
  const row=(await pool.query(`SELECT r.accepted_end_at,r.ended_at,r.paid_through,r.posted_minor,i.retained_until,
   floor(rental_cost_units(r.id,r.ended_at)/360000000000+0.5)::bigint AS total
   FROM hourly_rentals r JOIN rental_instances i ON i.id=r.instance_id WHERE r.id=$1`,[late.result.data.id])).rows[0];
  assert.equal(row.accepted_end_at.toISOString(),row.ended_at.toISOString());assert.ok(row.ended_at>row.paid_through);
  assert.equal(row.posted_minor,row.total);assert.equal(row.retained_until-row.ended_at,15*24*3600*1000);
  const waived=(await pool.query('SELECT starts_at,ends_at FROM rental_waived_periods WHERE rental_id=$1',[late.result.data.id])).rows[0];
  assert.equal(waived.starts_at.toISOString(),row.paid_through.toISOString());assert.equal(waived.ends_at.toISOString(),row.accepted_end_at.toISOString());
 } finally {await call(`/${rid}/end`,studentAuth,{});}
});
test('全部订单冻结汇总不符时保留待核事件；修复后恢复不重复扣款',async()=>{
 const order=await purchaseOn('s01');assert.equal(order.result.status,201,JSON.stringify(order.result));const rid=order.result.data.id;
 await pool.query('ALTER TABLE wallet_accounts DISABLE TRIGGER rental_reservation_account');
 await pool.query('UPDATE wallet_accounts SET reserved_minor=reserved_minor+1 WHERE user_id=$1',[student.id]);
 await pool.query('ALTER TABLE wallet_accounts ENABLE TRIGGER rental_reservation_account');
 try {
  const pending=await call(`/${rid}/end`,studentAuth,{});assert.equal(pending.status,201,JSON.stringify(pending));assert.equal(pending.data.status,'billing_pending');
  assert.equal((await pool.query('SELECT active FROM rental_allocations WHERE rental_id=$1',[rid])).rows[0].active,true);
  await pool.query("UPDATE hourly_rentals SET billing_pending_since=clock_timestamp()-interval '6 minutes' WHERE id=$1",[rid]);
  assert.equal((await worker.query('SELECT rental_recover($1) AS result',[rid])).rows[0].result.status,'billing_pending');
  assert.equal((await pool.query('SELECT severity FROM rental_incidents WHERE rental_id=$1',[rid])).rows[0].severity,'warning');
 } finally {await pool.query('UPDATE wallet_accounts SET reserved_minor=reserved_minor-1 WHERE user_id=$1',[student.id]);}
 assert.equal((await worker.query('SELECT rental_recover($1) AS result',[rid])).rows[0].result.status,'ended');
 assert.equal((await pool.query('SELECT closed_at FROM rental_incidents WHERE rental_id=$1',[rid])).rows[0].closed_at instanceof Date,true);
});
test('配额在等待钱包锁期间过期须拒绝；已提交冲正即使后来待核仍能幂等重放',async()=>{
 const account=await seed('student'),auth=await login(account);await grant(account,'100000');
 const request=(await pool.query(`INSERT INTO quota_requests(user_id,extra_gpu,reason,status,created_at,decided_at,decided_by,decision_reason)
  VALUES($1,1,'边界夹具','approved',clock_timestamp(),clock_timestamp(),$2,'边界夹具') RETURNING id`,[account.id,admin.id])).rows[0];
 await pool.query(`INSERT INTO quota_grants(request_id,user_id,extra_gpu,starts_at,expires_at)
  VALUES($1,$2,1,clock_timestamp()-interval '1 second',clock_timestamp()+interval '1 hour')`,[request.id,account.id]);
 const occupied=await purchaseOn('s03',auth,2);assert.equal(occupied.result.status,201,JSON.stringify(occupied.result));
 const q=(await call('/quote/s01?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',auth)).data;
 const body={mode:'hour',serverId:'s01',gpu:1,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:q.priceVersionId,templateVersionId:q.templateVersionId};
 await pool.query("UPDATE quota_grants SET expires_at=clock_timestamp()+interval '350 milliseconds' WHERE request_id=$1",[request.id]);
 const lock=await pool.connect();await lock.query('BEGIN');
 try {
  await lock.query('SELECT 1 FROM wallet_accounts WHERE user_id=$1 FOR UPDATE',[account.id]);
  const pending=call('',auth,body);await new Promise(resolve=>setTimeout(resolve,470));await lock.query('COMMIT');
  const denied=await pending;assert.equal(denied.status,409,JSON.stringify(denied));assert.match(denied.data.message,/配额/);
 } finally {await lock.query('ROLLBACK');lock.release();await call(`/${occupied.result.data.id}/end`,auth,{});}
 const original=await grant(student,'100');const reversalKey=randomUUID();
 const reversalBody={targetUserId:student.id,amountMinor:'100',reason:'已完成冲正重放',originalTransactionId:original.id};
 const reverse=()=>fetch(`${base}/api/v1/admin/wallet/reversals`,{method:'POST',headers:{Cookie:adminAuth.cookie,Origin:process.env.APP_ORIGIN,'X-CSRF-Token':adminAuth.csrf,'Content-Type':'application/json','Idempotency-Key':reversalKey},body:JSON.stringify(reversalBody)});
 const first=await reverse();assert.equal(first.status,201,await first.text());
 const order=await purchaseOn('s01');assert.equal(order.result.status,201,JSON.stringify(order.result));
 await pool.query("UPDATE hourly_rentals SET status='billing_pending',billing_pending_since=clock_timestamp() WHERE id=$1",[order.result.data.id]);
 const replay=await reverse();assert.equal(replay.status,201,await replay.text());
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM wallet_transactions WHERE original_transaction_id=$1',[original.id])).rows[0].n,1);
 assert.equal((await call(`/${order.result.data.id}/end`,studentAuth,{})).data.status,'ended');
});
test('Worker 晚到四分钟逐 H 连续追保；新购等待期间进入 A 的旧单必须先续保',async()=>{
 const first=await purchaseOn('s01');assert.equal(first.result.status,201,JSON.stringify(first.result));
 const rid=first.result.data.id;
 try {
  await pool.query(`UPDATE hourly_rentals SET starts_at=clock_timestamp()-interval '5 minutes',
   accounted_through=clock_timestamp()-interval '5 minutes',paid_through=clock_timestamp()-interval '4 minutes' WHERE id=$1`,[rid]);
  const caught=(await worker.query('SELECT rental_advance($1,NULL,false) AS result',[rid])).rows[0].result;
  assert.equal(caught.status,'active',JSON.stringify(caught));
  const row=(await pool.query(`SELECT r.paid_through,r.posted_minor,z.amount_minor,
   ceil(rental_cost_units(r.id,r.paid_through)/360000000000)::bigint AS upper,
   (SELECT count(*)::int FROM rental_audit a WHERE a.rental_id=r.id AND a.event='settle') AS steps
   FROM hourly_rentals r JOIN rental_reservations z ON z.rental_id=r.id WHERE r.id=$1`,[rid])).rows[0];
  assert.ok(row.steps>=4,`应逐窗追保，实际 ${row.steps}`);
  assert.ok(row.paid_through>new Date(Date.now()+30000),'active 必须越过 A');
  assert.equal(BigInt(row.amount_minor),BigInt(row.upper)-BigInt(row.posted_minor));
  await pool.query("UPDATE hourly_rentals SET paid_through=clock_timestamp()+interval '31 seconds' WHERE id=$1",[rid]);
  const q=(await call('/quote/s03?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',studentAuth)).data;
  const body={mode:'hour',serverId:'s03',gpu:1,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:q.priceVersionId,templateVersionId:q.templateVersionId};
  const walletLock=await pool.connect();await walletLock.query('BEGIN');
  let later;
  try {
   await walletLock.query('SELECT 1 FROM wallet_accounts WHERE user_id=$1 FOR UPDATE',[student.id]);
   const delayed=call('',studentAuth,body);await new Promise(resolve=>setTimeout(resolve,1250));
   await walletLock.query('COMMIT');later=await delayed;
  } finally {await walletLock.query('ROLLBACK');walletLock.release();}
  assert.equal(later.status,201,JSON.stringify(later));
  assert.ok((await pool.query('SELECT paid_through FROM hourly_rentals WHERE id=$1',[rid])).rows[0].paid_through>new Date(Date.now()+30000));
  assert.equal((await call(`/${later.data.id}/end`,studentAuth,{})).data.status,'ended');
 } finally {await call(`/${rid}/end`,studentAuth,{});}
});
test('固定两段价格边界以独立 NUMERIC 时间乘法精确核算全单舍入',async()=>{
 const order=await purchaseOn('s03');assert.equal(order.result.status,201,JSON.stringify(order.result));const rid=order.result.data.id;
 const next=(await pool.query(`INSERT INTO catalog_price_versions(server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly)
  VALUES('s03',clock_timestamp()+interval '300 milliseconds',777.1234,300,.4321,.1234,.0567)
  RETURNING id,effective_at`)).rows[0];
 await new Promise(resolve=>setTimeout(resolve,360));
 const ended=await call(`/${rid}/end`,studentAuth,{});assert.equal(ended.status,201,JSON.stringify(ended));
 const exact=(await pool.query(`SELECT r.cost_units::text AS units,r.posted_minor,
  (((extract(epoch FROM (p.effective_at-r.starts_at))*1000000::numeric)*
    (old.gpu_hourly+old.cpu_hourly+old.memory_gib_hourly+old.storage_gib_hourly)*10000::numeric)+
   ((extract(epoch FROM (r.ended_at-p.effective_at))*1000000::numeric)*
    (p.gpu_hourly+p.cpu_hourly+p.memory_gib_hourly+p.storage_gib_hourly)*10000::numeric))::text AS oracle,
   floor(((((extract(epoch FROM (p.effective_at-r.starts_at))*1000000::numeric)*
    (old.gpu_hourly+old.cpu_hourly+old.memory_gib_hourly+old.storage_gib_hourly)*10000::numeric)+
   ((extract(epoch FROM (r.ended_at-p.effective_at))*1000000::numeric)*
    (p.gpu_hourly+p.cpu_hourly+p.memory_gib_hourly+p.storage_gib_hourly)*10000::numeric))/360000000000)+0.5)::bigint AS rounded
   FROM hourly_rentals r JOIN catalog_price_versions old ON old.id=r.initial_price_version_id
   JOIN catalog_price_versions p ON p.id=$2 WHERE r.id=$1`,[rid,next.id])).rows[0];
 assert.equal(exact.units,exact.oracle);assert.equal(exact.posted_minor,exact.rounded);
});
test('真实管理员调价对运行租借执行 24h 规则、通知出箱与版本边界收费',async()=>{
 const order=await purchaseOn('s01');assert.equal(order.result.status,201,JSON.stringify(order.result));const rid=order.result.data.id;
 const target=(await pool.query('SELECT rental_id,user_id FROM catalog_active_price_targets WHERE rental_id=$1',[rid])).rows[0];
 assert.equal(target.user_id,student.id);
 const read=async()=>(await fetch(`${base}/api/v1/admin/catalog/servers`,{headers:{Cookie:adminAuth.cookie}}).then(res=>res.json())).servers.find(row=>row.id==='s01');
 const current=await read();
 const baseCommand={reason:'运行订单价格通知验收',gpuModel:current.gpuModel,onSale:current.onSale,
  gpuTotal:current.gpu.total,cpuTotal:current.cpu.total,memoryGiBTotal:current.memoryGiB.total,
  storageGiBTotal:current.storageGiB.total,dailyRentalMaxDays:current.dailyRentalMaxDays,expectedRevision:current.configRevision};
 const price=(hours)=>({effectiveAt:new Date(Date.now()+hours*3600000).toISOString(),gpuHourly:'88.1234',gpuDaily:'600.0000',
  cpuHourly:'0.4321',memoryGiBHourly:'0.1234',storageGiBHourly:'0.0567'});
 const issue=async(p)=>{const response=await fetch(`${base}/api/v1/admin/catalog/servers/s01/commands`,{method:'POST',
  headers:{Cookie:adminAuth.cookie,Origin:process.env.APP_ORIGIN,'X-CSRF-Token':adminAuth.csrf,'Content-Type':'application/json','Idempotency-Key':randomUUID()},
  body:JSON.stringify({...baseCommand,price:p})});return {status:response.status,data:await response.json()};};
 assert.equal((await issue(price(23))).status,422);
 const scheduled=await issue(price(25));assert.equal(scheduled.status,201,JSON.stringify(scheduled));
 assert.ok(scheduled.data.affectedUsers>=1);
 const notice=(await pool.query(`SELECT n.id,o.state,n.created_at,n.effective_at FROM catalog_notices n
  JOIN catalog_notice_outbox o ON o.notice_id=n.id WHERE n.price_version_id=$1 AND n.user_id=$2`,
  [scheduled.data.price.versionId,student.id])).rows[0];
 assert.equal(notice.state,'pending');assert.ok((notice.effective_at-notice.created_at)>=24*3600000);
 const own=await fetch(`${base}/api/v1/student/notices`,{headers:{Cookie:studentAuth.cookie}});
 assert.ok((await own.json()).notices.some(item=>item.id===notice.id));
 // 只在隔离测试库移动订单账务时间到已安排的版本边界；版本与通知仍由真实管理 API 创建。
 await pool.query(`UPDATE hourly_rentals SET starts_at=$2::timestamptz-interval '20 seconds',
  accounted_through=$2::timestamptz-interval '20 seconds',paid_through=$2::timestamptz+interval '20 seconds',
  accepted_end_at=$2::timestamptz+interval '10 seconds',status='billing_pending',billing_pending_since=clock_timestamp()
  WHERE id=$1`,[rid,notice.effective_at]);
 const settled=(await worker.query('SELECT rental_advance($1,NULL,false) AS result',[rid])).rows[0].result;
 assert.equal(settled.status,'ended',JSON.stringify(settled));
 const numeric=(await pool.query(`SELECT r.cost_units::text AS units,r.posted_minor,
  ((extract(epoch FROM (p.effective_at-r.starts_at))*1000000::numeric)*
   (old.gpu_hourly+old.cpu_hourly+old.memory_gib_hourly+old.storage_gib_hourly)*10000::numeric+
   (extract(epoch FROM (r.ended_at-p.effective_at))*1000000::numeric)*
   (p.gpu_hourly+p.cpu_hourly+p.memory_gib_hourly+p.storage_gib_hourly)*10000::numeric)::text AS oracle
  FROM hourly_rentals r JOIN catalog_price_versions p ON p.id=$2
  JOIN LATERAL (SELECT * FROM catalog_price_versions v WHERE v.server_id=r.server_id AND v.effective_at<=r.starts_at
    ORDER BY v.effective_at DESC,v.id DESC LIMIT 1) old ON true WHERE r.id=$1`,[rid,scheduled.data.price.versionId])).rows[0];
 assert.equal(numeric.units,numeric.oracle);
 assert.equal(BigInt(numeric.posted_minor),BigInt(Math.floor(Number(numeric.oracle)/360000000000+0.5)));
});
test('真实 Worker 入口故障释放、重新领取并仅提交一次累计扣款',async()=>{
 await pool.query(`INSERT INTO catalog_price_versions(server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly)
  VALUES('s03',clock_timestamp()-interval '2 minutes',10000,300,.25,.06,.02)`);
 const order=await purchaseOn('s03');assert.equal(order.result.status,201,JSON.stringify(order.result));const rid=order.result.data.id;
 await pool.query(`UPDATE hourly_rentals SET starts_at=clock_timestamp()-interval '50 seconds',
  accounted_through=clock_timestamp()-interval '50 seconds',paid_through=clock_timestamp()+interval '10 seconds' WHERE id=$1`,[rid]);
 await pool.query(`CREATE FUNCTION rental_test_worker_failure() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN IF NEW.rental_id=TG_ARGV[0]::uuid THEN RAISE EXCEPTION 'transient rental ledger failure'; END IF; RETURN NEW; END $$`);
 await pool.query(`CREATE TRIGGER rental_test_worker_failure BEFORE UPDATE ON rental_reservations FOR EACH ROW
  EXECUTE FUNCTION rental_test_worker_failure('${rid}')`);
 const {runRentalWorkerOnce}=await import('../apps/api/dist/worker/rental-worker.js');
 try {
  const failed=await runRentalWorkerOnce(workerConnectionString);
  assert.equal(failed.find(row=>row.id===rid)?.status,'error');
  const failedOrder=(await pool.query('SELECT status,billing_pending_since FROM hourly_rentals WHERE id=$1',[rid])).rows[0];
  assert.equal(failedOrder.status,'billing_pending');assert.ok(failedOrder.billing_pending_since);
  assert.equal((await pool.query('SELECT closed_at FROM rental_incidents WHERE rental_id=$1',[rid])).rows[0].closed_at,null);
  assert.equal((await pool.query('SELECT posted_minor FROM hourly_rentals WHERE id=$1',[rid])).rows[0].posted_minor,'0');
  assert.equal((await pool.query('SELECT lease_until<=clock_timestamp() AS free FROM rental_worker_claims WHERE rental_id=$1',[rid])).rows[0].free,true);
  await pool.query("UPDATE hourly_rentals SET billing_pending_since=clock_timestamp()-interval '6 minutes' WHERE id=$1",[rid]);
  assert.equal((await runRentalWorkerOnce(workerConnectionString)).find(row=>row.id===rid)?.status,'error');
  assert.equal((await pool.query("SELECT severity FROM rental_incidents WHERE rental_id=$1",[rid])).rows[0].severity,'warning');
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM rental_incident_actions WHERE rental_id=$1 AND action='alert'",[rid])).rows[0].n,2);
  await pool.query("UPDATE hourly_rentals SET billing_pending_since=clock_timestamp()-interval '31 minutes' WHERE id=$1",[rid]);
  assert.equal((await runRentalWorkerOnce(workerConnectionString)).find(row=>row.id===rid)?.status,'error');
  assert.equal((await pool.query("SELECT severity FROM rental_incidents WHERE rental_id=$1",[rid])).rows[0].severity,'responsibility');
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM rental_incident_actions WHERE rental_id=$1 AND action='alert'",[rid])).rows[0].n,3);
 } finally {await pool.query('DROP TRIGGER rental_test_worker_failure ON rental_reservations');await pool.query('DROP FUNCTION rental_test_worker_failure()');}
 await pool.query("UPDATE hourly_rentals SET paid_through=clock_timestamp()-interval '1 second' WHERE id=$1",[rid]);
 const recovered=await runRentalWorkerOnce(workerConnectionString);
 assert.equal(recovered.find(row=>row.id===rid)?.status,'active');
 const after=(await pool.query('SELECT posted_minor,paid_through FROM hourly_rentals WHERE id=$1',[rid])).rows[0];
 assert.ok(BigInt(after.posted_minor)>0n);assert.ok(after.paid_through>new Date(Date.now()+30000));
 assert.equal((await pool.query("SELECT count(*)::int AS n FROM wallet_transactions WHERE rental_id=$1 AND kind='rental_charge'",[rid])).rows[0].n,1);
 assert.equal((await runRentalWorkerOnce(workerConnectionString)).some(row=>row.id===rid),false);
 assert.equal((await pool.query('SELECT posted_minor FROM hourly_rentals WHERE id=$1',[rid])).rows[0].posted_minor,after.posted_minor);
 assert.equal((await pool.query("SELECT count(*)::int AS n FROM wallet_transactions WHERE rental_id=$1 AND kind='rental_charge'",[rid])).rows[0].n,1);
 assert.equal((await call(`/${rid}/end`,studentAuth,{})).data.status,'ended');
});
test('持续 Worker 扫描失败后继续轮询，SIGTERM 能有界退出',async()=>{
 const daemon=spawn(process.execPath,['scripts/rental-worker.mjs'],{
  env:{...process.env,RENTAL_WORKER_DATABASE_URL:'postgresql://127.0.0.1:1/unavailable',RENTAL_WORKER_POLL_MS:'1000'},
  stdio:['ignore','pipe','pipe']});
 let errors=0;daemon.stderr.on('data',chunk=>{errors+=(String(chunk).match(/租借扫描失败，将在下一轮重试/g)??[]).length});
 try{
  const deadline=Date.now()+5000;
  while(errors<2&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,100));
  assert.ok(errors>=2,'Worker 必须持续重试扫描');
 }finally{daemon.kill('SIGTERM');}
 const exit=await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>{daemon.kill('SIGKILL');reject(new Error('Worker 未响应 SIGTERM'))},2000);
  daemon.once('exit',(code,signal)=>{clearTimeout(timer);resolve({code,signal})});
 });
 assert.deepEqual(exit,{code:0,signal:null});
});
test('Worker 连接已建立但领域行锁等待时 SIGTERM 有界退出',async()=>{
 const order=await purchaseOn('s03');assert.equal(order.result.status,201,JSON.stringify(order.result));const rid=order.result.data.id;
 await pool.query("UPDATE hourly_rentals SET paid_through=clock_timestamp()+interval '10 seconds' WHERE id=$1",[rid]);
 const lock=await pool.connect();await lock.query('BEGIN');
 let daemon;
 try{
  await lock.query('SELECT 1 FROM quota_accounts WHERE user_id=$1 FOR UPDATE',[student.id]);
  daemon=spawn(process.execPath,['scripts/rental-worker.mjs'],{env:{...process.env,
   RENTAL_WORKER_DATABASE_URL:workerConnectionString,RENTAL_WORKER_POLL_MS:'1000'},stdio:['ignore','pipe','pipe']});
  daemon.stderr.on('data',()=>{});daemon.stdout.on('data',()=>{});
  const deadline=Date.now()+3000;
  while(Date.now()<deadline){
   const claimed=(await pool.query('SELECT attempts FROM rental_worker_claims WHERE rental_id=$1',[rid])).rows[0];
   if(claimed&&BigInt(claimed.attempts)>0n)break;
   await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.ok((await pool.query('SELECT attempts FROM rental_worker_claims WHERE rental_id=$1',[rid])).rows[0]?.attempts);
  const exit=new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{daemon.kill('SIGKILL');reject(new Error('Worker 在行锁等待中无法退出'))},8000);
   daemon.once('exit',(code,signal)=>{clearTimeout(timer);resolve({code,signal})});
  });
  const stoppedAt=Date.now();daemon.kill('SIGTERM');
  assert.deepEqual(await exit,{code:0,signal:null});
  assert.ok(Date.now()-stoppedAt<8000);
 }finally{if(daemon&&daemon.exitCode===null)daemon.kill('SIGKILL');await lock.query('ROLLBACK');lock.release();}
 assert.equal((await call(`/${rid}/end`,studentAuth,{})).data.status,'ended');
});
test('100 个跨机购买竞争个人两卡配额，容量、活动唯一性与冻结一致',async()=>{
 const account=await seed('student'),auth=await login(account);await grant(account,'100000');
 const before=(await pool.query("SELECT id,gpu_occupied FROM server_capacity WHERE id IN ('s01','s03') ORDER BY id")).rows;
 const q1=(await call('/quote/s01?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',auth)).data;
 const q3=(await call('/quote/s03?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',auth)).data;
 const requests=Array.from({length:100},(_,n)=>{const serverId=n%2?'s01':'s03',q=n%2?q1:q3;
  return call('',auth,{mode:'hour',serverId,gpu:1,cpu:1,memoryGiB:1,storageGiB:1,
   priceVersionId:q.priceVersionId,templateVersionId:q.templateVersionId});});
 const responses=await Promise.all(requests),success=responses.filter(r=>r.status===201);
 assert.equal(success.length,2,JSON.stringify(responses.filter(r=>![201,409].includes(r.status))));
 assert.equal(responses.filter(r=>r.status===409).length,98);
 const active=(await pool.query("SELECT id,server_id,instance_id FROM hourly_rentals WHERE user_id=$1 AND status='active'",[account.id])).rows;
 assert.equal(active.length,2);assert.equal(new Set(active.map(row=>row.instance_id)).size,2);
 for(const row of before){
  const current=(await pool.query('SELECT gpu_occupied FROM server_capacity WHERE id=$1',[row.id])).rows[0];
  assert.equal(current.gpu_occupied,row.gpu_occupied+active.filter(item=>item.server_id===row.id).length);
 }
 const sums=(await pool.query(`SELECT a.reserved_minor,coalesce(sum(z.amount_minor),0)::bigint AS reservations
  FROM wallet_accounts a LEFT JOIN rental_reservations z ON z.user_id=a.user_id WHERE a.user_id=$1 GROUP BY a.user_id`,[account.id])).rows[0];
 assert.equal(sums.reserved_minor,sums.reservations);
 for(const row of active)assert.equal((await call(`/${row.id}/end`,auth,{})).data.status,'ended');
});
test('同用户退租、Worker 续保及跨机新购交错后无重复结算或丢失占用',async()=>{
 const old=await purchaseOn('s01');assert.equal(old.result.status,201,JSON.stringify(old.result));const rid=old.result.data.id;
 await pool.query("UPDATE hourly_rentals SET paid_through=clock_timestamp()+interval '10 seconds' WHERE id=$1",[rid]);
 const q=(await call('/quote/s03?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',studentAuth)).data;
 const [end,workerResult,next]=await Promise.all([
  call(`/${rid}/end`,studentAuth,{reason:'terminate'}),worker.query('SELECT rental_recover($1) AS result',[rid]),
  call('',studentAuth,{mode:'hour',serverId:'s03',gpu:1,cpu:1,memoryGiB:1,storageGiB:1,
   priceVersionId:q.priceVersionId,templateVersionId:q.templateVersionId})]);
 assert.equal(end.status,201,JSON.stringify(end));assert.equal(end.data.status,'ended');
 assert.ok(['active','ended'].includes(workerResult.rows[0].result.status));
 assert.equal(next.status,201,JSON.stringify(next));
 const final=(await pool.query('SELECT status,posted_minor FROM hourly_rentals WHERE id=$1',[rid])).rows[0];
 assert.equal(final.status,'ended');
 assert.equal(final.posted_minor,(await pool.query('SELECT coalesce(sum(amount_minor),0)::bigint AS n FROM wallet_transactions WHERE rental_id=$1',[rid])).rows[0].n);
 assert.equal((await pool.query("SELECT count(*)::int AS n FROM hourly_rentals WHERE user_id=$1 AND status='active'",[student.id])).rows[0].n,1);
 const account=(await pool.query('SELECT reserved_minor FROM wallet_accounts WHERE user_id=$1',[student.id])).rows[0];
 assert.equal(account.reserved_minor,(await pool.query('SELECT coalesce(sum(amount_minor),0)::bigint AS n FROM rental_reservations WHERE user_id=$1',[student.id])).rows[0].n);
 assert.equal((await call(`/${next.data.id}/end`,studentAuth,{})).data.status,'ended');
});
test('冲正预检跨过第二张卡 A 阈值时有限重试并先续保两单',async()=>{
 const user=await seed('student'),auth=await login(user);await grant(user,'100000');const reversible=await grant(user,'100');
 const one=await purchaseOn('s01',auth),two=await purchaseOn('s03',auth);
 assert.equal(one.result.status,201);assert.equal(two.result.status,201);
 await pool.query("UPDATE hourly_rentals SET paid_through=clock_timestamp()+interval '10 seconds' WHERE id=$1",[one.result.data.id]);
 await pool.query("UPDATE hourly_rentals SET paid_through=clock_timestamp()+interval '31 seconds' WHERE id=$1",[two.result.data.id]);
 const lock=await pool.connect();await lock.query('BEGIN');
 let result;
 try {
  await lock.query("SELECT 1 FROM server_capacity WHERE id='s01' FOR UPDATE");
  const request=fetch(`${base}/api/v1/admin/wallet/reversals`,{method:'POST',headers:{Cookie:adminAuth.cookie,
   Origin:process.env.APP_ORIGIN,'X-CSRF-Token':adminAuth.csrf,'Content-Type':'application/json','Idempotency-Key':randomUUID()},
   body:JSON.stringify({targetUserId:user.id,amountMinor:'100',reason:'临近订单重验后冲正',originalTransactionId:reversible.id})});
  await new Promise(resolve=>setTimeout(resolve,1250));await lock.query('COMMIT');result=await request;
 } finally {await lock.query('ROLLBACK');lock.release();}
 assert.equal(result.status,201,await result.text());
 for(const rid of [one.result.data.id,two.result.data.id]) {
  assert.ok((await pool.query('SELECT paid_through FROM hourly_rentals WHERE id=$1',[rid])).rows[0].paid_through>new Date(Date.now()+30000));
  assert.equal((await call(`/${rid}/end`,auth,{})).data.status,'ended');
 }
});
test('真实配额降额与旧单结束、跨机新购交错：既有权益保留且锁后新购受限',async()=>{
 const user=await seed('student'),auth=await login(user);await grant(user,'100000');
 const quotaCall=async(path,identity,body)=>{const response=await fetch(`${base}/api/v1${path}`,{method:'POST',
  headers:{Cookie:identity.cookie,Origin:process.env.APP_ORIGIN,'X-CSRF-Token':identity.csrf,
   'Content-Type':'application/json','Idempotency-Key':randomUUID()},body:JSON.stringify(body)});
  return {status:response.status,data:await response.json()};};
 const approve=async(extra)=>{const request=await quotaCall('/quota/requests',auth,{extraGpu:extra,reason:'并发权益试验'});
  assert.equal(request.status,201,JSON.stringify(request));return request.data.id;};
 const firstGrant=await approve(2);
 assert.equal((await quotaCall(`/admin/quota/requests/${firstGrant}/decisions`,adminAuth,
  {decision:'approve',reason:'允许四卡运行'})).status,201);
 const old1=await purchaseOn('s03',auth,2),old2=await purchaseOn('s01',auth),old3=await purchaseOn('s01',auth);
 for(const order of [old1,old2,old3])assert.equal(order.result.status,201,JSON.stringify(order.result));
 assert.equal((await pool.query("SELECT sum(gpu)::int AS n FROM hourly_rentals WHERE user_id=$1 AND status='active'",[user.id])).rows[0].n,4);
 const downgrade=await approve(1);
 const candidateQuote=(await call('/quote/s01?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',auth)).data;
 const body={mode:'hour',serverId:'s01',gpu:1,cpu:1,memoryGiB:1,storageGiB:1,
  priceVersionId:candidateQuote.priceVersionId,templateVersionId:candidateQuote.templateVersionId};
 const lock=await pool.connect();await lock.query('BEGIN');
 let decision,ending,next;
 try {
  await lock.query('SELECT 1 FROM quota_accounts WHERE user_id=$1 FOR UPDATE',[user.id]);
  const pendingDecision=quotaCall(`/admin/quota/requests/${downgrade}/decisions`,adminAuth,
   {decision:'approve',reason:'将上限降至三卡，运行订单继续保留'});
  let waiting=false;
  for(let attempt=0;attempt<100;attempt++){
   waiting=(await pool.query(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
    AND query LIKE 'SELECT quota_command(%' AND wait_event_type='Lock') AS waiting`)).rows[0].waiting;
   if(waiting)break;await new Promise(resolve=>setTimeout(resolve,10));
  }
  assert.equal(waiting,true,'降额审批已排队等待同一配额账户锁');
  const pendingEnd=call(`/${old2.result.data.id}/end`,auth,{reason:'terminate'});
  const pendingPurchase=call('',auth,body);
  await new Promise(resolve=>setTimeout(resolve,30));await lock.query('COMMIT');
  [decision,ending,next]=await Promise.all([pendingDecision,pendingEnd,pendingPurchase]);
 } finally {await lock.query('ROLLBACK');lock.release();}
 assert.equal(decision.status,201,JSON.stringify(decision));assert.equal(decision.data.afterGpuLimit,3);
 assert.equal(ending.status,201,JSON.stringify(ending));assert.equal(ending.data.status,'ended');
 assert.equal(next.status,409,JSON.stringify(next));assert.match(next.data.message,/配额/);
 const afterBoth=await call('',auth,body);
 assert.equal(afterBoth.status,409,JSON.stringify(afterBoth));
 assert.equal(afterBoth.data.code,'GPU_QUOTA_EXCEEDED','降额及旧单结束均已提交后仍严格按 3 卡配额拒绝');
 for(const rid of [old1.result.data.id,old3.result.data.id]){
  const read=(await call(`/${rid}`,auth)).data;
  assert.equal(read.status,'active');assert.equal(read.entitlementState,'active');
 }
 assert.equal((await pool.query("SELECT sum(gpu)::int AS n FROM hourly_rentals WHERE user_id=$1 AND status='active'",[user.id])).rows[0].n,3);
 const account=(await pool.query('SELECT reserved_minor FROM wallet_accounts WHERE user_id=$1',[user.id])).rows[0];
 assert.equal(account.reserved_minor,(await pool.query('SELECT sum(amount_minor)::bigint AS n FROM rental_reservations WHERE user_id=$1',[user.id])).rows[0].n);
 for(const rid of [old1.result.data.id,old3.result.data.id])assert.equal((await call(`/${rid}/end`,auth,{})).data.status,'ended');
});
test('同实例第二笔活跃订单被部分唯一索引拒绝，事务内冻结和流水全部回滚',async()=>{
 const purchase=await purchaseOn('s03');assert.equal(purchase.result.status,201,JSON.stringify(purchase.result));
 const rid=purchase.result.data.id,instanceId=purchase.result.data.instanceId;
 const snapshot=async()=>{
  const [account,reserve,events,count,capacity,targets]=await Promise.all([
   pool.query('SELECT balance_minor,reserved_minor,last_sequence FROM wallet_accounts WHERE user_id=$1',[student.id]),
   pool.query('SELECT amount_minor FROM rental_reservations WHERE rental_id=$1',[rid]),
   pool.query('SELECT count(*)::int AS n FROM rental_reservation_events WHERE rental_id=$1',[rid]),
   pool.query('SELECT count(*)::int AS n FROM hourly_rentals WHERE instance_id=$1',[instanceId]),
   pool.query("SELECT gpu_occupied,cpu_occupied,memory_gib_occupied,storage_gib_occupied FROM server_capacity WHERE id='s03'"),
   pool.query('SELECT count(*)::int AS n FROM catalog_active_price_targets WHERE rental_id=$1',[rid])]);
  return {account:account.rows[0],reserve:reserve.rows[0],events:events.rows[0].n,
   count:count.rows[0].n,capacity:capacity.rows[0],targets:targets.rows[0].n};
 };
 const before=await snapshot(),client=await pool.connect();
 try {
  await client.query('BEGIN');
  await client.query('UPDATE wallet_accounts SET reserved_minor=reserved_minor+1 WHERE user_id=$1',[student.id]);
  await client.query('UPDATE rental_reservations SET amount_minor=amount_minor+1,updated_at=clock_timestamp() WHERE rental_id=$1',[rid]);
  await assert.rejects(client.query(`INSERT INTO hourly_rentals(instance_id,user_id,server_id,initial_price_version_id,
   gpu,cpu,memory_gib,storage_gib,starts_at,paid_through,accounted_through)
   SELECT instance_id,user_id,server_id,initial_price_version_id,gpu,cpu,memory_gib,storage_gib,
    clock_timestamp(),clock_timestamp()+interval '60 seconds',clock_timestamp()
   FROM hourly_rentals WHERE id=$1`,[rid]),error=>error.code==='23505'&&error.constraint==='hourly_one_active_instance');
 } finally {await client.query('ROLLBACK');client.release();}
 assert.deepEqual(await snapshot(),before,'唯一约束拒绝不得留下冻结、双分录、订单、容量或目录目标差异');
 assert.equal((await pool.query("SELECT count(*)::int AS n FROM hourly_rentals WHERE instance_id=$1 AND status='active'",[instanceId])).rows[0].n,1);
 assert.equal((await call(`/${rid}/end`,studentAuth,{})).data.status,'ended');
});
