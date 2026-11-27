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
const databaseUrl=process.env.TEST_DATABASE_URL;
if (!databaseUrl) throw new Error('配额浏览器测试要求独立 PostgreSQL 18 TEST_DATABASE_URL');
const prototype=resolve('_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console-visual-v4.html');
const evidenceRoot=resolve('_bmad-output/implementation-artifacts/visual-evidence');
const password='TestPassword-2026!';
let pool,maintenance,app,vite,browser,origin,student,admin,name,role;
async function freePort(){return new Promise((resolvePort,reject)=>{const socket=createServer();socket.once('error',reject);socket.listen(0,'127.0.0.1',()=>{const address=socket.address();socket.close(e=>e?reject(e):resolvePort(address.port));});});}
async function seed(kind){const id=randomUUID(),email=`quota.browser.${randomBytes(4).toString('hex')}@example.test`,salt=randomBytes(32);
  const encoded=await new Promise((resolveHash,reject)=>scryptCallback(password,salt,64,{N:16384,r:8,p:1,maxmem:64*1024*1024},(e,d)=>e?reject(e):resolveHash(d)));
  await pool.query('INSERT INTO auth_users(id,email,password_hash) VALUES($1,$2,$3)',[id,email,`scrypt$16384$8$1$${salt.toString('base64')}$${encoded.toString('base64')}`]);
  await pool.query('INSERT INTO auth_user_roles(user_id,role) VALUES($1,$2)',[id,kind]);return {id,email};}
