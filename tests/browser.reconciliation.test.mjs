import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { randomBytes, randomUUID, scrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { mkdir, writeFile, mkdtemp, realpath, rm } from 'node:fs/promises';
import { resolve, join, dirname, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { chromium } from 'playwright-core';
import { createServer as createViteServer } from 'vite';

const source = new URL(process.env.TEST_DATABASE_URL);
assert.match(source.pathname, /^\/[a-z0-9_]+_test$/);
const evidence = resolve('_bmad-output/implementation-artifacts/visual-evidence/story-9-2');
const prototypePath = resolve('_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console-visual-v4.html');
const password = 'SyntheticBrowser-' + randomBytes(16).toString('hex');
const database = 'gridline_reconcile_browser_' + randomBytes(6).toString('hex') + '_test';
const role = 'gridline_reconcile_browser_' + randomBytes(6).toString('hex');
const hashPassword = promisify(scrypt);
let maintenance, pool, app, vite, browser, origin, student, admin, auditDirectory;

async function freePort() {
  return new Promise((accept, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(error => error ? reject(error) : accept(port));
    });
  });
}

async function account(roleName) {
  const id = randomUUID(), email = roleName + '.' + randomBytes(5).toString('hex') + '@example.test';
  const salt = randomBytes(32);
  const digest = await hashPassword(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const encoded = ['scrypt', 16384, 8, 1, salt.toString('base64'), digest.toString('base64')].join('$');
  await pool.query('INSERT INTO auth_users(id,email,password_hash) VALUES($1,$2,$3)', [id, email, encoded]);
  await pool.query('INSERT INTO auth_user_roles(user_id,role) VALUES($1,$2)', [id, roleName]);
  return { id, email, role: roleName };
}

async function login(page, user) {
  await page.goto(origin + '/login');
  await page.getByLabel('电子邮箱').fill(user.email);
  await page.getByLabel('密码').fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByRole('heading', { name: user.role === 'admin' ? '管理员工作区' : '学生工作区' }).waitFor();
}

async function api(page, path, body, key = randomUUID()) {
  const identity = await (await page.request.get(origin + '/api/v1/auth/me')).json();
  return page.request.fetch(origin + '/api/v1' + path, { method: body === undefined ? 'GET' : 'POST', data: body,
    headers: { Origin: origin, 'X-CSRF-Token': identity.csrfToken, 'Idempotency-Key': key } });
}

before(async () => {
  auditDirectory = await mkdtemp(join(tmpdir(), 'gridline-reconcile-browser-'));
  process.env.OPERATIONAL_AUDIT_DIR = auditDirectory;
  const url = new URL(source);
  url.pathname = '/postgres';
  maintenance = new pg.Client({ connectionString: url.href });
  await maintenance.connect();
  await maintenance.query('CREATE DATABASE ' + database);
  url.pathname = '/' + database;
  pool = new pg.Pool({ connectionString: url.href });
  execFileSync(process.execPath, ['scripts/migrate.mjs'],
    { env: { ...process.env, MIGRATION_DATABASE_URL: url.href }, stdio: 'pipe' });
  const secret = randomBytes(32).toString('hex');
  await pool.query("CREATE ROLE " + role + " LOGIN PASSWORD '" + secret + "'");
  await pool.query('GRANT gridline_runtime TO ' + role);
  url.username = role;
  url.password = secret;
  process.env.DATABASE_URL = url.href;
  const webPort = await freePort(), apiPort = await freePort();
  origin = 'http://127.0.0.1:' + webPort;
  process.env.APP_ORIGIN = origin;
  process.env.SESSION_SECRET = randomBytes(48).toString('hex');
  student = await account('student');
  admin = await account('admin');
  const { start } = await import('../apps/api/dist/main.js');
  app = await start(apiPort);
  vite = await createViteServer({ configFile: false, root: resolve('apps/web'),
    plugins: [(await import('@vitejs/plugin-react')).default()],
    server: { host: '127.0.0.1', port: webPort, strictPort: true, proxy: { '/api': 'http://127.0.0.1:' + apiPort } },
    logLevel: 'error' });
  await vite.listen();
  browser = await chromium.launch(process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH, headless: true } : { channel: 'chrome', headless: true });
  await mkdir(evidence, { recursive: true });
});

