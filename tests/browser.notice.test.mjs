import { before,after,test } from 'node:test';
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
if(!source)throw new Error('保留清理浏览器测试要求隔离 PostgreSQL 18 TEST_DATABASE_URL');
const input=new URL(source);assert.match(input.pathname,/^\/[a-z0-9_]+_test$/);
const prototype=resolve('_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console-visual-v4.html');
const evidence=resolve('_bmad-output/implementation-artifacts/visual-evidence/story-8-2');
const password='SyntheticRetentionTest-2026!';
let maintenance,pool,app,vite,browser,origin,dbName,role,user,admin,fixture;
async function freePort(){return new Promise((ok,reject)=>{const socket=createServer();socket.once('error',reject);
 socket.listen(0,'127.0.0.1',()=>{const {port}=socket.address();socket.close(e=>e?reject(e):ok(port))})})}
async function seed(kind='student'){const id=randomUUID(),email=`retention.${randomBytes(6).toString('hex')}@example.test`,salt=randomBytes(32);
 const digest=await new Promise((ok,reject)=>scryptCallback(password,salt,64,{N:16384,r:8,p:1,maxmem:64*1024*1024},(e,d)=>e?reject(e):ok(d)));
 await pool.query('INSERT INTO auth_users(id,email,password_hash) VALUES($1,$2,$3)',[id,email,`scrypt$16384$8$1$${salt.toString('base64')}$${digest.toString('base64')}`]);
 await pool.query('INSERT INTO auth_user_roles(user_id,role) VALUES($1,$2)',[id,kind]);
 await pool.query('INSERT INTO wallet_accounts(user_id) VALUES($1)',[id]);return{id,email}}
async function retained(){const instanceId=randomUUID(),rentalId=randomUUID();const start=new Date(Date.now()-2*86400000);
 const template=(await pool.query('SELECT id FROM rental_template_versions LIMIT 1')).rows[0].id;
 const price=(await pool.query("SELECT id FROM catalog_price_versions WHERE server_id='s03' LIMIT 1")).rows[0].id;
 const client=await pool.connect();try{await client.query('BEGIN');
  await client.query(`INSERT INTO rental_instances(id,user_id,server_id,template_version_id,run_state,data_state,retained_until,created_at)
   VALUES($1,$2,'s03',$3,'stopped','retained',clock_timestamp()+interval '70 hours',$4)`,[instanceId,user.id,template,start]);
  await client.query(`INSERT INTO hourly_rentals(id,instance_id,user_id,server_id,initial_price_version_id,gpu,cpu,memory_gib,storage_gib,
   status,starts_at,paid_through,accounted_through,ended_at)
   VALUES($1,$2,$3,'s03',$4,1,1,1,2,'ended',$5,$5::timestamptz+interval '1 day',
    $5::timestamptz+interval '1 day',$5::timestamptz+interval '1 day')`,[rentalId,instanceId,user.id,price,start]);
  await client.query("INSERT INTO rental_allocations(rental_id,instance_id,server_id,gpu,cpu,memory_gib,storage_gib,active) VALUES($1,$2,'s03',1,1,1,2,false)",[rentalId,instanceId]);
  await client.query('INSERT INTO rental_reservations(rental_id,user_id,amount_minor,updated_at) VALUES($1,$2,0,clock_timestamp())',[rentalId,user.id]);
  await client.query("UPDATE server_capacity SET storage_gib_occupied=storage_gib_occupied+2 WHERE id='s03'");
  await client.query('COMMIT');
 }catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}
 return {instanceId,rentalId}}
async function pair(page,proto,name,theme){await page.setViewportSize({width:1280,height:800});await proto.setViewportSize({width:1280,height:800});
 await page.evaluate(theme=>{globalThis.document.documentElement.dataset.theme=theme},theme);
 await proto.evaluate(theme=>{globalThis.document.documentElement.dataset.theme=theme},theme);
 await page.screenshot({path:resolve(evidence,`react-${name}-${theme}-1280x800.png`),animations:'disabled'});
 await proto.screenshot({path:resolve(evidence,`v4-${name}-${theme}-1280x800.png`),animations:'disabled'});}
