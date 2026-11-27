import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID, scrypt as scryptCallback } from 'node:crypto';
import { setTimeout } from 'node:timers';
import pg from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) throw new Error('钱包集成测试要求独立 PostgreSQL 18 TEST_DATABASE_URL');
process.env.APP_ORIGIN = 'http://localhost:5173';
process.env.SESSION_SECRET = 'integration-test-only-'.repeat(3);
let pool, runtime, app, base, role, admin, student, other;
const password = 'TestPassword-2026!';
async function seed(email, roleName) {
  const id = randomUUID(), salt = randomBytes(32);
  const encoded = await new Promise((resolve, reject) => scryptCallback(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (err, data) => err ? reject(err) : resolve(data)));
  await pool.query('INSERT INTO auth_users(id,email,password_hash) VALUES ($1,$2,$3)', [id, email, `scrypt$16384$8$1$${salt.toString('base64')}$${encoded.toString('base64')}`]);
  await pool.query('INSERT INTO auth_user_roles(user_id,role) VALUES ($1,$2)', [id, roleName]);
  return { id, email };
}
async function call(path, { method = 'GET', session, body, key, csrf } = {}) {
  const headers = { Origin: 'http://localhost:5173' };
  if (session) headers.Cookie = session.cookie;
  if (csrf ?? session?.csrfToken) headers['X-CSRF-Token'] = csrf ?? session.csrfToken;
  if (body) headers['Content-Type'] = 'application/json';
  if (key) headers['Idempotency-Key'] = key;
  const response = await fetch(`${base}/api/v1${path}`, { method, headers, body: body && JSON.stringify(body) });
  return { status: response.status, data: await response.json(), headers: response.headers };
}
async function signIn(user) {
  const bootstrap = await call('/auth/csrf');
  const cookie = bootstrap.headers.getSetCookie()[0].split(';')[0];
  const headers = { Cookie: cookie, Origin: 'http://localhost:5173', 'X-CSRF-Token': bootstrap.data.csrfToken, 'Content-Type': 'application/json' };
  const response = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers, body: JSON.stringify({ email: user.email, password }) });
  const data = await response.json();
  assert.equal(response.status, 201);
  return { cookie: response.headers.getSetCookie()[0].split(';')[0], csrfToken: data.csrfToken };
}
const body = (targetUserId, amountMinor = '12501', reason = '本学期初始模拟币') => ({ targetUserId, amountMinor, reason });
const count = async table => Number((await pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n);

before(async () => {
  pool = new pg.Pool({ connectionString: databaseUrl });
  assert.match((await pool.query('SELECT current_database() AS name')).rows[0].name, /_test$/);
  execFileSync(process.execPath, ['scripts/migrate.mjs'], { env: { ...process.env, MIGRATION_DATABASE_URL: databaseUrl }, stdio: 'pipe' });
  await pool.query('TRUNCATE auth_audit,auth_login_attempts,auth_sessions,auth_emergency_grants,auth_user_roles,auth_users CASCADE');
  role = `gridline_wallet_it_${randomBytes(6).toString('hex')}`;
  const secret = randomBytes(32).toString('hex');
  await pool.query(`CREATE ROLE ${role} LOGIN PASSWORD '${secret}'`);
  await pool.query(`GRANT gridline_runtime TO ${role}`);
  const url = new URL(databaseUrl); url.username = role; url.password = secret;
  process.env.DATABASE_URL = url.toString();
  runtime = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  admin = await seed('wallet-admin@example.test', 'admin');
  student = await seed('wallet-student@example.test', 'student');
  other = await seed('wallet-other@example.test', 'student');
  const { start } = await import('../apps/api/dist/main.js');
  app = await start(0); base = await app.getUrl();
});
after(async () => {
  if (app) await app.close();
  if (runtime) await runtime.end();
  if (pool) { if (role) await pool.query(`DROP ROLE ${role}`); await pool.end(); }
});

test('管理员发放精确整数最小单位，双分录零和、快照与审计同提交，本人可见', async () => {
  const a = await signIn(admin), s = await signIn(student);
  const response = await call('/admin/wallet/grants', { method: 'POST', session: a, key: randomUUID(), body: body(student.id) });
  assert.equal(response.status, 201);
  assert.equal(response.data.amountMinor, '12501');
  assert.equal(response.data.balanceBeforeMinor, '0');
  assert.equal(response.data.balanceAfterMinor, '12501');
  assert.equal((await call('/wallet/me', { session: s })).data.balanceMinor, '12501');
  const entries = (await pool.query('SELECT side,amount_minor FROM wallet_entries WHERE transaction_id=$1 ORDER BY side', [response.data.id])).rows;
  assert.deepEqual(entries.map(x => x.amount_minor), ['-12501', '12501']);
  assert.equal(entries.reduce((sum, x) => sum + BigInt(x.amount_minor), 0n), 0n);
  const audit = (await pool.query('SELECT actor_user_id,target_user_id,reason,balance_before_minor,balance_after_minor FROM wallet_audit WHERE transaction_id=$1', [response.data.id])).rows[0];
  assert.equal(audit.actor_user_id, admin.id); assert.equal(audit.target_user_id, student.id);
  assert.equal(audit.reason, body(student.id).reason); assert.equal(audit.balance_after_minor, '12501');
  assert.equal((await call('/admin/wallet/records', { session: a })).data.records[0].id, response.data.id);
});

test('同键重试返回原结果，同键改体 409；不同键并发累加且同键并发仅一次', async () => {
  const a = await signIn(admin);
  const key = randomUUID(), request = { method: 'POST', session: a, key, body: body(student.id, '101') };
  const results = await Promise.all(Array.from({ length: 8 }, () => call('/admin/wallet/grants', request)));
  assert.ok(results.every(x => x.status === 201 && x.data.id === results[0].data.id));
  const changed = await call('/admin/wallet/grants', { ...request, body: body(student.id, '102') });
  assert.equal(changed.status, 409); assert.equal(changed.data.code, 'IDEMPOTENCY_CONFLICT');
  const before = await count('wallet_transactions');
  const different = await Promise.all(Array.from({ length: 5 }, () => call('/admin/wallet/grants', {
    method: 'POST', session: a, key: randomUUID(), body: body(student.id, '1'),
  })));
  assert.ok(different.every(x => x.status === 201));
  assert.equal(await count('wallet_transactions'), before + 5);
  assert.equal((await call('/wallet/me', { session: await signIn(student) })).data.balanceMinor, '12607');
});

test('学生写、跨人读、缺 CSRF、非法金额和不存在用户均无副作用', async () => {
  const a = await signIn(admin), s = await signIn(student);
  const before = await count('wallet_transactions');
  assert.equal((await call('/admin/wallet/grants', { method: 'POST', session: s, key: randomUUID(), body: body(student.id) })).status, 403);
  assert.equal((await call('/admin/wallet/records', { session: s })).status, 403);
  assert.equal((await call(`/wallet/users/${other.id}`, { session: s })).status, 403);
  assert.equal((await call(`/wallet/users/${student.id}`, { session: a })).status, 403);
  for (const amountMinor of [0, -1, 1.5, '0', '1.5', '9007199254740992', '1e3']) {
    const result = await call('/admin/wallet/grants', { method: 'POST', session: a, key: randomUUID(), body: body(student.id, amountMinor) });
    assert.equal(result.status, 400);
  }
  assert.equal((await call('/admin/wallet/grants', { method: 'POST', session: a, key: randomUUID(), body: body(randomUUID()) })).status, 404);
  assert.equal((await call('/admin/wallet/grants', { method: 'POST', session: a, key: randomUUID(), body: body(student.id, '1', ' ') })).status, 400);
  const noCsrf = await call('/admin/wallet/grants', { method: 'POST', session: { cookie: a.cookie }, csrf: '', key: randomUUID(), body: body(student.id) });
  assert.equal(noCsrf.status, 403);
  assert.equal(await count('wallet_transactions'), before);
});

test('数据库约束拒绝分录缺失、余额孤立更新和已过账篡改；失败事务完整回滚', async () => {
  const before = await count('wallet_transactions');
  await assert.rejects(runtime.query('UPDATE wallet_accounts SET balance_minor=balance_minor+1 WHERE user_id=$1', [student.id]), /snapshot/);
  await assert.rejects(runtime.query('UPDATE wallet_entries SET amount_minor=1'), /permission denied/);
  await assert.rejects(runtime.query('DELETE FROM wallet_entries'), /permission denied/);
  await assert.rejects(runtime.query('UPDATE wallet_audit SET reason=$1', ['tamper']), /permission denied/);
  await assert.rejects(pool.query('UPDATE wallet_entries SET amount_minor=1'), /immutable/);
  await assert.rejects(pool.query('DELETE FROM wallet_entries'), /immutable/);
  await assert.rejects(pool.query('UPDATE wallet_transactions SET reason=$1', ['tamper']), /immutable/);
  await assert.rejects(pool.query('DELETE FROM wallet_audit'), /immutable/);
  await assert.rejects(runtime.query('ALTER TABLE wallet_entries DISABLE TRIGGER wallet_entries_immutable'), /permission denied|must be owner/);
  const client = await runtime.connect();
  try {
    await client.query('BEGIN');
    await client.query('UPDATE wallet_accounts SET balance_minor=balance_minor+1 WHERE user_id=$1', [student.id]);
    await assert.rejects(client.query('COMMIT'), /snapshot/);
  } finally { client.release(); }
  assert.equal(await count('wallet_transactions'), before);
  assert.equal((await pool.query('SELECT balance_minor FROM wallet_accounts WHERE user_id=$1', [student.id])).rows[0].balance_minor, '12607');
});

test('审计写入故障使 API 整笔回滚；数据库拒绝单笔不平账的过账', async () => {
  const a = await signIn(admin);
  const before = await count('wallet_transactions');
  const balanceBefore = (await pool.query('SELECT balance_minor FROM wallet_accounts WHERE user_id=$1', [student.id])).rows[0].balance_minor;
  await pool.query(`CREATE FUNCTION wallet_test_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'injected audit failure'; END $$`);
  await pool.query('CREATE TRIGGER wallet_test_fail_audit BEFORE INSERT ON wallet_audit FOR EACH ROW EXECUTE FUNCTION wallet_test_fail_audit()');
  try {
    const response = await call('/admin/wallet/grants', { method: 'POST', session: a, key: randomUUID(), body: body(student.id, '1') });
    assert.equal(response.status, 500);
    assert.equal(await count('wallet_transactions'), before);
    assert.equal((await pool.query('SELECT balance_minor FROM wallet_accounts WHERE user_id=$1', [student.id])).rows[0].balance_minor, balanceBefore);
  } finally {
    await pool.query('DROP TRIGGER wallet_test_fail_audit ON wallet_audit');
    await pool.query('DROP FUNCTION wallet_test_fail_audit()');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const id = randomUUID(), at = new Date();
    await client.query(`INSERT INTO wallet_transactions(id,kind,target_user_id,actor_user_id,amount_minor,reason,occurred_at,wallet_sequence)
      VALUES ($1,'initial_grant',$2,$3,1,'bad ledger',$4,(SELECT last_sequence+1 FROM wallet_accounts WHERE user_id=$2))`, [id, student.id, admin.id, at]);
    await client.query("INSERT INTO wallet_entries(transaction_id,side,user_id,amount_minor) VALUES ($1,'wallet',$2,1)", [id, student.id]);
    await client.query(`INSERT INTO wallet_audit(id,transaction_id,actor_user_id,target_user_id,reason,
      balance_before_minor,balance_after_minor,request_id,occurred_at) VALUES ($1,$2,$3,$4,'bad ledger',$5,$5,$6,$7)`,
    [randomUUID(), id, admin.id, student.id, balanceBefore, randomUUID(), at]);
    await client.query('INSERT INTO wallet_idempotency(key_hash,request_hash,transaction_id,result) VALUES ($1,$2,$3,$4)',
      [randomBytes(32), randomBytes(32), id, JSON.stringify({ id })]);
    await assert.rejects(client.query('COMMIT'), /inconsistent|balanced/);
  } finally { client.release(); }
  assert.equal(await count('wallet_transactions'), before);
});

test('冲正追加反向双分录，历史不变，重复冲正或透支拒绝', async () => {
  const a = await signIn(admin);
  const grant = await call('/admin/wallet/grants', { method: 'POST', session: a, key: randomUUID(), body: body(other.id, '500') });
  assert.equal(grant.status, 201);
  const reversed = await call('/admin/wallet/reversals', { method: 'POST', session: a, key: randomUUID(), body: { ...body(other.id, '500', '误发冲正'), originalTransactionId: grant.data.id } });
  assert.equal(reversed.status, 201);
  assert.equal(reversed.data.balanceAfterMinor, '0');
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM wallet_transactions WHERE target_user_id=$1', [other.id])).rows[0].n, 2);
  const again = await call('/admin/wallet/reversals', { method: 'POST', session: a, key: randomUUID(), body: { ...body(other.id, '500', '重复'), originalTransactionId: grant.data.id } });
  assert.equal(again.status, 409);
  const owned = await call('/wallet/me/records', { session: await signIn(other) });
  assert.deepEqual(owned.data.records.map(row => row.amountMinor), ['-500', '500']);
  assert.equal(owned.data.records[0].reason, '误发冲正');
  assert.equal(owned.data.records[0].originalTransactionId, grant.data.id);
  assert.ok(owned.data.records.every(row => !('targetUserId' in row)));
  const adminRecords = await call('/admin/wallet/records', { session: a });
  const row = adminRecords.data.records.find(entry => entry.id === reversed.data.id);
  assert.equal(row.amountMinor, '-500'); assert.equal(row.actorUserId, admin.id);
  assert.equal(row.targetUserId, other.id); assert.equal(row.reason, '误发冲正');
  assert.equal(row.balanceBeforeMinor, '500'); assert.equal(row.balanceAfterMinor, '0');
});

test('学生禁用/角色移除与发放争锁，等待后重新核验并拒绝', async () => {
  const a = await signIn(admin);
  for (const change of ['disable', 'role']) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (change === 'disable') await client.query('UPDATE auth_users SET disabled_at=clock_timestamp() WHERE id=$1', [other.id]);
      else await client.query('DELETE FROM auth_user_roles WHERE user_id=$1', [other.id]);
      let settled = false;
      const pending = call('/admin/wallet/grants', { method: 'POST', session: a, key: randomUUID(), body: body(other.id, '1') })
        .then(value => { settled = true; return value; });
      await new Promise(resolve => setTimeout(resolve, 50));
      assert.equal(settled, false, '发放必须等待 Auth 行锁');
      await client.query('COMMIT');
      const result = await pending;
      assert.equal(result.status, 404);
      assert.equal((await call('/wallet/me', { session: await signIn(student) })).data.balanceMinor, '12607');
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
      if (change === 'disable') await pool.query('UPDATE auth_users SET disabled_at=NULL WHERE id=$1', [other.id]);
      else await pool.query("INSERT INTO auth_user_roles(user_id,role) VALUES ($1,'student')", [other.id]);
    }
  }
});

