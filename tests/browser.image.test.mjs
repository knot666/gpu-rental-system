import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { randomBytes, randomUUID, scrypt as scryptCallback } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { chromium } from 'playwright-core';
import { createServer as createViteServer } from 'vite';

const source=process.env.TEST_DATABASE_URL;
if(!source)throw new Error('镜像浏览器验收需要隔离 PostgreSQL 18 TEST_DATABASE_URL');
const prototype=resolve('_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console-visual-v4.html');
const evidence=resolve('_bmad-output/implementation-artifacts/visual-evidence/story-7-4');
const password='ImageBrowserTest-2026!';
let maintenance,pool,app,vite,browser,origin,dbName,role,student,apiPort,webPort;
async function freePort(){return new Promise((ok,reject)=>{const socket=createServer();socket.once('error',reject);socket.listen(0,'127.0.0.1',()=>{const {port}=socket.address();socket.close(error=>error?reject(error):ok(port))})})}
async function seed(kind='student'){const id=randomUUID(),email=`image.browser.${randomBytes(4).toString('hex')}@example.test`,salt=randomBytes(32);
 const digest=await new Promise((ok,reject)=>scryptCallback(password,salt,64,{N:16384,r:8,p:1,maxmem:64*1024*1024},(error,value)=>error?reject(error):ok(value)));
 await pool.query('INSERT INTO auth_users(id,email,password_hash) VALUES($1,$2,$3)',[id,email,`scrypt$16384$8$1$${salt.toString('base64')}$${digest.toString('base64')}`]);
 await pool.query('INSERT INTO auth_user_roles(user_id,role) VALUES($1,$2)',[id,kind]);return{id,email}}
async function login(page,identity=student){await page.goto(origin+'/login');await page.getByLabel('电子邮箱').fill(identity.email);await page.getByLabel('密码').fill(password);await page.getByRole('button',{name:'登录',exact:true}).click();await page.getByRole('heading',{name:identity===student?'学生工作区':'管理员工作区'}).waitFor()}
before(async()=>{const url=new URL(source);assert.match(url.pathname,/^\/[a-z0-9_]+_test$/);dbName='gridline_image_browser_'+randomBytes(6).toString('hex')+'_test';
 const root=new URL(source);root.pathname='/postgres';maintenance=new pg.Client({connectionString:root.href});await maintenance.connect();await maintenance.query('CREATE DATABASE '+dbName);
 url.pathname='/'+dbName;pool=new pg.Pool({connectionString:url.href});execFileSync(process.execPath,['scripts/migrate.mjs'],{env:{...process.env,MIGRATION_DATABASE_URL:url.href}});
 role='gridline_image_browser_'+randomBytes(5).toString('hex');const secret=randomBytes(32).toString('hex');await pool.query(`CREATE ROLE ${role} LOGIN PASSWORD '${secret}'`);await pool.query(`GRANT gridline_runtime TO ${role}`);
 url.username=role;url.password=secret;process.env.DATABASE_URL=url.href;process.env.ENABLE_INTERNAL_RENTAL='true';process.env.ENABLE_INTERNAL_IMAGES='false';
 process.env.VITE_INTERNAL_RENTAL='true';process.env.VITE_INTERNAL_IMAGES='false';webPort=await freePort();apiPort=await freePort();origin=`http://127.0.0.1:${webPort}`;
 process.env.APP_ORIGIN=origin;process.env.SESSION_SECRET=randomBytes(48).toString('hex');student=await seed();
 const {start}=await import('../apps/api/dist/main.js');app=await start(apiPort);
 vite=await createViteServer({configFile:false,root:resolve('apps/web'),plugins:[(await import('@vitejs/plugin-react')).default()],server:{host:'127.0.0.1',port:webPort,strictPort:true,proxy:{'/api':`http://127.0.0.1:${apiPort}`}},logLevel:'error'});await vite.listen();
 browser=await chromium.launch(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH,headless:true}:{channel:'chrome',headless:true});await mkdir(evidence,{recursive:true})});
