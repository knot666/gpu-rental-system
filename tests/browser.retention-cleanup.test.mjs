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
const evidence=resolve('_bmad-output/implementation-artifacts/visual-evidence/story-6-3');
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
before(async()=>{dbName=`gridline_retention_browser_${randomBytes(6).toString('hex')}_test`;
 const url=new URL(source);url.pathname='/postgres';maintenance=new pg.Client({connectionString:url.href});await maintenance.connect();await maintenance.query(`CREATE DATABASE ${dbName}`);
 input.pathname=`/${dbName}`;pool=new pg.Pool({connectionString:input.href});
 execFileSync(process.execPath,['scripts/migrate.mjs'],{env:{...process.env,MIGRATION_DATABASE_URL:input.href}});
 role=`gridline_retention_browser_${randomBytes(5).toString('hex')}`;const secret=randomBytes(32).toString('hex');
 await pool.query(`CREATE ROLE ${role} LOGIN PASSWORD '${secret}'`);await pool.query(`GRANT gridline_runtime TO ${role}`);
 input.username=role;input.password=secret;process.env.DATABASE_URL=input.href;process.env.ENABLE_INTERNAL_RENTAL='true';process.env.VITE_INTERNAL_RENTAL='true';
 const webPort=await freePort(),apiPort=await freePort();origin=`http://127.0.0.1:${webPort}`;process.env.APP_ORIGIN=origin;process.env.SESSION_SECRET=randomBytes(48).toString('hex');
 user=await seed();admin=await seed('admin');fixture=await retained();await pool.query('SELECT retention_scan(100)');
 const notice=(await pool.query('SELECT * FROM retention_claim_notices(100)')).rows[0];
 await pool.query('SELECT retention_finish_notice($1,$2,true,NULL)',[notice.notice_id,notice.attempt]);
 await deliverUnified();
 const {start}=await import('../apps/api/dist/main.js');app=await start(apiPort);
 vite=await createViteServer({configFile:false,root:resolve('apps/web'),plugins:[(await import('@vitejs/plugin-react')).default()],
  server:{host:'127.0.0.1',port:webPort,strictPort:true,proxy:{'/api':`http://127.0.0.1:${apiPort}`}},logLevel:'error'});await vite.listen();
 browser=await chromium.launch(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH,headless:true}:{channel:'chrome',headless:true});
 await mkdir(evidence,{recursive:true});
});
after(async()=>{await browser?.close();await vite?.close();await app?.close();await pool?.end();
 if(maintenance){if(dbName)await maintenance.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);if(role)await maintenance.query(`DROP ROLE IF EXISTS ${role}`);await maintenance.end()}});

async function deliverUnified() {
 const claims=(await pool.query('SELECT * FROM notice_claim(100)')).rows;
 for(const row of claims) await pool.query('SELECT notice_finish($1,$2,true,NULL)',[row.event_id,row.attempt]);
}