async function malformedPost(auditChanges = {}, transactionChanges = {}) {
  const client = await pool.connect();
  const current = BigInt((await pool.query('SELECT balance_minor FROM wallet_accounts WHERE user_id=$1', [student.id])).rows[0].balance_minor);
  const id = randomUUID(), at = new Date(), before = current.toString();
  const sequence = (BigInt((await pool.query('SELECT last_sequence FROM wallet_accounts WHERE user_id=$1', [student.id])).rows[0].last_sequence) + 1n).toString();
  const signed = transactionChanges.kind === 'reversal' ? -1n : 1n;
  const afterBalance = (current + signed).toString();
  try {
    await client.query('BEGIN');
    await client.query('UPDATE wallet_accounts SET balance_minor=$2,last_sequence=$3 WHERE user_id=$1', [student.id, afterBalance, sequence]);
    await client.query(`INSERT INTO wallet_transactions(id,kind,target_user_id,actor_user_id,original_transaction_id,amount_minor,reason,occurred_at,wallet_sequence)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [id, transactionChanges.kind || 'initial_grant', student.id, admin.id,
      transactionChanges.originalTransactionId || null, transactionChanges.amountMinor || '1', 'source', at, sequence]);
    await client.query("INSERT INTO wallet_entries(transaction_id,side,user_id,amount_minor) VALUES ($1,'wallet',$2,$3),($1,'platform',NULL,$4)",
      [id, student.id, signed.toString(), (-signed).toString()]);
    await client.query(`INSERT INTO wallet_audit(id,transaction_id,actor_user_id,target_user_id,reason,
      balance_before_minor,balance_after_minor,request_id,occurred_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [randomUUID(), id, auditChanges.actorUserId || admin.id, auditChanges.targetUserId || student.id,
      auditChanges.reason || 'source', auditChanges.before || before, auditChanges.after || afterBalance,
      randomUUID(), auditChanges.occurredAt || at]);
    await client.query('INSERT INTO wallet_idempotency(key_hash,request_hash,transaction_id,result) VALUES ($1,$2,$3,$4)',
      [randomBytes(32), randomBytes(32), id, JSON.stringify({ id })]);
    await assert.rejects(client.query('COMMIT'), /inconsistent|wallet audit balances|wallet sequence/);
  } finally { await client.query('ROLLBACK').catch(() => undefined); client.release(); }
}

test('真实库提交约束核验审计同人同对象、原因/时间和前后金额，冲正引用不可伪造', async () => {
  const original = (await pool.query("SELECT id FROM wallet_transactions WHERE kind='initial_grant' AND target_user_id=$1 LIMIT 1", [student.id])).rows[0].id;
  await malformedPost({ actorUserId: student.id });
  await malformedPost({ targetUserId: other.id });
  await malformedPost({ reason: 'changed' });
  await malformedPost({ occurredAt: new Date(0) });
  await malformedPost({ after: '999' });
  await malformedPost({ before: '999' });
  await malformedPost({ before: '100', after: '101' }); // 金额差合法，但不对应真实前序余额。
  // 先前发放不是同一金额：反向分录虽平账，事务仍不得提交。
  await malformedPost({}, { kind: 'reversal', originalTransactionId: original, amountMinor: '1' });
});

test('管理员/本人流水稳定游标遍历不漏不重，学生搜索超出前 500 名', async () => {
  const a = await signIn(admin), s = await signIn(student);
  await Promise.all(Array.from({ length: 52 }, () => call('/admin/wallet/grants', {
    method: 'POST', session: a, key: randomUUID(), body: body(student.id, '1', '分页验收'),
  })));
  for (const path of ['/wallet/me/records', '/admin/wallet/records']) {
    let cursor, gathered = [];
    do {
      const result = await call(`${path}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, { session: path.startsWith('/wallet') ? s : a });
      assert.equal(result.status, 200);
      assert.ok(result.data.records.length <= 50);
      gathered.push(...result.data.records);
      cursor = result.data.nextCursor;
    } while (cursor);
    assert.equal(new Set(gathered.map(row => row.id)).size, gathered.length);
    assert.ok(gathered.length >= 52);
  }
  assert.equal((await call('/admin/wallet/records?cursor=invalid', { session: a })).status, 400);
  await pool.query(`INSERT INTO auth_users(id,email,password_hash)
    SELECT gen_random_uuid(),'wallet-bulk-' || lpad(n::text,4,'0') || '@example.test',password_hash
    FROM generate_series(1,501) AS n CROSS JOIN (SELECT password_hash FROM auth_users WHERE id=$1) p`, [student.id]);
  await pool.query("INSERT INTO auth_user_roles(user_id,role) SELECT id,'student' FROM auth_users WHERE email LIKE 'wallet-bulk-%@example.test'");
  const found = await call('/admin/wallet/recipients?search=wallet-bulk-0501', { session: a });
  assert.equal(found.status, 200); assert.equal(found.data.recipients.length, 1);
  assert.match(found.data.recipients[0].email, /0501/);
  assert.equal((await call('/admin/wallet/recipients?search=%25', { session: a })).data.recipients.length, 0);
});