after(async()=>{await browser?.close();await vite?.close();await app?.close();await pool?.end();if(maintenance){await maintenance.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);await maintenance.query(`DROP ROLE IF EXISTS ${role}`);await maintenance.end()}});

test('正式镜像只读、写入被拒并保留 V4 浅深视觉证据',{timeout:90000},async()=>{
 const context=await browser.newContext({viewport:{width:1280,height:800},locale:'zh-CN'}),page=await context.newPage(),proto=await browser.newPage();
 try{
  await login(page);await page.goto(origin+'/student/images');await page.getByRole('heading',{name:'镜像与运行环境。'}).waitFor();
  await page.getByRole('button',{name:'个人镜像'}).click();await page.getByText('500 GiB',{exact:true}).waitFor();
  await page.getByText('正式入口未开放').first().waitFor();
  const blocked=await page.evaluate(async()=>{const me=await(await fetch('/api/v1/auth/me')).json();const response=await fetch('/api/v1/student/images',{method:'POST',headers:{Origin:globalThis.location.origin,'X-CSRF-Token':me.csrfToken,'Content-Type':'application/json','Idempotency-Key':globalThis.crypto.randomUUID()},body:JSON.stringify({instanceId:globalThis.crypto.randomUUID(),name:'应被阻止'})});return response.status});
  assert.equal(blocked,403);
  await proto.goto(pathToFileURL(prototype).href);await proto.locator('[data-go="images"]').first().click();await proto.locator('[data-action="image-tab"][data-id="mine"]').click();
  await proto.locator('[data-action="delete-image"]').first().click();await proto.locator('[data-action="delete-image-confirm"]').click();
  for(const theme of ['light','dark']){
   await page.setViewportSize({width:1280,height:800});await proto.setViewportSize({width:1280,height:800});
   await page.evaluate(value=>{globalThis.document.documentElement.dataset.theme=value},theme);await proto.evaluate(value=>{globalThis.document.documentElement.dataset.theme=value},theme);
   await page.screenshot({path:resolve(evidence,`react-images-${theme}-1280x800.png`),animations:'disabled'});
   await proto.screenshot({path:resolve(evidence,`v4-images-${theme}-1280x800.png`),animations:'disabled'});
  }
  const sourceRow=(await pool.query(`INSERT INTO rental_instances(user_id,server_id,template_version_id,created_at)
    SELECT $1,'s03',id,clock_timestamp() FROM rental_template_versions WHERE code='gridline-ubuntu'
    ORDER BY version DESC LIMIT 1 RETURNING id,created_at,template_version_id`,[student.id])).rows[0];
  await pool.query('INSERT INTO image_accounts(user_id,quota_gib,used_gib) VALUES($1,500,32)',[student.id]);
  await pool.query(`INSERT INTO private_images(user_id,name,size_gib,template_version_id,source_instance_id,
    source_server_id,source_created_at,snapshot) VALUES($1,'research-base-v2',32,$2,$3,'s03',$4,
    $5::jsonb)`,[student.id,sourceRow.template_version_id,sourceRow.id,sourceRow.created_at,JSON.stringify({kind:'virtual-disk-environment',storageGiB:32})]);
  await page.reload();await page.getByRole('button',{name:'个人镜像'}).click();
  await page.getByText('32 / 500 GiB',{exact:true}).waitFor();await page.getByText('research-base-v2').waitFor();
  await page.getByText('32 GiB',{exact:true}).waitFor();
  const v4=readFileSync(prototype,'utf8');
  const populatedV4=v4.replace("name:'research-base-v2',size:82,source:'Compute S-01 / i-2407'",
    "name:'research-base-v2',size:32,source:'Compute S-03 / i-2407'");
  assert.notEqual(populatedV4,v4);
  await proto.goto('about:blank');await proto.setContent(populatedV4);
  await proto.locator('[data-go="images"]').first().click();await proto.locator('[data-action="image-tab"][data-id="mine"]').click();
  await proto.getByText('32 / 500 GiB').waitFor();
  for(const theme of ['light','dark']){
   await page.evaluate(value=>{globalThis.document.documentElement.dataset.theme=value},theme);
   await proto.evaluate(value=>{globalThis.document.documentElement.dataset.theme=value},theme);
   await page.screenshot({path:resolve(evidence,`react-images-populated-${theme}-1280x800.png`),animations:'disabled'});
   await proto.screenshot({path:resolve(evidence,`v4-images-populated-${theme}-1280x800.png`),animations:'disabled'});
  }
  await pool.query("UPDATE image_accounts SET frozen_at=clock_timestamp(),charged_minor=123 WHERE user_id=$1",[student.id]);
  await page.reload();await page.getByRole('button',{name:'个人镜像'}).click();
  await page.getByText('已冻结 · 只读').waitFor();await page.getByText('1.23 币').waitFor();
  await page.getByText(/请联系管理员补发模拟余额/).waitFor();
  await page.screenshot({path:resolve(evidence,'react-images-frozen-light-1280x800.png'),animations:'disabled'});
  await pool.query("UPDATE image_accounts SET frozen_at=NULL,resumed_at=clock_timestamp() WHERE user_id=$1",[student.id]);
  await page.reload();await page.getByRole('button',{name:'个人镜像'}).click();
  await page.getByText('计费中 · 正式入口未开放').waitFor();
  await page.getByText(/最近恢复：/).waitFor();
  await page.screenshot({path:resolve(evidence,'react-images-resumed-light-1280x800.png'),animations:'disabled'});
 }finally{await context.close();await proto.close()}
});

