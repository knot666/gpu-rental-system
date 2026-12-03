import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID, scrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { setTimeout } from 'node:timers/promises';
import { URLSearchParams } from 'node:url';
import { after, before, test } from 'node:test';
import pg from 'pg';

const source = process.env.TEST_DATABASE_URL;
if (!source) throw new Error('无卡测试需要隔离 PostgreSQL 18 TEST_DATABASE_URL');
const input = new URL(source);
assert.match(input.pathname, /^\/[a-z0-9_]+_test$/);
const dbName = 'gridline_cardless_' + randomBytes(6).toString('hex') + '_test';
const runtimeRole = 'gridline_cardless_' + randomBytes(6).toString('hex');
const workerRole = runtimeRole + '_worker';
const password = 'CardlessTest-' + randomBytes(16).toString('hex');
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
async function quote(account, serverId, spec = {gpu:0,cpu:1,memoryGiB:1,storageGiB:1}) {
  const query = new URLSearchParams({...spec,mode:'none'});
  const response = await call(path + '/quote/' + serverId + '?' + query, account);
  assert.equal(response.status,200,JSON.stringify(response.body));
  return { snapshot:response.body, body:{...spec,mode:'none',serverId,priceVersionId:response.body.priceVersionId,templateVersionId:response.body.templateVersionId} };
}

test('GPU 售罄仍可独立无卡成交，重放不重复占用',async()=>{
  const student=await createAccount('student',1000000);
  const {snapshot,body}=await quote(student,'s03');
  assert.equal(snapshot.mode,'none');
  const key=randomUUID();
  const first=await call(path,student,body,key);
  assert.equal(first.status,201,JSON.stringify(first.body));
  assert.equal(first.body.gpu,0);
  assert.equal(first.body.mode,'none');
  const again=await call(path,student,body,key);
  assert.deepEqual(again,first);
  const mismatch=await call(path,student,{...body,cpu:2},key);
  assert.equal(mismatch.status,409);
  const read=await call(path+'/'+first.body.id,student);
  assert.equal(read.body.mode,'none');
  assert.equal(read.body.runState,'cpu_running');
  assert.equal(read.body.dataState,'active_data');
  assert.equal(read.body.gpu,0);
  const rows=await pool.query('SELECT r.gpu,a.gpu,i.run_state,c.gpu_occupied FROM hourly_rentals r JOIN rental_allocations a ON a.rental_id=r.id JOIN rental_instances i ON i.id=r.instance_id JOIN server_capacity c ON c.id=r.server_id WHERE r.id=$1',[first.body.id]);
  assert.equal(rows.rows[0].gpu,0);
  assert.equal(rows.rows[0].run_state,'cpu_running');
  const usage=await pool.query('SELECT occupied_gpu FROM student_gpu_usage WHERE user_id=$1',[student.id]);
  assert.equal(usage.rows[0]?.occupied_gpu??0,0);
});

test('余额不足和基础容量不足均不留下订单',async()=>{
  const poor=await createAccount('student');
  const {body}=await quote(poor,'s03');
  const before=await pool.query('SELECT count(*)::int AS n FROM hourly_rentals WHERE user_id=$1',[poor.id]);
  const denied=await call(path,poor,body);
  assert.equal(denied.status,409);
  assert.match(JSON.stringify(denied.body),/余额/);
  const oversize=await call(path,poor,{...body,cpu:100000});
  assert.equal(oversize.status,409);
  assert.match(JSON.stringify(oversize.body),/CPU/);
  const after=await pool.query('SELECT count(*)::int AS n FROM hourly_rentals WHERE user_id=$1',[poor.id]);
  assert.equal(after.rows[0].n,before.rows[0].n);
});

test('个人 GPU 剩余额度为零仍可购买无卡',async()=>{
  const student=await createAccount('student',1000000);
  const gpuSpec={gpu:2,cpu:1,memoryGiB:1,storageGiB:1};
  const query=new URLSearchParams(gpuSpec);
  const gpuQuote=await call(path+'/quote/s03?'+query,student);
  assert.equal(gpuQuote.status,200);
  const gpuOrder=await call(path,student,{...gpuSpec,mode:'hour',serverId:'s03',priceVersionId:gpuQuote.body.priceVersionId,templateVersionId:gpuQuote.body.templateVersionId});
  assert.equal(gpuOrder.status,201,JSON.stringify(gpuOrder.body));
  const {snapshot,body}=await quote(student,'s03');
  assert.equal(snapshot.availableGpu,0);
  const cardless=await call(path,student,body);
  assert.equal(cardless.status,201,JSON.stringify(cardless.body));
  const usage=await pool.query('SELECT occupied_gpu FROM student_gpu_usage WHERE user_id=$1',[student.id]);
  assert.equal(usage.rows[0].occupied_gpu,2);
});

