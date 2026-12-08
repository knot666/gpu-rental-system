import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { randomBytes, randomUUID, scrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { resolve, join, dirname, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL, URLSearchParams } from 'node:url';
import pg from 'pg';
import { chromium } from 'playwright-core';
import { createServer as createViteServer } from 'vite';

const source = new URL(process.env.TEST_DATABASE_URL);
assert.match(source.pathname, /^\/[a-z0-9_]+_test$/);
const evidence = resolve('_bmad-output/implementation-artifacts/visual-evidence/story-9-4');
const prototypePath = resolve('_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console-visual-v4.html');
const password = 'SyntheticAnalytics-' + randomBytes(16).toString('hex');
const database = 'gridline_analytics_browser_' + randomBytes(6).toString('hex') + '_test';
const role = 'gridline_analytics_browser_' + randomBytes(6).toString('hex');
const hashPassword = promisify(scrypt);
const analyticsPath = '/admin/analytics';
let maintenance, pool, app, vite, browser, origin, admin, ordinaryAdmin, student, secondStudent, auditDirectory, reportFixtures;

function freePort() {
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
  const id = randomUUID(), email = `${roleName}.${randomBytes(5).toString('hex')}@example.test`;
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
  await page.waitForURL(`${origin}/${user.role === 'admin' ? 'admin' : 'student'}`);
}

async function api(page, path, body, key = randomUUID()) {
  const identity = await (await page.request.get(origin + '/api/v1/auth/me')).json();
  return page.request.fetch(origin + '/api/v1' + path, {
    method: body === undefined ? 'GET' : 'POST', data: body,
    headers: { Origin: origin, 'X-CSRF-Token': identity.csrfToken, 'Idempotency-Key': key },
  });
}

async function requestJson(page, path, expectedStatus, body) {
  const response = await api(page, path, body);
  const payload = await response.json();
  assert.equal(response.status(), expectedStatus, JSON.stringify(payload));
  return payload;
}

async function buy(page, mode, serverId) {
  const spec = { mode, gpu: mode === 'none' ? 0 : 1, cpu: 1, memoryGiB: 1, storageGiB: 2,
    ...(mode === 'day' ? { days: 3 } : {}) };
  const quote = await requestJson(page, `/student/rentals/quote/${serverId}?${new URLSearchParams(spec)}`, 200);
  return requestJson(page, '/student/rentals', 201, { ...spec, serverId,
    priceVersionId: quote.priceVersionId, templateVersionId: quote.templateVersionId });
}

async function seedOrders() {
  const adminContext = await browser.newContext(), firstContext = await browser.newContext(), secondContext = await browser.newContext();
  try {
    const adminPage = await adminContext.newPage(), firstPage = await firstContext.newPage(), secondPage = await secondContext.newPage();
    await Promise.all([login(adminPage, admin), login(firstPage, student), login(secondPage, secondStudent)]);
    for (const user of [student, secondStudent]) {
      await requestJson(adminPage, '/admin/wallet/grants', 201,
        { targetUserId: user.id, amountMinor: '1000000', reason: '运营统计浏览器合成余额' });
    }
    const hour = await buy(firstPage, 'hour', 's01');
    const activeDay = await buy(firstPage, 'day', 's01');
    await requestJson(firstPage, `/student/rentals/${activeDay.id}/runtime`, 201, { runState: 'stopped', runtimeVersion: '1' });
    const emergencyDay = await buy(secondPage, 'day', 's03');
    const cardless = await buy(secondPage, 'none', 's03');
    // A one-minor hourly charge requires over two covered seconds on this model.
    await delay(2500);
    await requestJson(firstPage, `/student/rentals/${hour.id}/end`, 201, { reason: 'terminate' });
    await requestJson(secondPage, `/student/rentals/${cardless.id}/end`, 201, { reason: 'shutdown' });
    await requestJson(adminPage, `/admin/operations/rentals/${emergencyDay.id}/emergency-end`, 201,
      { category: 'platform_failure', reason: '测试平台故障', evidence: 'SYNTHETIC-ANALYTICS-9-4', confirm: true });
    const { rows } = await pool.query(`SELECT id,rental_mode,status,end_reason,posted_minor,refunded_minor
      FROM hourly_rentals WHERE id=ANY($1)`, [[hour.id, activeDay.id, emergencyDay.id, cardless.id]]);
    assert.equal(rows.length, 4);
    assert.equal(rows.find(row => row.id === activeDay.id).status, 'active');
    assert.equal(rows.find(row => row.id === emergencyDay.id).end_reason, 'emergency');
    assert.ok(BigInt(rows.find(row => row.id === emergencyDay.id).refunded_minor) > 0n);
    assert.ok(BigInt(rows.find(row => row.id === hour.id).posted_minor) > 0n);
    return { hour, activeDay, emergencyDay, cardless };
  } finally {
    await Promise.all([adminContext.close(), firstContext.close(), secondContext.close()]);
  }
}

before(async () => {
  auditDirectory = await mkdtemp(join(tmpdir(), 'gridline-analytics-browser-'));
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
  // Give the synthetic capacity baseline a full trend day while retaining a seven-day coverage gap.
  await pool.query(`UPDATE schema_migrations SET applied_at=applied_at-interval '26 hours'
    WHERE name IN ('006_catalog.sql','013_rental_purchase.sql')`);
  const secret = randomBytes(32).toString('hex');
  await pool.query(`CREATE ROLE ${role} LOGIN PASSWORD '${secret}'`);
  await pool.query('GRANT gridline_runtime TO ' + role);
  url.username = role;
  url.password = secret;
  process.env.DATABASE_URL = url.href;
  const webPort = await freePort(), apiPort = await freePort();
  origin = 'http://127.0.0.1:' + webPort;
  process.env.APP_ORIGIN = origin;
  process.env.SESSION_SECRET = randomBytes(48).toString('hex');
  admin = await account('admin');
  ordinaryAdmin = await account('admin');
  student = await account('student');
  secondStudent = await account('student');
  await pool.query('INSERT INTO auth_emergency_grants(user_id,granted_by) VALUES($1,$1)', [admin.id]);
  process.env.ENABLE_INTERNAL_RENTAL = 'true';
  process.env.ENABLE_INTERNAL_DAILY_RENTAL = 'true';
  process.env.VITE_INTERNAL_RENTAL = 'true';
  process.env.VITE_INTERNAL_DAILY_RENTAL = 'true';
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
  reportFixtures = await seedOrders();
});

test('Chrome 测试数据由真实购买、日租关机、普通结束和紧急结束产生', async () => {
  const { rows } = await pool.query(`SELECT r.id,r.end_reason,i.run_state,x.active
    FROM hourly_rentals r JOIN rental_instances i ON i.id=r.instance_id
    JOIN rental_allocations x ON x.rental_id=r.id`);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.find(row => row.id === reportFixtures.activeDay.id),
    { id: reportFixtures.activeDay.id, end_reason: null, run_state: 'stopped', active: true });
  assert.equal(rows.find(row => row.id === reportFixtures.hour.id).end_reason, 'terminate');
  assert.equal(rows.find(row => row.id === reportFixtures.cardless.id).end_reason, 'shutdown');
  assert.equal(rows.find(row => row.id === reportFixtures.emergencyDay.id).end_reason, 'emergency');
  assert.deepEqual((await pool.query('SELECT * FROM reconciliation_findings()')).rows, []);
});

