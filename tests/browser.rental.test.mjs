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
async function seed(kind){const id=randomUUID(),email=`rental.browser.${randomBytes(4).toString('hex')}@example.test`,salt=randomBytes(32);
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
 const input=new URL(source);assert.match(input.pathname,/^\/[a-z0-9_]+_test$/);dbName=`gridline_rental_browser_${randomBytes(6).toString('hex')}_test`;
 const url=new URL(source);url.pathname='/postgres';maintenance=new pg.Client({connectionString:url.toString()});await maintenance.connect();await maintenance.query(`CREATE DATABASE ${dbName}`);
 input.pathname=`/${dbName}`;pool=new pg.Pool({connectionString:input.toString()});execFileSync(process.execPath,['scripts/migrate.mjs'],{env:{...process.env,MIGRATION_DATABASE_URL:input.toString()}});
 role=`gridline_rental_browser_${randomBytes(5).toString('hex')}`;const secret=randomBytes(32).toString('hex');await pool.query(`CREATE ROLE ${role} LOGIN PASSWORD '${secret}'`);await pool.query(`GRANT gridline_runtime TO ${role}`);
 input.username=role;input.password=secret;process.env.DATABASE_URL=input.toString();process.env.ENABLE_INTERNAL_RENTAL='true';process.env.VITE_INTERNAL_RENTAL='true';
 const webPort=await freePort(),apiPort=await freePort();origin=`http://127.0.0.1:${webPort}`;process.env.APP_ORIGIN=origin;process.env.SESSION_SECRET=`rental-browser-${randomBytes(32).toString('hex')}`;
 user=await seed('student');admin=await seed('admin');const {start}=await import('../apps/api/dist/main.js');app=await start(apiPort);
 vite=await createViteServer({configFile:false,root:resolve('apps/web'),plugins:[(await import('@vitejs/plugin-react')).default()],server:{host:'127.0.0.1',port:webPort,strictPort:true,proxy:{'/api':`http://127.0.0.1:${apiPort}`}},logLevel:'error'});await vite.listen();
 browser=await chromium.launch(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH,headless:true}:{channel:'chrome',headless:true});
});
after(async()=>{await browser?.close();await vite?.close();await app?.close();await pool?.end();if(maintenance){if(dbName)await maintenance.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);if(role)await maintenance.query(`DROP ROLE IF EXISTS ${role}`);await maintenance.end();}});
test('V4 同视口选配、确认、实例及结束；内部开关和键盘',async()=>{
 const context=await browser.newContext({viewport:{width:1280,height:800},locale:'zh-CN'}),page=await context.newPage(),proto=await context.newPage();
 await login(page,user);
 await page.goto(`${origin}/student/market/s01/configure`);await page.getByRole('heading',{name:'配置计算资源。'}).waitFor();
 await proto.goto(pathToFileURL(prototype).toString());await proto.locator('[data-go="market"]').first().click();await proto.locator('[data-action="select-server"][data-id="s01"]').first().click();
 await page.getByLabel('CPU',{exact:true}).fill('8');await page.getByLabel('内存',{exact:true}).fill('32');await page.getByLabel('实例存储',{exact:true}).fill('100');
 await page.getByRole('button',{name:/按天 GPU/}).click();await page.getByLabel('首购日块数').fill('3');await page.getByText('预计 3 个完整日块预扣').waitFor();assert.equal(await page.getByRole('button',{name:'核对并确认 ↗'}).isDisabled(),true);
 await page.getByRole('button',{name:/独立无卡/}).click();assert.equal(await page.getByLabel('GPU 张数').inputValue(),'0');assert.equal(await page.getByRole('button',{name:'核对并确认 ↗'}).isDisabled(),true);
 await page.getByRole('button',{name:/小时 GPU/}).click();await page.getByText(/价格版本/).first().waitFor();
 for(const [width,theme] of [[1280,'light'],[1280,'dark'],[655,'light']])await pair(page,proto,'3-1','config',width,theme);
 const grantPage=await browser.newPage();await grantPage.goto(`${origin}/login`);await grantPage.getByLabel('电子邮箱').fill(admin.email);await grantPage.getByLabel('密码').fill(password);await grantPage.getByRole('button',{name:'登录',exact:true}).click();await grantPage.getByRole('heading',{name:'管理员工作区'}).waitFor();
 const adminCsrf=await grantPage.evaluate(async()=>{const response=await fetch('/api/v1/auth/me');return (await response.json()).csrfToken});
 // 直接通过正式管理接口发放模拟余额。
 const result=await grantPage.evaluate(async({id,csrf})=>{const response=await fetch('/api/v1/admin/wallet/grants',{method:'POST',headers:{Origin:globalThis.location.origin,'X-CSRF-Token':csrf,'Content-Type':'application/json','Idempotency-Key':globalThis.crypto.randomUUID()},body:JSON.stringify({targetUserId:id,amountMinor:'100000',reason:'内部视觉验收'})});return response.status},{id:user.id,csrf:adminCsrf});
 assert.equal(result,201);await page.reload();await page.getByRole('button',{name:'核对并确认 ↗'}).waitFor();
 await page.getByRole('button',{name:'核对并确认 ↗'}).click();await page.getByRole('alertdialog',{name:'确认即时购买'}).waitFor();await proto.locator('[data-action="buy"]').click();
 assert.equal(await page.getByRole('button',{name:'取消'}).evaluate(el=>el===globalThis.document.activeElement),true);
 await pair(page,proto,'3-2','confirmation',1280,'light');
 await page.getByRole('button',{name:'取消'}).click();assert.equal((await pool.query('SELECT count(*)::int AS n FROM hourly_rentals')).rows[0].n,0);
 assert.equal(await page.getByRole('button',{name:'核对并确认 ↗'}).evaluate(el=>el===globalThis.document.activeElement),true);
 // 报价过期属于确定拒绝；输入保留、重新读取版本，并要求第二次确认。
 await page.getByRole('button',{name:'核对并确认 ↗'}).click();
 await pool.query(`INSERT INTO catalog_price_versions(server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly)
   SELECT server_id,clock_timestamp(),gpu_hourly+1,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly
   FROM catalog_price_versions WHERE server_id='s01' ORDER BY effective_at DESC LIMIT 1`);
 await page.getByRole('button',{name:'确认购买'}).click();
 await page.getByText(/成交条件已变化。已刷新报价和余量/).waitFor();
 assert.equal(await page.getByLabel('GPU 张数').inputValue(),'1');
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM hourly_rentals')).rows[0].n,0);
 await page.getByRole('button',{name:'核对并确认 ↗'}).waitFor();
 await page.getByRole('button',{name:'核对并确认 ↗'}).click();await page.getByRole('button',{name:'确认购买'}).click();
 await page.getByRole('heading',{name:'我的实例。'}).waitFor();await proto.locator('[data-action="buy-confirm"]').click();await proto.locator('[data-go="instances"]').first().click();
 const liveWallet=await page.evaluate(async()=>await (await fetch('/api/v1/wallet/me')).json());
 assert.equal(BigInt(liveWallet.availableMinor),BigInt(liveWallet.balanceMinor)-BigInt(liveWallet.reservedMinor));
 assert.ok(BigInt(liveWallet.reservedMinor)>0n);
 for(const [width,theme] of [[1280,'light'],[1280,'dark'],[655,'light']])await pair(page,proto,'3-4','instances',width,theme);
 await page.getByRole('button',{name:'详情 ↗'}).click();await proto.locator('[data-action="detail"]').first().click();
 await page.getByRole('heading',{name:'权益与操作'}).waitFor();await pair(page,proto,'3-4','detail',1280,'light');
 assert.ok(await page.getByText(/已发生费用/).isVisible());assert.ok(await page.getByText('已入账整数费用').isVisible());
 assert.ok(await page.getByText('预计一小时费用').isVisible());
 await page.getByRole('button',{name:'主动退租'}).click();await page.getByRole('alertdialog',{name:'确认主动退租'}).waitFor();
 await page.getByRole('button',{name:'取消'}).click();await page.getByRole('button',{name:'返回实例列表 ↗'}).click();
 await page.goto(`${origin}/student/billing`);await page.getByRole('heading',{name:'余额与费用。'}).waitFor();await proto.locator('[data-go="billing"]').first().evaluate(el=>el.click());
 const moneyColumns=await page.locator('.v3-bill-stats strong').allTextContents();
 assert.deepEqual(moneyColumns.map(value=>value.trim()),[
  `${(Number(BigInt(liveWallet.availableMinor))/100).toFixed(2)} 币`,
  `${(Number(BigInt(liveWallet.reservedMinor))/100).toFixed(2)} 币`,
  `${(Number(BigInt(liveWallet.spentMinor))/100).toFixed(2)} 币`]);
 await page.getByRole('region',{name:'租借预留流水'}).getByText(/租借/).first().waitFor();
 for(const [width,theme] of [[1280,'light'],[1280,'dark'],[655,'light']])await pair(page,proto,'3-3','billing',width,theme);
 const purchased=(await pool.query('SELECT id FROM hourly_rentals WHERE user_id=$1',[user.id])).rows[0].id;
 await pool.query("UPDATE hourly_rentals SET status='billing_pending',billing_pending_since=clock_timestamp() WHERE id=$1",[purchased]);
 await page.goto(`${origin}/student/instances`);await page.getByText('账务待核 · 保留权益').waitFor();await proto.locator('[data-go="instances"]').first().evaluate(el=>el.click());
 for(const [width,theme] of [[1280,'light'],[1280,'dark'],[655,'light']])await pair(page,proto,'3-5','pending',width,theme);
 await page.getByRole('button',{name:'关机并结束'}).click();await page.getByRole('alertdialog',{name:'确认关机并结束'}).waitFor();await proto.locator('[data-action="quick-shutdown"]').first().click();
 assert.equal(await page.getByRole('button',{name:'取消'}).evaluate(el=>el===globalThis.document.activeElement),true);
 await pair(page,proto,'3-4','end-confirmation',1280,'light');
 let lostEndKey='';await page.route('**/api/v1/student/rentals/*/end',async route=>{
  lostEndKey=route.request().headers()['idempotency-key'];const committed=await route.fetch();assert.equal(committed.status(),201);await route.abort('failed');
 },{times:1});
 await page.getByRole('button',{name:'确认关机并结束'}).click();await page.getByText('仅存储 100 GiB').waitFor();
 await page.getByRole('region',{name:'结束结果清单'}).getByText('最终已记费用').waitFor();
 assert.match(await page.getByRole('region',{name:'结束结果清单'}).textContent(),/有效结束时刻.*释放计算资源.*数据保留.*结束原因/);
 assert.ok(lostEndKey);const endResult=await page.evaluate(async key=>(await (await fetch(`/api/v1/student/rentals/end-result?key=${encodeURIComponent(key)}`)).json()).status,lostEndKey);assert.equal(endResult,'ended');
 assert.equal((await pool.query("SELECT count(*)::int AS n FROM hourly_rentals WHERE status='ended'")).rows[0].n,1);
 // 服务端已经提交而客户端丢失响应：正式页按原键查到已提交单，不二次购买。
 await page.goto(`${origin}/student/market/s01/configure`);await page.getByRole('button',{name:'核对并确认 ↗'}).waitFor();
 let lostKey='';await page.route('**/api/v1/student/rentals',async route=>{
  if(route.request().method()!=='POST'){await route.continue();return}
  lostKey=route.request().headers()['idempotency-key'];const committed=await route.fetch();assert.equal(committed.status(),201);await route.abort('failed');
 },{times:1});
 await page.getByRole('button',{name:'核对并确认 ↗'}).click();await page.getByRole('button',{name:'确认购买'}).click();
 await page.getByRole('heading',{name:'我的实例。'}).waitFor();assert.ok(lostKey);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM hourly_rentals WHERE user_id=$1',[user.id])).rows[0].n,2);
 const recovered=await page.evaluate(async key=>(await (await fetch(`/api/v1/student/rentals/purchase-result?key=${encodeURIComponent(key)}`)).json()).id,lostKey);
 assert.ok(recovered);
 // 钱包账本失配时退租只受理、保留容量和冻结；恢复后才显示结束。
 const second=(await pool.query('SELECT id,server_id FROM hourly_rentals WHERE id=$1',[recovered])).rows[0];
 await pool.query('ALTER TABLE wallet_accounts DISABLE TRIGGER rental_reservation_account');
 await pool.query('ALTER TABLE wallet_accounts DISABLE TRIGGER wallet_snapshot_account');
 await pool.query('ALTER TABLE wallet_accounts DISABLE TRIGGER wallet_sequence_snapshot');
 await pool.query('UPDATE wallet_accounts SET reserved_minor=reserved_minor+1 WHERE user_id=$1',[user.id]);
 await pool.query('ALTER TABLE wallet_accounts ENABLE TRIGGER rental_reservation_account');
 await pool.query('ALTER TABLE wallet_accounts ENABLE TRIGGER wallet_snapshot_account');
 await pool.query('ALTER TABLE wallet_accounts ENABLE TRIGGER wallet_sequence_snapshot');
 await page.getByRole('button',{name:'关机并结束'}).first().click();await page.getByRole('button',{name:'确认关机并结束'}).click();
 await page.getByText(/退租待核：已受理结束请求/).waitFor();
 const pendingRead=await page.evaluate(async id=>await (await fetch(`/api/v1/student/rentals/${id}`)).json(),second.id);
 assert.equal(pendingRead.status,'billing_pending');assert.equal(pendingRead.entitlementState,'active');
 assert.ok(BigInt(pendingRead.reservedMinor)>0n);
 assert.equal((await pool.query('SELECT active FROM rental_allocations WHERE rental_id=$1',[second.id])).rows[0].active,true);
 await pool.query('ALTER TABLE wallet_accounts DISABLE TRIGGER rental_reservation_account');
 await pool.query('UPDATE wallet_accounts SET reserved_minor=reserved_minor-1 WHERE user_id=$1',[user.id]);
 await pool.query('ALTER TABLE wallet_accounts ENABLE TRIGGER rental_reservation_account');
 const finished=(await pool.query('SELECT rental_recover($1) AS result',[second.id])).rows[0].result;
 assert.equal(finished.status,'ended');await page.reload();await page.getByText('仅存储 100 GiB').first().waitFor();
 assert.equal((await pool.query('SELECT active FROM rental_allocations WHERE rental_id=$1',[second.id])).rows[0].active,false);
 // 客户端在服务端接收请求前丢失连接：跨重载保留原请求并只按原键恢复。
 const beforeRetryCount=(await pool.query('SELECT count(*)::int AS n FROM hourly_rentals WHERE user_id=$1',[user.id])).rows[0].n;
 await page.goto(`${origin}/student/market/s01/configure`);await page.getByRole('button',{name:'核对并确认 ↗'}).waitFor();
 assert.equal(await page.evaluate(id=>globalThis.sessionStorage.getItem(`gridline:rental:${id}:purchase`),user.id),null,'前一笔购买的操作键应已清理');
 await page.unrouteAll({behavior:'wait'});
 let interruptedPurchaseKey='';await page.route('**/api/v1/student/rentals',async route=>{
  if(route.request().method()==='POST'){interruptedPurchaseKey=route.request().headers()['idempotency-key'];await route.abort('failed')}
  else await route.continue();});
 const interceptedPurchase=page.waitForRequest(request=>request.url().endsWith('/api/v1/student/rentals')&&request.method()==='POST');
 await page.getByRole('button',{name:'核对并确认 ↗'}).click();await page.getByRole('button',{name:'确认购买'}).click();
 await interceptedPurchase;await page.getByText(/提交结果尚未确定。请按原操作键/).waitFor();
 await page.unroute('**/api/v1/student/rentals');
 const stored=await page.evaluate(id=>globalThis.sessionStorage.getItem(`gridline:rental:${id}:purchase`),user.id);
 assert.ok(stored);assert.ok(interruptedPurchaseKey);assert.equal(JSON.parse(stored).key,interruptedPurchaseKey);await page.reload();
 const retryOriginal=page.getByRole('button',{name:'查询并重试原购买'});
 await Promise.race([retryOriginal.waitFor().catch(()=>null),page.getByRole('heading',{name:'我的实例。'}).waitFor().catch(()=>null)]);
 if(await retryOriginal.isVisible()){
  assert.equal(await page.getByRole('button',{name:'核对并确认 ↗'}).isDisabled(),true);
  await retryOriginal.click();
 }
 await page.getByRole('heading',{name:'我的实例。'}).waitFor();
 assert.equal(await page.evaluate(id=>globalThis.sessionStorage.getItem(`gridline:rental:${id}:purchase`),user.id),null);
 const purchasedAfterRetry=await page.evaluate(async key=>await (await fetch(`/api/v1/student/rentals/purchase-result?key=${encodeURIComponent(key)}`)).json(),interruptedPurchaseKey);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM hourly_rentals WHERE user_id=$1',[user.id])).rows[0].n,beforeRetryCount+1);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM hourly_rentals WHERE id=$1 AND user_id=$2',[purchasedAfterRetry.id,user.id])).rows[0].n,1);
 // 退租 POST 在服务端收到前断连；离开列表再返回，按原键和原原因重试一次。
 let interruptedEndKey='';await page.route('**/api/v1/student/rentals/*/end',async route=>{
  interruptedEndKey=route.request().headers()['idempotency-key'];await route.abort('failed');});
 const interceptedEnd=page.waitForRequest(request=>request.url().endsWith('/end')&&request.method()==='POST');
 await page.getByRole('button',{name:'关机并结束'}).first().click();await page.getByRole('button',{name:'确认关机并结束'}).click();
 await interceptedEnd;await page.getByText(/结束结果尚未确定；原请求/).waitFor();
 const storedEnd=await page.evaluate(id=>globalThis.sessionStorage.getItem(`gridline:rental:${id}:end`),user.id);
 assert.equal(JSON.parse(storedEnd).key,interruptedEndKey);
 assert.equal(JSON.parse(storedEnd).rentalId,purchasedAfterRetry.id);
 await page.unroute('**/api/v1/student/rentals/*/end');
 await page.goto(`${origin}/student/market`);await page.goto(`${origin}/student/instances`);
 await page.getByRole('button',{name:'查询并重试原退租'}).waitFor();
 assert.equal(await page.getByRole('button',{name:'关机并结束'}).first().isDisabled(),true);
 await page.getByRole('button',{name:'查询并重试原退租'}).click();
 await page.waitForFunction(id=>globalThis.sessionStorage.getItem(`gridline:rental:${id}:end`)===null,user.id);
 assert.equal(await page.evaluate(id=>globalThis.sessionStorage.getItem(`gridline:rental:${id}:end`),user.id),null);
 assert.equal((await pool.query('SELECT status FROM hourly_rentals WHERE id=$1',[purchasedAfterRetry.id])).rows[0].status,'ended');
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM rental_end_operations WHERE rental_id=$1',[purchasedAfterRetry.id])).rows[0].n,1);
 await context.close();await grantPage.close();
});
test('Story 8.1 模拟监测断点、表格、浅深主题与越权',async()=>{
 const context=await browser.newContext({viewport:{width:1280,height:800},locale:'zh-CN'});
 const page=await context.newPage(),adminPage=await browser.newPage();
 await adminPage.goto(`${origin}/login`);await adminPage.getByLabel('电子邮箱').fill(admin.email);
 await adminPage.getByLabel('密码').fill(password);await adminPage.getByRole('button',{name:'登录',exact:true}).click();
 await adminPage.getByRole('heading',{name:'管理员工作区'}).waitFor();
 const adminCsrf=await adminPage.evaluate(async()=>(await (await fetch('/api/v1/auth/me')).json()).csrfToken);
 const grant=await adminPage.evaluate(async({id,csrf})=>fetch('/api/v1/admin/wallet/grants',{method:'POST',headers:{Origin:globalThis.location.origin,'X-CSRF-Token':csrf,'Content-Type':'application/json','Idempotency-Key':globalThis.crypto.randomUUID()},body:JSON.stringify({targetUserId:id,amountMinor:'100000',reason:'监测浏览器验收'})}).then(r=>r.status),{id:user.id,csrf:adminCsrf});
 assert.equal(grant,201);
 await login(page,user);
 const purchased=await page.evaluate(async()=>{
  const csrf=(await (await fetch('/api/v1/auth/me')).json()).csrfToken;
  const quote=await (await fetch('/api/v1/student/rentals/quote/s01?gpu=1&cpu=1&memoryGiB=1&storageGiB=1')).json();
  const response=await fetch('/api/v1/student/rentals',{method:'POST',headers:{Origin:globalThis.location.origin,'X-CSRF-Token':csrf,'Content-Type':'application/json','Idempotency-Key':globalThis.crypto.randomUUID()},body:JSON.stringify({mode:'hour',serverId:'s01',gpu:1,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:quote.priceVersionId,templateVersionId:quote.templateVersionId})});
  return {status:response.status,data:await response.json()};
 });
 assert.equal(purchased.status,201,JSON.stringify(purchased.data));const id=purchased.data.id;
 await pool.query("UPDATE hourly_rentals SET starts_at=starts_at-interval '5 minutes',accounted_through=accounted_through-interval '5 minutes' WHERE id=$1",[id]);
 await pool.query(`INSERT INTO monitor_samples(rental_id,seq,sampled_at,compute_util,compute_active,memory_mib,memory_read_active,memory_write_active,util_valid,compute_valid,memory_valid,read_valid,write_valid)
  VALUES($1,1,clock_timestamp()-interval '4 minutes',0,false,2048,false,false,true,true,true,true,true),
        ($1,2,clock_timestamp()-interval '3 minutes',32,true,2048,true,false,true,true,true,true,true),
        ($1,3,clock_timestamp()-interval '2 minutes',NULL,false,2048,false,false,false,true,true,true,true)`,[id]);
 await page.goto(`${origin}/student/instances`);await page.getByRole('button',{name:'详情 ↗'}).first().click();
 await page.getByRole('heading',{name:'计算活动'}).waitFor();await page.getByText('监测质量：监测不可用').waitFor();
 assert.ok(await page.getByRole('table',{name:/模拟 GPU 监测样本/}).isVisible());
 assert.ok(await page.getByRole('img',{name:/模拟 GPU 计算利用率图/}).isVisible());
 assert.ok(await page.getByText('指标失效').isVisible());
 const dir=resolve(root,'story-8-1');await mkdir(dir,{recursive:true});
 await page.screenshot({path:resolve(dir,'monitor-light-1280x800.png'),fullPage:true,animations:'disabled'});
 await page.getByRole('button',{name:'切换浅色或深色主题'}).click();
 await page.screenshot({path:resolve(dir,'monitor-dark-1280x800.png'),fullPage:true,animations:'disabled'});
 await pool.query(`INSERT INTO monitor_samples(rental_id,seq,sampled_at,compute_util,compute_active,memory_mib,memory_read_active,memory_write_active,util_valid,compute_valid,memory_valid,read_valid,write_valid)
  VALUES($1,4,clock_timestamp()-interval '90 seconds',0,false,2048,false,false,true,true,true,true,true),
        ($1,5,clock_timestamp()-interval '10 seconds',0,false,2048,false,false,true,true,true,true,true)`,[id]);
 const refreshed=await page.evaluate(id=>fetch(`/api/v1/student/rentals/${id}/monitor`).then(r=>r.json()),id);
 assert.ok(refreshed.evidence.idleSeconds>=60,JSON.stringify(refreshed.evidence));
 await page.getByRole('button',{name:'刷新监测'}).click();await page.waitForTimeout(500);
 assert.match(await page.locator('.v3-monitor-data .v3-idle').textContent(),/连续有效空闲：0 小时 1 分钟/);
 const chart=page.getByRole('img',{name:/模拟 GPU 计算利用率图/});
 assert.equal(await chart.locator('polyline').count(),2,'无效样本前后应是两段独立线');
 assert.equal(await chart.locator('circle').count(),4,'断点后单个有效样本也应可见');
 const points=await chart.locator('polyline').first().getAttribute('points');
 assert.ok(Number(points.split(' ')[1].split(',')[0])<50,'横坐标按实际采样时间而非序号分布');
 await page.route('**/api/v1/student/rentals/*/monitor',route=>route.abort('failed'));
 await page.getByRole('button',{name:'刷新监测'}).click();await page.getByText(/监测读取失败/).waitFor();
 assert.ok(await page.getByText(/连续有效空闲：0 分钟/).isVisible(),'读取失败不得沿用旧计时');
 await page.unroute('**/api/v1/student/rentals/*/monitor');
 await pool.query('DELETE FROM monitor_samples WHERE rental_id=$1',[id]);
 const first=new Date(Date.now()-5*3600000-5000);
 await pool.query('UPDATE hourly_rentals SET starts_at=$2,accounted_through=$2,paid_through=clock_timestamp()+interval \'2 minutes\' WHERE id=$1',[id,first]);
 await pool.query(`INSERT INTO monitor_samples(rental_id,seq,sampled_at,compute_util,compute_active,memory_mib,memory_read_active,memory_write_active,util_valid,compute_valid,memory_valid,read_valid,write_valid)
  SELECT $1,g+1,$2::timestamptz+g*interval '1 minute',0,false,2048,false,false,true,true,true,true,true FROM generate_series(0,300) g`,[id,first]);
 const claim=(await pool.query('SELECT * FROM monitor_due_ids(10)')).rows.find(row=>row.id===id);assert.ok(claim);
 assert.equal((await pool.query('SELECT monitor_process($1,$2) AS result',[id,claim.attempt])).rows[0].result.status,'ended');
 await page.getByRole('button',{name:'刷新监测'}).click();
 await page.getByRole('region',{name:'结束结果清单'}).getByText('连续有效空闲 5 小时自动回收').waitFor();
 assert.ok(await page.getByText('账务状态').isVisible());
 const next=await page.evaluate(async()=>{
  const csrf=(await (await fetch('/api/v1/auth/me')).json()).csrfToken;
  const quote=await (await fetch('/api/v1/student/rentals/quote/s01?gpu=1&cpu=1&memoryGiB=1&storageGiB=1')).json();
  const response=await fetch('/api/v1/student/rentals',{method:'POST',headers:{Origin:globalThis.location.origin,'X-CSRF-Token':csrf,'Content-Type':'application/json','Idempotency-Key':globalThis.crypto.randomUUID()},body:JSON.stringify({mode:'hour',serverId:'s01',gpu:1,cpu:1,memoryGiB:1,storageGiB:1,priceVersionId:quote.priceVersionId,templateVersionId:quote.templateVersionId})});
  return {status:response.status,data:await response.json()};
 });assert.equal(next.status,201,JSON.stringify(next.data));
 await page.goto(`${origin}/student/instances`);
 await page.locator('.v3-instance-row').filter({hasText:next.data.instanceId.slice(0,8)}).getByRole('button',{name:'详情 ↗'}).click();
 await page.getByText(/最近更新 尚无/).waitFor();
 assert.equal(await page.locator('.v3-monitor-table tbody tr').count(),0,'切换订单后不得显示上一订单样本');
 const other=await seed('student'),otherPage=await browser.newPage();await login(otherPage,other);
 assert.equal(await otherPage.evaluate(id=>fetch(`/api/v1/student/rentals/${id}/monitor`).then(r=>r.status),id),404);
 await context.close();await adminPage.close();await otherPage.close();
});
