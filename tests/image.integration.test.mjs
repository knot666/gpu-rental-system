import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID, scrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { URLSearchParams } from 'node:url';
import { before, after, test } from 'node:test';
import pg from 'pg';

const source=process.env.TEST_DATABASE_URL;
if(!source)throw new Error('镜像集成测试需要隔离 PostgreSQL 18 TEST_DATABASE_URL');
assert.match(new URL(source).pathname,/^\/[a-z0-9_]+_test$/);
const dbName='gridline_image_'+randomBytes(6).toString('hex')+'_test';
const role='gridline_image_'+randomBytes(6).toString('hex');
const password='ImageTest-'+randomBytes(16).toString('hex');
const hash=promisify(scrypt),origin='http://localhost:5173';
let maintenance,pool,runtime,app,base,admin,student,other;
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
const spec=(mode='hour',storageGiB=1)=>({gpu:mode==='none'?0:1,cpu:1,memoryGiB:1,storageGiB,...(mode==='day'?{days:1}:{})});
async function buy(account,mode='hour',image,storageGiB=image?.sizeGiB??1){
 const templateVersionId=image?.templateVersionId??(await pool.query("SELECT id::text FROM rental_template_versions WHERE code='gridline-ubuntu' ORDER BY version DESC LIMIT 1")).rows[0].id;
 const params=new URLSearchParams({...spec(mode,storageGiB),mode,templateVersionId,...(image?{imageId:image.id}:{})});
 const quote=await call('/student/rentals/quote/s03?'+params,account);
 assert.equal(quote.status,200,JSON.stringify(quote.body));
 const body={serverId:'s03',mode,...spec(mode,storageGiB),priceVersionId:quote.body.priceVersionId,templateVersionId,...(image?{imageId:image.id}:{})};
 return call('/student/rentals',account,body);
}
before(async()=>{
 const url=new URL(source);url.pathname='/postgres';maintenance=new pg.Client({connectionString:url.href});await maintenance.connect();
 await maintenance.query('CREATE DATABASE '+dbName);url.pathname='/'+dbName;pool=new pg.Pool({connectionString:url.href});
 execFileSync(process.execPath,['scripts/migrate.mjs'],{env:{...process.env,MIGRATION_DATABASE_URL:url.href}});
 const secret=randomBytes(32).toString('hex');await pool.query(`CREATE ROLE ${role} LOGIN PASSWORD '${secret}'`);await pool.query(`GRANT gridline_runtime TO ${role}`);
 url.username=role;url.password=secret;runtime=new pg.Pool({connectionString:url.href});
 process.env.DATABASE_URL=url.href;process.env.APP_ORIGIN=origin;process.env.SESSION_SECRET=randomBytes(48).toString('hex');
 process.env.ENABLE_INTERNAL_RENTAL='true';process.env.ENABLE_INTERNAL_DAILY_RENTAL='true';process.env.ENABLE_INTERNAL_IMAGES='true';
 const {start}=await import('../apps/api/dist/main.js');app=await start(0);base=await app.getUrl();
 admin=await account('admin');student=await account('student');other=await account('student');
 const grant=await call('/admin/wallet/grants',admin,{targetUserId:student.id,amountMinor:'10000000',reason:'镜像隔离测试'});
 assert.equal(grant.status,201,JSON.stringify(grant.body));
});
after(async()=>{await app?.close();await runtime?.end();await pool?.end();if(maintenance){await maintenance.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);await maintenance.query(`DROP ROLE IF EXISTS ${role}`);await maintenance.end()}});

