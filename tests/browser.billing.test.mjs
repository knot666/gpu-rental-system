import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { randomBytes, randomUUID, scrypt as scryptCallback } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL, URLSearchParams } from 'node:url';
import pg from 'pg';
import { chromium } from 'playwright-core';
import { createServer as createViteServer } from 'vite';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) throw new Error('浏览器钱包测试要求独立 PostgreSQL 18 TEST_DATABASE_URL');
const evidence = resolve('_bmad-output/implementation-artifacts/visual-evidence/story-9-1');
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
  dbName=`gridline_billing_browser_${randomBytes(6).toString('hex')}_test`;
  await maintenance.query(`CREATE DATABASE ${dbName}`);
  const freshUrl=new URL(databaseUrl);freshUrl.pathname=`/${dbName}`;
  pool = new pg.Pool({ connectionString: freshUrl.toString() });
  assert.match((await pool.query('SELECT current_database() AS name')).rows[0].name, /_test$/);
  execFileSync(process.execPath, ['scripts/migrate.mjs'], { env: { ...process.env, MIGRATION_DATABASE_URL: freshUrl.toString() }, stdio: 'pipe' });
  role = `gridline_billing_browser_${randomBytes(5).toString('hex')}`;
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
  process.env.ENABLE_INTERNAL_RENTAL = 'true';
  process.env.ENABLE_INTERNAL_DAILY_RENTAL = 'true';
  process.env.VITE_INTERNAL_RENTAL = 'true';
  process.env.VITE_INTERNAL_DAILY_RENTAL = 'true';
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

async function api(page, path, body) {
  const auth = await (await page.request.get(origin + '/api/v1/auth/me')).json();
  const response = await page.request.fetch(origin + '/api/v1' + path, {
    method: body === undefined ? 'GET' : 'POST', data: body,
    headers: { Origin: origin, 'X-CSRF-Token': auth.csrfToken, 'Idempotency-Key': randomUUID() },
  });
  const result = await response.json();
  assert.ok(response.ok(), JSON.stringify(result));
  return result;
}