test('reminder opens the retained instance; cancel leaves it, confirm cleans it',{timeout:90000},async()=>{
 const context=await browser.newContext({viewport:{width:1280,height:800},locale:'zh-CN',timezoneId:'America/Los_Angeles'});
 const page=await context.newPage(),proto=await context.newPage();
 try{
  await page.goto(origin+'/login');await page.getByLabel('电子邮箱').fill(user.email);await page.getByLabel('密码').fill(password);
  await page.getByRole('button',{name:'登录',exact:true}).click();
  await page.getByRole('heading',{name:'学生工作区'}).waitFor();
  await page.goto(origin+'/student/notifications');await page.getByText('72 小时提醒').first().waitFor();
  await proto.goto(pathToFileURL(prototype).href);await proto.locator('[data-go="notifications"]').first().click();
  await pair(page,proto,'notifications','light');await pair(page,proto,'notifications','dark');
  await page.getByRole('button',{name:'查看并操作'}).click();
  await page.getByRole('button',{name:'删除保留数据'}).waitFor();
  assert.ok((await page.getByRole('button',{name:'删除保留数据'}).boundingBox()).y<800);
  await proto.locator('[data-go="instances"]').first().click();
  await proto.locator('[data-action="detail"][data-id="i-2318"]').first().click();
  await pair(page,proto,'instance','light');await pair(page,proto,'instance','dark');
  await page.getByRole('button',{name:'删除保留数据'}).click();
  await page.getByRole('alertdialog',{name:'删除保留中的实例数据'}).waitFor();
  await page.getByRole('button',{name:'取消'}).click();
  assert.equal((await pool.query('SELECT data_state FROM rental_instances WHERE id=$1',[fixture.instanceId])).rows[0].data_state,'retained');
  await page.getByRole('button',{name:'删除保留数据'}).click();await page.getByRole('button',{name:'确认删除'}).click();
  await page.getByText('数据已清理，不可恢复',{exact:true}).waitFor();
  await page.locator('.v3-detail-bottom').getByText('数据已清理，不可恢复').waitFor();
  await page.locator('.v3-mini-metrics').getByText('0 GiB').waitFor();
  await page.getByText('存储已释放',{exact:true}).waitFor();
  assert.equal(await page.locator('.v3-mini-metrics .v3-mini-bar i').last().getAttribute('style'),'width: 0%;');
  await page.getByLabel('结束结果清单').getByText('数据已清理，不可恢复',{exact:false}).waitFor();
  assert.equal((await pool.query('SELECT data_state FROM rental_instances WHERE id=$1',[fixture.instanceId])).rows[0].data_state,'cleaned');
 }finally{await context.close()}
});

test('lost delete response is recovered with the original key after refresh',{timeout:90000},async()=>{
 const target=await retained();
 const context=await browser.newContext({viewport:{width:1280,height:800},locale:'zh-CN',timezoneId:'America/Los_Angeles'});
 const page=await context.newPage();let posts=0;
 try{
  await page.goto(origin+'/login');await page.getByLabel('电子邮箱').fill(user.email);await page.getByLabel('密码').fill(password);
  await page.getByRole('button',{name:'登录',exact:true}).click();
  await page.getByRole('heading',{name:'学生工作区'}).waitFor();
  await page.goto(`${origin}/student/instances/${target.instanceId}`);
  await page.getByRole('button',{name:'删除保留数据'}).waitFor();
  await page.route('**/api/v1/student/rentals/*/delete-retained',async route=>{
   posts++;const response=await route.fetch();assert.equal(response.status(),201);await route.abort('failed');
  });
  await page.getByRole('button',{name:'删除保留数据'}).click();
  await page.getByRole('button',{name:'确认删除'}).click();
  await page.getByText('删除结果尚未确定',{exact:false}).waitFor();
  assert.equal((await pool.query('SELECT data_state FROM rental_instances WHERE id=$1',[target.instanceId])).rows[0].data_state,'cleaned');
  assert.equal(posts,1);
  await page.reload();
  await page.getByText('删除结果已核对',{exact:false}).waitFor();
  await page.locator('.v3-detail-bottom').getByText('数据已清理，不可恢复').waitFor();
  assert.equal(posts,1);
  assert.equal(await page.evaluate(id=>globalThis.sessionStorage.getItem(`gridline:rental:${id}:delete`),user.id),null);
 }finally{await context.close()}
});

test('unified inbox combines price and retention sources and retries a transport failure',{timeout:90000},async()=>{
 const priceId=(await pool.query("SELECT id FROM catalog_price_versions WHERE server_id='s03' LIMIT 1")).rows[0].id;
 await pool.query(`INSERT INTO catalog_notices(id,server_id,user_id,price_version_id,title,content,effective_at,created_at)
  VALUES($1,'s03',$2,$3,'测试价格提醒','价格变更示例',clock_timestamp()+interval '2 days',clock_timestamp())`,
  [randomUUID(),user.id,priceId]);
 await deliverUnified();
 const context=await browser.newContext();const page=await context.newPage();
 try{
  await page.goto(origin+'/login');await page.getByLabel('电子邮箱').fill(user.email);await page.getByLabel('密码').fill(password);
  await page.getByRole('button',{name:'登录',exact:true}).click();await page.getByRole('heading',{name:'学生工作区'}).waitFor();
  const pattern='**/api/v1/student/notification-center';
  await page.route(pattern,route=>route.abort('failed'));
  await page.goto(origin+'/student/notifications');await page.getByRole('alert').waitFor();
  await page.unroute(pattern);await page.getByRole('button',{name:'重试',exact:true}).click();
  await page.getByText('测试价格提醒',{exact:false}).waitFor();
  await page.getByText('72 小时提醒').first().waitFor();
 }finally{await context.close()}
});