test('内部 UI 保存镜像、选择来源并完成购买',{timeout:90000},async()=>{
 await vite.close();process.env.VITE_INTERNAL_IMAGES='true';process.env.ENABLE_INTERNAL_IMAGES='true';
 vite=await createViteServer({configFile:false,root:resolve('apps/web'),plugins:[(await import('@vitejs/plugin-react')).default()],server:{host:'127.0.0.1',port:webPort,strictPort:true,proxy:{'/api':`http://127.0.0.1:${apiPort}`}},logLevel:'error'});await vite.listen();
 const administrator=await seed('admin'),adminPage=await browser.newPage(),page=await browser.newPage();
 try{
  await login(adminPage,administrator);
  const grant=await adminPage.evaluate(async userId=>{const me=await(await fetch('/api/v1/auth/me')).json();const response=await fetch('/api/v1/admin/wallet/grants',{method:'POST',headers:{Origin:globalThis.location.origin,'X-CSRF-Token':me.csrfToken,'Content-Type':'application/json','Idempotency-Key':globalThis.crypto.randomUUID()},body:JSON.stringify({targetUserId:userId,amountMinor:'1000000',reason:'内部镜像浏览器验收'})});return{status:response.status,body:await response.json()}},student.id);
  assert.equal(grant.status,201,JSON.stringify(grant.body));
  await login(page);
  const templateVersionId=(await pool.query("SELECT id::text FROM rental_template_versions WHERE code='gridline-ubuntu' ORDER BY version DESC LIMIT 1")).rows[0].id;
  const source=await page.evaluate(async templateId=>{const me=await(await fetch('/api/v1/auth/me')).json();const query=new globalThis.URLSearchParams({gpu:'0',cpu:'1',memoryGiB:'1',storageGiB:'2',mode:'none',templateVersionId:templateId});const quote=await(await fetch('/api/v1/student/rentals/quote/s03?'+query)).json();const response=await fetch('/api/v1/student/rentals',{method:'POST',headers:{Origin:globalThis.location.origin,'X-CSRF-Token':me.csrfToken,'Content-Type':'application/json','Idempotency-Key':globalThis.crypto.randomUUID()},body:JSON.stringify({serverId:'s03',mode:'none',gpu:0,cpu:1,memoryGiB:1,storageGiB:2,priceVersionId:quote.priceVersionId,templateVersionId:templateId})});return{status:response.status,body:await response.json()}},templateVersionId);
  assert.equal(source.status,201,JSON.stringify(source.body));
  await page.goto(origin+'/student/instances/'+source.body.instanceId);
  await page.getByRole('region',{name:'内部镜像保存'}).waitFor();
  await page.getByLabel('镜像名称').fill('浏览器验收快照');
  await page.getByRole('button',{name:'确认保存镜像'}).click();
  await page.getByText(/浏览器验收快照 已保存/).waitFor();
  const saved=(await pool.query("SELECT id FROM private_images WHERE user_id=$1 AND name='浏览器验收快照'",[student.id])).rows[0];assert.ok(saved);
  await page.goto(origin+'/student/images');await page.getByRole('button',{name:'个人镜像'}).click();
  await page.getByText('浏览器验收快照').waitFor();
  await page.locator('.v3-library-row').filter({hasText:'浏览器验收快照'}).getByRole('button',{name:'内部验收使用 ↗'}).click();
  await page.goto(origin+'/student/market/s03/configure');
  await page.getByLabel('内部验收：本人镜像来源').waitFor();
  assert.equal(await page.getByLabel('内部验收：本人镜像来源').inputValue(),saved.id);
  await page.getByRole('button',{name:/独立无卡/}).first().click();
  await page.getByLabel('CPU',{exact:true}).fill('1');await page.getByLabel('内存').fill('1');await page.getByLabel('实例存储').fill('2');
  await page.getByRole('button',{name:'核对并确认 ↗'}).click();
  await page.getByRole('button',{name:'确认购买'}).click();
  await page.waitForURL('**/student/instances');
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM rental_instances WHERE user_id=$1 AND source_image_id=$2',[student.id,saved.id])).rows[0].n,1);
  await pool.query('UPDATE image_accounts SET frozen_at=clock_timestamp() WHERE user_id=$1',[student.id]);
  await page.goto(origin+'/student/images');await page.getByRole('button',{name:'个人镜像'}).click();await page.getByText('已冻结 · 只读').waitFor();
  const refill=await adminPage.evaluate(async userId=>{const me=await(await fetch('/api/v1/auth/me')).json();const response=await fetch('/api/v1/admin/wallet/grants',{method:'POST',headers:{Origin:globalThis.location.origin,'X-CSRF-Token':me.csrfToken,'Content-Type':'application/json','Idempotency-Key':globalThis.crypto.randomUUID()},body:JSON.stringify({targetUserId:userId,amountMinor:'100',reason:'镜像恢复浏览器验收'})});return response.status},student.id);
  assert.equal(refill,201);
  await page.getByText('计费中 · 正式入口未开放').waitFor({timeout:15000});
 }finally{await page.close();await adminPage.close()}
});