test('Chrome 会话读取真实报表，返回类型分布、结束分类和每日账务来源', { timeout: 60000 }, async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await login(page, ordinaryAdmin);
    const report = await requestJson(page, analyticsPath, 200);
    assert.equal(report.summary.rentalCount, 4);
    assert.equal(report.summary.normalEnds, 2);
    assert.equal(report.summary.emergencyEnds, 1);
    assert.equal(report.coverage.status, 'partial');
    assert.deepEqual(report.modes.map(item => [item.mode, item.rentalCount]), [['day', 2], ['hour', 1], ['none', 1]]);
    assert.deepEqual(report.models.map(item => [item.gpuModel, item.rentalCount]), [['A100 80GB', 2], ['RTX 4090', 2]]);
    const total = report.detail.items.find(item => item.id === reportFixtures.activeDay.id);
    assert.equal(total.endKind, 'active');
    assert.equal(total.gpu, 1);
    assert.ok(BigInt(report.revenue.dailyPrepayMinor) > BigInt(report.revenue.dayRecognizedMinor));
    assert.ok(BigInt(report.revenue.emergencyFutureRefundMinor) > 0n);
    assert.ok(BigInt(report.revenue.emergencyRevenueRefundMinor) > 0n);
    const ledger = await requestJson(page, `${analyticsPath}?section=ledger`, 200);
    assert.ok(ledger.detail.items.some(item => item.kind === 'daily_refund' && item.orderId === reportFixtures.emergencyDay.id));
    assert.ok(ledger.detail.items.some(item => item.kind === 'emergency_revenue_adjustment' && item.orderId === reportFixtures.emergencyDay.id));
    const users = await requestJson(page, `${analyticsPath}?section=users`, 200);
    assert.deepEqual(new Set(users.detail.items.map(item => item.userId)), new Set([student.id, secondStudent.id]));
    const forbiddenKeys = /"(?:password|passwordHash|evidence|privateImageName|diskPath|code|dataset)":/i;
    assert.ok(!forbiddenKeys.test(JSON.stringify([report, ledger, users])));
  } finally {
    await context.close();
  }
});

