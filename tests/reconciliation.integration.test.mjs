import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID, scrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { URLSearchParams } from 'node:url';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { mkdtempSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const source = process.env.TEST_DATABASE_URL;
if (!source) throw new Error('无卡测试需要隔离 PostgreSQL 18 TEST_DATABASE_URL');
const input = new URL(source);
assert.match(input.pathname, /^\/[a-z0-9_]+_test$/);
const dbName = 'gridline_reconcile_' + randomBytes(6).toString('hex') + '_test';
const runtimeRole = 'gridline_reconcile_' + randomBytes(6).toString('hex');
const workerRole = runtimeRole + '_worker';
const password = 'BillingTest-' + randomBytes(16).toString('hex');
const origin = 'http://localhost:5173';
const hashPassword = promisify(scrypt);

let maintenance, pool, runtime, app, base, admin;
let workerConnectionString;
const auditDirectory = mkdtempSync(join(tmpdir(), 'gridline-reconciliation-audit-'));
process.env.OPERATIONAL_AUDIT_DIR = auditDirectory;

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
      targetUserId: id, amountMinor: String(balance), reason: '账单专用隔离测试',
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
  process.env.ENABLE_INTERNAL_IMAGES = 'true';
  const { start } = await import('../apps/api/dist/main.js');
  app = await start(0);
  base = await app.getUrl();
  admin = await createAccount('admin');
});