for(const [label,total,occupied] of [
  ['CPU','cpu_total','cpu_occupied'],
  ['内存','memory_gib_total','memory_gib_occupied'],
  ['存储','storage_gib_total','storage_gib_occupied'],
]) test(`100 个异键请求争最后一份${label}，仅一个订单成立`,async()=>{
  const student=await createAccount('student',1000000);
  const baseline=await pool.query(`SELECT ${total} FROM server_capacity WHERE id=$1`,['s03']);
  await pool.query(`UPDATE server_capacity SET ${total}=${occupied}+1 WHERE id=$1`,['s03']);
  try {
    const {body}=await quote(student,'s03');
    const results=await Promise.all(Array.from({length:100},()=>call(path,student,body)));
    assert.equal(results.filter(result=>result.status===201).length,1);
    assert.equal(results.filter(result=>result.status===409).length,99);
    const state=await pool.query(`SELECT ${total},${occupied} FROM server_capacity WHERE id=$1`,['s03']);
    assert.equal(state.rows[0][occupied],state.rows[0][total]);
    const orders=await pool.query('SELECT count(*)::int AS n FROM hourly_rentals WHERE user_id=$1',[student.id]);
    assert.equal(orders.rows[0].n,1);
    const ledgers=await pool.query('SELECT a.reserved_minor,coalesce(sum(z.amount_minor),0)::bigint AS held FROM wallet_accounts a LEFT JOIN rental_reservations z ON z.user_id=a.user_id WHERE a.user_id=$1 GROUP BY a.user_id',[student.id]);
    assert.equal(ledgers.rows[0].reserved_minor,ledgers.rows[0].held);
  } finally {
    await pool.query(`UPDATE server_capacity SET ${total}=$2 WHERE id=$1`,['s03',baseline.rows[0][total]]);
  }
});

