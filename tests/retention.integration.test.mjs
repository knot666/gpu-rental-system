import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID, scrypt } from 'node:crypto';
import { promisify } from 'node:util';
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

let maintenance, pool, runtime, workerConnectionString, app, base, admin;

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
  workerConnectionString = url.href;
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

const path = '/student/rentals';
async function purchase(account, mode) {
  const spec={gpu:mode==='none'?0:1,cpu:1,memoryGiB:1,storageGiB:1};
  const query=new URLSearchParams({...spec,mode,...(mode==='day'?{days:1}:{})});
  const quoted=await call(path+'/quote/s03?'+query,account);
  assert.equal(quoted.status,200,JSON.stringify(quoted.body));
  const result=await call(path,account,{...spec,mode,...(mode==='day'?{days:1}:{}),serverId:'s03',
    priceVersionId:quoted.body.priceVersionId,templateVersionId:quoted.body.templateVersionId});
  assert.equal(result.status,201,JSON.stringify(result.body));
  return result.body.id;
}
async function snapshot(id) {
 const {rows}=await pool.query(`SELECT r.status,r.rental_mode,r.gpu,r.cpu,r.memory_gib,r.storage_gib,r.ended_at,
   r.accepted_end_at,i.run_state,i.data_state,i.retained_until,a.active,c.gpu_occupied,
   coalesce((SELECT occupied_gpu FROM student_gpu_usage WHERE user_id=r.user_id),0) AS occupied_gpu,
   c.cpu_occupied,c.memory_gib_occupied,c.storage_gib_occupied
   FROM hourly_rentals r JOIN rental_instances i ON i.id=r.instance_id
   JOIN rental_allocations a ON a.rental_id=r.id JOIN server_capacity c ON c.id=r.server_id
   WHERE r.id=$1`,[id]);
 return rows[0];
}
async function assertCapacity() {
 const {rows}=await pool.query(`SELECT c.gpu_occupied,b.gpu+coalesce(sum(a.gpu) FILTER(WHERE a.active),0)::int AS gpu,
 c.cpu_occupied,b.cpu+coalesce(sum(a.cpu) FILTER(WHERE a.active),0)::int AS cpu,
 c.memory_gib_occupied,b.memory_gib+coalesce(sum(a.memory_gib) FILTER(WHERE a.active),0)::int AS memory,
 c.storage_gib_occupied,b.storage_gib+coalesce(sum(a.storage_gib),0)::int AS storage
 FROM server_capacity c JOIN rental_capacity_baseline b ON b.server_id=c.id
 LEFT JOIN rental_allocations a ON a.server_id=c.id WHERE c.id='s03'
 GROUP BY c.id,b.gpu,b.cpu,b.memory_gib,b.storage_gib`);
 const x=rows[0];assert.equal(x.gpu_occupied,x.gpu);assert.equal(x.cpu_occupied,x.cpu);
 assert.equal(x.memory_gib_occupied,x.memory);assert.equal(x.storage_gib_occupied,x.storage);
}
async function rentalCharges(id) {
 const {rows:[row]}=await pool.query(`SELECT count(*)::int AS count,coalesce(sum(amount_minor),0)::bigint AS amount
   FROM wallet_transactions WHERE rental_id=$1`,[id]);
 return row;
}
test('三模式真实结束保留 15 天，释放计算资源与配额，存储计数提交后自洽且原键不延长',async()=>{
 const owner=await createAccount('student',1000000);
 const outsider=await createAccount('student',1000000);
 for(const mode of ['hour','day','none']){
  const id=await purchase(owner,mode),before=await snapshot(id),key=randomUUID();
  assert.equal(before.active,true);assert.equal(before.retained_until,null);
  const foreign=await call(path+'/'+id,outsider);
  assert.ok([403,404].includes(foreign.status));
  const foreignList=await call(path,outsider);
  assert.equal(foreignList.status,200);
  assert.ok(!JSON.stringify(foreignList.body).includes(id));
  const ended=await call(path+'/'+id+'/end',owner,{reason:'terminate'},key);
  assert.equal(ended.status,201,JSON.stringify(ended.body));assert.equal(ended.body.status,'ended');
  const afterEnd=await snapshot(id);
  assert.equal(afterEnd.status,'ended');assert.equal(afterEnd.run_state,'stopped');
  assert.equal(afterEnd.data_state,'retained');assert.equal(afterEnd.active,false);
  assert.equal(afterEnd.retained_until-afterEnd.ended_at,15*86400_000);
  assert.equal(afterEnd.gpu_occupied,before.gpu_occupied-before.gpu);
  assert.equal(afterEnd.occupied_gpu,before.occupied_gpu-before.gpu);
  assert.equal(afterEnd.cpu_occupied,before.cpu_occupied-before.cpu);
  assert.equal(afterEnd.memory_gib_occupied,before.memory_gib_occupied-before.memory_gib);
  assert.equal(afterEnd.storage_gib_occupied,before.storage_gib_occupied);
  await assertCapacity();
  const read=await call(path+'/'+id,owner);
  assert.equal(read.status,200);
  assert.equal(read.body.serverId,'s03');assert.ok(read.body.serverName);
  assert.equal(new Date(read.body.retainedUntil).getTime(),afterEnd.retained_until.getTime());
  const foreignEnded=await call(path+'/'+id,outsider);
  assert.ok([403,404].includes(foreignEnded.status));
  const outsiderAfterEnd=await call(path,outsider);
  assert.equal(outsiderAfterEnd.status,200);
  assert.ok(!JSON.stringify(outsiderAfterEnd.body).includes(id));
  const retry=await call(path+'/'+id+'/end',owner,{reason:'terminate'},key);
  assert.equal(retry.status,201);assert.equal(retry.body.id,id);assert.equal(retry.body.endedAt,ended.body.endedAt);
  const replay=await snapshot(id);assert.equal(replay.retained_until.getTime(),afterEnd.retained_until.getTime());
  const chargesBefore=await rentalCharges(id);
  const {runRentalWorkerOnce}=await import('../apps/api/dist/worker/rental-worker.js');
  await runRentalWorkerOnce(workerConnectionString);
  assert.deepEqual(await rentalCharges(id),chargesBefore);
  assert.equal((await snapshot(id)).storage_gib_occupied,afterEnd.storage_gib_occupied);
  const foreignResult=await call(path+'/end-result?key='+key,outsider);
  assert.ok([403,404].includes(foreignResult.status));
 }
});
test('日租关机与无卡切换不启动保留，权益及四维占用继续',async()=>{
 const owner=await createAccount('student',1000000),id=await purchase(owner,'day');
 const original=await snapshot(id);
 for(const [runState,version] of [['stopped','1'],['cpu_running','2']]){
  const response=await call(path+'/'+id+'/runtime',owner,{runState,runtimeVersion:version});
  assert.equal(response.status,201,JSON.stringify(response.body));
  const current=await snapshot(id);
  assert.equal(current.status,'active');assert.equal(current.run_state,runState);
  assert.equal(current.retained_until,null);assert.equal(current.active,true);
  assert.equal(current.occupied_gpu,original.occupied_gpu);
  for(const field of ['gpu_occupied','cpu_occupied','memory_gib_occupied','storage_gib_occupied'])
   assert.equal(current[field],original[field]);
  await assertCapacity();
 }
 const read=await call(path+'/'+id,owner);assert.equal(read.body.retainedUntil,null);
 await call(path+'/'+id+'/end',owner,{reason:'terminate'});
});
test('账务待核保全资源，恢复后按受理时刻设截止',async()=>{
 const owner=await createAccount('student',1000000),id=await purchase(owner,'none');
 const before=await snapshot(id);
 await pool.query('ALTER TABLE wallet_accounts DISABLE TRIGGER zz_reconciliation_complete');
 await pool.query('ALTER TABLE wallet_accounts DISABLE TRIGGER rental_reservation_account');
 await pool.query('UPDATE wallet_accounts SET reserved_minor=reserved_minor+1 WHERE user_id=$1',[owner.id]);
 await pool.query('ALTER TABLE wallet_accounts ENABLE TRIGGER rental_reservation_account');
 await pool.query('ALTER TABLE wallet_accounts ENABLE TRIGGER zz_reconciliation_complete');
 const key=randomUUID(),pending=await call(path+'/'+id+'/end',owner,{reason:'shutdown'},key);
 assert.equal(pending.status,201);assert.equal(pending.body.status,'billing_pending');
 const held=await snapshot(id);
 assert.equal(held.active,true);assert.equal(held.retained_until,null);
 for(const field of ['gpu_occupied','cpu_occupied','memory_gib_occupied','storage_gib_occupied'])
  assert.equal(held[field],before[field]);
 await pool.query('UPDATE wallet_accounts SET reserved_minor=reserved_minor-1 WHERE user_id=$1',[owner.id]);
 const {runRentalWorkerOnce}=await import('../apps/api/dist/worker/rental-worker.js');
 await runRentalWorkerOnce(workerConnectionString);
 const final=await snapshot(id);
 assert.equal(final.status,'ended');assert.equal(final.ended_at.getTime(),held.accepted_end_at.getTime());
 assert.equal(final.retained_until.getTime(),held.accepted_end_at.getTime()+15*86400_000);
 assert.deepEqual(await call(path+'/'+id+'/end',owner,{reason:'shutdown'},key),pending);
 await assertCapacity();
});