async function readyReport(page, action) {
  const reported = page.waitForResponse(response => response.request().method() === 'GET'
    && new URL(response.url()).pathname === '/api/v1/admin/analytics');
  await action();
  const response = await reported;
  const payload = await response.json();
  assert.equal(response.status(), 200, JSON.stringify(payload));
  await page.waitForLoadState('domcontentloaded');
  return { payload, query: new URL(response.url()).searchParams };
}

async function setTheme(page, theme, button) {
  if (await page.locator('html').getAttribute('data-theme') !== theme) await button.click();
  await page.waitForFunction(value => globalThis.document.documentElement.dataset.theme === value, theme);
}

function layout(page) {
  return page.evaluate(() => {
    const main = globalThis.document.querySelector('main');
    const headline = main.querySelector('h1').getBoundingClientRect();
    const grid = main.querySelector('.stat-grid');
    return {
      pageOverflow: globalThis.document.documentElement.scrollWidth > globalThis.innerWidth,
      h1Left: Math.round(headline.left), h1Top: Math.round(headline.top),
      stats: grid?.children.length ?? 0,
      columns: grid ? globalThis.getComputedStyle(grid).gridTemplateColumns.split(' ').length : 0,
      cardWidths: [...(grid?.children ?? [])].map(card => Math.round(card.getBoundingClientRect().width)),
    };
  });
}

async function businessState() {
  const { rows } = await pool.query(`SELECT
    (SELECT md5(string_agg(to_jsonb(r)::text, ',' ORDER BY r.id)) FROM hourly_rentals r) AS rentals,
    (SELECT md5(string_agg(to_jsonb(t)::text, ',' ORDER BY t.id)) FROM wallet_transactions t) AS ledger,
    (SELECT md5(string_agg(to_jsonb(c)::text, ',' ORDER BY c.id)) FROM server_capacity c) AS capacity,
    (SELECT count(*)::int FROM rental_emergency_actions) AS emergency`);
  return rows;
}

