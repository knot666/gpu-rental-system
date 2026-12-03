import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID, scrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { URLSearchParams } from 'node:url';
import { before, after, test } from 'node:test';
import pg from 'pg';

const source=process.env.TEST_DATABASE_URL;
if(!source)throw new Error('模板版本测试需要隔离 PostgreSQL 18 TEST_DATABASE_URL');
assert.match(new URL(source).pathname,/^\/[a-z0-9_]+_test$/);
const dbName='gridline_template_'+randomBytes(6).toString('hex')+'_test';
const role='gridline_template_'+randomBytes(6).toString('hex');
const password='TemplateTest-'+randomBytes(16).toString('hex');
const hash=promisify(scrypt);const origin='http://localhost:5173';
let maintenance,pool,runtime,app,base,admin,student;

async function login(email){
 const csrf=await fetch(base+'/api/v1/auth/csrf');
 const response=await fetch(base+'/api/v1/auth/login',{method:'POST',headers:{Cookie:csrf.headers.getSetCookie()[0].split(';')[0],Origin:origin,'X-CSRF-Token':(await csrf.json()).csrfToken,'Content-Type':'application/json'},body:JSON.stringify({email,password})});
 assert.equal(response.status,201);const result=await response.json();
 return {cookie:response.headers.getSetCookie()[0].split(';')[0],csrf:result.csrfToken};
}
async function call(path,account,body,key=randomUUID()){
 const response=await fetch(base+'/api/v1'+path,{method:body===undefined?'GET':'POST',headers:{Cookie:account.cookie,Origin:origin,'X-CSRF-Token':account.csrf,'Content-Type':'application/json','Idempotency-Key':key},body:body===undefined?undefined:JSON.stringify(body)});
 return {status:response.status,body:await response.json()};
}
async function account(kind){
 const id=randomUUID(),email=randomUUID()+'@example.test',salt=randomBytes(32);
 const digest=await hash(password,salt,64,{N:16384,r:8,p:1,maxmem:64*1024*1024});
 await pool.query('INSERT INTO auth_users(id,email,password_hash) VALUES($1,$2,$3)',[id,email,['scrypt',16384,8,1,salt.toString('base64'),digest.toString('base64')].join('$')]);
 await pool.query('INSERT INTO auth_user_roles(user_id,role) VALUES($1,$2)',[id,kind]);
 return {id,...await login(email)};
}
before(async()=>{
 const url=new URL(source);url.pathname='/postgres';maintenance=new pg.Client({connectionString:url.href});await maintenance.connect();
 await maintenance.query('CREATE DATABASE '+dbName);url.pathname='/'+dbName;
 pool=new pg.Pool({connectionString:url.href});
 execFileSync(process.execPath,['scripts/migrate.mjs'],{env:{...process.env,MIGRATION_DATABASE_URL:url.href}});
 const secret=randomBytes(32).toString('hex');await pool.query(`CREATE ROLE ${role} LOGIN PASSWORD '${secret}'`);
 await pool.query(`GRANT gridline_runtime TO ${role}`);url.username=role;url.password=secret;
 runtime=new pg.Pool({connectionString:url.href});
 process.env.DATABASE_URL=url.href;process.env.APP_ORIGIN=origin;process.env.SESSION_SECRET=randomBytes(48).toString('hex');
 process.env.ENABLE_INTERNAL_RENTAL='true';process.env.ENABLE_INTERNAL_DAILY_RENTAL='true';
 const {start}=await import('../apps/api/dist/main.js');app=await start(0);base=await app.getUrl();
 admin=await account('admin');student=await account('student');
});
after(async()=>{await app?.close();await runtime?.end();await pool?.end();if(maintenance){await maintenance.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);await maintenance.query(`DROP ROLE IF EXISTS ${role}`);await maintenance.end()}});

