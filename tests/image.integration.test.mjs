import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID, scrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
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
async function seedBillingImage(userId, billedThrough = new Date()) {
 const fixture = await pool.connect();
 try {
  await fixture.query('BEGIN');
  const sourceImage = globalThis.savedImage;
  await fixture.query(`INSERT INTO image_accounts(user_id,quota_gib,used_gib,billed_through)
   VALUES($1,$2,$2,$3)`, [userId, sourceImage.sizeGiB, billedThrough]);
  const result = await fixture.query(`INSERT INTO private_images(user_id,name,size_gib,template_version_id,
   source_instance_id,source_server_id,source_created_at,snapshot)
   SELECT $1,'合成计费镜像',size_gib,template_version_id,source_instance_id,source_server_id,source_created_at,snapshot
   FROM private_images WHERE id=$2 RETURNING id`, [userId, sourceImage.id]);
  await fixture.query('COMMIT');
  return result.rows[0];
 } finally {
  await fixture.query('ROLLBACK');
  fixture.release();
 }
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
 const noFundsImage=await seedBillingImage(other.id);
 const noFundsQuote=await call('/student/rentals/quote/s03?'+new URLSearchParams({...spec('hour',image.sizeGiB),templateVersionId:image.templateVersionId,imageId:noFundsImage.id}),other);
 assert.equal(noFundsQuote.status,409);assert.match(noFundsQuote.body.message,/余额不足|冻结/);
 const beforeNoFundsCapacity=(await pool.query("SELECT gpu_occupied,cpu_occupied,memory_gib_occupied,storage_gib_occupied FROM server_capacity WHERE id='s03'")).rows[0];
 const baseQuote=await call('/student/rentals/quote/s03?'+new URLSearchParams({...spec('hour',image.sizeGiB),templateVersionId:image.templateVersionId}),other);
 assert.equal(baseQuote.status,200);
 const noFundsOrder=await call('/student/rentals',other,{serverId:'s03',mode:'hour',...spec('hour',image.sizeGiB),
  priceVersionId:baseQuote.body.priceVersionId,templateVersionId:image.templateVersionId,imageId:noFundsImage.id});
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

test('聚合秒费幂等、资金边界冻结与补发恢复',{timeout:60000},async()=>{
 const grant=await call('/admin/wallet/grants',admin,{targetUserId:other.id,amountMinor:'3',reason:'镜像秒费边界测试'});
 assert.equal(grant.status,201,JSON.stringify(grant.body));
 const start=(await pool.query("UPDATE image_accounts SET billed_through=date_trunc('second',clock_timestamp()),carried_units=0 WHERE user_id=$1 RETURNING billed_through",[other.id])).rows[0].billed_through;
 const at=seconds=>new Date(start.getTime()+seconds*1000);
 const bill=async seconds=>(await pool.query('SELECT image_bill_locked($1,$2) AS result',[other.id,at(seconds)])).rows[0].result;
 assert.deepEqual((await Promise.all([bill(1000),bill(1000)])).map(result=>result.chargedMinor).sort(),['0','1']);
 assert.equal((await bill(3000)).chargedMinor,'2');
 const frozen=await bill(4500);assert.equal(frozen.frozen,true);
 const account=(await pool.query('SELECT charged_minor,frozen_at,billed_through FROM image_accounts WHERE user_id=$1',[other.id])).rows[0];
 assert.equal(account.charged_minor,'3');assert.ok(account.frozen_at);assert.equal(account.frozen_at.toISOString(),account.billed_through.toISOString());
 assert.equal(account.frozen_at.toISOString(),at(4000).toISOString(),'资金只能支付至第 4 个整币阈值');
 assert.equal((await pool.query('SELECT balance_minor FROM wallet_accounts WHERE user_id=$1',[other.id])).rows[0].balance_minor,'0');
 assert.equal((await pool.query("SELECT count(*)::int AS n,coalesce(sum(amount_minor),0)::text AS amount FROM wallet_transactions WHERE target_user_id=$1 AND kind='image_charge'",[other.id])).rows[0].amount,'3');
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM image_billing_periods WHERE user_id=$1 AND charged_minor>0',[other.id])).rows[0].n,2);
 assert.equal((await bill(9000)).frozen,true);
 assert.equal((await pool.query('SELECT charged_minor,billed_through FROM image_accounts WHERE user_id=$1',[other.id])).rows[0].charged_minor,'3');
 const frozenQuote=await call('/student/rentals/quote/s03?'+new URLSearchParams({...spec('hour',2),templateVersionId:globalThis.savedImage.templateVersionId,imageId:(await pool.query('SELECT id FROM private_images WHERE user_id=$1 LIMIT 1',[other.id])).rows[0].id}),other);
 assert.equal(frozenQuote.status,409);
 const refill=await call('/admin/wallet/grants',admin,{targetUserId:other.id,amountMinor:'100000',reason:'恢复镜像账户'});
 assert.equal(refill.status,201,JSON.stringify(refill.body));
 const resumed=(await call('/student/images',other)).body.account;
 assert.equal(resumed.billingState,'active');assert.ok(resumed.resumedAt);
 assert.equal(resumed.billedThrough,resumed.resumedAt,'补发时重新起算，冻结区间不追缴');
 assert.equal((await pool.query('SELECT charged_minor FROM image_accounts WHERE user_id=$1',[other.id])).rows[0].charged_minor,'3');
 const ownImage=(await pool.query('SELECT id,size_gib AS "sizeGiB",template_version_id::text AS "templateVersionId" FROM private_images WHERE user_id=$1 LIMIT 1',[other.id])).rows[0];
 const order=await buy(other,'none',ownImage);assert.equal(order.status,201,JSON.stringify(order.body));
 const usableQuote=await call('/student/rentals/quote/s03?'+new URLSearchParams({...spec('none',2),mode:'none',templateVersionId:ownImage.templateVersionId,imageId:ownImage.id}),other);
 assert.equal(usableQuote.status,200);
 await pool.query('UPDATE image_accounts SET quota_gib=8 WHERE user_id=$1',[other.id]);
 const saveKey=randomUUID(),saveBody={instanceId:order.body.instanceId,name:'冻结前已提交镜像'};
 const saved=await call('/student/images',other,saveBody,saveKey);assert.equal(saved.status,201,JSON.stringify(saved.body));
 const purchaseKey=randomUUID(),purchaseBody={serverId:'s03',mode:'none',...spec('none',2),priceVersionId:usableQuote.body.priceVersionId,templateVersionId:ownImage.templateVersionId,imageId:ownImage.id};
 const purchased=await call('/student/rentals',other,purchaseBody,purchaseKey);assert.equal(purchased.status,201,JSON.stringify(purchased.body));
 await pool.query('UPDATE image_accounts SET frozen_at=clock_timestamp() WHERE user_id=$1',[other.id]);
 assert.deepEqual((await call('/student/images',other,saveBody,saveKey)).body,saved.body);
 assert.equal((await call('/student/images',other,{...saveBody,name:'更改请求'},saveKey)).status,409);
 assert.deepEqual((await call('/student/rentals',other,purchaseBody,purchaseKey)).body,purchased.body);
 assert.equal((await call('/student/rentals',other,{...purchaseBody,cpu:2},purchaseKey)).status,409);
 assert.equal((await call('/student/images',other,{instanceId:order.body.instanceId,name:'冻结后禁止保存'})).status,409);
 assert.equal((await call('/student/rentals/quote/s03?'+new URLSearchParams({...spec('none',2),mode:'none',templateVersionId:ownImage.templateVersionId,imageId:ownImage.id}),other)).status,409);
 const blockedPurchase=await call('/student/rentals',other,{serverId:'s03',mode:'none',...spec('none',2),priceVersionId:usableQuote.body.priceVersionId,templateVersionId:ownImage.templateVersionId,imageId:ownImage.id});
 assert.equal(blockedPurchase.status,409);
 const {runImageWorkerOnce}=await import('../apps/api/dist/worker/image-worker.js');
 const workerRole='gridline_image_worker_'+randomBytes(5).toString('hex'),workerSecret=randomBytes(32).toString('hex');
 await pool.query(`CREATE ROLE ${workerRole} LOGIN PASSWORD '${workerSecret}'`);
 await pool.query(`GRANT gridline_rental_worker TO ${workerRole}`);
 const workerUrl=new URL(process.env.DATABASE_URL);workerUrl.username=workerRole;workerUrl.password=workerSecret;
 let worked;
 try{worked=await runImageWorkerOnce(workerUrl.href,100)}finally{await pool.query(`DROP ROLE ${workerRole}`)}
 assert.ok(worked.some(item=>item.userId===other.id&&item.status==='resumed'),JSON.stringify(worked));
 assert.equal((await call('/student/images',other)).body.account.billingState,'active');
});

test('多镜像总量计费且不动租借预留',{timeout:60000},async()=>{
 const state=(await pool.query('SELECT used_gib FROM image_accounts WHERE user_id=$1',[student.id])).rows[0];
 assert.equal(state.used_gib,6);
 const before=(await pool.query('SELECT balance_minor,reserved_minor FROM wallet_accounts WHERE user_id=$1',[student.id])).rows[0];
 assert.ok(BigInt(before.reserved_minor)>0n);
 const start=(await pool.query("UPDATE image_accounts SET billed_through=date_trunc('second',clock_timestamp()),carried_units=0 WHERE user_id=$1 RETURNING billed_through",[student.id])).rows[0].billed_through;
 const at=new Date(start.getTime()+1000*1000);
 const [one,two]=await Promise.all([pool.query('SELECT image_bill_locked($1,$2) AS result',[student.id,at]),pool.query('SELECT image_bill_locked($1,$2) AS result',[student.id,at])]);
 assert.deepEqual([one.rows[0].result.chargedMinor,two.rows[0].result.chargedMinor].sort(),['0','3']);
 const after=(await pool.query('SELECT balance_minor,reserved_minor FROM wallet_accounts WHERE user_id=$1',[student.id])).rows[0];
 assert.equal(BigInt(before.balance_minor)-BigInt(after.balance_minor),3n);
 assert.equal(after.reserved_minor,before.reserved_minor);
 assert.ok(BigInt(after.balance_minor)>=BigInt(after.reserved_minor));
 const trace=(await pool.query("SELECT p.id,p.used_gib,p.charged_minor,t.amount_minor FROM image_billing_periods p JOIN wallet_transactions t ON t.image_billing_period_id=p.id WHERE p.user_id=$1 AND t.kind='image_charge' ORDER BY p.id DESC LIMIT 1",[student.id])).rows[0];
 assert.equal(trace.used_gib,6);assert.equal(trace.charged_minor,'3');assert.equal(trace.amount_minor,'3');
 // Keep the intentionally unlinked period in a rollback-only fixture transaction.
 const fixture = await pool.connect();
 try {
  await fixture.query('BEGIN');
  const unlinked = (await fixture.query(`INSERT INTO image_billing_periods(user_id,starts_at,ends_at,used_gib,rate_minor_per_gib_hour,
   carry_before,carry_after,charged_minor) VALUES($1,clock_timestamp(),clock_timestamp()+interval '1 second',6,1.8,0,0,3) RETURNING id`,[student.id])).rows[0];
  const invalidLink = async (kind,owner,amount,period) => {
   await fixture.query('SAVEPOINT invalid_link');
   try {
    await fixture.query(`INSERT INTO wallet_transactions(id,kind,target_user_id,actor_user_id,amount_minor,reason,occurred_at,wallet_sequence,image_billing_period_id)
     VALUES($1,$2,$3,$3,$4,'镜像账本约束测试',clock_timestamp(),999999,$5)`,[randomUUID(),kind,owner,amount,period]);
   } finally {
    await fixture.query('ROLLBACK TO SAVEPOINT invalid_link');
    await fixture.query('RELEASE SAVEPOINT invalid_link');
   }
  };
  await assert.rejects(invalidLink('image_charge',student.id,'3',null),error=>error.code==='23514');
  await assert.rejects(invalidLink('initial_grant',student.id,'3',unlinked.id),error=>error.code==='23514');
  await assert.rejects(invalidLink('image_charge',other.id,'3',unlinked.id),error=>error.code==='23503');
  await assert.rejects(invalidLink('image_charge',student.id,'4',unlinked.id),error=>error.code==='23503');
 } finally {
  await fixture.query('ROLLBACK');
  fixture.release();
 }
});

test('保存等待钱包时不持镜像锁，计费可并发完成',{timeout:60000},async()=>{
 const instance=(await pool.query("SELECT id FROM rental_instances WHERE user_id=$1 AND data_state<>'cleaned' ORDER BY created_at DESC LIMIT 1",[student.id])).rows[0].id;
 await pool.query('UPDATE image_accounts SET quota_gib=100 WHERE user_id=$1',[student.id]);
 const holder=await pool.connect(),probe=await pool.connect();
 try{
  await holder.query('BEGIN');
  await holder.query('SELECT 1 FROM wallet_accounts WHERE user_id=$1 FOR UPDATE',[student.id]);
  const save=runtime.query('SELECT private_image_save($1,$2,$3,$4,$5) AS result',
   [student.id,instance,'钱包锁顺序并发保存',randomBytes(32),randomBytes(32)]);
  let waiting=false;
  for(let i=0;i<40;i++){
   waiting=(await probe.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE query LIKE 'SELECT private_image_save(%' AND wait_event_type='Lock') AS waiting")).rows[0].waiting;
   if(waiting)break;
   await delay(25);
  }
  assert.equal(waiting,true,'保存事务已在钱包行锁处等待');
  await probe.query('BEGIN');
  await probe.query('SELECT 1 FROM image_accounts WHERE user_id=$1 FOR UPDATE NOWAIT',[student.id]);
  await probe.query('COMMIT');
  const billing=pool.query('SELECT image_bill_locked($1,clock_timestamp())',[student.id]);
  await holder.query('COMMIT');
  const [saved]=await Promise.all([save,billing]);
  assert.ok(saved.rows[0].result.id);
 }finally{await holder.query('ROLLBACK').catch(()=>undefined);await probe.query('ROLLBACK').catch(()=>undefined);holder.release();probe.release()}
});

test('冲正与非镜像购买先结清已累计镜像费',{timeout:60000},async()=>{
 const owner=await account('student');
 const grant=await call('/admin/wallet/grants',admin,{targetUserId:owner.id,amountMinor:'1000',reason:'镜像费冲正测试'});
 assert.equal(grant.status,201,JSON.stringify(grant.body));
 await seedBillingImage(owner.id,new Date(Date.now()-2000*1000));
 const reversal=await call('/admin/wallet/reversals',admin,{targetUserId:owner.id,amountMinor:'1000',reason:'冲正测试',originalTransactionId:grant.body.id});
 assert.equal(reversal.status,422,JSON.stringify(reversal.body));
 const settled=(await pool.query('SELECT charged_minor FROM image_accounts WHERE user_id=$1',[owner.id])).rows[0];
 assert.ok(BigInt(settled.charged_minor)>0n);
 const charges=(await pool.query("SELECT coalesce(sum(amount_minor),0)::text AS amount FROM wallet_transactions WHERE target_user_id=$1 AND kind='image_charge'",[owner.id])).rows[0];
 assert.equal(charges.amount,settled.charged_minor);
 await pool.query("UPDATE image_accounts SET billed_through=clock_timestamp()-interval '2000 seconds' WHERE user_id=$1",[owner.id]);
 const before=BigInt((await pool.query('SELECT balance_minor FROM wallet_accounts WHERE user_id=$1',[owner.id])).rows[0].balance_minor);
 const order=await buy(owner,'none');assert.equal(order.status,201,JSON.stringify(order.body));
 const after=BigInt((await pool.query('SELECT balance_minor FROM wallet_accounts WHERE user_id=$1',[owner.id])).rows[0].balance_minor);
 assert.ok(after<before);
 assert.ok(BigInt((await pool.query('SELECT charged_minor FROM image_accounts WHERE user_id=$1',[owner.id])).rows[0].charged_minor)>BigInt(settled.charged_minor));
});

test('失败账户退避且满额领取不会饿死后续用户',{timeout:60000},async()=>{
 const owners=[];
 for(let i=0;i<101;i++){
  const id=randomUUID();owners.push(id);
  await pool.query('INSERT INTO auth_users(id,email,password_hash) VALUES($1,$2,$3)',[id,`claim-${id}@example.test`,'test-only']);
  await pool.query('INSERT INTO wallet_accounts(user_id) VALUES($1)',[id]);
  await seedBillingImage(id,new Date(Date.now()-86400*1000));
 }
 const first=(await pool.query('SELECT * FROM image_due_users(100)')).rows;
 assert.equal(first.length,100);
 const second=(await pool.query('SELECT * FROM image_due_users(100)')).rows;
 assert.ok(second.some(row=>owners.includes(row.user_id)));
 await pool.query("UPDATE image_accounts SET next_billing_attempt_at=clock_timestamp()-interval '1 second' WHERE user_id=$1",[first[0].user_id]);
 const reclaimed=(await pool.query('SELECT * FROM image_due_users(100)')).rows.find(row=>row.user_id===first[0].user_id);
 assert.ok(reclaimed);assert.notEqual(reclaimed.claim_token,first[0].claim_token);
 await pool.query('SELECT image_billing_attempt_finished($1,$2,false)',[first[0].user_id,first[0].claim_token]);
 assert.equal((await pool.query('SELECT billing_claim_token FROM image_accounts WHERE user_id=$1',[first[0].user_id])).rows[0].billing_claim_token,reclaimed.claim_token);
 for(const row of first)await pool.query('SELECT image_billing_attempt_finished($1,$2,false)',[row.user_id,row.claim_token]);
 await pool.query('SELECT image_billing_attempt_finished($1,$2,false)',[reclaimed.user_id,reclaimed.claim_token]);
 const failure=(await pool.query('SELECT billing_failures,next_billing_attempt_at>clock_timestamp() AS deferred FROM image_accounts WHERE user_id=$1',[first[0].user_id])).rows[0];
 assert.equal(failure.billing_failures,1);assert.equal(failure.deferred,true);
 assert.ok(!(await pool.query('SELECT user_id FROM image_due_users(100)')).rows.some(row=>row.user_id===first[0].user_id));
});

test('删除结清费用、释放额度并保留已建实例，重试与越权留审计',{timeout:60000},async()=>{
 const owner=await account('student');
 assert.equal((await call('/admin/wallet/grants',admin,{targetUserId:owner.id,amountMinor:'100000',reason:'删除费用测试'})).status,201);
 const sourceOrder=await buy(owner,'none',undefined,2);assert.equal(sourceOrder.status,201,JSON.stringify(sourceOrder.body));
 const image=await call('/student/images',owner,{instanceId:sourceOrder.body.instanceId,name:'待删除镜像'});
 assert.equal(image.status,201,JSON.stringify(image.body));
 const derived=await buy(owner,'none',image.body);assert.equal(derived.status,201,JSON.stringify(derived.body));
 const deniedKey=randomUUID();
 const denied=await call(`/student/images/${image.body.id}/delete`,other,{confirm:true},deniedKey);
 assert.equal(denied.status,404);
 const deniedReplay=await call(`/student/images/${image.body.id}/delete`,other,{confirm:true},deniedKey);
 assert.equal(deniedReplay.status,denied.status);assert.equal(deniedReplay.body.code,denied.body.code);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM private_image_delete_denials WHERE actor_user_id=$1 AND requested_image_id=$2',[other.id,image.body.id])).rows[0].n,1);
 await pool.query("UPDATE image_accounts SET billed_through=clock_timestamp()-interval '3000 seconds' WHERE user_id=$1",[owner.id]);
 const key=randomUUID();
 const [one,two]=await Promise.all([
  call(`/student/images/${image.body.id}/delete`,owner,{confirm:true},key),
  call(`/student/images/${image.body.id}/delete`,owner,{confirm:true},key),
  runtime.query('SELECT image_bill($1)',[owner.id])]);
 assert.equal(one.status,201,JSON.stringify(one.body));assert.deepEqual(two.body,one.body);
 assert.equal(one.body.status,'deleted');assert.equal(one.body.usedGiB,0);
 assert.deepEqual((await call(`/student/images/${image.body.id}/delete`,owner,{confirm:true},key)).body,one.body);
 assert.equal((await call(`/student/images/${randomUUID()}/delete`,owner,{confirm:true},key)).status,409);
 assert.equal((await call(`/student/images/${image.body.id}/delete`,owner,{confirm:false},key)).status,400);
 assert.equal((await call(`/student/images/${image.body.id}/delete`,owner,{confirm:true},randomUUID())).status,404);
 assert.equal((await call('/student/images/'+image.body.id,owner)).status,404);
 assert.equal((await call('/student/images',owner)).body.images.length,0);
 const tombstone=(await pool.query('SELECT deleted_at,snapshot FROM private_images WHERE id=$1',[image.body.id])).rows[0];
 assert.ok(tombstone.deleted_at);assert.deepEqual(tombstone.snapshot,image.body.snapshot);
 assert.equal((await pool.query("SELECT count(*)::int AS n FROM private_image_audit WHERE image_id=$1 AND event='deleted'",[image.body.id])).rows[0].n,1);
 const accounted=(await pool.query('SELECT used_gib,charged_minor,billed_through FROM image_accounts WHERE user_id=$1',[owner.id])).rows[0];
 assert.equal(accounted.used_gib,0);assert.ok(BigInt(accounted.charged_minor)>0n);
 await pool.query('SELECT image_bill_locked($1,clock_timestamp()+interval \'1 day\')',[owner.id]);
 assert.equal((await pool.query('SELECT charged_minor FROM image_accounts WHERE user_id=$1',[owner.id])).rows[0].charged_minor,accounted.charged_minor);
 const periods=(await pool.query('SELECT max(ends_at) AS last_end FROM image_billing_periods WHERE user_id=$1',[owner.id])).rows[0];
 assert.ok(periods.last_end<=tombstone.deleted_at);
 const oldInstance=await call('/student/rentals/'+derived.body.id,owner);
 assert.equal(oldInstance.status,200);assert.equal(oldInstance.body.sourceImageId,image.body.id);
 const quote=await call('/student/rentals/quote/s03?'+new URLSearchParams({...spec('none',2),mode:'none',templateVersionId:image.body.templateVersionId,imageId:image.body.id}),owner);
 assert.equal(quote.status,404);
});

test('管理员调额并发保存、超额展示和审计幂等',{timeout:60000},async()=>{
 const unused=await account('student');
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM image_accounts WHERE user_id=$1',[unused.id])).rows[0].n,0);
 const firstQuota=await call(`/admin/image-quotas/${unused.id}`,admin,{quotaGiB:7,reason:'新学生首次配置镜像额度'});
 assert.equal(firstQuota.status,201,JSON.stringify(firstQuota.body));
 assert.equal((await call('/student/images',unused)).body.account.quotaGiB,7);
 assert.equal((await call('/admin/image-quotas',admin)).body.accounts.find(a=>a.userId===unused.id).quotaGiB,7);
 const owner=await account('student');
 assert.equal((await call('/admin/wallet/grants',admin,{targetUserId:owner.id,amountMinor:'100000',reason:'调额测试'})).status,201);
 const order=await buy(owner,'none',undefined,2);assert.equal(order.status,201);
 const image=await call('/student/images',owner,{instanceId:order.body.instanceId,name:'额度存量镜像'});
 assert.equal(image.status,201);
 const key=randomUUID(),body={quotaGiB:1,reason:'管理员缩小学生镜像额度'};
 const held=await pool.connect();
 try {
  await held.query('BEGIN');await held.query('SELECT 1 FROM image_accounts WHERE user_id=$1 FOR UPDATE',[owner.id]);
  const changing=call(`/admin/image-quotas/${owner.id}`,admin,body,key);
  let quotaWaiting=false;
  for(let i=0;i<40;i++){
   quotaWaiting=(await pool.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE query LIKE 'SELECT image_quota_set(%' AND wait_event_type='Lock') AS waiting")).rows[0].waiting;
   if(quotaWaiting)break;
   await delay(25);
  }
  assert.equal(quotaWaiting,true);
  const saving=call('/student/images',owner,{instanceId:order.body.instanceId,name:'缩额竞争镜像'});
  await held.query('COMMIT');
  const changed=await changing;assert.equal(changed.status,201,JSON.stringify(changed.body));
  assert.equal(changed.body.overQuotaGiB,1);
  assert.equal((await saving).status,409);
  assert.deepEqual((await call(`/admin/image-quotas/${owner.id}`,admin,body,key)).body,changed.body);
  assert.equal((await call(`/admin/image-quotas/${owner.id}`,admin,{quotaGiB:3,reason:body.reason},key)).status,409);
 } finally {await held.query('ROLLBACK').catch(()=>undefined);held.release()}
 const library=await call('/student/images',owner);assert.equal(library.body.account.overQuotaGiB,1);
 assert.equal(library.body.images.length,1);
 assert.equal((await call('/admin/image-quotas',owner)).status,403);
 const adminList=await call('/admin/image-quotas',admin);
 assert.equal(adminList.status,200);assert.equal(adminList.body.accounts.find(a=>a.userId===owner.id).overQuotaGiB,1);
 const raised=await call(`/admin/image-quotas/${owner.id}`,admin,{quotaGiB:4,reason:'恢复实验镜像额度'});
 assert.equal(raised.status,201,JSON.stringify(raised.body));
 assert.equal((await call('/student/images',owner,{instanceId:order.body.instanceId,name:'调额后镜像'})).status,201);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM image_quota_changes WHERE target_user_id=$1',[owner.id])).rows[0].n,2);
});

test('删除与新保存及镜像来源购买并发时只保留有效来源',{timeout:60000},async()=>{
 const owner=await account('student');
 assert.equal((await call('/admin/wallet/grants',admin,{targetUserId:owner.id,amountMinor:'100000',reason:'镜像删除竞争测试'})).status,201);
 const source=await buy(owner,'none',undefined,2);assert.equal(source.status,201);
 const image=await call('/student/images',owner,{instanceId:source.body.instanceId,name:'并发删除来源'});assert.equal(image.status,201);
 const quote=await call('/student/rentals/quote/s03?'+new URLSearchParams({...spec('none',2),mode:'none',templateVersionId:image.body.templateVersionId,imageId:image.body.id}),owner);
 assert.equal(quote.status,200);
 const purchase={serverId:'s03',mode:'none',...spec('none',2),priceVersionId:quote.body.priceVersionId,templateVersionId:image.body.templateVersionId,imageId:image.body.id};
 const [deleted,saved,purchased]=await Promise.all([
  call(`/student/images/${image.body.id}/delete`,owner,{confirm:true}),
  call('/student/images',owner,{instanceId:source.body.instanceId,name:'并发保留来源'}),
  call('/student/rentals',owner,purchase)]);
 assert.equal(deleted.status,201,JSON.stringify(deleted.body));
 assert.equal(saved.status,201,JSON.stringify(saved.body));
 assert.ok([201,404,409].includes(purchased.status),JSON.stringify(purchased));
 const library=(await call('/student/images',owner)).body;
 assert.deepEqual(library.images.map(item=>item.id),[saved.body.id]);
 assert.equal(library.account.usedGiB,saved.body.sizeGiB);
 if(purchased.status===201){
  const derived=await call('/student/rentals/'+purchased.body.id,owner);
  assert.equal(derived.status,200);assert.equal(derived.body.sourceImageId,image.body.id);
 }
 assert.equal((await call('/student/rentals/quote/s03?'+new URLSearchParams({...spec('none',2),mode:'none',templateVersionId:image.body.templateVersionId,imageId:image.body.id}),owner)).status,404);
});

test('冻结仍可删除且正式门禁独立于内部开关',{timeout:60000},async()=>{
 const owner=await account('student');
 assert.equal((await call('/admin/wallet/grants',admin,{targetUserId:owner.id,amountMinor:'100000',reason:'冻结删除测试'})).status,201);
 const order=await buy(owner,'none',undefined,1);assert.equal(order.status,201);
 const image=await call('/student/images',owner,{instanceId:order.body.instanceId,name:'冻结待删除'});assert.equal(image.status,201);
 const before=(await pool.query('SELECT charged_minor FROM image_accounts WHERE user_id=$1',[owner.id])).rows[0].charged_minor;
 await pool.query("UPDATE image_accounts SET frozen_at=clock_timestamp()-interval '1000 seconds' WHERE user_id=$1",[owner.id]);
 const deleted=await call(`/student/images/${image.body.id}/delete`,owner,{confirm:true});
 assert.equal(deleted.status,201,JSON.stringify(deleted.body));assert.equal(deleted.body.chargedMinor,before);
 assert.equal((await call('/student/images',owner)).body.account.usedGiB,0);
 process.env.ENABLE_INTERNAL_IMAGES='false';process.env.ENABLE_INTERNAL_RENTAL='false';process.env.ENABLE_INTERNAL_DAILY_RENTAL='false';
 try {
  assert.equal((await call('/student/images',student,{instanceId:order.body.instanceId,name:'关闭写入'})).status,403);
  assert.equal((await call(`/student/images/${globalThis.savedImage.id}/delete`,student,{confirm:true})).status,403);
  process.env.ENABLE_PUBLIC_IMAGES='true';
  const open=(await call('/student/images',student)).body.account;assert.equal(open.writesOpen,true);
  const source=(await pool.query("SELECT id FROM rental_instances WHERE user_id=$1 AND data_state<>'cleaned' LIMIT 1",[student.id])).rows[0].id;
  assert.equal((await call('/student/images',student,{instanceId:source,name:'正式入口镜像'})).status,201);
  const publicImage=(await call('/student/images',student)).body.images.find(i=>i.name==='正式入口镜像');
  const templateQuote=await call('/student/rentals/quote/s03?'+new URLSearchParams({...spec('none',publicImage.sizeGiB),mode:'none',templateVersionId:publicImage.templateVersionId}),student);
  assert.equal(templateQuote.status,200);
  assert.equal((await call('/student/rentals',student,{serverId:'s03',mode:'none',...spec('none',publicImage.sizeGiB),priceVersionId:templateQuote.body.priceVersionId,templateVersionId:publicImage.templateVersionId})).status,403);
  assert.equal((await call('/student/rentals/'+order.body.id+'/runtime',owner,{runState:'stopped',runtimeVersion:'1'})).status,403);
  assert.equal((await call('/student/rentals/'+order.body.instanceId+'/restore',owner,{mode:'none',...spec('none',1),priceVersionId:templateQuote.body.priceVersionId,templateVersionId:publicImage.templateVersionId})).status,403);
  const imagePath='/student/rentals/quote/s03?'+new URLSearchParams({...spec('none',publicImage.sizeGiB),mode:'none',templateVersionId:publicImage.templateVersionId,imageId:publicImage.id});
  assert.equal((await call(imagePath,student)).status,403);
  process.env.ENABLE_PUBLIC_IMAGE_RENTAL='true';
  const quoted=await call(imagePath,student);
  assert.equal(quoted.status,200,JSON.stringify(quoted.body));
  const dayPurchase={serverId:'s03',mode:'day',days:1,...spec('day',publicImage.sizeGiB),priceVersionId:quoted.body.priceVersionId,templateVersionId:publicImage.templateVersionId,imageId:publicImage.id};
  assert.equal((await call('/student/rentals',student,dayPurchase)).status,403);
  assert.equal((await call(`/student/images/${publicImage.id}/delete`,student,{confirm:true})).status,201);
 } finally {process.env.ENABLE_PUBLIC_IMAGE_RENTAL='false';process.env.ENABLE_PUBLIC_IMAGES='false';process.env.ENABLE_INTERNAL_IMAGES='true';process.env.ENABLE_INTERNAL_RENTAL='true';process.env.ENABLE_INTERNAL_DAILY_RENTAL='true'}
});
