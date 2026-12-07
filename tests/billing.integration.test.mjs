import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID, scrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { URLSearchParams } from 'node:url';
import { after, before, test } from 'node:test';
import pg from 'pg';

const source = process.env.TEST_DATABASE_URL;
if (!source) throw new Error('无卡测试需要隔离 PostgreSQL 18 TEST_DATABASE_URL');
const input = new URL(source);
assert.match(input.pathname, /^\/[a-z0-9_]+_test$/);
const dbName = 'gridline_billing_' + randomBytes(6).toString('hex') + '_test';
const runtimeRole = 'gridline_billing_' + randomBytes(6).toString('hex');
const workerRole = runtimeRole + '_worker';
const password = 'BillingTest-' + randomBytes(16).toString('hex');
const origin = 'http://localhost:5173';
const hashPassword = promisify(scrypt);

let maintenance, pool, runtime, app, base, admin;

async function login(email) {
  const csrf = await fetch(base + '/api/v1/auth/csrf');
  const response = await fetch(base + '/api/v1/auth/login', {
    method: 'POST',
    headers: {
      Cookie: csrf.headers.getSetCookie()[0].split(';')[0], Origin: origin,
      'X-CSRF-Token': (await csrf.json()).csrfToken, 'Content-Type': 'application/json',
    },
    body: JSON.stringify({ email, password }),
  });
  const identity = await response.json();
  assert.equal(response.status, 201, JSON.stringify(identity));
  return { csrf: identity.csrfToken, cookie: response.headers.getSetCookie()[0].split(';')[0] };
}

