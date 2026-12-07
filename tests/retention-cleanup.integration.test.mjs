import { before,after,test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes,randomUUID,createHash,scrypt } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import pg from 'pg';

const source=process.env.TEST_DATABASE_URL;
if(!source)throw new Error('保留清理测试要求隔离 PostgreSQL 18 TEST_DATABASE_URL');
const input=new URL(source);assert.match(input.pathname,/^\/[a-z0-9_]+_test$/);
const dbName=`gridline_cleanup_${randomBytes(6).toString('hex')}_test`;
let maintenance,pool,workerRole,workerUrl,runtimeRole,runtimeUrl,app;
const hash=value=>createHash('sha256').update(value).digest();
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
 assert.equal(response.status,201,await response.text());
 return response.headers.getSetCookie()[0].split(';')[0];
}
let freePrice;
async function zeroPrice() {
 if(freePrice)return freePrice;
 const row=await pool.query(`INSERT INTO catalog_price_versions(server_id,effective_at,gpu_hourly,gpu_daily,
  cpu_hourly,memory_gib_hourly,storage_gib_hourly)
  VALUES('s03',clock_timestamp()-interval '1 second',0,0,0,0,0) RETURNING id`);
 freePrice=row.rows[0].id;return freePrice;
}
async function restoreNoCard(f,label,db=pool) {
 const price=await zeroPrice();
 const template=(await pool.query('SELECT template_version_id FROM rental_instances WHERE id=$1',[f.instanceId])).rows[0].template_version_id;
 return db.query('SELECT rental_restore($1,$2,0,1,1,2,$3,$4,$5,$6,NULL::integer) AS result',
  [f.userId,f.instanceId,price,template,hash(`restore-key-${label}`),hash(`restore-request-${label}`)]);
}
async function assertInstanceInvariant(f,expected) {
 const instance=(await pool.query('SELECT data_state FROM rental_instances WHERE id=$1',[f.instanceId])).rows[0];
 assert.equal(instance.data_state,expected);
 const rows=(await pool.query('SELECT storage_holder,storage_gib FROM rental_allocations WHERE instance_id=$1',[f.instanceId])).rows;
 assert.equal(rows.filter(row=>row.storage_holder).length,expected==='cleaned'?0:1);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM retention_audit WHERE instance_id=$1 AND event=$2',[f.instanceId,'cleaned'])).rows[0].n,expected==='cleaned'?1:0);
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
 execFileSync(process.execPath,['scripts/migrate.mjs'],{env:{...process.env,MIGRATION_DATABASE_URL:url.href}});
 workerRole=`gridline_retention_check_${randomBytes(5).toString('hex')}`;
 const password=randomBytes(24).toString('hex');
 await pool.query(`CREATE ROLE ${workerRole} LOGIN PASSWORD '${password}'`);
 await pool.query(`GRANT gridline_retention_worker TO ${workerRole}`);
 url.username=workerRole;url.password=password;workerUrl=url.href;
 runtimeRole=`gridline_retention_api_${randomBytes(5).toString('hex')}`;
 await pool.query(`CREATE ROLE ${runtimeRole} LOGIN PASSWORD '${password}'`);
 await pool.query(`GRANT gridline_runtime TO ${runtimeRole}`);
 url.username=runtimeRole;runtimeUrl=url.href;
});
after(async()=>{await app?.close();await pool?.end();if(maintenance){await maintenance.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
 if(workerRole)await maintenance.query(`DROP ROLE IF EXISTS ${workerRole}`);
 if(runtimeRole)await maintenance.query(`DROP ROLE IF EXISTS ${runtimeRole}`);await maintenance.end()}});