test('管理员并发发布按代码连续编号，学生只能读取与选择',{timeout:30000},async()=>{
 const denied=await call('/admin/templates',student,{code:'cuda-base',title:'CUDA Base',reason:'学生越权发布'});assert.equal(denied.status,403);
 const [a,b]=await Promise.all([call('/admin/templates',admin,{code:'cuda-base',title:'CUDA Base 1',reason:'首个发布版本'}),call('/admin/templates',admin,{code:'cuda-base',title:'CUDA Base 2',reason:'第二个发布版本'})]);
 assert.equal(a.status,201,JSON.stringify(a.body));assert.equal(b.status,201,JSON.stringify(b.body));
 assert.deepEqual([a.body.version,b.body.version].sort(),[1,2]);
 const audit=await pool.query("SELECT p.actor_user_id,p.reason FROM rental_template_publications p JOIN rental_template_versions t ON t.id=p.template_version_id WHERE t.code='cuda-base' ORDER BY t.version");
 assert.deepEqual(audit.rows.map(row=>row.actor_user_id),[admin.id,admin.id]);
 assert.deepEqual(audit.rows.map(row=>row.reason).sort(),['首个发布版本','第二个发布版本'].sort());
 const retryKey=randomUUID(),payload={code:'retry-base',title:'Retry Base 1',reason:'响应丢失后重试'};
 const committed=await call('/admin/templates',admin,payload,retryKey);
 const uncertainRetry=await call('/admin/templates',admin,payload,retryKey);
 assert.equal(uncertainRetry.status,201);assert.deepEqual(uncertainRetry.body,committed.body);
 assert.equal((await pool.query("SELECT count(*)::int AS n FROM rental_template_versions WHERE code='retry-base'")).rows[0].n,1);
 const changed=await call('/admin/templates',admin,{...payload,title:'Retry Base 2'},retryKey);
 assert.equal(changed.status,409);assert.equal(changed.body.code,'IDEMPOTENCY_CONFLICT');
 const list=await call('/student/templates',student);assert.equal(list.status,200);
 assert.equal(list.body.templates.filter(t=>t.code==='cuda-base').length,2);
 const id=a.body.id;
 await assert.rejects(pool.query('UPDATE rental_template_versions SET title=$1 WHERE id=$2',['tampered',id]));
 await assert.rejects(pool.query('DELETE FROM rental_template_versions WHERE id=$1',[id]));
 await assert.rejects(pool.query('DELETE FROM rental_template_publications WHERE template_version_id=$1',[id]));
 const quote=await call('/student/rentals/quote/s03?gpu=1&cpu=1&memoryGiB=1&storageGiB=1&templateVersionId='+id,student);
 assert.equal(quote.status,200,JSON.stringify(quote.body));assert.equal(quote.body.templateCode,'cuda-base');assert.equal(quote.body.templateVersionId,id);
 const fake=await call('/student/rentals/quote/s03?gpu=1&cpu=1&memoryGiB=1&storageGiB=1&templateVersionId=999999999',student);
 assert.equal(fake.status,409);
 await assert.rejects(runtime.query('SELECT rental_template_publish($1,$2,$3,$4,$5,$6)',[student.id,'cuda-base','Forgery','尝试伪造管理员',randomBytes(32),randomBytes(32)]));
 const legacy=await call('/student/rentals/quote/s03?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',student);
 assert.equal(legacy.status,200);assert.equal(legacy.body.templateCode,'gridline-ubuntu');assert.equal(legacy.body.templateVersion,1);
});

test('三种模式按选定旧版本成交，实例来源锁定且余额门槛保留',{timeout:30000},async()=>{
 const versions=await call('/student/templates',student);const selected=versions.body.templates.find(t=>t.code==='cuda-base'&&t.version===1);
 assert.ok(selected);
 const noFunds=await call('/student/rentals/quote/s03?gpu=1&cpu=1&memoryGiB=1&storageGiB=1&templateVersionId='+selected.id,student);
 assert.equal(noFunds.status,200);
 const denied=await call('/student/rentals',student,{serverId:'s03',mode:'hour',gpu:1,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:noFunds.body.priceVersionId,templateVersionId:selected.id});
 assert.equal(denied.status,409);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM hourly_rentals WHERE user_id=$1',[student.id])).rows[0].n,0);
 const grant=await call('/admin/wallet/grants',admin,{targetUserId:student.id,amountMinor:'10000000',reason:'模板购买隔离测试'});
 assert.equal(grant.status,201,JSON.stringify(grant.body));
 const created=[];
 for(const mode of ['hour','day','none']){
  const spec={gpu:mode==='none'?0:1,cpu:1,memoryGiB:1,storageGiB:1,...(mode==='day'?{days:1}:{})};
  const params=new URLSearchParams({...spec,mode,templateVersionId:selected.id});
  const quote=await call('/student/rentals/quote/s03?'+params,student);
  assert.equal(quote.status,200,JSON.stringify(quote.body));
  const purchase=await call('/student/rentals',student,{serverId:'s03',mode,...spec,priceVersionId:quote.body.priceVersionId,templateVersionId:selected.id});
  assert.equal(purchase.status,201,JSON.stringify(purchase.body));
  const detail=await call('/student/rentals/'+purchase.body.id,student);
  assert.equal(detail.status,200);assert.equal(detail.body.templateVersionId,selected.id);
  assert.equal(detail.body.templateCode,'cuda-base');assert.equal(detail.body.templateVersion,1);
  created.push(purchase.body.id);
  await assert.rejects(pool.query('UPDATE rental_instances SET template_version_id=$1 WHERE id=$2',[versions.body.templates.find(t=>t.code==='gridline-ubuntu').id,purchase.body.instanceId]));
 }
 const newer=await call('/admin/templates',admin,{code:'cuda-base',title:'CUDA Base 3',reason:'验证旧实例来源不随新版本变化'});
 assert.equal(newer.status,201);
 assert.equal(newer.body.version,3);
 for(const id of created){const detail=await call('/student/rentals/'+id,student);assert.equal(detail.body.templateVersionId,selected.id);assert.equal(detail.body.templateVersion,1);}
 const original=await call('/student/rentals/'+created[0],student);
 const ended=await call('/student/rentals/'+created[0]+'/end',student,{reason:'shutdown'});
 assert.equal(ended.status,201,JSON.stringify(ended.body));
 const restoreQuote=await call('/student/rentals/restore-quote/'+original.body.instanceId+'?gpu=1&cpu=1&memoryGiB=1&storageGiB=1',student);
 assert.equal(restoreQuote.status,200,JSON.stringify(restoreQuote.body));
 assert.equal(restoreQuote.body.templateVersionId,selected.id);
 assert.equal(restoreQuote.body.templateCode,'cuda-base');
 const restored=await call('/student/rentals/'+original.body.instanceId+'/restore',student,{mode:'hour',gpu:1,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:restoreQuote.body.priceVersionId,templateVersionId:selected.id});
 assert.equal(restored.status,201,JSON.stringify(restored.body));
 assert.equal(restored.body.instanceId,original.body.instanceId);
 assert.equal(restored.body.templateVersionId,selected.id);
});
