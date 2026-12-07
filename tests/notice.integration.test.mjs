import { before,after,test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes,randomUUID,scrypt } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { readFileSync, readdirSync } from 'node:fs';
import pg from 'pg';

const source=process.env.TEST_DATABASE_URL;
if(!source)throw new Error('保留清理测试要求隔离 PostgreSQL 18 TEST_DATABASE_URL');
const input=new URL(source);assert.match(input.pathname,/^\/[a-z0-9_]+_test$/);
const dbName=`gridline_notice_${randomBytes(6).toString('hex')}_test`;
let maintenance,pool,workerRole,workerUrl,runtimeRole,runtimeUrl,app,legacy;
const scryptAsync=promisify(scrypt);
const apiPassword='SyntheticRetentionApi-2026!';
const apiOrigin='http://127.0.0.1:5173';
async function apiAccount(role) {
 const id=randomUUID(),email=`${id}@example.test`,salt=randomBytes(32);
 const derived=await scryptAsync(apiPassword,salt,64,{N:16384,r:8,p:1,maxmem:64*1024*1024});
 const encoded=`scrypt$16384$8$1$${salt.toString('base64')}$${derived.toString('base64')}`;
 await pool.query('INSERT INTO auth_users(id,email,password_hash) VALUES($1,$2,$3)',[id,email,encoded]);
 await pool.query('INSERT INTO auth_user_roles(user_id,role) VALUES($1,$2)',[id,role]);
 return {id,email};
}
async function apiLogin(base,account) {
 const csrf=await fetch(`${base}/api/v1/auth/csrf`);
 const response=await fetch(`${base}/api/v1/auth/login`,{method:'POST',headers:{
  Cookie:csrf.headers.getSetCookie()[0].split(';')[0],Origin:apiOrigin,'X-CSRF-Token':(await csrf.json()).csrfToken,
  'Content-Type':'application/json'},body:JSON.stringify({email:account.email,password:apiPassword})});
 const data=await response.json();
 assert.equal(response.status,201,JSON.stringify(data));
 return {cookie:response.headers.getSetCookie()[0].split(';')[0],csrf:data.csrfToken};
}
async function fixture(mode='hour',until='72 hours',server='s03') {
 const userId=randomUUID(),instanceId=randomUUID(),rentalId=randomUUID(),start=new Date(Date.now()-2*86400000);
 await pool.query('INSERT INTO auth_users(id,email,password_hash) VALUES($1,$2,$3)',
  [userId,`${userId}@example.test`,'synthetic-test-hash']);
 await pool.query("INSERT INTO auth_user_roles(user_id,role) VALUES($1,'student')",[userId]);
 await pool.query('INSERT INTO wallet_accounts(user_id) VALUES($1)',[userId]);
 const template=(await pool.query('SELECT id FROM rental_template_versions LIMIT 1')).rows[0].id;
 const price=(await pool.query('SELECT id FROM catalog_price_versions WHERE server_id=$1 LIMIT 1',[server])).rows[0].id;
 const client=await pool.connect();
 try {
  await client.query('BEGIN');
  await client.query(`INSERT INTO rental_instances(id,user_id,server_id,template_version_id,run_state,data_state,retained_until,created_at)
   VALUES($1,$2,$3,$4,'stopped','retained',clock_timestamp()+$5::interval,clock_timestamp()-interval '2 days')`,
   [instanceId,userId,server,template,until]);
  await client.query(`INSERT INTO hourly_rentals(id,instance_id,user_id,server_id,initial_price_version_id,
   gpu,cpu,memory_gib,storage_gib,status,starts_at,paid_through,accounted_through,ended_at,rental_mode,
   scheduled_end_at,day_count,daily_price,prepaid_minor)
   VALUES($1,$2,$3,$4,$5,$6,1,1,2,'ended',$8::timestamptz,
    $8::timestamptz+interval '1 day',$8::timestamptz+interval '1 day',$8::timestamptz+interval '1 day',
    $7,CASE WHEN $7='day' THEN $8::timestamptz+interval '1 day' ELSE NULL END,
    CASE WHEN $7='day' THEN 1 ELSE NULL END,CASE WHEN $7='day' THEN 0 ELSE NULL END,
    CASE WHEN $7='day' THEN 0 ELSE NULL END)`,
   [rentalId,instanceId,userId,server,price,mode==='none'?0:1,mode,start]);
  await client.query(`INSERT INTO rental_allocations(rental_id,instance_id,server_id,gpu,cpu,memory_gib,storage_gib,active)
   VALUES($1,$2,$3,$4,1,1,2,false)`,[rentalId,instanceId,server,mode==='none'?0:1]);
  await client.query('INSERT INTO rental_reservations(rental_id,user_id,amount_minor,updated_at) VALUES($1,$2,0,clock_timestamp())',[rentalId,userId]);
  if(mode==='day')await client.query(`INSERT INTO rental_day_blocks(rental_id,day_index,starts_at,ends_at,price_version_id,daily_price,amount_minor)
   VALUES($1,1,$2::timestamptz,$2::timestamptz+interval '1 day',$3,0,0)`,[rentalId,start,price]);
  await client.query('UPDATE server_capacity SET storage_gib_occupied=storage_gib_occupied+2 WHERE id=$1',[server]);
  await client.query('COMMIT');
 } catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}
 return {userId,instanceId,rentalId,server};
}
before(async()=>{
 const url=new URL(source);url.pathname='/postgres';maintenance=new pg.Client({connectionString:url.href});
 await maintenance.connect();await maintenance.query(`CREATE DATABASE ${dbName}`);
 url.pathname=`/${dbName}`;pool=new pg.Pool({connectionString:url.href});
 // Seed a genuine 026 schema before running the normal migration entry point.
 await pool.query('CREATE TABLE schema_migrations(name text PRIMARY KEY,applied_at timestamptz DEFAULT clock_timestamp())');
 for(const name of readdirSync('db/migrations').filter(name=>name.endsWith('.sql')&&name<'027').sort()){
  const client=await pool.connect();
  try{
   await client.query('BEGIN');await client.query(readFileSync('db/migrations/'+name,'utf8'));
   await client.query('INSERT INTO schema_migrations(name) VALUES($1)',[name]);await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}
 }
 const daily=await fixture('day'),retained=await fixture('none','23 hours'),admin=await apiAccount('admin');
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  await client.query("UPDATE hourly_rentals SET status='active',ended_at=NULL WHERE id=$1",[daily.rentalId]);
  await client.query("UPDATE rental_instances SET run_state='gpu_running',data_state='active_data',retained_until=NULL WHERE id=$1",[daily.instanceId]);
  await client.query('UPDATE rental_allocations SET active=true WHERE rental_id=$1',[daily.rentalId]);
  await client.query("UPDATE server_capacity SET gpu_occupied=gpu_occupied+1,cpu_occupied=cpu_occupied+1,memory_gib_occupied=memory_gib_occupied+1 WHERE id='s03'");
  await client.query('INSERT INTO student_gpu_usage(user_id,occupied_gpu) VALUES($1,1)',[daily.userId]);
  await client.query('COMMIT');
 }catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}
 const price=(await pool.query("SELECT id FROM catalog_price_versions WHERE server_id='s03' LIMIT 1")).rows[0].id;
 await pool.query(`INSERT INTO catalog_notices VALUES($1,'s03',$2,$3,'旧价格通知','升级前价格事件',clock_timestamp()+interval '24 hours',clock_timestamp(),NULL)`,
  [randomUUID(),daily.userId,price]);
 const request=randomUUID();
 await pool.query(`INSERT INTO quota_requests(id,user_id,extra_gpu,reason,status,created_at,decided_at,decided_by,decision_reason)
  VALUES($1,$2,2,'升级前增额','approved',clock_timestamp(),clock_timestamp(),$3,'批准升级测试')`,[request,daily.userId,admin.id]);
 await pool.query(`INSERT INTO quota_grants(request_id,user_id,extra_gpu,starts_at,expires_at)
  VALUES($1,$2,2,clock_timestamp()-interval '1 month',clock_timestamp()+interval '1 hour')`,[request,daily.userId]);
 await pool.query("INSERT INTO quota_outbox(request_id,event,user_id,available_at) VALUES($1,'approved',$2,clock_timestamp()),($1,'expiring',$2,clock_timestamp())",[request,daily.userId]);
 await pool.query('SELECT retention_scan(100)');
 await pool.query("INSERT INTO monitor_alerts(rental_id,detail,phase) VALUES($1,'synthetic old failure','sampling')",[daily.rentalId]);
 await pool.query("INSERT INTO retention_failures(instance_id,attempt,detail,occurred_at) VALUES($1,1,'synthetic old cleanup',clock_timestamp())",[retained.instanceId]);
 const billing=await fixture('hour','23 hours','s01');
 const billingClient=await pool.connect();
 try {
  await billingClient.query('BEGIN');
  await billingClient.query("UPDATE hourly_rentals SET status='billing_pending',ended_at=NULL,billing_pending_since=clock_timestamp() WHERE id=$1",[billing.rentalId]);
  await billingClient.query("UPDATE rental_instances SET run_state='gpu_running',data_state='active_data',retained_until=NULL WHERE id=$1",[billing.instanceId]);
  await billingClient.query('UPDATE rental_allocations SET active=true WHERE rental_id=$1',[billing.rentalId]);
  await billingClient.query("UPDATE server_capacity SET gpu_occupied=gpu_occupied+1,cpu_occupied=cpu_occupied+1,memory_gib_occupied=memory_gib_occupied+1 WHERE id='s01'");
  await billingClient.query('INSERT INTO student_gpu_usage(user_id,occupied_gpu) VALUES($1,1)',[billing.userId]);
  await billingClient.query(`INSERT INTO rental_incidents(rental_id,opened_at,severity,updated_at,detail,assigned_to)
   VALUES($1,clock_timestamp(),'warning',clock_timestamp(),'synthetic old billing failure',$2)`,[billing.rentalId,admin.id]);
  await billingClient.query(`INSERT INTO rental_incident_actions(rental_id,actor_user_id,action,reason,occurred_at)
   VALUES($1,$2,'alert','synthetic old billing failure',clock_timestamp())`,[billing.rentalId,admin.id]);
  await billingClient.query('COMMIT');
 } catch(error) {await billingClient.query('ROLLBACK');throw error} finally {billingClient.release()}
 legacy={daily,retained,billing,admin};
 execFileSync(process.execPath,['scripts/migrate.mjs'],{env:{...process.env,MIGRATION_DATABASE_URL:url.href}});
 workerRole=`gridline_notice_check_${randomBytes(5).toString('hex')}`;
 const password=randomBytes(24).toString('hex');
 await pool.query(`CREATE ROLE ${workerRole} LOGIN PASSWORD '${password}'`);
 await pool.query(`GRANT gridline_notice_worker TO ${workerRole}`);
 url.username=workerRole;url.password=password;workerUrl=url.href;
 runtimeRole=`gridline_retention_api_${randomBytes(5).toString('hex')}`;
 await pool.query(`CREATE ROLE ${runtimeRole} LOGIN PASSWORD '${password}'`);
 await pool.query(`GRANT gridline_runtime TO ${runtimeRole}`);
 url.username=runtimeRole;runtimeUrl=url.href;
});
after(async()=>{await app?.close();await pool?.end();if(maintenance){await maintenance.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
 if(workerRole)await maintenance.query(`DROP ROLE IF EXISTS ${workerRole}`);
 if(runtimeRole)await maintenance.query(`DROP ROLE IF EXISTS ${runtimeRole}`);await maintenance.end()}});