before(async()=>{dbName=`gridline_notice_browser_${randomBytes(6).toString('hex')}_test`;
 const url=new URL(source);url.pathname='/postgres';maintenance=new pg.Client({connectionString:url.href});await maintenance.connect();await maintenance.query(`CREATE DATABASE ${dbName}`);
 input.pathname=`/${dbName}`;pool=new pg.Pool({connectionString:input.href});
 execFileSync(process.execPath,['scripts/migrate.mjs'],{env:{...process.env,MIGRATION_DATABASE_URL:input.href}});
 role=`gridline_notice_browser_${randomBytes(5).toString('hex')}`;const secret=randomBytes(32).toString('hex');
 await pool.query(`CREATE ROLE ${role} LOGIN PASSWORD '${secret}'`);await pool.query(`GRANT gridline_runtime TO ${role}`);
 input.username=role;input.password=secret;process.env.DATABASE_URL=input.href;process.env.ENABLE_INTERNAL_RENTAL='true';process.env.VITE_INTERNAL_RENTAL='true';
 const webPort=await freePort(),apiPort=await freePort();origin=`http://127.0.0.1:${webPort}`;process.env.APP_ORIGIN=origin;process.env.SESSION_SECRET=randomBytes(48).toString('hex');
 user=await seed();admin=await seed('admin');fixture=await retained();await pool.query('SELECT retention_scan(100)');
 await deliver();
 const {start}=await import('../apps/api/dist/main.js');app=await start(apiPort);
 vite=await createViteServer({configFile:false,root:resolve('apps/web'),plugins:[(await import('@vitejs/plugin-react')).default()],
  server:{host:'127.0.0.1',port:webPort,strictPort:true,proxy:{'/api':`http://127.0.0.1:${apiPort}`}},logLevel:'error'});await vite.listen();
 browser=await chromium.launch(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH,headless:true}:{channel:'chrome',headless:true});
 await mkdir(evidence,{recursive:true});
});
after(async()=>{await browser?.close();await vite?.close();await app?.close();await pool?.end();
 if(maintenance){if(dbName)await maintenance.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);if(role)await maintenance.query(`DROP ROLE IF EXISTS ${role}`);await maintenance.end()}});

async function deliver() {
 const claims=(await pool.query('SELECT * FROM notice_claim(100)')).rows;
 for(const row of claims) await pool.query('SELECT notice_finish($1,$2,true,NULL)',[row.event_id,row.attempt]);
}
async function login(page,account) {
 await page.goto(origin+'/login');
 await page.getByLabel('电子邮箱').fill(account.email);
 await page.getByLabel('密码').fill(password);
 await page.getByRole('button',{name:'登录',exact:true}).click();
 await page.getByRole('button',{name:'退出登录',exact:true}).waitFor();
}

test('student inbox preserves exact times, read state and retained-instance deep link',{timeout:90000},async()=>{
 const context=await browser.newContext({viewport:{width:1280,height:800},locale:'zh-CN',timezoneId:'America/Los_Angeles'});
 const page=await context.newPage(),proto=await context.newPage();
 try {
  await login(page,user);await page.goto(origin+'/student/notifications');
  const row=page.locator('.price-notice-row').filter({hasText:fixture.instanceId});
  await row.locator('.tiny').getByText('72 小时提醒',{exact:false}).waitFor();
  const sidebar=page.getByRole('complementary').getByRole('button',{name:'通知中心',exact:true});
  const unread=sidebar.locator('.notice-unread');
  await unread.getByText('1',{exact:true}).waitFor();
  const deadline=(await pool.query('SELECT retained_until FROM rental_instances WHERE id=$1',[fixture.instanceId])).rows[0].retained_until;
  const display=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(deadline);
  assert.ok((await row.innerText()).includes(display));
  await proto.goto(pathToFileURL(prototype).href);await proto.locator('[data-go="notifications"]').first().click();
  await pair(page,proto,'student-notifications','light');await pair(page,proto,'student-notifications','dark');
  await row.getByRole('button',{name:'标记已读',exact:true}).click();
  await unread.waitFor({state:'hidden'});
  await row.getByText('已读',{exact:false}).waitFor();await page.reload();
  await row.getByRole('button',{name:'查看并操作',exact:false}).waitFor();
  assert.equal(await row.getByRole('button',{name:'标记已读',exact:true}).count(),0);
  await row.getByRole('button',{name:'查看并操作',exact:false}).click();
  await page.getByRole('button',{name:'删除保留数据',exact:true}).waitFor();
  assert.equal(new URL(page.url()).pathname,`/student/instances/${fixture.instanceId}`);
 } finally {await context.close()}
});

test('expired reminder rechecks action; rental notice opens its instance; foreign deep link is denied',{timeout:90000},async()=>{
 const target=await retained();
 await pool.query('SELECT retention_scan(100)');
 await pool.query("INSERT INTO rental_audit(rental_id,event,occurred_at,detail) VALUES($1,'settle',clock_timestamp(),'{}')",[target.rentalId]);
 await deliver();
 const context=await browser.newContext();const page=await context.newPage();
 try {
  await login(page,user);await page.goto(origin+'/student/notifications');
  const row=page.locator('.price-notice-row').filter({hasText:target.instanceId});
  await row.getByRole('button',{name:'查看并操作',exact:false}).waitFor();
  await pool.query('SELECT retention_delete($1,$2,$3,$4)',[user.id,target.instanceId,Buffer.alloc(32,3),Buffer.alloc(32,4)]);
  await row.getByRole('button',{name:'查看并操作',exact:false}).click();
  await page.getByText('数据已清理，不可恢复',{exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'删除保留数据',exact:true}).count(),0);
  await page.goto(origin+'/student/notifications');
  await page.locator('.price-notice-row').filter({hasText:target.rentalId}).getByRole('button',{name:'查看现况',exact:false}).click();
  await page.getByText('数据已清理，不可恢复',{exact:true}).waitFor();
  assert.equal(new URL(page.url()).pathname,`/student/instances/${target.instanceId}`);
  const noticeId=(await pool.query('SELECT i.id FROM notice_inbox i JOIN notice_events e ON e.id=i.event_id WHERE e.object_id=$1',[target.instanceId])).rows[0].id;
  const other=await seed();const otherContext=await browser.newContext();const foreign=await otherContext.newPage();
  try {
   await login(foreign,other);
   const status=await foreign.evaluate(async id=>(await fetch(`/api/v1/student/notification-center/${id}`)).status,noticeId);
   assert.equal(status,404);
   await foreign.goto(`${origin}/student/instances/${target.instanceId}`);
   await foreign.getByRole('alert').waitFor();
   assert.equal(await foreign.getByRole('button',{name:'删除保留数据',exact:true}).count(),0);
  } finally {await otherContext.close()}
 } finally {await context.close()}
});

