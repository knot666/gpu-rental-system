import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { chromium } from 'playwright-core';
import { createServer as createViteServer } from 'vite';

const source = process.env.TEST_DATABASE_URL;
if (!source) throw new Error('日租 Chrome 验收要求独立 PostgreSQL 18 TEST_DATABASE_URL');
const input = new URL(source);
assert.match(input.pathname, /^\/[a-z0-9_]+_test$/);
const dbName = `gridline_daily_browser_${randomBytes(6).toString('hex')}_test`;
const role = `gridline_daily_browser_${randomBytes(6).toString('hex')}`;
const password = 'DailyBrowser-' + randomBytes(16).toString('hex');
const prototype = resolve('_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console-visual-v4.html');
const evidence = resolve('_bmad-output/implementation-artifacts/visual-evidence/story-4-1');
const width = 1280;
const height = 800;
let maintenance, pool, app, vite, browser, origin, studentId, email;

async function freePort() {
  return new Promise((ok, reject) => {
    const socket = createServer().once('error', reject);
    socket.listen(0, '127.0.0.1', () => {
      const { port } = socket.address();
      socket.close(error => error ? reject(error) : ok(port));
    });
  });
}

async function pair(page, proto, view, theme = 'light', output = evidence) {
  if (await page.locator('html').getAttribute('data-theme') !== theme) {
    await page.getByRole('button', { name:'切换浅色或深色主题' }).click();
  }
  if (await proto.locator('html').getAttribute('data-theme') !== theme) {
    await proto.locator('.topbar [data-action="theme"]').click();
  }
  for (const [prefix, target] of [['react',page],['v4',proto]]) {
    assert.equal(await target.locator('html').getAttribute('data-theme'), theme);
    assert.equal(await target.evaluate(() => globalThis.innerWidth), width);
    assert.equal(await target.evaluate(() => globalThis.innerHeight), height);
    await target.evaluate(() => globalThis.scrollTo(0,0));
    await target.mouse.move(1,1);
    await target.screenshot({ path:resolve(output, `${prefix}-${view}-${theme}-${width}x${height}.png`), animations:'disabled' });
  }
}

before(async () => {
  const url = new URL(source);
  url.pathname = '/postgres';
  maintenance = new pg.Client({ connectionString:url.toString() });
  await maintenance.connect();
  await maintenance.query(`CREATE DATABASE ${dbName}`);
  input.pathname = `/${dbName}`;
  pool = new pg.Pool({ connectionString:input.toString() });
  execFileSync(process.execPath, ['scripts/migrate.mjs'], { env:{ ...process.env, MIGRATION_DATABASE_URL:input.toString() } });
  const secret = randomBytes(32).toString('hex');
  await pool.query(`CREATE ROLE ${role} LOGIN PASSWORD '${secret}'`);
  await pool.query(`GRANT gridline_runtime TO ${role}`);
  studentId = randomUUID();
  email = 'daily.student@example.test';
  const adminId = randomUUID(), salt = randomBytes(32);
  const hash = scryptSync(password, salt, 64, { N:16384,r:8,p:1,maxmem:64*1024*1024 });
  const encoded = `scrypt$16384$8$1$${salt.toString('base64')}$${hash.toString('base64')}`;
  await pool.query('INSERT INTO auth_users(id,email,password_hash) VALUES($1,$2,$3),($4,$5,$3)',
    [studentId,email,encoded,adminId,'daily.admin@example.test']);
  await pool.query("INSERT INTO auth_user_roles(user_id,role) VALUES($1,'student'),($2,'admin')",[studentId,adminId]);
  input.username = role;
  input.password = secret;
  const webPort = await freePort(), apiPort = await freePort();
  origin = `http://127.0.0.1:${webPort}`;
  Object.assign(process.env, {
    DATABASE_URL:input.toString(), APP_ORIGIN:origin, SESSION_SECRET:randomBytes(32).toString('hex'),
    ENABLE_INTERNAL_RENTAL:'true', ENABLE_INTERNAL_DAILY_RENTAL:'true',
    VITE_INTERNAL_RENTAL:'true', VITE_INTERNAL_DAILY_RENTAL:'true',
  });
  const { start } = await import('../apps/api/dist/main.js');
  app = await start(apiPort);
  vite = await createViteServer({ configFile:false, root:resolve('apps/web'),
    plugins:[(await import('@vitejs/plugin-react')).default()],
    server:{ host:'127.0.0.1',port:webPort,strictPort:true,proxy:{ '/api':`http://127.0.0.1:${apiPort}` } }, logLevel:'error' });
  await vite.listen();
  browser = await chromium.launch(process.env.CHROME_PATH
    ? { executablePath:process.env.CHROME_PATH, headless:true }
    : { channel:'chrome', headless:true });
  await mkdir(evidence, { recursive:true });
});