async function deliver() {
 const {runNoticeWorkerOnce}=await import('../apps/api/dist/worker/notice-worker.js');
 return runNoticeWorkerOnce(workerUrl);
}
async function list(user,audience='student') {
 return (await pool.query('SELECT notice_read($1,$2) AS n',[user,audience])).rows.map(row=>row.n);
}
test('026 upgrade imports old price, quota, retention, active daily and unresolved administrator sources',async()=>{
 await deliver();
 const daily=await list(legacy.daily.userId);
 assert.deepEqual(daily.map(n=>n.kind).sort(),['daily_expiring','price_change','quota_approved','quota_expiring']);
 const rental=(await pool.query('SELECT scheduled_end_at FROM hourly_rentals WHERE id=$1',[legacy.daily.rentalId])).rows[0];
 assert.equal(new Date(daily.find(n=>n.kind==='daily_expiring').targetAt).getTime(),rental.scheduled_end_at.getTime());
 assert.deepEqual((await list(legacy.retained.userId)).map(n=>n.kind).sort(),['retention_24','retention_72']);
 const alerts=await list(legacy.admin.id,'admin');
 assert.deepEqual(alerts.map(n=>n.kind).sort(),['billing_exception','monitor_exception','retention_exception']);
 const billingAlert=alerts.find(n=>n.kind==='billing_exception');
 assert.equal(billingAlert.objectId,legacy.billing.rentalId);
 assert.equal(billingAlert.incidentState,'open');
 assert.equal(JSON.stringify(billingAlert).includes('synthetic old billing failure'),false);
 const source=(await pool.query("SELECT occurred_at FROM rental_incident_actions WHERE rental_id=$1 AND action='alert'",[legacy.billing.rentalId])).rows[0];
 assert.equal(new Date(billingAlert.targetAt).getTime(),source.occurred_at.getTime());
 await deliver();assert.equal((await list(legacy.daily.userId)).length,4);
 assert.equal((await list(legacy.admin.id,'admin')).filter(n=>n.kind==='billing_exception').length,1);
});
test('source transactions roll back notifications; price and quota reminders are delivered once',async()=>{
 const owner=await apiAccount('student'),admin=await apiAccount('admin');
 const price=(await pool.query("SELECT id FROM catalog_price_versions WHERE server_id='s03' LIMIT 1")).rows[0].id;
 const client=await pool.connect();
 try {
  await client.query('BEGIN');
  await client.query(`INSERT INTO catalog_notices VALUES($1,'s03',$2,$3,'调价通知','未来调价',clock_timestamp()+interval '24 hours',clock_timestamp(),NULL)`,[randomUUID(),owner.id,price]);
  await client.query('ROLLBACK');
 } finally {client.release()}
 assert.equal((await pool.query('SELECT count(*)::int n FROM notice_events WHERE recipient_id=$1',[owner.id])).rows[0].n,0);
 await pool.query(`INSERT INTO catalog_notices VALUES($1,'s03',$2,$3,'调价通知','未来调价',clock_timestamp()+interval '24 hours',clock_timestamp(),NULL)`,[randomUUID(),owner.id,price]);
 const request=randomUUID();
 await pool.query(`INSERT INTO quota_requests(id,user_id,extra_gpu,reason,status,created_at,decided_at,decided_by,decision_reason)
 VALUES($1,$2,2,'合成测试需要','approved',clock_timestamp(),clock_timestamp(),$3,'批准合成测试')`,[request,owner.id,admin.id]);
 await pool.query(`INSERT INTO quota_grants(request_id,user_id,extra_gpu,starts_at,expires_at)
 VALUES($1,$2,2,clock_timestamp()-interval '1 month',clock_timestamp()+interval '1 hour')`,[request,owner.id]);
 await pool.query("INSERT INTO quota_outbox(request_id,event,user_id,available_at) VALUES($1,'approved',$2,clock_timestamp()),($1,'expiring',$2,clock_timestamp())",[request,owner.id]);
 await deliver();await deliver();
 const rows=await list(owner.id);
 assert.deepEqual(rows.map(n=>n.kind).sort(),['price_change','quota_approved','quota_expiring']);
 assert.ok(rows.every(n=>n.objectId&&n.reason&&n.targetAt));
 assert.equal(rows.find(n=>n.kind==='quota_expiring').action,'view_quota');
 await pool.query('UPDATE quota_grants SET replaced_at=clock_timestamp() WHERE request_id=$1',[request]);
 assert.equal((await list(owner.id)).find(n=>n.kind==='quota_expiring').action,'view');
});