test('72/24-hour notices are unique, delivered, and keep the deadline',async()=>{
 const f=await fixture('hour','70 hours'),short=await fixture('none','23 hours');
 const beforeUntil=(await pool.query('SELECT retained_until FROM rental_instances WHERE id=$1',[f.instanceId])).rows[0].retained_until;
 await pool.query('SELECT retention_scan(100)');await pool.query('SELECT retention_scan(100)');
 let rows=await pool.query('SELECT hours_before FROM retention_notices WHERE instance_id=$1',[f.instanceId]);
 assert.deepEqual(rows.rows.map(r=>r.hours_before),[72]);
 rows=await pool.query('SELECT hours_before FROM retention_notices WHERE instance_id=$1 ORDER BY hours_before DESC',[short.instanceId]);
 assert.deepEqual(rows.rows.map(r=>r.hours_before),[72,24]);
 const targetNotice=(await pool.query('SELECT id FROM retention_notices WHERE instance_id=$1 AND hours_before=72',[f.instanceId])).rows[0].id;
 const claim=(await pool.query('SELECT * FROM retention_claim_notices(100)')).rows.find(r=>r.notice_id===targetNotice);
 assert.ok(claim);
 assert.equal((await pool.query('SELECT retention_finish_notice($1,$2,false,$3) AS ok',[claim.notice_id,claim.attempt,'synthetic delivery failure'])).rows[0].ok,true);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM retention_notices_read($1)',[f.userId])).rows[0].n,0);
 assert.equal((await pool.query('SELECT retained_until FROM retention_notices WHERE id=$1',[claim.notice_id])).rows[0].retained_until.getTime(),beforeUntil.getTime());
 await pool.query("UPDATE retention_notice_outbox SET lease_until='-infinity' WHERE notice_id=$1",[claim.notice_id]);
 const retry=(await pool.query('SELECT * FROM retention_claim_notices(100)')).rows.find(r=>r.notice_id===claim.notice_id);
 assert.ok(retry);assert.equal(retry.attempt,2);
 assert.equal((await pool.query('SELECT retention_finish_notice($1,$2,true,NULL) AS ok',[retry.notice_id,retry.attempt])).rows[0].ok,true);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM retention_notices_read($1)',[f.userId])).rows[0].n,1);
});

test('notice scan skips a locked server and registers another server in the same pass',async()=>{
 const blocked=await fixture('hour','70 hours','s01'),ready=await fixture('hour','70 hours','s03');
 const locker=await pool.connect(),scanner=await pool.connect();
 try{
  await locker.query('BEGIN');await locker.query("SELECT 1 FROM server_capacity WHERE id='s01' FOR UPDATE");
  await scanner.query("SET lock_timeout='100ms'");
  await scanner.query('SELECT retention_scan(100)');
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM retention_notices WHERE instance_id=$1',[blocked.instanceId])).rows[0].n,0);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM retention_notices WHERE instance_id=$1',[ready.instanceId])).rows[0].n,1);
  await locker.query('COMMIT');await scanner.query('SELECT retention_scan(100)');
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM retention_notices WHERE instance_id=$1',[blocked.instanceId])).rows[0].n,1);
 }finally{await locker.query('ROLLBACK').catch(()=>{});locker.release();scanner.release()}
});

test('delivery skips a notice after its retention cycle is deleted',async()=>{
 const f=await fixture('hour','70 hours');
 await pool.query('SELECT retention_scan(100)');
 const noticeId=(await pool.query('SELECT id FROM retention_notices WHERE instance_id=$1',[f.instanceId])).rows[0].id;
 const claim=(await pool.query('SELECT * FROM retention_claim_notices(100)')).rows.find(row=>row.notice_id===noticeId);
 assert.ok(claim);
 await pool.query('SELECT retention_delete($1,$2,$3,$4)',[f.userId,f.instanceId,hash('skip-notice-key'),hash('skip-notice-request')]);
 assert.equal((await pool.query('SELECT retention_finish_notice($1,$2,true,NULL) AS sent',[noticeId,claim.attempt])).rows[0].sent,false);
 const outbox=(await pool.query('SELECT state,last_error,delivered_at FROM retention_notice_outbox WHERE notice_id=$1',[noticeId])).rows[0];
 assert.equal(outbox.state,'skipped');assert.equal(outbox.last_error,'retention_cycle_changed');assert.equal(outbox.delivered_at,null);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM retention_notices_read($1)',[f.userId])).rows[0].n,0);
});