const rentalPath='/student/rentals';
test('崩溃于fsync与rename之间的完整审计记录在重启后恢复并幂等导入', async () => {
  const { importAudit } = await import('../apps/api/dist/operations/audit.js');
  const operation = 'crash-window-' + randomUUID();
  execFileSync(process.execPath, ['-e', `
    const fs = require('node:fs');
    fs.renameSync = () => process.exit(0);
    require('./apps/api/dist/operations/audit.js').persistEvent({
      component: 'api', operation: process.env.TEST_AUDIT_OPERATION, outcome: 'error'
    });
  `], { env: { ...process.env, TEST_AUDIT_OPERATION: operation } });
  const pending = readdirSync(auditDirectory).filter(name => name.endsWith('.pending'));
  assert.ok(pending.some(name => JSON.parse(readFileSync(join(auditDirectory, name), 'utf8')).operation === operation));
  await importAudit(pool);
  await importAudit(pool);
  assert.equal((await pool.query('SELECT count(*)::int count FROM operational_events WHERE operation=$1', [operation])).rows[0].count, 1);
  assert.ok(!readdirSync(auditDirectory).some(name => name.endsWith('.pending')));
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  test(`真实API子进程${signal}等待已接受HTTP审计落盘`, { skip: process.platform === 'win32' }, async () => {
    const directory = mkdtempSync(join(tmpdir(), 'gridline-api-shutdown-'));
    const child = spawn(process.execPath, ['-e', `
      const fs = require('node:fs/promises');
      const rename = fs.rename;
      fs.rename = async (...args) => {
        await new Promise(resolve => setTimeout(resolve, 250));
        return rename(...args);
      };
      require('./apps/api/dist/main.js').start(0).then(async app => {
        process.send({ url: await app.getUrl() });
      }).catch(() => process.exit(1));
    `], { env: { ...process.env, OPERATIONAL_AUDIT_DIR: directory }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    const exited = new Promise(resolve => child.once('exit', (code, stoppedBy) => resolve({ code, signal: stoppedBy })));
    try {
      const ready = await Promise.race([
        new Promise(resolve => child.once('message', resolve)),
        exited.then(() => { throw new Error('API exited before readiness'); }),
        delay(15000).then(() => { throw new Error('API readiness timeout'); }),
      ]);
      const ids = await Promise.all(Array.from({ length: 6 }, async () => {
        const response = await fetch(ready.url + '/api/v1/auth/csrf');
        assert.equal(response.status, 200);
        await response.arrayBuffer();
        return response.headers.get('X-Request-Id');
      }));
      child.kill(signal);
      const result = await Promise.race([exited, delay(10000).then(() => { throw new Error('API shutdown timeout'); })]);
      assert.ok(result.code === 0 || result.signal === signal, JSON.stringify(result));
      const files = readdirSync(directory);
      assert.equal(files.filter(name => name.endsWith('.pending')).length, 0);
      const recorded = files.filter(name => name.endsWith('.json')).map(name => JSON.parse(readFileSync(join(directory, name), 'utf8')).requestId);
      for (const id of ids) assert.ok(recorded.includes(id), `missing accepted request ${id}`);
    } finally {
      if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await exited; }
      rmSync(directory, { recursive: true, force: true });
    }
  });
}

async function buy(account,mode,storage=2,server='s03'){
 const spec={mode,gpu:mode==='none'?0:1,cpu:1,memoryGiB:1,storageGiB:storage,...(mode==='day'?{days:2}:{})};
 const q=await call(`${rentalPath}/quote/${server}?${new URLSearchParams(spec)}`,account);
 assert.equal(q.status,200,JSON.stringify(q.body));
 const p=await call(rentalPath,account,{...spec,serverId:server,priceVersionId:q.body.priceVersionId,templateVersionId:q.body.templateVersionId});
 assert.equal(p.status,201,JSON.stringify(p.body));
 return p.body;
}

test('正常多模式交易、发放重放、补偿与净费用可复核，学生拒绝管理读取', async () => {
  const owner = await createAccount('student', 1000000);
  assert.equal((await call('/admin/reconciliation', owner)).status, 403);
  for (const mode of ['hour', 'none', 'day']) {
    const order = await buy(owner, mode);
    assert.deepEqual((await pool.query('SELECT * FROM reconciliation_findings()')).rows, []);
    assert.equal((await call(`/student/rentals/${order.id}/end`, owner, { reason: mode === 'day' ? 'terminate' : 'shutdown' })).status, 201);
  }
  const runKey = randomUUID();
  const run = await call('/admin/reconciliation/runs', admin, { reason: '多模式成交后全量核对' }, runKey);
  assert.equal(run.status, 201, JSON.stringify(run.body));
  assert.deepEqual(run.body.findings, []);
  assert.deepEqual((await call('/admin/reconciliation/runs', admin, { reason: '多模式成交后全量核对' }, runKey)).body, run.body);
  assert.equal((await call('/admin/reconciliation/runs', admin, { reason: '不同原因' }, runKey)).status, 409);
  const charge = (await pool.query("SELECT id,rental_id,amount_minor FROM wallet_transactions WHERE target_user_id=$1 AND kind='daily_prepay'", [owner.id])).rows[0];
  const balanceBefore = (await call('/wallet/me', owner)).body;
  const key = randomUUID();
  const input = { originalTransactionId: charge.id, reason: '核查后补偿', evidence: '隔离测试批准的完整预扣反向记录' };
  const correction = await call('/admin/reconciliation/corrections', admin, input, key);
  assert.equal(correction.status, 201, JSON.stringify(correction.body));
  assert.deepEqual((await call('/admin/reconciliation/corrections', admin, input, key)).body, correction.body);
  assert.equal((await call('/admin/reconciliation/corrections', admin, input)).status, 409);
  const balanceAfter = (await call('/wallet/me', owner)).body;
  assert.equal(BigInt(balanceAfter.balanceMinor), BigInt(balanceBefore.balanceMinor) + BigInt(charge.amount_minor));
  assert.equal(BigInt(balanceAfter.netSpendMinor), BigInt(balanceBefore.netSpendMinor) - BigInt(charge.amount_minor));
  const detail = (await call('/wallet/me/orders/' + charge.rental_id, owner)).body;
  assert.equal(detail.compensationMinor, charge.amount_minor);
  assert.equal(detail.corrections[0].originalTransactionId, charge.id);
  assert.equal(detail.transactions.filter(row => row.id === correction.body.id).length, 1);
  assert.deepEqual((await pool.query('SELECT * FROM reconciliation_findings()')).rows, []);
});

async function corrupt(sql, values = []) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role=replica');
    await client.query(sql, values);
    await client.query('COMMIT');
  } finally { await client.query('ROLLBACK'); client.release(); }
}

