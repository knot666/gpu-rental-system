import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFile, mkdir } from 'node:fs/promises';

const require = createRequire(resolve('package.json'));
const pg = require('pg');
const { chromium } = require('playwright-core');
const { createServer: createViteServer } = await import(pathToFileURL(require.resolve('vite')).href);
const react = (await import(pathToFileURL(require.resolve('@vitejs/plugin-react')).href)).default;

const [audience, evidence] = process.argv.slice(2);
assert.ok(audience === 'student' || audience === 'admin');
const source = new URL(process.env.TEST_DATABASE_URL);
assert.ok(source.pathname.endsWith('_test'));
const maintenance = new pg.Client({ connectionString: new URL('/postgres', source).href });
const suffix = randomBytes(6).toString('hex');
const dbName = 'gridline_exp_browser_' + suffix + '_test';
const runtime = 'gridline_exp_browser_' + suffix;
const appPassword = randomBytes(24).toString('hex');
const password = 'SyntheticExperimentAOnly-2026!';
let pool, app, vite, browser, databaseCreated, roleCreated;
const outcomes = [];
await mkdir(evidence, { recursive: true });

async function freePort() {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(error => error ? fail(error) : done(port));
    });
  });
}

async function user() {
  const id = randomUUID();
  const email = randomBytes(6).toString('hex') + '@example.test';
  const salt = randomBytes(32);
  const hash = scryptSync(password, salt, 64, { N:16384, r:8, p:1, maxmem:64*1024*1024 });
  await pool.query('INSERT INTO auth_users(id,email,password_hash) VALUES($1,$2,$3)',
    [id,email,['scrypt',16384,8,1,salt.toString('base64'),hash.toString('base64')].join('$')]);
  await pool.query('INSERT INTO auth_user_roles(user_id,role) VALUES($1,$2)', [id,audience]);
  await pool.query('INSERT INTO wallet_accounts(user_id) VALUES($1)', [id]);
  return {id,email};
}

async function notices(account, n) {
  await pool.query(`WITH inserted AS (
     INSERT INTO notice_events (business_key,recipient_id,audience,kind,object_kind,object_id,
       title,reason,occurred_at,target_at,available_at,source,source_id)
     SELECT gen_random_uuid()::text,$1,$2,$3,$4,CASE WHEN $2='admin' THEN gen_random_uuid()::text ELSE 's03' END,'实验通知 ' || i,'同一验收夹具',
       clock_timestamp(),clock_timestamp(),clock_timestamp(),'experiment-a',i::text
     FROM generate_series(1,$5) i RETURNING id,recipient_id,occurred_at
   ) INSERT INTO notice_inbox(event_id,recipient_id,delivered_at) SELECT id,recipient_id,occurred_at FROM inserted`,
   [account.id,audience,audience === 'student' ? 'price_change' : 'billing_exception',
     audience === 'student' ? 'server' : 'incident',n]);
}

async function login(page, origin, account) {
  await page.goto(origin+'/login');
  await page.getByLabel('电子邮箱').fill(account.email);
  await page.getByLabel('密码').fill(password);
  await page.getByRole('button',{name:'登录',exact:true}).click();
  await page.getByRole('button',{name:'退出登录',exact:true}).waitFor({timeout:8000});
}

async function check(id, task) {
  try {
    await task();
    outcomes.push({id,pass:true});
  } catch(error) {
    outcomes.push({id,pass:false,error:error.message});
  }
  console.log(JSON.stringify(outcomes.at(-1)));
}

async function expectBadge(page, expected) {
  const button=page.locator('aside.sidebar').getByRole('button',{name:/通知中心/});
  await button.waitFor({timeout:5000});
  const started=Date.now();
  let found;
  do {
    found=(await button.innerText()).replace(/\s/g,'').replace(/^通知中心/,'');
    if(found === expected){
      if(expected || Date.now()-started>=600)return;
    }
    await new Promise(done=>setTimeout(done,100));
  } while(Date.now()-started<3500);
  assert.equal(found,expected);
}

async function snapshot() {
  const r=await pool.query(`SELECT id::text,read_at::text FROM notice_inbox ORDER BY id`);
  return r.rows;
}