test('无卡跨价格段实际入账，Worker 沿原订单连续续保并保全故障待核占用',async()=>{
  const student=await createAccount('student',1000000);
  const oldPrice=await pool.query(`INSERT INTO catalog_price_versions(server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly)
    SELECT server_id,clock_timestamp(),gpu_hourly,gpu_daily,36,0,0
    FROM catalog_price_versions WHERE server_id='s01' ORDER BY effective_at DESC LIMIT 1 RETURNING id`);
  const {body}=await quote(student,'s01');
  assert.equal(body.priceVersionId,String(oldPrice.rows[0].id));
  const nextPrice=await pool.query(`INSERT INTO catalog_price_versions(server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly)
    SELECT server_id,clock_timestamp()+interval '2 seconds',gpu_hourly,gpu_daily,72,0,0
    FROM catalog_price_versions WHERE server_id='s01' ORDER BY effective_at DESC LIMIT 1 RETURNING id,effective_at`);
  const first=await call(path,student,body);
  assert.equal(first.status,201,JSON.stringify(first.body));
  assert.equal(first.body.priceVersionId,String(oldPrice.rows[0].id));
  const order=await pool.query('SELECT starts_at,paid_through FROM hourly_rentals WHERE id=$1',[first.body.id]);
  const ending=new Date(order.rows[0].starts_at.getTime()+60000);
  const units=await pool.query('SELECT rental_cost_units($1,$2) AS units',[first.body.id,ending]);
  const expected=BigInt(Math.ceil(Number(units.rows[0].units)/360000000000));
  const held=await pool.query('SELECT amount_minor FROM rental_reservations WHERE rental_id=$1',[first.body.id]);
  assert.equal(BigInt(held.rows[0].amount_minor),expected);
  await setTimeout(2800);
  await pool.query("UPDATE hourly_rentals SET paid_through=clock_timestamp()+interval '10 seconds' WHERE id=$1",[first.body.id]);
  const {runRentalWorkerOnce}=await import('../apps/api/dist/worker/rental-worker.js');
  const advanced=await runRentalWorkerOnce(workerConnectionString);
  assert.equal(advanced.find(row=>row.id===first.body.id)?.status,'active');
  const current=await pool.query('SELECT status,paid_through,accounted_through,posted_minor FROM hourly_rentals WHERE id=$1',[first.body.id]);
  assert.equal(current.rows[0].status,'active');
  assert.ok(current.rows[0].paid_through>new Date(Date.now()+10000));
  const boundary=nextPrice.rows[0].effective_at.getTime();
  const start=order.rows[0].starts_at.getTime();
  const accounted=current.rows[0].accounted_through.getTime();
  assert.ok(start<boundary && boundary<accounted);
  const expectedPosted=Math.floor(((boundary-start)*36+(accounted-boundary)*72)*100/3600000+0.000001);
  const firstCharges=await pool.query("SELECT amount_minor FROM wallet_transactions WHERE rental_id=$1 AND kind='rental_charge' ORDER BY occurred_at,id",[first.body.id]);
  assert.equal(firstCharges.rowCount,1);
  assert.equal(BigInt(firstCharges.rows[0].amount_minor),BigInt(expectedPosted));
  assert.equal(BigInt(current.rows[0].posted_minor),BigInt(expectedPosted));
  assert.ok(expectedPosted>Math.floor((accounted-start)*36*100/3600000));
  const paidOnce=current.rows[0].paid_through;
  assert.equal((await runRentalWorkerOnce(workerConnectionString)).some(row=>row.id===first.body.id),false);
  assert.equal((await pool.query('SELECT paid_through FROM hourly_rentals WHERE id=$1',[first.body.id])).rows[0].paid_through.getTime(),paidOnce.getTime());
  await setTimeout(1200);
  await pool.query("UPDATE hourly_rentals SET paid_through=clock_timestamp()+interval '10 seconds' WHERE id=$1",[first.body.id]);
  assert.equal((await runRentalWorkerOnce(workerConnectionString)).find(row=>row.id===first.body.id)?.status,'active');
  const second=await pool.query('SELECT id,status,posted_minor,paid_through FROM hourly_rentals WHERE id=$1',[first.body.id]);
  assert.equal(second.rows[0].id,first.body.id);
  assert.equal(second.rows[0].status,'active');
  assert.ok(second.rows[0].paid_through>new Date(Date.now()+10000));
  assert.ok(BigInt(second.rows[0].posted_minor)>BigInt(current.rows[0].posted_minor));
  const twoCharges=await pool.query("SELECT coalesce(sum(amount_minor),0)::bigint AS total FROM wallet_transactions WHERE rental_id=$1 AND kind='rental_charge'",[first.body.id]);
  assert.equal(BigInt(twoCharges.rows[0].total),BigInt(second.rows[0].posted_minor));
  await pool.query("UPDATE hourly_rentals SET paid_through=clock_timestamp()+interval '10 seconds' WHERE id=$1",[first.body.id]);
  await pool.query("INSERT INTO rental_worker_claims(rental_id,lease_until,attempts) VALUES($1,clock_timestamp()+interval '30 seconds',1) ON CONFLICT(rental_id) DO UPDATE SET attempts=1,lease_until=excluded.lease_until",[first.body.id]);
  const pending=await pool.query('SELECT rental_mark_worker_failure($1,1,$2) AS marked',[first.body.id,'隔离测试注入账务故障']);
  assert.equal(pending.rows[0].marked,true);
  const protectedState=await pool.query('SELECT r.status,a.active,z.amount_minor FROM hourly_rentals r JOIN rental_allocations a ON a.rental_id=r.id JOIN rental_reservations z ON z.rental_id=r.id WHERE r.id=$1',[first.body.id]);
  assert.equal(protectedState.rows[0].status,'billing_pending');
  assert.equal(protectedState.rows[0].active,true);
  assert.ok(BigInt(protectedState.rows[0].amount_minor)>=0n);
  await pool.query("UPDATE rental_worker_claims SET lease_until='-infinity'::timestamptz WHERE rental_id=$1",[first.body.id]);
  assert.equal((await runRentalWorkerOnce(workerConnectionString)).find(row=>row.id===first.body.id)?.status,'active');
  const restored=await pool.query('SELECT status,posted_minor,paid_through FROM hourly_rentals WHERE id=$1',[first.body.id]);
  assert.equal(restored.rows[0].status,'active');
  assert.ok(restored.rows[0].paid_through>new Date(Date.now()+10000));
  const postedAfterRecovery=await pool.query("SELECT coalesce(sum(amount_minor),0)::bigint AS total FROM wallet_transactions WHERE rental_id=$1 AND kind='rental_charge'",[first.body.id]);
  assert.equal(BigInt(postedAfterRecovery.rows[0].total),BigInt(restored.rows[0].posted_minor));
  assert.equal((await runRentalWorkerOnce(workerConnectionString)).some(row=>row.id===first.body.id),false);
  const unchanged=await pool.query('SELECT posted_minor,paid_through FROM hourly_rentals WHERE id=$1',[first.body.id]);
  assert.deepEqual(unchanged.rows[0],{posted_minor:restored.rows[0].posted_minor,paid_through:restored.rows[0].paid_through});
});

