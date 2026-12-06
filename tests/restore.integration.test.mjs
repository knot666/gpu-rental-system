import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID, scrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { URLSearchParams } from 'node:url';
import { after, before, test } from 'node:test';
import pg from 'pg';

const source = process.env.TEST_DATABASE_URL;
if (!source) throw new Error('无卡测试需要隔离 PostgreSQL 18 TEST_DATABASE_URL');
const input = new URL(source);
assert.match(input.pathname, /^\/[a-z0-9_]+_test$/);
const dbName = 'gridline_retention_' + randomBytes(6).toString('hex') + '_test';
const runtimeRole = 'gridline_retention_' + randomBytes(6).toString('hex');
const workerRole = runtimeRole + '_worker';
const password = 'RetentionTest-' + randomBytes(16).toString('hex');
const origin = 'http://localhost:5173';
const hashPassword = promisify(scrypt);

let maintenance, pool, runtime, app, base, admin;

async function login(email) {
  const csrf = await fetch(base + '/api/v1/auth/csrf');
  const response = await fetch(base + '/api/v1/auth/login', {
    method: 'POST',
    headers: {
      Cookie: csrf.headers.getSetCookie()[0].split(';')[0], Origin: origin,
      'X-CSRF-Token': (await csrf.json()).csrfToken, 'Content-Type': 'application/json',
    },
    body: JSON.stringify({ email, password }),
  });
  const identity = await response.json();
  assert.equal(response.status, 201, JSON.stringify(identity));
  return { csrf: identity.csrfToken, cookie: response.headers.getSetCookie()[0].split(';')[0] };
}

