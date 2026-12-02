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
 await page.evaluate(value=>{globalThis.document.documentElement.dataset.theme=value},theme);
 await proto.evaluate(value=>{globalThis.document.documentElement.dataset.theme=value},theme);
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

test('独立无卡关机确认、取消、结束清单、待核与 V4 浅深主题对照',{timeout:60000},async()=>{
 const context=await browser.newContext({viewport:{width:1280,height:800},locale:'zh-CN',timezoneId:'Asia/Shanghai'});
 const page=await context.newPage(),proto=await context.newPage(),adminPage=await browser.newPage();
 try{
  await adminPage.goto(origin+'/login');await adminPage.getByLabel('电子邮箱').fill(admin.email);
  await adminPage.getByLabel('密码').fill(password);await adminPage.getByRole('button',{name:'登录',exact:true}).click();
  await adminPage.getByRole('heading',{name:'管理员工作区'}).waitFor();
  const csrf=await adminPage.evaluate(async()=>(await(await fetch('/api/v1/auth/me')).json()).csrfToken);
  const grant=await adminPage.evaluate(async({id,csrf})=>{
   const response=await fetch('/api/v1/admin/wallet/grants',{method:'POST',headers:{Origin:globalThis.location.origin,'X-CSRF-Token':csrf,'Content-Type':'application/json','Idempotency-Key':globalThis.crypto.randomUUID()},body:JSON.stringify({targetUserId:id,amountMinor:'1000000',reason:'无卡结束浏览器验收'})});return response.status;
  },{id:user.id,csrf});assert.equal(grant,201);
  await login(page,user);
  const created=await page.evaluate(async()=>{
   const token=(await(await fetch('/api/v1/auth/me')).json()).csrfToken;
   const spec={mode:'none',gpu:0,cpu:1,memoryGiB:1,storageGiB:1,serverId:'s03'};
   const quote=await(await fetch('/api/v1/student/rentals/quote/s03?mode=none&gpu=0&cpu=1&memoryGiB=1&storageGiB=1')).json();
   const response=await fetch('/api/v1/student/rentals',{method:'POST',headers:{Origin:globalThis.location.origin,'X-CSRF-Token':token,'Content-Type':'application/json','Idempotency-Key':globalThis.crypto.randomUUID()},body:JSON.stringify({...spec,priceVersionId:quote.priceVersionId,templateVersionId:quote.templateVersionId})});return {status:response.status,body:await response.json()};
  });assert.equal(created.status,201,JSON.stringify(created));
  const id=created.body.id;
  await page.goto(origin+'/student/instances');await page.getByRole('heading',{name:'我的实例。'}).waitFor();
  await proto.goto(pathToFileURL(prototype).toString());await proto.locator('[data-go="instances"]').first().click();
  await page.getByRole('button',{name:'关机并结束'}).click();
  const dialog=page.getByRole('alertdialog',{name:'确认关机并结束'});await dialog.waitFor();
  assert.match(await dialog.innerText(),/无 GPU 权益/);
  assert.match(await dialog.innerText(),/CPU、内存将在结算后释放/);
  await proto.locator('[data-action="quick-shutdown"][data-id="i-2391"]').click();
  for(const theme of ['light','dark'])await pair(page,proto,'5-2','confirm',1280,theme);
  await dialog.getByRole('button',{name:'取消'}).click();
  await proto.locator('.modal [data-action="close"]').click();
  assert.equal((await pool.query('SELECT status FROM hourly_rentals WHERE id=$1',[id])).rows[0].status,'active');
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM rental_end_operations WHERE rental_id=$1',[id])).rows[0].n,0);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM rental_audit WHERE rental_id=$1 AND event='end_request'",[id])).rows[0].n,0);
  for(const theme of ['light','dark'])await pair(page,proto,'5-2','cancel',1280,theme);
  await page.getByRole('button',{name:'关机并结束'}).click();
  await page.getByRole('alertdialog').getByRole('button',{name:'确认关机并结束'}).click();
  await page.getByLabel('结束结果清单').waitFor();
  assert.match(await page.getByLabel('结束结果清单').innerText(),/数据保留/);
  assert.equal((await pool.query('SELECT status FROM hourly_rentals WHERE id=$1',[id])).rows[0].status,'ended');
  await proto.locator('[data-action="quick-shutdown"][data-id="i-2391"]').click();await proto.locator('.modal [data-action="end-confirm"]').click();
  for(const theme of ['light','dark'])await pair(page,proto,'5-2','retained',1280,theme);
  const terminateOrder=await page.evaluate(async()=>{
   const token=(await(await fetch('/api/v1/auth/me')).json()).csrfToken;
   const quote=await(await fetch('/api/v1/student/rentals/quote/s03?mode=none&gpu=0&cpu=1&memoryGiB=1&storageGiB=1')).json();
   const response=await fetch('/api/v1/student/rentals',{method:'POST',headers:{Origin:globalThis.location.origin,'X-CSRF-Token':token,'Content-Type':'application/json','Idempotency-Key':globalThis.crypto.randomUUID()},body:JSON.stringify({mode:'none',serverId:'s03',gpu:0,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:quote.priceVersionId,templateVersionId:quote.templateVersionId})});return {status:response.status,body:await response.json()};
  });assert.equal(terminateOrder.status,201);
  await page.reload();await page.locator('.v3-instance-row').first().getByRole('button',{name:'详情 ↗'}).click();
  await page.getByRole('button',{name:'主动结束'}).click();
  await page.getByRole('alertdialog',{name:'确认主动结束'}).getByRole('button',{name:'确认主动结束'}).click();
  await page.getByLabel('结束结果清单').waitFor();
  assert.match(await page.getByLabel('结束结果清单').innerText(),/主动结束/);
  assert.match(await page.getByLabel('结束结果清单').innerText(),/无 GPU 权益/);
  assert.equal((await pool.query('SELECT end_reason FROM hourly_rentals WHERE id=$1',[terminateOrder.body.id])).rows[0].end_reason,'terminate');
  const pendingOrder=await page.evaluate(async()=>{
   const token=(await(await fetch('/api/v1/auth/me')).json()).csrfToken;
   const quote=await(await fetch('/api/v1/student/rentals/quote/s03?mode=none&gpu=0&cpu=1&memoryGiB=1&storageGiB=1')).json();
   const response=await fetch('/api/v1/student/rentals',{method:'POST',headers:{Origin:globalThis.location.origin,'X-CSRF-Token':token,'Content-Type':'application/json','Idempotency-Key':globalThis.crypto.randomUUID()},body:JSON.stringify({mode:'none',serverId:'s03',gpu:0,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:quote.priceVersionId,templateVersionId:quote.templateVersionId})});return {status:response.status,body:await response.json()};
  });assert.equal(pendingOrder.status,201,JSON.stringify(pendingOrder));
  await pool.query('ALTER TABLE wallet_accounts DISABLE TRIGGER rental_reservation_account');
  await pool.query('UPDATE wallet_accounts SET reserved_minor=reserved_minor+1 WHERE user_id=$1',[user.id]);
  await pool.query('ALTER TABLE wallet_accounts ENABLE TRIGGER rental_reservation_account');
  await page.goto(origin+'/student/instances');await page.getByRole('button',{name:'关机并结束'}).click();
  await page.getByRole('alertdialog').getByRole('button',{name:'确认关机并结束'}).click();
  await page.getByText(/结束待核：已受理结束请求/).waitFor();
  assert.equal((await pool.query('SELECT status FROM hourly_rentals WHERE id=$1',[pendingOrder.body.id])).rows[0].status,'billing_pending');
  await proto.reload();await proto.locator('[data-go="instances"]').first().click();
  await proto.evaluate(()=>{const row=[...globalThis.document.querySelectorAll('.v3-instance-row')].find(x=>x.textContent?.includes('i-2391'));if(!row)throw new Error('V4 无卡参照行缺失');row.querySelectorAll('div')[2].querySelector('b').textContent='结束待核 · 尚未释放资源';});
  assert.match(await proto.locator('.v3-instance-row').filter({hasText:'i-2391'}).innerText(),/结束待核/);
  for(const theme of ['light','dark'])await pair(page,proto,'5-2','pending',1280,theme);
  await pool.query('UPDATE wallet_accounts SET reserved_minor=reserved_minor-1 WHERE user_id=$1',[user.id]);
 }finally{await adminPage.close();await context.close();}
});