test('owner delete is scoped, idempotent, and releases only its holder',async()=>{
 const a=await fixture('none','2 days'),b=await fixture('day','2 days');
 const before=(await pool.query("SELECT storage_gib_occupied FROM server_capacity WHERE id='s03'")).rows[0].storage_gib_occupied;
 await assert.rejects(pool.query('SELECT retention_delete($1,$2,$3,$4)',[b.userId,a.instanceId,hash('foreign-key'),hash('foreign-request')]),
  error=>error.code==='P0002');
 const key=hash('owner-delete'),request=hash('owner-delete-request');
 const first=(await pool.query('SELECT retention_delete($1,$2,$3,$4) AS result',[a.userId,a.instanceId,key,request])).rows[0].result;
 assert.equal(first.dataState,'cleaned');
 assert.deepEqual((await pool.query('SELECT retention_delete($1,$2,$3,$4) AS result',[a.userId,a.instanceId,key,request])).rows[0].result,first);
 await assert.rejects(pool.query('SELECT retention_delete($1,$2,$3,$4)',[a.userId,a.instanceId,key,hash('changed')]),error=>error.code==='23505');
 const another=(await pool.query('SELECT retention_delete($1,$2,$3,$4) AS result',
  [a.userId,a.instanceId,hash('another-key'),hash('another-request')])).rows[0].result;
 assert.equal(another.alreadyCleaned,true);
 assert.equal((await pool.query("SELECT storage_gib_occupied FROM server_capacity WHERE id='s03'")).rows[0].storage_gib_occupied,before-2);
 assert.equal((await pool.query('SELECT storage_holder FROM rental_allocations WHERE rental_id=$1',[b.rentalId])).rows[0].storage_holder,true);
 assert.equal((await pool.query('SELECT status FROM hourly_rentals WHERE id=$1',[a.rentalId])).rows[0].status,'ended');
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM retention_audit WHERE instance_id=$1',[a.instanceId])).rows[0].n,1);
});

test('expiry cleanup reclaims leases, records failures, and cannot clean early or restored data',async()=>{
 const f=await fixture('hour','-1 hour');
 await pool.query('SELECT retention_scan(100)');
 const claim=(await pool.query('SELECT * FROM retention_claim_cleanup(100)')).rows.find(r=>r.instance_id===f.instanceId);
 assert.ok(claim);
 assert.equal((await pool.query('SELECT retention_cleanup_failure($1,$2,$3) AS ok',[f.instanceId,claim.attempt,'synthetic failure'])).rows[0].ok,true);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM retention_failures WHERE instance_id=$1 AND alerted',[f.instanceId])).rows[0].n,1);
 await pool.query("UPDATE retention_cleanup_claims SET lease_until='-infinity' WHERE instance_id=$1",[f.instanceId]);
 const retry=(await pool.query('SELECT * FROM retention_claim_cleanup(100)')).rows.find(r=>r.instance_id===f.instanceId);
 assert.ok(retry);assert.equal(BigInt(retry.attempt),BigInt(claim.attempt)+1n);
 await assert.rejects(pool.query('SELECT retention_process_cleanup($1,$2)',[f.instanceId,claim.attempt]),error=>error.code==='40001');
 const result=(await pool.query('SELECT retention_process_cleanup($1,$2) AS result',[f.instanceId,retry.attempt])).rows[0].result;
 assert.equal(result.dataState,'cleaned');
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM retention_audit WHERE instance_id=$1 AND source=$2',[f.instanceId,'expiry'])).rows[0].n,1);
 const early=await fixture('day','1 day');await pool.query('SELECT retention_scan(100)');
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM retention_cleanup_claims WHERE instance_id=$1',[early.instanceId])).rows[0].n,0);
 const restored=await fixture('hour','-1 hour');await pool.query('SELECT retention_scan(100)');
 // Move the fixture deadline forward, then restore through the domain operation
 // so the stale cleanup claim competes with a complete, valid active rental.
 await pool.query("UPDATE rental_instances SET retained_until=clock_timestamp()+interval '1 day' WHERE id=$1",[restored.instanceId]);
 await restoreNoCard(restored,'stale-cleanup-claim');
 assert.equal((await pool.query('SELECT * FROM retention_claim_cleanup(100)')).rows.some(r=>r.instance_id===restored.instanceId),false);
});