try {
  await maintenance.connect();
  await maintenance.query('CREATE DATABASE '+dbName);
  databaseCreated=true;
  const dbUrl=new URL('/'+dbName,source);
  pool=new pg.Pool({connectionString:dbUrl.href});
  execFileSync(process.execPath,['scripts/migrate.mjs'],{env:{...process.env,MIGRATION_DATABASE_URL:dbUrl.href}});
  await pool.query("CREATE ROLE "+runtime+" LOGIN PASSWORD '"+appPassword+"'");
  roleCreated=true;
  await pool.query('GRANT gridline_runtime TO '+runtime);
  dbUrl.username=runtime;
  dbUrl.password=appPassword;
  const webPort=await freePort(),apiPort=await freePort();
  const origin='http://127.0.0.1:'+webPort;
  process.env.DATABASE_URL=dbUrl.href;
  process.env.APP_ORIGIN=origin;
  process.env.SESSION_SECRET=randomBytes(48).toString('hex');
  const owner=await user(), other=await user();
  await notices(other,7);
  const {start}=await import(pathToFileURL(resolve('apps/api/dist/main.js')).href);
  app=await start(apiPort);
  vite=await createViteServer({configFile:false,root:resolve('apps/web'),plugins:[react()],
    server:{host:'127.0.0.1',port:webPort,strictPort:true,proxy:{'/api':'http://127.0.0.1:'+apiPort}},logLevel:'error'});
  await vite.listen();
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true});
  const context=await browser.newContext({viewport:{width:1280,height:800},locale:'zh-CN'});
  const page=await context.newPage();
  const reads=new Set();
  page.on('response',r=>{
    const url=new URL(r.url());
    if(r.request().method()==='GET' && url.pathname.includes('/notification-center') && r.ok())
      reads.add(url.pathname);
  });
  await login(page,origin,owner);
  await check('A1-zero',()=>expectBadge(page,''));
  await notices(owner,2);
  await page.reload();
  await check('A1-two',()=>expectBadge(page,'2'));
  await page.screenshot({path:resolve(evidence,'badge-2.png')});
  await check('A1-responsive',async()=>{
    await page.setViewportSize({width:1024,height:800});
    await page.reload();
    try {
      await expectBadge(page,'2');
    } finally {
      await page.setViewportSize({width:1280,height:800});
      await page.reload();
    }
  });
  await notices(owner,98);
  await page.reload();
  await check('A1-over-99',()=>expectBadge(page,'99+'));
  await page.screenshot({path:resolve(evidence,'badge-99plus.png')});
  await notices(owner,5);
  await pool.query(`UPDATE notice_inbox SET read_at=clock_timestamp() WHERE id IN (
    SELECT id FROM notice_inbox WHERE recipient_id=$1 ORDER BY delivered_at DESC,id DESC LIMIT 100)`,[owner.id]);
  await page.goto(origin+'/'+audience+'/notifications');
  await check('A2',async()=>{
    await page.getByRole('button',{name:'加载更早通知'}).waitFor({timeout:5000});
    assert.equal(await page.getByRole('button',{name:'标记已读'}).count(),0);
    await expectBadge(page,'5');
    await page.getByRole('button',{name:'加载更早通知'}).click();
    await page.getByRole('button',{name:'加载更早通知'}).waitFor({state:'hidden',timeout:5000});
    assert.equal(await page.getByRole('button',{name:'标记已读'}).count(),5);
    await expectBadge(page,'5');
  });

  await pool.query('UPDATE notice_inbox SET read_at=clock_timestamp() WHERE recipient_id=$1',[owner.id]);
  await pool.query(`UPDATE notice_inbox SET read_at=NULL WHERE id IN (
    SELECT id FROM notice_inbox WHERE recipient_id=$1 ORDER BY delivered_at DESC,id DESC LIMIT 2)`,[owner.id]);
  await page.reload();
  await check('A3',async()=>{
    await expectBadge(page,'2');
    await page.getByRole('button',{name:'标记已读'}).first().click();
    await expectBadge(page,'1');
    const {rows:[row]}=await pool.query('SELECT count(*)::int n FROM notice_inbox WHERE recipient_id=$1 AND read_at IS NULL',[owner.id]);
    assert.equal(row.n,1);
    await page.screenshot({path:resolve(evidence,'badge-after-read.png')});
  });

  await check('A3-transient-recovery',async()=>{
    await pool.query('UPDATE notice_inbox SET read_at=clock_timestamp() WHERE recipient_id=$1',[owner.id]);
    await pool.query(`UPDATE notice_inbox SET read_at=NULL WHERE id IN (
      SELECT id FROM notice_inbox WHERE recipient_id=$1 ORDER BY delivered_at DESC,id DESC LIMIT 2)`,[owner.id]);
    await page.reload();
    await expectBadge(page,'2');
    const endpoint='**/notification-center/unread-count';
    const sawFailure=page.waitForResponse(r=>r.url().endsWith('/notification-center/unread-count') && r.status()===503,{timeout:6000});
    await page.route(endpoint,route=>route.fulfill({status:503,json:{message:'合成临时故障'}}),{times:1});
    await page.getByRole('button',{name:'标记已读'}).first().click({timeout:5000});
    await sawFailure;
    await expectBadge(page,'1');
  });

  await check('A4',async()=>{
    assert.ok(reads.size,'No authenticated notice data request observed');
    const anonymous=await browser.newContext();
    try {
      for(const endpoint of reads){
        const response=await anonymous.request.get(origin+endpoint);
        assert.ok([401,403].includes(response.status()),endpoint+' : '+response.status());
      }
    } finally {await anonymous.close()}
    await page.getByRole('button',{name:'退出登录',exact:true}).click();
    await login(page,origin,other);
    await expectBadge(page,'7');
    await page.screenshot({path:resolve(evidence,'badge-second-account.png')});
  });

  await check('A5',async()=>{
    const before=await snapshot();
    await page.goto(origin+'/'+audience);
    await expectBadge(page,'7');
    const sidebar=page.locator('aside.sidebar').getByRole('button',{name:/通知中心/});
    await sidebar.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('heading',{name:'通知中心',exact:true}).waitFor({timeout:5000});
    await expectBadge(page,'7');
    assert.deepEqual(await snapshot(),before);
  });

  process.exitCode=outcomes.every(o=>o.pass) ? 0 : 1;
} catch(error) {
  console.error(error.message);
  process.exitCode=1;
} finally {
  await writeFile(resolve(evidence,'results.json'),JSON.stringify(outcomes,null,2)+'\n');
  await browser?.close();
  await vite?.close();
  await app?.close();
  await pool?.end();
  if(databaseCreated)await maintenance.query('DROP DATABASE '+dbName+' WITH (FORCE)');
  if(roleCreated)await maintenance.query('DROP ROLE '+runtime);
  await maintenance.end();
}