test('delivery failure, expired lease and stale completion preserve one inbox row',async()=>{
 const f=await fixture();await pool.query('SELECT retention_scan(100)');
 const event=(await pool.query("SELECT id FROM notice_events WHERE recipient_id=$1 AND kind='retention_72'",[f.userId])).rows[0].id;
 const {runNoticeWorkerOnce}=await import('../apps/api/dist/worker/notice-worker.js');
 const shutdown=new globalThis.AbortController();shutdown.abort();
 assert.deepEqual(await runNoticeWorkerOnce(workerUrl,100,shutdown.signal),[]);
 assert.equal((await pool.query('SELECT attempts FROM notice_outbox WHERE event_id=$1',[event])).rows[0].attempts,0);
 const worker=new pg.Client({connectionString:workerUrl});await worker.connect();
 try {
  const claim=(await worker.query('SELECT * FROM notice_claim(100)')).rows.find(r=>r.event_id===event);assert.ok(claim);
  assert.equal((await worker.query('SELECT notice_finish($1,$2,false,$3) ok',[event,claim.attempt,'synthetic delivery failure'])).rows[0].ok,true);
  const admin=await apiAccount('admin');
  assert.ok((await pool.query('SELECT notice_failures_read($1) n',[admin.id])).rows.some(r=>r.n.eventId===event));
  assert.equal((await list(f.userId)).length,0);
  await pool.query("UPDATE notice_outbox SET lease_until='-infinity' WHERE event_id=$1",[event]);
  const retry=(await worker.query('SELECT * FROM notice_claim(100)')).rows.find(r=>r.event_id===event);
  assert.equal(retry.attempt,2);
  assert.equal((await worker.query('SELECT notice_finish($1,$2,true,NULL) ok',[event,claim.attempt])).rows[0].ok,false);
  // Simulate a crashed consumer whose sending lease has expired.
  await pool.query("UPDATE notice_outbox SET lease_until='-infinity' WHERE event_id=$1",[event]);
  const reclaimed=(await worker.query('SELECT * FROM notice_claim(100)')).rows.find(r=>r.event_id===event);
  assert.equal(reclaimed.attempt,3);
  assert.equal((await worker.query('SELECT notice_finish($1,$2,true,NULL) ok',[event,retry.attempt])).rows[0].ok,false);
  assert.equal((await worker.query('SELECT notice_finish($1,$2,true,NULL) ok',[event,reclaimed.attempt])).rows[0].ok,true);
  assert.equal((await worker.query('SELECT notice_finish($1,$2,true,NULL) ok',[event,retry.attempt])).rows[0].ok,false);
  assert.equal((await list(f.userId)).length,1);
  const recovered=(await pool.query('SELECT notice_failures_read($1) n',[admin.id])).rows.find(r=>r.n.eventId===event).n;
  assert.equal(recovered.state,'sent');
  assert.deepEqual(recovered.history.map(a=>a.state),['failed','expired']);
  await assert.rejects(worker.query('SELECT * FROM notice_events'),/permission denied/);
 } finally {await worker.end()}
});

