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

async function buy(account, serverId='s03') {
  const {body}=await quote(account,serverId);
  const result=await call(path,account,body);
  assert.equal(result.status,201,JSON.stringify(result.body));
  return result.body.id;
}
async function state(id) {
  const result=await pool.query(`SELECT r.status,r.starts_at,r.paid_through,r.accepted_end_at,r.ended_at,r.end_reason,
    r.posted_minor,i.run_state,i.data_state,i.retained_until,a.active,z.amount_minor AS reserved_minor,
    c.cpu_occupied,c.memory_gib_occupied,c.storage_gib_occupied,w.balance_minor,w.reserved_minor AS wallet_reserved
    FROM hourly_rentals r JOIN rental_instances i ON i.id=r.instance_id
    JOIN rental_allocations a ON a.rental_id=r.id JOIN rental_reservations z ON z.rental_id=r.id
    JOIN server_capacity c ON c.id=r.server_id JOIN wallet_accounts w ON w.user_id=r.user_id WHERE r.id=$1`,[id]);
  return result.rows[0];
}
async function assertEnded(id, reason) {
  const row=await state(id);
  assert.equal(row.status,'ended');assert.equal(row.end_reason,reason);
  assert.equal(row.run_state,'stopped');assert.equal(row.data_state,'retained');assert.equal(row.active,false);
  assert.equal(Number(row.reserved_minor),0);assert.ok(Number(row.balance_minor)>=0);
  assert.equal(row.retained_until-row.ended_at,15*86400_000);
  const ledger=await pool.query("SELECT coalesce(sum(amount_minor),0)::bigint AS charged FROM wallet_transactions WHERE rental_id=$1 AND kind='rental_charge'",[id]);
  assert.equal(BigInt(row.posted_minor),BigInt(ledger.rows[0].charged));
  return row;
}

test('确认关机后原键重试与重复结束保持一次结算及存储占用',async()=>{
  const student=await createAccount('student',100000);
  const id=await buy(student);
  const before=await state(id);
  const key=randomUUID();
  const first=await call(`${path}/${id}/end`,student,{reason:'shutdown'},key);
  assert.equal(first.status,201,JSON.stringify(first.body));assert.equal(first.body.status,'ended');
  const original=await assertEnded(id,'shutdown');
  const retry=await call(`${path}/${id}/end`,student,{reason:'shutdown'},key);
  assert.deepEqual(retry,first);
  const query=await call(`${path}/end-result?key=${key}`,student);
  assert.equal(query.status,200);assert.equal(query.body.status,'ended');
  const repeated=await call(`${path}/${id}/end`,student,{reason:'terminate'});
  assert.equal(repeated.status,201);assert.equal(repeated.body.status,'ended');
  const after=await assertEnded(id,'shutdown');
  assert.equal(after.ended_at.getTime(),original.ended_at.getTime());
  assert.equal(after.retained_until.getTime(),original.retained_until.getTime());
  assert.equal(after.posted_minor,original.posted_minor);
  assert.equal(after.storage_gib_occupied,original.storage_gib_occupied);
  assert.equal(after.cpu_occupied,before.cpu_occupied-1);
  assert.equal(after.memory_gib_occupied,before.memory_gib_occupied-1);
});

test('主动结束可用，跨账户无权结束或查询原键',async()=>{
  const owner=await createAccount('student',100000),other=await createAccount('student',100000);
  const id=await buy(owner);
  const key=randomUUID();
  const denied=await call(`${path}/${id}/end`,other,{reason:'terminate'},key);
  assert.equal(denied.status,403);
  assert.equal((await state(id)).status,'active');
  const end=await call(`${path}/${id}/end`,owner,{reason:'terminate'},key);
  assert.equal(end.status,201);await assertEnded(id,'terminate');
  const hidden=await call(`${path}/end-result?key=${key}`,other);
  assert.notEqual(hidden.status,200);
});

test('关机与 Worker 续保竞态只结束一次',async()=>{
  const student=await createAccount('student',100000);
  const id=await buy(student);
  await pool.query("UPDATE hourly_rentals SET paid_through=starts_at+interval '1 second' WHERE id=$1",[id]);
  await setTimeout(1100);
  const workerPool=new pg.Pool({connectionString:workerConnectionString});
  let end,worker;
  try{[end,worker]=await Promise.all([
    call(`${path}/${id}/end`,student,{reason:'shutdown'}),
    workerPool.query('SELECT rental_recover($1) AS result',[id]),
  ]);}finally{await workerPool.end();}
  assert.equal(end.status,201,JSON.stringify(end.body));
  assert.ok(['active','ended'].includes(worker.rows[0].result.status));
  const final=await assertEnded(id,'shutdown');
  const audits=await pool.query("SELECT count(*)::int AS n FROM rental_audit WHERE rental_id=$1 AND event='end'",[id]);
  assert.equal(audits.rows[0].n,1);assert.equal(final.storage_gib_occupied>=1,true);
});