test('Chrome 管理员全量对账、失联重放、差异与修复、补偿及四组 V4 对照', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light', locale: 'zh-CN' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await login(page, admin);
    const grantResponse = await api(page, '/admin/wallet/grants',
      { targetUserId: student.id, amountMinor: '1000000', reason: '全量对账浏览器合成余额' });
    assert.equal(grantResponse.status(), 201);
    const grant = await grantResponse.json();
    await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '余额与对账', exact: true }).click();
    await page.getByRole('heading', { name: '余额与对账', exact: true }).waitFor();
    const panel = page.getByRole('region', { name: '全量对账', exact: true });
    await panel.getByText(/当前冻结范围 0 个/).waitFor();
    await panel.getByRole('button', { name: '执行全量对账', exact: true }).click();
    await panel.getByRole('alert').filter({ hasText: '请输入操作原因' }).waitFor();
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM reconciliation_runs')).rows[0].count, 0);
    await panel.getByLabel('操作原因', { exact: true }).fill('浏览器初始全量核对');
    await panel.getByRole('button', { name: '执行全量对账', exact: true }).click();
    await panel.getByText('最近一次全量核对未发现差异', { exact: true }).waitFor();

    // The server commits the first request, then the browser loses its response.
    const keys = [];
    await page.route('**/api/v1/admin/reconciliation/runs', async route => {
      keys.push(route.request().headers()['idempotency-key']);
      const response = await route.fetch();
      assert.equal(response.status(), 201);
      await route.abort('failed');
    }, { times: 1 });
    await panel.getByLabel('操作原因', { exact: true }).fill('响应丢失后的同键重放');
    await panel.getByRole('button', { name: '执行全量对账', exact: true }).click();
    await panel.getByRole('alert').waitFor();
    const replay = page.waitForRequest(request => request.url().endsWith('/admin/reconciliation/runs') && request.method() === 'POST');
    await panel.getByRole('button', { name: '执行全量对账', exact: true }).click();
    keys.push((await replay).headers()['idempotency-key']);
    await panel.getByRole('status').filter({ hasText: '差异 0 项' }).waitFor();
    assert.equal(keys[0], keys[1]);
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM reconciliation_runs WHERE reason='响应丢失后的同键重放'")).rows[0].count, 1);

    await page.route('**/api/v1/admin/reconciliation', route => route.abort(), { times: 1 });
    await panel.getByRole('button', { name: '刷新证据', exact: true }).click();
    await panel.getByRole('alert').waitFor();
    await panel.getByRole('button', { name: '刷新证据', exact: true }).click();
    await panel.getByRole('alert').waitFor({ state: 'detached' });

    const injector = await pool.connect();
    try {
      await injector.query('BEGIN');
      await injector.query('SET LOCAL session_replication_role=replica');
      await injector.query('UPDATE wallet_accounts SET balance_minor=balance_minor+7 WHERE user_id=$1', [student.id]);
      await injector.query('COMMIT');
    } finally {
      await injector.query('ROLLBACK');
      injector.release();
    }
    await panel.getByLabel('操作原因', { exact: true }).fill('浏览器验证钱包快照差异');
    await panel.getByRole('button', { name: '执行全量对账', exact: true }).click();
    await panel.getByRole('cell', { name: /wallet_balance/ }).waitFor();
    assert.ok(await panel.getByRole('cell', { name: '1000000', exact: true }).isVisible());
    assert.ok(await panel.getByRole('cell', { name: '1000007', exact: true }).isVisible());
    await panel.getByText(/当前冻结范围 1 个/).waitFor();

    const prototype = await context.newPage();
    await prototype.goto(pathToFileURL(prototypePath).href);
    await prototype.getByRole('button', { name: /学生视图/ }).click();
    await prototype.locator('[data-go="ledger"]').first().click();
    await prototype.getByRole('heading', { name: '余额与对账', exact: true }).waitFor();
    const measurements = [];
    for (const width of [1280, 655]) {
      await page.setViewportSize({ width, height: 800 });
      await prototype.setViewportSize({ width, height: 800 });
      for (const theme of ['light', 'dark']) {
        if (theme === 'dark') {
          await page.getByRole('button', { name: '切换浅色或深色主题' }).click();
          await prototype.locator('.topbar [data-action="theme"]').click();
        }
        await page.evaluate(() => globalThis.scrollTo(0, 0));
        await prototype.evaluate(() => globalThis.scrollTo(0, 0));
        await page.screenshot({ path: resolve(evidence, `admin-react-ledger-${theme}-${width}x800.png`), animations: 'disabled' });
        await prototype.screenshot({ path: resolve(evidence, `admin-v4-ledger-${theme}-${width}x800.png`), animations: 'disabled' });
        const overflow = await page.evaluate(() => globalThis.document.documentElement.scrollWidth > globalThis.innerWidth);
        measurements.push({ width, theme, horizontalOverflow: overflow });
        assert.equal(overflow, false, `${theme} ${width} 页面横向溢出`);
      }
      await page.getByRole('button', { name: '切换浅色或深色主题' }).click();
      await prototype.locator('.topbar [data-action="theme"]').click();
    }
    await writeFile(resolve(evidence, 'viewport-verification.json'), JSON.stringify(measurements, null, 2) + '\n');
    await page.setViewportSize({ width: 1280, height: 800 });
    await panel.getByLabel('操作原因', { exact: true }).fill('依据完整双分录恢复钱包快照');
    await panel.getByRole('button', { name: '修复可推导快照并复核', exact: true }).click();
    await panel.getByText('最近一次全量核对未发现差异', { exact: true }).waitFor();
    await panel.getByText(/当前冻结范围 0 个/).waitFor();
    assert.equal((await pool.query('SELECT balance_minor FROM wallet_accounts WHERE user_id=$1', [student.id])).rows[0].balance_minor, '1000000');
    await panel.getByText('核对与修复历史', { exact: true }).click();
    await panel.getByText(/repair.*依据完整双分录/).waitFor();
    await panel.screenshot({ path: resolve(evidence, 'admin-react-repair-history-light.png'), animations: 'disabled' });
    await panel.getByText('核对与修复历史', { exact: true }).click();

    await panel.getByText('追加财务补偿', { exact: true }).click();
    await panel.getByLabel('操作原因', { exact: true }).fill('核查合成发放后追加关联补偿');
    await panel.getByLabel('原交易号', { exact: true }).fill(grant.id);
    await panel.getByLabel('核查依据', { exact: true }).fill('浏览器隔离演练中全额反向合成发放');
    await panel.getByRole('button', { name: '追加关联补偿', exact: true }).click();
    await panel.getByRole('status').filter({ hasText: '已追加补偿交易' }).waitFor();
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM wallet_transactions WHERE original_transaction_id=$1', [grant.id])).rows[0].count, 1);
    await panel.getByRole('button', { name: '追加关联补偿', exact: true }).click();
    await panel.getByRole('alert').waitFor();
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM wallet_transactions WHERE original_transaction_id=$1', [grant.id])).rows[0].count, 1);
    await panel.getByText('追加财务补偿', { exact: true }).click();
    await panel.getByText('运行健康与故障恢复证据', { exact: true }).click();
    await panel.getByRole('table', { name: '后台任务心跳与滞后' }).waitFor();
    assert.ok(await panel.getByText('心跳缺失或过期', { exact: true }).first().isVisible());
    await panel.screenshot({ path: resolve(evidence, 'admin-react-worker-health-light.png'), animations: 'disabled' });
    assert.deepEqual((await pool.query('SELECT * FROM reconciliation_findings()')).rows, []);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('Chrome 学生会话访问全部对账管理入口均返回 403', async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await login(page, student);
    for (const path of ['/admin/reconciliation', '/admin/reconciliation/health']) {
      assert.equal((await api(page, path)).status(), 403);
    }
    for (const action of ['runs', 'repairs', 'corrections']) {
      assert.equal((await api(page, '/admin/reconciliation/' + action,
        { reason: '学生越权测试', originalTransactionId: randomUUID(), evidence: '合成依据' })).status(), 403);
    }
    assert.equal(await page.getByRole('button', { name: '执行全量对账', exact: true }).count(), 0);
  } finally {
    await context.close();
  }
});

after(async () => {
  await browser?.close();
  await vite?.close();
  await app?.close();
  await pool?.end();
  if (maintenance) {
    await maintenance.query('DROP DATABASE IF EXISTS ' + database + ' WITH (FORCE)');
    await maintenance.query('DROP ROLE IF EXISTS ' + role);
    await maintenance.end();
  }
  if (auditDirectory) {
    const cleanup = await realpath(auditDirectory);
    assert.equal(dirname(cleanup), await realpath(tmpdir()));
    assert.ok(basename(cleanup).startsWith('gridline-reconcile-browser-'));
    await rm(cleanup, { recursive: true, force: true });
  }
});