test('expired cleanup lease cannot be extended by its former claimant',async()=>{
 const f=await fixture('hour','-1 hour');await pool.query('SELECT retention_scan(100)');
 const first=(await pool.query('SELECT * FROM retention_claim_cleanup(100)')).rows.find(row=>row.instance_id===f.instanceId);
 assert.ok(first);
 await pool.query("UPDATE retention_cleanup_claims SET lease_until='-infinity' WHERE instance_id=$1",[f.instanceId]);
 assert.equal((await pool.query('SELECT retention_cleanup_failure($1,$2,$3) AS changed',[f.instanceId,first.attempt,'late failure'])).rows[0].changed,false);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM retention_failures WHERE instance_id=$1',[f.instanceId])).rows[0].n,0);
 const second=(await pool.query('SELECT * FROM retention_claim_cleanup(100)')).rows.find(row=>row.instance_id===f.instanceId);
 assert.ok(second);assert.equal(BigInt(second.attempt),BigInt(first.attempt)+1n);
});

test('owner delete rechecks database time after waiting for the server lock',async()=>{
 const f=await fixture('hour','1 second');
 const locker=await pool.connect();
 try{
  await locker.query('BEGIN');await locker.query("SELECT 1 FROM server_capacity WHERE id='s03' FOR UPDATE");
  const pending=pool.query('SELECT retention_delete($1,$2,$3,$4)',
   [f.userId,f.instanceId,hash('wait-key'),hash('wait-request')]);
  await delay(1300);await locker.query('COMMIT');
  await assert.rejects(pending,error=>error.code==='P0003');
  assert.equal((await pool.query('SELECT data_state FROM rental_instances WHERE id=$1',[f.instanceId])).rows[0].data_state,'retained');
  assert.equal((await pool.query('SELECT storage_holder FROM rental_allocations WHERE rental_id=$1',[f.rentalId])).rows[0].storage_holder,true);
 }finally{await locker.query('ROLLBACK').catch(()=>{});locker.release()}
});

test('restricted worker can deliver reminders and clean expired instances',async()=>{
 const reminder=await fixture('none','70 hours'),expired=await fixture('hour','-1 hour');
 const {runRetentionWorkerOnce}=await import('../apps/api/dist/worker/retention-worker.js');
 const results=await runRetentionWorkerOnce(workerUrl,100);
 assert.ok(results.some(row=>row.kind==='cleanup'&&row.id===expired.instanceId&&row.status==='cleaned'));
 assert.equal((await pool.query('SELECT data_state FROM rental_instances WHERE id=$1',[expired.instanceId])).rows[0].data_state,'cleaned');
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM retention_notices_read($1)',[reminder.userId])).rows[0].n,1);
});