after(async () => {
  await browser?.close();
  await vite?.close();
  await app?.close();
  await pool?.end();
  if (maintenance) {
    await maintenance.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await maintenance.query(`DROP ROLE IF EXISTS ${role}`);
    await maintenance.end();
  }
});

async function signIn(page, address, workspace) {
  await page.goto(`${origin}/login`);
  await page.getByLabel('电子邮箱').fill(address);
  await page.getByLabel('密码').fill(password);
  await page.getByRole('button', { name:'登录', exact:true }).click();
  await page.getByRole('heading', { name:workspace }).waitFor();
}

test('Chrome 日租两日成交、实例与钱包，以及同条件 V4 对照', { timeout:60000 }, async () => {
  const context = await browser.newContext({ viewport:{ width,height }, locale:'zh-CN', timezoneId:'Asia/Shanghai' });
  const page = await context.newPage(), proto = await context.newPage(), admin = await browser.newPage();
  try {
    await signIn(admin,'daily.admin@example.test','管理员工作区');
    const grantStatus = await admin.evaluate(async id => {
      const auth = await (await fetch('/api/v1/auth/me')).json();
      const response = await fetch('/api/v1/admin/wallet/grants', {
        method:'POST', headers:{ 'X-CSRF-Token':auth.csrfToken,'Content-Type':'application/json','Idempotency-Key':globalThis.crypto.randomUUID() },
        body:JSON.stringify({ targetUserId:id, amountMinor:'165000', reason:'Story 4.1 合成账号视觉验收' }),
      });
      return response.status;
    },studentId);
    assert.equal(grantStatus,201);
    await signIn(page,email,'学生工作区');
    await page.goto(`${origin}/student/market/s01/configure`);
    await page.getByRole('heading',{ name:'配置计算资源。' }).waitFor();
    for (const [label,value] of [['GPU 张数','1'],['CPU','8'],['内存','32'],['实例存储','100']]) {
      await page.getByLabel(label,{ exact:true }).fill(value);
    }
    await proto.goto(pathToFileURL(prototype).toString());
    await proto.locator('[data-go="market"]').first().click();
    await proto.locator('[data-action="select-server"][data-id="s01"]').first().click();
    await proto.locator('[data-action="mode"][data-id="day"]').click();
    await proto.locator('#days').fill('2');
    await proto.locator('#days').dispatchEvent('change');
    await page.getByRole('button',{ name:/按天 GPU/ }).click();
    const dayQuote = page.waitForResponse(response => response.url().includes('/quote/s01?') &&
      new URL(response.url()).searchParams.get('days') === '2' && response.ok());
    await page.getByLabel('首购日块数').fill('2');
    const quote = await (await dayQuote).json();
    const prepaid = (Number(quote.dayPrepaidMinor)/100).toFixed(2);
    await page.getByText(`每块连续 24 小时，首购上限 ${quote.dailyMaxDays} 日。`).waitFor();
    await page.locator('.v3-summary .total').getByText(`${prepaid} 币`).waitFor();
    await page.locator('.v3-summary').getByText(/预计截止.*上海时间/).waitFor();
    await pair(page,proto,'config');
    await pair(page,proto,'config','dark');
    // Return both pages to light before opening their matching confirmation dialogs.
    await page.getByRole('button',{ name:'切换浅色或深色主题' }).click();
    await proto.locator('.topbar [data-action="theme"]').click();
    await page.getByRole('button',{ name:'核对并确认 ↗' }).click();
    await proto.locator('[data-action="buy"]').click();
    const dialog = page.getByRole('alertdialog',{ name:'确认即时购买' });
    await dialog.getByText(new RegExp(`一次预扣 ${prepaid.replace('.', '\\.')}`)).waitFor();
    await proto.getByRole('dialog',{ name:'确认即时购买' }).waitFor();
    await pair(page,proto,'confirmation');
    const purchase = page.waitForResponse(response => response.url().endsWith('/api/v1/student/rentals') && response.request().method() === 'POST');
    await dialog.getByRole('button',{ name:'确认购买' }).click();
    const response = await purchase;
    const receipt = await response.json();
    assert.equal(response.status(),201,JSON.stringify(receipt));
    assert.equal(receipt.mode,'day');
    assert.equal(receipt.dayCount,2);
    assert.equal(Date.parse(receipt.scheduledEndAt)-Date.parse(receipt.startsAt), 48*60*60*1000);
    assert.equal(receipt.prepaidMinor,quote.dayPrepaidMinor);
    assert.ok(Date.parse(receipt.startsAt) >= Date.parse(quote.snapshotAt));
    await page.getByRole('heading',{ name:'我的实例。' }).waitFor();
    assert.equal(await page.getByRole('button',{ name:'关机并结束' }).count(),0);
    await page.getByRole('button',{ name:'详情 ↗' }).click();
    await proto.locator('[data-action="buy-confirm"]').click();
    await page.locator('.v3-side-action').getByText('租期截止',{ exact:true }).waitFor();
    await page.locator('.v3-side-action').getByText(`${prepaid} 币`,{ exact:true }).waitFor();
    assert.equal(await page.getByRole('button',{ name:'主动退租' }).count(),0);
    await proto.locator('.v3-side-action').getByText(/日租到期|租期截止|到期时刻|当前日块/).first().waitFor();
    await pair(page,proto,'instance-detail');
    await page.goto(`${origin}/student/billing`);
    const ledger = page.getByRole('region',{ name:'我的模拟币流水' });
    const prepaidRows = ledger.locator('.v3-ledger-row').filter({
      has: page.locator('b').filter({ hasText: /^按天 GPU 全额预扣$/ }),
    });
    await prepaidRows.getByText(`-${prepaid} 币`,{ exact:true }).waitFor();
    assert.equal(await prepaidRows.count(),1);
    await prepaidRows.getByText('已记账',{ exact:true }).waitFor();
    await proto.locator('[data-go="billing"]').first().click();
    await proto.getByRole('button',{ name:/资金流水/ }).click();
    await pair(page,proto,'wallet');
    const state = (await pool.query(`SELECT w.balance_minor::text, w.reserved_minor::text, a.active,
        (SELECT count(*)::int FROM rental_day_blocks WHERE rental_id=$2) AS blocks,
        (SELECT count(*)::int FROM wallet_transactions WHERE rental_id=$2 AND kind='daily_prepay') AS prepayments
      FROM wallet_accounts w JOIN rental_allocations a ON a.rental_id=$2 WHERE w.user_id=$1`,[studentId,receipt.id])).rows[0];
    assert.deepEqual(state, { balance_minor:String(165000n-BigInt(receipt.prepaidMinor)), reserved_minor:'0', active:true,blocks:2,prepayments:1 });
  } finally {
    await context.close();
    await admin.close();
  }
});