test('保存锁额度、同键重放、越权与清理后快照独立',{timeout:60000},async()=>{
 const sourceOrder=await buy(student,'hour',undefined,2);assert.equal(sourceOrder.status,201,JSON.stringify(sourceOrder.body));
 const capacityBefore=(await pool.query("SELECT gpu_occupied,cpu_occupied,memory_gib_occupied,storage_gib_occupied FROM server_capacity WHERE id='s03'")).rows[0];
 await pool.query('INSERT INTO image_accounts(user_id,quota_gib) VALUES($1,2) ON CONFLICT(user_id) DO UPDATE SET quota_gib=2',[student.id]);
 const key=randomUUID(),payload={instanceId:sourceOrder.body.instanceId,name:'实验环境 A'};
 const [a,b]=await Promise.all([call('/student/images',student,payload,key),call('/student/images',student,payload,key)]);
 assert.equal(a.status,201,JSON.stringify(a.body));assert.deepEqual(b.body,a.body);
 assert.equal((await call('/student/images',student,{...payload,name:'实验环境 B'})).status,409);
 assert.deepEqual((await call('/student/images',student,payload,key)).body,a.body);
 assert.equal((await call('/student/images',student,{...payload,name:'幂等键内容冲突'},key)).status,409);
 assert.equal((await pool.query('SELECT used_gib FROM image_accounts WHERE user_id=$1',[student.id])).rows[0].used_gib,2);
 assert.equal((await pool.query('SELECT count(*)::int AS count FROM private_images WHERE user_id=$1',[student.id])).rows[0].count,1);
 assert.deepEqual((await pool.query("SELECT gpu_occupied,cpu_occupied,memory_gib_occupied,storage_gib_occupied FROM server_capacity WHERE id='s03'")).rows[0],capacityBefore);
 assert.equal((await call('/student/images',other)).body.images.length,0);
 assert.equal((await call('/student/images/'+a.body.id,other)).status,404);
 assert.equal((await call('/student/images',other,{instanceId:sourceOrder.body.instanceId,name:'越权镜像'})).status,404);
 await pool.query('UPDATE image_accounts SET quota_gib=4 WHERE user_id=$1',[student.id]);
 const competing=await Promise.all(['并发镜像一','并发镜像二'].map(name=>call('/student/images',student,{instanceId:sourceOrder.body.instanceId,name})));
 assert.deepEqual(competing.map(item=>item.status).sort(),[201,409]);
 assert.equal((await pool.query('SELECT used_gib FROM image_accounts WHERE user_id=$1',[student.id])).rows[0].used_gib,4);
 const shrink=await pool.connect();
 try{await shrink.query('BEGIN');await shrink.query('SELECT 1 FROM image_accounts WHERE user_id=$1 FOR UPDATE',[student.id]);
  const waitingSave=call('/student/images',student,{instanceId:sourceOrder.body.instanceId,name:'缩额竞争拒绝'});
  await shrink.query('UPDATE image_accounts SET quota_gib=2 WHERE user_id=$1',[student.id]);await shrink.query('COMMIT');
  assert.equal((await waitingSave).status,409);
 }finally{await shrink.query('ROLLBACK').catch(()=>undefined);shrink.release()}
 const ended=await call('/student/rentals/'+sourceOrder.body.id+'/end',student,{reason:'shutdown'});assert.equal(ended.status,201,JSON.stringify(ended.body));
 const deleted=await call('/student/rentals/'+sourceOrder.body.instanceId+'/delete-retained',student,{confirm:true});assert.equal(deleted.status,201,JSON.stringify(deleted.body));
 const list=await call('/student/images',student);assert.equal(list.body.images.length,2);assert.ok(list.body.images.every(item=>item.sourceDataState==='cleaned'));
 assert.equal((await call('/student/images',student,{instanceId:sourceOrder.body.instanceId,name:'清理后镜像'})).status,409);
 globalThis.savedImage=a.body;
});