test('72/24 reminders keep precise deadlines, deduplicate and stale actions become view',async()=>{
 const f=await fixture('none','23 hours');
 const before=(await pool.query('SELECT retained_until FROM rental_instances WHERE id=$1',[f.instanceId])).rows[0].retained_until;
 await pool.query('SELECT retention_scan(100)');await pool.query('SELECT retention_scan(100)');await deliver();
 const notices=await list(f.userId);
 assert.deepEqual(notices.map(n=>n.kind).sort(),['retention_24','retention_72']);
 assert.ok(notices.every(n=>n.action==='restore_or_delete'&&new Date(n.targetAt).getTime()===before.getTime()));
 await pool.query("UPDATE rental_instances SET retained_until=clock_timestamp()-interval '1 second' WHERE id=$1",[f.instanceId]);
 assert.ok((await list(f.userId)).every(n=>n.action==='view'));
});

test('rental, cleanup and administrator exception sources use real domain rows',async()=>{
 const admin=await apiAccount('admin'),f=await fixture('hour'),daily=await fixture('day');
 await pool.query("UPDATE hourly_rentals SET end_reason='balance_insufficient' WHERE id=$1",[f.rentalId]);
 await pool.query(`INSERT INTO rental_audit(rental_id,event,occurred_at,detail) VALUES
 ($1,'settle',clock_timestamp(),'{}'),($1,'idle_reclaimed',clock_timestamp(),'{}'),
 ($1,'pending',clock_timestamp(),'{}'),($1,'end',clock_timestamp(),'{}'),
 ($2,'purchase',clock_timestamp(),'{}'),($2,'end',clock_timestamp(),'{}')`,[f.rentalId,daily.rentalId]);
 await pool.query(`INSERT INTO monitor_alerts(rental_id,attempts,detail,phase) VALUES($1,1,'synthetic failure','sampling')`,[f.rentalId]);
 await pool.query("INSERT INTO rental_incident_actions(rental_id,action,reason,occurred_at) VALUES($1,'alert','synthetic alert',clock_timestamp())",[f.rentalId]);
 await pool.query("INSERT INTO retention_failures(instance_id,attempt,detail,occurred_at) VALUES($1,1,'synthetic cleanup failure',clock_timestamp())",[f.instanceId]);
 await pool.query('SELECT retention_delete($1,$2,$3,$4)',[f.userId,f.instanceId,Buffer.alloc(32,1),Buffer.alloc(32,2)]);
 await deliver();
 const kinds=(await list(f.userId)).map(n=>n.kind);
 for(const kind of ['hourly_charge','idle_reclaimed','billing_pending','balance_insufficient','data_cleaned']) assert.ok(kinds.includes(kind),kind);
 const day=(await list(daily.userId));
 assert.ok(day.some(n=>n.kind==='daily_expiring'));assert.ok(day.some(n=>n.kind==='daily_ended'));
 const expiry=day.find(n=>n.kind==='daily_expiring');
 const scheduled=(await pool.query('SELECT scheduled_end_at FROM hourly_rentals WHERE id=$1',[daily.rentalId])).rows[0].scheduled_end_at;
 assert.equal(new Date(expiry.targetAt).getTime(),scheduled.getTime());
 const alerts=await list(admin.id,'admin');
 assert.deepEqual(alerts.map(n=>n.kind).sort(),['billing_exception','monitor_exception','retention_exception']);
 assert.ok(alerts.every(n=>n.objectKind==='incident'&&!JSON.stringify(n).includes('synthetic failure')));
});