test('Chrome 日租三态、关机取消、权益保留和 V4 同条件对照', { timeout:60000 }, async () => {
  const context = await browser.newContext({ viewport:{ width,height }, locale:'zh-CN', timezoneId:'Asia/Shanghai' });
  const page = await context.newPage(), proto = await context.newPage();
  const admin = await browser.newPage();
  const output = resolve('_bmad-output/implementation-artifacts/visual-evidence/story-4-2');
  const accountId = randomUUID(), address = 'daily.runtime@example.test', salt = randomBytes(32);
  const hash = scryptSync(password, salt, 64, { N:16384,r:8,p:1,maxmem:64*1024*1024 });
  const encoded = ['scrypt',16384,8,1,salt.toString('base64'),hash.toString('base64')].join('$');
  try {
    await mkdir(output, { recursive:true });
    await pool.query('INSERT INTO auth_users(id,email,password_hash) VALUES($1,$2,$3)',[accountId,address,encoded]);
    await pool.query("INSERT INTO auth_user_roles(user_id,role) VALUES($1,'student')",[accountId]);
    await signIn(admin,'daily.admin@example.test','管理员工作区');
    const grantStatus = await admin.evaluate(async id => {
      const auth = await (await fetch('/api/v1/auth/me')).json();
      const response = await fetch('/api/v1/admin/wallet/grants', {
        method:'POST', headers:{ 'X-CSRF-Token':auth.csrfToken,'Content-Type':'application/json','Idempotency-Key':globalThis.crypto.randomUUID() },
        body:JSON.stringify({ targetUserId:id, amountMinor:'165000', reason:'Story 4.2 合成账号视觉验收' }),
      });
      return response.status;
    },accountId);
    assert.equal(grantStatus,201);
    await signIn(page,address,'学生工作区');
    const bought = await page.evaluate(async () => {
      const auth = await (await fetch('/api/v1/auth/me')).json();
      const details = { serverId:'s01',mode:'day',days:2,gpu:1,cpu:8,memoryGiB:32,storageGiB:100 };
      const query = new globalThis.URLSearchParams(details);
      const quote = await (await fetch('/api/v1/student/rentals/quote/s01?' + query)).json();
      const result = await fetch('/api/v1/student/rentals',{
        method:'POST',headers:{'X-CSRF-Token':auth.csrfToken,'Content-Type':'application/json','Idempotency-Key':globalThis.crypto.randomUUID()},
        body:JSON.stringify({ ...details,priceVersionId:quote.priceVersionId,templateVersionId:quote.templateVersionId }),
      });
      return { status:result.status,receipt:await result.json() };
    });
    assert.equal(bought.status,201,JSON.stringify(bought.receipt));

    await page.goto(`${origin}/student/instances`);
    const row = page.locator('.v3-instance-row').filter({ hasText:bought.receipt.instanceId.slice(0,8) });
    await row.getByText('有卡运行',{exact:true}).waitFor();
    await proto.goto(pathToFileURL(prototype).toString());
    await proto.locator('[data-go="instances"]').first().click();
    const prototypeRow = proto.locator('.v3-instance-row').filter({ hasText:'i-2407' });
    await prototypeRow.locator('[data-action="quick-cpu"]').click();
    await row.getByRole('button',{name:'切换无卡',exact:true}).click();
    await row.getByText('无卡运行',{exact:true}).waitFor();
    await row.locator('.v3-status.cpu').waitFor();
    await row.getByText('1 张 GPU 权益',{exact:true}).waitFor();
    await pair(page,proto,'cpu-list','light',output);

    let runtimeWrites = 0;
    page.on('request', request => {
      if (request.method()==='POST' && request.url().endsWith('/runtime')) runtimeWrites++;
    });
    await row.getByRole('button',{name:'关机',exact:true}).click();
    const confirm = page.getByRole('alertdialog',{name:'确认关闭日租实例？'});
    await confirm.getByText(/仍占用 1 张 GPU.*8 核 CPU.*32 GiB 内存.*100 GiB 存储及 GPU 配额，日费不变/).waitFor();
    await confirm.getByText(/原租期截止/).waitFor();
    await prototypeRow.locator('[data-action="quick-shutdown"]').click();
    const prototypeConfirm = proto.getByRole('dialog',{name:'确认关机'});
    await prototypeConfirm.waitFor();
    await pair(page,proto,'shutdown-confirmation','light',output);
    await confirm.getByRole('button',{name:'取消',exact:true}).click();
    await confirm.waitFor({state:'hidden'});
    assert.equal(runtimeWrites,0);
    await row.getByText('无卡运行',{exact:true}).waitFor();
    await prototypeConfirm.getByRole('button',{name:'确认关机',exact:true}).click();
    await row.getByRole('button',{name:'关机',exact:true}).click();
    await confirm.getByRole('button',{name:'确认关机',exact:true}).click();
    await row.getByText('已关机',{exact:true}).waitFor();
    await row.locator('.v3-status.off').waitFor();
    assert.equal(runtimeWrites,1);
    await row.getByText('1 张 GPU 权益',{exact:true}).waitFor();
    await pair(page,proto,'stopped-list','light',output);

    await row.getByRole('button',{name:'详情 ↗',exact:true}).click();
    await prototypeRow.locator('[data-action="detail"]').click();
    const detail = page.locator('.v3-side-action');
    await detail.getByText('已关机',{exact:true}).waitFor();
    await detail.getByText('8 核 CPU / 32 GiB 内存 / 100 GiB 存储',{exact:true}).waitFor();
    await detail.getByText('1 张 · 日租',{exact:true}).waitFor();
    await detail.getByText('租期截止',{exact:true}).waitFor();
    await pair(page,proto,'stopped-detail','light',output);
    await pair(page,proto,'stopped-detail','dark',output);
    await detail.getByRole('button',{name:'有卡开机',exact:true}).click();
    await detail.getByText('有卡运行',{exact:true}).waitFor();
    const actual = await (await page.request.get(origin + '/api/v1/student/rentals/' + bought.receipt.id)).json();
    assert.equal(actual.runState,'gpu_running');
    assert.equal(actual.runtimeVersion,'4');
    assert.equal(actual.prepaidMinor,bought.receipt.prepaidMinor);
    assert.equal(actual.scheduledEndAt,bought.receipt.scheduledEndAt);
  } finally {
    await context.close();
    await admin.close();
  }
});

