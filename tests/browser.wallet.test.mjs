import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { randomBytes, randomUUID, scrypt as scryptCallback } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { chromium } from 'playwright-core';
import { createServer as createViteServer } from 'vite';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) throw new Error('浏览器钱包测试要求独立 PostgreSQL 18 TEST_DATABASE_URL');
const evidence = resolve('_bmad-output/implementation-artifacts/visual-evidence/story-1-3');
const prototypePath = resolve('_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console-visual-v4.html');
const password = 'TestPassword-2026!';
let pool, maintenance, dbName, app, vite, browser, origin, role, users = [];
async function freePort() { return new Promise((resolvePort, reject) => {
  const server = createServer(); server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const address = server.address(); const port = typeof address === 'object' ? address.port : undefined;
    server.close(error => error ? reject(error) : resolvePort(port));
  });
}); }
async function seed(roleName) {
  const id = randomUUID(), email = `wallet.browser.${roleName}.${randomBytes(4).toString('hex')}@example.test`;
  const salt = randomBytes(32);
  const derived = await new Promise((resolveHash, reject) => scryptCallback(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, value) => error ? reject(error) : resolveHash(value)));
  await pool.query('INSERT INTO auth_users(id,email,password_hash) VALUES ($1,$2,$3)', [id, email, `scrypt$16384$8$1$${salt.toString('base64')}$${derived.toString('base64')}`]);
  await pool.query('INSERT INTO auth_user_roles(user_id,role) VALUES ($1,$2)', [id, roleName]);
  const user = { id, email, role: roleName }; users.push(user); return user;
}
async function login(page, user) {
  await page.goto(`${origin}/login`);
  await page.getByLabel('电子邮箱').fill(user.email);
  await page.getByLabel('密码').fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByRole('heading', { name: user.role === 'admin' ? '管理员工作区' : '学生工作区' }).waitFor();
}
before(async () => {
  const rootUrl=new URL(databaseUrl);rootUrl.pathname='/postgres';
  maintenance=new pg.Client({connectionString:rootUrl.toString()});await maintenance.connect();
  dbName=`gridline_wallet_browser_${randomBytes(6).toString('hex')}_test`;
  await maintenance.query(`CREATE DATABASE ${dbName}`);
  const freshUrl=new URL(databaseUrl);freshUrl.pathname=`/${dbName}`;
  pool = new pg.Pool({ connectionString: freshUrl.toString() });
  assert.match((await pool.query('SELECT current_database() AS name')).rows[0].name, /_test$/);
  execFileSync(process.execPath, ['scripts/migrate.mjs'], { env: { ...process.env, MIGRATION_DATABASE_URL: freshUrl.toString() }, stdio: 'pipe' });
  role = `gridline_wallet_browser_${randomBytes(5).toString('hex')}`;
  const secret = randomBytes(32).toString('hex');
  await pool.query(`CREATE ROLE ${role} LOGIN PASSWORD '${secret}'`);
  await pool.query(`GRANT gridline_runtime TO ${role}`);
  const url = new URL(freshUrl); url.username = role; url.password = secret;
  process.env.DATABASE_URL = url.toString();
  const webPort = await freePort(), apiPort = await freePort();
  origin = `http://127.0.0.1:${webPort}`;
  process.env.APP_ORIGIN = origin; process.env.SESSION_SECRET = `wallet-browser-${randomBytes(32).toString('hex')}`;
  process.env.PORT = String(apiPort);
  await seed('student'); await seed('admin');
  const { start } = await import('../apps/api/dist/main.js');
  app = await start(apiPort);
  vite = await createViteServer({ configFile: false, root: resolve('apps/web'), plugins: [(await import('@vitejs/plugin-react')).default()],
    server: { host: '127.0.0.1', port: webPort, strictPort: true, proxy: { '/api': `http://127.0.0.1:${apiPort}` } }, logLevel: 'error' });
  await vite.listen();
  browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH, headless: true } : { channel: 'chrome', headless: true });
  await mkdir(evidence, { recursive: true });
});
after(async () => {
  await browser?.close(); await vite?.close(); await app?.close();
  if (pool) {
    if (role) await pool.query(`DROP ROLE ${role}`);
    await pool.end();
  }
  if(maintenance){if(dbName)await maintenance.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);await maintenance.end();}
});