test('停用或撤角色的无卡旧订单仍由受限 Worker 结算并释放计算资源',async()=>{
  await pool.query(`INSERT INTO catalog_price_versions(server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly)
    SELECT server_id,clock_timestamp(),gpu_hourly,gpu_daily,36,0,0
    FROM catalog_price_versions WHERE server_id='s02' ORDER BY effective_at DESC LIMIT 1`);
  const {runRentalWorkerOnce}=await import('../apps/api/dist/worker/rental-worker.js');
  for(const mode of ['disabled','role_removed']){
    const student=await createAccount('student',1);
    const {body}=await quote(student,'s02');
    const created=await call(path,student,body);
    assert.equal(created.status,201,JSON.stringify(created.body));
    const id=created.body.id;
    const before=await pool.query('SELECT cpu_occupied,memory_gib_occupied,storage_gib_occupied,gpu_occupied FROM server_capacity WHERE id=$1',['s02']);
    if(mode==='disabled') await pool.query('UPDATE auth_users SET disabled_at=clock_timestamp() WHERE id=$1',[student.id]);
    else await pool.query("DELETE FROM auth_user_roles WHERE user_id=$1 AND role='student'",[student.id]);
    await setTimeout(1200);
    if(mode==='role_removed'){
      await pool.query("INSERT INTO rental_worker_claims(rental_id,lease_until,attempts) VALUES($1,clock_timestamp()+interval '30 seconds',1) ON CONFLICT(rental_id) DO UPDATE SET attempts=1,lease_until=excluded.lease_until",[id]);
      const marked=await pool.query('SELECT rental_mark_worker_failure($1,1,$2) AS ok',[id,'隔离测试故障']);
      assert.equal(marked.rows[0].ok,true);
      await pool.query("UPDATE rental_worker_claims SET lease_until='-infinity'::timestamptz WHERE rental_id=$1",[id]);
    }
    const worker=await runRentalWorkerOnce(workerConnectionString);
    assert.equal(worker.find(row=>row.id===id)?.status,'ended',JSON.stringify(worker));
    assert.equal((await runRentalWorkerOnce(workerConnectionString)).some(row=>row.id===id),false);
    const state=await pool.query('SELECT r.status,r.end_reason,r.posted_minor,i.run_state,i.data_state,a.active,z.amount_minor FROM hourly_rentals r JOIN rental_instances i ON i.id=r.instance_id JOIN rental_allocations a ON a.rental_id=r.id JOIN rental_reservations z ON z.rental_id=r.id WHERE r.id=$1',[id]);
    assert.deepEqual({status:state.rows[0].status,reason:state.rows[0].end_reason,run:state.rows[0].run_state,data:state.rows[0].data_state,active:state.rows[0].active},
      {status:'ended',reason:'balance_insufficient',run:'stopped',data:'retained',active:false});
    assert.equal(BigInt(state.rows[0].amount_minor),0n);
    assert.equal(BigInt(state.rows[0].posted_minor),1n);
    const charges=await pool.query("SELECT count(*)::int AS n,coalesce(sum(amount_minor),0)::bigint AS total FROM wallet_transactions WHERE rental_id=$1 AND kind='rental_charge'",[id]);
    assert.equal(charges.rows[0].n,1);
    assert.equal(BigInt(charges.rows[0].total),1n);
    const after=await pool.query('SELECT cpu_occupied,memory_gib_occupied,storage_gib_occupied,gpu_occupied FROM server_capacity WHERE id=$1',['s02']);
    assert.equal(after.rows[0].cpu_occupied,before.rows[0].cpu_occupied-1);
    assert.equal(after.rows[0].memory_gib_occupied,before.rows[0].memory_gib_occupied-1);
    assert.equal(after.rows[0].storage_gib_occupied,before.rows[0].storage_gib_occupied);
    assert.equal(after.rows[0].gpu_occupied,before.rows[0].gpu_occupied);
  }
});

