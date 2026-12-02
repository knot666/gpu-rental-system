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
const shanghaiDeadline=at=>`${new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(new Date(at))}（Asia/Shanghai）`;
const compact=text=>text.replace(/\s+/g,' ');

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
 const input=new URL(source);assert.match(input.pathname,/^\/[a-z0-9_]+_test$/);dbName=`gridline_retention_browser_${randomBytes(6).toString('hex')}_test`;
 const url=new URL(source);url.pathname='/postgres';maintenance=new pg.Client({connectionString:url.toString()});await maintenance.connect();await maintenance.query(`CREATE DATABASE ${dbName}`);
 input.pathname=`/${dbName}`;pool=new pg.Pool({connectionString:input.toString()});execFileSync(process.execPath,['scripts/migrate.mjs'],{env:{...process.env,MIGRATION_DATABASE_URL:input.toString()}});
 role=`gridline_retention_browser_${randomBytes(5).toString('hex')}`;const secret=randomBytes(32).toString('hex');await pool.query(`CREATE ROLE ${role} LOGIN PASSWORD '${secret}'`);await pool.query(`GRANT gridline_runtime TO ${role}`);
 input.username=role;input.password=secret;process.env.DATABASE_URL=input.toString();process.env.ENABLE_INTERNAL_RENTAL='true';process.env.VITE_INTERNAL_RENTAL='true';process.env.ENABLE_INTERNAL_DAILY_RENTAL='true';process.env.VITE_INTERNAL_DAILY_RENTAL='true';
 const webPort=await freePort(),apiPort=await freePort();origin=`http://127.0.0.1:${webPort}`;process.env.APP_ORIGIN=origin;process.env.SESSION_SECRET=`rental-browser-${randomBytes(32).toString('hex')}`;
 user=await seed('student');admin=await seed('admin');const {start}=await import('../apps/api/dist/main.js');app=await start(apiPort);
 vite=await createViteServer({configFile:false,root:resolve('apps/web'),plugins:[(await import('@vitejs/plugin-react')).default()],server:{host:'127.0.0.1',port:webPort,strictPort:true,proxy:{'/api':`http://127.0.0.1:${apiPort}`}},logLevel:'error'});await vite.listen();
 browser=await chromium.launch(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH,headless:true}:{channel:'chrome',headless:true});
});
after(async()=>{await browser?.close();await vite?.close();await app?.close();await pool?.end();if(maintenance){if(dbName)await maintenance.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);if(role)await maintenance.query(`DROP ROLE IF EXISTS ${role}`);await maintenance.end();}});


