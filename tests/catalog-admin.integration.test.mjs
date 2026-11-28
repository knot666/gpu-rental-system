import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID, scrypt as scryptCallback } from 'node:crypto';
import pg from 'pg';
import { setTimeout } from 'node:timers/promises';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) throw new Error('管理员资源池集成测试要求独立 PostgreSQL 18 TEST_DATABASE_URL');
process.env.APP_ORIGIN = 'http://localhost:5173';
process.env.SESSION_SECRET = 'catalog-integration-secret-'.repeat(3);
const password = 'TestPassword-2026!';
let pool, runtime, worker, maintenance, isolatedUrl, isolatedName, app, base, role, workerRole, admin, student, other, adminCookie, studentCookie, otherCookie;
async function seed(name) {
  const id = randomUUID(), email = `catalog.admin.${name}.${randomBytes(4).toString('hex')}@example.test`, salt = randomBytes(32);
  const derived = await new Promise((resolve, reject) => scryptCallback(password,salt,64,{ N: 16384,r: 8,p: 1,maxmem: 64*1024*1024 },(err,value) => err ? reject(err) : resolve(value)));
  await pool.query('INSERT INTO auth_users(id,email,password_hash) VALUES ($1,$2,$3)',[id,email,`scrypt$16384$8$1$${salt.toString('base64')}$${derived.toString('base64')}`]);
  await pool.query('INSERT INTO auth_user_roles(user_id,role) VALUES ($1,$2)',[id,name]);
  return { id,email };
}
async function login(user) {
  const start = await fetch(`${base}/api/v1/auth/csrf`), json = await start.json();
  const cookie = start.headers.getSetCookie()[0].split(';')[0];
  const response = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { Cookie: cookie,Origin: process.env.APP_ORIGIN,
    'X-CSRF-Token': json.csrfToken,'Content-Type': 'application/json' }, body: JSON.stringify({ email: user.email,password }) });
  assert.equal(response.status,201);
  return { cookie: response.headers.getSetCookie()[0].split(';')[0], csrf: (await response.json()).csrfToken };
}
async function call(path, identity, body, key = randomUUID()) {
  const response = await fetch(`${base}/api/v1${path}`, { method: body ? 'POST' : 'GET', headers: identity ? {
    Cookie: identity.cookie, ...(body ? { Origin: process.env.APP_ORIGIN,'X-CSRF-Token': identity.csrf,
      'Idempotency-Key': key,'Content-Type': 'application/json' } : {}) } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: response.status,data: await response.json() };
}
const command = (server, changes = {}) => ({ reason: `调整测试资源 ${randomUUID()}`,gpuModel: server.gpuModel,onSale: server.onSale,
  gpuTotal: server.gpu.total,cpuTotal: server.cpu.total,memoryGiBTotal: server.memoryGiB.total,
  storageGiBTotal: server.storageGiB.total,dailyRentalMaxDays: server.dailyRentalMaxDays,expectedRevision: server.configRevision,...changes });
async function s01() { return (await call('/admin/catalog/servers',adminCookie)).data.servers.find(s => s.id === 's01'); }
const path = '/admin/catalog/servers/s01/commands';
before(async () => {
  const input = new URL(databaseUrl);
  assert.match(input.pathname,/^\/[a-z0-9_]+_test$/);
  isolatedName = `gridline_catalog_admin_${randomBytes(6).toString('hex')}_test`;
  assert.match(isolatedName,/^[a-z][a-z0-9_]*_test$/);
  const maintenanceUrl = new URL(databaseUrl); maintenanceUrl.pathname = '/postgres';
  maintenance = new pg.Client({ connectionString: maintenanceUrl.toString() });
  await maintenance.connect();
  await maintenance.query(`CREATE DATABASE ${isolatedName}`);
  input.pathname = `/${isolatedName}`; isolatedUrl = input.toString();
  console.log(`catalog-admin isolated database created: ${isolatedName}`);
  pool = new pg.Pool({ connectionString: isolatedUrl });
  // 真正从已有 007/008 库升级；迁移器重跑只留下一个 009 记录。
  await pool.query('CREATE TABLE schema_migrations (name text PRIMARY KEY,applied_at timestamptz NOT NULL DEFAULT clock_timestamp())');
  for (const name of readdirSync('db/migrations').filter(name => name.endsWith('.sql') && name < '009_catalog_admin_hardening.sql').sort()) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN'); await client.query(readFileSync(join('db/migrations',name),'utf8'));
      await client.query('INSERT INTO schema_migrations(name) VALUES ($1)',[name]); await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  }
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM schema_migrations WHERE name='009_catalog_admin_hardening.sql'")).rows[0].n,0);
  for (let i=0;i<2;i++) execFileSync(process.execPath,['scripts/migrate.mjs'],{ env: { ...process.env,MIGRATION_DATABASE_URL: isolatedUrl },stdio: 'pipe' });
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM schema_migrations WHERE name='009_catalog_admin_hardening.sql'")).rows[0].n,1);
  role = `gridline_admin_it_${randomBytes(5).toString('hex')}`;
  const secret = randomBytes(32).toString('hex');
  await pool.query(`CREATE ROLE ${role} LOGIN PASSWORD '${secret}'`);
  await pool.query(`GRANT gridline_runtime TO ${role}`);
  const url = new URL(isolatedUrl); url.username = role; url.password = secret;
  process.env.DATABASE_URL = url.toString(); runtime = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  admin = await seed('admin'); student = await seed('student'); other = await seed('student');
  const { start } = await import('../apps/api/dist/main.js');
  app = await start(0); base = await app.getUrl();
  adminCookie = await login(admin); studentCookie = await login(student); otherCookie = await login(other);
  workerRole = `gridline_notice_it_${randomBytes(5).toString('hex')}`;
  const workerSecret = randomBytes(32).toString('hex');
  await pool.query(`CREATE ROLE ${workerRole} LOGIN PASSWORD '${workerSecret}'`);
  await pool.query(`GRANT gridline_notice_worker TO ${workerRole}`);
  const workerUrl = new URL(isolatedUrl); workerUrl.username = workerRole; workerUrl.password = workerSecret;
  worker = new pg.Pool({ connectionString: workerUrl.toString() });
});
after(async () => {
  try {
    await app?.close(); await runtime?.end(); await worker?.end(); await pool?.end();
  } finally {
    if (maintenance) {
      try {
        if (isolatedName && /^[a-z][a-z0-9_]*_test$/.test(isolatedName)) {
          await maintenance.query(`DROP DATABASE IF EXISTS ${isolatedName} WITH (FORCE)`);
          assert.equal((await maintenance.query('SELECT count(*)::int AS n FROM pg_database WHERE datname=$1',[isolatedName])).rows[0].n,0);
          console.log(`catalog-admin isolated database removed: ${isolatedName}`);
        }
        if (role) await maintenance.query(`DROP ROLE IF EXISTS ${role}`);
        if (workerRole) await maintenance.query(`DROP ROLE IF EXISTS ${workerRole}`);
      } finally { await maintenance.end(); }
    }
  }
});

