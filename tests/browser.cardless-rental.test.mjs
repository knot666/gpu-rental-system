import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { randomBytes,randomUUID,scrypt as scryptCallback } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { chromium } from 'playwright-core';
import { createServer as createViteServer } from 'vite';
const source=process.env.TEST_DATABASE_URL;
if(!source)throw new Error('租借浏览器测试要求独立 PostgreSQL 18 TEST_DATABASE_URL');
const prototype=resolve('_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console-visual-v4.html');
const root=resolve('_bmad-output/implementation-artifacts/visual-evidence');
const password='TestPassword-2026!';
let maintenance,pool,app,vite,browser,origin,dbName,role,user,admin;
async function freePort(){return new Promise((ok,reject)=>{const socket=createServer();socket.once('error',reject);socket.listen(0,'127.0.0.1',()=>{const {port}=socket.address();socket.close(e=>e?reject(e):ok(port));});});}
async function seed(kind){const id=randomUUID(),email=`cardless.browser.${randomBytes(4).toString('hex')}@example.test`,salt=randomBytes(32);
 const encoded=await new Promise((ok,reject)=>scryptCallback(password,salt,64,{N:16384,r:8,p:1,maxmem:64*1024*1024},(e,d)=>e?reject(e):ok(d)));
 await pool.query('INSERT INTO auth_users(id,email,password_hash) VALUES($1,$2,$3)',[id,email,`scrypt$16384$8$1$${salt.toString('base64')}$${encoded.toString('base64')}`]);
 await pool.query('INSERT INTO auth_user_roles(user_id,role) VALUES($1,$2)',[id,kind]);return{id,email};}
async function login(page,identity){await page.goto(`${origin}/login`);await page.getByLabel('电子邮箱').fill(identity.email);await page.getByLabel('密码').fill(password);await page.getByRole('button',{name:'登录',exact:true}).click();await page.getByRole('heading',{name:'学生工作区'}).waitFor();}
async function pair(page,proto,story,name,width,theme){await page.setViewportSize({width,height:800});await proto.setViewportSize({width,height:800});
 if(await page.locator('html').getAttribute('data-theme')!==theme)await page.getByRole('button',{name:'切换浅色或深色主题'}).click();
 if(await proto.locator('html').getAttribute('data-theme')!==theme)await proto.locator('.topbar [data-action="theme"]').click();
 await page.evaluate(()=>globalThis.scrollTo(0,0));await proto.evaluate(()=>globalThis.scrollTo(0,0));
 await page.mouse.move(1,1);await proto.mouse.move(1,1);
 const dir=resolve(root,`story-${story}`);await mkdir(dir,{recursive:true});
 await page.screenshot({path:resolve(dir,`react-${name}-${theme}-${width}x800.png`),animations:'disabled'});
 await proto.screenshot({path:resolve(dir,`v4-${name}-${theme}-${width}x800.png`),animations:'disabled'});}