test('三模式保留的列表、详情、原服务器与上海秒级截止，浅深 V4 对照',{timeout:90000},async()=>{
 const context=await browser.newContext({viewport:{width:1280,height:800},locale:'zh-CN',timezoneId:'America/Los_Angeles'});
 const page=await context.newPage(),proto=await context.newPage(),adminPage=await browser.newPage();
 try{
  await adminPage.goto(origin+'/login');
  await adminPage.getByLabel('电子邮箱').fill(admin.email);
  await adminPage.getByLabel('密码').fill(password);
  await adminPage.getByRole('button',{name:'登录',exact:true}).click();
  await adminPage.getByRole('heading',{name:'管理员工作区'}).waitFor();
  const csrf=await adminPage.evaluate(async()=>(await(await fetch('/api/v1/auth/me')).json()).csrfToken);
  const grant=await adminPage.evaluate(async({id,csrf})=>{
   const response=await fetch('/api/v1/admin/wallet/grants',{method:'POST',headers:{Origin:globalThis.location.origin,'X-CSRF-Token':csrf,'Content-Type':'application/json','Idempotency-Key':globalThis.crypto.randomUUID()},body:JSON.stringify({targetUserId:id,amountMinor:'1000000',reason:'三模式保留浏览器验收'})});return response.status;
  },{id:user.id,csrf});assert.equal(grant,201);
  await login(page,user);
  const orders=[];
  for(const mode of ['hour','day','none']){
   const order=await page.evaluate(async(mode)=>{
    const token=(await(await fetch('/api/v1/auth/me')).json()).csrfToken;
    const spec={mode,gpu:mode==='none'?0:1,cpu:1,memoryGiB:1,storageGiB:1,serverId:'s03',...(mode==='day'?{days:1}:{})};
    const quoted=await(await fetch('/api/v1/student/rentals/quote/s03?'+new globalThis.URLSearchParams(spec))).json();
    const response=await fetch('/api/v1/student/rentals',{method:'POST',headers:{Origin:globalThis.location.origin,'X-CSRF-Token':token,'Content-Type':'application/json','Idempotency-Key':globalThis.crypto.randomUUID()},body:JSON.stringify({...spec,priceVersionId:quoted.priceVersionId,templateVersionId:quoted.templateVersionId})});
    return {status:response.status,body:await response.json()};
   },mode);
   assert.equal(order.status,201,JSON.stringify(order.body));
   const instance=(await pool.query('SELECT instance_id FROM hourly_rentals WHERE id=$1',[order.body.id])).rows[0].instance_id;
   orders.push({mode,id:order.body.id,instance});
  }
  await page.goto(origin+'/student/instances');
  await page.getByRole('heading',{name:'我的实例。'}).waitFor();
  const activeText=await page.locator('.v3-instance-list').innerText();
  assert.doesNotMatch(activeText,/免费保留至/);
  for(const order of orders){
   await page.locator('.v3-instance-row').filter({hasText:order.instance.slice(0,8)}).getByRole('button',{name:'详情 ↗'}).click();
   await page.getByRole('button',{name:order.mode==='day'?'退租':order.mode==='none'?'主动结束':'主动退租',exact:true}).click();
   const dialog=page.getByRole('alertdialog');
   await dialog.getByRole('button',{name:order.mode==='day'?'确认退租':order.mode==='none'?'确认主动结束':'确认主动退租'}).click();
   const receipt=page.getByLabel('结束结果清单');
   await receipt.waitFor();
   const authoritative=await page.evaluate(async id=>{
    const response=await fetch('/api/v1/student/rentals/'+id);
    return {status:response.status,body:await response.json()};
   },order.id);
   assert.equal(authoritative.status,200);
   order.authoritative=authoritative.body;
   const expected=shanghaiDeadline(authoritative.body.retainedUntil);
   const receiptText=compact(await receipt.innerText());
   assert.ok(receiptText.includes(authoritative.body.serverId),receiptText);
   assert.ok(receiptText.includes(authoritative.body.serverName),receiptText);
   assert.ok(receiptText.includes(expected),receiptText);
   await page.getByRole('button',{name:'返回实例列表 ↗'}).click();
  }
  await page.reload();
  await proto.goto(pathToFileURL(prototype).toString());
  await proto.locator('[data-go="instances"]').first().click();
  await proto.locator('[data-action="quick-shutdown"][data-id="i-2391"]').click();
  await proto.locator('.modal [data-action="end-confirm"]').click();
  await proto.locator('[data-action="detail"][data-id="i-2407"]').click();
  await proto.locator('[data-action="terminate"]').click();
  await proto.locator('.modal [data-action="end-confirm"]').click();
  await proto.locator('[data-go="instances"]').first().click();
  const list=page.locator('.v3-instance-list');
  for(const {instance,authoritative} of orders){
   const row=list.locator('.v3-instance-row').filter({hasText:instance.slice(0,8)});
   const text=compact(await row.innerText());
   assert.ok(text.includes(authoritative.serverId),text);
   assert.ok(text.includes(authoritative.serverName),text);
   assert.ok(text.includes(shanghaiDeadline(authoritative.retainedUntil)),text);
  }
  for(const theme of ['light','dark'])await pair(page,proto,'6-1','list',1280,theme);
  const protoIds={hour:'i-2318',day:'i-2407',none:'i-2391'};
  for(const {mode,instance,authoritative} of orders){
   await list.locator('.v3-instance-row').filter({has:page.locator('b',{hasText:instance.slice(0,8)})}).getByRole('button',{name:'详情 ↗'}).click();
   const detail=compact(await page.locator('.v3-side-action').innerText());
   assert.ok(detail.includes(authoritative.serverId),detail);
   assert.ok(detail.includes(authoritative.serverName),detail);
   assert.ok(detail.includes(shanghaiDeadline(authoritative.retainedUntil)),detail);
   await proto.locator(`[data-action="detail"][data-id="${protoIds[mode]}"]`).click();
   for(const theme of ['light','dark'])await pair(page,proto,'6-1',`detail-${mode}`,1280,theme);
   await page.getByRole('button',{name:'返回实例列表 ↗'}).click();
   await proto.locator('[data-go="instances"]').first().click();
  }
 }finally{await adminPage.close();await context.close();}
});