async function call(path, account, body, key = randomUUID()) {
  const response = await fetch(base + '/api/v1' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Cookie: account.cookie, Origin: origin, 'X-CSRF-Token': account.csrf,
      'Content-Type': 'application/json', 'Idempotency-Key': key,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

async function createAccount(role, balance = 0) {
  const id = randomUUID(), email = randomUUID() + '@example.test', salt = randomBytes(32);
  const digest = await hashPassword(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const encoded = ['scrypt', 16384, 8, 1, salt.toString('base64'), digest.toString('base64')].join('$');
  await pool.query('INSERT INTO auth_users(id,email,password_hash) VALUES($1,$2,$3)', [id, email, encoded]);
  await pool.query('INSERT INTO auth_user_roles(user_id,role) VALUES($1,$2)', [id, role]);
  const session = await login(email);
  if (balance > 0) {
    const grant = await call('/admin/wallet/grants', admin, {
      targetUserId: id, amountMinor: String(balance), reason: '无卡专用隔离测试',
    });
    assert.equal(grant.status, 201, JSON.stringify(grant.body));
  }
  return { id, email, ...session };
}

before(async () => {
  const url = new URL(source);
  url.pathname = '/postgres';
  maintenance = new pg.Client({ connectionString: url.href });
  await maintenance.connect();
  await maintenance.query('CREATE DATABASE ' + dbName);
  url.pathname = '/' + dbName;
  pool = new pg.Pool({ connectionString: url.href });
  execFileSync(process.execPath, ['scripts/migrate.mjs'], { env: { ...process.env, MIGRATION_DATABASE_URL: url.href } });
  const secret = randomBytes(32).toString('hex');
  await pool.query("CREATE ROLE " + runtimeRole + " LOGIN PASSWORD '" + secret + "'");
  await pool.query('GRANT gridline_runtime TO ' + runtimeRole);
  await pool.query("CREATE ROLE " + workerRole + " LOGIN PASSWORD '" + secret + "'");
  await pool.query('GRANT gridline_rental_worker TO ' + workerRole);
  url.username = workerRole;
  url.password = secret;
  url.username = runtimeRole;
  url.password = secret;
  runtime = new pg.Pool({ connectionString: url.href });
  process.env.DATABASE_URL = url.href;
  process.env.APP_ORIGIN = origin;
  process.env.SESSION_SECRET = randomBytes(48).toString('hex');
  process.env.ENABLE_INTERNAL_RENTAL = 'true';
  process.env.ENABLE_INTERNAL_DAILY_RENTAL = 'true';
  const { start } = await import('../apps/api/dist/main.js');
  app = await start(0);
  base = await app.getUrl();
  admin = await createAccount('admin');
});

const rentalPath='/student/rentals';
async function buy(account,mode,storage=2,server='s03'){
 const spec={mode,gpu:mode==='none'?0:1,cpu:1,memoryGiB:1,storageGiB:storage,...(mode==='day'?{days:1}:{})};
 const q=await call(`${rentalPath}/quote/${server}?${new URLSearchParams(spec)}`,account);
 assert.equal(q.status,200,JSON.stringify(q.body));
 const p=await call(rentalPath,account,{...spec,serverId:server,priceVersionId:q.body.priceVersionId,templateVersionId:q.body.templateVersionId});
 assert.equal(p.status,201,JSON.stringify(p.body));
 return p.body;
}
async function retained(account,mode,storage=2){
 const original=await buy(account,mode,storage);
 const end=await call(`${rentalPath}/${original.id}/end`,account,{reason:mode==='day'?'terminate':'shutdown'});
 assert.equal(end.status,201,JSON.stringify(end.body));
 const {rows:[state]}=await pool.query('SELECT data_state,retained_until FROM rental_instances WHERE id=$1',[original.instanceId]);
 assert.equal(state.data_state,'retained');
 return {...original,until:state.retained_until};
}
async function terms(account,instanceId,mode,storage=2){
 const spec={mode,gpu:mode==='none'?0:1,cpu:1,memoryGiB:1,storageGiB:storage,...(mode==='day'?{days:1}:{})};
 const q=await call(`${rentalPath}/restore-quote/${instanceId}?${new URLSearchParams(spec)}`,account);
 assert.equal(q.status,200,JSON.stringify(q.body));
 return {...spec,priceVersionId:q.body.priceVersionId,templateVersionId:q.body.templateVersionId};
}
async function restore(account,instanceId,body,key=randomUUID()){
 return call(`${rentalPath}/${instanceId}/restore`,account,body,key);
}
test('三模式恢复共用原实例，新旧订单、存储持有者、容量和钱包自洽',async()=>{
 for(const mode of ['hour','day','none']){
  const owner=await createAccount('student',1000000);
  const original=await retained(owner,mode);
  const body=await terms(owner,original.instanceId,mode,3);
  const before=(await pool.query('SELECT storage_gib_occupied FROM server_capacity WHERE id=$1',['s03'])).rows[0].storage_gib_occupied;
  const key=randomUUID();
  const result=await restore(owner,original.instanceId,body,key);
  assert.equal(result.status,201,JSON.stringify(result.body));
  assert.equal(result.body.instanceId,original.instanceId);
  assert.notEqual(result.body.id,original.id);
  assert.equal(result.body.restored,true);
  const restoreAudit=await pool.query("SELECT detail FROM rental_audit WHERE rental_id=$1 AND event='restore'",[result.body.id]);
  assert.equal(restoreAudit.rowCount,1);
  assert.equal(restoreAudit.rows[0].detail.instanceId,original.instanceId);
  const retry=await restore(owner,original.instanceId,body,key);
  assert.equal(retry.status,201,JSON.stringify(retry.body));
  assert.deepEqual(retry.body,result.body);
  const lookup=await call(`${rentalPath}/restore-result?key=${key}`,owner);
  assert.equal(lookup.status,200);assert.equal(lookup.body.id,result.body.id);
  const rows=(await pool.query('SELECT r.id,r.status,a.storage_holder,a.storage_gib,i.data_state,i.retained_until FROM hourly_rentals r JOIN rental_allocations a ON a.rental_id=r.id JOIN rental_instances i ON i.id=r.instance_id WHERE r.instance_id=$1 ORDER BY r.starts_at',[original.instanceId])).rows;
  assert.equal(rows.length,2);assert.equal(rows[0].status,'ended');assert.equal(rows[0].storage_gib,2);assert.equal(rows[0].storage_holder,false);
  assert.equal(rows[1].status,'active');assert.equal(rows[1].storage_gib,3);assert.equal(rows[1].storage_holder,true);
  assert.equal(rows[1].data_state,'active_data');assert.equal(rows[1].retained_until,null);
  const after=(await pool.query('SELECT storage_gib_occupied FROM server_capacity WHERE id=$1',['s03'])).rows[0].storage_gib_occupied;
  assert.equal(after-before,1);
  const charged=(await pool.query('SELECT count(*)::int AS n FROM wallet_transactions WHERE rental_id=$1',[result.body.id])).rows[0].n;
  assert.equal(charged,mode==='day'?1:0);
  const endNew=await call(`${rentalPath}/${result.body.id}/end`,owner,{reason:mode==='day'?'terminate':'shutdown'});
  assert.equal(endNew.status,201,JSON.stringify(endNew.body));
 }
});
test('不足存储、越权、过期、不同请求同键和并发恢复均不产生第二单',async()=>{
 const owner=await createAccount('student',1000000),other=await createAccount('student',1000000);
 const old=await retained(owner,'hour',2);
 const forbidden=await call(`${rentalPath}/restore-quote/${old.instanceId}?mode=hour&gpu=1&cpu=1&memoryGiB=1&storageGiB=2`,other);
 assert.equal(forbidden.status,404);
 const low=await call(`${rentalPath}/restore-quote/${old.instanceId}?mode=hour&gpu=1&cpu=1&memoryGiB=1&storageGiB=1`,owner);
 assert.equal(low.status,409);assert.match(low.body.message,/存储/);
 const body=await terms(owner,old.instanceId,'hour');
 const rejected=await restore(other,old.instanceId,body);assert.equal(rejected.status,404);
 const key=randomUUID();const [first,second]=await Promise.all([restore(owner,old.instanceId,body,key),restore(owner,old.instanceId,body,key)]);
 assert.equal(first.status,201,JSON.stringify(first.body));assert.deepEqual(first.body,second.body);
 const hiddenResult=await call(`${rentalPath}/restore-result?key=${key}`,other);assert.equal(hiddenResult.status,404);
 const conflict=await restore(owner,old.instanceId,{...body,cpu:2},key);assert.equal(conflict.status,409);
 const again=await restore(owner,old.instanceId,body,randomUUID());assert.equal(again.status,409);
 const count=(await pool.query('SELECT count(*)::int AS n FROM hourly_rentals WHERE instance_id=$1',[old.instanceId])).rows[0].n;assert.equal(count,2);
 const expired=await retained(owner,'none');
 await pool.query("UPDATE rental_instances SET retained_until=clock_timestamp()-interval '1 second' WHERE id=$1",[expired.instanceId]);
 const before=(await pool.query('SELECT retained_until,data_state FROM rental_instances WHERE id=$1',[expired.instanceId])).rows[0];
 const expiredResult=await restore(owner,expired.instanceId,{...body,mode:'none',gpu:0},randomUUID());assert.equal(expiredResult.status,409);
 const after=(await pool.query('SELECT retained_until,data_state FROM rental_instances WHERE id=$1',[expired.instanceId])).rows[0];assert.deepEqual(after,before);
});
test('不同键同时恢复至多一单，旧单费用、预留与账本快照不变',async()=>{
 const owner=await createAccount('student',1000000);
 const old=await retained(owner,'day');
 const body=await terms(owner,old.instanceId,'hour');
 const history=async()=>(await pool.query(`SELECT r.status,r.posted_minor,r.refunded_minor,r.prepaid_minor,z.amount_minor AS reserved_minor,
   (SELECT coalesce(jsonb_agg(jsonb_build_object('id',t.id,'kind',t.kind,'amount',t.amount_minor,'at',t.occurred_at) ORDER BY t.occurred_at,t.id),'[]'::jsonb)
    FROM wallet_transactions t WHERE t.rental_id=r.id) AS transactions
   FROM hourly_rentals r JOIN rental_reservations z ON z.rental_id=r.id WHERE r.id=$1`,[old.id])).rows[0];
 const before=await history();
 const [a,b]=await Promise.all([restore(owner,old.instanceId,body,randomUUID()),restore(owner,old.instanceId,body,randomUUID())]);
 assert.deepEqual([a.status,b.status].sort(),[201,409]);
 assert.match((a.status===409?a:b).body.message,/已恢复|保留态/);
 assert.deepEqual(await history(),before);
 const created=(await pool.query('SELECT count(*)::int AS n FROM hourly_rentals WHERE instance_id=$1',[old.instanceId])).rows[0].n;
 assert.equal(created,2);
 const holders=(await pool.query('SELECT count(*)::int AS n FROM rental_allocations WHERE instance_id=$1 AND storage_holder',[old.instanceId])).rows[0].n;
 assert.equal(holders,1);
 const winner=a.status===201?a:b;
 const ended=await call(`${rentalPath}/${winner.body.id}/end`,owner,{reason:'shutdown'});
 assert.equal(ended.status,201,JSON.stringify(ended.body));
});
test('锁等待跨过数据库截止，停售与 CPU 容量变化均整笔拒绝',async()=>{
 const owner=await createAccount('student',1000000);
 const old=await retained(owner,'none');
 const body=await terms(owner,old.instanceId,'none');
 const baseline=(await pool.query('SELECT cpu_total,storage_gib_total,storage_gib_occupied FROM server_capacity WHERE id=$1',['s03'])).rows[0];
 const lock=await pool.connect();
 try{
  await pool.query("UPDATE rental_instances SET retained_until=clock_timestamp()+interval '1 second' WHERE id=$1",[old.instanceId]);
  await lock.query('BEGIN');await lock.query("SELECT id FROM server_capacity WHERE id='s03' FOR UPDATE");
  const pending=restore(owner,old.instanceId,body);
  await delay(1300);
  await lock.query('COMMIT');
  const late=await pending;assert.equal(late.status,409,JSON.stringify(late.body));assert.match(late.body.message,/截止/);
  const state=(await pool.query('SELECT data_state,retained_until FROM rental_instances WHERE id=$1',[old.instanceId])).rows[0];
  assert.equal(state.data_state,'retained');assert.ok(new Date(state.retained_until)<=new Date());
 } finally {await lock.query('ROLLBACK').catch(()=>{});lock.release();}
 const fresh=await retained(owner,'none');const request=await terms(owner,fresh.instanceId,'none');
 await pool.query("UPDATE server_capacity SET on_sale=false WHERE id='s03'");
 const off=await restore(owner,fresh.instanceId,request);assert.equal(off.status,409);assert.match(off.body.message,/停售/);
 await pool.query("UPDATE server_capacity SET on_sale=true,cpu_total=cpu_occupied WHERE id='s03'");
 const full=await restore(owner,fresh.instanceId,request);assert.equal(full.status,409);assert.match(full.body.message,/CPU/);
 await pool.query("UPDATE server_capacity SET cpu_total=$1 WHERE id='s03'",[baseline.cpu_total]);
  await pool.query("UPDATE server_capacity SET storage_gib_total=storage_gib_occupied WHERE id='s03'");
  const noDelta=await restore(owner,fresh.instanceId,{...request,storageGiB:3});assert.equal(noDelta.status,409);assert.match(noDelta.body.message,/存储容量/);
  await pool.query("UPDATE server_capacity SET storage_gib_total=$1 WHERE id='s03'",[baseline.storage_gib_total]);
 const actual=(await pool.query("SELECT storage_gib_occupied FROM server_capacity WHERE id='s03'")).rows[0].storage_gib_occupied;
 assert.equal(actual,baseline.storage_gib_occupied+2);
});
test('全日预扣余额和成交价格按提交时重验',async()=>{
 const owner=await createAccount('student',1000);
 const old=await retained(owner,'hour');
 const day=await terms(owner,old.instanceId,'day');
 const balance=(await pool.query('SELECT balance_minor,reserved_minor FROM wallet_accounts WHERE user_id=$1',[owner.id])).rows[0];
 const short=await restore(owner,old.instanceId,day);assert.equal(short.status,409);assert.match(short.body.message,/余额/);
 const after=(await pool.query('SELECT balance_minor,reserved_minor FROM wallet_accounts WHERE user_id=$1',[owner.id])).rows[0];assert.deepEqual(after,balance);
 const hourly=await terms(owner,old.instanceId,'hour');
 await pool.query(`INSERT INTO catalog_price_versions(server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly)
 SELECT server_id,clock_timestamp(),gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly
 FROM catalog_price_versions WHERE id=$1`,[hourly.priceVersionId]);
 const stale=await restore(owner,old.instanceId,hourly);assert.equal(stale.status,409);assert.match(stale.body.message,/价格/);
 const state=(await pool.query('SELECT data_state FROM rental_instances WHERE id=$1',[old.instanceId])).rows[0];assert.equal(state.data_state,'retained');
});
test('GPU 配额、GPU 与内存容量以及原环境模板按恢复提交时重验',async()=>{
 const owner=await createAccount('student',1000000);
 const old=await retained(owner,'none');
 const body=await terms(owner,old.instanceId,'hour');
 const before=(await pool.query('SELECT balance_minor,reserved_minor FROM wallet_accounts WHERE user_id=$1',[owner.id])).rows[0];
 const cap=(await pool.query("SELECT gpu_total,memory_gib_total FROM server_capacity WHERE id='s03'")).rows[0];
 try{
  await pool.query("UPDATE server_capacity SET gpu_total=gpu_occupied WHERE id='s03'");
  const noGpu=await restore(owner,old.instanceId,body);assert.equal(noGpu.status,409);assert.match(noGpu.body.message,/GPU 容量/);
  await pool.query("UPDATE server_capacity SET gpu_total=$1,memory_gib_total=memory_gib_occupied WHERE id='s03'",[cap.gpu_total]);
  const noMemory=await restore(owner,old.instanceId,body);assert.equal(noMemory.status,409);assert.match(noMemory.body.message,/内存容量/);
 } finally {
  await pool.query("UPDATE server_capacity SET gpu_total=$1,memory_gib_total=$2 WHERE id='s03'",[cap.gpu_total,cap.memory_gib_total]);
 }
 const changedTemplate=(await pool.query("INSERT INTO rental_template_versions(code,version,title) VALUES('restore-other',1,'不同环境') RETURNING id")).rows[0].id;
 const wrongTemplate=await restore(owner,old.instanceId,{...body,templateVersionId:String(changedTemplate)});
 assert.equal(wrongTemplate.status,409);assert.match(wrongTemplate.body.message,/环境模板/);
 assert.deepEqual((await pool.query('SELECT balance_minor,reserved_minor FROM wallet_accounts WHERE user_id=$1',[owner.id])).rows[0],before);
 await buy(owner,'hour',2,'s01');await buy(owner,'hour',2,'s01');
 const beforeQuota=(await pool.query('SELECT balance_minor,reserved_minor FROM wallet_accounts WHERE user_id=$1',[owner.id])).rows[0];
 const quota=await restore(owner,old.instanceId,body);assert.equal(quota.status,409);assert.match(quota.body.message,/GPU 配额/);
 const state=(await pool.query('SELECT data_state,retained_until FROM rental_instances WHERE id=$1',[old.instanceId])).rows[0];
 assert.equal(state.data_state,'retained');assert.deepEqual(state.retained_until,old.until);
 const after=(await pool.query('SELECT balance_minor,reserved_minor FROM wallet_accounts WHERE user_id=$1',[owner.id])).rows[0];
 assert.deepEqual(after,beforeQuota);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM hourly_rentals WHERE instance_id=$1',[old.instanceId])).rows[0].n,1);
});

after(async () => {
  await app?.close();
  await runtime?.end();
  await pool?.end();
  if (maintenance) {
    await maintenance.query('DROP DATABASE IF EXISTS ' + dbName + ' WITH (FORCE)');
    await maintenance.query('DROP ROLE IF EXISTS ' + runtimeRole + ', ' + workerRole);
    await maintenance.end();
  }
});
