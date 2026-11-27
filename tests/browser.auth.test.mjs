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
const workspaceEvidence = resolve('_bmad-output/implementation-artifacts/visual-evidence/story-1-2');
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
  await mkdir(workspaceEvidence, { recursive: true });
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

test('Story 1.2：V4 与 React 的角色、主题及窄屏同条件截图', async () => {
  const prototype = await context.newPage();
  await prototype.goto(pathToFileURL(v4Prototype).toString());
  let current = await newPage();
  for (const account of [student, admin]) {
    await login(current, account);
    const role = account.role;
    const preview = await context.newPage();
    await preview.goto(`${origin}/${role}/preview/${role === 'student' ? 'overview' : 'admin'}`);
    await preview.getByText('视觉预览').first().waitFor();
    assert.equal(await preview.getByTitle(/隔离原型/).getAttribute('sandbox'), 'allow-scripts');
    const prototypeRole = role === 'student' ? 'v4-student' : 'v4-admin';
    if (!(await prototype.locator(`.app.${prototypeRole}`).count())) {
      await prototype.getByRole('button', { name: /视图/ }).click();
    }
    await prototype.locator(`.app.${prototypeRole}`).waitFor();
    for (const width of [1280, 835, 655]) {
      await prototype.setViewportSize({ width, height: 800 });
      await current.setViewportSize({ width, height: 800 });
      await preview.setViewportSize({ width, height: 800 });
      await current.waitForFunction(expected => globalThis.document.querySelector('.sidebar').classList.contains('collapsed') === expected, width >= 768 && width < 1280);
      for (const theme of ['light', 'dark']) {
        for (const page of [prototype, current, preview]) {
          const actual = await page.evaluate(() => globalThis.document.documentElement.dataset.theme || 'light');
          if (actual !== theme) await page.getByRole('button', { name: /切换.*主题/ }).click();
          await page.waitForFunction(expected => globalThis.document.documentElement.dataset.theme === expected, theme);
        }
        const previewFrame = preview.frameLocator('iframe.isolated-preview-frame');
        await previewFrame.locator(`html[data-theme="${theme}"]`).waitFor();
        await previewFrame.locator(`.app.v4-${role}`).waitFor();
        if (width < 768) {
          await current.waitForFunction(() => globalThis.document.querySelector('.sidebar').getBoundingClientRect().right <= 0);
          assert.equal(await current.locator('.sidebar').evaluate(el => globalThis.getComputedStyle(el).visibility), 'hidden');
        }
        await prototype.screenshot({ path: resolve(workspaceEvidence, `${role}-v4-${theme}-${width}x800.png`), animations: 'disabled' });
        await current.screenshot({ path: resolve(workspaceEvidence, `${role}-react-${theme}-${width}x800.png`), animations: 'disabled' });
        await preview.screenshot({ path: resolve(workspaceEvidence, `${role}-preview-${theme}-${width}x800.png`), animations: 'disabled' });
      }
    }
    const menu = current.getByRole('button', { name: '打开导航' });
    assert.equal(await current.locator('.sidebar').getAttribute('inert'), '');
    await current.waitForFunction(() => globalThis.document.querySelector('.sidebar').getBoundingClientRect().right <= 0);
    assert.equal(await current.locator('.sidebar .nav-item').first().isVisible(), false);
    await current.locator('.sidebar .nav-item').first().evaluate(el => el.focus());
    assert.equal(await current.locator('.sidebar').evaluate(el => el.contains(globalThis.document.activeElement)), false);
    await menu.click();
    assert.ok(await current.locator('.sidebar.mobile-open').isVisible());
    assert.equal(await current.locator('.sidebar').getAttribute('inert'), null);
    await current.keyboard.press('Escape');
    assert.equal(await current.locator('.sidebar.mobile-open').count(), 0);
    await current.waitForFunction(() => globalThis.document.querySelector('.sidebar').getBoundingClientRect().right <= 0);
    assert.equal(await menu.evaluate(el => el === globalThis.document.activeElement), true);
    // 1280px workspace at 200% zoom has roughly a 640px effective CSS viewport.
    await current.setViewportSize({ width: 640, height: 800 });
    assert.ok(await menu.isVisible());
    await menu.click();
    assert.ok(await current.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: role === 'student' ? '学生工作区' : '管理员工作区' }).isVisible());
    await current.keyboard.press('Escape');
    assert.equal(await menu.evaluate(el => el === globalThis.document.activeElement), true);
    await current.setViewportSize({ width: 835, height: 800 });
    await current.waitForFunction(() => !globalThis.document.querySelector('.sidebar').hasAttribute('inert'));
    await current.waitForFunction(() => globalThis.document.querySelector('.sidebar').classList.contains('collapsed'));
    assert.equal(await menu.isVisible(), false);
    assert.ok(await current.locator('.sidebar').evaluate(el => el.getBoundingClientRect().left >= 0));
    await current.getByRole('button', { name: '展开导航' }).click();
    assert.equal(await current.locator('.sidebar').evaluate(el => el.classList.contains('collapsed')), false);
    await current.locator('.sidebar .nav-item').first().focus();
    assert.equal(await current.locator('.sidebar').evaluate(el => el.contains(globalThis.document.activeElement)), true);
    await current.setViewportSize({ width: 900, height: 800 });
    assert.equal(await current.locator('.sidebar').evaluate(el => el.classList.contains('collapsed')), false);
    await current.setViewportSize({ width: 1280, height: 800 });
    await current.waitForFunction(() => !globalThis.document.querySelector('.sidebar').hasAttribute('inert'));
    assert.equal(await current.locator('.sidebar').evaluate(el => el.classList.contains('collapsed')), false);
    const sidebarNav = current.getByRole('navigation', { name: '主导航' });
    const targetLabel = role === 'student' ? '算力市场' : '资源池';
    const targetHeading = role === 'student' ? '选择适合你的 GPU。' : '资源池';
    await sidebarNav.getByRole('button', { name: targetLabel }).click();
    if (role === 'student') {
      assert.equal(new URL(current.url()).pathname, '/student/market');
      await current.getByRole('heading', { name: targetHeading }).waitFor();
      await current.goto(`${origin}/student/preview/market`);
    } else {
      assert.equal(new URL(current.url()).pathname, '/admin/pool');
      await current.getByRole('heading', { name: targetHeading }).waitFor();
      await current.goto(`${origin}/admin/preview/pool`);
    }
    await current.frameLocator('iframe.isolated-preview-frame').getByRole('heading', { name: targetHeading }).waitFor();
    assert.equal(await current.getByText('视觉预览 · V4 示例').count(), 1);
    const direct = await context.newPage();
    await direct.goto(`${origin}/visual-preview.html?role=${role}&page=${role === 'student' ? 'market' : 'pool'}`);
    await direct.locator('.preview-watermark').waitFor();
    assert.match(await direct.locator('.preview-watermark').textContent(), /隔离视觉预览/);
    await direct.close();
    const help = preview.getByRole('button', { name: '预览说明' });
    await help.click();
    await preview.getByRole('dialog').waitFor();
    await preview.keyboard.press('Escape');
    assert.equal(await preview.getByRole('dialog').count(), 0);
    assert.equal(await help.evaluate(el => el === globalThis.document.activeElement), true);
    if (role === 'admin') {
      await preview.goto(`${origin}/admin/preview/ledger`);
      const frame = preview.frameLocator('iframe.isolated-preview-frame');
      const issue = frame.getByRole('button', { name: '发放模拟余额' });
      await issue.click();
      const modal = frame.getByRole('dialog', { name: '发放模拟余额' });
      await modal.waitFor();
      await modal.getByRole('button', { name: '确认发放' }).focus();
      await preview.keyboard.press('Tab');
      assert.equal(await modal.locator('input').first().evaluate(el => el === globalThis.document.activeElement), true);
      await preview.keyboard.press('Shift+Tab');
      assert.equal(await modal.getByRole('button', { name: '确认发放' }).evaluate(el => el === globalThis.document.activeElement), true);
      await preview.keyboard.press('Escape');
      assert.equal(await frame.getByRole('dialog').count(), 0);
      assert.equal(await issue.evaluate(el => el === globalThis.document.activeElement), true);
    }
    await preview.close();
    await current.close();
    if (role === 'student') {
      await context.clearCookies();
      const next = await newPage();
      current = next;
    }
  }
  await prototype.close();
});