test('Chrome 正式运营概览和运营统计导航、键盘与八组 V4 截图对照', { timeout: 180000 }, async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light', locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  try {
    const page = await context.newPage(), prototype = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await login(page, ordinaryAdmin);
    await page.getByText('GPU 占用趋势', { exact: true }).waitFor();
    const reportLink = page.getByRole('button', { name: /查看统计/ });
    await reportLink.focus();
    await readyReport(page, () => page.keyboard.press('Enter'));
    assert.equal(new URL(page.url()).pathname, analyticsPath);
    await page.getByRole('heading', { name: '运营统计', exact: true }).waitFor();
    assert.equal(await page.getByRole('navigation', { name: '主导航' })
      .getByRole('button', { name: '运营统计', exact: true }).getAttribute('aria-current'), 'page');
    await page.goBack();
    await page.getByText('GPU 占用趋势', { exact: true }).waitFor();
    const chartData = page.getByText('查看图表数据', { exact: true });
    await chartData.focus();
    await page.keyboard.press('Enter');
    const trendTable = page.getByRole('region', { name: 'GPU 占用趋势图表数据' }).getByRole('table');
    await trendTable.waitFor();
    assert.ok(await trendTable.getByRole('columnheader').count() >= 2);
    assert.ok(await trendTable.getByRole('row').count() > 1);
    await page.goForward();
    await page.getByRole('heading', { name: '运营统计', exact: true }).waitFor();
    assert.equal(await page.locator('iframe').count(), 0);

    await prototype.goto(pathToFileURL(prototypePath).href);
    await prototype.getByRole('button', { name: /学生视图/ }).click();
    const measurements = [];
    for (const view of [{ kind: 'admin', path: '/admin', heading: '运营概览' }, { kind: 'analytics', path: analyticsPath, heading: '运营统计' }]) {
      await page.setViewportSize({ width: 1280, height: 800 });
      await prototype.setViewportSize({ width: 1280, height: 800 });
      await readyReport(page, () => page.goto(origin + view.path));
      await page.locator('h1').waitFor();
      assert.equal(await page.locator('h1').innerText(), view.heading);
      await prototype.locator(`.sidebar [data-go="${view.kind}"]`).click();
      assert.equal(await prototype.locator('h1').innerText(), view.heading);
      await page.locator('.stat-grid .metric').first().waitFor();
      for (const width of [1280, 655]) {
        await page.setViewportSize({ width, height: 800 });
        await prototype.setViewportSize({ width, height: 800 });
        for (const theme of ['light', 'dark']) {
          await setTheme(page, theme, page.getByRole('button', { name: '切换浅色或深色主题' }));
          await setTheme(prototype, theme, prototype.locator('.topbar [data-action="theme"]'));
          await page.screenshot({ path: resolve(evidence, `admin-react-${view.kind}-${theme}-${width}x800.png`), animations: 'disabled' });
          await prototype.screenshot({ path: resolve(evidence, `admin-v4-${view.kind}-${theme}-${width}x800.png`), animations: 'disabled' });
          if (view.kind === 'analytics' && width === 1280 && theme === 'light') {
            await page.screenshot({ path: resolve(evidence, 'admin-react-analytics-full-page.png'), fullPage: true, animations: 'disabled' });
          }
          const actual = await layout(page), expected = await layout(prototype);
          measurements.push({ view: view.kind, viewport: `${width}x800`, theme, actual, v4: expected });
          assert.equal(actual.pageOverflow, false, `${view.heading} ${width} ${theme} 整页横向溢出`);
          assert.equal(actual.stats, expected.stats, `${view.heading} V4 指标卡数量`);
          assert.deepEqual(actual.cardWidths, expected.cardWidths, `${view.heading} V4 指标卡宽度`);
        }
      }
    }
    const modelTable = page.getByRole('table').filter({ hasText: '租借次数' }).first();
    await modelTable.waitFor();
    assert.ok(await modelTable.getByRole('columnheader').count() >= 3);
    assert.ok(await modelTable.getByRole('row').count() > 1);
    const mobileNavigation = page.getByRole('button', { name: '打开导航', exact: true });
    await mobileNavigation.focus();
    await page.keyboard.press('Enter');
    assert.equal(await mobileNavigation.getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('Escape');
    assert.equal(await mobileNavigation.getAttribute('aria-expanded'), 'false');
    assert.equal(await mobileNavigation.evaluate(element => element === globalThis.document.activeElement), true);
    await writeFile(resolve(evidence, 'paired-layout-measurements.json'), JSON.stringify(measurements, null, 2) + '\n');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('Chrome 真实统计筛选、无数据和部分数据提示，并验证权限与只读', { timeout: 90000 }, async () => {
  const context = await browser.newContext({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  const studentContext = await browser.newContext({ locale: 'zh-CN' });
  try {
    const page = await context.newPage(), studentPage = await studentContext.newPage();
    const writes = [];
    await login(page, ordinaryAdmin);
    page.on('request', request => {
      if (new URL(request.url()).pathname.startsWith('/api/v1/admin/analytics') && request.method() !== 'GET') {
        writes.push(request.method());
      }
    });
    const stateBefore = await businessState();

    await readyReport(page, () => page.goto(origin + analyticsPath));
    await page.getByRole('heading', { name: '运营统计', exact: true }).waitFor();
    await page.getByText(/历史仅部分可核对|部分覆盖|覆盖不足|部分数据|历史覆盖|部分区间/).first().waitFor();
    const thirtyDays = await readyReport(page, () => page.getByRole('button', { name: '近 30 日', exact: true }).click());
    assert.equal(Date.parse(thirtyDays.payload.range.to) - Date.parse(thirtyDays.payload.range.from), 30 * 86400 * 1000);
    const sevenDays = await readyReport(page, () => page.getByRole('button', { name: '近 7 日', exact: true }).click());
    assert.equal(Date.parse(sevenDays.payload.range.to) - Date.parse(sevenDays.payload.range.from), 7 * 86400 * 1000);
    await page.getByRole('heading', { name: 'GPU 型号租借分布', exact: true }).waitFor();
    const modelTable = page.getByRole('table').filter({ hasText: 'RTX 4090' }).first();
    await modelTable.getByRole('row').filter({ hasText: 'RTX 4090' }).first().waitFor();
    await modelTable.getByRole('row').filter({ hasText: 'A100 80GB' }).first().waitFor();

    await page.getByLabel('服务器', { exact: true }).selectOption('s03');
    await page.getByLabel('GPU 型号', { exact: true }).selectOption('A100 80GB');
    await page.getByLabel('租借类型', { exact: true }).selectOption('day');
    await page.getByLabel('结束类别', { exact: true }).selectOption('emergency');
    await page.getByLabel('结束原因', { exact: true }).selectOption('emergency');
    const apply = page.getByRole('button', { name: '应用筛选', exact: true });
    const filtered = await readyReport(page, () => apply.click());
    for (const [key, value] of Object.entries({ serverId: 's03', gpuModel: 'A100 80GB', mode: 'day', endKind: 'emergency', endReason: 'emergency' })) {
      assert.equal(filtered.query.get(key), value);
    }
    const expectedOrder = reportFixtures.emergencyDay.id;
    const otherIds = [reportFixtures.activeDay.id, reportFixtures.hour.id, reportFixtures.cardless.id];
    const filteredIds = filtered.payload.detail.items.map(item => item.id);
    assert.ok(filteredIds.includes(expectedOrder), '过滤后的报表包含实际紧急结束订单');
    assert.ok(otherIds.every(id => !filteredIds.includes(id)), '过滤结果不混入不符合条件的订单');
    await page.getByText(expectedOrder, { exact: false }).first().waitFor();
    assert.equal(await page.getByRole('table').filter({ hasText: 'RTX 4090' }).count(), 0);
    const ledger = await readyReport(page, () => page.getByRole('button', { name: '消费流水', exact: true }).click());
    assert.equal(ledger.query.get('section'), 'ledger');
    assert.ok(ledger.payload.detail.items.some(item => item.kind === 'daily_refund' && item.orderId === expectedOrder));
    const users = await readyReport(page, () => page.getByRole('button', { name: '用户消费', exact: true }).click());
    assert.equal(users.query.get('section'), 'users');
    assert.deepEqual(users.payload.detail.items.map(item => item.userId), [secondStudent.id]);
    await readyReport(page, () => page.getByRole('button', { name: '租借明细', exact: true }).click());

    await page.getByLabel('开始时间', { exact: true }).fill('2020-01-01T00:00');
    await page.getByLabel('结束时间', { exact: true }).fill('2020-01-02T00:00');
    const empty = await readyReport(page, () => apply.click());
    assert.match(empty.query.get('from'), /^2019-12-31T16:00/);
    assert.match(empty.query.get('to'), /^2020-01-01T16:00/);
    await page.getByText('无数据', { exact: true }).first().waitFor();
    assert.ok((await page.locator('main').innerText()).match(/2020/), '空结果保留所选区间');
    assert.equal(await page.getByText(expectedOrder, { exact: false }).count(), 0);
    await page.screenshot({ path: resolve(evidence, 'admin-react-analytics-empty-range.png'), animations: 'disabled' });

    await login(studentPage, student);
    const forbidden = await studentPage.request.get(origin + '/api/v1' + analyticsPath);
    assert.equal(forbidden.status(), 403);
    await studentPage.goto(origin + analyticsPath);
    await studentPage.getByRole('heading', { name: '无权访问此页面' }).waitFor();
    assert.equal(await studentPage.getByRole('heading', { name: '运营统计' }).count(), 0);
    assert.deepEqual(await businessState(), stateBefore);
    assert.deepEqual(writes, []);
  } finally {
    await Promise.all([context.close(), studentContext.close()]);
  }
});

test('Chrome 实际租借明细翻页覆盖超过 100 笔真实订单', { timeout: 300000 }, async () => {
  const adminContext = await browser.newContext({ locale: 'zh-CN' }), userContext = await browser.newContext({ locale: 'zh-CN' });
  try {
    const adminPage = await adminContext.newPage(), userPage = await userContext.newPage();
    await login(userPage, secondStudent);
    const ids = [reportFixtures.cardless.id];
    for (let index = 0; index < 103; index++) {
      const order = await buy(userPage, 'none', 's03');
      await requestJson(userPage, `/student/rentals/${order.id}/end`, 201, { reason: 'terminate' });
      ids.push(order.id);
    }
    const expected = [...ids].reverse();
    await login(adminPage, ordinaryAdmin);
    await readyReport(adminPage, () => adminPage.goto(origin + analyticsPath));
    await adminPage.getByLabel('服务器', { exact: true }).selectOption('s03');
    await adminPage.getByLabel('租借类型', { exact: true }).selectOption('none');
    let report = await readyReport(adminPage, () => adminPage.getByRole('button', { name: '应用筛选', exact: true }).click());
    const snapshot = report.payload.range.asOf;
    assert.ok(snapshot);
    assert.equal(report.payload.summary.rentalCount, expected.length);
    const afterSnapshot = await buy(userPage, 'none', 's03');
    await requestJson(userPage, `/student/rentals/${afterSnapshot.id}/end`, 201, { reason: 'terminate' });
    const seen = [];
    for (;;) {
      assert.equal(report.payload.range.asOf, snapshot, '分页复用首个报告的快照时刻');
      assert.equal(report.payload.summary.rentalCount, expected.length);
      assert.equal(report.payload.detail.section, 'rentals');
      const contained = report.payload.detail.items.map(item => item.id);
      assert.ok(contained.length > 0, '每页有实际记录');
      assert.deepEqual(contained, expected.slice(seen.length, seen.length + contained.length));
      assert.ok(contained.every(id => !seen.includes(id)), '翻页无重复订单');
      assert.ok(!contained.includes(afterSnapshot.id));
      await adminPage.getByText(contained[0], { exact: false }).first().waitFor();
      seen.push(...contained);
      if (seen.length === expected.length) break;
      const next = adminPage.getByRole('button', { name: '下一页', exact: true }).first();
      report = await readyReport(adminPage, () => next.click());
      assert.ok(report.query.get('cursor'));
    }
    assert.deepEqual(seen, expected);
  } finally {
    await Promise.all([adminContext.close(), userContext.close()]);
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
    const actual = await realpath(auditDirectory);
    assert.equal(dirname(actual), await realpath(tmpdir()));
    assert.match(basename(actual), /^gridline-analytics-browser-/);
    await rm(actual, { recursive: true, force: true });
  }
});