test('Chrome 日租退租预估、取消、确认、保留数据与退款流水，对照 V4', { timeout:60000 }, async () => {
  const context = await browser.newContext({ viewport:{ width,height }, locale:'zh-CN', timezoneId:'Asia/Shanghai' });
  const page = await context.newPage(), proto = await context.newPage(), admin = await browser.newPage();
  const output = resolve('_bmad-output/implementation-artifacts/visual-evidence/story-4-3');
  const accountId = randomUUID(), address = 'daily.terminate@example.test', salt = randomBytes(32);
  const hash = scryptSync(password,salt,64,{ N:16384,r:8,p:1,maxmem:64*1024*1024 });
  const encoded = ['scrypt',16384,8,1,salt.toString('base64'),hash.toString('base64')].join('$');
  try {
    await mkdir(output,{ recursive:true });
    await pool.query('INSERT INTO auth_users(id,email,password_hash) VALUES($1,$2,$3)',[accountId,address,encoded]);
    await pool.query("INSERT INTO auth_user_roles(user_id,role) VALUES($1,'student')",[accountId]);
    await signIn(admin,'daily.admin@example.test','管理员工作区');
    const grant = await admin.evaluate(async id => {
      const auth = await (await fetch('/api/v1/auth/me')).json();
      return (await fetch('/api/v1/admin/wallet/grants',{
        method:'POST',headers:{ 'X-CSRF-Token':auth.csrfToken,'Content-Type':'application/json','Idempotency-Key':globalThis.crypto.randomUUID() },
        body:JSON.stringify({ targetUserId:id,amountMinor:'165000',reason:'Story 4.3 合成账号视觉验收' }),
      })).status;
    },accountId);
    assert.equal(grant,201);
    await signIn(page,address,'学生工作区');
    const bought = await page.evaluate(async () => {
      const auth = await (await fetch('/api/v1/auth/me')).json();
      const details = { serverId:'s01',mode:'day',days:2,gpu:1,cpu:8,memoryGiB:32,storageGiB:100 };
      const quote = await (await fetch('/api/v1/student/rentals/quote/s01?' + new globalThis.URLSearchParams(details))).json();
      const result = await fetch('/api/v1/student/rentals',{
        method:'POST',headers:{ 'X-CSRF-Token':auth.csrfToken,'Content-Type':'application/json','Idempotency-Key':globalThis.crypto.randomUUID() },
        body:JSON.stringify({ ...details,priceVersionId:quote.priceVersionId,templateVersionId:quote.templateVersionId }),
      });
      return { status:result.status,receipt:await result.json() };
    });
    assert.equal(bought.status,201,JSON.stringify(bought.receipt));
    const id = bought.receipt.id;
    await page.goto(origin+'/student/instances');
    const row = page.locator('.v3-instance-row').filter({ hasText:bought.receipt.instanceId.slice(0,8) });
    await row.getByRole('button',{name:'详情 ↗',exact:true}).click();
    const detail = page.locator('.v3-side-action');
    await detail.getByText('有卡运行',{exact:true}).waitFor();

    await proto.goto(pathToFileURL(prototype).toString());
    await proto.locator('[data-go="market"]').first().click();
    await proto.locator('[data-action="select-server"][data-id="s01"]').first().click();
    await proto.locator('[data-action="mode"][data-id="day"]').click();
    await proto.locator('#days').fill('2');
    await proto.locator('#days').dispatchEvent('change');
    await proto.locator('[data-action="buy"]').click();
    await proto.locator('[data-action="buy-confirm"]').click();
    await proto.locator('.v3-side-action [data-action="terminate"]').click();

    let writes = 0;
    page.on('request',request=>{
      if (request.method()==='POST' && request.url().endsWith('/'+id+'/end')) writes++;
    });
    await detail.getByRole('button',{name:'退租',exact:true}).click();
    const modal = page.getByRole('alertdialog',{ name:'确认退租' });
    const v4Modal = proto.getByRole('dialog',{ name:'确认退租' });
    await modal.getByText(/预计 1 个未开始完整块/).waitFor();
    await v4Modal.getByText(/未来 1 个未开始的完整块/).waitFor();
    await modal.getByText(/免费保留 15×24 小时/).waitFor();
    await pair(page,proto,'confirmation','light',output);
    await modal.getByRole('button',{name:'取消',exact:true}).click();
    await modal.waitFor({state:'hidden'});
    assert.equal(writes,0);
    await detail.getByText('有卡运行',{exact:true}).waitFor();

    await detail.getByRole('button',{name:'退租',exact:true}).click();
    await modal.getByRole('button',{name:'确认退租',exact:true}).click();
    await v4Modal.getByRole('button',{name:'确认退租',exact:true}).click();
    const receipt = page.getByRole('region',{ name:'结束结果清单' });
    await receipt.getByText('退租退款',{exact:true}).waitFor();
    await receipt.getByText('主动退租',{exact:true}).waitFor();
    assert.equal(writes,1);
    const api = await (await page.request.get(origin+'/api/v1/student/rentals/'+id)).json();
    assert.equal(api.status,'ended');
    assert.ok(BigInt(api.refundedMinor)>0);
    assert.equal(Date.parse(api.retainedUntil)-Date.parse(api.endedAt),360*3600000);
    await receipt.getByText((Number(api.refundedMinor)/100).toFixed(2)+' 币',{exact:true}).first().waitFor();
    const expectedBalance = (165000-Number(bought.receipt.prepaidMinor)+Number(api.refundedMinor))/100;
    await page.locator('.balance-chip').getByText('模拟余额 · '+expectedBalance.toFixed(2)+' 币',{exact:true}).waitFor();
    await pair(page,proto,'retained','light',output);

    await page.goto(origin+'/student/billing');
    const ledger = page.getByRole('region',{ name:'我的模拟币流水' });
    const refund = ledger.locator('.v3-ledger-row').filter({hasText:'按天 GPU 主动退租退款'});
    await refund.getByText('+'+(Number(api.refundedMinor)/100).toFixed(2)+' 币',{exact:true}).waitFor();
    assert.equal(await refund.count(),1);
    await proto.locator('[data-go="billing"]').first().click();
    await proto.getByRole('button',{name:/资金流水/}).click();
    await proto.getByText('日租未开始日块退款',{exact:true}).waitFor();
    await pair(page,proto,'refund','light',output);
  } finally {
    await context.close();
    await admin.close();
  }
});