test('快照差异冻结受影响新售并保护权益，追加修复证据后干净复核释放', async () => {
  const owner = await createAccount('student', 1000000);
  const order = await buy(owner, 'hour');
  const prior = (await pool.query('SELECT * FROM hourly_rentals WHERE id=$1', [order.id])).rows[0];
  await corrupt('UPDATE wallet_accounts SET balance_minor=balance_minor+7 WHERE user_id=$1', [owner.id]);
  const run = await call('/admin/reconciliation/runs', admin, { reason: '注入快照差异' });
  assert.equal(run.status, 201, JSON.stringify(run.body));
  assert.ok(run.body.findings.some(finding => finding.rule === 'wallet_balance' && finding.scope_id === owner.id));
  await assert.rejects(pool.query('SELECT reconciliation_assert_open($1,$2)', [owner.id, 's03']), /对账差异待核/);
  const blocked = await call('/student/rentals/' + order.id + '/end', owner, { reason: 'shutdown' });
  assert.equal(blocked.status, 201);
  assert.equal(blocked.body.status, 'billing_pending');
  const current = (await pool.query('SELECT * FROM hourly_rentals WHERE id=$1', [order.id])).rows[0];
  assert.equal(current.paid_through.getTime(), prior.paid_through.getTime());
  assert.equal(current.posted_minor, prior.posted_minor);
  assert.equal(current.ended_at, null);
  assert.equal((await pool.query('SELECT active FROM rental_allocations WHERE rental_id=$1', [order.id])).rows[0].active, true);
  const unrelated = await createAccount('student', 1000000);
  await buy(unrelated, 'none', 1, 's01');
  const repaired = await call('/admin/reconciliation/repairs', admin, { reason: '依据完整账本重建钱包快照' });
  assert.equal(repaired.status, 201, JSON.stringify(repaired.body));
  assert.deepEqual(repaired.body.findings, []);
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM reconciliation_holds')).rows[0].count, 0);
  const history = (await call('/admin/reconciliation', admin)).body;
  assert.ok(history.actions.some(action => action.action === 'repair' && action.evidence.before.some(item => item.rule === 'wallet_balance')));
});

test('父子 INSERT UPDATE DELETE 聚合约束覆盖缺失配额与日块，非法历史修改受拒', async () => {
  const owner = await createAccount('student', 1000000);
  const order = await buy(owner, 'day');
  await assert.rejects(pool.query('DELETE FROM student_gpu_usage WHERE user_id=$1', [owner.id]), /quota_occupied/);
  await assert.rejects(pool.query('UPDATE student_gpu_usage SET occupied_gpu=0 WHERE user_id=$1', [owner.id]), /quota_occupied/);
  const other = await createAccount('student');
  await assert.rejects(pool.query('INSERT INTO student_gpu_usage(user_id,occupied_gpu) VALUES($1,1)', [other.id]), /quota_occupied/);
  await assert.rejects(pool.query('DELETE FROM rental_day_blocks WHERE rental_id=$1', [order.id]), /immutable/);
  await assert.rejects(pool.query('UPDATE rental_day_blocks SET amount_minor=amount_minor+1 WHERE rental_id=$1', [order.id]), /immutable/);
  await assert.rejects(pool.query(`INSERT INTO rental_day_blocks SELECT rental_id,3,ends_at,ends_at+interval '86400 seconds',
    price_version_id,daily_price,amount_minor FROM rental_day_blocks WHERE rental_id=$1 AND day_index=2`, [order.id]), /日租|day_blocks/);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('ALTER TABLE rental_day_blocks DISABLE TRIGGER rental_day_blocks_immutable');
    await client.query('DELETE FROM rental_day_blocks WHERE rental_id=$1 AND day_index=2', [order.id]);
    await assert.rejects(client.query('SET CONSTRAINTS ALL IMMEDIATE'), /day_blocks/);
    await client.query('ROLLBACK');
  } finally { await client.query('ROLLBACK'); client.release(); }
  assert.deepEqual((await pool.query('SELECT * FROM reconciliation_findings()')).rows, []);
});