test('failed inbox request can retry without losing its safe return route',{timeout:90000},async()=>{
 const context=await browser.newContext();const page=await context.newPage();
 try {
  await login(page,user);
  await page.route('**/api/v1/student/notification-center',route=>route.abort('failed'));
  await page.goto(origin+'/student/notifications');await page.getByRole('alert').waitFor();
  await page.unroute('**/api/v1/student/notification-center');
  await page.getByRole('button',{name:'重试',exact:true}).click();
  await page.locator('.price-notice-row').first().waitFor();
  assert.equal(await page.getByRole('alert').count(),0);
 } finally {await context.close()}
});

test('administrator sees authorized incident metadata and refreshes resolved status',{timeout:90000},async()=>{
 await pool.query("INSERT INTO monitor_alerts(rental_id,attempts,detail,phase) VALUES($1,1,'private synthetic diagnostic','sampling')",[fixture.rentalId]);
 await deliver();
 const context=await browser.newContext({viewport:{width:1280,height:800}});
 const page=await context.newPage(),proto=await context.newPage();
 try {
  await login(page,admin);await page.goto(origin+'/admin/notifications');
  const row=page.locator('.price-notice-row').filter({hasText:'模拟监测异常'});
  await row.getByText('待处理',{exact:true}).waitFor();
  assert.equal((await page.textContent('body')).includes('private synthetic diagnostic'),false);
  await proto.goto(pathToFileURL(prototype).href);
  await proto.locator('[data-action="role"]').click();
  await proto.locator('[data-go="notifications"]').first().click();
  await pair(page,proto,'admin-notifications','light');await pair(page,proto,'admin-notifications','dark');
  await pool.query('UPDATE monitor_alerts SET resolved_at=clock_timestamp() WHERE rental_id=$1',[fixture.rentalId]);
  await row.getByRole('button',{name:'刷新现况',exact:false}).click();
  await row.getByText('已解决',{exact:true}).waitFor();
  assert.equal(new URL(page.url()).pathname,'/admin/notifications');
  await page.route('**/api/v1/admin/notification-center/failures',route=>route.abort('failed'));
  await page.reload();await page.getByRole('alert').waitFor();
  await row.getByText('已解决',{exact:true}).waitFor();
 } finally {await context.close()}
});

test('load earlier notifications keeps old reminders reachable beyond the first 100 rows',{timeout:90000},async()=>{
 const owner=await seed();
 await pool.query("SELECT notice_enqueue($1,'student','price_change','server','s03','较早的重要提醒','历史测试',clock_timestamp(),clock_timestamp(),clock_timestamp(),'test','old')",[owner.id]);
 await deliver();
 await pool.query(`SELECT notice_enqueue($1,'student','price_change','server','s03','新的价格提醒','分页测试',
  clock_timestamp(),clock_timestamp()+n*interval '1 second',clock_timestamp(),'test',n::text)
  FROM generate_series(1,101) n`,[owner.id]);
 await deliver();await deliver();
 const context=await browser.newContext();const page=await context.newPage();
 try {
  await login(page,owner);await page.goto(origin+'/student/notifications');
  await page.getByRole('button',{name:'加载更早通知',exact:true}).waitFor();
  const sidebar=page.getByRole('complementary').getByRole('button',{name:'通知中心',exact:true});
  await sidebar.getByText('99+',{exact:true}).waitFor();
  assert.equal(await sidebar.getAttribute('aria-description'),'102 条未读通知');
  const wrongAudience=await page.evaluate(async()=> (await fetch('/api/v1/admin/notification-center/unread-count')).status);
  assert.equal(wrongAudience,403);
  assert.equal(await page.locator('.price-notice-row').count(),100);
  assert.equal(await page.getByText('较早的重要提醒',{exact:false}).count(),0);
  await page.getByRole('button',{name:'加载更早通知',exact:true}).click();
  await page.getByText('较早的重要提醒',{exact:false}).waitFor();
  assert.equal(await page.locator('.price-notice-row').count(),102);
  assert.equal(await page.getByRole('button',{name:'加载更早通知',exact:true}).count(),0);
  await page.locator('.price-notice-row').filter({hasText:'较早的重要提醒'}).getByRole('button',{name:'标记已读'}).click();
  await page.locator('.notice-nav[aria-description="101 条未读通知"]').waitFor();
 } finally {await context.close()}
});
