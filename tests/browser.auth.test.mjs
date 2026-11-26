import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { randomBytes, randomUUID, scrypt as scryptCallback } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { chromium } from 'playwright-core';
import { createServer as createViteServer } from 'vite';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) throw new Error('浏览器测试要求 TEST_DATABASE_URL 指向独立的 PostgreSQL 18 *_test 数据库');
const evidence = resolve('_bmad-output/implementation-artifacts/visual-evidence/story-1-1');
const v4Prototype = resolve('_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console-visual-v4.html');
const password = 'BrowserTestPassword-2026!';
const suffix = randomBytes(6).toString('hex');
const runtimeRole = `gridline_browser_${suffix}`;
const runtimePassword = randomBytes(32).toString('hex');
let pool, app, vite, browser, context, origin, student, admin;

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' ? address.port : undefined;
      server.close(error => error ? reject(error) : resolvePort(port));
    });
  });
}
function hashPassword(plain) {
  const salt = randomBytes(32);
  return new Promise((resolveHash, reject) => scryptCallback(plain, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
    (error, value) => error ? reject(error) : resolveHash(`scrypt$16384$8$1$${salt.toString('base64')}$${value.toString('base64')}`)));
}
async function seed(email, role) {
  const id = randomUUID();
  await pool.query('INSERT INTO auth_users(id,email,password_hash) VALUES ($1,$2,$3)', [id, email, await hashPassword(password)]);
  await pool.query('INSERT INTO auth_user_roles(user_id,role) VALUES ($1,$2)', [id, role]);
  return { id, email, role };
}
async function newPage() {
  await context.clearCookies();
  const page = await context.newPage();
  await page.goto(`${origin}/login`);
  await page.getByRole('heading', { name: '登录 GRIDLINE' }).waitFor();
  return page;
}
async function login(page, account, secret = password) {
  await page.getByLabel('电子邮箱').fill(account.email);
  await page.getByLabel('密码').fill(secret);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByRole('heading', { name: account.role === 'admin' ? '管理员工作区' : '学生工作区' }).waitFor();
  assert.equal(new URL(page.url()).pathname, account.role === 'admin' ? '/admin' : '/student');
}

function provision(email, role, secret) {
  return spawnSync('python3', ['tests/create-user-pty.py', process.execPath, email, role], {
    env: { ...process.env, MIGRATION_DATABASE_URL: databaseUrl }, input: secret, encoding: 'utf8', timeout: 30_000,
  });
}

before(async () => {
  pool = new pg.Pool({ connectionString: databaseUrl });
  const database = (await pool.query('SELECT current_database() AS name')).rows[0].name;
  assert.ok(database.endsWith('_test'), '浏览器测试拒绝使用非 *_test 数据库');
  const version = Number((await pool.query('SHOW server_version_num')).rows[0].server_version_num);
  assert.ok(version >= 180000 && version < 190000, '浏览器测试必须使用 PostgreSQL 18');
  execFileSync(process.execPath, ['scripts/migrate.mjs'], { env: { ...process.env, MIGRATION_DATABASE_URL: databaseUrl }, stdio: 'pipe' });
  await pool.query(`CREATE ROLE ${runtimeRole} LOGIN PASSWORD '${runtimePassword}'`);
  await pool.query(`GRANT gridline_runtime TO ${runtimeRole}`);
  const runtimeUrl = new URL(databaseUrl);
  runtimeUrl.username = runtimeRole;
  runtimeUrl.password = runtimePassword;
  process.env.DATABASE_URL = runtimeUrl.toString();
  const webPort = await freePort();
  const apiPort = await freePort();
  origin = `http://127.0.0.1:${webPort}`;
  process.env.APP_ORIGIN = origin;
  process.env.SESSION_SECRET = `browser-test-only-${randomBytes(32).toString('hex')}`;
  process.env.PORT = String(apiPort);
  process.env.TRUSTED_PROXY_CIDRS = '';
  student = await seed(`browser.student.${suffix}@example.test`, 'student');
  admin = await seed(`browser.admin.${suffix}@example.test`, 'admin');
  const { start } = await import('../apps/api/dist/main.js');
  app = await start(apiPort);
  vite = await createViteServer({ configFile: false, root: resolve('apps/web'), plugins: [(await import('@vitejs/plugin-react')).default()],
    server: { host: '127.0.0.1', port: webPort, strictPort: true, proxy: { '/api': `http://127.0.0.1:${apiPort}` } }, logLevel: 'error' });
  await vite.listen();
  try {
    browser = await chromium.launch(process.env.CHROME_PATH
      ? { executablePath: process.env.CHROME_PATH, headless: true }
      : { channel: 'chrome', headless: true });
  } catch (cause) {
    throw new Error(`无法启动系统 Chrome；请安装正式 Chrome 或设置 CHROME_PATH。${cause instanceof Error ? cause.message : ''}`);
  }
  context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light', locale: 'zh-CN' });
  await mkdir(evidence, { recursive: true });
});

after(async () => {
  await context?.close();
  await browser?.close();
  await vite?.close();
  await app?.close();
  if (pool) {
    // Synthetic browser fixtures are isolated to a guarded *_test database.
    if (student && admin) await pool.query('TRUNCATE auth_audit,auth_login_attempts,auth_sessions,auth_emergency_grants,auth_user_roles,auth_users CASCADE');
    await pool.query(`DROP ROLE IF EXISTS ${runtimeRole}`);
    await pool.end();
  }
});