before(async()=>{
 const input=new URL(source);assert.match(input.pathname,/^\/[a-z0-9_]+_test$/);dbName=`gridline_cardless_browser_${randomBytes(6).toString('hex')}_test`;
 const url=new URL(source);url.pathname='/postgres';maintenance=new pg.Client({connectionString:url.toString()});await maintenance.connect();await maintenance.query(`CREATE DATABASE ${dbName}`);
 input.pathname=`/${dbName}`;pool=new pg.Pool({connectionString:input.toString()});execFileSync(process.execPath,['scripts/migrate.mjs'],{env:{...process.env,MIGRATION_DATABASE_URL:input.toString()}});
 role=`gridline_cardless_browser_${randomBytes(5).toString('hex')}`;const secret=randomBytes(32).toString('hex');await pool.query(`CREATE ROLE ${role} LOGIN PASSWORD '${secret}'`);await pool.query(`GRANT gridline_runtime TO ${role}`);
 input.username=role;input.password=secret;process.env.DATABASE_URL=input.toString();process.env.ENABLE_INTERNAL_RENTAL='true';process.env.VITE_INTERNAL_RENTAL='true';process.env.ENABLE_INTERNAL_DAILY_RENTAL='true';process.env.VITE_INTERNAL_DAILY_RENTAL='true';
 const webPort=await freePort(),apiPort=await freePort();origin=`http://127.0.0.1:${webPort}`;process.env.APP_ORIGIN=origin;process.env.SESSION_SECRET=`rental-browser-${randomBytes(32).toString('hex')}`;
 user=await seed('student');admin=await seed('admin');const {start}=await import('../apps/api/dist/main.js');app=await start(apiPort);
 vite=await createViteServer({configFile:false,root:resolve('apps/web'),plugins:[(await import('@vitejs/plugin-react')).default()],server:{host:'127.0.0.1',port:webPort,strictPort:true,proxy:{'/api':`http://127.0.0.1:${apiPort}`}},logLevel:'error'});await vite.listen();
 browser=await chromium.launch(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH,headless:true}:{channel:'chrome',headless:true});
});
after(async()=>{await browser?.close();await vite?.close();await app?.close();await pool?.end();if(maintenance){if(dbName)await maintenance.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);if(role)await maintenance.query(`DROP ROLE IF EXISTS ${role}`);await maintenance.end();}});