test('权威账本损坏持续告警，快照修复不能改写历史', async () => {
  const owner = await createAccount('student', 1000);
  const tx = (await pool.query('SELECT id FROM wallet_transactions WHERE target_user_id=$1', [owner.id])).rows[0].id;
  const saved = (await pool.query("SELECT * FROM wallet_entries WHERE transaction_id=$1 AND side='platform'", [tx])).rows[0];
  await corrupt("DELETE FROM wallet_entries WHERE transaction_id=$1 AND side='platform'", [tx]);
  const result = await call('/admin/reconciliation/runs', admin, { reason: '模拟权威分录缺失' });
  assert.ok(result.body.findings.some(finding => finding.rule === 'ledger_pair' && finding.object_id === tx));
  assert.equal((await call('/admin/reconciliation/repairs', admin, { reason: '应拒绝猜测缺失历史' })).status, 409);
  await corrupt('INSERT INTO wallet_entries(transaction_id,side,user_id,amount_minor) VALUES($1,$2,$3,$4)',
    [saved.transaction_id, saved.side, saved.user_id, saved.amount_minor]);
  assert.deepEqual((await call('/admin/reconciliation/runs', admin, { reason: '隔离夹具恢复原始分录' })).body.findings, []);
});

test('冻结 gate 与业务 Worker 在锁前串行，独占期不允许到期结算或保留清理越过', async () => {
  const owner = await createAccount('student', 1000000);
  const order = await buy(owner, 'none');
  const gate = await pool.connect(), worker = await pool.connect();
  try {
    await gate.query('BEGIN');
    await gate.query('SELECT pg_advisory_xact_lock(920029)');
    await worker.query("SET lock_timeout='150ms'");
    await assert.rejects(worker.query('SELECT rental_process_due($1)', [order.id]), error => error.code === '55P03');
    await assert.rejects(worker.query('SELECT retention_clean($1,$2)', [order.instanceId, owner.id]), error => error.code === '55P03');
    await gate.query('COMMIT');
    await worker.query("SET lock_timeout='3s'");
    await worker.query('BEGIN');
    await worker.query('SELECT pg_advisory_xact_lock_shared(920029)');
    await gate.query("SET lock_timeout='150ms'");
    await assert.rejects(gate.query('SELECT reconciliation_run($1,$2,$3)', [admin.id, randomUUID(), 'Worker先取得gate']), error => error.code === '55P03');
    await worker.query('COMMIT');
    assert.deepEqual((await call('/admin/reconciliation/runs', admin, { reason: '并发后复核' })).body.findings, []);
  } finally {
    await gate.query('ROLLBACK'); await worker.query('ROLLBACK');
    await gate.query('RESET lock_timeout'); await worker.query('RESET lock_timeout');
    gate.release(); worker.release();
  }
});