test('管理员读取与权限模式；运行账号不能直接改写容量、价格、审计', async () => {
  assert.equal((await call('/admin/catalog/servers',adminCookie)).status,200);
  assert.equal((await call('/admin/catalog/servers',studentCookie)).status,403);
  assert.equal((await call('/admin/catalog/servers')).status,401);
  const before = await s01();
  assert.equal((await call(path,studentCookie,command(before))).status,403);
  assert.equal((await call(path,null,command(before))).status,401);
  await assert.rejects(runtime.query("UPDATE server_capacity SET gpu_total=gpu_total+1 WHERE id='s01'"),/permission denied/);
  await assert.rejects(runtime.query("UPDATE catalog_price_versions SET gpu_hourly=1 WHERE server_id='s01'"),/permission denied/);
  await assert.rejects(runtime.query("DELETE FROM catalog_admin_audit WHERE server_id='s01'"),/permission denied/);
  await assert.rejects(runtime.query("INSERT INTO catalog_price_versions(server_id,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly) VALUES ('s01',1,1,1,1,1)"),/permission denied/);
  await assert.rejects(runtime.query("INSERT INTO catalog_admin_audit(id,server_id,actor_user_id,request_id,reason,before_state,after_state,occurred_at) VALUES ($1,'s01',$2,'fake','fake','{}','{}',now())",[randomUUID(),admin.id]),/permission denied/);
  await assert.rejects(runtime.query("INSERT INTO catalog_notice_outbox(id,notice_id) VALUES ($1,$2)",[randomUUID(),randomUUID()]),/permission denied/);
  await assert.rejects(runtime.query("SELECT * FROM catalog_claim_notices(1)"),/permission denied/);
  for (const table of ['catalog_admin_audit','catalog_notices','catalog_notice_outbox','catalog_active_price_targets'])
    await assert.rejects(runtime.query(`SELECT * FROM ${table}`),/permission denied/);
  await assert.rejects(runtime.query('SELECT catalog_retry_notice($1,$2)',[admin.id,randomUUID()]),/does not exist|permission denied/);
  await assert.rejects(runtime.query("SELECT catalog_admin_command($1,'s01','{}'::jsonb,$2,$2,'fake')",[student.id,randomBytes(32)]),/无管理员权限/);
});

