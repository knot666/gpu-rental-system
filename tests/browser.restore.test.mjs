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
 const input=new URL(source);assert.match(input.pathname,/^\/[a-z0-9_]+_test$/);dbName=`gridline_retention_browser_${randomBytes(6).toString('hex')}_test`;
 const url=new URL(source);url.pathname='/postgres';maintenance=new pg.Client({connectionString:url.toString()});await maintenance.connect();await maintenance.query(`CREATE DATABASE ${dbName}`);
 input.pathname=`/${dbName}`;pool=new pg.Pool({connectionString:input.toString()});execFileSync(process.execPath,['scripts/migrate.mjs'],{env:{...process.env,MIGRATION_DATABASE_URL:input.toString()}});
 role=`gridline_retention_browser_${randomBytes(5).toString('hex')}`;const secret=randomBytes(32).toString('hex');await pool.query(`CREATE ROLE ${role} LOGIN PASSWORD '${secret}'`);await pool.query(`GRANT gridline_runtime TO ${role}`);
 input.username=role;input.password=secret;process.env.DATABASE_URL=input.toString();process.env.ENABLE_INTERNAL_RENTAL='true';process.env.VITE_INTERNAL_RENTAL='true';process.env.ENABLE_INTERNAL_DAILY_RENTAL='true';process.env.VITE_INTERNAL_DAILY_RENTAL='true';process.env.VITE_INTERNAL_IMAGES='true';
 const webPort=await freePort(),apiPort=await freePort();origin=`http://127.0.0.1:${webPort}`;process.env.APP_ORIGIN=origin;process.env.SESSION_SECRET=`rental-browser-${randomBytes(32).toString('hex')}`;
 user=await seed('student');admin=await seed('admin');const {start}=await import('../apps/api/dist/main.js');app=await start(apiPort);
 vite=await createViteServer({configFile:false,root:resolve('apps/web'),plugins:[(await import('@vitejs/plugin-react')).default()],server:{host:'127.0.0.1',port:webPort,strictPort:true,proxy:{'/api':`http://127.0.0.1:${apiPort}`}},logLevel:'error'});await vite.listen();
 browser=await chromium.launch(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH,headless:true}:{channel:'chrome',headless:true});
});
after(async()=>{await browser?.close();await vite?.close();await app?.close();await pool?.end();if(maintenance){if(dbName)await maintenance.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);if(role)await maintenance.query(`DROP ROLE IF EXISTS ${role}`);await maintenance.end();}});