test('冻结后购买、恢复、镜像保存实际入口拒绝，成功旧键继续重放', async () => {
  const owner = await createAccount('student', 1000000);
  const spec = { mode: 'hour', gpu: 1, cpu: 1, memoryGiB: 1, storageGiB: 2 };
  const quote = (await call('/student/rentals/quote/s01?' + new URLSearchParams(spec), owner)).body;
  const body = { ...spec, serverId: 's01', priceVersionId: quote.priceVersionId, templateVersionId: quote.templateVersionId };
  const key = randomUUID(), imageKey = randomUUID();
  const purchased = await call('/student/rentals', owner, body, key);
  assert.equal(purchased.status, 201);
  const imageBody = { instanceId: purchased.body.instanceId, name: '冻结重放镜像' };
  const image = await call('/student/images', owner, imageBody, imageKey);
  assert.equal(image.status, 201, JSON.stringify(image.body));
  await delay(3000);
  await call('/student/rentals/' + purchased.body.id + '/end', owner, { reason: 'shutdown' });
  const active = await call('/student/rentals', owner, body);
  assert.equal(active.status, 201, JSON.stringify(active.body));
  const newImageBody = { instanceId: active.body.instanceId, name: '冻结后新镜像' };
  const restoreQuote = await call('/student/rentals/restore-quote/' + purchased.body.instanceId + '?' + new URLSearchParams(spec), owner);
  assert.equal(restoreQuote.status, 200, JSON.stringify(restoreQuote.body));
  const restoreBody = { ...spec, priceVersionId: restoreQuote.body.priceVersionId, templateVersionId: restoreQuote.body.templateVersionId };
  // 派生容量错误触发服务器冻结，账户的权威资金仍可补偿。
  await corrupt("UPDATE server_capacity SET cpu_occupied=cpu_occupied+1 WHERE id='s01'");
  const freeze = await call('/admin/reconciliation/runs', admin, { reason: '服务器容量差异冻结' });
  assert.ok(freeze.body.findings.some(finding => finding.rule === 'capacity' && finding.scope_id === 's01'));
  assert.deepEqual((await call('/student/rentals', owner, body, key)).body, purchased.body);
  assert.deepEqual((await call('/student/images', owner, imageBody, imageKey)).body, image.body);
  const rejected = [
    await call('/student/rentals', owner, body),
    await call('/student/images', owner, newImageBody),
    await call('/student/rentals/' + purchased.body.instanceId + '/restore', owner, restoreBody),
  ];
  const { flushAudit, importAudit } = await import('../apps/api/dist/operations/audit.js');
  await flushAudit();
  await importAudit(pool);
  for (const result of rejected) {
    assert.equal(result.status, 500, JSON.stringify(result.body));
    assert.equal((await pool.query("SELECT error_code FROM operational_events WHERE request_id=$1 AND operation='request-failure'",
      [result.body.requestId])).rows[0]?.error_code, '55000');
  }
  const charge = (await pool.query("SELECT id FROM wallet_transactions WHERE rental_id=$1 AND kind='rental_charge'", [purchased.body.id])).rows[0];
  assert.ok(charge);
  const corrected = await call('/admin/reconciliation/corrections', admin, { originalTransactionId: charge.id,
    reason: '容量冻结期间入账补偿', evidence: '真实已结束小时费用反向分录' });
  assert.equal(corrected.status, 201, JSON.stringify(corrected.body));
  const repaired = await call('/admin/reconciliation/repairs', admin, { reason: '完整分配重建容量' });
  assert.equal(repaired.status, 201, JSON.stringify(repaired.body));
  assert.deepEqual(repaired.body.findings, []);
  assert.equal((await call('/student/images', owner, newImageBody)).status, 201);
  assert.equal((await call('/student/rentals/' + purchased.body.instanceId + '/restore', owner, restoreBody)).status, 201);
  assert.equal((await call('/student/rentals/' + active.body.id + '/end', owner, { reason: 'shutdown' })).status, 201);
  const afterRelease = await call('/student/rentals', owner, body);
  assert.equal(afterRelease.status, 201, JSON.stringify(afterRelease.body));
});

