import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { randomBytes, randomUUID, scrypt as scryptCallback } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { chromium } from 'playwright-core';
import { createServer as createViteServer } from 'vite';

const source=process.env.TEST_DATABASE_URL;
if(!source)throw new Error('模板浏览器验收需要隔离 PostgreSQL 18 TEST_DATABASE_URL');
const prototype=resolve('_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console-visual-v4.html');
const evidence=resolve('_bmad-output/implementation-artifacts/visual-evidence/story-7-1');
const password='TestPassword-2026!';
let maintenance,pool,app,vite,browser,origin,dbName,role,admin,student;
async function freePort(){return new Promise((ok,reject)=>{const socket=createServer();socket.once('error',reject);socket.listen(0,'127.0.0.1',()=>{const {port}=socket.address();socket.close(error=>error?reject(error):ok(port))})})}
async function seed(kind){const id=randomUUID(),email=`template.browser.${randomBytes(4).toString('hex')}@example.test`,salt=randomBytes(32);
 const digest=await new Promise((ok,reject)=>scryptCallback(password,salt,64,{N:16384,r:8,p:1,maxmem:64*1024*1024},(error,value)=>error?reject(error):ok(value)));
 await pool.query('INSERT INTO auth_users(id,email,password_hash) VALUES($1,$2,$3)',[id,email,`scrypt$16384$8$1$${salt.toString('base64')}$${digest.toString('base64')}`]);
 await pool.query('INSERT INTO auth_user_roles(user_id,role) VALUES($1,$2)',[id,kind]);return{id,email}}
async function login(page,account,heading){await page.goto(origin+'/login');await page.getByLabel('电子邮箱').fill(account.email);await page.getByLabel('密码').fill(password);await page.getByRole('button',{name:'登录',exact:true}).click();await page.getByRole('heading',{name:heading}).waitFor()}
async function pair(page,proto,name,theme){await page.setViewportSize({width:1280,height:800});await proto.setViewportSize({width:1280,height:800});
 await page.evaluate(value=>{globalThis.document.documentElement.dataset.theme=value},theme);await proto.evaluate(value=>{globalThis.document.documentElement.dataset.theme=value},theme);
 await page.screenshot({path:resolve(evidence,`react-${name}-${theme}-1280x800.png`),animations:'disabled'});
 await proto.screenshot({path:resolve(evidence,`v4-${name}-${theme}-1280x800.png`),animations:'disabled'})}
before(async()=>{const url=new URL(source);assert.match(url.pathname,/^\/[a-z0-9_]+_test$/);dbName='gridline_template_browser_'+randomBytes(6).toString('hex')+'_test';
 const root=new URL(source);root.pathname='/postgres';maintenance=new pg.Client({connectionString:root.href});await maintenance.connect();await maintenance.query('CREATE DATABASE '+dbName);
 url.pathname='/'+dbName;pool=new pg.Pool({connectionString:url.href});
 execFileSync(process.execPath,['scripts/migrate.mjs'],{env:{...process.env,MIGRATION_DATABASE_URL:url.href}});
 role='gridline_template_browser_'+randomBytes(5).toString('hex');const secret=randomBytes(32).toString('hex');
 await pool.query(`CREATE ROLE ${role} LOGIN PASSWORD '${secret}'`);await pool.query(`GRANT gridline_runtime TO ${role}`);
 url.username=role;url.password=secret;process.env.DATABASE_URL=url.href;process.env.ENABLE_INTERNAL_RENTAL='true';process.env.ENABLE_INTERNAL_DAILY_RENTAL='true';
 process.env.VITE_INTERNAL_RENTAL='true';process.env.VITE_INTERNAL_DAILY_RENTAL='true';const webPort=await freePort(),apiPort=await freePort();origin=`http://127.0.0.1:${webPort}`;
 process.env.APP_ORIGIN=origin;process.env.SESSION_SECRET=randomBytes(48).toString('hex');
 admin=await seed('admin');student=await seed('student');const {start}=await import('../apps/api/dist/main.js');app=await start(apiPort);
 vite=await createViteServer({configFile:false,root:resolve('apps/web'),plugins:[(await import('@vitejs/plugin-react')).default()],server:{host:'127.0.0.1',port:webPort,strictPort:true,proxy:{'/api':`http://127.0.0.1:${apiPort}`}},logLevel:'error'});await vite.listen();
 browser=await chromium.launch(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH,headless:true}:{channel:'chrome',headless:true});await mkdir(evidence,{recursive:true})});
