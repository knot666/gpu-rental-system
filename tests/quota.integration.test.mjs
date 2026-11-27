import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID, scrypt as scryptCallback } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { checkGpuAddition } from '../apps/api/dist/quota/quota-policy.js';
const databaseUrl=process.env.TEST_DATABASE_URL;
if (!databaseUrl) throw new Error('配额测试要求独立 PostgreSQL 18 TEST_DATABASE_URL');
process.env.APP_ORIGIN='http://localhost:5173';process.env.SESSION_SECRET='catalog-integration-secret-'.repeat(3);
const password='TestPassword-2026!';
let pool,runtime,worker,maintenance,app,base,student,other,admin,studentAuth,otherAuth,adminAuth,name,role,workerRole;
async function seed(kind) {
  const id=randomUUID(),email=`quota.${kind}.${randomBytes(5).toString('hex')}@example.test`,salt=randomBytes(32);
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
  const response=await fetch(`${base}/api/v1${path}`,{method:body===undefined?'GET':'POST',headers:auth?{Cookie:auth.cookie,...(body===undefined?{}:{Origin:process.env.APP_ORIGIN,'X-CSRF-Token':auth.csrf,'Content-Type':'application/json','Idempotency-Key':key})}:{},body:body===undefined?undefined:JSON.stringify(body)});
  return {status:response.status,data:await response.json()};
}
before(async()=>{
  const input=new URL(databaseUrl);assert.match(input.pathname,/^\/[a-z0-9_]+_test$/);
  name=`gridline_quota_${randomBytes(6).toString('hex')}_test`;
  const url=new URL(databaseUrl);url.pathname='/postgres';maintenance=new pg.Client({connectionString:url.toString()});await maintenance.connect();await maintenance.query(`CREATE DATABASE ${name}`);
  input.pathname=`/${name}`;pool=new pg.Pool({connectionString:input.toString()});
  execFileSync(process.execPath,['scripts/migrate.mjs'],{env:{...process.env,MIGRATION_DATABASE_URL:input.toString()}});
  role=`gridline_quota_it_${randomBytes(5).toString('hex')}`;const secret=randomBytes(32).toString('hex');
  await pool.query(`CREATE ROLE ${role} LOGIN PASSWORD '${secret}'`);await pool.query(`GRANT gridline_runtime TO ${role}`);
  input.username=role;input.password=secret;process.env.DATABASE_URL=input.toString();runtime=new pg.Pool({connectionString:process.env.DATABASE_URL});
  student=await seed('student');other=await seed('student');admin=await seed('admin');
  const {start}=await import('../apps/api/dist/main.js');app=await start(0);base=await app.getUrl();
  studentAuth=await login(student);otherAuth=await login(other);adminAuth=await login(admin);
  workerRole=`gridline_quota_worker_${randomBytes(5).toString('hex')}`;const workerSecret=randomBytes(32).toString('hex');
  await pool.query(`CREATE ROLE ${workerRole} LOGIN PASSWORD '${workerSecret}'`);await pool.query(`GRANT gridline_notice_worker TO ${workerRole}`);
  input.username=workerRole;input.password=workerSecret;worker=new pg.Pool({connectionString:input.toString()});
});
after(async()=>{
  await app?.close();await runtime?.end();await worker?.end();await pool?.end();
  if (maintenance) {if(name) await maintenance.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);if(role) await maintenance.query(`DROP ROLE IF EXISTS ${role}`);if(workerRole) await maintenance.query(`DROP ROLE IF EXISTS ${workerRole}`);await maintenance.end();}
});
test('申请、撤回、权限、幂等与待审不占资源或费用',async()=>{
  const before=await call('/quota/current',studentAuth);assert.equal(before.data.gpuLimit,2);
  assert.equal((await call('/quota/current',adminAuth)).status,403);
  assert.equal((await call('/quota/current')).status,401);
  assert.equal((await call('/quota/requests',studentAuth,{extraGpu:0,reason:'x'})).status,400);
  const key=randomUUID(),body={extraGpu:3,reason:'实验阶段需要'};
  const apply=await call('/quota/requests',studentAuth,body,key);assert.equal(apply.status,201);
  assert.deepEqual((await call('/quota/requests',studentAuth,body,key)).data,apply.data);
  assert.equal((await call('/quota/requests',studentAuth,{extraGpu:4,reason:body.reason},key)).status,409);
  assert.equal((await call('/quota/requests',studentAuth,body)).status,409);
  assert.equal((await call(`/quota/requests/${apply.data.id}`,otherAuth)).status,404);
  assert.equal((await call(`/quota/requests/${apply.data.id}/withdraw`,otherAuth,{})).status,404);
  const current=await call('/quota/current',studentAuth);assert.equal(current.data.gpuLimit,2);
  assert.deepEqual((await pool.query('SELECT occupied_gpu FROM student_gpu_usage WHERE user_id=$1',[student.id])).rows,[]);
  const withdraw=await call(`/quota/requests/${apply.data.id}/withdraw`,studentAuth,{});assert.equal(withdraw.status,201);
  assert.equal((await call(`/quota/requests/${apply.data.id}/withdraw`,studentAuth,{})).status,409);
  assert.equal((await call('/quota/current',studentAuth)).data.gpuLimit,2);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM quota_grants')).rows[0].n,0);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM wallet_entries')).rows[0].n,0);
});
test('审批替换、并发唯一决议与审计/外发箱；截止为上海日历月',async()=>{
  const one=(await call('/quota/requests',studentAuth,{extraGpu:3,reason:'一次实验'})).data;
  const key=randomUUID();const path=`/admin/quota/requests/${one.id}/decisions`;
  const [approved,retry]=await Promise.all([call(path,adminAuth,{decision:'approve',reason:'同意'},key),call(path,adminAuth,{decision:'approve',reason:'同意'},key)]);
  assert.equal(approved.status,201);assert.deepEqual(retry.data,approved.data);
  assert.equal((await call('/quota/current',studentAuth)).data.gpuLimit,5);
  assert.equal((await call(path,adminAuth,{decision:'reject',reason:'不同意'})).status,409);
  assert.equal((await call(path,studentAuth,{decision:'approve',reason:'试图审批'})).status,403);
  const two=(await call('/quota/requests',studentAuth,{extraGpu:1,reason:'下一阶段'})).data;
  const [decide,withdraw]=await Promise.all([call(`/admin/quota/requests/${two.id}/decisions`,adminAuth,{decision:'approve',reason:'降低'}),call(`/quota/requests/${two.id}/withdraw`,studentAuth,{})]);
  assert.equal([decide.status,withdraw.status].filter(x=>x===201).length,1);
  assert.equal([decide.status,withdraw.status].filter(x=>x===409).length,1);
  const grants=(await pool.query('SELECT * FROM quota_grants ORDER BY starts_at')).rows;
  assert.equal(grants.length,decide.status===201?2:1);
  for (const grant of grants) {
    const persisted=(await pool.query('SELECT quota_month_end($1) AS deadline',[grant.starts_at])).rows[0].deadline;
    assert.equal(grant.expires_at.toISOString(),persisted.toISOString());
  }
  if (decide.status===201) {assert.ok(grants[0].replaced_at);assert.equal((await call('/quota/current',studentAuth)).data.gpuLimit,3);}
  const jan=(await pool.query("SELECT quota_month_end('2025-01-31 10:00+08'::timestamptz) AS at,quota_month_end('2024-01-31 10:00+08'::timestamptz) AS leap,quota_month_end('2025-12-31 10:00+08'::timestamptz) AS year")).rows[0];
  assert.equal(jan.at.toISOString(),'2025-02-28T02:00:00.000Z');assert.equal(jan.leap.toISOString(),'2024-02-29T02:00:00.000Z');assert.equal(jan.year.toISOString(),'2026-01-31T02:00:00.000Z');
  assert.ok((await pool.query('SELECT count(*)::int AS n FROM quota_audit')).rows[0].n>=5);
  assert.ok((await pool.query('SELECT count(*)::int AS n FROM quota_outbox')).rows[0].n>=2);
  await assert.rejects(runtime.query('UPDATE quota_grants SET extra_gpu=100'),/permission denied/);
  await assert.rejects(runtime.query('SELECT * FROM quota_requests'),/permission denied/);
  await assert.rejects(runtime.query('SELECT * FROM quota_grants'),/permission denied/);
  await assert.rejects(runtime.query('DELETE FROM quota_audit'),/permission denied/);
  await assert.rejects(runtime.query('DELETE FROM quota_outbox'),/permission denied/);
  const claimed=(await worker.query('SELECT * FROM quota_claim_notices(10)')).rows;
  assert.ok(claimed.some(x=>x.event==='approved'));
  const notice=claimed.find(x=>x.event==='approved');
  assert.match(notice.title,/已批准/);
  assert.match(notice.content,/增额.*截止/);
  assert.ok(notice.content.length<=500);
  await assert.rejects(worker.query('SELECT * FROM quota_claim_notices(NULL)'),{code:'22023'});
  assert.equal((await worker.query('SELECT quota_finish_notice($1,$2,false,$3) AS done',[notice.outbox_id,notice.attempt,'模拟投递失败'])).rows[0].done,true);
  assert.equal((await worker.query('SELECT count(*)::int AS n FROM quota_claim_notices(10) WHERE outbox_id=$1',[notice.outbox_id])).rows[0].n,0);
  await pool.query("UPDATE quota_outbox SET available_at=clock_timestamp()-interval '1 second' WHERE id=$1",[notice.outbox_id]);
  const retried=(await worker.query('SELECT * FROM quota_claim_notices(10) WHERE outbox_id=$1',[notice.outbox_id])).rows[0];
  assert.equal(retried.attempt,notice.attempt+1);
  assert.equal((await worker.query('SELECT quota_finish_notice($1,$2,true) AS done',[notice.outbox_id,retried.attempt])).rows[0].done,true);
  assert.equal((await worker.query('SELECT quota_finish_notice($1,$2,true) AS done',[notice.outbox_id,retried.attempt])).rows[0].done,false);
});
test('事务策略：超额保留旧权益、无卡跳过、日租所有降额节点整笔拒绝',async()=>{
  const client=await runtime.connect();try {
    await client.query('BEGIN');
    const at=new Date(),end=new Date(at.getTime()+5*86400000);
    const confirmed=[{gpu:3,startsAt:new Date(at.getTime()-10000),endsAt:null}];
    await assert.rejects(checkGpuAddition(client,student.id,1,'hour',confirmed),{code:'GPU_QUOTA_EXCEEDED'});
    const none=await checkGpuAddition(client,student.id,0,'none',confirmed);assert.equal(none.available,2);
    await client.query('ROLLBACK');
    const synthetic=randomUUID(),rid=randomUUID();
    await pool.query('INSERT INTO quota_requests(id,user_id,extra_gpu,reason,status,created_at,decided_at,decided_by,decision_reason) VALUES($1,$2,3,\'fixture\',\'approved\',clock_timestamp(),clock_timestamp(),$3,\'fixture\')',[rid,other.id,admin.id]);
    const expiry=new Date(at.getTime()+60000);
    await pool.query('INSERT INTO quota_grants(id,request_id,user_id,extra_gpu,starts_at,expires_at) VALUES($1,$2,$3,3,$4,$5)',[synthetic,rid,other.id,new Date(at.getTime()-1000),expiry]);
    assert.equal((await runtime.query('SELECT * FROM quota_current_grant($1,$2)',[other.id,new Date(expiry.getTime()-1)])).rows[0].extra_gpu,3);
    assert.equal((await runtime.query('SELECT * FROM quota_current_grant($1,$2)',[other.id,expiry])).rows.length,0);
    await client.query('BEGIN');
    const old=[{gpu:2,startsAt:new Date(at.getTime()-1000),endsAt:new Date(at.getTime()+3*86400000)}];
    await assert.rejects(checkGpuAddition(client,other.id,1,'day',old,end),{code:'GPU_QUOTA_EXCEEDED'});
    await client.query('ROLLBACK');
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM quota_audit WHERE target_user_id=$1',[other.id])).rows[0].n,0);
    await client.query('BEGIN');
    const allowed=[{gpu:1,startsAt:new Date(at.getTime()-1000),endsAt:null}];
    assert.equal((await checkGpuAddition(client,other.id,1,'hour',allowed)).limit,5);
    assert.equal((await checkGpuAddition(client,other.id,1,'day',allowed,end)).available,4);
    await assert.rejects(checkGpuAddition(client,other.id,1,'hour',[{gpu:1,startsAt:new Date(Date.now()+60000),endsAt:null}]),/未来开始/);
    await assert.rejects(checkGpuAddition(client,other.id,1,'hour',[{gpu:1,startsAt:new Date(at.getTime()-1000),endsAt:new Date(NaN)}]),/权益时间无效/);
    await client.query('ROLLBACK');
    // 微秒边界：日租在 DB 授权到期的精确微秒节点降至基础额度。
    await pool.query("UPDATE quota_grants SET expires_at=expires_at+interval '0.000001 seconds' WHERE id=$1",[synthetic]);
    const precise=(await pool.query("SELECT (extract(epoch FROM expires_at)*1000000)::bigint::text AS us FROM quota_grants WHERE id=$1",[synthetic])).rows[0].us;
    await client.query('BEGIN');
    await assert.rejects(checkGpuAddition(client,other.id,1,'day',old,end),error=>error.code==='GPU_QUOTA_EXCEEDED'&&error.atMicros===precise);
    await client.query('ROLLBACK');
  } finally {client.release();}
});