test('Story 1.2：触屏目标与 Chromium 200% 页面缩放', async () => {
  async function targetAtLeast44(locator) {
    const box = await locator.boundingBox();
    assert.ok(box && box.width >= 44 && box.height >= 44, `触屏目标应至少 44×44 CSS px：${JSON.stringify(box)}`);
  }
  for (const account of [student, admin]) {
    const touch = await browser.newContext({ viewport: { width: 655, height: 800 }, hasTouch: true, isMobile: true, locale: 'zh-CN' });
    try {
      const page = await touch.newPage();
      await page.goto(`${origin}/login`);
      await page.getByRole('heading', { name: '登录 GRIDLINE' }).waitFor();
      assert.equal(await page.evaluate(() => globalThis.matchMedia('(any-pointer: coarse)').matches), true);
      await targetAtLeast44(page.getByRole('button', { name: '登录', exact: true }));
      await targetAtLeast44(page.getByLabel('电子邮箱'));
      await login(page, account);
      await targetAtLeast44(page.getByRole('button', { name: '打开导航' }));
      await targetAtLeast44(page.getByRole('button', { name: '切换浅色或深色主题' }));
      if (account.role === 'student') await targetAtLeast44(page.getByRole('button', { name: /浏览算力市场/ }));
      await page.getByRole('button', { name: '打开导航' }).click();
      await targetAtLeast44(page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: account.role === 'student' ? '学生工作区' : '管理员工作区' }));
      await targetAtLeast44(page.getByRole('button', { name: '查看 V4 视觉预览' }));
      await page.getByRole('button', { name: '关闭导航' }).last().click();
      await page.addStyleTag({ path: resolve('apps/web/src/components.css') });
      await page.evaluate(() => {
        const fixture = globalThis.document.createElement('div');
        fixture.innerHTML = '<button class="btn">共享按钮</button><input class="field" aria-label="共享字段">';
        globalThis.document.body.append(fixture);
      });
      await targetAtLeast44(page.getByRole('button', { name: '共享按钮' }));
      await targetAtLeast44(page.getByRole('textbox', { name: '共享字段' }));
      await page.goto(`${origin}/${account.role}/preview/${account.role === 'student' ? 'overview' : 'admin'}`);
      const prototypeFrame = page.frameLocator('iframe.isolated-preview-frame');
      await prototypeFrame.locator(`.app.v4-${account.role}`).waitFor();
      assert.equal(await prototypeFrame.locator('html').evaluate(() => globalThis.matchMedia('(any-pointer: coarse)').matches), true);
      await targetAtLeast44(prototypeFrame.getByRole('button', { name: account.role === 'student' ? '概览' : '运营概览', exact: true }));
      await targetAtLeast44(prototypeFrame.getByRole('button', { name: '切换主题' }));
      await page.getByRole('button', { name: '返回正式首页' }).click();
      await page.getByRole('heading', { name: account.role === 'student' ? '学生工作区' : '管理员工作区' }).waitFor();
      if (account.role === 'student') {
        const cdp = await touch.newCDPSession(page);
        await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
        const layout = await page.evaluate(() => ({ scale: globalThis.visualViewport.scale, scroll: globalThis.document.documentElement.scrollWidth, width: globalThis.document.documentElement.clientWidth }));
        assert.ok(layout.scale >= 1.9 && layout.scale <= 2.1, `实际 Chromium 页面缩放：${layout.scale}`);
        assert.ok(layout.scroll <= layout.width + 1, `页面存在异常横向溢出：${JSON.stringify(layout)}`);
        assert.ok(await page.getByRole('heading', { name: '学生工作区' }).isVisible());
        await page.getByRole('button', { name: '打开导航' }).click();
        assert.ok(await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '学生工作区' }).isVisible());
        await page.keyboard.press('Escape');
        await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
        await page.setViewportSize({ width: 1280, height: 800 });
        await page.evaluate(() => { globalThis.document.documentElement.style.zoom = '2'; });
        const cssZoom = await page.evaluate(() => ({ zoom: globalThis.getComputedStyle(globalThis.document.documentElement).zoom, scroll: globalThis.document.documentElement.scrollWidth, width: globalThis.document.documentElement.clientWidth }));
        assert.equal(cssZoom.zoom, '2');
        assert.ok(cssZoom.scroll <= cssZoom.width + 1, `CSS zoom 2 布局出现横向溢出：${JSON.stringify(cssZoom)}`);
        assert.ok(await page.getByRole('heading', { name: '学生工作区' }).isVisible());
        const zoomBounds = await page.evaluate(() => ['.workspace h1', '.v2-main-action', '.v2-overview-layout', '.top-actions .icon-btn'].map(selector => {
          const rect = globalThis.document.querySelector(selector).getBoundingClientRect();
          return { selector, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
        }));
        for (const bounds of zoomBounds) assert.ok(bounds.left >= 0 && bounds.right <= 1281 && bounds.bottom > bounds.top, `CSS zoom 2 主内容或控件被截断：${JSON.stringify(bounds)}`);
        const regions = await page.evaluate(() => {
          const hero = globalThis.document.querySelector('.v2-hero').getBoundingClientRect();
          const rail = globalThis.document.querySelector('.v2-right-rail').getBoundingClientRect();
          return { heroBottom: hero.bottom, railTop: rail.top, heroRight: hero.right, railLeft: rail.left };
        });
        assert.ok(regions.heroBottom <= regions.railTop + 1 || regions.heroRight <= regions.railLeft + 1, `CSS zoom 2 内容区域重叠：${JSON.stringify(regions)}`);
        await page.screenshot({ path: resolve(workspaceEvidence, 'student-react-css-zoom200-1280x800.png'), animations: 'disabled' });
        await page.evaluate(() => { globalThis.document.documentElement.style.zoom = ''; });
      }
    } finally { await touch.close(); }
  }
  const hybrid = await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true, isMobile: false, locale: 'zh-CN' });
  try {
    const page = await hybrid.newPage();
    await page.goto(`${origin}/login`);
    await page.getByRole('heading', { name: '登录 GRIDLINE' }).waitFor();
    assert.equal(await page.evaluate(() => globalThis.matchMedia('(any-pointer: coarse)').matches), true);
    await targetAtLeast44(page.getByRole('button', { name: '登录', exact: true }));
  } finally { await hybrid.close(); }
});