test('worker records a failed cleanup and reclaims it after the lease expires',async()=>{
 const f=await fixture('hour','-1 hour');
 await pool.query(`CREATE FUNCTION retention_test_cleanup_error() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN IF NEW.instance_id='${f.instanceId}'::uuid THEN RAISE EXCEPTION 'synthetic cleanup write failure'; END IF;
 RETURN NEW; END $$`);
 await pool.query('CREATE TRIGGER retention_test_cleanup_error BEFORE INSERT ON retention_audit FOR EACH ROW EXECUTE FUNCTION retention_test_cleanup_error()');
 const {runRetentionWorkerOnce}=await import('../apps/api/dist/worker/retention-worker.js');
 try{
  const first=await runRetentionWorkerOnce(workerUrl,100);
  assert.ok(first.some(row=>row.kind==='cleanup'&&row.id===f.instanceId&&row.status==='error'));
  const failure=(await pool.query('SELECT attempt,detail,alerted FROM retention_failures WHERE instance_id=$1',[f.instanceId])).rows;
  assert.equal(failure.length,1);assert.equal(BigInt(failure[0].attempt),1n);
  assert.match(failure[0].detail,/synthetic cleanup write failure/);assert.equal(failure[0].alerted,true);
  assert.equal((await pool.query('SELECT data_state FROM rental_instances WHERE id=$1',[f.instanceId])).rows[0].data_state,'retained');
  await pool.query('DROP TRIGGER retention_test_cleanup_error ON retention_audit');
  await pool.query("UPDATE retention_cleanup_claims SET lease_until='-infinity' WHERE instance_id=$1",[f.instanceId]);
  const retry=await runRetentionWorkerOnce(workerUrl,100);
  assert.ok(retry.some(row=>row.kind==='cleanup'&&row.id===f.instanceId&&row.status==='cleaned'));
  assert.equal((await pool.query('SELECT attempts FROM retention_cleanup_claims WHERE instance_id=$1',[f.instanceId])).rows[0].attempts,'2');
  await assertInstanceInvariant(f,'cleaned');
 }finally{await pool.query('DROP TRIGGER IF EXISTS retention_test_cleanup_error ON retention_audit')}
});

test('worker records a failed reminder delivery and retries it after the lease',async()=>{
 const f=await fixture('hour','70 hours');await pool.query('SELECT retention_scan(100)');
 const noticeId=(await pool.query('SELECT id FROM retention_notices WHERE instance_id=$1',[f.instanceId])).rows[0].id;
 await pool.query(`CREATE FUNCTION retention_test_notice_error() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN IF NEW.id='${noticeId}'::uuid AND NEW.delivered_at IS NOT NULL THEN RAISE EXCEPTION 'synthetic reminder write failure'; END IF;
 RETURN NEW; END $$`);
 await pool.query('CREATE TRIGGER retention_test_notice_error BEFORE UPDATE ON retention_notices FOR EACH ROW EXECUTE FUNCTION retention_test_notice_error()');
 const {runRetentionWorkerOnce}=await import('../apps/api/dist/worker/retention-worker.js');
 try{
  const first=await runRetentionWorkerOnce(workerUrl,100);
  assert.ok(first.some(row=>row.kind==='notice'&&row.id===noticeId&&row.status==='error'));
  const outbox=(await pool.query('SELECT state,attempts,last_error FROM retention_notice_outbox WHERE notice_id=$1',[noticeId])).rows[0];
  assert.equal(outbox.state,'failed');assert.equal(outbox.attempts,1);assert.match(outbox.last_error,/synthetic reminder write failure/);
  await pool.query('DROP TRIGGER retention_test_notice_error ON retention_notices');
  await pool.query("UPDATE retention_notice_outbox SET lease_until='-infinity' WHERE notice_id=$1",[noticeId]);
  const retry=await runRetentionWorkerOnce(workerUrl,100);
  assert.ok(retry.some(row=>row.kind==='notice'&&row.id===noticeId&&row.status==='sent'));
  assert.equal((await pool.query('SELECT attempts FROM retention_notice_outbox WHERE notice_id=$1',[noticeId])).rows[0].attempts,2);
 }finally{await pool.query('DROP TRIGGER IF EXISTS retention_test_notice_error ON retention_notices')}
});