test('真实 Chrome 订单筛选、四类费用明细、关联流水及 V4 浅深窄屏比较', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light', locale: 'zh-CN' });
  const adminContext = await browser.newContext();
  const adminPage = await adminContext.newPage();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await login(adminPage, users[1]);
  await api(adminPage, '/admin/wallet/grants', { targetUserId: users[0].id, amountMinor: '1000000', reason: '账单浏览器验收' });
  await login(page, users[0]);
  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '余额与账单' }).click();
  await page.getByRole('button', { name: '订单', exact: true }).click();
  await page.getByText('暂无符合筛选条件的订单').waitFor();
  const bought = [];
  for (const mode of ['hour', 'none', 'day']) {
    const spec = { mode, gpu: mode === 'none' ? 0 : 1, cpu: 1, memoryGiB: 1, storageGiB: 2, ...(mode === 'day' ? { days: 2 } : {}) };
    const quote = await api(page, '/student/rentals/quote/s03?' + new URLSearchParams(spec));
    const order = await api(page, '/student/rentals', { ...spec, serverId: 's03', priceVersionId: quote.priceVersionId, templateVersionId: quote.templateVersionId });
    await api(page, '/student/rentals/' + order.id + '/end', { reason: mode === 'day' ? 'terminate' : 'shutdown' });
    bought.push(order);
  }
  await pool.query("INSERT INTO image_accounts(user_id,used_gib,billed_through) VALUES($1,2,clock_timestamp()-interval '2000 seconds')", [users[0].id]);
  await pool.query('SELECT image_bill_locked($1,clock_timestamp())', [users[0].id]);
  await page.reload();
  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '余额与账单' }).click();
  await page.getByRole('button', { name: '订单', exact: true }).click();
  await page.getByRole('button', { name: '费用明细 ↗' }).nth(3).waitFor();
  const prototype = await context.newPage();
  await prototype.goto(pathToFileURL(prototypePath).toString());
  await prototype.locator('[data-go="billing"]').first().click();
  await prototype.locator('[data-action="bill-tab"][data-id="orders"]').click();
  for (const width of [1280, 655]) {
    await page.setViewportSize({ width, height: 800 });
    await prototype.setViewportSize({ width, height: 800 });
    for (const theme of ['light', 'dark']) {
      if (theme === 'dark') {
        await page.getByRole('button', { name: '切换浅色或深色主题' }).click();
        await prototype.locator('.topbar [data-action="theme"]').click();
      }
      await page.screenshot({ path: resolve(evidence, `student-react-orders-${theme}-${width}x800.png`), animations: 'disabled', fullPage: true });
      await prototype.screenshot({ path: resolve(evidence, `student-v4-orders-${theme}-${width}x800.png`), animations: 'disabled', fullPage: true });
      assert.ok(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth), '页面不得横向溢出');
    }
    await page.getByRole('button', { name: '切换浅色或深色主题' }).click();
    await prototype.locator('.topbar [data-action="theme"]').click();
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  const labels = { day: '按天 GPU', hour: '小时 GPU', none: '独立无卡', image: '个人镜像存储' };
  for (const mode of ['day', 'hour', 'none', 'image']) {
    await page.getByLabel('方式', { exact: true }).selectOption(mode);
    await page.getByRole('button', { name: '筛选', exact: true }).click();
    await page.waitForFunction(() => globalThis.document.querySelectorAll('section[aria-label="本人历史订单"] .v3-ledger-row:not(.head)').length === 1);
    await page.getByRole('button', { name: '费用明细 ↗' }).first().click();
    const detail = page.getByRole('region', { name: '费用明细' });
    await detail.getByRole('heading', { name: `费用明细 · ${labels[mode]}` }).waitFor();
    assert.ok(await detail.getByText('以下时间均为 Asia/Shanghai，精确到秒。复算时使用各段精确秒数。').isVisible());
    if (mode === 'day') {
      assert.ok(await detail.getByText(/同订单原预扣/).isVisible());
      assert.ok(await detail.getByRole('heading', { name: '冻结价格日块' }).isVisible());
    } else if (mode === 'image') {
      assert.ok(await detail.getByText(/结转下期/).isVisible());
    } else {
      assert.ok(await detail.getByRole('heading', { name: '历史价格段' }).isVisible());
    }
    await detail.screenshot({ path: resolve(evidence, `student-react-${mode}-detail-light.png`), animations: 'disabled' });
    await page.getByRole('button', { name: '关闭明细' }).click();
  }
  await page.getByLabel('方式', { exact: true }).selectOption('');
  await page.getByLabel('开始日期', { exact: true }).fill('2099-01-01');
  await page.getByRole('button', { name: '筛选', exact: true }).click();
  await page.getByText('暂无符合筛选条件的订单').waitFor();
  await page.getByRole('button', { name: /资金流水/ }).click();
  await page.getByRole('button', { name: '订单', exact: true }).click();
  await page.getByLabel('方式', { exact: true }).selectOption('day');
  await page.getByRole('button', { name: '筛选', exact: true }).click();
  await page.waitForFunction(() => globalThis.document.querySelectorAll('section[aria-label="本人历史订单"] .v3-ledger-row:not(.head)').length === 1);
  await page.getByRole('button', { name: '费用明细 ↗' }).click();
  await page.getByRole('heading', { name: '费用明细 · 按天 GPU' }).waitFor();
  await page.waitForFunction(() => globalThis.document.activeElement?.textContent === '费用明细 · 按天 GPU');
  await page.getByRole('button', { name: '关闭明细' }).click();
  await page.route('**/api/v1/wallet/me/orders?*', route => route.abort(), { times: 1 });
  await page.getByRole('button', { name: '筛选', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: '订单读取失败' }).waitFor();
  await page.getByRole('button', { name: '重新读取订单' }).click();
  await page.getByRole('button', { name: '费用明细 ↗' }).waitFor();
  assert.deepEqual(errors, []);
  await adminContext.close();
  await context.close();
});