test('真实 Chrome：登录表单、学生导航、V4 视觉证据', async () => {
  const page = await newPage();
  assert.equal(await page.getByText('会话已失效，请重新登录。').count(), 0);
  await page.screenshot({ path: resolve(evidence, 'login-current-light-1280x800.png') });
  await login(page, student);
  assert.ok(await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '学生工作区' }).isVisible());
  assert.equal(await page.getByRole('button', { name: '管理员工作区' }).count(), 0);
  await page.screenshot({ path: resolve(evidence, 'student-current-light-1280x800.png') });
  await page.goto(`${origin}/admin`);
  await page.getByRole('heading', { name: '无权访问此页面' }).waitFor();
  await page.getByRole('button', { name: '返回我的工作区' }).click();
  await page.getByRole('heading', { name: '学生工作区' }).waitFor();
  await page.close();
});

test('真实 Chrome：管理员导航与受保护页面', async () => {
  const page = await newPage();
  await login(page, admin);
  assert.ok(await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '管理员工作区' }).isVisible());
  assert.equal(await page.getByRole('button', { name: '学生工作区' }).count(), 0);
  await page.screenshot({ path: resolve(evidence, 'admin-current-light-1280x800.png') });
  await page.goto(`${origin}/student`);
  await page.getByRole('heading', { name: '无权访问此页面' }).waitFor();
  await page.close();
});

test('建号命令按同一边界校验，所建账号在真实 Chrome 中登录', async () => {
  const invalidEmail = `bad@@example.test`;
  const rejectedEmail = spawnSync(process.execPath, ['scripts/create-user.mjs', invalidEmail, 'student'], {
    env: { ...process.env, MIGRATION_DATABASE_URL: databaseUrl }, encoding: 'utf8', timeout: 30_000,
  });
  assert.notEqual(rejectedEmail.status, 0);
  assert.match(rejectedEmail.stderr, /邮箱格式无效/);
  const overlongEmail = `${'a'.repeat(242)}@example.test`;
  const rejectedLength = spawnSync(process.execPath, ['scripts/create-user.mjs', overlongEmail, 'student'], {
    env: { ...process.env, MIGRATION_DATABASE_URL: databaseUrl }, encoding: 'utf8', timeout: 30_000,
  });
  assert.notEqual(rejectedLength.status, 0);
  assert.match(rejectedLength.stderr, /邮箱格式无效/);
  const email = `Script.User.${suffix}@EXAMPLE.TEST`;
  for (const invalid of ['x'.repeat(11), 'x'.repeat(1025)]) {
    const rejected = provision(email, 'student', invalid);
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stdout, /密码长度必须为 12–1024 个字符/);
  }
  assert.equal((await pool.query('SELECT 1 FROM auth_users WHERE email=$1', [email.toLowerCase()])).rowCount, 0);

  const minimumPassword = 'x'.repeat(12);
  assert.equal(minimumPassword.length, 12);
  const created = provision(email, 'student', minimumPassword);
  assert.equal(created.status, 0, created.stdout + created.stderr);
  const account = { email: email.toLowerCase(), role: 'student' };
  assert.equal((await pool.query('SELECT 1 FROM auth_users WHERE email=$1', [account.email])).rowCount, 1);
  const page = await newPage();
  await login(page, account, minimumPassword);
  await page.close();

  const longestEmail = `${'a'.repeat(241)}@example.test`;
  const maximumPassword = 'x'.repeat(1024);
  const createdAtMaximum = provision(longestEmail, 'student', maximumPassword);
  assert.equal(createdAtMaximum.status, 0, createdAtMaximum.stdout + createdAtMaximum.stderr);
  const edgePage = await newPage();
  await login(edgePage, { email: longestEmail, role: 'student' }, maximumPassword);
  await edgePage.close();
});

test('真实 Chrome：401 会话失效与网络故障分别处理', async () => {
  const page = await newPage();
  await login(page, student);
  await pool.query("UPDATE auth_sessions SET created_at=clock_timestamp()-interval '9 hours', expires_at=clock_timestamp()-interval '1 second' WHERE user_id=$1", [student.id]);
  await page.evaluate(() => globalThis.dispatchEvent(new globalThis.Event('focus')));
  await page.getByRole('heading', { name: '登录 GRIDLINE' }).waitFor();
  await page.getByText('会话已失效，请重新登录。').waitFor();
  assert.equal(new URL(page.url()).pathname, '/login');
  await page.route('**/api/v1/auth/me', route => route.abort('failed'));
  await page.reload();
  await page.getByRole('heading', { name: '暂时无法验证会话' }).waitFor();
  assert.equal(await page.getByRole('heading', { name: '登录 GRIDLINE' }).count(), 0);
  await page.unrouteAll();
  await page.getByRole('button', { name: '重新尝试' }).click();
  await page.getByRole('heading', { name: '登录 GRIDLINE' }).waitFor();
  await page.close();
});

test('真实 Chrome：V4 相同视口与主题的学生、管理员基准截图', async () => {
  const page = await context.newPage();
  await page.goto(pathToFileURL(v4Prototype).toString());
  await page.locator('.app.v4-student').waitFor();
  await page.waitForFunction(() => globalThis.getComputedStyle(globalThis.document.querySelector('.sidebar')).width === '230px');
  await page.screenshot({ path: resolve(evidence, 'student-v4-light-1280x800.png') });
  await page.getByRole('button', { name: /学生视图/ }).click();
  await page.locator('.app.v4-admin').waitFor();
  await page.waitForFunction(() => globalThis.getComputedStyle(globalThis.document.querySelector('.sidebar')).width === '230px');
  await page.screenshot({ path: resolve(evidence, 'admin-v4-light-1280x800.png') });
  await page.close();
});
