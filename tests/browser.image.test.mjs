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
const evidence=resolve('_bmad-output/implementation-artifacts/visual-evidence/story-7-2');
const password='ImageBrowserTest-2026!';
let maintenance,pool,app,vite,browser,origin,dbName,role,student;
async function freePort(){return new Promise((ok,reject)=>{const socket=createServer();socket.once('error',reject);socket.listen(0,'127.0.0.1',()=>{const {port}=socket.address();socket.close(error=>error?reject(error):ok(port))})})}
async function seed(){const id=randomUUID(),email=`image.browser.${randomBytes(4).toString('hex')}@example.test`,salt=randomBytes(32);
 const digest=await new Promise((ok,reject)=>scryptCallback(password,salt,64,{N:16384,r:8,p:1,maxmem:64*1024*1024},(error,value)=>error?reject(error):ok(value)));
 await pool.query('INSERT INTO auth_users(id,email,password_hash) VALUES($1,$2,$3)',[id,email,`scrypt$16384$8$1$${salt.toString('base64')}$${digest.toString('base64')}`]);
 await pool.query("INSERT INTO auth_user_roles(user_id,role) VALUES($1,'student')",[id]);return{id,email}}
async function login(page){await page.goto(origin+'/login');await page.getByLabel('电子邮箱').fill(student.email);await page.getByLabel('密码').fill(password);await page.getByRole('button',{name:'登录',exact:true}).click();await page.getByRole('heading',{name:'学生工作区'}).waitFor()}
before(async()=>{const url=new URL(source);assert.match(url.pathname,/^\/[a-z0-9_]+_test$/);dbName='gridline_image_browser_'+randomBytes(6).toString('hex')+'_test';
 const root=new URL(source);root.pathname='/postgres';maintenance=new pg.Client({connectionString:root.href});await maintenance.connect();await maintenance.query('CREATE DATABASE '+dbName);
 url.pathname='/'+dbName;pool=new pg.Pool({connectionString:url.href});execFileSync(process.execPath,['scripts/migrate.mjs'],{env:{...process.env,MIGRATION_DATABASE_URL:url.href}});
 role='gridline_image_browser_'+randomBytes(5).toString('hex');const secret=randomBytes(32).toString('hex');await pool.query(`CREATE ROLE ${role} LOGIN PASSWORD '${secret}'`);await pool.query(`GRANT gridline_runtime TO ${role}`);
 url.username=role;url.password=secret;process.env.DATABASE_URL=url.href;process.env.ENABLE_INTERNAL_RENTAL='true';process.env.ENABLE_INTERNAL_IMAGES='false';
 process.env.VITE_INTERNAL_RENTAL='true';const webPort=await freePort(),apiPort=await freePort();origin=`http://127.0.0.1:${webPort}`;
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
 }finally{await context.close();await proto.close()}
});