after(async()=>{await browser?.close();await vite?.close();await app?.close();await pool?.end();if(maintenance){await maintenance.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);await maintenance.query(`DROP ROLE IF EXISTS ${role}`);await maintenance.end()}});

test('管理员发布、学生选择旧版本并在实例详情追溯，V4 浅深对照',{timeout:90000},async()=>{
 const adminContext=await browser.newContext({viewport:{width:1280,height:800},locale:'zh-CN'}),studentContext=await browser.newContext({viewport:{width:1280,height:800},locale:'zh-CN'});
 const ap=await adminContext.newPage(),sp=await studentContext.newPage(),adminProto=await browser.newPage(),studentProto=await browser.newPage();
 try{
  await login(ap,admin,'管理员工作区');await ap.goto(origin+'/admin/templates');await ap.getByRole('heading',{name:'预设环境模板。'}).waitFor();
  await adminProto.goto(pathToFileURL(prototype).href);await adminProto.locator('[data-action="role"]').click();await adminProto.locator('[data-go="templates"]').click();
  await ap.getByText('4–500 个字符，简述本次发布的原因。',{exact:true}).waitFor();
  const invalidInputs = [
    ['模板代码','CUDA_Base','模板代码'],
    ['模板代码','cuda-base','版本标题'],
    ['版本标题','CUDA Base 1','发布原因'],
  ];
  await ap.getByLabel('发布原因').fill('测试');
  for(const [label,value,invalid] of invalidInputs){
   await ap.getByLabel(label).fill(value);await ap.getByRole('button',{name:'发布版本'}).click();
   await ap.getByRole('alert').filter({hasText:`请检查${invalid}。`}).waitFor();
   assert.equal(await ap.getByLabel(invalid).getAttribute('aria-invalid'),'true');
  }
  await ap.getByLabel('模板代码').fill('cuda-base');await ap.getByLabel('版本标题').fill('CUDA Base 1');await ap.getByLabel('发布原因').fill('浏览器验收首版');await ap.getByRole('button',{name:'发布版本'}).click();
  await ap.getByText('CUDA Base 1 · cuda-base / v1').first().waitFor();
  await ap.getByLabel('版本标题').fill('CUDA Base 2');await ap.getByLabel('发布原因').fill('浏览器验收新版');await ap.getByRole('button',{name:'发布版本'}).click();
  await ap.getByText('CUDA Base 2 · cuda-base / v2').first().waitFor();
  for(const theme of ['light','dark'])await pair(ap,adminProto,'admin-templates',theme);
  const grant=await ap.evaluate(async id=>{const token=(await(await fetch('/api/v1/auth/me')).json()).csrfToken;const response=await fetch('/api/v1/admin/wallet/grants',{method:'POST',headers:{Origin:globalThis.location.origin,'X-CSRF-Token':token,'Content-Type':'application/json','Idempotency-Key':globalThis.crypto.randomUUID()},body:JSON.stringify({targetUserId:id,amountMinor:'1000000',reason:'模板浏览器验收'})});return response.status},student.id);assert.equal(grant,201);
  await login(sp,student,'学生工作区');
  await sp.goto(origin+'/student/market/s03/configure');await sp.getByLabel('预设环境模板版本').waitFor();
  const freshDefault=(await pool.query("SELECT id::text FROM rental_template_versions ORDER BY code,version DESC LIMIT 1")).rows[0].id;
  assert.equal(await sp.getByLabel('预设环境模板版本').inputValue(),freshDefault);
  await sp.goto(origin+'/student/images');await sp.getByRole('heading',{name:'镜像与运行环境。'}).waitFor();
  await studentProto.goto(pathToFileURL(prototype).href);await studentProto.locator('[data-go="images"]').first().click();await studentProto.locator('[data-action="image-tab"][data-id="templates"]').click();
  await sp.getByText('CUDA Base 1').waitFor();
  for(const theme of ['light','dark'])await pair(sp,studentProto,'student-templates',theme);
  await sp.locator('.v3-library-row').filter({hasText:'CUDA Base 1'}).getByRole('button',{name:'以此选配 ↗'}).click();
  await sp.goto(origin+'/student/market/s03/configure');await sp.getByLabel('预设环境模板版本').waitFor();
  const selected=await sp.getByLabel('预设环境模板版本').inputValue();
  assert.equal(selected,(await pool.query("SELECT id::text FROM rental_template_versions WHERE code='cuda-base' AND version=1")).rows[0].id);
  await sp.getByRole('button',{name:'核对并确认 ↗'}).waitFor();
  await studentProto.locator('[data-action="use-template"]').first().click();
  await studentProto.locator('[data-action="select-server"]').first().click();
  await studentProto.locator('#source').waitFor();
  for(const theme of ['light','dark'])await pair(sp,studentProto,'student-config',theme);
  await sp.locator('.v3-flow-step').nth(2).scrollIntoViewIfNeeded();
  await studentProto.locator('#source').scrollIntoViewIfNeeded();
  for(const theme of ['light','dark'])await pair(sp,studentProto,'config-template',theme);
  await sp.getByRole('button',{name:'核对并确认 ↗'}).click();await sp.getByRole('alertdialog',{name:'确认即时购买'}).getByText('CUDA Base 1',{exact:false}).waitFor();
  await sp.getByRole('alertdialog').getByRole('button',{name:'确认购买'}).click();await sp.getByRole('heading',{name:'我的实例。'}).waitFor();
  await sp.getByRole('button',{name:'详情 ↗'}).first().click();await sp.getByText('创建来源 CUDA Base 1 · cuda-base / v1',{exact:false}).waitFor();
  assert.equal((await pool.query("SELECT t.version FROM rental_instances i JOIN rental_template_versions t ON t.id=i.template_version_id WHERE i.user_id=$1",[student.id])).rows[0].version,1);
  await studentProto.locator('[data-go="instances"]').first().click();await studentProto.locator('[data-action="detail"]').first().click();
  for(const theme of ['light','dark'])await pair(sp,studentProto,'instance-source',theme);
 }finally{await adminContext.close();await studentContext.close();await adminProto.close();await studentProto.close()}
});

