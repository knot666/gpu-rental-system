import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac, randomBytes, randomUUID, scrypt as scryptCallback } from 'node:crypto';
import { isValidAuthPassword, normalizeAuthEmail } from '@gridline/contracts/auth-input.mjs';
import pg from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) throw new Error('集成测试要求 TEST_DATABASE_URL 指向独立的 PostgreSQL 18 测试库');
process.env.MIGRATION_DATABASE_URL = databaseUrl;
process.env.APP_ORIGIN = 'http://localhost:5173';
process.env.SESSION_SECRET = 'integration-test-only-'.repeat(3);
process.env.PORT = '3000';

let app; let pool; let runtimePool; let runtimeRole; let base; let student; let other; let admin;
const password = 'TestPassword' + '-2026!';

async function hashPassword(plain) {
  const salt = randomBytes(32);
  const hash = await new Promise((resolve, reject) => scryptCallback(plain, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, value) => error ? reject(error) : resolve(value)));
  return `scrypt$16384$8$1$${salt.toString('base64')}$${hash.toString('base64')}`;
}
async function seed(email, role) {
  const id = randomUUID();
  await pool.query('INSERT INTO auth_users(id,email,password_hash) VALUES ($1,$2,$3)', [id, email, await hashPassword(password)]);
  await pool.query('INSERT INTO auth_user_roles(user_id,role) VALUES ($1,$2)', [id, role]);
  return { id, email, role };
}
async function request(path, { method = 'GET', cookie, csrf, origin = 'http://localhost:5173', body, extraHeaders = {} } = {}) {
  const headers = { ...extraHeaders };
  if (cookie) headers.Cookie = cookie;
  if (csrf) headers['X-CSRF-Token'] = csrf;
  if (origin) headers.Origin = origin;
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${base}/api/v1${path}`, { method, headers, body: body && JSON.stringify(body) });
  const json = await response.json();
  return { response, json };
}
async function signIn(email, pass = password, extraHeaders = {}) {
  const bootstrap = await request('/auth/csrf');
  const loginCookie = bootstrap.response.headers.getSetCookie()[0].split(';')[0];
  const result = await request('/auth/login', { method: 'POST', cookie: loginCookie, csrf: bootstrap.json.csrfToken, body: { email, password: pass }, extraHeaders });
  return { ...result, cookie: result.response.headers.getSetCookie()[0]?.split(';')[0] };
}
function rateKey(kind, value) {
  return createHmac('sha256', process.env.SESSION_SECRET).update(`${kind}:${value}`).digest();
}
function assertError(result, status, code) {
  assert.equal(result.response.status, status);
  assert.equal(result.json.code, code);
  assert.equal(typeof result.json.message, 'string');
  assert.equal(typeof result.json.requestId, 'string');
  assert.ok(result.json.requestId.length > 0);
  assert.equal(result.json.details, null);
}

before(async () => {
  pool = new pg.Pool({ connectionString: databaseUrl });
  const dbName = (await pool.query('SELECT current_database() AS name')).rows[0].name;
  assert.ok(dbName.endsWith('_test'), '拒绝清理非 *_test 数据库');
  const version = Number((await pool.query('SHOW server_version_num')).rows[0].server_version_num);
  assert.ok(version >= 180000 && version < 190000, '必须是 PostgreSQL 18');
  execFileSync(process.execPath, ['scripts/migrate.mjs'], { env: { ...process.env, MIGRATION_DATABASE_URL: databaseUrl }, stdio: 'pipe' });
  await pool.query('TRUNCATE auth_audit,auth_login_attempts,auth_sessions,auth_emergency_grants,auth_user_roles,auth_users CASCADE');
  runtimeRole = `gridline_it_${randomBytes(6).toString('hex')}`;
  const runtimePassword = randomBytes(32).toString('hex');
  await pool.query(`CREATE ROLE ${runtimeRole} LOGIN PASSWORD '${runtimePassword}'`);
  await pool.query(`GRANT gridline_runtime TO ${runtimeRole}`);
  const runtimeUrl = new URL(databaseUrl);
  runtimeUrl.username = runtimeRole;
  runtimeUrl.password = runtimePassword;
  process.env.DATABASE_URL = runtimeUrl.toString();
  runtimePool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  student = await seed('student@example.test', 'student');
  other = await seed('other@example.test', 'student');
  admin = await seed('admin@example.test', 'admin');
  const { start } = await import('../apps/api/dist/main.js');
  app = await start(0);
  base = await app.getUrl();
});
after(async () => {
  if (app) await app.close();
  if (runtimePool) await runtimePool.end();
  if (pool) {
    await pool.query('DELETE FROM auth_login_attempts');
    if (runtimeRole) await pool.query(`DROP ROLE ${runtimeRole}`);
    await pool.end();
  }
});

test('未登录 API 和受保护深链拒绝访问，错误结构统一', async () => {
  assertError(await request('/auth/me'), 401, 'UNAUTHENTICATED');
  assertError(await request(`/access/ownership/${student.id}`), 401, 'UNAUTHENTICATED');
});

test('学生与管理员登录，角色来自数据库，旧会话轮换失效', async () => {
  const first = await signIn(student.email);
  assert.equal(first.response.status, 201);
  assert.equal(first.json.user.role, 'student');
  assert.equal(first.json.user.id, student.id);
  assert.equal((await request('/auth/me', { cookie: first.cookie })).response.status, 200);
  const second = await signIn(student.email);
  assert.equal(second.response.status, 201);
  assertError(await request('/auth/me', { cookie: first.cookie }), 401, 'UNAUTHENTICATED');
  assert.equal((await request('/auth/me', { cookie: second.cookie })).response.status, 200);
  const replaced = await pool.query("SELECT count(*)::int AS n FROM auth_audit WHERE event='session_replaced' AND target_user_id=$1", [student.id]);
  assert.ok(replaced.rows[0].n >= 1);
  const a = await signIn(admin.email);
  assert.equal(a.json.user.role, 'admin');
  assert.equal(a.json.user.emergencyAccess, false);
});

test('登出、会话过期、旧令牌重放均为 401', async () => {
  const current = await signIn(other.email);
  const logout = await request('/auth/logout', { method: 'POST', cookie: current.cookie, csrf: current.json.csrfToken });
  assert.equal(logout.response.status, 201);
  assertError(await request('/auth/me', { cookie: current.cookie }), 401, 'UNAUTHENTICATED');
  const expired = await signIn(other.email);
  await pool.query('UPDATE auth_sessions SET created_at=clock_timestamp()-interval \'9 hours\', expires_at=clock_timestamp()-interval \'1 second\' WHERE user_id=$1', [other.id]);
  assertError(await request('/auth/me', { cookie: expired.cookie }), 401, 'UNAUTHENTICATED');
});

test('对象归属在读写前检查；管理员也不可读学生私有对象', async () => {
  const s = await signIn(student.email);
  const a = await signIn(admin.email);
  const beforeAudit = Number((await pool.query('SELECT count(*)::int AS n FROM auth_audit')).rows[0].n);
  assert.equal((await request(`/access/ownership/${student.id}`, { cookie: s.cookie })).response.status, 200);
  assertError(await request(`/access/ownership/${other.id}`, { cookie: s.cookie }), 404, 'NOT_FOUND');
  assertError(await request(`/access/ownership/${other.id}`, { method: 'PUT', cookie: s.cookie, csrf: s.json.csrfToken }), 404, 'NOT_FOUND');
  assertError(await request(`/access/ownership/${student.id}`, { cookie: a.cookie }), 404, 'NOT_FOUND');
  assert.equal(Number((await pool.query('SELECT count(*)::int AS n FROM auth_audit')).rows[0].n), beforeAudit);
});

test('普通管理员无紧急权限，学生无管理员权限', async () => {
  const s = await signIn(student.email);
  const a = await signIn(admin.email);
  assertError(await request('/access/admin', { cookie: s.cookie }), 403, 'FORBIDDEN');
  assert.equal((await request('/access/admin', { cookie: a.cookie })).response.status, 200);
  assertError(await request('/access/emergency', { cookie: a.cookie }), 403, 'EMERGENCY_FORBIDDEN');
  await pool.query('INSERT INTO auth_emergency_grants(user_id,granted_by) VALUES ($1,$2)', [admin.id, admin.id]);
  assert.equal((await request('/access/emergency', { cookie: a.cookie })).response.status, 200);
  await pool.query('UPDATE auth_emergency_grants SET revoked_at=clock_timestamp() WHERE user_id=$1', [admin.id]);
  assertError(await request('/access/emergency', { cookie: a.cookie }), 403, 'EMERGENCY_FORBIDDEN');
});

test('缺失、伪造 CSRF 及跨来源写请求在副作用前拒绝', async () => {
  const current = await signIn(other.email);
  const auditBefore = Number((await pool.query('SELECT count(*)::int AS n FROM auth_audit')).rows[0].n);
  assertError(await request('/auth/logout', { method: 'POST', cookie: current.cookie }), 403, 'CSRF_REJECTED');
  assertError(await request('/auth/logout', { method: 'POST', cookie: current.cookie, csrf: 'forged' }), 403, 'CSRF_REJECTED');
  assertError(await request('/auth/logout', { method: 'POST', cookie: current.cookie, csrf: current.json.csrfToken, origin: 'https://evil.example' }), 403, 'CSRF_REJECTED');
  assert.equal((await request('/auth/me', { cookie: current.cookie })).response.status, 200);
  assert.equal(Number((await pool.query('SELECT count(*)::int AS n FROM auth_audit')).rows[0].n), auditBefore);
});

test('登录写请求也要求来源与预登录 CSRF 令牌', async () => {
  const bootstrap = await request('/auth/csrf');
  const cookie = bootstrap.response.headers.getSetCookie()[0].split(';')[0];
  const body = { email: student.email, password };
  assertError(await request('/auth/login', { method: 'POST', cookie, body }), 403, 'CSRF_REJECTED');
  assertError(await request('/auth/login', { method: 'POST', cookie, csrf: 'forged', body }), 403, 'CSRF_REJECTED');
  assertError(await request('/auth/login', { method: 'POST', cookie, csrf: bootstrap.json.csrfToken, origin: 'https://evil.example', body }), 403, 'CSRF_REJECTED');
});

test('建号、API 与表单共用的邮箱及密码边界', async () => {
  assert.equal(normalizeAuthEmail('  User@Example.TEST  '), 'user@example.test');
  for (const invalid of ['', 'plainaddress', 'a@@example.test', 'a@-example.test', 'a@example..test', 'a'.repeat(255) + '@example.test']) {
    assert.equal(normalizeAuthEmail(invalid), null);
    assertError(await signIn(invalid), 400, 'INVALID_INPUT');
  }
  const longestEmail = `${'a'.repeat(241)}@example.test`;
  assert.equal(longestEmail.length, 254);
  assert.equal(normalizeAuthEmail(longestEmail), longestEmail);
  assertError(await signIn(longestEmail), 401, 'INVALID_CREDENTIALS');
  for (const invalid of ['x'.repeat(11), 'x'.repeat(1025), '😀'.repeat(513)]) {
    assert.equal(isValidAuthPassword(invalid), false);
    assertError(await signIn(`boundary-${randomUUID()}@example.test`, invalid), 400, 'INVALID_INPUT');
  }
  for (const valid of ['x'.repeat(12), 'x'.repeat(1024), '😀'.repeat(512)]) {
    assert.equal(isValidAuthPassword(valid), true);
    assertError(await signIn(`boundary-${randomUUID()}@example.test`, valid), 401, 'INVALID_CREDENTIALS');
  }
});

test('错误凭据统一且连续失败受数据库限流', async () => {
  for (let i = 0; i < 5; i++) assertError(await signIn('missing@example.test', 'wrong-password'), 401, 'INVALID_CREDENTIALS');
  assertError(await signIn('missing@example.test', 'wrong-password'), 429, 'RATE_LIMITED');
});

test('数据库拒绝篡改审计记录与给学生授予紧急权限', async () => {
  await assert.rejects(pool.query("UPDATE auth_audit SET event='logout' WHERE event='login_success'"), /immutable/);
  await assert.rejects(pool.query('INSERT INTO auth_emergency_grants(user_id,granted_by) VALUES ($1,$2)', [student.id, admin.id]), /foreign key/);
});

test('Cookie 具备完整安全属性，已有账号错密有目标审计且不含凭据', async () => {
  const bootstrap = await request('/auth/csrf');
  const preCookie = bootstrap.response.headers.getSetCookie()[0];
  for (const attribute of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) assert.match(preCookie, new RegExp(attribute, 'i'));
  const bad = await signIn(student.email, 'incorrect-password');
  assertError(bad, 401, 'INVALID_CREDENTIALS');
  const audit = await pool.query("SELECT target_user_id,target_key_hash FROM auth_audit WHERE event='login_failure' ORDER BY occurred_at DESC LIMIT 1");
  assert.equal(audit.rows[0].target_user_id, student.id);
  assert.ok(Buffer.isBuffer(audit.rows[0].target_key_hash));
  assert.equal(audit.rows[0].target_key_hash.length, 32);
  const good = await signIn(student.email);
  assert.equal(good.response.status, 201);
  const sessionCookie = good.response.headers.getSetCookie().find(value => value.startsWith('__Host-gridline_session='));
  for (const attribute of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) assert.match(sessionCookie, new RegExp(attribute, 'i'));
  assert.equal(sessionCookie.includes(password), false);
});

test('并发错误登录在真实 PostgreSQL 中原子占用账号额度', async () => {
  const email = `parallel-${randomUUID()}@example.test`;
  const results = await Promise.all(Array.from({ length: 10 }, () => signIn(email, 'incorrect-password')));
  assert.equal(results.filter(result => result.response.status === 401).length, 5);
  assert.equal(results.filter(result => result.response.status === 429).length, 5);
  const attempt = await pool.query('SELECT failures FROM auth_login_attempts WHERE key_hash=$1', [rateKey('account', email)]);
  assert.equal(attempt.rows[0].failures, 5);
  const limitedAudit = await pool.query("SELECT count(*)::int AS n FROM auth_audit WHERE event='login_rate_limited' AND target_key_hash=$1", [rateKey('account', email)]);
  assert.equal(limitedAudit.rows[0].n, 5);
});

test('不同账号的并发错误登录在真实 PostgreSQL 中原子占用来源额度', async () => {
  const sourceKey = rateKey('ip', '127.0.0.1');
  const prior = (await pool.query('SELECT failures,window_started_at,blocked_until FROM auth_login_attempts WHERE key_hash=$1', [sourceKey])).rows[0];
  assert.ok(prior);
  try {
    await pool.query(`UPDATE auth_login_attempts SET failures=95,window_started_at=clock_timestamp(),blocked_until=NULL WHERE key_hash=$1`, [sourceKey]);
    const results = await Promise.all(Array.from({ length: 10 }, (_, index) =>
      signIn(`source-parallel-${index}-${randomUUID()}@example.test`, 'incorrect-password')));
    assert.equal(results.filter(result => result.response.status === 401).length, 5);
    assert.equal(results.filter(result => result.response.status === 429).length, 5);
    const attempt = await pool.query('SELECT failures FROM auth_login_attempts WHERE key_hash=$1', [sourceKey]);
    assert.equal(attempt.rows[0].failures, 100);
  } finally {
    await pool.query('UPDATE auth_login_attempts SET failures=$2,window_started_at=$3,blocked_until=$4 WHERE key_hash=$1',
      [sourceKey, prior.failures, prior.window_started_at, prior.blocked_until]);
  }
});

test('受限运行账号不能清空、篡改审计或禁用触发器', async () => {
  const identity = await runtimePool.query('SELECT current_user AS name');
  assert.equal(identity.rows[0].name, runtimeRole);
  await assert.rejects(runtimePool.query('TRUNCATE auth_audit'), /permission denied/);
  await assert.rejects(runtimePool.query("UPDATE auth_audit SET event='logout'"), /permission denied/);
  await assert.rejects(runtimePool.query('DELETE FROM auth_audit'), /permission denied/);
  await assert.rejects(runtimePool.query('ALTER TABLE auth_audit DISABLE TRIGGER auth_audit_no_update_delete'), /must be owner|permission denied/);
  await assert.rejects(runtimePool.query('ALTER TABLE auth_audit DROP CONSTRAINT auth_audit_event_check'), /must be owner|permission denied/);
  await assert.rejects(runtimePool.query('SET ROLE gridline'), /permission denied|does not exist/);
});

test('转发头仅在明确可信代理边界内影响客户端 IP', async () => {
  const forged = `forged-${randomUUID()}@example.test`;
  assertError(await signIn(forged, 'incorrect-password', { 'X-Forwarded-For': '198.51.100.15' }), 401, 'INVALID_CREDENTIALS');
  const ignored = await pool.query('SELECT 1 FROM auth_login_attempts WHERE key_hash=$1', [rateKey('ip', '198.51.100.15')]);
  assert.equal(ignored.rowCount, 0);
  const direct = await pool.query('SELECT 1 FROM auth_login_attempts WHERE key_hash=$1', [rateKey('ip', '127.0.0.1')]);
  assert.equal(direct.rowCount, 1);

  process.env.TRUSTED_PROXY_CIDRS = '127.0.0.1/32';
  const { start } = await import('../apps/api/dist/main.js');
  const proxyApp = await start(0);
  const previousBase = base;
  base = await proxyApp.getUrl();
  try {
    assertError(await signIn(`proxy-a-${randomUUID()}@example.test`, 'incorrect-password',
      { 'X-Forwarded-For': '192.0.2.1, 203.0.113.10' }), 401, 'INVALID_CREDENTIALS');
    assertError(await signIn(`proxy-b-${randomUUID()}@example.test`, 'incorrect-password',
      { 'X-Forwarded-For': '203.0.113.11' }), 401, 'INVALID_CREDENTIALS');
    assert.equal((await pool.query('SELECT 1 FROM auth_login_attempts WHERE key_hash=$1', [rateKey('ip', '203.0.113.10')])).rowCount, 1);
    assert.equal((await pool.query('SELECT 1 FROM auth_login_attempts WHERE key_hash=$1', [rateKey('ip', '203.0.113.11')])).rowCount, 1);
    assert.equal((await pool.query('SELECT 1 FROM auth_login_attempts WHERE key_hash=$1', [rateKey('ip', '192.0.2.1')])).rowCount, 0);
  } finally {
    base = previousBase;
    await proxyApp.close();
    delete process.env.TRUSTED_PROXY_CIDRS;
  }
});

test('成功登录在来源临界值释放本次预占，保留历史失败且不误伤共享来源用户', async () => {
  const sourceKey = rateKey('ip', '127.0.0.1');
  const prior = (await pool.query('SELECT failures,window_started_at,blocked_until FROM auth_login_attempts WHERE key_hash=$1', [sourceKey])).rows[0];
  assert.ok(prior);
  try {
    await pool.query(`UPDATE auth_login_attempts SET failures=99,window_started_at=clock_timestamp(),blocked_until=NULL WHERE key_hash=$1`, [sourceKey]);
    for (const user of [student, other, admin, student]) {
      assert.equal((await signIn(user.email)).response.status, 201);
      const current = (await pool.query('SELECT failures,blocked_until FROM auth_login_attempts WHERE key_hash=$1', [sourceKey])).rows[0];
      assert.equal(current.failures, 99);
      assert.equal(current.blocked_until, null);
    }
  } finally {
    await pool.query('UPDATE auth_login_attempts SET failures=$2,window_started_at=$3,blocked_until=$4 WHERE key_hash=$1',
      [sourceKey, prior.failures, prior.window_started_at, prior.blocked_until]);
  }
});

test('成功与失败请求并发时来源只累计失败且仍维持原子上限', async () => {
  const sourceKey = rateKey('ip', '127.0.0.1');
  const prior = (await pool.query('SELECT failures,window_started_at,blocked_until FROM auth_login_attempts WHERE key_hash=$1', [sourceKey])).rows[0];
  assert.ok(prior);
  try {
    await pool.query(`UPDATE auth_login_attempts SET failures=96,window_started_at=clock_timestamp(),blocked_until=NULL WHERE key_hash=$1`, [sourceKey]);
    const attempts = await Promise.all([
      signIn(student.email), signIn(other.email),
      signIn(`mixed-${randomUUID()}@example.test`, 'incorrect-password'),
      signIn(`mixed-${randomUUID()}@example.test`, 'incorrect-password'),
    ]);
    assert.equal(attempts.filter(result => result.response.status === 201).length, 2);
    assert.equal(attempts.filter(result => result.response.status === 401).length, 2);
    const current = (await pool.query('SELECT failures,blocked_until FROM auth_login_attempts WHERE key_hash=$1', [sourceKey])).rows[0];
    assert.equal(current.failures, 98);
    assert.equal(current.blocked_until, null);
  } finally {
    await pool.query('UPDATE auth_login_attempts SET failures=$2,window_started_at=$3,blocked_until=$4 WHERE key_hash=$1',
      [sourceKey, prior.failures, prior.window_started_at, prior.blocked_until]);
  }
});

test('来源额度在真实数据库中到达上限后拒绝后续账号尝试', async () => {
  await pool.query(`UPDATE auth_login_attempts SET failures=99,window_started_at=clock_timestamp(),blocked_until=NULL WHERE key_hash=$1`, [rateKey('ip', '127.0.0.1')]);
  assertError(await signIn(`source-a-${randomUUID()}@example.test`, 'incorrect-password'), 401, 'INVALID_CREDENTIALS');
  assertError(await signIn(`source-b-${randomUUID()}@example.test`, 'incorrect-password'), 429, 'RATE_LIMITED');
});