test('账户锁串行化审批与策略；到期状态由数据库时刻决定',async()=>{
  const next=(await call('/quota/requests',studentAuth,{extraGpu:2,reason:'边界试验'})).data;
  const client=await runtime.connect();
  try {
    await client.query('BEGIN');
    await checkGpuAddition(client,student.id,1,'hour',[]);
    let settled=false;
    const approval=call(`/admin/quota/requests/${next.id}/decisions`,adminAuth,{decision:'approve',reason:'准许边界试验'}).then(value=>{settled=true;return value;});
    await delay(40);assert.equal(settled,false);
    await client.query('COMMIT');
    assert.equal((await approval).status,201);
  } finally {await client.query('ROLLBACK');client.release();}
  const grant=(await pool.query('SELECT * FROM quota_grants WHERE request_id=$1',[next.id])).rows[0];
  assert.equal(grant.expires_at.toISOString(),(await pool.query('SELECT quota_month_end($1) AS at',[grant.starts_at])).rows[0].at.toISOString());
  await pool.query("UPDATE quota_grants SET starts_at=clock_timestamp()-interval '1 month',expires_at=clock_timestamp()-interval '1 second' WHERE request_id=$1",[next.id]);
  assert.equal((await call(`/quota/requests/${next.id}`,studentAuth)).data.status,'expired');
  assert.equal((await call('/quota/current',studentAuth)).data.extraGpuLimit,0);
});

test('超过一百条历史仍可用游标遍历到最旧待审记录',async()=>{
  await pool.query(`INSERT INTO quota_requests(user_id,extra_gpu,reason,status,created_at,decided_at,decided_by,decision_reason)
    SELECT $1,1,'历史','rejected',clock_timestamp()-n*interval '1 second',clock_timestamp(),$2,'不批准'
    FROM generate_series(1,105) n`,[other.id,admin.id]);
  const pending=randomUUID();
  await pool.query("INSERT INTO quota_requests(id,user_id,extra_gpu,reason,status,created_at) VALUES($1,$2,1,'最旧待审','pending',clock_timestamp()-interval '1 year')",[pending,other.id]);
  let cursor=null,seen=[];
  do {
    const path=`/quota/requests${cursor?`?cursor=${encodeURIComponent(cursor)}`:''}`;
    const page=await call(path,otherAuth);assert.equal(page.status,200);
    seen.push(...page.data.requests);cursor=page.data.nextCursor;
  } while(cursor);
  assert.equal(seen.filter(x=>x.id===pending).length,1);
  assert.equal(new Set(seen.map(x=>x.id)).size,seen.length);
  assert.ok(seen.length>100);
});
