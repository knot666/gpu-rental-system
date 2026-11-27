import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID, scrypt as scryptCallback } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import pg from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) throw new Error('市场集成测试要求独立 PostgreSQL 18 TEST_DATABASE_URL');
process.env.APP_ORIGIN = 'http://localhost:5173';
process.env.SESSION_SECRET = 'catalog-integration-secret-'.repeat(3);
const password = 'TestPassword-2026!';
let pool, runtime, app, base, role, student, other, admin;
async function seed(roleName) {
  const id = randomUUID(), email = `catalog.${roleName}.${randomBytes(4).toString('hex')}@example.test`, salt = randomBytes(32);
  const encoded = await new Promise((resolve, reject) => scryptCallback(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (err, data) => err ? reject(err) : resolve(data)));
  await pool.query('INSERT INTO auth_users(id,email,password_hash) VALUES ($1,$2,$3)', [id,email,`scrypt$16384$8$1$${salt.toString('base64')}$${encoded.toString('base64')}`]);
  await pool.query('INSERT INTO auth_user_roles(user_id,role) VALUES ($1,$2)', [id,roleName]);
  return { id,email };
}
async function call(path, cookie) {
  const response = await fetch(`${base}/api/v1${path}`, { headers: cookie ? { Cookie: cookie } : {} });
  return { status: response.status, data: await response.json() };
}
async function login(user) {
  const bootstrap = await fetch(`${base}/api/v1/auth/csrf`);
  const json = await bootstrap.json();
  const cookie = bootstrap.headers.getSetCookie()[0].split(';')[0];
  const response = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { Cookie: cookie, Origin: process.env.APP_ORIGIN,
    'X-CSRF-Token': json.csrfToken, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: user.email, password }) });
  assert.equal(response.status, 201);
  return response.headers.getSetCookie()[0].split(';')[0];
}
before(async () => {
  pool = new pg.Pool({ connectionString: databaseUrl });
  assert.match((await pool.query('SELECT current_database() AS name')).rows[0].name, /_test$/);
  execFileSync(process.execPath, ['scripts/migrate.mjs'], { env: { ...process.env, MIGRATION_DATABASE_URL: databaseUrl }, stdio: 'pipe' });
  role = `gridline_catalog_it_${randomBytes(5).toString('hex')}`;
  const secret = randomBytes(32).toString('hex');
  await pool.query(`CREATE ROLE ${role} LOGIN PASSWORD '${secret}'`);
  await pool.query(`GRANT gridline_runtime TO ${role}`);
  const url = new URL(databaseUrl); url.username = role; url.password = secret;
  process.env.DATABASE_URL = url.toString(); runtime = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  student = await seed('student'); other = await seed('student'); admin = await seed('admin');
  const { start } = await import('../apps/api/dist/main.js');
  app = await start(0); base = await app.getUrl();
});
after(async () => {
  await app?.close(); await runtime?.end();
  if (pool) { await pool.query('TRUNCATE auth_audit,auth_login_attempts,auth_sessions,auth_emergency_grants,auth_user_roles,auth_users CASCADE'); if (role) await pool.query(`DROP ROLE ${role}`); await pool.end(); }
});

test('列表、详情同语句快照展示四维、当前价；GPU 售罄仍保留基础余量', async () => {
  const cookie = await login(student);
  const { status, data } = await call('/student/market/servers', cookie);
  assert.equal(status, 200); assert.equal(data.servers.length, 3);
  const sold = data.servers.find(s => s.id === 's02');
  assert.deepEqual(sold.gpu, { total: 4, occupied: 4, available: 0 });
  assert.deepEqual(sold.cpu, { total: 96, occupied: 48, available: 48 });
  assert.deepEqual(sold.memoryGiB, { total: 768, occupied: 384, available: 384 });
  assert.deepEqual(sold.storageGiB, { total: 4000, occupied: 2420, available: 1580 });
  assert.equal(sold.price.gpuHourly, '27.6000');
  assert.ok(Date.parse(data.snapshotAt));
  assert.equal(data.mine.snapshotAt, data.snapshotAt);
  assert.equal(data.mine.userId, student.id);
  const detail = await call('/student/market/servers/s02', cookie);
  assert.equal(detail.status, 200); assert.deepEqual(detail.data.server.gpu, sold.gpu);
  assert.equal((await call('/student/market/servers/no-such-server', cookie)).status, 404);
});