test('正式入口调额、超额、确认删除、重新保存与使用',{timeout:120000},async()=>{
 await vite.close();process.env.VITE_INTERNAL_IMAGES='false';process.env.ENABLE_INTERNAL_IMAGES='false';process.env.VITE_INTERNAL_RENTAL='false';process.env.ENABLE_INTERNAL_RENTAL='false';process.env.VITE_PUBLIC_IMAGES='true';process.env.ENABLE_PUBLIC_IMAGES='true';process.env.VITE_PUBLIC_IMAGE_RENTAL='true';process.env.ENABLE_PUBLIC_IMAGE_RENTAL='true';
 vite=await createViteServer({configFile:false,root:resolve('apps/web'),plugins:[(await import('@vitejs/plugin-react')).default()],server:{host:'127.0.0.1',port:webPort,strictPort:true,proxy:{'/api':`http://127.0.0.1:${apiPort}`}},logLevel:'error'});await vite.listen();
 const administrator=await seed('admin'),adminPage=await browser.newPage({viewport:{width:1280,height:800}}),page=await browser.newPage({viewport:{width:1280,height:800}});
 try{
  await login(adminPage,administrator);await adminPage.goto(origin+'/admin/templates');
  const accountRow=adminPage.locator('tr').filter({hasText:student.email});await accountRow.waitFor();
  await accountRow.getByRole('button',{name:'调整额度 ↗'}).click();await adminPage.getByLabel('新额度（GiB）').fill('0');await adminPage.getByLabel('调整原因').fill('正式入口超额验收');await adminPage.getByRole('button',{name:'确认调整'}).click();
  await accountRow.getByText(/超额 .* GiB/).waitFor();
  await adminPage.screenshot({path:resolve(evidence,'react-admin-overquota-light-1280x800.png'),animations:'disabled'});
  await login(page);await page.goto(origin+'/student/images');await page.getByRole('button',{name:'个人镜像'}).click();
  await page.getByText(/当前超额 .* GiB/).waitFor();
  for(const theme of ['light','dark']){await page.evaluate(value=>{globalThis.document.documentElement.dataset.theme=value},theme);await page.screenshot({path:resolve(evidence,`react-student-overquota-${theme}-1280x800.png`),animations:'disabled'})}
  const imageRow=page.locator('.v3-library-row').filter({hasText:'浏览器验收快照'});await imageRow.getByRole('button',{name:'删除'}).click();
  await page.getByRole('heading',{name:'删除个人镜像'}).waitFor();await page.getByText(/已由此镜像创建的实例不受影响/).waitFor();
  await page.getByRole('button',{name:'取消'}).click();await imageRow.waitFor();
  await imageRow.getByRole('button',{name:'删除'}).click();await page.getByRole('button',{name:'确认删除'}).click();
  await page.getByText(/浏览器验收快照 已删除/).waitFor();await imageRow.waitFor({state:'detached'});
  const existing=(await pool.query("SELECT id FROM rental_instances WHERE user_id=$1 AND source_image_id=(SELECT id FROM private_images WHERE user_id=$1 AND name='浏览器验收快照' LIMIT 1)",[student.id])).rows[0];assert.ok(existing);
  await page.goto(origin+'/student/instances/'+existing.id);await page.getByText(/创建来源 个人镜像 浏览器验收快照/).waitFor();
  await adminPage.goto(origin+'/admin/templates');await adminPage.locator('tr').filter({hasText:student.email}).getByRole('button',{name:'调整额度 ↗'}).click();
  await adminPage.getByLabel('新额度（GiB）').fill('500');await adminPage.getByLabel('调整原因').fill('正式入口恢复额度验收');await adminPage.getByRole('button',{name:'确认调整'}).click();
  await adminPage.locator('tr').filter({hasText:student.email}).getByText('额度内').waitFor();
  const source=(await pool.query("SELECT id FROM rental_instances WHERE user_id=$1 AND source_image_id IS NULL ORDER BY created_at DESC LIMIT 1",[student.id])).rows[0];assert.ok(source);
  await page.goto(origin+'/student/instances/'+source.id);await page.getByRole('region',{name:'保存个人镜像'}).waitFor();
  await page.getByLabel('镜像名称').fill('正式入口快照');await page.getByRole('button',{name:'确认保存镜像'}).click();await page.getByText(/正式入口快照 已保存/).waitFor();
  const saved=(await pool.query("SELECT id FROM private_images WHERE user_id=$1 AND name='正式入口快照' AND deleted_at IS NULL",[student.id])).rows[0];assert.ok(saved);
  await page.goto(origin+'/student/images');await page.getByRole('button',{name:'个人镜像'}).click();await page.locator('.v3-library-row').filter({hasText:'正式入口快照'}).getByRole('button',{name:'使用镜像 ↗'}).click();
  await page.goto(origin+'/student/market/s03/configure');await page.getByLabel('本人镜像来源').waitFor();assert.equal(await page.getByLabel('本人镜像来源').inputValue(),saved.id);
  await page.getByRole('button',{name:/独立无卡/}).first().click();await page.getByLabel('CPU',{exact:true}).fill('1');await page.getByLabel('内存').fill('1');await page.getByLabel('实例存储').fill('2');
  await page.getByRole('button',{name:'核对并确认 ↗'}).click();await page.getByRole('button',{name:'确认购买'}).click();await page.waitForURL('**/student/instances');
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM rental_instances WHERE user_id=$1 AND source_image_id=$2',[student.id,saved.id])).rows[0].n,1);
  await page.screenshot({path:resolve(evidence,'react-formal-purchased-light-1280x800.png'),animations:'disabled'});
 }finally{await page.close();await adminPage.close()}
});