test('admin audit page shows open cleanup failure and resolved state',{timeout:90000},async()=>{
 const target=await retained();const failureId=randomUUID();
 await pool.query(`INSERT INTO retention_failures(id,instance_id,attempt,detail,occurred_at)
  VALUES($1,$2,1,'synthetic browser cleanup failure',clock_timestamp())`,[failureId,target.instanceId]);
 const context=await browser.newContext();const page=await context.newPage();
 try{
  await page.goto(origin+'/login');await page.getByLabel('电子邮箱').fill(admin.email);await page.getByLabel('密码').fill(password);
  await page.getByRole('button',{name:'登录',exact:true}).click();await page.getByRole('heading',{name:'管理员工作区'}).waitFor();
  await page.getByRole('button',{name:'异常与审计'}).click();
  await page.getByRole('heading',{name:'保留清理告警'}).waitFor();
  const row=page.getByRole('row').filter({hasText:'synthetic browser cleanup failure'});
  await row.getByText('待处理',{exact:false}).waitFor();
  await pool.query('SELECT retention_delete($1,$2,$3,$4)',[user.id,target.instanceId,Buffer.alloc(32,1),Buffer.alloc(32,2)]);
  await page.reload();await page.getByRole('row').filter({hasText:'synthetic browser cleanup failure'}).getByText('已解决',{exact:false}).waitFor();
 }finally{await context.close()}
});

test('an old instance beyond the 100-order list opens from its reminder',{timeout:90000},async()=>{
 const target=await retained();
 await pool.query("UPDATE hourly_rentals SET starts_at=starts_at-interval '1 day' WHERE id=$1",[target.rentalId]);
 await pool.query("UPDATE rental_instances SET retained_until=clock_timestamp()+interval '69 hours' WHERE id=$1",[target.instanceId]);
 for(let n=0;n<101;n++)await retained();
 await pool.query('SELECT retention_scan(100)');
 const noticeId=(await pool.query('SELECT id FROM retention_notices WHERE instance_id=$1',[target.instanceId])).rows[0].id;
 const claim=(await pool.query('SELECT * FROM retention_claim_notices(100)')).rows.find(row=>row.notice_id===noticeId);
 assert.ok(claim);await pool.query('SELECT retention_finish_notice($1,$2,true,NULL)',[noticeId,claim.attempt]);
 await deliverUnified();await deliverUnified();
 const context=await browser.newContext();const page=await context.newPage();
 try{
  await page.goto(origin+'/login');await page.getByLabel('电子邮箱').fill(user.email);await page.getByLabel('密码').fill(password);
  await page.getByRole('button',{name:'登录',exact:true}).click();await page.getByRole('heading',{name:'学生工作区'}).waitFor();
  const listed=await page.evaluate(async()=>await(await fetch('/api/v1/student/rentals')).json());
  assert.equal(listed.rentals.some(rental=>rental.instanceId===target.instanceId),false);
  const exact=await page.evaluate(async id=>await(await fetch(`/api/v1/student/rentals/instance/${id}`)).json(),target.instanceId);
  assert.equal(exact.instanceId,target.instanceId);
  await page.goto(origin+'/student/notifications');
  await page.locator('.price-notice-row').first().waitFor();
  const targetRow=page.locator('.price-notice-row').filter({hasText:target.instanceId});
  if(await targetRow.count()===0)await page.getByRole('button',{name:'加载更早通知',exact:true}).click();
  await targetRow.getByRole('button',{name:'查看并操作'}).click();
  await page.getByRole('button',{name:'删除保留数据'}).waitFor();
  assert.equal(new URL(page.url()).pathname,`/student/instances/${target.instanceId}`);
 }finally{await context.close()}
});