test('管理员真实页面发放、学生本人余额与 V4 同条件截图', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light', locale: 'zh-CN' });
  const [student, admin] = users;
  const current = await context.newPage();
  await login(current, admin);
  await current.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '余额与对账' }).click();
  await current.getByRole('heading', { name: '余额与对账' }).waitFor();
  await current.getByRole('button', { name: '发放模拟余额' }).click();
  const dialog = current.getByRole('dialog', { name: '发放模拟余额' });
  await dialog.getByRole('textbox', { name: '搜索学生邮箱' }).fill(student.email);
  await dialog.getByLabel('学生', { exact: true }).locator(`option[value="${student.id}"]`).waitFor({ state: 'attached' });
  await dialog.getByLabel('学生', { exact: true }).selectOption(student.id);
  await dialog.getByLabel('金额（币）').fill('123.45');
  await dialog.getByLabel('原因').fill('浏览器验收');
  await dialog.getByRole('button', { name: '确认发放' }).click();
  await current.getByRole('status').filter({ hasText: '已发放 123.45 币' }).waitFor();
  const adminRow = current.locator('.wallet-table tbody tr').first();
  assert.match(await adminRow.textContent(), /\+123\.45 币.*已记账/);
  await adminRow.locator('summary').click();
  assert.ok(await adminRow.getByText(admin.id).isVisible());
  assert.ok(await adminRow.getByRole('button', { name: '复制操作者 ID' }).isVisible());
  await adminRow.locator('summary').click();
  await current.screenshot({ path: resolve(evidence, 'admin-react-ledger-light-1280x800.png'), animations: 'disabled' });
  const prototype = await context.newPage();
  await prototype.goto(pathToFileURL(prototypePath).toString());
  await prototype.getByRole('button', { name: /学生视图/ }).click();
  await prototype.locator('[data-go="ledger"]').first().click();
  await prototype.getByRole('heading', { name: '余额与对账' }).waitFor();
  await prototype.screenshot({ path: resolve(evidence, 'admin-v4-ledger-light-1280x800.png'), animations: 'disabled' });
  await current.getByRole('button', { name: '切换浅色或深色主题' }).click();
  await prototype.locator('.topbar [data-action="theme"]').click();
  await current.screenshot({ path: resolve(evidence, 'admin-react-ledger-dark-1280x800.png'), animations: 'disabled' });
  await prototype.screenshot({ path: resolve(evidence, 'admin-v4-ledger-dark-1280x800.png'), animations: 'disabled' });
  await current.setViewportSize({ width: 655, height: 800 }); await prototype.setViewportSize({ width: 655, height: 800 });
  await current.screenshot({ path: resolve(evidence, 'admin-react-ledger-dark-655x800.png'), animations: 'disabled' });
  await prototype.screenshot({ path: resolve(evidence, 'admin-v4-ledger-dark-655x800.png'), animations: 'disabled' });
  await current.getByRole('button', { name: '切换浅色或深色主题' }).click();
  await prototype.locator('.topbar [data-action="theme"]').click();
  await current.screenshot({ path: resolve(evidence, 'admin-react-ledger-light-655x800.png'), animations: 'disabled' });
  await prototype.screenshot({ path: resolve(evidence, 'admin-v4-ledger-light-655x800.png'), animations: 'disabled' });
  await current.close();
  await context.clearCookies();
  await prototype.setViewportSize({ width: 1280, height: 800 });
  const studentPage = await context.newPage();
  await login(studentPage, student);
  await studentPage.getByText('模拟余额 · 123.45 币').waitFor();
  await studentPage.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '余额与账单' }).click();
  await studentPage.getByRole('heading', { name: '余额与费用。' }).waitFor();
  await studentPage.locator('.v3-bill-stats strong').first().filter({ hasText: '123.45 币' }).waitFor();
  assert.match(await studentPage.locator('.v3-ledger-row:not(.head)').first().textContent(), /模拟余额发放.*浏览器验收.*\+123\.45 币.*已记账/);
  await studentPage.screenshot({ path: resolve(evidence, 'student-react-billing-light-1280x800.png'), animations: 'disabled' });
  await prototype.goto(pathToFileURL(prototypePath).toString());
  await prototype.locator('[data-go="billing"]').first().click();
  await prototype.getByRole('heading', { name: '余额与费用。' }).waitFor();
  await prototype.screenshot({ path: resolve(evidence, 'student-v4-billing-light-1280x800.png'), animations: 'disabled' });
  await studentPage.getByRole('button', { name: '切换浅色或深色主题' }).click();
  await prototype.locator('.topbar [data-action="theme"]').click();
  await studentPage.screenshot({ path: resolve(evidence, 'student-react-billing-dark-1280x800.png'), animations: 'disabled' });
  await prototype.screenshot({ path: resolve(evidence, 'student-v4-billing-dark-1280x800.png'), animations: 'disabled' });
  await studentPage.setViewportSize({ width: 655, height: 800 }); await prototype.setViewportSize({ width: 655, height: 800 });
  await studentPage.screenshot({ path: resolve(evidence, 'student-react-billing-dark-655x800.png'), animations: 'disabled' });
  await prototype.screenshot({ path: resolve(evidence, 'student-v4-billing-dark-655x800.png'), animations: 'disabled' });
  await studentPage.getByRole('button', { name: '切换浅色或深色主题' }).click();
  await prototype.locator('.topbar [data-action="theme"]').click();
  await studentPage.screenshot({ path: resolve(evidence, 'student-react-billing-light-655x800.png'), animations: 'disabled' });
  await prototype.screenshot({ path: resolve(evidence, 'student-v4-billing-light-655x800.png'), animations: 'disabled' });
  await context.close();
});