test('原机恢复选配、确认与结果，浅深 V4 同视口截图',{timeout:90000},async()=>{
 const context=await browser.newContext({viewport:{width:1280,height:800},locale:'zh-CN',timezoneId:'America/Los_Angeles'});
 const page=await context.newPage(),proto=await context.newPage(),adminPage=await browser.newPage();
 try{
  await adminPage.goto(origin+'/login');
  await adminPage.getByLabel('电子邮箱').fill(admin.email);
  await adminPage.getByLabel('密码').fill(password);
  await adminPage.getByRole('button',{name:'登录',exact:true}).click();
  await adminPage.getByRole('heading',{name:'管理员工作区'}).waitFor();
  const csrf=await adminPage.evaluate(async()=>(await(await fetch('/api/v1/auth/me')).json()).csrfToken);
  const grant=await adminPage.evaluate(async({id,csrf})=>{const r=await fetch('/api/v1/admin/wallet/grants',{method:'POST',headers:{Origin:globalThis.location.origin,'X-CSRF-Token':csrf,'Content-Type':'application/json','Idempotency-Key':globalThis.crypto.randomUUID()},body:JSON.stringify({targetUserId:id,amountMinor:'1000000',reason:'原机恢复浏览器验收'})});return r.status},{id:user.id,csrf});
  assert.equal(grant,201);
  await login(page,user);
  const old=await page.evaluate(async()=>{
   const token=(await(await fetch('/api/v1/auth/me')).json()).csrfToken;
   const spec={mode:'hour',gpu:1,cpu:1,memoryGiB:1,storageGiB:2,serverId:'s03'};
   const quoted=await(await fetch('/api/v1/student/rentals/quote/s03?'+new globalThis.URLSearchParams(spec))).json();
   const r=await fetch('/api/v1/student/rentals',{method:'POST',headers:{Origin:globalThis.location.origin,'X-CSRF-Token':token,'Content-Type':'application/json','Idempotency-Key':globalThis.crypto.randomUUID()},body:JSON.stringify({...spec,priceVersionId:quoted.priceVersionId,templateVersionId:quoted.templateVersionId})});
   const order=await r.json();if(r.status!==201)throw Error(JSON.stringify(order));
   const end=await fetch('/api/v1/student/rentals/'+order.id+'/end',{method:'POST',headers:{Origin:globalThis.location.origin,'X-CSRF-Token':token,'Content-Type':'application/json','Idempotency-Key':globalThis.crypto.randomUUID()},body:JSON.stringify({reason:'shutdown'})});if(end.status!==201)throw Error(await end.text());return order;
  });
  await page.goto(origin+'/student/instances');
  await page.getByRole('button',{name:'详情 ↗'}).first().click();
  await page.getByRole('button',{name:'在原服务器恢复 ↗'}).click();
  await page.getByRole('heading',{name:'恢复原实例。'}).waitFor();
  await assert.equal(new URL(page.url()).pathname,`/student/market/s03/configure/${old.instanceId}/${old.id}`);
  await assert.equal(await page.getByText('原服务器已锁定').count(),1);
  await page.goto(`${origin}/student/market/s01/configure/${old.instanceId}/${old.id}`);
  await page.getByText('恢复链接与原订单、实例或服务器不匹配',{exact:false}).waitFor();
  await page.route(`**/api/v1/student/rentals/${old.id}`,route=>route.abort('failed'));
  await page.goto(`${origin}/student/market/s03/configure/${old.instanceId}/${old.id}`);
  await page.getByText('原订单读取失败',{exact:false}).waitFor();
  await page.unroute(`**/api/v1/student/rentals/${old.id}`);
  await page.getByRole('button',{name:'重新尝试'}).click();
  await page.getByRole('heading',{name:'恢复原实例。'}).waitFor();
  await page.getByLabel('实例存储').fill('1');await page.getByLabel('实例存储').press('Tab');
  await page.getByText('原存储 2 GiB 已保留',{exact:false}).waitFor();
  await page.getByText('新存储规格低于保留量',{exact:false}).waitFor();
  await page.getByLabel('实例存储').fill('2');await page.getByLabel('实例存储').press('Tab');
  await page.getByRole('button',{name:'核对并确认 ↗'}).waitFor({state:'visible'});
  const deadline=(await pool.query('SELECT retained_until FROM rental_instances WHERE id=$1',[old.instanceId])).rows[0].retained_until;
  const shown=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(deadline);
  await page.getByText(shown,{exact:false}).waitFor();
  await proto.goto(pathToFileURL(prototype).href);
  await proto.locator('[data-go="instances"]').first().click();
  await proto.locator('[data-action="quick-restore"]').first().click();
  for(const theme of ['light','dark']) await pair(page,proto,'6-2','restore-config',1280,theme);
  await page.getByRole('button',{name:'核对并确认 ↗'}).click();
  await page.route('**/api/v1/student/rentals/restore-result?*',route=>route.fulfill({status:404,contentType:'application/json',body:JSON.stringify({code:'NOT_FOUND',message:'尚无已提交恢复结果'})}));
  await page.route('**/api/v1/student/rentals/*/restore',async route=>{await route.fetch();await route.abort('failed')});
  await page.getByRole('alertdialog').getByRole('button',{name:'确认购买'}).click();
  await page.getByText('提交结果尚未确定',{exact:false}).waitFor();
  await page.unroute('**/api/v1/student/rentals/restore-result?*');await page.unroute('**/api/v1/student/rentals/*/restore');
  await page.getByRole('button',{name:'查询并重试原购买'}).click();
  await page.getByRole('heading',{name:'我的实例。'}).waitFor();
  await page.getByText('原实例恢复成功；新订单已开始，旧订单及费用记录保留。').waitFor();
  await page.getByText('历史订单 · 已结束').waitFor();
  await page.locator('.v3-instance-row').filter({hasText:'历史订单 · 已结束'}).getByRole('button',{name:'详情 ↗'}).click();
  await page.getByRole('region',{name:'结束结果清单'}).getByText('历史订单已结束，原保留截止不再适用',{exact:false}).waitFor();
  assert.equal(await page.getByRole('button',{name:'在原服务器恢复 ↗'}).count(),0);
  const rows=(await pool.query('SELECT id,status FROM hourly_rentals WHERE instance_id=$1',[old.instanceId])).rows;
  assert.equal(rows.length,2);assert.equal(rows.filter(r=>r.status==='active').length,1);
  const current=rows.find(r=>r.status==='active').id;
  const end=await page.evaluate(async id=>{const token=(await(await fetch('/api/v1/auth/me')).json()).csrfToken;
   const response=await fetch('/api/v1/student/rentals/'+id+'/end',{method:'POST',headers:{Origin:globalThis.location.origin,'X-CSRF-Token':token,'Content-Type':'application/json','Idempotency-Key':globalThis.crypto.randomUUID()},body:JSON.stringify({reason:'shutdown'})});return response.status},current);
  assert.equal(end,201);await page.reload();
  await page.locator('.v3-instance-row').filter({hasText:'历史订单 · 已结束'}).getByRole('button',{name:'详情 ↗'}).click();
  await page.getByRole('region',{name:'结束结果清单'}).getByText('历史订单已结束，原保留截止不再适用',{exact:false}).waitFor();
  assert.equal(await page.getByRole('button',{name:'在原服务器恢复 ↗'}).count(),0);
 } finally {await context.close();await adminPage.close();}
});
test('报价变更与保留过期在浏览器中保留选配并说明原因',{timeout:90000},async()=>{
 const page=await browser.newPage();
 try{
  await login(page,user);
  const old=await page.evaluate(async()=>{
   const token=(await(await fetch('/api/v1/auth/me')).json()).csrfToken;
   const spec={mode:'none',gpu:0,cpu:1,memoryGiB:1,storageGiB:2,serverId:'s03'};
   const quoted=await(await fetch('/api/v1/student/rentals/quote/s03?'+new globalThis.URLSearchParams(spec))).json();
   const r=await fetch('/api/v1/student/rentals',{method:'POST',headers:{Origin:globalThis.location.origin,'X-CSRF-Token':token,'Content-Type':'application/json','Idempotency-Key':globalThis.crypto.randomUUID()},body:JSON.stringify({...spec,priceVersionId:quoted.priceVersionId,templateVersionId:quoted.templateVersionId})});
   const order=await r.json();if(r.status!==201)throw Error(JSON.stringify(order));
   const end=await fetch('/api/v1/student/rentals/'+order.id+'/end',{method:'POST',headers:{Origin:globalThis.location.origin,'X-CSRF-Token':token,'Content-Type':'application/json','Idempotency-Key':globalThis.crypto.randomUUID()},body:JSON.stringify({reason:'shutdown'})});if(end.status!==201)throw Error(await end.text());return order;
  });
  const url=`${origin}/student/market/s03/configure/${old.instanceId}/${old.id}`;
  const imagePreferenceKey=`gridline:selected-image:${user.id}`;
  const previousImageId=randomUUID();
  await page.evaluate(({key,imageId})=>globalThis.sessionStorage.setItem(key,imageId),{key:imagePreferenceKey,imageId:previousImageId});
  await page.goto(url);await page.getByRole('heading',{name:'恢复原实例。'}).waitFor();
  await page.getByRole('button',{name:'核对并确认 ↗'}).click();
  assert.equal(await page.evaluate(key=>globalThis.sessionStorage.getItem(key),imagePreferenceKey),previousImageId);
  await pool.query(`INSERT INTO catalog_price_versions(server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly)
   SELECT server_id,clock_timestamp(),gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly
   FROM catalog_price_versions WHERE server_id='s03' ORDER BY effective_at DESC,id DESC LIMIT 1`);
  await page.getByRole('alertdialog').getByRole('button',{name:'确认购买'}).click();
  await page.getByText('价格已变化',{exact:false}).waitFor();
  await page.getByLabel('实例存储').inputValue().then(value=>assert.equal(value,'2'));
  await pool.query("UPDATE rental_instances SET retained_until=clock_timestamp()-interval '1 second' WHERE id=$1",[old.instanceId]);
  await page.goto(url);await page.getByText('保留截止已过或实例已恢复',{exact:false}).waitFor();
  assert.equal(await page.getByRole('button',{name:'核对并确认 ↗'}).isDisabled(),true);
 } finally {await page.close();}
});