test('所有真实受限 Worker 单轮记录心跳，API 与 Worker 断连落盘并在恢复后关联导入', async () => {
  const { DbService } = await import('../apps/api/dist/db/db.service.js');
  const { flushAudit, importAudit } = await import('../apps/api/dist/operations/audit.js');
  const offlineUrl = new URL(workerConnectionString);
  offlineUrl.hostname = '127.0.0.1';
  offlineUrl.port = '1';
  const { runRentalWorkerOnce } = await import('../apps/api/dist/worker/rental-worker.js');
  await assert.rejects(runRentalWorkerOnce(offlineUrl.href), /ECONNREFUSED/);
  const database = app.get(DbService);
  const healthy = database.pool;
  const offline = new pg.Pool({ connectionString: offlineUrl.href, connectionTimeoutMillis: 100 });
  let failed;
  try {
    database.pool = offline;
    failed = await call('/wallet/me', admin);
    assert.equal(failed.status, 500);
    assert.match(failed.body.requestId, /^[0-9a-f-]{36}$/);
  } finally { database.pool = healthy; await offline.end(); }
  await flushAudit();
  for (const component of ['rental', 'image', 'retention', 'monitor']) {
    const module = await import(`../apps/api/dist/worker/${component}-worker.js`);
    const run = module[Object.keys(module).find(name => name.startsWith('run') && name.endsWith('Once'))];
    if (component === 'retention') await pool.query('GRANT gridline_retention_worker TO ' + workerRole);
    try { await run(workerConnectionString, 100); }
    finally { if (component === 'retention') await pool.query('REVOKE gridline_retention_worker FROM ' + workerRole); }
    assert.ok((await pool.query('SELECT last_success_at FROM operational_heartbeats WHERE component=$1', [component])).rows[0].last_success_at);
  }
  const noticeRole = 'gridline_notice_audit_' + randomBytes(5).toString('hex');
  const secret = randomBytes(24).toString('hex');
  await pool.query(`CREATE ROLE ${noticeRole} LOGIN PASSWORD '${secret}'`);
  await pool.query('GRANT gridline_notice_worker TO ' + noticeRole);
  try {
    const url = new URL(workerConnectionString); url.username = noticeRole; url.password = secret;
    const { runNoticeWorkerOnce } = await import('../apps/api/dist/worker/notice-worker.js');
    await runNoticeWorkerOnce(url.href, 100);
    assert.ok((await pool.query("SELECT last_success_at FROM operational_heartbeats WHERE component='notice'")).rows[0].last_success_at);
  } finally { await pool.query('DROP ROLE ' + noticeRole); }
  await importAudit(pool);
  assert.ok((await pool.query("SELECT 1 FROM operational_events WHERE request_id=$1 AND outcome='error'", [failed.body.requestId])).rowCount);
  assert.ok((await pool.query("SELECT 1 FROM operational_events WHERE component='rental' AND outcome='error'")).rowCount);
  assert.equal((await call('/admin/reconciliation/runs', admin, { reason: 'Worker 与 API 故障恢复后全量核对' })).status, 201);
});