test('模板列表失败显示重试，空列表阻止购买',{timeout:30000},async()=>{
 const context=await browser.newContext({viewport:{width:1280,height:800}}),page=await context.newPage();
 try{await login(page,student,'学生工作区');await page.route('**/api/v1/student/templates',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({message:'模板暂不可用'})}));
  await page.goto(origin+'/student/market/s03/configure');await page.getByText('模板暂不可用').waitFor();assert.equal(await page.getByRole('button',{name:'核对并确认 ↗'}).isDisabled(),true);
  await page.unroute('**/api/v1/student/templates');await page.getByRole('button',{name:'重新尝试'}).click();await page.getByLabel('预设环境模板版本').waitFor();
  await page.route('**/api/v1/student/templates',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({templates:[]})}));
  await page.reload();await page.getByText('暂无可用模板',{exact:false}).waitFor();assert.equal(await page.getByRole('button',{name:'核对并确认 ↗'}).isDisabled(),true);
  await page.goto(origin+'/student/images');await page.getByRole('button',{name:'重试读取'}).waitFor();
  await page.route('**/api/v1/student/templates',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({templates:[null]})}));
  await page.getByRole('button',{name:'重试读取'}).click();await page.getByText('模板响应无效，请重试').waitFor();
 }finally{await context.close()}
});