async function call(path, account, body, key = randomUUID()) {
  const response = await fetch(base + '/api/v1' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Cookie: account.cookie, Origin: origin, 'X-CSRF-Token': account.csrf,
      'Content-Type': 'application/json', 'Idempotency-Key': key,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

async function createAccount(role, balance = 0) {
  const id = randomUUID(), email = randomUUID() + '@example.test', salt = randomBytes(32);
  const digest = await hashPassword(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const encoded = ['scrypt', 16384, 8, 1, salt.toString('base64'), digest.toString('base64')].join('$');
  await pool.query('INSERT INTO auth_users(id,email,password_hash) VALUES($1,$2,$3)', [id, email, encoded]);
  await pool.query('INSERT INTO auth_user_roles(user_id,role) VALUES($1,$2)', [id, role]);
  const session = await login(email);
  if (balance > 0) {
    const grant = await call('/admin/wallet/grants', admin, {
      targetUserId: id, amountMinor: String(balance), reason: '账单专用隔离测试',
    });
    assert.equal(grant.status, 201, JSON.stringify(grant.body));
  }
  return { id, email, ...session };
}

before(async () => {
  const url = new URL(source);
  url.pathname = '/postgres';
  maintenance = new pg.Client({ connectionString: url.href });
  await maintenance.connect();
  await maintenance.query('CREATE DATABASE ' + dbName);
  url.pathname = '/' + dbName;
  pool = new pg.Pool({ connectionString: url.href });
  execFileSync(process.execPath, ['scripts/migrate.mjs'], { env: { ...process.env, MIGRATION_DATABASE_URL: url.href } });
  const secret = randomBytes(32).toString('hex');
  await pool.query("CREATE ROLE " + runtimeRole + " LOGIN PASSWORD '" + secret + "'");
  await pool.query('GRANT gridline_runtime TO ' + runtimeRole);
  await pool.query("CREATE ROLE " + workerRole + " LOGIN PASSWORD '" + secret + "'");
  await pool.query('GRANT gridline_rental_worker TO ' + workerRole);
  url.username = workerRole;
  url.password = secret;
  url.username = runtimeRole;
  url.password = secret;
  runtime = new pg.Pool({ connectionString: url.href });
  process.env.DATABASE_URL = url.href;
  process.env.APP_ORIGIN = origin;
  process.env.SESSION_SECRET = randomBytes(48).toString('hex');
  process.env.ENABLE_INTERNAL_RENTAL = 'true';
  process.env.ENABLE_INTERNAL_DAILY_RENTAL = 'true';
  const { start } = await import('../apps/api/dist/main.js');
  app = await start(0);
  base = await app.getUrl();
  admin = await createAccount('admin');
});

const rentalPath='/student/rentals';
async function buy(account,mode,storage=2,server='s03'){
 const spec={mode,gpu:mode==='none'?0:1,cpu:1,memoryGiB:1,storageGiB:storage,...(mode==='day'?{days:2}:{})};
 const q=await call(`${rentalPath}/quote/${server}?${new URLSearchParams(spec)}`,account);
 assert.equal(q.status,200,JSON.stringify(q.body));
 const p=await call(rentalPath,account,{...spec,serverId:server,priceVersionId:q.body.priceVersionId,templateVersionId:q.body.templateVersionId});
 assert.equal(p.status,201,JSON.stringify(p.body));
 return p.body;
}
test('三种订单精确费用、历史价格段、日块退款原交易可追溯，读取无副作用', async () => {
  const owner = await createAccount('student', 1000000);
  for (const mode of ['hour', 'none', 'day']) {
    await pool.query(`INSERT INTO catalog_price_versions(server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly)
      VALUES('s03',clock_timestamp(),15.2,300,$1,.06,.02)`, [mode === 'day' ? .25 : 10000]);
    const order = await buy(owner, mode);
    if (mode !== 'day') {
      await pool.query(`INSERT INTO catalog_price_versions(server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly)
        SELECT server_id,clock_timestamp(),gpu_hourly+1,gpu_daily,cpu_hourly+.01,memory_gib_hourly,storage_gib_hourly
        FROM catalog_price_versions WHERE server_id='s03' ORDER BY effective_at DESC LIMIT 1`);
      await delay(100);
    }
    const ended = await call(`${rentalPath}/${order.id}/end`, owner, { reason: mode === 'day' ? 'terminate' : 'shutdown' });
    assert.equal(ended.status, 201, JSON.stringify(ended.body));
    const before = (await pool.query('SELECT balance_minor,reserved_minor,last_sequence FROM wallet_accounts WHERE user_id=$1', [owner.id])).rows[0];
    const response = await call('/wallet/me/orders/' + order.id, owner);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const detail = response.body;
    assert.equal(detail.mode, mode);
    assert.equal(detail.status, 'ended');
    if (mode === 'day') {
      assert.equal(detail.dayBlocks.length, 2);
      assert.equal(detail.priceSegments.length, 0);
      const total = detail.dayBlocks.reduce((sum, block) => sum + BigInt(block.amountMinor), 0n);
      assert.equal(total, BigInt(detail.prepaidMinor));
      assert.equal(BigInt(detail.prepaidMinor) - BigInt(detail.refundedMinor), BigInt(detail.chargedMinor));
      const prepay = detail.transactions.find(transaction => transaction.kind === 'daily_prepay');
      const refund = detail.transactions.find(transaction => transaction.kind === 'daily_refund');
      assert.equal(refund.relatedPrepayId, prepay.id);
      assert.equal(refund.originalTransactionId, null);
      const records = await call('/wallet/me/records', owner);
      assert.equal(records.body.records.find(record => record.id === refund.id).relatedPrepayId, prepay.id);
      for (const block of detail.dayBlocks) {
        assert.equal((Date.parse(block.endsAt) - Date.parse(block.startsAt)) / 1000, 86400);
        const price = Number(block.gpuDaily) * detail.gpu + 24 * (Number(block.cpuHourly) * detail.cpu +
          Number(block.memoryGiBHourly) * detail.memoryGiB + Number(block.storageGiBHourly) * detail.storageGiB);
        assert.ok(Math.abs(price - Number(block.dailyPrice)) < 1e-8);
        assert.equal(Number(block.amountMinor), Math.floor(price * block.index * 100 + .5) - Math.floor(price * (block.index - 1) * 100 + .5));
      }
    } else {
      assert.ok(detail.priceSegments.length >= 2);
      const expected = detail.priceSegments.reduce((sum, segment) => sum + Number(segment.exactMinor), 0);
      assert.ok(Math.abs(expected - Number(detail.exactMinor)) < 1e-8);
      assert.equal(Math.floor(expected + .5), Number(detail.chargedMinor));
      assert.ok(Number(detail.chargedMinor) > 0, '必须产生真实非零租借扣费');
      for (const segment of detail.priceSegments) {
        const hourly = Number(segment.gpuHourly) * detail.gpu + Number(segment.cpuHourly) * detail.cpu +
          Number(segment.memoryGiBHourly) * detail.memoryGiB + Number(segment.storageGiBHourly) * detail.storageGiB;
        assert.ok(Math.abs(hourly * (Number(segment.seconds) - Number(segment.waivedSeconds)) / 36 - Number(segment.exactMinor)) < 1e-8);
      }
    }
    assert.deepEqual((await call('/wallet/me/orders/' + order.id, owner)).body, detail);
    assert.deepEqual((await pool.query('SELECT balance_minor,reserved_minor,last_sequence FROM wallet_accounts WHERE user_id=$1', [owner.id])).rows[0], before);
    const balance = (await call('/wallet/me', owner)).body;
    assert.equal(BigInt(balance.netSpendMinor), 1000000n - BigInt(balance.balanceMinor));
    assert.equal((await call('/wallet/me/orders/' + order.id, await createAccount('student'))).status, 404);
  }
});

test('镜像历史费率、秒数、结转和冻结豁免可复算，流水链接正确', async () => {
  const owner = await createAccount('student', 3);
  // 镜像计费夹具同时保留真实占用依据，满足新增的用量/镜像聚合约束。
  const fixture = await pool.connect();
  try {
    await fixture.query('BEGIN');
    const instance = randomUUID();
    await fixture.query(`INSERT INTO rental_instances(id,user_id,server_id,template_version_id,run_state,data_state,created_at)
      VALUES($1,$2,'s03',1,'stopped','cleaned','2026-01-01T00:00:00Z')`, [instance, owner.id]);
    await fixture.query("INSERT INTO image_accounts(user_id,used_gib,billed_through) VALUES($1,2,'2026-01-01T00:00:00Z')", [owner.id]);
    await fixture.query(`INSERT INTO private_images(user_id,name,size_gib,template_version_id,source_instance_id,
      source_server_id,source_created_at,snapshot,created_at)
      VALUES($1,'账单镜像夹具',2,1,$2,'s03','2026-01-01T00:00:00Z','{}','2026-01-01T00:00:00Z')`, [owner.id, instance]);
    await fixture.query('COMMIT');
  } finally { await fixture.query('ROLLBACK'); fixture.release(); }
  for (const seconds of [500, 1500, 2500, 5000]) {
    await pool.query("SELECT image_bill_locked($1,'2026-01-01T00:00:00Z'::timestamptz+make_interval(secs=>$2))", [owner.id, seconds]);
  }
  const response = await call('/wallet/me/orders?mode=image', owner);
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.orders.length, 4);
  assert.equal(response.body.orders[0].status, 'frozen');
  for (const order of response.body.orders) {
    const detail = (await call('/wallet/me/orders/' + order.id, owner)).body;
    assert.deepEqual((await call('/wallet/me/orders/' + order.id.toUpperCase(), owner)).body, detail);
    const computed = detail.usedGiB * Number(detail.rateMinorPerGiBHour) * Number(detail.seconds) / 3600;
    assert.ok(Math.abs(computed - Number(detail.exactPeriodMinor)) < 1e-8);
    assert.ok(Math.abs(Number(detail.carryBeforeMinor) + computed - Number(detail.chargedMinor) -
      Number(detail.waivedMinor) - Number(detail.carryAfterMinor)) < 1e-8);
    assert.equal((await call('/wallet/me/orders/' + order.id, await createAccount('student'))).status, 404);
  }
  const records = (await call('/wallet/me/records', owner)).body.records;
  assert.ok(records.filter(row => row.kind === 'image_charge').every(row => row.imageBillingPeriodId !== null));
});

test('稳定游标分页无遗漏，筛选、空态和受限角色隔离', async () => {
  const owner = await createAccount('student', 1000000);
  await pool.query('INSERT INTO image_accounts(user_id) VALUES($1)', [owner.id]);
  await pool.query(`INSERT INTO image_billing_periods(user_id,starts_at,ends_at,used_gib,rate_minor_per_gib_hour,carry_before,carry_after,charged_minor)
    SELECT $1,'2026-02-01T00:00:00Z'::timestamptz+make_interval(secs=>n),'2026-02-01T00:00:01Z'::timestamptz+make_interval(secs=>n),1,1.8,0,0.0005,0
    FROM generate_series(1,105) n`, [owner.id]);
  const first = await call('/wallet/me/orders?mode=image', owner);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.orders.length, 50);
  const second = await call('/wallet/me/orders?mode=image&cursor=' + encodeURIComponent(first.body.nextCursor), owner);
  const third = await call('/wallet/me/orders?mode=image&cursor=' + encodeURIComponent(second.body.nextCursor), owner);
  assert.equal(third.body.orders.length, 5);
  assert.equal(third.body.nextCursor, null);
  assert.equal(new Set([...first.body.orders, ...second.body.orders, ...third.body.orders].map(row => row.id)).size, 105);
  assert.equal((await call('/wallet/me/orders?mode=hour', owner)).body.orders.length, 0);
  const dates = await call('/wallet/me/orders?from=2026-02-01T00:01:40Z&to=2026-02-01T00:01:45Z', owner);
  assert.equal(dates.body.orders.length, 5);
  assert.equal((await call('/wallet/me/orders?status=settled', owner)).body.orders.length, 50);
  const tied = [await buy(owner, 'none'), await buy(owner, 'none')];
  for (const order of tied) {
    await pool.query("UPDATE hourly_rentals SET starts_at='2026-02-01T00:00:56Z',accounted_through='2026-02-01T00:00:56Z' WHERE id=$1", [order.id]);
  }
  const tiedFirst = (await call('/wallet/me/orders', owner)).body;
  const tiedSecond = (await call('/wallet/me/orders?cursor=' + encodeURIComponent(tiedFirst.nextCursor), owner)).body;
  const tiedThird = (await call('/wallet/me/orders?cursor=' + encodeURIComponent(tiedSecond.nextCursor), owner)).body;
  const all = [...tiedFirst.orders, ...tiedSecond.orders, ...tiedThird.orders];
  assert.equal(all.length, 107);
  assert.equal(new Set(all.map(row => row.id)).size, 107);
  assert.equal(tiedFirst.orders[49].startsAt, tiedSecond.orders[0].startsAt);
  assert.ok(tiedSecond.orders.slice(0, 2).every(row => tied.some(order => order.id === row.id)));
  const invalidDateCursor = Buffer.from(JSON.stringify(['2026-02-30T00:00:00.000000Z', 'image-1'])).toString('base64url');
  for (const query of ['mode=bad', 'mode=hour&mode=day', 'status=bad', 'cursor=bad', 'from=oops', 'from=2026-02-30T00:00:00Z',
    'to=0000-01-01T00:00:00Z', 'from=2026-02-01T24:00:00Z', 'from=2026-02-01T00:00:00%2B23:00', 'cursor=' + invalidDateCursor,
    'from=2026-02-02T00:00:00Z&to=2026-02-01T00:00:00Z', 'userId=' + owner.id]) {
    assert.equal((await call('/wallet/me/orders?' + query, owner)).status, 400, query);
  }
  assert.equal((await call('/wallet/me/orders', admin)).status, 403);
  assert.equal((await call('/wallet/me/orders?from=2026-02-01T00:00:00.000001Z&to=2026-02-01T00:00:00.000002Z', owner)).status, 200);
  assert.equal((await call('/wallet/me/orders/not-an-order', owner)).status, 404);
  assert.equal((await call('/wallet/me/orders/image-9223372036854775807', owner)).status, 404);
  assert.equal((await call('/wallet/me/orders/image-9223372036854775808', owner)).status, 404);
  const empty = await createAccount('student');
  assert.deepEqual((await call('/wallet/me/orders', empty)).body, { orders: [], nextCursor: null });
  assert.deepEqual((await call('/wallet/me/records', empty)).body, { records: [], nextCursor: null });
  await assert.rejects(runtime.query('SELECT * FROM image_billing_periods'), /permission denied/);
});

test('失败购买不产生订单或租借费用，发放冲正保留原交易', async () => {
  const owner = await createAccount('student');
  const spec = { mode: 'hour', gpu: 1, cpu: 1, memoryGiB: 1, storageGiB: 2 };
  const quote = await call(`${rentalPath}/quote/s01?${new URLSearchParams(spec)}`, owner);
  const failed = await call(rentalPath, owner, { ...spec, serverId: 's01', priceVersionId: quote.body.priceVersionId, templateVersionId: quote.body.templateVersionId });
  assert.equal(failed.status, 409);
  assert.equal((await call('/wallet/me/orders', owner)).body.orders.length, 0);
  assert.equal((await call('/wallet/me/records', owner)).body.records.length, 0);
  const grant = await call('/admin/wallet/grants', admin, { targetUserId: owner.id, amountMinor: '100', reason: '账单关联验证' });
  assert.equal(grant.status, 201);
  const reverse = await call('/admin/wallet/reversals', admin, { targetUserId: owner.id, amountMinor: '100', reason: '账单冲正验证', originalTransactionId: grant.body.id });
  assert.equal(reverse.status, 201, JSON.stringify(reverse.body));
  const rows = (await call('/wallet/me/records', owner)).body.records;
  assert.equal(rows.find(row => row.kind === 'reversal').originalTransactionId, grant.body.id);
});

test('账务待核读取保持权益，恢复后的故障豁免横跨变价段并可复算', async () => {
  const owner = await createAccount('student', 1000000);
  await pool.query(`INSERT INTO server_capacity(id,name,gpu_model,display_order,gpu_total,cpu_total,memory_gib_total,storage_gib_total)
    VALUES('billtest','Billing Test','Test GPU',99,8,64,256,2000)`);
  await pool.query(`INSERT INTO catalog_price_versions(server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly)
    VALUES('billtest',clock_timestamp()-interval '10 minutes',12,240,.25,.06,.02)`);
  const order = await buy(owner, 'hour', 2, 'billtest');
  await pool.query(`INSERT INTO catalog_price_versions(server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly)
    VALUES('billtest',clock_timestamp()-interval '4 minutes',24,240,.25,.06,.02)`);
  await pool.query(`UPDATE hourly_rentals SET starts_at=clock_timestamp()-interval '7 minutes',
    accounted_through=clock_timestamp()-interval '7 minutes',paid_through=clock_timestamp()-interval '6 minutes',
    accepted_end_at=clock_timestamp()-interval '2 minutes',status='billing_pending',
    billing_pending_since=clock_timestamp()-interval '6 minutes' WHERE id=$1`, [order.id]);
  const before = (await pool.query('SELECT balance_minor,reserved_minor,last_sequence FROM wallet_accounts WHERE user_id=$1', [owner.id])).rows[0];
  const pending = (await call('/wallet/me/orders/' + order.id, owner)).body;
  assert.equal(pending.status, 'billing_pending');
  assert.equal(pending.chargedMinor, '0');
  assert.equal(pending.endsAt, null);
  assert.deepEqual((await pool.query('SELECT balance_minor,reserved_minor,last_sequence FROM wallet_accounts WHERE user_id=$1', [owner.id])).rows[0], before);
  const recovered = (await pool.query('SELECT rental_recover($1) AS result', [order.id])).rows[0].result;
  assert.equal(recovered.status, 'ended', JSON.stringify(recovered));
  const detail = (await call('/wallet/me/orders/' + order.id, owner)).body;
  assert.equal(detail.waivedPeriods.length, 1);
  assert.equal(detail.priceSegments.length, 2);
  assert.ok(detail.priceSegments.every(segment => Number(segment.waivedSeconds) > 0));
  const exact = detail.priceSegments.reduce((sum, segment) => sum + Number(segment.exactMinor), 0);
  assert.ok(Math.abs(exact - Number(detail.exactMinor)) < 1e-8);
  assert.equal(Math.floor(exact + .5), Number(detail.chargedMinor));
  assert.ok(Number(detail.chargedMinor) > 0);
  assert.equal(detail.reservedMinor, '0');
});

after(async () => {
  await app?.close();
  await runtime?.end();
  await pool?.end();
  if (maintenance) {
    await maintenance.query('DROP DATABASE IF EXISTS ' + dbName + ' WITH (FORCE)');
    await maintenance.query('DROP ROLE IF EXISTS ' + runtimeRole + ', ' + workerRole);
    await maintenance.end();
  }
});