test('HTTP list, detail and mark-read enforce owner and audience with restricted DB account',async()=>{
 const owner=await apiAccount('student'),other=await apiAccount('student'),admin=await apiAccount('admin');
 process.env.DATABASE_URL=runtimeUrl;process.env.SESSION_SECRET=randomBytes(48).toString('hex');process.env.APP_ORIGIN=apiOrigin;
 process.env.ENABLE_INTERNAL_RENTAL='true';
 const {start}=await import('../apps/api/dist/main.js');app=await start(0);const base=await app.getUrl();
 await pool.query("SELECT notice_enqueue($1,'student','price_change','server','s03','调价通知','价格即将变化',clock_timestamp(),clock_timestamp(),clock_timestamp(),'test','test')",[owner.id]);
 await deliver();const own=await apiLogin(base,owner),foreign=await apiLogin(base,other),adminAuth=await apiLogin(base,admin);
 const request=async(path,auth,method='GET')=>{
  const me=await fetch(base+'/api/v1/auth/me',{headers:{Cookie:auth.cookie}});const identity=await me.json();
  return fetch(base+path,{method,headers:{Cookie:auth.cookie,Origin:apiOrigin,'X-CSRF-Token':identity.csrfToken,'Content-Type':'application/json'},...(method==='POST'?{body:'{}'}:{})});
 };
 const path='/api/v1/student/notification-center';
 const response=await request(path,own);assert.equal(response.status,200);const {notices}=await response.json();assert.equal(notices.length,1);
 const id=notices[0].id;
 assert.equal((await request(`${path}/${id}`,foreign)).status,404);
 assert.equal((await request(`${path}/${id}/read`,foreign,'POST')).status,404);
 assert.equal((await request(path,adminAuth)).status,403);
 assert.equal((await request('/api/v1/admin/notification-center/failures',own)).status,403);
 assert.equal((await request(`${path}/${id}/read`,own,'POST')).status,201);
 assert.ok((await (await request(`${path}/${id}`,own)).json()).readAt);
 const restricted=new pg.Client({connectionString:runtimeUrl});await restricted.connect();
 try {await assert.rejects(restricted.query('SELECT * FROM notice_events'),/permission denied/)}finally{await restricted.end()}
});