test('读取失败结束加载并重试，管理员搜索失败恢复与冲正流水负号', async () => {
  const [student, admin] = users;
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'zh-CN' });
  const page = await context.newPage();
  await login(page, student);
  await page.route('**/api/v1/wallet/me', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{"code":"DOWN","message":"暂不可用"}' }));
  await page.route('**/api/v1/wallet/me/records', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }));
  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '余额与账单' }).click();
  await page.getByText('余额读取失败，当前金额不可用。').waitFor();
  await page.getByText('流水读取失败，请重试。').waitFor();
  assert.equal(await page.getByText('正在读取流水…').count(), 0);
  await page.unroute('**/api/v1/wallet/me'); await page.unroute('**/api/v1/wallet/me/records');
  await page.getByRole('button', { name: '重试余额' }).click();
  await page.locator('.v3-bill-stats strong').first().filter({ hasText: '123.45 币' }).waitFor();
  // 余额恢复会重新触发流水请求，避免与自动恢复时消失的重试按钮竞态。
  await page.locator('.v3-ledger-row:not(.head)').first().waitFor();
  await context.clearCookies();
  await login(page, admin);
  await page.route('**/api/v1/admin/wallet/recipients?*', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }));
  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '余额与对账' }).click();
  await page.getByRole('button', { name: '发放模拟余额' }).click();
  await page.getByText('学生列表读取失败。').waitFor();
  await page.unroute('**/api/v1/admin/wallet/recipients?*');
  await page.getByRole('button', { name: '重试学生列表' }).click();
  await page.getByRole('dialog').getByRole('textbox', { name: '搜索学生邮箱' }).fill(student.email);
  await page.getByRole('dialog').getByLabel('学生', { exact: true }).locator('option').filter({ hasText: student.email }).waitFor({ state: 'attached' });
  await page.getByRole('button', { name: '取消' }).click();
  const csrf = (await (await page.request.get(`${origin}/api/v1/auth/me`)).json()).csrfToken;
  const original = (await (await page.request.get(`${origin}/api/v1/admin/wallet/records`)).json()).records
    .find(row => row.targetUserId === student.id && row.kind === 'initial_grant');
  const reversal = await page.request.post(`${origin}/api/v1/admin/wallet/reversals`, { headers: {
    Origin: origin, 'X-CSRF-Token': csrf, 'Idempotency-Key': randomUUID(),
  }, data: { targetUserId: student.id, amountMinor: original.amountMinor, reason: '浏览器冲正', originalTransactionId: original.id } });
  assert.equal(reversal.status(), 201);
  await page.reload();
  await page.locator('.wallet-table tbody tr').first().filter({ hasText: '-123.45 币' }).waitFor();
  assert.match(await page.locator('.wallet-table tbody tr').first().textContent(), /已记账/);
  await context.close();
});