test('镜像来源三模式购买、原机恢复及关闭门禁',{timeout:60000},async()=>{
 const image=globalThis.savedImage;assert.ok(image);
 const outsider=await call('/student/rentals/quote/s03?'+new URLSearchParams({...spec('hour',image.sizeGiB),templateVersionId:image.templateVersionId,imageId:image.id}),other);
 assert.equal(outsider.status,404);
 const borrowed=(await pool.query(`INSERT INTO image_accounts(user_id,quota_gib,used_gib) VALUES($1,2,2)
   RETURNING user_id`,[other.id])).rows[0];assert.equal(borrowed.user_id,other.id);
 const noFundsImage=(await pool.query(`INSERT INTO private_images(user_id,name,size_gib,template_version_id,source_instance_id,
   source_server_id,source_created_at,snapshot)
   SELECT $1,'低余额镜像',size_gib,template_version_id,source_instance_id,source_server_id,source_created_at,snapshot
   FROM private_images WHERE id=$2 RETURNING id`,[other.id,image.id])).rows[0];
 const noFundsQuote=await call('/student/rentals/quote/s03?'+new URLSearchParams({...spec('hour',image.sizeGiB),templateVersionId:image.templateVersionId,imageId:noFundsImage.id}),other);
 assert.equal(noFundsQuote.status,200);
 const beforeNoFundsCapacity=(await pool.query("SELECT gpu_occupied,cpu_occupied,memory_gib_occupied,storage_gib_occupied FROM server_capacity WHERE id='s03'")).rows[0];
 const noFundsOrder=await call('/student/rentals',other,{serverId:'s03',mode:'hour',...spec('hour',image.sizeGiB),
  priceVersionId:noFundsQuote.body.priceVersionId,templateVersionId:image.templateVersionId,imageId:noFundsImage.id});
 assert.equal(noFundsOrder.status,409);assert.match(noFundsOrder.body.message,/余额不足/);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM hourly_rentals WHERE user_id=$1',[other.id])).rows[0].n,0);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM rental_instances WHERE user_id=$1',[other.id])).rows[0].n,0);
 assert.deepEqual((await pool.query("SELECT gpu_occupied,cpu_occupied,memory_gib_occupied,storage_gib_occupied FROM server_capacity WHERE id='s03'")).rows[0],beforeNoFundsCapacity);
 const candidate=await call('/student/rentals/quote/s03?'+new URLSearchParams({...spec('hour',image.sizeGiB),templateVersionId:image.templateVersionId,imageId:image.id}),student);
 assert.equal(candidate.status,200);
 const beforeCount=(await pool.query('SELECT count(*)::int AS n FROM hourly_rentals WHERE user_id=$1',[student.id])).rows[0].n;
 const beforeInstances=(await pool.query('SELECT count(*)::int AS n FROM rental_instances WHERE user_id=$1',[student.id])).rows[0].n;
 const beforeCapacity=(await pool.query("SELECT gpu_occupied,cpu_occupied,memory_gib_occupied,storage_gib_occupied FROM server_capacity WHERE id='s03'")).rows[0];
 const beforeWallet=(await pool.query('SELECT balance_minor,reserved_minor FROM wallet_accounts WHERE user_id=$1',[student.id])).rows[0];
 const proposal={serverId:'s03',mode:'hour',...spec('hour',image.sizeGiB),priceVersionId:'999999999',templateVersionId:image.templateVersionId,imageId:image.id};
 assert.equal((await call('/student/rentals',student,proposal)).status,409);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM hourly_rentals WHERE user_id=$1',[student.id])).rows[0].n,beforeCount);
 assert.deepEqual((await pool.query("SELECT gpu_occupied,cpu_occupied,memory_gib_occupied,storage_gib_occupied FROM server_capacity WHERE id='s03'")).rows[0],beforeCapacity);
 assert.deepEqual((await pool.query('SELECT balance_minor,reserved_minor FROM wallet_accounts WHERE user_id=$1',[student.id])).rows[0],beforeWallet);
 assert.equal((await call('/student/rentals',other,{...proposal,priceVersionId:candidate.body.priceVersionId})).status,404);
 const undersizedQuote=await call('/student/rentals/quote/s03?'+new URLSearchParams({...spec('hour',1),templateVersionId:image.templateVersionId,imageId:image.id}),student);
 assert.equal(undersizedQuote.status,409);
 const undersizedPurchase=await call('/student/rentals',student,{...proposal,priceVersionId:candidate.body.priceVersionId,storageGiB:1});
 assert.equal(undersizedPurchase.status,409);assert.match(undersizedPurchase.body.message,/镜像快照大小/);
 const overCapacity=await call('/student/rentals',student,{...proposal,priceVersionId:candidate.body.priceVersionId,cpu:100000});
 assert.equal(overCapacity.status,409);assert.match(overCapacity.body.message,/CPU 容量不足/);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM hourly_rentals WHERE user_id=$1',[student.id])).rows[0].n,beforeCount);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM rental_instances WHERE user_id=$1',[student.id])).rows[0].n,beforeInstances);
 assert.deepEqual((await pool.query("SELECT gpu_occupied,cpu_occupied,memory_gib_occupied,storage_gib_occupied FROM server_capacity WHERE id='s03'")).rows[0],beforeCapacity);
 assert.deepEqual((await pool.query('SELECT balance_minor,reserved_minor FROM wallet_accounts WHERE user_id=$1',[student.id])).rows[0],beforeWallet);
 const created=[];
 for(const mode of ['hour','day','none']){
  const order=await buy(student,mode,image);assert.equal(order.status,201,JSON.stringify(order.body));
  assert.equal(order.body.sourceImageId,image.id);assert.equal(order.body.sourceImageName,image.name);
  const detail=await call('/student/rentals/'+order.body.id,student);assert.equal(detail.body.sourceImageId,image.id);
  assert.deepEqual(detail.body.sourceImageSnapshot.snapshot,image.snapshot);
  if(mode==='hour'){
   const quotaQuote=await call('/student/rentals/quote/s01?'+new URLSearchParams({...spec('hour',image.sizeGiB),gpu:2,templateVersionId:image.templateVersionId,imageId:image.id}),student);
   assert.equal(quotaQuote.status,200);
   const quotaBefore=(await pool.query("SELECT gpu_occupied,cpu_occupied,memory_gib_occupied,storage_gib_occupied FROM server_capacity WHERE id='s01'")).rows[0];
   const quotaCount=(await pool.query('SELECT count(*)::int AS n FROM hourly_rentals WHERE user_id=$1',[student.id])).rows[0].n;
   const overQuota=await call('/student/rentals',student,{serverId:'s01',mode:'hour',...spec('hour',image.sizeGiB),gpu:2,
    priceVersionId:quotaQuote.body.priceVersionId,templateVersionId:image.templateVersionId,imageId:image.id});
   assert.equal(overQuota.status,409);assert.match(overQuota.body.message,/GPU 配额不足/);
   assert.deepEqual((await pool.query("SELECT gpu_occupied,cpu_occupied,memory_gib_occupied,storage_gib_occupied FROM server_capacity WHERE id='s01'")).rows[0],quotaBefore);
   assert.equal((await pool.query('SELECT count(*)::int AS n FROM hourly_rentals WHERE user_id=$1',[student.id])).rows[0].n,quotaCount);
   await pool.query('UPDATE image_accounts SET quota_gib=6 WHERE user_id=$1',[student.id]);
   const derived=await call('/student/images',student,{instanceId:order.body.instanceId,name:'派生镜像快照'});
   assert.equal(derived.status,201,JSON.stringify(derived.body));
   assert.equal(derived.body.snapshot.sourceImageId,image.id);
   assert.deepEqual(derived.body.snapshot.sourceImageSnapshot,detail.body.sourceImageSnapshot);
  }
  assert.equal(detail.body.templateVersionId,image.templateVersionId);
  created.push(order.body);
 }
 const first=created[0];
 const ended=await call('/student/rentals/'+first.id+'/end',student,{reason:'shutdown'});assert.equal(ended.status,201,JSON.stringify(ended.body));
 const quote=await call('/student/rentals/restore-quote/'+first.instanceId+'?'+new URLSearchParams(spec('hour',image.sizeGiB)),student);
 assert.equal(quote.status,200);assert.equal(quote.body.sourceImageId,image.id);
 const restored=await call('/student/rentals/'+first.instanceId+'/restore',student,{mode:'hour',...spec('hour',image.sizeGiB),priceVersionId:quote.body.priceVersionId,templateVersionId:image.templateVersionId});
 assert.equal(restored.status,201,JSON.stringify(restored.body));assert.equal(restored.body.instanceId,first.instanceId);
 assert.equal(restored.body.sourceImageId,image.id);assert.equal(restored.body.sourceImageName,image.name);
 const restoredDetail=await call('/student/rentals/'+restored.body.id,student);
 assert.equal(restoredDetail.body.sourceImageId,image.id);
 assert.deepEqual(restoredDetail.body.sourceImageSnapshot.snapshot,image.snapshot);
 await assert.rejects(pool.query('UPDATE rental_instances SET source_image_id=NULL WHERE id=$1',[first.instanceId]));
 process.env.ENABLE_INTERNAL_IMAGES='false';
 assert.equal((await call('/student/images',student,{instanceId:first.instanceId,name:'关闭后保存'})).status,403);
 assert.equal((await call('/student/rentals/quote/s03?'+new URLSearchParams({...spec('none',image.sizeGiB),mode:'none',templateVersionId:image.templateVersionId,imageId:image.id}),student)).status,403);
 const blocked=await call('/student/rentals',student,{...proposal,mode:'none',gpu:0,priceVersionId:candidate.body.priceVersionId});assert.equal(blocked.status,403);
 const stillVisible=await call('/student/images',student);assert.equal(stillVisible.status,200);
 process.env.ENABLE_INTERNAL_IMAGES='true';
});