test('real low-balance purchase emits a risk notice at its exact funded-through time',async()=>{
 const owner=await apiAccount('student'),admin=await apiAccount('admin'),base=await app.getUrl();
 const studentAuth=await apiLogin(base,owner),adminAuth=await apiLogin(base,admin);
 const call=async(path,auth,body)=>{
  const response=await fetch(base+'/api/v1'+path,{method:body?'POST':'GET',headers:{
   Cookie:auth.cookie,Origin:apiOrigin,'X-CSRF-Token':auth.csrf,'Content-Type':'application/json',
   'Idempotency-Key':randomUUID()},...(body?{body:JSON.stringify(body)}:{})});
  const data=await response.json();assert.ok(response.ok,JSON.stringify(data));return data;
 };
 await call('/admin/wallet/grants',adminAuth,{targetUserId:owner.id,amountMinor:'1',reason:'隔离余额风险测试'});
 const quote=await call('/student/rentals/quote/s01?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',studentAuth);
 const order=await call('/student/rentals',studentAuth,{mode:'hour',serverId:'s01',gpu:1,cpu:1,memoryGiB:1,storageGiB:1,
  priceVersionId:quote.priceVersionId,templateVersionId:quote.templateVersionId});
 await deliver();
 const risk=(await list(owner.id)).find(n=>n.kind==='balance_risk');
 assert.ok(risk);
 const rental=(await pool.query('SELECT starts_at,paid_through FROM hourly_rentals WHERE id=$1',[order.id])).rows[0];
 assert.equal(new Date(risk.targetAt).getTime(),rental.paid_through.getTime());
 assert.ok(rental.paid_through.getTime()-rental.starts_at.getTime()<60000);
 assert.equal(risk.objectId,order.id);
 assert.equal(risk.action,'view_rental');
});

