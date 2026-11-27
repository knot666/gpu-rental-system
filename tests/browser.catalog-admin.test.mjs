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
if (!databaseUrl) throw new Error('管理员资源池浏览器测试要求独立 PostgreSQL 18 TEST_DATABASE_URL');
const evidence = resolve('_bmad-output/implementation-artifacts/visual-evidence/story-1-5');
const prototypePath = resolve('_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console-visual-v4.html');
const password = 'TestPassword-2026!';
let pool, maintenance, isolatedUrl, isolatedName, app, vite, browser, origin, role, user, student;
async function freePort() { return new Promise((resolvePort,reject) => {
  const server = createServer(); server.once('error',reject);
  server.listen(0,'127.0.0.1',() => { const address = server.address(); const port = typeof address === 'object' ? address.port : undefined;
    server.close(error => error ? reject(error) : resolvePort(port)); });
}); }
async function seed(roleName = 'admin') {
  const id = randomUUID(), email = `pool.browser.${randomBytes(4).toString('hex')}@example.test`, salt = randomBytes(32);
  const derived = await new Promise((resolveHash,reject) => scryptCallback(password,salt,64,{ N: 16384,r: 8,p: 1,maxmem: 64*1024*1024 },(error,value) => error ? reject(error) : resolveHash(value)));
  await pool.query('INSERT INTO auth_users(id,email,password_hash) VALUES ($1,$2,$3)',[id,email,`scrypt$16384$8$1$${salt.toString('base64')}$${derived.toString('base64')}`]);
  await pool.query('INSERT INTO auth_user_roles(user_id,role) VALUES ($1,$2)',[id,roleName]);
  return { id,email };
}
before(async () => {
  const input = new URL(databaseUrl);
  assert.match(input.pathname,/^\/[a-z0-9_]+_test$/);
  isolatedName = `gridline_catalog_browser_${randomBytes(6).toString('hex')}_test`;
  assert.match(isolatedName,/^[a-z][a-z0-9_]*_test$/);
  const maintenanceUrl = new URL(databaseUrl); maintenanceUrl.pathname = '/postgres';
  maintenance = new pg.Client({ connectionString: maintenanceUrl.toString() });
  await maintenance.connect(); await maintenance.query(`CREATE DATABASE ${isolatedName}`);
  input.pathname = `/${isolatedName}`; isolatedUrl = input.toString();
  console.log(`catalog-admin browser database created: ${isolatedName}`);
  pool = new pg.Pool({ connectionString: isolatedUrl });
  execFileSync(process.execPath,['scripts/migrate.mjs'],{ env: { ...process.env,MIGRATION_DATABASE_URL: isolatedUrl },stdio: 'pipe' });
  role = `gridline_pool_browser_${randomBytes(5).toString('hex')}`; const secret = randomBytes(32).toString('hex');
  await pool.query(`CREATE ROLE ${role} LOGIN PASSWORD '${secret}'`);
  await pool.query(`GRANT gridline_runtime TO ${role}`);
  const url = new URL(isolatedUrl); url.username = role; url.password = secret; process.env.DATABASE_URL = url.toString();
  const webPort = await freePort(), apiPort = await freePort(); origin = `http://127.0.0.1:${webPort}`;
  process.env.APP_ORIGIN = origin; process.env.SESSION_SECRET = `pool-browser-${randomBytes(32).toString('hex')}`;
  user = await seed(); student = await seed('student');
  await pool.query('INSERT INTO catalog_active_price_targets(rental_id,server_id,user_id,rental_kind) VALUES ($1,$2,$3,$4)',[randomUUID(),'s02',student.id,'hourly_gpu']);
  // V4 代表性状态：S-01 8 张总量、5 张已占且可售。
  await pool.query("UPDATE server_capacity SET gpu_total=8,gpu_occupied=5,on_sale=true WHERE id='s01'");
  const { start } = await import('../apps/api/dist/main.js'); app = await start(apiPort);
  vite = await createViteServer({ configFile: false,root: resolve('apps/web'),plugins: [(await import('@vitejs/plugin-react')).default()],
    server: { host: '127.0.0.1',port: webPort,strictPort: true,proxy: { '/api': `http://127.0.0.1:${apiPort}` } },logLevel: 'error' });
  await vite.listen();
  browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH,headless: true } : { channel: 'chrome',headless: true });
  await mkdir(evidence,{ recursive: true });
});
test('未来价格通知进入学生本人正式通知中心', async () => {
  const context = await browser.newContext({ viewport: { width: 1280,height: 800 },locale: 'zh-CN',colorScheme: 'light' });
  const adminPage = await context.newPage();
  await adminPage.goto(`${origin}/login`);
  await adminPage.getByLabel('电子邮箱').fill(user.email); await adminPage.getByLabel('密码').fill(password);
  await adminPage.getByRole('button',{ name: '登录',exact: true }).click();
  await adminPage.getByRole('heading',{ name: '管理员工作区' }).waitFor();
  await adminPage.getByRole('navigation',{ name: '主导航' }).getByRole('button',{ name: '资源池' }).click();
  await adminPage.getByRole('heading',{ name: '资源池' }).waitFor();
  const serverRow = adminPage.locator('tbody tr').nth(1);
  await serverRow.getByRole('button',{ name: /查看 Compute S-02 配置及价格/ }).click();
  await adminPage.getByRole('dialog',{ name: /配置与价格/ }).getByRole('button',{ name: '调整价格' }).click();
  const priceDialog = adminPage.getByRole('dialog',{ name: /确认修改/ });
  await priceDialog.getByLabel('GPU 小时价').fill('28.0000');
  await priceDialog.getByLabel('修改原因').fill('通知页面测试');
  async function assertPriceModalInViewport(height) {
    await priceDialog.evaluate(element => { element.scrollTop=0; });
    const modal = await priceDialog.boundingBox(), confirm = await priceDialog.getByRole('button',{ name:'确认修改' }).boundingBox();
    assert.ok(modal && modal.y >= 0 && modal.y + modal.height <= height,`价格弹窗位于 ${height}px 视口内`);
    assert.ok(confirm && confirm.y >= 0 && confirm.y + confirm.height <= height,`确认按钮位于 ${height}px 视口内`);
    await priceDialog.getByRole('button',{ name:'确认修改' }).click({ trial:true });
  }
  await assertPriceModalInViewport(800);
  await adminPage.screenshot({ path: resolve(evidence,'admin-react-price-confirm-light-1280x800.png'),animations: 'disabled' });
  await adminPage.setViewportSize({ width:655,height:800 });
  await assertPriceModalInViewport(800);
  await adminPage.screenshot({ path: resolve(evidence,'admin-react-price-confirm-light-655x800.png'),animations: 'disabled' });
  await priceDialog.getByRole('button',{ name: '确认修改' }).click();
  await adminPage.getByRole('status').getByText(/已更新 Compute S-02/).waitFor();
  await adminPage.setViewportSize({ width:1280,height:800 });
  await serverRow.getByRole('button',{ name: /查看 Compute S-02 配置及价格/ }).click();
  await adminPage.getByRole('dialog',{ name: /配置与价格/ }).getByText(/下一版本 \d+.*生效/).waitFor();
  await adminPage.screenshot({ path: resolve(evidence,'admin-react-price-result-light-1280x800.png'),animations: 'disabled' });
  const latest = await pool.query("SELECT id,effective_at,gpu_hourly FROM catalog_price_versions WHERE server_id='s02' ORDER BY id DESC LIMIT 1");
  assert.equal(latest.rows[0].gpu_hourly,'28.0000'); assert.ok(latest.rows[0].effective_at.getTime()>Date.now()+24*3600_000);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM catalog_notices WHERE user_id=$1 AND price_version_id=$2',[student.id,latest.rows[0].id])).rows[0].n,1);
  const studentContext = await browser.newContext({ viewport: { width: 1280,height: 800 },locale: 'zh-CN',colorScheme: 'light' });
  const studentPage = await studentContext.newPage(); await studentPage.goto(`${origin}/login`);
  await studentPage.getByLabel('电子邮箱').fill(student.email); await studentPage.getByLabel('密码').fill(password);
  await studentPage.getByRole('button',{ name: '登录',exact: true }).click();
  await studentPage.getByRole('button',{ name: '通知中心' }).first().click();
  await studentPage.getByRole('heading',{ name: '通知中心' }).waitFor();
  await studentPage.getByText('资源价格即将调整').waitFor();
  await studentPage.screenshot({ path: resolve(evidence,'student-react-price-notice-light-1280x800.png'),animations: 'disabled' });
  const proto = await studentContext.newPage(); await proto.goto(pathToFileURL(prototypePath).toString());
  await proto.locator('[data-go="notifications"]').first().click();
  await proto.screenshot({ path: resolve(evidence,'student-v4-notices-light-1280x800.png'),animations: 'disabled' });
  await studentContext.close(); await context.close();
});
after(async () => {
  try {
    await browser?.close(); await vite?.close(); await app?.close(); await pool?.end();
  } finally {
    if (maintenance) {
      try {
        if (isolatedName && /^[a-z][a-z0-9_]*_test$/.test(isolatedName)) {
          await maintenance.query(`DROP DATABASE IF EXISTS ${isolatedName} WITH (FORCE)`);
          assert.equal((await maintenance.query('SELECT count(*)::int AS n FROM pg_database WHERE datname=$1',[isolatedName])).rows[0].n,0);
          console.log(`catalog-admin browser database removed: ${isolatedName}`);
        }
        if (role) await maintenance.query(`DROP ROLE IF EXISTS ${role}`);
      } finally { await maintenance.end(); }
    }
  }
});
test('正式资源池与 V4 同视口、主题对照；四维配置与新售确认', async () => {
  const context = await browser.newContext({ viewport: { width: 1280,height: 800 },locale: 'zh-CN',colorScheme: 'light' });
  const page = await context.newPage();
  await page.goto(`${origin}/login`);
  await page.getByLabel('电子邮箱').fill(user.email); await page.getByLabel('密码').fill(password);
  await page.getByRole('button',{ name: '登录',exact: true }).click();
  await page.getByRole('navigation',{ name: '主导航' }).getByRole('button',{ name: '资源池' }).click();
  await page.getByRole('heading',{ name: '资源池' }).waitFor();
  await page.locator('tbody tr').first().getByText('RTX 4090').waitFor();
  assert.equal(await page.locator('thead th').count(),8);
  const proto = await context.newPage(); await proto.goto(pathToFileURL(prototypePath).toString());
  await proto.locator('[data-action="role"]').click(); await proto.locator('[data-go="pool"]').click();
  await proto.getByRole('heading',{ name: '资源池' }).waitFor();
  for (const [width,theme] of [[1280,'light'],[1280,'dark'],[655,'dark'],[655,'light']]) {
    await page.setViewportSize({ width,height: 800 }); await proto.setViewportSize({ width,height: 800 });
    if ((await page.locator('html').getAttribute('data-theme')) !== theme) await page.getByRole('button',{ name: '切换浅色或深色主题' }).click();
    if ((await proto.locator('html').getAttribute('data-theme')) !== theme) await proto.locator('.topbar [data-action="theme"]').click();
    await page.screenshot({ path: resolve(evidence,`admin-react-pool-${theme}-${width}x800.png`),animations: 'disabled' });
    await proto.screenshot({ path: resolve(evidence,`admin-v4-pool-${theme}-${width}x800.png`),animations: 'disabled' });
  }
  await page.setViewportSize({ width: 1280,height: 800 });
  const row = page.locator('tbody tr').first();
  const beforeGpu = /^(\d+) \/ (\d+) 张/.exec((await row.locator('.pool-gpu').textContent()).trim());
  assert.ok(beforeGpu);
  await row.getByRole('button',{ name: '+1 GPU' }).click();
  const dialog = page.getByRole('dialog',{ name: /确认修改/ });
  await dialog.getByText('修改原因').locator('input').fill('新增一张 GPU');
  await page.screenshot({ path: resolve(evidence,'admin-react-pool-confirm-light-1280x800.png'),animations: 'disabled' });
  await dialog.getByRole('button',{ name: '确认修改' }).click();
  await page.getByRole('status').getByText(/已更新/).waitFor();
  await row.locator('.pool-gpu').getByText(`${Number(beforeGpu[1])+1} / ${Number(beforeGpu[2])+1} 张`).waitFor();
  const toggleLabel = await row.locator('.pool-actions button').first().textContent();
  await row.getByRole('button',{ name: toggleLabel.trim() }).click();
  await dialog.getByText('修改原因').locator('input').fill('切换未来新售状态');
  await dialog.getByRole('button',{ name: '确认修改' }).click();
  await row.locator('.badge').getByText(toggleLabel.trim() === '暂停新售' ? '暂停新售' : '可售').waitFor();
  await row.getByRole('button',{ name: /查看 Compute S-01 配置及价格/ }).click();
  const detail = page.getByRole('dialog',{ name: /配置与价格/ });
  await detail.getByText(new RegExp(`已占 ${Number(beforeGpu[2])-Number(beforeGpu[1])}`)).first().waitFor();
  await detail.getByRole('button',{ name: '关闭' }).click();
  // 一个窗口持旧快照时，另一窗口先提交；旧窗口收到 409 后刷新目录并要求重新确认。
  await row.getByRole('button',{ name: '+1 GPU' }).click();
  await dialog.getByLabel('修改原因').fill('旧窗口待提交');
  const peer = await context.newPage(); await peer.goto(`${origin}/admin/pool`);
  await peer.getByRole('heading',{ name:'资源池' }).waitFor();
  await peer.locator('tbody tr').first().getByRole('button',{ name:'+1 GPU' }).click();
  await peer.getByRole('dialog',{ name:/确认修改/ }).getByLabel('修改原因').fill('另一窗口先提交');
  await peer.getByRole('dialog',{ name:/确认修改/ }).getByRole('button',{ name:'确认修改' }).click();
  await peer.getByRole('status').getByText(/已更新/).waitFor();
  await dialog.getByRole('button',{ name:'确认修改' }).click();
  await page.getByRole('status').getByText(/已刷新目录.*重新确认/).waitFor();
  assert.equal(await page.getByRole('dialog').count(),0);
  await peer.close();
  await context.close();
});