test('无卡购买与 V4 浅深主题对照', {timeout:60000}, async()=>{
 const context=await browser.newContext({viewport:{width:1280,height:800},locale:'zh-CN',timezoneId:'Asia/Shanghai'});
 const page=await context.newPage(),proto=await context.newPage(),adminPage=await browser.newPage();
 try{
  await adminPage.goto(origin+'/login');
  await adminPage.getByLabel('电子邮箱').fill(admin.email);
  await adminPage.getByLabel('密码').fill(password);
  await adminPage.getByRole('button',{name:'登录',exact:true}).click();
  await adminPage.getByRole('heading',{name:'管理员工作区'}).waitFor();
  const csrf=await adminPage.evaluate(async()=> (await (await fetch('/api/v1/auth/me')).json()).csrfToken);
  const grant=await adminPage.evaluate(async({id,csrf})=>{
   const response=await fetch('/api/v1/admin/wallet/grants',{method:'POST',
    headers:{Origin:globalThis.location.origin,'X-CSRF-Token':csrf,'Content-Type':'application/json','Idempotency-Key':globalThis.crypto.randomUUID()},
    body:JSON.stringify({targetUserId:id,amountMinor:'1000000',reason:'独立无卡浏览器验收'})});
   return response.status;
  },{id:user.id,csrf});
  assert.equal(grant,201);
  await pool.query('UPDATE server_capacity SET gpu_total=gpu_occupied WHERE id=$1',['s03']);
  await login(page,user);
  await page.goto(origin+'/student/market');
  await page.getByRole('heading',{name:'选择适合你的 GPU。'}).waitFor();
  await page.getByRole('button',{name:'GPU 售罄'}).click();
  const soldOut=page.locator('.v3-market-row.no-gpu').filter({hasText:'Compute S-03'});
  assert.match(await soldOut.innerText(),/GPU 售罄 · 可选配独立无卡/);
  await proto.goto(pathToFileURL(prototype).toString());
  await proto.locator('[data-go="market"]').first().click();
  await proto.locator('[data-action="market-tab"][data-id="none"]').click();
  for(const theme of ['light','dark'])await pair(page,proto,'5-1','market',1280,theme);
  await soldOut.getByRole('button',{name:'查看服务器 ↗'}).click();
  await page.getByText('GPU 售罄，仍可选配独立无卡。').waitFor();
  await page.getByRole('button',{name:'选配资源 ↗'}).click();
  await page.getByText('小时 GPU、按天 GPU 与独立无卡均可在内部验收环境成交。').waitFor();
  await page.getByRole('button',{name:/独立无卡/}).click();
  await page.getByLabel('CPU',{exact:true}).fill('1');
  await page.getByLabel('内存',{exact:true}).fill('1');
  await page.getByLabel('实例存储',{exact:true}).fill('1');
  await page.waitForFunction(() => { const b=[...globalThis.document.querySelectorAll('button')].find(x=>x.textContent?.includes('核对并确认')); return b && !b.disabled; });
  assert.equal(await page.getByLabel('GPU 张数').inputValue(),'0');
  assert.equal(await page.getByRole('button',{name:'核对并确认 ↗'}).isDisabled(),false);
  await proto.locator('[data-action="market-tab"][data-id="all"]').click();
  await proto.locator('[data-action="select-server"][data-id="s03"]').first().click();
  await proto.locator('[data-action="mode"][data-id="none"]').click();
  for(const theme of ['light','dark'])await pair(page,proto,'5-1','config',1280,theme);
  await page.getByRole('button',{name:'核对并确认 ↗'}).click();
  await page.getByRole('alertdialog',{name:'确认即时购买'}).waitFor();
  assert.match(await page.getByRole('alertdialog').innerText(),/无 GPU 权益/);
  await page.getByRole('button',{name:'确认购买'}).click();
  await page.getByRole('heading',{name:'我的实例。'}).waitFor();
  assert.ok(await page.getByText('独立无卡').count());
  assert.ok(await page.getByText('无 GPU 权益').count());
  assert.equal(await page.locator('.v3-instance-row .v3-status.cpu').count(),1);
  const rows=await pool.query('SELECT r.gpu,i.run_state FROM hourly_rentals r JOIN rental_instances i ON i.id=r.instance_id WHERE r.user_id=$1',[user.id]);
  assert.equal(rows.rows[0].gpu,0);
  assert.equal(rows.rows[0].run_state,'cpu_running');
  await proto.locator('[data-action="buy"]').click();
  await proto.locator('[data-action="buy-confirm"]').click();
  await proto.locator('[data-go="instances"]').first().click();
  for(const theme of ['light','dark'])await pair(page,proto,'5-1','instances',1280,theme);
  const poor=await seed('student');
  const smallGrant=await adminPage.evaluate(async({id,csrf})=>{
   const response=await fetch('/api/v1/admin/wallet/grants',{method:'POST',headers:{Origin:globalThis.location.origin,
    'X-CSRF-Token':csrf,'Content-Type':'application/json','Idempotency-Key':globalThis.crypto.randomUUID()},
    body:JSON.stringify({targetUserId:id,amountMinor:'1',reason:'不足下一秒浏览器验收'})});return response.status;
  },{id:poor.id,csrf});
  assert.equal(smallGrant,201);
  await pool.query(`INSERT INTO catalog_price_versions(server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly)
    SELECT server_id,clock_timestamp(),gpu_hourly,gpu_daily,72,0,0 FROM catalog_price_versions WHERE server_id='s03' ORDER BY effective_at DESC LIMIT 1`);
  const lowContext=await browser.newContext({viewport:{width:1280,height:800},locale:'zh-CN',timezoneId:'Asia/Shanghai'});
  const lowPage=await lowContext.newPage();
  await login(lowPage,poor);
  await lowPage.goto(origin+'/student/market/s03/configure');
  await lowPage.getByRole('button',{name:/独立无卡/}).click();
  await lowPage.getByLabel('CPU',{exact:true}).fill('1');
  await lowPage.getByLabel('内存',{exact:true}).fill('1');
  await lowPage.getByLabel('实例存储',{exact:true}).fill('1');
  await lowPage.getByText('可用余额不足以支付下一秒，请先补足模拟余额。').waitFor();
  assert.equal(await lowPage.getByRole('button',{name:'核对并确认 ↗'}).isDisabled(),true);
  await lowContext.close();
 }finally{await adminPage.close();await context.close();}
});