test('expiry cleanup and restore contend on one server; expiry alone wins after deadline',async()=>{
 await zeroPrice();
 const f=await fixture('hour','1 second');
 const occupied=(await pool.query("SELECT storage_gib_occupied FROM server_capacity WHERE id='s03'")).rows[0].storage_gib_occupied;
 const locker=await pool.connect(),restorer=await pool.connect(),cleaner=await pool.connect();
 try{
  await locker.query('BEGIN');await locker.query("SELECT 1 FROM server_capacity WHERE id='s03' FOR UPDATE");
  const restorePromise=restoreNoCard(f,'expiry-contention',restorer);
  await delay(1200);
  await pool.query('SELECT retention_scan(100)');
  const claim=(await pool.query('SELECT * FROM retention_claim_cleanup(100)')).rows.find(row=>row.instance_id===f.instanceId);
  assert.ok(claim);
  const cleanupPromise=cleaner.query('SELECT retention_process_cleanup($1,$2) AS result',[f.instanceId,claim.attempt]);
  await delay(30);await locker.query('COMMIT');
  const [restore,cleanup]=await Promise.allSettled([restorePromise,cleanupPromise]);
  assert.equal(restore.status,'rejected');assert.equal(restore.reason.code,'P0003');
  assert.equal(cleanup.status,'fulfilled',cleanup.status==='rejected'?String(cleanup.reason):'');
  assert.equal(cleanup.value.rows[0].result.dataState,'cleaned');
  await assertInstanceInvariant(f,'cleaned');
  assert.equal((await pool.query("SELECT storage_gib_occupied FROM server_capacity WHERE id='s03'")).rows[0].storage_gib_occupied,occupied-2);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM hourly_rentals WHERE instance_id=$1',[f.instanceId])).rows[0].n,1);
 }finally{await locker.query('ROLLBACK').catch(()=>{});locker.release();restorer.release();cleaner.release()}
});

test('owner delete and restore contend before deadline; exactly one state path wins',async()=>{
 await zeroPrice();
 const f=await fixture('none','2 days');
 const occupied=(await pool.query("SELECT storage_gib_occupied FROM server_capacity WHERE id='s03'")).rows[0].storage_gib_occupied;
 const locker=await pool.connect(),restorer=await pool.connect(),deleter=await pool.connect();
 try{
  await locker.query('BEGIN');await locker.query("SELECT 1 FROM server_capacity WHERE id='s03' FOR UPDATE");
  const restorePromise=restoreNoCard(f,'owner-contention',restorer);
  const deletePromise=deleter.query('SELECT retention_delete($1,$2,$3,$4) AS result',
   [f.userId,f.instanceId,hash('owner-contention-key'),hash('owner-contention-request')]);
  await delay(60);await locker.query('COMMIT');
  const [restore,deleted]=await Promise.allSettled([restorePromise,deletePromise]);
  assert.equal([restore,deleted].filter(outcome=>outcome.status==='fulfilled').length,1);
  assert.equal([restore,deleted].filter(outcome=>outcome.status==='rejected').length,1);
  const loser=restore.status==='rejected'?restore.reason:deleted.reason;
  assert.equal(loser.code,'P0003');
  const expected=restore.status==='fulfilled'?'active_data':'cleaned';
  await assertInstanceInvariant(f,expected);
  const after=(await pool.query("SELECT storage_gib_occupied FROM server_capacity WHERE id='s03'")).rows[0].storage_gib_occupied;
  assert.equal(after,occupied+(expected==='cleaned'?-2:0));
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM hourly_rentals WHERE instance_id=$1',[f.instanceId])).rows[0].n,
   expected==='active_data'?2:1);
 }finally{await locker.query('ROLLBACK').catch(()=>{});locker.release();restorer.release();deleter.release()}
});