async function login(page,user){await page.goto(`${origin}/login`);await page.getByLabel('电子邮箱').fill(user.email);await page.getByLabel('密码').fill(password);await page.getByRole('button',{name:'登录',exact:true}).click();await page.getByRole('heading',{name:user===student?'学生工作区':'管理员工作区'}).waitFor();}
before(async()=>{
  const input=new URL(databaseUrl);assert.match(input.pathname,/^\/[a-z0-9_]+_test$/);name=`gridline_quota_browser_${randomBytes(5).toString('hex')}_test`;
  const url=new URL(databaseUrl);url.pathname='/postgres';maintenance=new pg.Client({connectionString:url.toString()});await maintenance.connect();await maintenance.query(`CREATE DATABASE ${name}`);
  input.pathname=`/${name}`;pool=new pg.Pool({connectionString:input.toString()});execFileSync(process.execPath,['scripts/migrate.mjs'],{env:{...process.env,MIGRATION_DATABASE_URL:input.toString()}});
  role=`gridline_quota_browser_${randomBytes(5).toString('hex')}`;const secret=randomBytes(32).toString('hex');await pool.query(`CREATE ROLE ${role} LOGIN PASSWORD '${secret}'`);await pool.query(`GRANT gridline_runtime TO ${role}`);
  input.username=role;input.password=secret;process.env.DATABASE_URL=input.toString();
  const webPort=await freePort(),apiPort=await freePort();origin=`http://127.0.0.1:${webPort}`;process.env.APP_ORIGIN=origin;process.env.SESSION_SECRET=`quota-browser-${randomBytes(32).toString('hex')}`;
  student=await seed('student');admin=await seed('admin');const {start}=await import('../apps/api/dist/main.js');app=await start(apiPort);
  vite=await createViteServer({configFile:false,root:resolve('apps/web'),plugins:[(await import('@vitejs/plugin-react')).default()],server:{host:'127.0.0.1',port:webPort,strictPort:true,proxy:{'/api':`http://127.0.0.1:${apiPort}`}},logLevel:'error'});await vite.listen();
  browser=await chromium.launch(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH,headless:true}:{channel:'chrome',headless:true});
  await mkdir(resolve(evidenceRoot,'story-2-1'),{recursive:true});await mkdir(resolve(evidenceRoot,'story-2-2'),{recursive:true});
  await mkdir(resolve(evidenceRoot,'story-2-3'),{recursive:true});
});
after(async()=>{await browser?.close();await vite?.close();await app?.close();await pool?.end();if(maintenance){if(name)await maintenance.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);if(role)await maintenance.query(`DROP ROLE IF EXISTS ${role}`);await maintenance.end();}});
test('学生申请、撤回与管理员审批；V4 浅深及窄屏对照',async()=>{
  const context=await browser.newContext({viewport:{width:1280,height:800},locale:'zh-CN',colorScheme:'light'}),page=await context.newPage(),proto=await context.newPage();
  await login(page,student);await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'配额管理'}).click();await page.getByRole('heading',{name:'配额管理'}).waitFor();
  await page.getByText('当前无有效增额').waitFor();
  await proto.goto(pathToFileURL(prototype).toString());await proto.locator('[data-go="quota"]').first().click();
  for(const [width,theme] of [[1280,'light'],[1280,'dark'],[655,'light']]) {
    await page.setViewportSize({width,height:800});await proto.setViewportSize({width,height:800});
    if(await page.locator('html').getAttribute('data-theme')!==theme)await page.getByRole('button',{name:'切换浅色或深色主题'}).click();
    if(await proto.locator('html').getAttribute('data-theme')!==theme)await proto.locator('.topbar [data-action="theme"]').click();
    await page.screenshot({path:resolve(evidenceRoot,'story-2-1',`react-${theme}-${width}.png`),animations:'disabled'});
    await proto.screenshot({path:resolve(evidenceRoot,'story-2-1',`v4-${theme}-${width}.png`),animations:'disabled'});
  }
  await page.getByRole('button',{name:/申请临时增额/}).click();await page.getByLabel('申请额外 GPU 张数').fill('2');await page.getByLabel('申请理由').fill('实验阶段临时使用');
  await page.screenshot({path:resolve(evidenceRoot,'story-2-1','react-apply-modal-655.png'),animations:'disabled'});
  await page.getByRole('button',{name:'提交申请'}).click();await page.getByText('待审',{exact:true}).waitFor();
  assert.equal(await page.locator('.stat-grid .metric').nth(1).textContent(),'+0 张');
  const adminPage=await browser.newPage({viewport:{width:1280,height:800},locale:'zh-CN'});await login(adminPage,admin);
  await adminPage.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'配额审批'}).click();await adminPage.getByRole('heading',{name:'配额审批'}).waitFor();
  await adminPage.getByRole('button',{name:'处理申请'}).waitFor();
  const adminProto=await browser.newPage({viewport:{width:1280,height:800},locale:'zh-CN'});await adminProto.goto(pathToFileURL(prototype).toString());
  await adminProto.locator('[data-action="role"]').click();await adminProto.locator('[data-go="approvals"]').first().click();
  // V4 代表性待审状态。
  await adminProto.locator('[data-action="role"]').click();await adminProto.locator('[data-go="quota"]').first().click();await adminProto.locator('[data-action="quota-apply"]').click();await adminProto.locator('[data-action="quota-confirm"]').click();await adminProto.locator('[data-action="role"]').click();await adminProto.locator('[data-go="approvals"]').first().click();
  for(const [width,theme] of [[1280,'light'],[1280,'dark'],[655,'light']]) {
    await adminPage.setViewportSize({width,height:800});await adminProto.setViewportSize({width,height:800});
    if(await adminPage.locator('html').getAttribute('data-theme')!==theme)await adminPage.getByRole('button',{name:'切换浅色或深色主题'}).click();
    if(await adminProto.locator('html').getAttribute('data-theme')!==theme)await adminProto.locator('.topbar [data-action="theme"]').click();
    await adminPage.screenshot({path:resolve(evidenceRoot,'story-2-2',`react-${theme}-${width}.png`),animations:'disabled'});
    await adminProto.screenshot({path:resolve(evidenceRoot,'story-2-2',`v4-${theme}-${width}.png`),animations:'disabled'});
  }
  await adminPage.getByRole('button',{name:'处理申请'}).click();await adminPage.getByLabel('审批理由').fill('符合临时使用政策');
  await adminPage.getByRole('button',{name:'批准'}).click();await adminPage.getByText(/新增额立即生效/).waitFor();
  await page.reload();await page.getByRole('heading',{name:'配额管理'}).waitFor();await page.getByText('已批准').waitFor();
  assert.match(await page.locator('.stat-grid').textContent(),/最新有效增额\+2/);
  await page.getByText('审批理由：符合临时使用政策').waitFor();
  await page.getByText(/^截止：/).waitFor();
  await page.getByRole('button',{name:/申请临时增额/}).click();
  assert.equal(await page.getByLabel('申请理由').inputValue(),'');
  await page.getByLabel('申请理由').fill('临时输入');await page.getByRole('button',{name:'取消'}).click();
  await page.getByRole('button',{name:/申请临时增额/}).click();
  assert.equal(await page.getByLabel('申请理由').inputValue(),'');
  await page.getByRole('button',{name:'取消'}).click();
  await page.setViewportSize({width:1280,height:800});
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'算力市场'}).click();
  await page.locator('.market-own').getByText(/有效增额 \+2 张.*当前可新增 4 张.*截止/).waitFor();
  const mine=await page.evaluate(async()=>await (await fetch('/api/v1/student/market/me')).json());
  assert.equal(mine.extraGpuLimit,2);assert.equal(mine.availableGpu,4);assert.ok(mine.quotaExpiresAt);
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'配额管理'}).click();
  await page.getByText('已批准').waitFor();
  // 2.3 的当前业务状态：既有权益超过降额后的额度，页面提示限制新购。
  await pool.query('INSERT INTO student_gpu_usage(user_id,occupied_gpu) VALUES($1,5)',[student.id]);
  await page.setViewportSize({width:1280,height:800});await proto.setViewportSize({width:1280,height:800});
  await page.reload();await page.getByText(/当前已占超过现行额度/).waitFor();
  await page.screenshot({path:resolve(evidenceRoot,'story-2-3','react-over-limit-light-1280.png'),animations:'disabled'});
  await proto.screenshot({path:resolve(evidenceRoot,'story-2-3','v4-over-limit-light-1280.png'),animations:'disabled'});
  const approved=(await pool.query("SELECT request_id FROM quota_grants WHERE user_id=$1 AND replaced_at IS NULL",[student.id])).rows[0].request_id;
  await pool.query("UPDATE quota_grants SET expires_at=clock_timestamp()+interval '3 seconds' WHERE request_id=$1",[approved]);
  await page.reload();await page.getByText('已批准').waitFor();
  await page.getByText('已到期').waitFor({timeout:6000});
  assert.match(await page.locator('.stat-grid').textContent(),/最新有效增额\+0/);
  await pool.query(`INSERT INTO quota_requests(user_id,extra_gpu,reason,status,created_at,decided_at,decided_by,decision_reason)
    SELECT $1,1,'历史','rejected',clock_timestamp()-n*interval '1 second',clock_timestamp(),$2,'测试驳回'
    FROM generate_series(1,105) n`,[student.id,admin.id]);
  await pool.query("INSERT INTO quota_requests(user_id,extra_gpu,reason,status,created_at) VALUES($1,1,'最旧待审','pending',clock_timestamp()-interval '1 year')",[student.id]);
  await page.reload();await page.getByText('最旧待审').waitFor();
  assert.ok(await page.locator('tbody tr').count()>100);
  await adminPage.reload();await adminPage.getByText('最旧待审').waitFor();
  await context.close();await adminPage.close();await adminProto.close();
});