test('真实慢API请求由middleware计时，组件心跳过期与实际未处理通知形成告警', async () => {
  const { flushAudit, importAudit } = await import('../apps/api/dist/operations/audit.js');
  const owner = await createAccount('student', 1000);
  const lock = await pool.connect();
  const requests = [];
  try {
    await lock.query('BEGIN');
    await lock.query('SELECT 1 FROM wallet_accounts WHERE user_id=$1 FOR UPDATE', [owner.id]);
    for (let i = 0; i < 12; i++) requests.push(call('/admin/wallet/grants', admin,
      { targetUserId: owner.id, amountMinor: '1', reason: '实际慢请求锁等待' }));
    await delay(2300);
    await lock.query('COMMIT');
    assert.ok((await Promise.all(requests)).every(response => response.status === 201));
  } finally { await lock.query('ROLLBACK'); lock.release(); }
  await flushAudit(); await importAudit(pool, 5000);
  const measured = await pool.query("SELECT duration_ms FROM operational_events WHERE component='api' AND duration_ms>2000");
  assert.ok(measured.rowCount >= 12);
  await pool.query("UPDATE operational_heartbeats SET seen_at=clock_timestamp()-interval '2 minutes' WHERE component='monitor'");
  const event = randomUUID();
  await pool.query(`INSERT INTO notice_events(id,business_key,recipient_id,audience,kind,object_kind,object_id,title,reason,
    occurred_at,target_at,available_at,source,source_id) VALUES($1::uuid,$2,$3::uuid,'student','test','wallet',$3::uuid::text,'滞后测试','隔离测试',
    clock_timestamp()-interval '10 minutes',clock_timestamp()-interval '10 minutes',clock_timestamp()-interval '10 minutes','test',$1::uuid::text)`,
  [event, randomUUID(), owner.id]);
  await pool.query('INSERT INTO notice_outbox(event_id) VALUES($1) ON CONFLICT DO NOTHING', [event]);
  await pool.query("SELECT operational_heartbeat('notice',true)");
  await pool.query("SELECT operational_heartbeat('image',true)");
  const health = (await call('/admin/reconciliation/health', admin)).body;
  assert.ok(health.workers.find(row => row.component === 'monitor').stale);
  assert.ok(health.workers.find(row => row.component === 'notice').delayed);
  assert.equal(health.workers.find(row => row.component === 'image').failed, false);
  assert.ok(health.api.some(row => row.operation === 'request' && row.slow));
  await pool.query("SELECT operational_heartbeat('image',false)");
  const failedHealth = (await call('/admin/reconciliation/health', admin)).body;
  assert.equal(failedHealth.workers.find(row => row.component === 'image').failed, true);
  await pool.query("SELECT operational_heartbeat('image',true)");
});

test('独立持久审计在数据库不可用时落盘，恢复重放去重且健康呈现真实滞后与慢请求', async () => {
  const { persistEvent, importAudit, observeWorker, flushAudit } = await import('../apps/api/dist/operations/audit.js');
  const { readFileSync, readdirSync, mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const directory = mkdtempSync(join(tmpdir(), 'gridline-audit-test-'));
  const previous = process.env.OPERATIONAL_AUDIT_DIR;
  process.env.OPERATIONAL_AUDIT_DIR = directory;
  const offline = new pg.Pool({ host: '127.0.0.1', port: 1, connectionTimeoutMillis: 100 });
  try {
    await assert.rejects(observeWorker(offline, 'rental', async () => { await offline.query('SELECT 1'); return []; }));
    assert.equal(readdirSync(directory).length, 1);
    const eventFile = join(directory, readdirSync(directory)[0]);
    const event = readFileSync(eventFile, 'utf8');
    assert.equal(JSON.parse(event).outcome, 'error');
    assert.ok(!event.includes('password'));
    await importAudit(pool);
    writeFileSync(eventFile, event);
    await importAudit(pool);
    assert.equal((await pool.query('SELECT count(*)::int n FROM operational_events WHERE id=$1', [JSON.parse(event).id])).rows[0].n, 1);
    persistEvent({ component: 'api', operation: 'purchase', outcome: 'ok', durationMs: 6001, requestId: randomUUID() });
    await importAudit(pool);
    await pool.query("SELECT operational_heartbeat('rental',true)");
    const health = await call('/admin/reconciliation/health', admin);
    assert.equal(health.status, 200, JSON.stringify(health.body));
    assert.ok(health.body.api.some(row => row.operation === 'purchase' && row.requests > 0));
    assert.ok(health.body.workers.some(row => row.component === 'notice'));
  } finally {
    await offline.end();
    await flushAudit();
    if (previous === undefined) delete process.env.OPERATIONAL_AUDIT_DIR; else process.env.OPERATIONAL_AUDIT_DIR = previous;
    rmSync(directory, { recursive: true, force: true });
  }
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
  rmSync(auditDirectory, { recursive: true, force: true });
});
