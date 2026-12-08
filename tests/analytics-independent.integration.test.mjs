import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID, scrypt } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { URLSearchParams } from 'node:url';
import { promisify } from 'node:util';
import { after, before, test } from 'node:test';
import pg from 'pg';

const input = new URL(process.env.TEST_DATABASE_URL);
assert.match(input.pathname, /^\/[a-z0-9_]+_test$/);
const database = 'gridline_analytics_independent_' + randomBytes(6).toString('hex') + '_test';
const runtimeRole = 'gridline_analytics_independent_' + randomBytes(6).toString('hex');
const workerRole = runtimeRole + '_worker';
const password = 'AnalyticsTest-' + randomBytes(16).toString('hex');
const origin = 'http://localhost:5173';
const auditDir = mkdtempSync(join(tmpdir(), 'gridline-analytics-independent-'));
const derivePassword = promisify(scrypt);
const analyticsPath = '/admin/analytics';

let maintenance, pool, runtime, worker, app, base, admin, alice, bob;

async function request(path, actor, payload, method = payload === undefined ? 'GET' : 'POST') {
  const response = await fetch(base + '/api/v1' + path, {
    method,
    headers: actor ? { Cookie: actor.cookie, Origin: origin, 'Content-Type': 'application/json',
      'X-CSRF-Token': actor.csrf, 'Idempotency-Key': randomUUID() } : {},
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
  return { status: response.status, body: await response.json() };
}

async function successful(path, actor, payload, expected = payload === undefined ? 200 : 201) {
  const result = await request(path, actor, payload);
  assert.equal(result.status, expected, `${path} ${JSON.stringify(result.body)}`);
  return result.body;
}

async function account(role, balance = 0) {
  const id = randomUUID();
  const email = randomUUID() + '@example.test';
  const salt = randomBytes(32);
  const digest = await derivePassword(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const record = ['scrypt', 16384, 8, 1, salt.toString('base64'), digest.toString('base64')].join('$');
  await pool.query('INSERT INTO auth_users(id,email,password_hash) VALUES($1,$2,$3)', [id, email, record]);
  await pool.query('INSERT INTO auth_user_roles(user_id,role) VALUES($1,$2)', [id, role]);
  const csrfResponse = await fetch(base + '/api/v1/auth/csrf');
  const csrfToken = (await csrfResponse.json()).csrfToken;
  const login = await fetch(base + '/api/v1/auth/login', { method: 'POST',
    headers: { Cookie: csrfResponse.headers.getSetCookie()[0].split(';')[0], Origin: origin,
      'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
    body: JSON.stringify({ email, password }),
  });
  const identity = await login.json();
  assert.equal(login.status, 201, JSON.stringify(identity));
  if (balance) {
    await successful('/admin/wallet/grants', admin,
      { targetUserId: id, amountMinor: String(balance), reason: '运营统计集成验收合成余额' });
  }
  return { id, email, csrf: identity.csrfToken, cookie: login.headers.getSetCookie()[0].split(';')[0] };
}

async function buy(owner, mode, { serverId = 's01', instanceId, storageGiB = 2 } = {}) {
  const sizes = { mode, gpu: mode === 'none' ? 0 : 1, cpu: 1, memoryGiB: 1, storageGiB,
    ...(mode === 'day' ? { days: 3 } : {}) };
  const quotePath = instanceId ? '/student/rentals/restore-quote/' + instanceId : '/student/rentals/quote/' + serverId;
  const quote = await successful(quotePath + '?' + new URLSearchParams(sizes), owner);
  const commandPath = instanceId ? '/student/rentals/' + instanceId + '/restore' : '/student/rentals';
  return successful(commandPath, owner, { ...sizes, ...(instanceId ? {} : { serverId }),
    priceVersionId: quote.priceVersionId, templateVersionId: quote.templateVersionId });
}

async function end(owner, order, reason = 'shutdown') {
  return successful(`/student/rentals/${order.id}/end`, owner, { reason });
}

async function emergency(order) {
  return successful(`/admin/operations/rentals/${order.id}/emergency-end`, admin,
    { category: 'platform_failure', reason: '合成平台故障', evidence: 'ANALYTICS-FIXTURE-9.4', confirm: true });
}

async function report(filters, actor = admin) {
  return successful(analyticsPath + '?' + new URLSearchParams(filters), actor);
}

// Preserve PostgreSQL microseconds so boundary assertions do not depend on JavaScript Date rounding.
const utc = expression => `to_char((${expression}) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const clock = async () => (await pool.query(`SELECT ${utc('clock_timestamp()')} AS now`)).rows[0].now;
const microseconds = timestamp => BigInt(Date.parse(timestamp)) * 1000n + BigInt((timestamp.match(/\.(\d+)Z$/)?.[1] ?? '').padEnd(6, '0').slice(3, 6));
const secondsAsMicroseconds = value => {
  const [whole, fraction = ''] = String(value).split('.');
  return BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0').slice(0, 6));
};
async function sourceOrders(serverId) {
  return (await pool.query(`SELECT r.id,r.user_id,r.instance_id,r.rental_mode AS mode,r.end_reason,r.gpu,r.cpu,r.memory_gib,r.storage_gib,
      ${utc('r.starts_at')} AS starts_at,${utc('r.ended_at')} AS ended_at,
      ${utc("(SELECT min(occurred_at) FROM rental_audit a WHERE a.rental_id=r.id AND a.event='end')")} AS released_at
    FROM hourly_rentals r WHERE r.server_id=$1 ORDER BY r.starts_at DESC,r.id DESC`, [serverId])).rows;
}

async function configuredServer(serverId) {
  const catalog = await successful('/admin/catalog/servers', admin);
  return catalog.servers.find(server => server.id === serverId);
}

async function changeServer(serverId, newModel, increment) {
  const current = await configuredServer(serverId);
  return successful(`/admin/catalog/servers/${serverId}/commands`, admin, {
    reason: '统计核对型号及容量', expectedRevision: current.configRevision, onSale: current.onSale,
    gpuModel: newModel, gpuTotal: current.gpu.total + increment, cpuTotal: current.cpu.total + increment,
    memoryGiBTotal: current.memoryGiB.total + increment, storageGiBTotal: current.storageGiB.total + increment,
    dailyRentalMaxDays: current.dailyRentalMaxDays,
  });
}

function overlap(start, end, from, to) {
  const low = start > from ? start : from;
  const high = end < to ? end : to;
  return high > low ? high - low : 0n;
}

async function walletFacts(from, to) {
  return (await pool.query(`SELECT t.id,t.kind,t.target_user_id AS user_id,t.amount_minor,t.rental_id AS order_id,
    t.original_transaction_id,o.kind AS original_kind,-e.amount_minor AS spend
    FROM wallet_transactions t JOIN wallet_entries e ON e.transaction_id=t.id AND e.side='wallet'
    LEFT JOIN wallet_transactions o ON o.id=t.original_transaction_id
    WHERE t.occurred_at >= $1::timestamptz AND t.occurred_at < $2::timestamptz
      AND (t.kind<>'initial_grant' AND o.kind IS DISTINCT FROM 'initial_grant')`, [from, to])).rows;
}

const sum = (items, select) => items.reduce((total, item) => total + BigInt(select(item)), 0n);

test('真实三模式订单、日租切换、存储交接和容量型号变更按独立事件复算', { timeout: 90000 }, async () => {
  const before = await configuredServer('s01');
  const newModel = 'RTX 4090 测试型号';
  const fromTime = await clock();
  const hourly = await buy(alice, 'hour');
  const daily = await buy(bob, 'day');
  const cardless = await buy(alice, 'none', { storageGiB: 500 });
  const runtimeSwitch = await successful(`/student/rentals/${daily.id}/runtime`, bob, { runState: 'stopped', runtimeVersion: '1' });
  assert.equal(runtimeSwitch.runState, 'stopped');
  const changed = await changeServer('s01', newModel, 4);
  assert.equal(changed.server.gpuModel, newModel);
  await delay(4000);
  const activeDaily = await buy(bob, 'day');
  await end(alice, hourly);
  await end(alice, cardless);
  const emergencyResult = await emergency(daily);
  assert.ok(BigInt(emergencyResult.refundedMinor) > 0n);
  const normalDaily = await buy(bob, 'day');
  const normalResult = await end(bob, normalDaily, 'terminate');
  assert.ok(BigInt(normalResult.refundedMinor) > 0n);
  const restored = await buy(alice, 'none', { instanceId: cardless.instanceId, storageGiB: 600 });
  assert.equal(restored.instanceId, cardless.instanceId);
  await end(alice, restored);
  await successful('/student/rentals/' + restored.instanceId + '/delete-retained', alice, { confirm: true });
  const dailyPrepay = (await pool.query("SELECT id FROM wallet_transactions WHERE rental_id=$1 AND kind='daily_prepay'", [daily.id])).rows[0];
  await successful('/admin/reconciliation/corrections', admin,
    { originalTransactionId: dailyPrepay.id, reason: '验收追加冲正', evidence: 'ANALYTICS-FIXTURE-REVERSAL' });
  const hourCharge = (await pool.query("SELECT id,amount_minor FROM wallet_transactions WHERE rental_id=$1 AND kind='rental_charge'", [hourly.id])).rows[0];
  await successful('/admin/reconciliation/corrections', admin,
    { originalTransactionId: hourCharge.id, reason: '验收冲正小时费用', evidence: 'ANALYTICS-FIXTURE-HOUR-REVERSAL' });
  const toTime = await clock();
  const from = microseconds(fromTime);
  const to = microseconds(toTime);
  const orders = await sourceOrders('s01');
  const when = row => microseconds(row.starts_at);
  const endAt = row => row.ended_at ? microseconds(row.ended_at) : to;
  const releasedAt = row => row.released_at ? microseconds(row.released_at) : to;
  const actual = await report({ from: fromTime, to: toTime, serverId: 's01' });
  assert.equal(actual.coverage.status, 'complete');
  assert.equal(actual.summary.rentalCount, 6);
  assert.equal(actual.summary.normalEnds, 4);
  assert.equal(actual.summary.emergencyEnds, 1);
  assert.equal(secondsAsMicroseconds(actual.summary.durationSeconds), sum(orders, row => endAt(row) - when(row)));
  assert.deepEqual(new Set(actual.detail.items.map(row => row.id)), new Set(orders.map(row => row.id)));
  assert.deepEqual(Object.fromEntries(actual.endReasons.map(row => [row.reason, [row.endKind, row.count]])), {
    emergency: ['emergency', 1], shutdown: ['normal', 3], terminate: ['normal', 1],
  });
  assert.deepEqual(new Set(actual.modes.map(row => row.mode)), new Set(['hour', 'day', 'none']));
  for (const mode of actual.modes) {
    const cohort = orders.filter(row => row.mode === mode.mode);
    assert.equal(mode.rentalCount, cohort.length);
    assert.equal(secondsAsMicroseconds(mode.durationSeconds), sum(cohort, row => endAt(row) - when(row)));
  }

  const modelChange = (await pool.query(`SELECT ${utc('occurred_at')} AS at FROM catalog_admin_audit
    WHERE server_id='s01' AND reason='统计核对型号及容量'`)).rows[0].at;
  const change = microseconds(modelChange);
  assert.ok(change > from && change < to);
  assert.equal(orders.find(row => row.id === activeDaily.id).end_reason, null);
  const modelByOrder = Object.fromEntries(actual.detail.items.map(row => [row.id, row.gpuModel]));
  for (const row of orders) assert.equal(modelByOrder[row.id], when(row) < change ? before.gpuModel : newModel);
  assert.deepEqual(Object.fromEntries(actual.models.map(row => [row.gpuModel, row.rentalCount])), { [before.gpuModel]: 3, [newModel]: 3 });
  const baseline = (await pool.query("SELECT * FROM rental_capacity_baseline WHERE server_id='s01'")).rows[0];
  for (const [dimension, field] of [['gpu', 'gpu'], ['cpu', 'cpu'], ['memoryGiB', 'memory_gib']]) {
    const total = BigInt(before[dimension].total);
    const expectedOccupied = BigInt(baseline[field]) * (to - from) + sum(orders, row => BigInt(row[field]) * (releasedAt(row) - when(row)));
    const expectedTotal = total * (to - from) + 4n * (to - change);
    assert.equal(secondsAsMicroseconds(actual.capacity[dimension].occupiedUnitSeconds), expectedOccupied, `${dimension} occupied`);
    assert.equal(secondsAsMicroseconds(actual.capacity[dimension].totalUnitSeconds), expectedTotal, `${dimension} total`);
    const roundedPercentage = (expectedOccupied * 200000000n + expectedTotal) / (2n * expectedTotal);
    assert.equal(secondsAsMicroseconds(actual.capacity[dimension].ratePercent), roundedPercentage, `${dimension} rate`);
  }

  const cleaned = (await pool.query(`SELECT ${utc('occurred_at')} AS at FROM retention_audit
    WHERE instance_id=$1 AND event='cleaned'`, [restored.instanceId])).rows[0];
  const cleanTime = microseconds(cleaned.at);
  const handoff = when(orders.find(row => row.id === restored.id));
  const expectedStorage = BigInt(baseline.storage_gib) * (to - from) + sum(orders, row => {
    const until = row.id === cardless.id ? handoff : row.id === restored.id ? cleanTime : to;
    return BigInt(row.storage_gib) * (until - when(row));
  });
  const expectedRetained = sum(orders.filter(row => row.ended_at), row => {
    const until = row.id === cardless.id ? handoff : row.id === restored.id ? cleanTime : to;
    return BigInt(row.storage_gib) * (until - releasedAt(row));
  });
  assert.equal(secondsAsMicroseconds(actual.capacity.storageGiB.occupiedUnitSeconds), expectedStorage);
  assert.equal(secondsAsMicroseconds(actual.capacity.storageGiB.retainedUnitSeconds), expectedRetained);
  assert.equal(secondsAsMicroseconds(actual.capacity.storageGiB.totalUnitSeconds), BigInt(before.storageGiB.total) * (to - from) + 4n * (to - change));
  assert.equal(actual.trends.length, 1, '不到一小时的窗口使用一组容量序列');
  assert.deepEqual(actual.trends[0].capacity, actual.capacity);

  for (const [gpuModel, low, high, size] of [[before.gpuModel, from, change, before.gpu.total], [newModel, change, to, before.gpu.total + 4]]) {
    const filtered = await report({ from: fromTime, to: toTime, serverId: 's01', gpuModel });
    assert.equal(filtered.summary.rentalCount, orders.filter(row => when(row) >= low && when(row) < high).length);
    assert.equal(secondsAsMicroseconds(filtered.capacity.gpu.totalUnitSeconds), BigInt(size) * (high - low));
    assert.equal(secondsAsMicroseconds(filtered.capacity.gpu.occupiedUnitSeconds), BigInt(baseline.gpu) * (high - low) +
      sum(orders, row => BigInt(row.gpu) * overlap(when(row), releasedAt(row), low, high)));
  }

  const hourlyFact = orders.find(row => row.id === hourly.id);
  const oneMicrosecondAfter = (await pool.query(`SELECT ${utc("$1::timestamptz + interval '1 microsecond'")} AS at`,
    [hourlyFact.ended_at])).rows[0].at;
  const exact = await report({ from: hourlyFact.starts_at, to: hourlyFact.ended_at, serverId: 's01', mode: 'hour' });
  assert.equal(exact.summary.rentalCount, 1, '成交发生在起点，包含在区间');
  assert.equal(exact.summary.normalEnds, 0, '结束发生在终点，不包含在区间');
  assert.equal(secondsAsMicroseconds(exact.summary.durationSeconds), endAt(hourlyFact) - when(hourlyFact));
  const terminal = await report({ from: hourlyFact.ended_at, to: oneMicrosecondAfter, serverId: 's01', mode: 'hour',
    endKind: 'normal', endReason: 'shutdown' });
  assert.equal(terminal.summary.rentalCount, 0);
  assert.equal(terminal.summary.normalEnds, 1);
  assert.equal(secondsAsMicroseconds(terminal.summary.durationSeconds), 0n);

  const wallet = await walletFacts(fromTime, toTime);
  const cash = (kind, pred = () => true) => sum(wallet.filter(row => row.kind === kind && pred(row)), row => row.amount_minor);
  const recognizes = (await pool.query(`SELECT sum(amount_minor)::text AS total FROM rental_day_recognition_entries
    WHERE account='revenue' AND occurred_at>=$1::timestamptz AND occurred_at<$2::timestamptz`, [fromTime, toTime])).rows[0].total;
  const emergencyAudit = (await pool.query('SELECT revenue_refund_minor,future_refund_minor FROM rental_emergency_actions WHERE rental_id=$1', [daily.id])).rows[0];
  const hourlyCharges = cash('rental_charge', row => row.order_id === hourly.id);
  const cardlessCharges = cash('rental_charge', row => row.order_id === cardless.id || row.order_id === restored.id);
  assert.ok(hourlyCharges > 0n && cardlessCharges > 0n);
  assert.ok(BigInt(recognizes) > 0n && BigInt(emergencyAudit.revenue_refund_minor) > 0n && BigInt(emergencyAudit.future_refund_minor) > 0n);
  assert.equal(BigInt(actual.revenue.dayRecognizedMinor), BigInt(recognizes));
  assert.equal(BigInt(actual.revenue.hourMinor), hourlyCharges);
  assert.equal(BigInt(actual.revenue.noneMinor), cardlessCharges);
  assert.equal(BigInt(actual.revenue.dailyPrepayMinor), cash('daily_prepay'));
  assert.equal(BigInt(actual.revenue.emergencyRevenueRefundMinor), BigInt(emergencyAudit.revenue_refund_minor));
  assert.equal(BigInt(actual.revenue.emergencyFutureRefundMinor), BigInt(emergencyAudit.future_refund_minor));
  assert.equal(BigInt(actual.revenue.normalDeferredRefundMinor), cash('daily_refund', row => row.order_id === normalDaily.id));
  assert.equal(BigInt(actual.revenue.recognizedCompensationMinor), -BigInt(hourCharge.amount_minor));
  assert.equal(BigInt(actual.summary.revenueMinor), BigInt(recognizes) - BigInt(emergencyAudit.revenue_refund_minor) +
    hourlyCharges + cardlessCharges - BigInt(hourCharge.amount_minor));
  assert.equal(BigInt(actual.summary.netSpendMinor), sum(wallet, row => row.spend));
  const users = await report({ from: fromTime, to: toTime, serverId: 's01', section: 'users' });
  assert.deepEqual(new Set(users.detail.items.map(row => row.userId)), new Set([alice.id, bob.id]));
  for (const user of users.detail.items) {
    assert.equal(BigInt(user.netSpendMinor), sum(wallet.filter(row => row.user_id === user.userId), row => row.spend));
  }
  const ledger = await report({ from: fromTime, to: toTime, serverId: 's01', section: 'ledger' });
  const reversal = ledger.detail.items.find(row => row.originalTransactionId === dailyPrepay.id);
  assert.equal(reversal.kind, 'reversal');
  assert.equal(reversal.orderId, daily.id);
  assert.equal(BigInt(reversal.walletSpendMinor), -cash('daily_prepay', row => row.id === dailyPrepay.id));
  assert.equal(sum(ledger.detail.items, row => row.walletSpendMinor), BigInt(actual.summary.netSpendMinor));
  assert.equal(sum(ledger.detail.items, row => row.revenueMinor), BigInt(actual.summary.revenueMinor));

  assert.deepEqual((await pool.query('SELECT * FROM reconciliation_findings()')).rows, []);
});

test('私有镜像聚合账款只进入全平台口径，可按流水复核且不展示内容', { timeout: 60000 }, async () => {
  const from = await clock();
  const order = await buy(bob, 'none', { serverId: 's02', storageGiB: 500 });
  const imageName = '仅测试所有者可读的镜像名称';
  const image = await successful('/student/images', bob, { instanceId: order.instanceId, name: imageName });
  assert.ok(image.id);
  await delay(4800);
  const billing = await runtime.query('SELECT image_bill($1) AS result', [bob.id]);
  assert.ok(BigInt(billing.rows[0].result.chargedMinor) > 0n);
  const to = await clock();
  const wallet = await walletFacts(from, to);
  const imageCharge = wallet.find(row => row.kind === 'image_charge');
  assert.ok(imageCharge && BigInt(imageCharge.amount_minor) > 0n);
  const all = await report({ from, to, section: 'ledger' });
  const imageLine = all.detail.items.find(row => row.id === imageCharge.id);
  assert.equal(imageLine.orderId, null);
  assert.equal(imageLine.userId, bob.id);
  assert.equal(BigInt(imageLine.walletSpendMinor), BigInt(imageCharge.amount_minor));
  assert.equal(BigInt(all.revenue.imageMinor), BigInt(imageCharge.amount_minor));
  assert.equal(BigInt(all.summary.netSpendMinor), sum(wallet, row => row.spend));
  assert.equal(JSON.stringify(all).includes(imageName), false);
  assert.equal(JSON.stringify(all).includes(image.id), false);
  const filtered = await report({ from, to, serverId: 's02', section: 'ledger' });
  assert.equal(BigInt(filtered.revenue.imageMinor), 0n);
  assert.equal(filtered.detail.items.some(row => row.id === imageCharge.id), false);
  await end(bob, order);
});

test('日租到期后 Worker 延迟处理，权益结束和真实释放分别进入报表', async () => {
  const order = await buy(alice, 'day');
  const backdate = await pool.connect();
  try {
    await backdate.query('BEGIN');
    const offset = (await backdate.query(`SELECT (clock_timestamp()-interval '0.5 seconds'-scheduled_end_at)::text AS period
      FROM hourly_rentals WHERE id=$1`, [order.id])).rows[0].period;
    // Backdate the fact set in the isolated fixture. The actual expiry uses the restricted worker entry point.
    await backdate.query("SET LOCAL session_replication_role='replica'");
    await backdate.query(`UPDATE hourly_rentals SET starts_at=starts_at+$2::interval,
      scheduled_end_at=scheduled_end_at+$2::interval,paid_through=paid_through+$2::interval,
      accounted_through=accounted_through+$2::interval WHERE id=$1`, [order.id, offset]);
    await backdate.query(`UPDATE rental_day_blocks SET starts_at=starts_at+$2::interval,ends_at=ends_at+$2::interval
      WHERE rental_id=$1`, [order.id, offset]);
    await backdate.query('UPDATE rental_day_recognition_entries SET occurred_at=occurred_at+$2::interval WHERE rental_id=$1', [order.id, offset]);
    await backdate.query("UPDATE rental_audit SET occurred_at=occurred_at+$2::interval WHERE rental_id=$1 AND event='purchase'", [order.id, offset]);
    await backdate.query("UPDATE wallet_transactions SET occurred_at=occurred_at+$2::interval WHERE rental_id=$1 AND kind='daily_prepay'", [order.id, offset]);
    await backdate.query(`UPDATE wallet_audit a SET occurred_at=t.occurred_at FROM wallet_transactions t
      WHERE a.transaction_id=t.id AND t.rental_id=$1 AND t.kind='daily_prepay'`, [order.id]);
    await backdate.query("SET LOCAL session_replication_role='origin'");
    assert.deepEqual((await backdate.query('SELECT * FROM reconciliation_findings()')).rows, []);
    await backdate.query('COMMIT');
  } finally {
    await backdate.query('ROLLBACK');
    backdate.release();
  }
  await worker.query('SELECT rental_process_due($1)', [order.id]);
  const fact = (await sourceOrders('s01')).find(row => row.id === order.id);
  assert.equal(fact.end_reason, 'expired');
  const ending = microseconds(fact.ended_at);
  const releasing = microseconds(fact.released_at);
  assert.ok(releasing > ending);
  const actual = await report({ from: fact.ended_at, to: await clock(), serverId: 's01', mode: 'day',
    endKind: 'normal', endReason: 'expired' });
  assert.equal(actual.summary.normalEnds, 1);
  assert.equal(actual.summary.rentalCount, 0);
  assert.equal(secondsAsMicroseconds(actual.summary.durationSeconds), 0n);
  assert.equal(secondsAsMicroseconds(actual.capacity.gpu.occupiedUnitSeconds), releasing - ending);
  assert.equal(actual.detail.items[0].id, order.id);
  assert.ok(actual.detail.items[0].releaseAuditId);
  assert.deepEqual((await pool.query('SELECT * FROM reconciliation_findings()')).rows, []);
});

test('管理员查询不写业务状态，非法输入、学生和失效会话拒绝，历史缺口不冒充零容量', async () => {
  const outsider = await account('admin');
  const old = { from: '2000-01-01T00:00:00Z', to: '2000-01-02T00:00:00Z', serverId: 's01' };
  const path = analyticsPath + '?' + new URLSearchParams(old);
  assert.equal((await request(path)).status, 401);
  assert.equal((await request(path, alice)).status, 403);
  assert.equal((await request(analyticsPath + '?from=2026-02-30T00%3A00%3A00Z', admin)).status, 400);
  assert.equal((await request(analyticsPath + '?mode=quarter', admin)).status, 400);
  assert.equal((await request(analyticsPath + '?section=anything', admin)).status, 400);
  assert.equal((await request(analyticsPath + '?from=' + encodeURIComponent(old.to) + '&to=' + encodeURIComponent(old.from), admin)).status, 400);
  await assert.rejects(runtime.query('SELECT * FROM operations_analytics_publication LIMIT 1'), { code: '42501' });
  for (const helper of ['operations_analytics_config', 'operations_analytics_rentals']) {
    await assert.rejects(runtime.query(`SELECT * FROM ${helper}(pg_current_snapshot(), 'isolated-test') LIMIT 1`),
      { code: '42501' });
  }
  await assert.rejects(runtime.query(`SELECT operations_analytics($1,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,
    'rentals',NULL,NULL)`, [alice.id]), { code: '42501' });
  assert.equal((await request(path, outsider)).status, 200);
  await pool.query('UPDATE auth_users SET disabled_at=clock_timestamp() WHERE id=$1', [outsider.id]);
  assert.equal((await request(path, outsider)).status, 401);

  const tables = ['hourly_rentals', 'rental_allocations', 'rental_day_blocks', 'rental_day_recognition_entries',
    'wallet_transactions', 'wallet_entries', 'wallet_accounts', 'server_capacity', 'reconciliation_holds', 'private_images',
    'image_accounts', 'operations_analytics_publication'];
  const businessDigest = async () => Promise.all(tables.map(async table => (await pool.query(`SELECT
    md5(string_agg(to_jsonb(row)::text,'|' ORDER BY to_jsonb(row)::text)) AS digest FROM ${table} row`)).rows[0].digest));
  const state = await businessDigest();
  const noHistory = await report(old);
  assert.equal(noHistory.coverage.status, 'no-data');
  assert.equal(noHistory.summary.rentalCount, 0);
  assert.deepEqual(noHistory.detail.items, []);
  assert.equal(noHistory.capacity.gpu.totalUnitSeconds, null);
  assert.equal(noHistory.capacity.gpu.occupiedUnitSeconds, null);
  assert.equal(noHistory.capacity.gpu.ratePercent, null);
  const rangeStart = (await pool.query(`SELECT ${utc("applied_at - interval '60 seconds'")} AS from_time,
    ${utc('applied_at')} AS coverage_time, ${utc("applied_at + interval '0.5 seconds'")} AS to_time
    FROM schema_migrations WHERE name='013_rental_purchase.sql'`)).rows[0];
  const partial = await report({ from: rangeStart.from_time, to: rangeStart.to_time, serverId: 's01' });
  const coverageAt = microseconds(rangeStart.coverage_time);
  const partialUntil = microseconds(rangeStart.to_time);
  const paidOccupancy = (await sourceOrders('s01')).reduce((total, order) => total + BigInt(order.gpu) * overlap(
    microseconds(order.starts_at), order.released_at ? microseconds(order.released_at) : partialUntil,
    coverageAt, partialUntil), 0n);
  assert.equal(partial.coverage.status, 'partial');
  assert.equal(secondsAsMicroseconds(partial.capacity.gpu.totalUnitSeconds), 8n * 500000n);
  assert.equal(secondsAsMicroseconds(partial.capacity.gpu.occupiedUnitSeconds), 5n * 500000n + paidOccupancy);
  assert.equal(partial.summary.rentalCount, 0);
  assert.deepEqual(await businessDigest(), state);

  const recent = (await pool.query(`SELECT ${utc("clock_timestamp() - interval '1 second'")} AS at`)).rows[0].at;
  await pool.query("UPDATE server_capacity SET config_revision=config_revision+1 WHERE id='s01'");
  try {
    const missingConfiguration = await report({ from: recent, to: await clock(), serverId: 's01' });
    assert.equal(missingConfiguration.coverage.status, 'partial');
    assert.equal(missingConfiguration.capacity.gpu.totalUnitSeconds, null);
    assert.equal(missingConfiguration.capacity.gpu.ratePercent, null);
    assert.ok(secondsAsMicroseconds(missingConfiguration.summary.durationSeconds) > 0n, '配置证据缺口不丢弃已有订单');
  } finally {
    await pool.query("UPDATE server_capacity SET config_revision=config_revision-1 WHERE id='s01'");
  }
});

test('105 个真实订单稳定游标跨页，精确顺序与范围快照可重放', { timeout: 180000 }, async () => {
  const from = await clock();
  for (let index = 0; index < 105; index++) {
    const owner = index % 2 ? alice : bob;
    const order = await buy(owner, 'none', { serverId: 's03' });
    await end(owner, order);
  }
  const date = await clock();
  const future = new Date(Date.parse(date) + 60000).toISOString();
  const filters = { from, to: future, serverId: 's03', mode: 'none', section: 'rentals' };
  const oracle = (await sourceOrders('s03')).map(order => order.id);
  assert.equal(oracle.length, 105);
  // Execute the same purchase function as the HTTP endpoint but delay commit until the first report has had time to take its snapshot.
  const quote = await successful('/student/rentals/quote/s03?mode=none&gpu=0&cpu=1&memoryGiB=1&storageGiB=2', alice);
  const held = await runtime.connect();
  let first, lateOrder;
  try {
    await held.query('BEGIN');
    const result = await held.query(`SELECT rental_purchase($1,'s03',0,1,1,2,$2::bigint,$3::bigint,$4,$5,NULL::integer) AS order_data`,
      [alice.id, quote.priceVersionId, quote.templateVersionId, randomBytes(32), randomBytes(32)]);
    lateOrder = result.rows[0].order_data;
    first = await Promise.race([report(filters), delay(5000, undefined, { ref: false }).then(() => {
      throw new Error('只读报表不应等待购买事务提交');
    })]);
    await held.query('COMMIT');
  } finally {
    await held.query('ROLLBACK');
    held.release();
  }
  assert.equal(first.summary.rentalCount, 105);
  assert.equal(first.detail.items.length, 50);
  assert.ok(first.detail.nextCursor);

  const mismatch = analyticsPath + '?' + new URLSearchParams({ ...filters, mode: 'day', cursor: first.detail.nextCursor });
  assert.equal((await request(mismatch, admin)).status, 400);
  const differentSection = analyticsPath + '?' + new URLSearchParams({ ...filters, section: 'users', cursor: first.detail.nextCursor });
  assert.equal((await request(differentSection, admin)).status, 400);
  const inserted = await buy(alice, 'none', { serverId: 's03' });
  await end(alice, inserted);
  await changeServer('s03', '型号只在刷新后的报表出现', 1);
  const later = await report(filters);
  assert.equal(later.summary.rentalCount, 107);
  assert.ok(later.choices.gpuModels.includes('型号只在刷新后的报表出现'));

  const items = [...first.detail.items];
  let cursor = first.detail.nextCursor;
  for (const length of [50, oracle.length - 100]) {
    const next = await report({ ...filters, cursor });
    assert.deepEqual(next.summary, first.summary);
    assert.deepEqual(next.capacity, first.capacity);
    assert.deepEqual(next.choices.gpuModels, first.choices.gpuModels);
    assert.equal(next.range.asOf, first.range.asOf);
    assert.equal(next.detail.items.length, length);
    items.push(...next.detail.items);
    cursor = next.detail.nextCursor;
  }
  assert.equal(cursor, null);
  assert.deepEqual(items.map(item => item.id), oracle);
  assert.equal(items.some(item => item.id === inserted.id), false);
  assert.equal(items.some(item => item.id === lateOrder.id), false);
  const replay = await report({ ...filters, cursor: first.detail.firstCursor });
  assert.deepEqual(replay.range, first.range);
  assert.deepEqual(replay.summary, first.summary);
  assert.deepEqual(replay.capacity, first.capacity);
  assert.deepEqual(replay.detail.items, first.detail.items);
});

before(async () => {
  const address = new URL(input);
  address.pathname = '/postgres';
  maintenance = new pg.Client({ connectionString: address.href });
  await maintenance.connect();
  await maintenance.query(`CREATE DATABASE ${database}`);
  address.pathname = '/' + database;
  pool = new pg.Pool({ connectionString: address.href });
  execFileSync(process.execPath, ['scripts/migrate.mjs'],
    { env: { ...process.env, MIGRATION_DATABASE_URL: address.href }, stdio: 'pipe' });
  const secret = randomBytes(32).toString('hex');
  await pool.query(`CREATE ROLE ${runtimeRole} LOGIN PASSWORD '${secret}'`);
  await pool.query(`GRANT gridline_runtime TO ${runtimeRole}`);
  await pool.query(`CREATE ROLE ${workerRole} LOGIN PASSWORD '${secret}'`);
  await pool.query(`GRANT gridline_rental_worker TO ${workerRole}`);
  address.password = secret;
  address.username = workerRole;
  worker = new pg.Pool({ connectionString: address.href });
  address.username = runtimeRole;
  runtime = new pg.Pool({ connectionString: address.href });
  process.env.DATABASE_URL = address.href;
  process.env.APP_ORIGIN = origin;
  process.env.SESSION_SECRET = randomBytes(48).toString('hex');
  process.env.OPERATIONAL_AUDIT_DIR = auditDir;
  process.env.ENABLE_INTERNAL_RENTAL = 'true';
  process.env.ENABLE_INTERNAL_DAILY_RENTAL = 'true';
  process.env.ENABLE_INTERNAL_IMAGES = 'true';
  const { start } = await import('../apps/api/dist/main.js');
  app = await start(0);
  base = await app.getUrl();
  admin = await account('admin');
  alice = await account('student', 1_000_000);
  bob = await account('student', 1_000_000);
  await pool.query('INSERT INTO auth_emergency_grants(user_id,granted_by) VALUES($1,$1)', [admin.id]);
});

after(async () => {
  try {
    await app?.close();
    await runtime?.end();
    await worker?.end();
    await pool?.end();
    if (maintenance) {
      await maintenance.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
      await maintenance.query(`DROP ROLE IF EXISTS ${runtimeRole}, ${workerRole}`);
    }
  } finally {
    await maintenance?.end();
    rmSync(auditDir, { recursive: true, force: true });
  }
});
