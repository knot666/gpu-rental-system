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
if (!databaseUrl) throw new Error('浏览器市场测试要求独立 PostgreSQL 18 TEST_DATABASE_URL');
const evidence = resolve('_bmad-output/implementation-artifacts/visual-evidence/story-1-4');
const prototypePath = resolve('_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console-visual-v4.html');
const password = 'TestPassword-2026!';
let pool, app, vite, browser, origin, role, users = [];
async function freePort() { return new Promise((resolvePort, reject) => {
  const server = createServer(); server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const address = server.address(); const port = typeof address === 'object' ? address.port : undefined;
    server.close(error => error ? reject(error) : resolvePort(port));
  });
}); }
async function seed(roleName) {
  const id = randomUUID(), email = `catalog.browser.${roleName}.${randomBytes(4).toString('hex')}@example.test`;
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
async function adjustSeedCpu(delta) {
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('UPDATE rental_capacity_baseline SET cpu=cpu+$1 WHERE server_id=$2',[delta,'s01']);
    await client.query('UPDATE server_capacity SET cpu_occupied=cpu_occupied+$1 WHERE id=$2',[delta,'s01']);
    await client.query('COMMIT');
  } catch(error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}
before(async () => {
  pool = new pg.Pool({ connectionString: databaseUrl });
  assert.match((await pool.query('SELECT current_database() AS name')).rows[0].name, /_test$/);
  execFileSync(process.execPath, ['scripts/migrate.mjs'], { env: { ...process.env, MIGRATION_DATABASE_URL: databaseUrl }, stdio: 'pipe' });
  // 浏览器截图在隔离测试库重置为 V4 受控容量/价格状态；迁移角色负责可重放夹具，运行角色不具备此权限。
  await pool.query('TRUNCATE server_capacity CASCADE');
  await pool.query(`INSERT INTO server_capacity (id,name,gpu_model,display_order,gpu_total,gpu_occupied,cpu_total,cpu_occupied,memory_gib_total,memory_gib_occupied,storage_gib_total,storage_gib_occupied) VALUES
    ('s01','Compute S-01','RTX 4090',1,8,5,64,36,256,144,2000,1260),
    ('s02','Compute S-02','H100 SXM',2,4,4,96,48,768,384,4000,2420),
    ('s03','Compute S-03','A100 80GB',3,8,6,128,64,1024,512,6000,3400)`);
  await pool.query(`INSERT INTO catalog_price_versions(server_id,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly) VALUES
    ('s01',8.4,156,.25,.06,.02),('s02',27.6,540,.25,.06,.02),('s03',15.2,300,.25,.06,.02)`);
  role = `gridline_catalog_browser_${randomBytes(5).toString('hex')}`;
  const secret = randomBytes(32).toString('hex');
  await pool.query(`CREATE ROLE ${role} LOGIN PASSWORD '${secret}'`);
  await pool.query(`GRANT gridline_runtime TO ${role}`);
  const url = new URL(databaseUrl); url.username = role; url.password = secret;
  process.env.DATABASE_URL = url.toString();
  const webPort = await freePort(), apiPort = await freePort();
  origin = `http://127.0.0.1:${webPort}`;
  process.env.APP_ORIGIN = origin; process.env.SESSION_SECRET = `catalog-browser-${randomBytes(32).toString('hex')}`;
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
    // 测试文件串行运行，且仅允许独立 *_test 库清理 fixture。
    if (users.length) {
      await pool.query('TRUNCATE auth_audit,auth_login_attempts,auth_sessions,auth_emergency_grants,auth_user_roles,auth_users CASCADE');
    }
    if (role) await pool.query(`DROP ROLE ${role}`);
    await pool.end();
  }
});