test('旧 GPU 权益超过降额后上限仍允许 GPU=0 新购',async()=>{
  const student=await createAccount('student',1000000);
  const request=randomUUID();
  await pool.query(`INSERT INTO quota_requests(id,user_id,extra_gpu,reason,status,created_at,decided_at,decided_by,decision_reason)
    VALUES($1,$2,1,'fixture','approved',clock_timestamp()-interval '1 minute',clock_timestamp()-interval '1 minute',$3,'fixture')`,[request,student.id,admin.id]);
  await pool.query("INSERT INTO quota_grants(request_id,user_id,extra_gpu,starts_at,expires_at) VALUES($1,$2,1,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '2 seconds')",[request,student.id]);
  const gpuSpec={gpu:3,cpu:1,memoryGiB:1,storageGiB:1};
  const gpuQuote=await call(path+'/quote/s01?'+new URLSearchParams(gpuSpec),student);
  assert.equal(gpuQuote.status,200);
  const booked=await call(path,student,{...gpuSpec,mode:'hour',serverId:'s01',priceVersionId:gpuQuote.body.priceVersionId,templateVersionId:gpuQuote.body.templateVersionId});
  assert.equal(booked.status,201,JSON.stringify(booked.body));
  await setTimeout(2200);
  const {snapshot,body}=await quote(student,'s01');
  assert.equal(snapshot.gpuLimit,2);
  assert.equal(snapshot.occupiedGpu,3);
  assert.equal(snapshot.availableGpu,0);
  const cardless=await call(path,student,body);
  assert.equal(cardless.status,201,JSON.stringify(cardless.body));
  assert.equal(cardless.body.gpu,0);
});

test('跨账户 100 请求争最后 CPU 容量，分配与钱包无半单',async()=>{
  const baseline=await pool.query("SELECT cpu_total FROM server_capacity WHERE id='s03'");
  await pool.query("UPDATE server_capacity SET cpu_total=cpu_occupied+1 WHERE id='s03'");
  try{
    const accounts=[];
    for(let index=0;index<10;index++) accounts.push(await createAccount('student',100000));
    const drafts=await Promise.all(accounts.map(account=>quote(account,'s03')));
    const results=await Promise.all(Array.from({length:100},(_,index)=>call(path,accounts[index%10],drafts[index%10].body)));
    assert.equal(results.filter(result=>result.status===201).length,1);
    assert.equal(results.filter(result=>result.status===409).length,99);
    const ids=accounts.map(account=>account.id);
    const orders=await pool.query('SELECT count(*)::int AS n FROM hourly_rentals WHERE user_id=ANY($1)',[ids]);
    const allocations=await pool.query('SELECT count(*)::int AS n FROM rental_allocations WHERE rental_id IN (SELECT id FROM hourly_rentals WHERE user_id=ANY($1))',[ids]);
    assert.equal(orders.rows[0].n,1);
    assert.equal(allocations.rows[0].n,1);
    const capacity=await pool.query("SELECT cpu_total,cpu_occupied FROM server_capacity WHERE id='s03'");
    assert.equal(capacity.rows[0].cpu_occupied,capacity.rows[0].cpu_total);
    const wallets=await pool.query(`SELECT count(*)::int AS n FROM wallet_accounts a WHERE a.user_id=ANY($1) AND a.reserved_minor<>
      (SELECT coalesce(sum(z.amount_minor),0) FROM rental_reservations z WHERE z.user_id=a.user_id)`,[ids]);
    assert.equal(wallets.rows[0].n,0);
  }finally{await pool.query("UPDATE server_capacity SET cpu_total=$1 WHERE id='s03'",[baseline.rows[0].cpu_total]);}
});