test('四维缩容拒绝整笔、返回维度，停售保持占用；同键重放不重复审计', async () => {
  const before = await s01();
  for (const [total,occupied,dimension] of [['gpuTotal',before.gpu.occupied,'GPU'],['cpuTotal',before.cpu.occupied,'CPU'],
    ['memoryGiBTotal',before.memoryGiB.occupied,'内存'],['storageGiBTotal',before.storageGiB.occupied,'存储']]) {
    const denied = await call(path,adminCookie,command(before,{ [total]: occupied-1,onSale: false }));
    assert.equal(denied.status,422); assert.match(denied.data.message,new RegExp(dimension));
    assert.equal((await s01()).onSale,before.onSale);
  }
  const key = randomUUID(), input = command(before,{ onSale: false });
  const first = await call(path,adminCookie,input,key);
  assert.equal(first.status,201); assert.equal(first.data.server.onSale,false);
  assert.deepEqual(first,await call(path,adminCookie,input,key));
  assert.equal((await call(path,adminCookie,command(before),key)).status,409);
  const after = await s01();
  assert.deepEqual(after.gpu,before.gpu); assert.equal(after.onSale,false);
  await assert.rejects(runtime.query("SELECT catalog_lock_for_new_sale('s01')"),/服务器已暂停新售/);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM catalog_admin_audit WHERE server_id=$1 AND reason=$2',[before.id,input.reason])).rows[0].n,1);
});

test('父行锁后重新核验并发占用；相同命令写入只有一个结果', async () => {
  await pool.query("UPDATE server_capacity SET gpu_total=GREATEST(gpu_total,gpu_occupied+1) WHERE id='s01'");
  const before = await s01(), lock = await pool.connect();
  try {
    await lock.query('BEGIN');
    await lock.query("UPDATE rental_capacity_baseline SET gpu=gpu+1 WHERE server_id='s01'");
    await lock.query("UPDATE server_capacity SET gpu_occupied=gpu_occupied+1 WHERE id='s01'");
    const pending = call(path,adminCookie,command(before,{ gpuTotal: before.gpu.occupied }));
    await setTimeout(60);
    await lock.query('COMMIT');
    const denied = await pending;
    assert.equal(denied.status,422); assert.match(denied.data.message,/GPU/);
  } finally { await lock.query('ROLLBACK').catch(() => undefined); lock.release(); }
  const current = await s01();
  const key = randomUUID(), body = command(current,{ gpuTotal: current.gpu.total+1 });
  const [a,b] = await Promise.all([call(path,adminCookie,body,key),call(path,adminCookie,body,key)]);
  assert.equal(a.status,201); assert.deepEqual(a,b);
  assert.equal((await s01()).gpu.total,current.gpu.total+1);
});

test('两个管理员持相同旧快照、不同键并发只成功一次；同键重放优先于版本冲突', async () => {
  const secondAdmin = await seed('admin'), secondCookie = await login(secondAdmin);
  const before = await s01(), bodyA = command(before,{ gpuTotal: before.gpu.total+1 });
  const bodyB = command(before,{ cpuTotal: before.cpu.total+1 });
  const keyA = randomUUID(), keyB = randomUUID();
  const [a,b] = await Promise.all([call(path,adminCookie,bodyA,keyA),call(path,secondCookie,bodyB,keyB)]);
  assert.deepEqual([a.status,b.status].sort(),[201,409]);
  const after = await s01(); assert.equal(BigInt(after.configRevision),BigInt(before.configRevision)+1n);
  assert.equal(after.gpu.total,before.gpu.total+(a.status===201 ? 1 : 0));
  assert.equal(after.cpu.total,before.cpu.total+(b.status===201 ? 1 : 0));
  const won = a.status===201 ? { result:a,body:bodyA,key:keyA,cookie:adminCookie } : { result:b,body:bodyB,key:keyB,cookie:secondCookie };
  assert.deepEqual(await call(path,won.cookie,won.body,won.key),won.result);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM catalog_admin_audit WHERE reason=ANY($1)',[[bodyA.reason,bodyB.reason]])).rows[0].n,1);
});