test('本人余额与基础 GPU 额度只读，跨人、管理员和匿名访问拒绝', async () => {
  const cookie = await login(student), adminCookie = await login(admin);
  await pool.query('INSERT INTO wallet_accounts(user_id,balance_minor) VALUES ($1,0) ON CONFLICT DO NOTHING', [student.id]);
  const mine = await call('/student/market/me', cookie);
  assert.equal(mine.status, 200); assert.equal(mine.data.baseGpuLimit, 2);
  assert.equal(mine.data.occupiedGpu, 0); assert.equal(mine.data.balanceMinor, '0');
  assert.equal((await call(`/student/market/users/${other.id}`, cookie)).status, 403);
  assert.equal((await call('/student/market/servers', adminCookie)).status, 403);
  assert.equal((await call('/student/market/me')).status, 401);
  await assert.rejects(runtime.query('UPDATE server_capacity SET gpu_occupied=0 WHERE id=$1', ['s02']), /permission denied/);
  await assert.rejects(runtime.query('INSERT INTO catalog_price_versions(server_id,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly) VALUES ($1,1,1,1,1,1)', ['s02']), /permission denied/);
});

test('价格变化及未来版本：刷新只呈现快照时刻已生效价格，旧快照不回写', async () => {
  const cookie = await login(student);
  const old = (await call('/student/market/servers/s01', cookie)).data.server;
  const future = new Date(Date.now() + 60_000);
  const futureRow = await pool.query(`INSERT INTO catalog_price_versions(server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly)
    VALUES ('s01',$1,99,99,.25,.06,.02) RETURNING id`, [future]);
  try {
    assert.equal((await call('/student/market/servers/s01', cookie)).data.server.price.versionId, old.price.versionId);
    const currentRow = await pool.query(`INSERT INTO catalog_price_versions(server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly)
      VALUES ('s01',clock_timestamp(),9.75,156,.25,.06,.02) RETURNING id`);
    try {
      const fresh = (await call('/student/market/servers/s01', cookie)).data.server;
      assert.equal(fresh.price.gpuHourly, '9.7500'); assert.notEqual(fresh.price.versionId, old.price.versionId);
      assert.equal(old.price.gpuHourly, '8.4000');
    } finally { await pool.query('DELETE FROM catalog_price_versions WHERE id=$1', [currentRow.rows[0].id]); }
  } finally { await pool.query('DELETE FROM catalog_price_versions WHERE id=$1', [futureRow.rows[0].id]); }
});

test('暂停新售保留真实容量和价格快照，数据库约束阻止超额占用', async () => {
  const cookie = await login(student);
  await pool.query("UPDATE server_capacity SET on_sale=false WHERE id='s01'");
  try {
    const row = (await call('/student/market/servers/s01', cookie)).data.server;
    assert.equal(row.onSale, false); assert.equal(row.gpu.available, 3);
    assert.equal(row.price.gpuHourly, '8.4000');
    await assert.rejects(pool.query("UPDATE server_capacity SET gpu_occupied=9 WHERE id='s01'"), /check constraint/);
  } finally { await pool.query("UPDATE server_capacity SET on_sale=true WHERE id='s01'"); }
});

test('100 个并发列表查询 p95 ≤ 2 秒', async () => {
  const cookie = await login(student);
  const durations = await Promise.all(Array.from({ length: 100 }, async () => {
    const start = performance.now();
    const response = await call('/student/market/servers', cookie);
    assert.equal(response.status, 200); return performance.now() - start;
  }));
  durations.sort((a,b) => a-b);
  const p95 = durations[Math.ceil(durations.length * .95)-1];
  console.log(`catalog 100 concurrent queries p95=${p95.toFixed(1)}ms max=${durations.at(-1).toFixed(1)}ms`);
  assert.ok(p95 <= 2000, `p95 ${p95.toFixed(1)}ms exceeds 2s`);
});