test('stable inbox cursor discovers older notices beyond 100 and rejects foreign cursors',async()=>{
 const owner=await apiAccount('student'),other=await apiAccount('student');
 await pool.query(`SELECT notice_enqueue($1,'student','price_change','server','s03','历史价格通知','分页测试',
  clock_timestamp(),clock_timestamp()+n*interval '1 second',clock_timestamp(),'test',n::text)
  FROM generate_series(1,105) n`,[owner.id]);
 await deliver();await deliver();
 const base=await app.getUrl(),auth=await apiLogin(base,owner),foreign=await apiLogin(base,other);
 const path=base+'/api/v1/student/notification-center';
 const first=await (await fetch(path,{headers:{Cookie:auth.cookie}})).json();
 assert.equal(first.notices.length,100);assert.ok(first.nextCursor);
 const second=await (await fetch(path+'?after='+first.nextCursor,{headers:{Cookie:auth.cookie}})).json();
 assert.equal(second.notices.length,5);assert.equal(second.nextCursor,null);
 assert.equal(new Set([...first.notices,...second.notices].map(n=>n.id)).size,105);
 assert.equal((await fetch(path+'?after='+first.nextCursor,{headers:{Cookie:foreign.cookie}})).status,404);
 // A newly delivered reminder cannot shift the boundary of an already-issued cursor.
 await pool.query("SELECT notice_enqueue($1,'student','price_change','server','s03','新价格通知','分页测试',clock_timestamp(),clock_timestamp()+interval '1 day',clock_timestamp(),'test','new')",[owner.id]);
 await deliver();
 const stable=await (await fetch(path+'?after='+first.nextCursor,{headers:{Cookie:auth.cookie}})).json();
 assert.deepEqual(stable.notices.map(n=>n.id),second.notices.map(n=>n.id));
});