test('活跃小时/无卡目标须提前 24 小时；版本不可变，同事务通知且失败后可重试', async () => {
  const current = await s01();
  await pool.query('INSERT INTO catalog_active_price_targets(rental_id,server_id,user_id,rental_kind) VALUES ($1,$3,$4,$5),($2,$3,$4,$6)',
    [randomUUID(),randomUUID(),'s01',student.id,'hourly_gpu','no_card']);
  const price = { effectiveAt: new Date(Date.now()+23*3600_000).toISOString(),gpuHourly: '9.1000',gpuDaily: '170.0000',
    cpuHourly: '0.2500',memoryGiBHourly: '0.0600',storageGiBHourly: '0.0200' };
  assert.equal((await call(path,adminCookie,command(current,{ price: { ...price,gpuHourly: '-0.0001' } }))).status,400);
  assert.equal((await call(path,adminCookie,command(current,{ price }))).status,422);
  // 24h 近边界受控拒绝；5 分钟余量留给事务投递和提交。
  assert.equal((await call(path,adminCookie,command(current,{ price: { ...price,effectiveAt:new Date(Date.now()+24*3600_000+30_000).toISOString() } }))).status,422);
  const countBefore = Number((await pool.query("SELECT count(*) AS n FROM catalog_price_versions WHERE server_id='s01'")).rows[0].n);
  price.effectiveAt = new Date(Date.now()+25*3600_000).toISOString();
  await pool.query(`CREATE FUNCTION catalog_test_reject_outbox() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'outbox unavailable'; END$$`);
  await pool.query('CREATE TRIGGER catalog_test_outbox BEFORE INSERT ON catalog_notice_outbox FOR EACH ROW EXECUTE FUNCTION catalog_test_reject_outbox()');
  const key = randomUUID(), body = command(current,{ price });
  try { assert.equal((await call(path,adminCookie,body,key)).status,500); }
  finally { await pool.query('DROP TRIGGER catalog_test_outbox ON catalog_notice_outbox'); await pool.query('DROP FUNCTION catalog_test_reject_outbox()'); }
  assert.equal(Number((await pool.query("SELECT count(*) AS n FROM catalog_price_versions WHERE server_id='s01'")).rows[0].n),countBefore);
  const applied = await call(path,adminCookie,body,key);
  assert.equal(applied.status,201); assert.ok(applied.data.affectedUsers >= 1);
  assert.equal((await call(path,adminCookie,body,key)).data.price.versionId,applied.data.price.versionId);
  const audit = (await pool.query('SELECT before_state,after_state FROM catalog_admin_audit WHERE reason=$1',[body.reason])).rows[0];
  assert.equal(String(audit.before_state.price.id),String(current.price.versionId));
  assert.equal(audit.after_state.price.versionId,applied.data.price.versionId);
  const notices = await pool.query('SELECT n.id,o.id AS outbox_id,o.state FROM catalog_notices n JOIN catalog_notice_outbox o ON o.notice_id=n.id WHERE n.price_version_id=$1 AND n.user_id=$2',[applied.data.price.versionId,student.id]);
  assert.equal(notices.rowCount,1); assert.equal(notices.rows[0].state,'pending');
  const ownNotice = await call('/student/notices',studentCookie);
  assert.equal(ownNotice.status,200);
  assert.ok(ownNotice.data.notices.some(notice => notice.id === notices.rows[0].id && Date.parse(notice.effectiveAt)>Date.parse(notice.createdAt)));
  assert.equal((await call('/student/notices',otherCookie)).data.notices.length,0);
  assert.equal((await call(`/student/notices/users/${student.id}`,otherCookie)).status,403);
  assert.equal((await call('/student/notices',adminCookie)).status,403);
  await assert.rejects(pool.query('UPDATE catalog_price_versions SET gpu_hourly=2 WHERE id=$1',[applied.data.price.versionId]),/价格版本不可改写/);
  await assert.rejects(pool.query('DELETE FROM catalog_price_versions WHERE id=$1',[applied.data.price.versionId]),/价格版本不可改写/);
  const claimed = await worker.query('SELECT * FROM catalog_claim_notices(10)');
  assert.ok(claimed.rows.some(row => row.outbox_id === notices.rows[0].outbox_id));
  const firstClaim = claimed.rows.find(row => row.outbox_id === notices.rows[0].outbox_id);
  assert.equal((await worker.query('SELECT catalog_finish_notice($1,$2,false,$3) AS done',[notices.rows[0].outbox_id,firstClaim.attempts,'delivery failed'])).rows[0].done,true);
  assert.equal((await pool.query('SELECT state,attempts,last_error FROM catalog_notice_outbox WHERE id=$1',[notices.rows[0].outbox_id])).rows[0].state,'failed');
  const retryPath = `/admin/catalog/notices/${notices.rows[0].outbox_id}/retry`, retryKey = randomUUID();
  const retried = await call(retryPath,adminCookie,{ reason:'外发渠道故障已恢复' },retryKey);
  assert.equal(retried.status,201); assert.equal(retried.data.queued,true);
  assert.deepEqual(await call(retryPath,adminCookie,{ reason:'外发渠道故障已恢复' },retryKey),retried);
  assert.equal((await call(retryPath,adminCookie,{ reason:'不同原因' },retryKey)).status,409);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM catalog_admin_audit WHERE event='notice_retry' AND reason='外发渠道故障已恢复' AND actor_user_id=$1",[admin.id])).rows[0].n,1);
  assert.equal((await pool.query('SELECT state FROM catalog_notice_outbox WHERE id=$1',[notices.rows[0].outbox_id])).rows[0].state,'pending');
  assert.equal((await call(retryPath,studentCookie,{ reason:'越权' })).status,403);
  const claimedAgain = await worker.query('SELECT * FROM catalog_claim_notices(10)');
  assert.ok(claimedAgain.rows.some(row => row.outbox_id === notices.rows[0].outbox_id));
  const secondClaim = claimedAgain.rows.find(row => row.outbox_id === notices.rows[0].outbox_id);
  assert.equal((await worker.query('SELECT catalog_finish_notice($1,$2,true) AS done',[notices.rows[0].outbox_id,secondClaim.attempts])).rows[0].done,true);
  assert.equal((await pool.query('SELECT state,attempts,delivered_at FROM catalog_notice_outbox WHERE id=$1',[notices.rows[0].outbox_id])).rows[0].state,'sent');
});

