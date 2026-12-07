import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID, scrypt as scryptCallback } from 'node:crypto';
import pg from 'pg';
import { performance } from 'node:perf_hooks';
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
 owner=`gridline_monitor_${randomBytes(6).toString('hex')}_test`;
 const url=new URL(source);url.pathname='/postgres';maintenance=new pg.Client({connectionString:url.toString()});await maintenance.connect();await maintenance.query(`CREATE DATABASE ${owner}`);
 input.pathname=`/${owner}`;pool=new pg.Pool({connectionString:input.toString()});
 execFileSync(process.execPath,['scripts/migrate.mjs'],{env:{...process.env,MIGRATION_DATABASE_URL:input.toString()}});
 role=`gridline_monitor_it_${randomBytes(5).toString('hex')}`;const secret=randomBytes(32).toString('hex');
 await pool.query(`CREATE ROLE ${role} LOGIN PASSWORD '${secret}'`);await pool.query(`GRANT gridline_runtime TO ${role}`);
 input.username=role;input.password=secret;process.env.DATABASE_URL=input.toString();runtime=new pg.Pool({connectionString:process.env.DATABASE_URL});
 workerRole=`gridline_monitor_worker_${randomBytes(5).toString('hex')}`;const workerSecret=randomBytes(32).toString('hex');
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
 assert.equal((await pool.query("SELECT count(*)::int AS n FROM notice_events WHERE object_id=$1 AND kind='idle_reclaimed'",[id])).rows[0].n,1);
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