test('Story 1.2：正式工作区关键对比度与管理员 200% 重排', async () => {
  const page = await newPage();
  for (const account of [student, admin]) {
    await login(page, account);
    for (const theme of ['light', 'dark']) {
      if (await page.evaluate(() => globalThis.document.documentElement.dataset.theme) !== theme) {
        await page.getByRole('button', { name: '切换浅色或深色主题' }).click();
      }
      const samples = await page.evaluate(() => {
        const color = value => value.trim().startsWith('#') ? value.trim().slice(1).match(/../g).map(part => parseInt(part, 16)) : value.match(/[\d.]+/g).map(Number);
        const luminance = rgb => rgb.slice(0, 3).map(value => {
          const c = value / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
        const background = element => {
          for (let current = element; current; current = current.parentElement) {
            const rgba = color(globalThis.getComputedStyle(current).backgroundColor);
            if (rgba.length === 3 || rgba[3] === 1) return rgba;
          }
          return [255, 255, 255];
        };
        const contrast = (a, b) => {
          const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
          return (x + 0.05) / (y + 0.05);
        };
        return ['.workspace h1', '.workspace .page-head p, .workspace .v2-page-head p', '.nav-item.active', '.nav-item:not(.active)', '.topbar .icon-btn'].map(selector => {
          const element = globalThis.document.querySelector(selector);
          if (!element) throw new Error(`Missing contrast sample: ${selector}`);
          return { selector, ratio: contrast(color(globalThis.getComputedStyle(element).color), background(element)), focusRatio: contrast(color(globalThis.getComputedStyle(globalThis.document.documentElement).getPropertyValue('--accent')), background(element)), minimum: selector.includes('icon-btn') ? 3 : 4.5 };
        });
      });
      for (const sample of samples) {
        assert.ok(sample.ratio >= sample.minimum, `${account.role} ${theme} ${sample.selector}: ${sample.ratio.toFixed(2)} < ${sample.minimum}`);
        if (sample.selector.includes('icon-btn')) assert.ok(sample.focusRatio >= 3, `${account.role} ${theme} 焦点对比度 ${sample.focusRatio.toFixed(2)} < 3`);
      }
      const themeButton = page.getByRole('button', { name: '切换浅色或深色主题' });
      await themeButton.focus();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Shift+Tab');
      assert.equal(await themeButton.evaluate(el => el === globalThis.document.activeElement), true);
      const focus = await themeButton.evaluate(el => {
        const probe = globalThis.document.createElement('span');
        probe.style.color = 'var(--accent)';
        el.appendChild(probe);
        const accent = globalThis.getComputedStyle(probe).color;
        probe.remove();
        return { style: globalThis.getComputedStyle(el).outlineStyle, width: parseFloat(globalThis.getComputedStyle(el).outlineWidth), color: globalThis.getComputedStyle(el).outlineColor, accent };
      });
      assert.notEqual(focus.style, 'none', `${account.role} ${theme}: no focus outline`);
      assert.ok(focus.width >= 2, `${account.role} ${theme}: focus outline too narrow`);
      assert.equal(focus.color, focus.accent, `${account.role} ${theme}: focus outline is not the measured accent color`);
    }
    if (account.role === 'admin') {
      await page.setViewportSize({ width: 640, height: 400 });
      assert.equal(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth), true, '管理员 200% 重排存在页面横向溢出');
      for (const selector of ['.workspace h1', '.stat-grid', '.two-col', '.mobile-toggle']) {
        const element = page.locator(selector);
        await element.scrollIntoViewIfNeeded();
        const box = await element.boundingBox();
        assert.ok(box && box.x >= 0 && box.x + box.width <= 640, `管理员 200% 重排：${selector} 超出视口`);
      }
      await page.getByRole('button', { name: '打开导航' }).click();
      assert.ok(await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '资源池' }).isVisible());
      await page.keyboard.press('Escape');
    }
    if (account.role === 'student') {
      await context.clearCookies();
      await page.goto(`${origin}/login`);
      await page.getByRole('heading', { name: '登录 GRIDLINE' }).waitFor();
    }
  }
  await page.close();
});