async function runDaemonUntilDelivered(recipientId, expectedCount, signal) {
 const daemon=spawn(process.execPath,['scripts/notice-worker.mjs'],{
  env:{...process.env,NOTICE_WORKER_DATABASE_URL:workerUrl,NOTICE_WORKER_POLL_MS:'1000'},
  stdio:['ignore','ignore','pipe'],
 });
 let diagnostics='',spawnError;
 daemon.stderr.on('data',chunk=>{diagnostics=(diagnostics+String(chunk)).slice(-2000)});
 daemon.on('error',error=>{spawnError=error});
 const closed=new Promise(resolve=>daemon.once('close',(code,exitSignal)=>resolve({code,signal:exitSignal})));
 try {
  const deadline=Date.now()+8000;
  let delivered=0;
  while(Date.now()<deadline) {
   if(spawnError)throw spawnError;
   assert.equal(daemon.exitCode,null,`通知 Worker 提前退出 ${diagnostics}`);
   assert.equal(daemon.signalCode,null,`通知 Worker 提前收到信号 ${diagnostics}`);
   delivered=(await pool.query('SELECT count(*)::int AS n FROM notice_inbox WHERE recipient_id=$1',[recipientId])).rows[0].n;
   if(delivered===expectedCount)break;
   await delay(25);
  }
  assert.equal(delivered,expectedCount,`真实通知 Worker 未完成投递 ${diagnostics}`);
  const stoppedAt=Date.now(),timeout=new globalThis.AbortController();
  try {
   assert.equal(daemon.kill(signal),true);
   const exit=await Promise.race([
    closed,
    delay(8000,undefined,{signal:timeout.signal}).then(()=>{throw new Error(`通知 Worker 未在8秒内响应 ${signal}`)}),
   ]);
   assert.deepEqual(exit,{code:0,signal:null},diagnostics);
   assert.ok(Date.now()-stoppedAt<8000);
  } finally {timeout.abort()}
 } finally {
  if(daemon.exitCode===null&&daemon.signalCode===null)daemon.kill('SIGKILL');
  await closed;
 }
}

for(const signal of ['SIGTERM','SIGINT']) {
 test(`real notice daemon delivers, exits within bounds on ${signal}, and restarts without duplication`,{
  skip:process.platform==='win32'?'POSIX signal exit semantics require Linux verification':false,
  timeout:40000,
 },async()=>{
  const owner=await apiAccount('student');
  await pool.query(`SELECT notice_enqueue($1,'student','price_change','server','s03','进程测试首条通知','真实Worker投递',
   clock_timestamp(),clock_timestamp(),clock_timestamp(),'process_test','first')`,[owner.id]);
  await runDaemonUntilDelivered(owner.id,1,signal);
  const first=(await pool.query(`SELECT e.id,o.attempts,i.id AS inbox_id FROM notice_events e
   JOIN notice_outbox o ON o.event_id=e.id JOIN notice_inbox i ON i.event_id=e.id
   WHERE e.recipient_id=$1`,[owner.id])).rows[0];
  assert.equal(first.attempts,1);
  await pool.query(`SELECT notice_enqueue($1,'student','price_change','server','s01','进程重启后通知','真实Worker重启',
   clock_timestamp(),clock_timestamp(),clock_timestamp(),'process_test','second')`,[owner.id]);
  await runDaemonUntilDelivered(owner.id,2,signal);
  const afterRestart=(await pool.query(`SELECT o.attempts,count(i.id)::int AS copies,min(i.id::text) AS inbox_id
   FROM notice_outbox o JOIN notice_inbox i ON i.event_id=o.event_id
   WHERE o.event_id=$1 GROUP BY o.attempts`,[first.id])).rows[0];
  assert.equal(afterRestart.attempts,1);
  assert.equal(afterRestart.copies,1);
  assert.equal(afterRestart.inbox_id,first.inbox_id);
  const rows=await list(owner.id);
  assert.equal(rows.length,2);
  assert.equal(new Set(rows.map(row=>row.id)).size,2);
 });
}