test('短额只保障整数秒，越界后只结算和释放一次，账本标明无卡',async()=>{
  const student=await createAccount('student',2);
  const {snapshot,body}=await quote(student,'s02');
  assert.ok(snapshot.estimatedPayableSeconds>=1 && snapshot.estimatedPayableSeconds<60);
  const bought=await call(path,student,body);
  assert.equal(bought.status,201,JSON.stringify(bought.body));
  const id=bought.body.id;
  const order=await pool.query('SELECT starts_at,paid_through FROM hourly_rentals WHERE id=$1',[id]);
  const seconds=(order.rows[0].paid_through-order.rows[0].starts_at)/1000;
  assert.ok(seconds>=1 && seconds<60);
  await setTimeout(Math.ceil(seconds*1000)+150);
  const {runRentalWorkerOnce}=await import('../apps/api/dist/worker/rental-worker.js');
  assert.equal((await runRentalWorkerOnce(workerConnectionString)).find(row=>row.id===id)?.status,'ended');
  assert.equal((await runRentalWorkerOnce(workerConnectionString)).some(row=>row.id===id),false);
  const ledger=await pool.query(`SELECT t.amount_minor,t.reason,a.reason AS audit_reason FROM wallet_transactions t
    JOIN wallet_audit a ON a.transaction_id=t.id WHERE t.rental_id=$1 AND t.kind='rental_charge'`,[id]);
  assert.equal(ledger.rowCount,1);
  assert.equal(BigInt(ledger.rows[0].amount_minor),2n);
  assert.equal(ledger.rows[0].reason,'独立无卡秒费');
  assert.equal(ledger.rows[0].audit_reason,'独立无卡秒费');
  const state=await pool.query('SELECT r.status,a.active,z.amount_minor FROM hourly_rentals r JOIN rental_allocations a ON a.rental_id=r.id JOIN rental_reservations z ON z.rental_id=r.id WHERE r.id=$1',[id]);
  assert.equal(state.rows[0].status,'ended');
  assert.equal(state.rows[0].active,false);
  assert.equal(BigInt(state.rows[0].amount_minor),0n);
});

test('余额虽为正但下一秒不可付时服务端原子拒绝',async()=>{
  await pool.query(`INSERT INTO catalog_price_versions(server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly)
    SELECT server_id,clock_timestamp(),gpu_hourly,gpu_daily,72,0,0 FROM catalog_price_versions WHERE server_id='s02' ORDER BY effective_at DESC LIMIT 1`);
  const student=await createAccount('student',1);
  const {snapshot,body}=await quote(student,'s02');
  assert.equal(snapshot.estimatedPayableSeconds,0);
  const bought=await call(path,student,body);
  assert.equal(bought.status,409);
  assert.match(JSON.stringify(bought.body),/下一秒/);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM hourly_rentals WHERE user_id=$1',[student.id])).rows[0].n,0);
});

test('真实无卡价格目标触发 24 小时预告与本人通知',async()=>{
  const student=await createAccount('student',100000);
  const {body}=await quote(student,'s03');
  const bought=await call(path,student,body);
  assert.equal(bought.status,201,JSON.stringify(bought.body));
  const target=await pool.query('SELECT rental_kind FROM catalog_active_price_targets WHERE rental_id=$1',[bought.body.id]);
  assert.equal(target.rows[0].rental_kind,'no_card');
  const current=(await call('/admin/catalog/servers',admin)).body.servers.find(server=>server.id==='s03');
  const price={effectiveAt:new Date(Date.now()+23*3600_000).toISOString(),gpuHourly:'9',gpuDaily:'100',cpuHourly:'1',memoryGiBHourly:'1',storageGiBHourly:'1'};
  const command={reason:'无卡价格通知验收',gpuModel:current.gpuModel,onSale:current.onSale,gpuTotal:current.gpu.total,
    cpuTotal:current.cpu.total,memoryGiBTotal:current.memoryGiB.total,storageGiBTotal:current.storageGiB.total,
    dailyRentalMaxDays:current.dailyRentalMaxDays,expectedRevision:current.configRevision,price};
  const endpoint='/admin/catalog/servers/s03/commands';
  const tooSoon=await call(endpoint,admin,command);
  assert.equal(tooSoon.status,422);
  command.price.effectiveAt=new Date(Date.now()+25*3600_000).toISOString();
  const accepted=await call(endpoint,admin,command);
  assert.equal(accepted.status,201,JSON.stringify(accepted.body));
  assert.ok(accepted.body.affectedUsers>=1);
  const notices=await pool.query('SELECT count(*)::int AS n FROM catalog_notices WHERE user_id=$1 AND price_version_id=$2',[student.id,accepted.body.price.versionId]);
  assert.equal(notices.rows[0].n,1);
});

test('发布新版后旧版仍可用于无卡选配',async()=>{
  const student=await createAccount('student',100000);
  const {body}=await quote(student,'s03');
  await pool.query(`INSERT INTO rental_template_versions(code,version,title)
    SELECT 'gridline-ubuntu',max(version)+1,'Ubuntu next' FROM rental_template_versions WHERE code='gridline-ubuntu'`);
  const current=await quote(student,'s03');
  assert.notEqual(current.body.templateVersionId,body.templateVersionId);
  assert.equal((await pool.query('SELECT version FROM rental_template_versions WHERE id=$1',[body.templateVersionId])).rows[0].version,1);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM hourly_rentals WHERE user_id=$1',[student.id])).rows[0].n,0);
});