test('正式市场筛选、售罄、空态、详情、刷新及 V4 同视口截图', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'zh-CN', colorScheme: 'light' });
  const page = await context.newPage(), student = users.find(u => u.role === 'student');
  await login(page, student);
  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '算力市场' }).click();
  await page.getByRole('heading', { name: '选择适合你的 GPU。' }).waitFor();
  await page.getByText('本人 GPU 配额：基础 2 张 · 已占 0 张').waitFor();
  const sold = page.locator('.v3-market-row.no-gpu');
  assert.match(await sold.textContent(), /H100 SXM.*GPU 售罄.*48.*384.*1580.*独立无卡参考价.*依实际配置重新报价/);
  assert.equal(await page.getByRole('button', { name: /选配|购买|创建独立无卡/ }).count(), 0);
  const prototype = await context.newPage();
  await prototype.goto(pathToFileURL(prototypePath).toString());
  await prototype.locator('[data-go="market"]').first().click();
  await prototype.getByRole('heading', { name: '选择适合你的 GPU。' }).waitFor();
  for (const [width,theme] of [[1280,'light'],[1280,'dark'],[655,'dark'],[655,'light']]) {
    await page.setViewportSize({ width, height: 800 }); await prototype.setViewportSize({ width, height: 800 });
    if ((await page.locator('html').getAttribute('data-theme')) !== theme) await page.getByRole('button', { name: '切换浅色或深色主题' }).click();
    if ((await prototype.locator('html').getAttribute('data-theme')) !== theme) await prototype.locator('.topbar [data-action="theme"]').click();
    await page.screenshot({ path: resolve(evidence, `student-react-market-${theme}-${width}x800.png`), animations: 'disabled' });
    await prototype.screenshot({ path: resolve(evidence, `student-v4-market-${theme}-${width}x800.png`), animations: 'disabled' });
  }
  await page.getByLabel('搜索').fill('不存在的服务器');
  await page.getByText('当前筛选没有匹配主机。').waitFor();
  await prototype.locator('#search').fill('不存在的服务器');
  await page.screenshot({ path: resolve(evidence, 'student-react-market-empty-light-655x800.png'), animations: 'disabled' });
  await prototype.screenshot({ path: resolve(evidence, 'student-v4-market-empty-light-655x800.png'), animations: 'disabled' });
  await page.getByRole('button', { name: '清除全部筛选' }).click();
  await page.getByRole('button', { name: 'GPU 售罄' }).click();
  assert.equal(await page.locator('.v3-market-row').count(), 1);
  await page.getByRole('button', { name: '查看服务器 ↗' }).click();
  await page.getByText(/价格版本 \d+/).waitFor();
  assert.match(await page.locator('.market-detail-row').textContent(), /GPU 售罄.*48.*384.*1580.*独立无卡示例价.*依实际配置重新报价/);
  await page.screenshot({ path: resolve(evidence, 'student-react-market-detail-sold-light-655x800.png'), animations: 'disabled' });
  await page.getByRole('button', { name: '← 返回算力市场' }).click();
  const originalPrices = (await pool.query('SELECT * FROM catalog_price_versions ORDER BY id')).rows;
  try {
    await pool.query(`INSERT INTO catalog_price_versions(server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly)
      VALUES ('s01',clock_timestamp(),10.25,156,.25,.06,.02)`);
    await page.getByRole('button', { name: '刷新余量 ↗' }).click();
    await page.locator('.v3-market-row').first().getByText('10.25').waitFor();
  } finally {
    await pool.query('TRUNCATE catalog_price_versions CASCADE');
    for (const row of originalPrices) await pool.query(`INSERT INTO catalog_price_versions
      (id,server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly)
      OVERRIDING SYSTEM VALUE VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [row.id,row.server_id,row.effective_at,row.gpu_hourly,row.gpu_daily,row.cpu_hourly,row.memory_gib_hourly,row.storage_gib_hourly]);
  }
  await context.close();
});

test('暂停新售有容量时显示暂停，不误称售罄或可售', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await login(page, users.find(u => u.role === 'student'));
  await pool.query("UPDATE server_capacity SET on_sale=false WHERE id='s01'");
  try {
    await page.goto(`${origin}/student/market`);
    const row = page.locator('.v3-market-row.paused'); await row.waitFor();
    assert.match(await row.textContent(), /PAUSED.*RTX 4090.*3.*暂停新售/);
    assert.doesNotMatch(await row.textContent(), /IN STOCK|GPU 售罄|可即时购买/);
    await row.getByRole('button', { name: '查看服务器 ↗' }).click();
    await page.getByText('暂停新售 · 当前余量不可购买').waitFor();
  } finally { await pool.query("UPDATE server_capacity SET on_sale=true WHERE id='s01'"); await context.close(); }
});

test('跨请求容量变化时详情页头用详情时间，本人摘要标注列表时间', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await login(page, users.find(u => u.role === 'student'));
  await page.goto(`${origin}/student/market`);
  await page.locator('.v3-market-row').first().waitFor();
  const selectedLists=[];
  await page.route('**/api/v1/student/market/servers', async route => {
    const response = await route.fetch();
    selectedLists.push(await response.json());
    await route.fulfill({ response });
  });
  await page.route('**/api/v1/student/market/servers/s01', async route => {
    await adjustSeedCpu(1);
    await route.continue();
  });
  try {
    const detailResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/student/market/servers/s01');
    await page.locator('.v3-market-row').first().getByRole('button', { name: '查看服务器 ↗' }).click();
    const detail = await (await detailResponse).json();
    await page.getByRole('heading', { name: 'Compute S-01' }).waitFor();
    assert.ok(selectedLists.length);
    assert.ok(selectedLists.every(list => list.servers[0].cpu.occupied === 36));
    assert.equal(detail.server.cpu.occupied, 37);
    assert.ok(selectedLists.every(list => list.snapshotAt !== detail.snapshotAt));
    assert.equal(await page.locator('.v2-snapshot time').getAttribute('datetime'), detail.snapshotAt);
    const shownListTime=await page.locator('.market-own time').getAttribute('datetime');
    assert.ok(selectedLists.some(list => list.mine.snapshotAt === shownListTime));
    assert.match(await page.locator('.market-own').textContent(), /列表快照/);
  } finally {
    await page.unroute('**/api/v1/student/market/servers');
    await page.unroute('**/api/v1/student/market/servers/s01');
    await adjustSeedCpu(-1);
    await context.close();
  }
});

test('离线错误有重试，管理员不能进入学生市场', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage(), student = users.find(u => u.role === 'student'), admin = users.find(u => u.role === 'admin');
  await login(page, student);
  await page.route('**/api/v1/student/market/servers', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }));
  await page.goto(`${origin}/student/market`);
  await page.getByText('资源快照暂时无法加载，请检查网络后重试。').waitFor();
  await page.unroute('**/api/v1/student/market/servers');
  await page.getByRole('button', { name: '重新尝试' }).click();
  await page.getByRole('heading', { name: '选择适合你的 GPU。' }).waitFor();
  await page.locator('.v3-market-row').first().waitFor();
  await context.clearCookies(); await login(page, admin);
  await page.goto(`${origin}/student/market`);
  await page.getByRole('heading', { name: '无权访问此页面' }).waitFor();
  await context.close();
});