test('a restored instance starts a new retention cycle with its own 72/24 reminders',async()=>{
 await zeroPrice();
 const f=await fixture('none','23 hours');
 await pool.query('SELECT retention_scan(100)');
 const firstUntil=(await pool.query('SELECT retained_until FROM rental_instances WHERE id=$1',[f.instanceId])).rows[0].retained_until;
 const first=(await pool.query('SELECT hours_before FROM retention_notices WHERE instance_id=$1',[f.instanceId])).rows;
 assert.deepEqual(first.map(row=>row.hours_before).sort((a,b)=>b-a),[72,24]);
 const restored=(await restoreNoCard(f,'new-cycle')).rows[0].result;
 assert.equal(restored.restored,true);
 const ended=(await pool.query('SELECT rental_end_request($1,$2,$3,$4,$5) AS result',
  [f.userId,restored.id,'shutdown',hash('new-cycle-end-key'),hash('new-cycle-end-request')])).rows[0].result;
 assert.equal(ended.status,'ended');
 await pool.query("UPDATE rental_instances SET retained_until=clock_timestamp()+interval '23 hours' WHERE id=$1",[f.instanceId]);
 const secondUntil=(await pool.query('SELECT retained_until FROM rental_instances WHERE id=$1',[f.instanceId])).rows[0].retained_until;
 assert.notEqual(firstUntil.getTime(),secondUntil.getTime());
 await pool.query('SELECT retention_scan(100)');await pool.query('SELECT retention_scan(100)');
 const notices=(await pool.query('SELECT retained_until,hours_before FROM retention_notices WHERE instance_id=$1',[f.instanceId])).rows;
 assert.equal(notices.length,4);
 assert.equal(notices.filter(row=>row.retained_until.getTime()===firstUntil.getTime()).length,2);
 assert.deepEqual(notices.filter(row=>row.retained_until.getTime()===secondUntil.getTime()).map(row=>row.hours_before).sort((a,b)=>b-a),[72,24]);
 await pool.query('UPDATE retention_notices SET delivered_at=clock_timestamp() WHERE instance_id=$1',[f.instanceId]);
 const ownerNotices=(await pool.query('SELECT retention_notices_read($1) AS notice',[f.userId])).rows.map(row=>row.notice);
 assert.equal(ownerNotices.filter(notice=>notice.action==='view').length,2);
 assert.equal(ownerNotices.filter(notice=>notice.action==='restore_or_delete').length,2);
});

test('admin retention alert endpoint returns failures and rejects students',async()=>{
 const target=await fixture('hour','-1 hour');
 const alertId=randomUUID();
 await pool.query(`INSERT INTO retention_failures(id,instance_id,attempt,detail,occurred_at)
  VALUES($1,$2,3,'synthetic cleanup failure',clock_timestamp())`,[alertId,target.instanceId]);
 const admin=await apiAccount('admin'),student=await apiAccount('student');
 process.env.DATABASE_URL=runtimeUrl;process.env.APP_ORIGIN=apiOrigin;
 process.env.SESSION_SECRET=randomBytes(48).toString('hex');
 const {start}=await import('../apps/api/dist/main.js');app=await start(0);
 const address=app.getHttpServer().address();
 const base=`http://127.0.0.1:${address.port}`;
 const adminCookie=await apiLogin(base,admin),studentCookie=await apiLogin(base,student);
 const adminResponse=await fetch(`${base}/api/v1/admin/rental-incidents/retention`,{headers:{Cookie:adminCookie}});
 assert.equal(adminResponse.status,200);
 const adminBody=await adminResponse.json();
 assert.ok(adminBody.failures.some(failure=>failure.id===alertId&&failure.instanceId===target.instanceId&&
  failure.detail==='synthetic cleanup failure'&&failure.alerted===true&&failure.status==='open'));
 const studentResponse=await fetch(`${base}/api/v1/admin/rental-incidents/retention`,{headers:{Cookie:studentCookie}});
 assert.equal(studentResponse.status,403);
 await pool.query('SELECT retention_scan(100)');
 const claim=(await pool.query('SELECT * FROM retention_claim_cleanup(100)')).rows.find(row=>row.instance_id===target.instanceId);
 assert.ok(claim);await pool.query('SELECT retention_process_cleanup($1,$2)',[target.instanceId,claim.attempt]);
 const resolved=await fetch(`${base}/api/v1/admin/rental-incidents/retention`,{headers:{Cookie:adminCookie}});
 assert.equal(resolved.status,200);
 assert.equal((await resolved.json()).failures.find(failure=>failure.id===alertId).status,'resolved');
});
