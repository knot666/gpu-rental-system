import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { randomBytes, randomUUID, scrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { mkdir, writeFile, mkdtemp, realpath, rm } from 'node:fs/promises';
import { resolve, join, dirname, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL, URLSearchParams } from 'node:url';
import pg from 'pg';
import { chromium } from 'playwright-core';
import { createServer as createViteServer } from 'vite';

const source = new URL(process.env.TEST_DATABASE_URL);
assert.match(source.pathname, /^\/[a-z0-9_]+_test$/);
const evidence = resolve('_bmad-output/implementation-artifacts/visual-evidence/story-9-3');
const prototypePath = resolve('_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console-visual-v4.html');
const password = 'SyntheticBrowser-' + randomBytes(16).toString('hex');
const database = 'gridline_emergency_browser_' + randomBytes(6).toString('hex') + '_test';
const role = 'gridline_emergency_browser_' + randomBytes(6).toString('hex');
const workerRole = role + '_worker';
const hashPassword = promisify(scrypt);
let maintenance, pool, app, vite, browser, origin, student, admin, ordinaryAdmin, auditDirectory, workerConnectionString;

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

async function buy(page, mode) {
  const spec = { mode, gpu: mode === 'none' ? 0 : 1, cpu: 1, memoryGiB: 1, storageGiB: 2,
    ...(mode === 'day' ? { days: 3 } : {}) };
  const quoted = await api(page, '/student/rentals/quote/s03?' + new URLSearchParams(spec));
  const quote = await quoted.json();
  assert.equal(quoted.status(), 200, JSON.stringify(quote));
  const purchased = await api(page, '/student/rentals', { ...spec, serverId: 's03',
    priceVersionId: quote.priceVersionId, templateVersionId: quote.templateVersionId });
  const rental = await purchased.json();
  assert.equal(purchased.status(), 201, JSON.stringify(rental));
  return rental;
}

async function checkEnded(rental, actor) {
  const result = await pool.query(`SELECT r.status,r.end_reason,r.refunded_minor::text,
    i.data_state,i.run_state,
    extract(epoch FROM (i.retained_until-r.ended_at))::text AS retained_seconds,
    a.active,rr.amount_minor::text,
    (SELECT count(*)::int FROM rental_emergency_actions e WHERE e.rental_id=r.id AND e.actor_user_id=$2) AS actions,
    (SELECT count(*)::int FROM notice_events n WHERE n.object_id=r.id::text AND n.kind='emergency_ended') AS notices
    FROM hourly_rentals r JOIN rental_instances i ON i.id=r.instance_id
    JOIN rental_allocations a ON a.rental_id=r.id
    JOIN rental_reservations rr ON rr.rental_id=r.id WHERE r.id=$1`, [rental.id, actor.id]);
  const row = result.rows[0];
  assert.equal(row.status, 'ended');
  assert.equal(row.end_reason, 'emergency');
  assert.equal(row.data_state, 'retained');
  assert.equal(row.run_state, 'stopped');
  assert.equal(Number(row.retained_seconds), 15 * 24 * 3600);
  assert.equal(row.active, false);
  assert.equal(row.amount_minor, '0');
  assert.equal(row.actions, 1);
  assert.equal(row.notices, 1);
  assert.deepEqual((await pool.query('SELECT * FROM reconciliation_findings()')).rows, []);
  return row;
}

async function fillReason(dialog, category, reason) {
  await dialog.getByLabel('限定事由', { exact: true }).selectOption(category);
  await dialog.getByLabel('处置原因', { exact: true }).fill(reason);
  await dialog.getByLabel('证据或记录编号', { exact: true }).fill('Synthetic evidence ' + category);
}

before(async () => {
  auditDirectory = await mkdtemp(join(tmpdir(), 'gridline-emergency-browser-'));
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
  await pool.query("CREATE ROLE " + workerRole + " LOGIN PASSWORD '" + secret + "'");
  await pool.query('GRANT gridline_notice_worker TO ' + workerRole);
  url.username = role;
  url.password = secret;
  process.env.DATABASE_URL = url.href;
  const workerUrl = new URL(url);
  workerUrl.username = workerRole;
  workerConnectionString = workerUrl.href;
  const webPort = await freePort(), apiPort = await freePort();
  origin = 'http://127.0.0.1:' + webPort;
  process.env.APP_ORIGIN = origin;
  process.env.SESSION_SECRET = randomBytes(48).toString('hex');
  student = await account('student');
  admin = await account('admin');
  ordinaryAdmin = await account('admin');
  await pool.query('INSERT INTO auth_emergency_grants(user_id,granted_by) VALUES($1,$2)', [admin.id, ordinaryAdmin.id]);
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
});

test('Chrome 紧急日租结束、三模式回执、未知结果重试与四组 V4 对照', { timeout: 180000 }, async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light', locale: 'zh-CN' });
  const studentContext = await browser.newContext({ locale: 'zh-CN' });
  const page = await context.newPage();
  const studentPage = await studentContext.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  studentPage.on('pageerror', error => errors.push(error.message));
  try {
    await login(page, admin);
    const grant = await api(page, '/admin/wallet/grants',
      { targetUserId: student.id, amountMinor: '1000000', reason: '紧急处置浏览器合成余额' });
    assert.equal(grant.status(), 201);
    await login(studentPage, student);
    const daily = await buy(studentPage, 'day');
    const hourly = await buy(studentPage, 'hour');
    const cardless = await buy(studentPage, 'none');
    const listed = await api(page, '/admin/operations/rentals');
    assert.equal(listed.status(), 200, await listed.text());
    const metadata = (await listed.json()).items;
    for (const item of metadata) {
      assert.deepEqual(Object.keys(item).sort(), ['id', 'instanceId', 'userId', 'serverId', 'mode', 'status',
        'gpu', 'cpu', 'memoryGiB', 'storageGiB', 'runState', 'dataState', 'startsAt', 'scheduledEndAt',
        'endedAt', 'endReason', 'postedMinor', 'refundedMinor', 'category', 'reason', 'evidence',
        'actorUserId', 'refundBreakdown', 'audit'].sort());
      assert.equal(item.audit, null);
    }
    await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '实例与租借', exact: true }).click();
    assert.equal(new URL(page.url()).pathname, '/admin/operations');
    await page.getByRole('heading', { name: '实例与租借', exact: true }).waitFor();
    await page.getByRole('button', { name: '紧急结束…', exact: true }).nth(2).waitFor();
    await page.reload();
    await page.getByRole('button', { name: '紧急结束…', exact: true }).nth(2).waitFor();
    assert.equal(await page.locator('iframe').count(), 0);

    const prototype = await context.newPage();
    await prototype.goto(pathToFileURL(prototypePath).href);
    await prototype.getByRole('button', { name: /学生视图/ }).click();
    await prototype.locator('[data-go="operations"]').first().click();
    await prototype.getByRole('heading', { name: '实例与租借', exact: true }).waitFor();
    const measurements = [];
    for (const width of [1280, 655]) {
      await page.setViewportSize({ width, height: 800 });
      await prototype.setViewportSize({ width, height: 800 });
      for (const theme of ['light', 'dark']) {
        if (theme === 'dark') {
          await page.getByRole('button', { name: '切换浅色或深色主题' }).click();
          await prototype.locator('.topbar [data-action="theme"]').click();
        }
        await page.screenshot({ path: resolve(evidence, `admin-react-operations-${theme}-${width}x800.png`), animations: 'disabled' });
        await prototype.screenshot({ path: resolve(evidence, `admin-v4-operations-${theme}-${width}x800.png`), animations: 'disabled' });
        const overflow = await page.evaluate(() => globalThis.document.documentElement.scrollWidth > globalThis.innerWidth);
        measurements.push({ width, theme, horizontalOverflow: overflow });
        assert.equal(overflow, false, `${theme} ${width} 页面横向溢出`);
      }
      await page.getByRole('button', { name: '切换浅色或深色主题' }).click();
      await prototype.locator('.topbar [data-action="theme"]').click();
    }
    await writeFile(resolve(evidence, 'viewport-verification.json'), JSON.stringify(measurements, null, 2) + '\n');
    await page.setViewportSize({ width: 1280, height: 800 });
    const dailyTrigger = page.getByRole('row').filter({ hasText: daily.id }).getByRole('button', { name: '紧急结束…', exact: true });
    await dailyTrigger.click();
    const dialog = page.getByRole('alertdialog', { name: '确认紧急结束' });
    await dialog.getByRole('region', { name: '紧急结束预估' }).waitFor();
    await dialog.getByRole('button', { name: '确认紧急结束', exact: true }).click();
    await dialog.getByRole('alert').filter({ hasText: '请选择限定事由，并填写原因和证据' }).waitFor();
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM rental_emergency_actions')).rows[0].count, 0);
    assert.deepEqual(await dialog.getByLabel('限定事由').locator('option').allTextContents(),
      ['请选择', '安全事件', '严重状态错误', '平台故障']);
    await fillReason(dialog, 'platform_failure', '模拟平台故障，结束日租并核对退款');
    await dialog.screenshot({ path: resolve(evidence, 'admin-react-daily-confirm-light.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 655, height: 800 });
    await dialog.screenshot({ path: resolve(evidence, 'admin-react-daily-confirm-light-655x800.png'), animations: 'disabled' });
    assert.equal(await page.evaluate(() => globalThis.document.documentElement.scrollWidth > globalThis.innerWidth), false);
    await page.setViewportSize({ width: 1280, height: 800 });
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.ok(await dailyTrigger.evaluate(element => element === globalThis.document.activeElement));
    assert.equal((await pool.query('SELECT status FROM hourly_rentals WHERE id=$1', [daily.id])).rows[0].status, 'active');
    await dailyTrigger.click();
    await dialog.getByRole('region', { name: '紧急结束预估' }).waitFor();
    await dialog.getByLabel('限定事由').focus();
    await page.keyboard.press('Shift+Tab');
    assert.ok(await dialog.getByRole('button', { name: '确认紧急结束', exact: true })
      .evaluate(element => element === globalThis.document.activeElement));
    await page.keyboard.press('Tab');
    assert.ok(await dialog.getByLabel('限定事由').evaluate(element => element === globalThis.document.activeElement));
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.ok(await dailyTrigger.evaluate(element => element === globalThis.document.activeElement));
    await dailyTrigger.click();
    await dialog.getByRole('region', { name: '紧急结束预估' }).waitFor();
    await fillReason(dialog, 'platform_failure', '模拟平台故障，结束日租并核对退款');
    const dailyResponse = page.waitForResponse(response => response.url().endsWith(`/${daily.id}/emergency-end`) && response.request().method() === 'POST');
    await dialog.getByRole('button', { name: '确认紧急结束', exact: true }).click();
    const dailyResult = await (await dailyResponse).json();
    const receipt = page.getByRole('status', { name: '紧急结束结果' });
    await receipt.getByText('紧急结束已完成', { exact: true }).waitFor();
    assert.ok((await receipt.innerText()).includes(daily.id));
    assert.ok((await receipt.innerText()).includes('HALF_UP'));
    const dailyRow = await checkEnded(daily, admin);
    assert.equal(dailyRow.refunded_minor, dailyResult.refundedMinor);
    assert.ok(BigInt(dailyResult.refundBreakdown.currentRefundMinor) > 0n);
    assert.ok(BigInt(dailyResult.refundBreakdown.futureRefundMinor) > 0n);
    assert.equal(BigInt(dailyResult.refundedMinor), BigInt(dailyResult.refundBreakdown.currentRefundMinor) + BigInt(dailyResult.refundBreakdown.futureRefundMinor));
    await receipt.screenshot({ path: resolve(evidence, 'admin-react-daily-receipt-light.png'), animations: 'disabled' });

    // Lose both the committed response and the first result lookup, then retry with the original key.
    const keys = [];
    await page.route(`**/api/v1/admin/operations/rentals/${hourly.id}/emergency-end`, async route => {
      keys.push(route.request().headers()['idempotency-key']);
      const response = await route.fetch();
      assert.equal(response.status(), 201, await response.text());
      await route.abort('failed');
    }, { times: 1 });
    await page.route('**/api/v1/admin/operations/rentals/emergency-result?*', route => route.abort('failed'), { times: 1 });
    await page.getByRole('row').filter({ hasText: hourly.id }).getByRole('button', { name: '紧急结束…', exact: true }).click();
    await dialog.getByRole('region', { name: '紧急结束预估' }).waitFor();
    await fillReason(dialog, 'security_incident', '合成安全事件响应丢失重试');
    await dialog.getByRole('button', { name: '确认紧急结束', exact: true }).click();
    await dialog.getByRole('alert').waitFor();
    await checkEnded(hourly, admin);
    const retried = page.waitForRequest(request => request.url().endsWith(`/${hourly.id}/emergency-end`) && request.method() === 'POST');
    await dialog.getByRole('button', { name: '确认紧急结束', exact: true }).click();
    keys.push((await retried).headers()['idempotency-key']);
    await dialog.waitFor({ state: 'detached' });
    await receipt.getByText(hourly.id, { exact: true }).waitFor();
    assert.equal(keys[0], keys[1]);
    await checkEnded(hourly, admin);
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM rental_emergency_keys WHERE rental_id=$1', [hourly.id])).rows[0].count, 1);
    await receipt.screenshot({ path: resolve(evidence, 'admin-react-hour-replayed-receipt-light.png'), animations: 'disabled' });

    await page.getByRole('row').filter({ hasText: cardless.id }).getByRole('button', { name: '紧急结束…', exact: true }).click();
    await dialog.getByRole('region', { name: '紧急结束预估' }).waitFor();
    await fillReason(dialog, 'severe_state_error', '合成严重状态错误结束无卡实例');
    await dialog.getByRole('button', { name: '确认紧急结束', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    await receipt.getByText(cardless.id, { exact: true }).waitFor();
    await checkEnded(cardless, admin);
    await receipt.screenshot({ path: resolve(evidence, 'admin-react-cardless-receipt-light.png'), animations: 'disabled' });

    const { runNoticeWorkerOnce } = await import('../apps/api/dist/worker/notice-worker.js');
    const delivered = await runNoticeWorkerOnce(workerConnectionString);
    assert.ok(delivered.filter(item => item.status === 'sent').length >= 3);
    await studentPage.goto(origin + '/student/notifications');
    const notice = studentPage.locator('.price-notice-row').filter({ hasText: daily.id });
    await notice.getByText(/租借已紧急结束/).waitFor();
    await notice.screenshot({ path: resolve(evidence, 'student-react-emergency-notice-light.png'), animations: 'disabled' });
    const inbox = await api(studentPage, '/student/notification-center');
    const notifications = (await inbox.json()).notices.filter(item => item.kind === 'emergency_ended');
    assert.equal(notifications.length, 3);
    await runNoticeWorkerOnce(workerConnectionString);
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM notice_inbox i JOIN notice_events e ON e.id=i.event_id WHERE e.kind='emergency_ended'")).rows[0].count, 3);

    await page.setViewportSize({ width: 655, height: 800 });
    await page.reload();
    const auditTrigger = page.getByRole('row').filter({ hasText: daily.id }).getByRole('button', { name: '查看处置审计' });
    await auditTrigger.focus();
    await page.keyboard.press('Enter');
    const audit = page.getByRole('region', { name: '紧急处置审计' });
    await audit.getByText(/用户通知 · 已送达/).waitFor();
    const detailResponse = await api(page, `/admin/operations/rentals/${daily.id}`);
    assert.equal(detailResponse.status(), 200, await detailResponse.text());
    const detail = await detailResponse.json();
    assert.equal(detail.actorUserId, admin.id);
    assert.deepEqual(detail.audit.before, { status: 'active', runState: 'gpu_running', dataState: 'active_data' });
    assert.deepEqual(detail.audit.after, { status: 'ended', runState: 'stopped', dataState: 'retained' });
    assert.deepEqual(detail.audit.released, { gpu: 1, cpu: 1, memoryGiB: 1 });
    assert.equal(detail.audit.notice.state, 'sent');
    assert.equal(Date.parse(detail.audit.retainedUntil) - Date.parse(detail.audit.occurredAt), 360 * 60 * 60 * 1000);
    assert.ok((await audit.innerText()).includes(detail.audit.notice.eventId));
    assert.ok((await audit.innerText()).includes('模拟平台故障，结束日租并核对退款'));
    assert.ok((await audit.innerText()).includes('Synthetic evidence platform_failure'));
    const stateTable = audit.getByRole('table', { name: '处置前后状态' });
    assert.equal(await stateTable.getByRole('row').filter({ hasText: '处置前' }).getByText('有卡运行').count(), 1);
    assert.equal(await stateTable.getByRole('row').filter({ hasText: '处置后' }).getByText('保留中').count(), 1);
    await audit.screenshot({ path: resolve(evidence, 'admin-react-persisted-audit-light-655x800.png'), animations: 'disabled' });
    await audit.getByRole('button', { name: '关闭审计' }).click();
    assert.ok(await auditTrigger.evaluate(element => element === globalThis.document.activeElement));
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
    await studentContext.close();
  }
});

test('Chrome 普通管理员与学生权限、非法输入和加载失败恢复', { timeout: 90000 }, async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const studentContext = await browser.newContext();
  const studentPage = await studentContext.newPage();
  const privilegedContext = await browser.newContext();
  const privileged = await privilegedContext.newPage();
  try {
    await login(page, ordinaryAdmin);
    await login(studentPage, student);
    await login(privileged, admin);
    const rental = await buy(studentPage, 'none');
    const listed = await api(page, '/admin/operations/rentals');
    assert.equal(listed.status(), 200, await listed.text());
    await page.goto(origin + '/admin/operations');
    await page.getByRole('row').filter({ hasText: rental.id }).waitFor();
    assert.equal(await page.getByRole('button', { name: '紧急结束…', exact: true }).count(), 0);
    const valid = { category: 'platform_failure', reason: '权限测试', evidence: 'Synthetic evidence', confirm: true };
    assert.equal((await api(page, `/admin/operations/rentals/${rental.id}/emergency-end`, valid)).status(), 403);
    assert.equal((await api(page, `/admin/operations/rentals/${rental.id}/emergency-quote`)).status(), 403);
    assert.equal((await api(studentPage, '/admin/operations/rentals')).status(), 403);
    assert.equal((await api(studentPage, `/admin/operations/rentals/${rental.id}/emergency-end`, valid)).status(), 403);
    for (const invalid of [
      { ...valid, category: 'other_user_demand' },
      { ...valid, reason: '' },
      { ...valid, evidence: '' },
      { ...valid, confirm: false },
    ]) {
      assert.equal((await api(privileged, `/admin/operations/rentals/${rental.id}/emergency-end`, invalid)).status(), 400);
    }
    assert.equal((await pool.query('SELECT status FROM hourly_rentals WHERE id=$1', [rental.id])).rows[0].status, 'active');
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM rental_emergency_actions WHERE rental_id=$1', [rental.id])).rows[0].count, 0);
    await page.screenshot({ path: resolve(evidence, 'admin-react-no-emergency-grant-light.png'), animations: 'disabled' });
    await page.route('**/api/v1/admin/operations/rentals', route => route.abort('failed'), { times: 1 });
    await page.getByRole('button', { name: '刷新', exact: true }).click();
    await page.getByRole('alert').waitFor();
    await page.getByRole('button', { name: '刷新', exact: true }).click();
    await page.getByRole('alert').waitFor({ state: 'detached' });
    await page.getByRole('row').filter({ hasText: rental.id }).waitFor();
    await privileged.goto(origin + '/admin/operations');
    await privileged.getByRole('row').filter({ hasText: rental.id }).getByRole('button', { name: '紧急结束…', exact: true }).click();
    const dialog = privileged.getByRole('alertdialog', { name: '确认紧急结束' });
    await dialog.getByRole('region', { name: '紧急结束预估' }).waitFor();
    await fillReason(dialog, 'platform_failure', '加载页面后撤销授权');
    await pool.query('UPDATE auth_emergency_grants SET revoked_at=clock_timestamp() WHERE user_id=$1', [admin.id]);
    await dialog.getByRole('button', { name: '确认紧急结束', exact: true }).click();
    await dialog.getByRole('alert').waitFor();
    assert.equal((await pool.query('SELECT status FROM hourly_rentals WHERE id=$1', [rental.id])).rows[0].status, 'active');
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM rental_emergency_actions WHERE rental_id=$1', [rental.id])).rows[0].count, 0);
    await dialog.screenshot({ path: resolve(evidence, 'admin-react-revoked-after-open-light.png'), animations: 'disabled' });
    await pool.query('UPDATE auth_emergency_grants SET revoked_at=NULL WHERE user_id=$1', [admin.id]);
    assert.deepEqual((await pool.query('SELECT * FROM reconciliation_findings()')).rows, []);
  } finally {
    await context.close();
    await studentContext.close();
    await privilegedContext.close();
  }
});

test('Chrome 取消旧订单后迟到预估不能覆盖新订单确认', { timeout: 60000 }, async () => {
  const context = await browser.newContext();
  const studentContext = await browser.newContext();
  const page = await context.newPage();
  const studentPage = await studentContext.newPage();
  let releaseQuote;
  try {
    await login(page, admin);
    await login(studentPage, student);
    const daily = await buy(studentPage, 'day');
    const cardless = await buy(studentPage, 'none');
    await page.goto(origin + '/admin/operations');
    await page.getByRole('row').filter({ hasText: daily.id }).waitFor();
    let markFetched;
    const fetched = new Promise(resolveFetched => { markFetched = resolveFetched; });
    const release = new Promise(resolveRelease => { releaseQuote = resolveRelease; });
    await page.route(`**/api/v1/admin/operations/rentals/${daily.id}/emergency-quote`, async route => {
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      markFetched();
      await release;
      await route.fulfill({ response });
    }, { times: 1 });
    await page.getByRole('row').filter({ hasText: daily.id }).getByRole('button', { name: '紧急结束…', exact: true }).click();
    await fetched;
    const dialog = page.getByRole('alertdialog', { name: '确认紧急结束' });
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    await page.getByRole('row').filter({ hasText: cardless.id }).getByRole('button', { name: '紧急结束…', exact: true }).click();
    await dialog.getByRole('region', { name: '紧急结束预估' }).waitFor();
    assert.equal((await dialog.innerText()).includes('HALF_UP'), false);
    const staleResponse = page.waitForResponse(response => response.url().endsWith(`/${daily.id}/emergency-quote`));
    releaseQuote();
    await staleResponse;
    await page.evaluate(() => new Promise(resolveFrame => {
      globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolveFrame));
    }));
    await dialog.screenshot({ path: resolve(evidence, 'admin-react-switched-order-quote-light.png'), animations: 'disabled' });
    assert.ok((await dialog.innerText()).includes(cardless.id));
    assert.equal((await dialog.innerText()).includes('HALF_UP'), false, '旧日租预估不得污染新无卡订单确认');
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    for (const rental of [daily, cardless]) {
      assert.equal((await pool.query('SELECT status FROM hourly_rentals WHERE id=$1', [rental.id])).rows[0].status, 'active');
    }
  } finally {
    releaseQuote?.();
    await context.close();
    await studentContext.close();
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
    await maintenance.query('DROP ROLE IF EXISTS ' + workerRole);
    await maintenance.end();
  }
  if (auditDirectory) {
    const cleanup = await realpath(auditDirectory);
    assert.equal(dirname(cleanup), await realpath(tmpdir()));
    assert.ok(basename(cleanup).startsWith('gridline-emergency-browser-'));
    await rm(cleanup, { recursive: true, force: true });
  }
});