test('短额余额结束在保障边界最终舍入一次，钱包非负',async()=>{
  await pool.query(`INSERT INTO catalog_price_versions(server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly)
    SELECT server_id,clock_timestamp(),gpu_hourly,gpu_daily,72,0,0 FROM catalog_price_versions WHERE server_id='s02' ORDER BY effective_at DESC LIMIT 1`);
  const student=await createAccount('student',2);
  const id=await buy(student,'s02');
  const initial=await state(id);
  await setTimeout(Math.ceil((initial.paid_through-initial.starts_at))+150);
  const {runRentalWorkerOnce}=await import('../apps/api/dist/worker/rental-worker.js');
  await runRentalWorkerOnce(workerConnectionString);
  const final=await assertEnded(id,'balance_insufficient');
  const notice=(await pool.query("SELECT target_at FROM notice_events WHERE object_id=$1 AND kind='balance_insufficient'",[id])).rows;
  assert.equal(notice.length,1);
  assert.equal(notice[0].target_at.getTime(),initial.paid_through.getTime());
  assert.equal(final.ended_at.getTime(),initial.paid_through.getTime());
  assert.equal(BigInt(final.posted_minor),2n);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM rental_audit WHERE rental_id=$1 AND event='end'",[id])).rows[0].n,1);
});

test('账务不可核时保全占用，恢复后按首次受理时刻结束',async()=>{
  const student=await createAccount('student',100000);
  const id=await buy(student);
  await pool.query('ALTER TABLE wallet_accounts DISABLE TRIGGER zz_reconciliation_complete');
 await pool.query('ALTER TABLE wallet_accounts DISABLE TRIGGER rental_reservation_account');
  await pool.query('UPDATE wallet_accounts SET reserved_minor=reserved_minor+1 WHERE user_id=$1',[student.id]);
  await pool.query('ALTER TABLE wallet_accounts ENABLE TRIGGER rental_reservation_account');
 await pool.query('ALTER TABLE wallet_accounts ENABLE TRIGGER zz_reconciliation_complete');
  const key=randomUUID();
  const accepted=await call(`${path}/${id}/end`,student,{reason:'shutdown'},key);
  assert.equal(accepted.status,201);assert.equal(accepted.body.status,'billing_pending');
  const pending=await state(id);
  assert.equal(pending.status,'billing_pending');assert.equal(pending.active,true);
  assert.equal(pending.run_state,'cpu_running');assert.equal(pending.retained_until,null);
  await pool.query('UPDATE wallet_accounts SET reserved_minor=reserved_minor-1 WHERE user_id=$1',[student.id]);
  const {runRentalWorkerOnce}=await import('../apps/api/dist/worker/rental-worker.js');
  const recovered=await runRentalWorkerOnce(workerConnectionString);
  assert.equal(recovered.find(row=>row.id===id)?.status,'ended');
  const final=await assertEnded(id,'shutdown');
  assert.equal(final.ended_at.getTime(),pending.accepted_end_at.getTime());
  assert.equal(final.retained_until.getTime(),pending.accepted_end_at.getTime()+15*86400_000);
  const result=await call(`${path}/end-result?key=${key}`,student);
  assert.equal(result.status,200);assert.equal(result.body.status,'ended');
  assert.equal(new Date(result.body.endedAt).getTime(),pending.accepted_end_at.getTime());
  const retry=await call(`${path}/${id}/end`,student,{reason:'shutdown'},key);
  assert.deepEqual(retry,accepted);
});

test('跨价格段的非整数秒费只在最终舍入一次',async()=>{
  const student=await createAccount('student',100000);
  const id=await buy(student,'s03');
  const start=(await state(id)).starts_at;
  await pool.query(`INSERT INTO catalog_price_versions(server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly)
    SELECT server_id,$1,gpu_hourly,gpu_daily,7.25,0.5,0.25 FROM catalog_price_versions
    WHERE server_id='s03' ORDER BY effective_at DESC LIMIT 1`,[new Date(start.getTime()+1000)]);
  await setTimeout(1400);
  const result=await call(`${path}/${id}/end`,student,{reason:'terminate'});
  assert.equal(result.status,201,JSON.stringify(result.body));
  const final=await assertEnded(id,'terminate');
  const computed=await pool.query('SELECT floor(rental_cost_units($1,$2)/360000000000+0.5)::bigint AS expected',[id,final.ended_at]);
  assert.equal(BigInt(final.posted_minor),BigInt(computed.rows[0].expected));
  assert.ok(final.ended_at.getTime()>start.getTime()+1000);
});