test('worker 崩溃后租约超时重领，旧领取者不能完成新一次投递', async () => {
  const current = await s01();
  const price = { effectiveAt: new Date(Date.now()+26*3600_000).toISOString(),gpuHourly: '10.2000',gpuDaily: '180.0000',
    cpuHourly: '0.2600',memoryGiBHourly: '0.0600',storageGiBHourly: '0.0200' };
  const created = await call(path,adminCookie,command(current,{ price }));
  assert.equal(created.status,201);
  const found = await pool.query('SELECT o.id FROM catalog_notice_outbox o JOIN catalog_notices n ON n.id=o.notice_id WHERE n.price_version_id=$1',[created.data.price.versionId]);
  const id = found.rows[0].id;
  const first = (await worker.query('SELECT * FROM catalog_claim_notices(10)')).rows.find(row => row.outbox_id === id);
  assert.ok(first);
  assert.equal((await worker.query('SELECT * FROM catalog_claim_notices(10)')).rows.some(row => row.outbox_id === id),false);
  await pool.query("UPDATE catalog_notice_outbox SET available_at=clock_timestamp()-interval '1 second' WHERE id=$1",[id]);
  const second = (await worker.query('SELECT * FROM catalog_claim_notices(10)')).rows.find(row => row.outbox_id === id);
  assert.equal(second.attempts,first.attempts+1);
  assert.equal((await worker.query('SELECT catalog_finish_notice($1,$2,true) AS done',[id,first.attempts])).rows[0].done,false);
  assert.equal((await worker.query('SELECT catalog_finish_notice($1,$2,true) AS done',[id,second.attempts])).rows[0].done,true);
  assert.equal((await pool.query('SELECT state FROM catalog_notice_outbox WHERE id=$1',[id])).rows[0].state,'sent');
});
