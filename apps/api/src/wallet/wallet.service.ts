import { createHash, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { setTimeout } from 'node:timers/promises';
import type { Identity } from '@gridline/contracts';
import { AuthError, AuthService } from '../auth/auth.service';
import { DbService } from '../db/db.service';

type Kind = 'initial_grant' | 'reversal' | 'rental_charge' | 'daily_prepay' | 'daily_refund' | 'image_charge';
interface Posted { id: string; kind: Kind; targetUserId: string; amountMinor: string; balanceBeforeMinor: string; balanceAfterMinor: string; occurredAt: Date; reason: string; actorUserId: string; originalTransactionId: string | null }
const hash = (text: string) => createHash('sha256').update(text).digest();
const invalid = () => new AuthError(400, 'INVALID_INPUT', '金额、学生、原因或幂等键无效');
function cursorParts(value: unknown): [string, string] | null {
  if (value === undefined) return null;
  if (typeof value !== 'string' || value.length > 300) throw invalid();
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString());
    if (!Array.isArray(parsed) || parsed.length !== 2 || typeof parsed[0] !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(parsed[0]) ||
      Number.isNaN(Date.parse(parsed[0])) || typeof parsed[1] !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(parsed[1])) throw invalid();
    return [parsed[0], parsed[1]];
  } catch { throw invalid(); }
}
const nextCursor = (rows: { cursor_at: string; id: string }[]) => rows.length > 50
  ? Buffer.from(JSON.stringify([rows[49].cursor_at, rows[49].id])).toString('base64url') : null;
const orderId = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|image-[1-9][0-9]{0,18})$/i;
const billingInvalid = () => new AuthError(400, 'INVALID_INPUT', '订单筛选或分页参数无效');
function billingOrderId(value: string): boolean {
  if (!orderId.test(value)) return false;
  if (!value.toLowerCase().startsWith('image-')) return true;
  return BigInt(value.slice(6)) <= 9223372036854775807n;
}
function billingTime(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(?:Z|[+-](\d{2}):(\d{2}))$/.exec(value);
  if (!parts || !Number.isFinite(Date.parse(value))) return false;
  const year = Number(parts[1]), month = Number(parts[2]), day = Number(parts[3]);
  const leap = year % 400 === 0 || (year % 4 === 0 && year % 100 !== 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return year >= 1 && month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1] &&
    Number(parts[4]) < 24 && Number(parts[5]) < 60 && Number(parts[6]) < 60 &&
    (parts[7] === undefined || (Number(parts[7]) <= 14 && Number(parts[8]) < 60 && (parts[7] !== '14' || parts[8] === '00')));
}
function billingInstant(value: string): bigint {
  const fraction = /\.(\d+)/.exec(value)?.[1] ?? '';
  return BigInt(Date.parse(value)) * 1000n + BigInt(fraction.padEnd(6, '0').slice(3));
}

@Injectable()
export class WalletService {
  constructor(private readonly db: DbService, private readonly auth: AuthService) {}

  async orders(user: Identity, query: Record<string, unknown>) {
    if (user.role !== 'student') throw new AuthError(403, 'FORBIDDEN', '仅学生可查看本人订单');
    if (Object.keys(query).some(key => !['mode', 'status', 'from', 'to', 'cursor'].includes(key))) throw billingInvalid();
    const { mode, status, from, to, cursor } = query;
    if (mode !== undefined && (typeof mode !== 'string' || !['hour', 'day', 'none', 'image'].includes(mode))) throw billingInvalid();
    if (status !== undefined && (typeof status !== 'string' || !['active', 'ended', 'billing_pending', 'settled', 'frozen'].includes(status))) throw billingInvalid();
    for (const date of [from, to]) {
      if (date !== undefined && !billingTime(date)) throw billingInvalid();
    }
    if (typeof from === 'string' && typeof to === 'string' && billingInstant(from) >= billingInstant(to)) throw billingInvalid();
    let before: [string, string] | null = null;
    if (cursor !== undefined) {
      try {
        if (typeof cursor !== 'string' || cursor.length > 350) throw billingInvalid();
        const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString());
        if (!Array.isArray(parsed) || parsed.length !== 2 || typeof parsed[0] !== 'string' ||
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(parsed[0]) ||
          !billingTime(parsed[0]) || typeof parsed[1] !== 'string' || !billingOrderId(parsed[1])) throw billingInvalid();
        before = [parsed[0], parsed[1].toLowerCase()];
      } catch { throw billingInvalid(); }
    }
    const result = await this.db.query<{ item: { id: string; cursorAt: string } }>(
      'SELECT billing_orders($1,$2,$3,$4,$5,$6,$7) AS item',
      [user.id, mode ?? null, status ?? null, from ?? null, to ?? null, before?.[0] ?? null, before?.[1] ?? null]);
    const rows = result.rows.map(row => row.item);
    return { orders: rows.slice(0, 50), nextCursor: rows.length > 50
      ? Buffer.from(JSON.stringify([rows[49].cursorAt, rows[49].id])).toString('base64url') : null };
  }

  async order(user: Identity, id: string) {
    if (user.role !== 'student') throw new AuthError(403, 'FORBIDDEN', '仅学生可查看本人订单');
    if (!billingOrderId(id)) throw new AuthError(404, 'NOT_FOUND', '账单不存在');
    const result = await this.db.query<{ detail: unknown }>('SELECT billing_detail($1,$2) AS detail', [user.id, id.toLowerCase()]);
    if (!result.rows[0]?.detail) throw new AuthError(404, 'NOT_FOUND', '账单不存在');
    return result.rows[0].detail;
  }

  async balance(user: Identity, ownerId: string) {
    if (user.id !== ownerId) throw new AuthError(403, 'FORBIDDEN', '无权查看其他用户的钱包');
    const account = await this.db.query<{ balance_minor: string; reserved_minor: string; spent_minor: string; net_spend_minor: string }>(`SELECT a.balance_minor,a.reserved_minor,
      (SELECT coalesce(sum(t.amount_minor),0)::text FROM wallet_transactions t WHERE t.target_user_id=a.user_id AND t.kind='rental_charge') AS spent_minor,
      (SELECT coalesce(-sum(e.amount_minor),0)::text
       FROM wallet_transactions t JOIN wallet_entries e ON e.transaction_id=t.id AND e.side='wallet'
       LEFT JOIN wallet_transactions original ON original.id=t.original_transaction_id
       WHERE t.target_user_id=a.user_id AND (t.kind IN ('rental_charge','daily_prepay','daily_refund','image_charge')
       OR (t.kind='reversal' AND original.kind IN ('rental_charge','daily_prepay','daily_refund','image_charge')))) AS net_spend_minor
      FROM wallet_accounts a WHERE a.user_id=$1`, [ownerId]);
    const total = BigInt(account.rows[0]?.balance_minor ?? '0'), reserved = BigInt(account.rows[0]?.reserved_minor ?? '0');
    return { userId: ownerId, balanceMinor: total.toString(),reservedMinor:reserved.toString(),availableMinor:(total-reserved).toString(),spentMinor:account.rows[0]?.spent_minor??'0',netSpendMinor:account.rows[0]?.net_spend_minor??'0' };
  }

  async ownRecords(user: Identity, cursor?: string) {
    const after = cursorParts(cursor);
    const rows = await this.db.query<{ id: string; kind: Kind; amount_minor: string; reason: string; occurred_at: Date; cursor_at: string; original_transaction_id: string | null; rental_id: string | null; image_billing_period_id: string | null; related_prepay_id: string | null }>(
      `SELECT t.id,t.kind,e.amount_minor,t.reason,t.occurred_at,t.original_transaction_id,t.rental_id,t.image_billing_period_id,
         (SELECT o.id FROM wallet_transactions o WHERE t.kind='daily_refund' AND o.kind='daily_prepay' AND o.rental_id=t.rental_id AND o.target_user_id=t.target_user_id) AS related_prepay_id,
         to_char(t.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
       FROM wallet_entries e JOIN wallet_transactions t ON t.id=e.transaction_id
       WHERE e.side='wallet' AND e.user_id=$1 AND ($2::timestamptz IS NULL OR (t.occurred_at,t.id)<($2::timestamptz,$3::uuid))
       ORDER BY t.occurred_at DESC,t.id DESC LIMIT 51`, [user.id, after?.[0] ?? null, after?.[1] ?? null]);
    return { records: rows.rows.slice(0, 50).map(row => ({ id: row.id, kind: row.kind, amountMinor: row.amount_minor,
      reason: row.reason, occurredAt: row.occurred_at, originalTransactionId: row.original_transaction_id,
      relatedPrepayId: row.related_prepay_id, rentalId: row.rental_id, imageBillingPeriodId: row.image_billing_period_id })), nextCursor: nextCursor(rows.rows) };
  }

  async reservationEvents(user: Identity) {
    const result = await this.db.query<{ event: { id:string; rentalId:string; deltaMinor:string; occurredAt:Date; reason:string } }>(
      'SELECT rental_reservation_history($1) AS event', [user.id]);
    return { events: result.rows.map(row => row.event) };
  }

  async records(user: Identity, cursor?: string) {
    this.auth.assertAdmin(user);
    const after = cursorParts(cursor);
    const result = await this.db.query<{
      id: string; kind: Kind; target_user_id: string; actor_user_id: string; amount_minor: string; signed_minor: string;
      balance_before_minor: string; balance_after_minor: string; reason: string; occurred_at: Date; cursor_at: string; original_transaction_id: string | null; email: string; rental_id: string | null;
    }>(`SELECT t.id,t.kind,t.target_user_id,t.actor_user_id,t.amount_minor,a.balance_before_minor,
       a.balance_after_minor,t.reason,t.occurred_at,t.original_transaction_id,t.rental_id,u.email,e.amount_minor AS signed_minor,
       to_char(t.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
       FROM wallet_transactions t JOIN wallet_audit a ON a.transaction_id=t.id
       JOIN wallet_entries e ON e.transaction_id=t.id AND e.side='wallet'
       JOIN auth_users u ON u.id=t.target_user_id
       WHERE $1::timestamptz IS NULL OR (t.occurred_at,t.id)<($1::timestamptz,$2::uuid)
       ORDER BY t.occurred_at DESC,t.id DESC LIMIT 51`, [after?.[0] ?? null, after?.[1] ?? null]);
    return { records: result.rows.slice(0, 50).map(row => ({ id: row.id, kind: row.kind, targetUserId: row.target_user_id,
      targetEmail: row.email, actorUserId: row.actor_user_id, amountMinor: row.signed_minor,
      balanceBeforeMinor: row.balance_before_minor, balanceAfterMinor: row.balance_after_minor,
      reason: row.reason, occurredAt: row.occurred_at, originalTransactionId: row.original_transaction_id, rentalId: row.rental_id })), nextCursor: nextCursor(result.rows) };
  }

  async recipients(user: Identity, search: unknown) {
    this.auth.assertAdmin(user);
    if (search !== undefined && (typeof search !== 'string' || search.length > 254)) throw invalid();
    const pattern = (typeof search === 'string' ? search : '').trim().replace(/[\\%_]/g, '\\$&');
    const result = await this.db.query<{ id: string; email: string }>(`SELECT u.id,u.email FROM auth_users u
      JOIN auth_user_roles r ON r.user_id=u.id WHERE r.role='student' AND u.disabled_at IS NULL
      AND u.email ILIKE '%' || $1 || '%' ESCAPE '\\' ORDER BY u.email LIMIT 50`, [pattern]);
    return { recipients: result.rows };
  }

  async correct(user: Identity, body: unknown, key: unknown, requestId: string) {
    this.auth.assertAdmin(user);
    const input = body as { originalTransactionId?: unknown; reason?: unknown; evidence?: unknown } | null;
    if (!input || typeof input.originalTransactionId !== 'string' || !/^[0-9a-f-]{36}$/i.test(input.originalTransactionId) ||
      typeof input.reason !== 'string' || !input.reason.trim() || typeof input.evidence !== 'string' ||
      !input.evidence.trim() || input.evidence.length > 250) throw invalid();
    const original = await this.db.query<{ target_user_id: string; amount_minor: string; kind: Kind }>(
      'SELECT target_user_id,amount_minor,kind FROM wallet_transactions WHERE id=$1', [input.originalTransactionId]);
    if (!original.rowCount || original.rows[0].kind === 'reversal') throw invalid();
    return this.post(user, { targetUserId: original.rows[0].target_user_id, amountMinor: original.rows[0].amount_minor,
      originalTransactionId: input.originalTransactionId, reason: `${input.reason.trim()}；依据 ${input.evidence.trim()}` },
    key, requestId, 'reversal', true);
  }

  async post(user: Identity, body: unknown, key: unknown, requestId: string, kind: 'initial_grant' | 'reversal', compensation = false) {
    this.auth.assertAdmin(user);
    const input = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {};
    const targetUserId = input.targetUserId;
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    const amountMinor = input.amountMinor;
    const originalTransactionId = input.originalTransactionId;
    if (typeof key !== 'string' || !/^[\x21-\x7e]{8,128}$/.test(key) ||
      typeof targetUserId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetUserId) ||
      typeof amountMinor !== 'string' || !/^[1-9][0-9]{0,14}$/.test(amountMinor) ||
      !reason || reason.length > 500 ||
      (kind === 'reversal' && (typeof originalTransactionId !== 'string' || !/^[0-9a-f-]{36}$/i.test(originalTransactionId))) ||
      (kind === 'initial_grant' && originalTransactionId !== undefined)) throw invalid();
    const normalizedTarget = targetUserId.toLowerCase();
    const normalizedOriginal = kind === 'reversal' ? (originalTransactionId as string).toLowerCase() : null;
    const keyHash = hash(key);
    const requestHash = hash(JSON.stringify({ kind, actorUserId: user.id, input, ...(compensation ? { compensation: true } : {}) }));
    let reducesBalance = kind === 'reversal';
    if (compensation) {
      const original = await this.db.query<{ amount_minor: string }>(
        "SELECT amount_minor FROM wallet_entries WHERE transaction_id=$1 AND side='wallet'", [normalizedOriginal]);
      if (!original.rowCount) throw invalid();
      reducesBalance = BigInt(original.rows[0].amount_minor) > 0n;
    }
    if (kind === 'reversal') {
      // 已提交请求优先按原幂等响应重放；后来发生的待核不能改写旧请求的结果。
      const committed = await this.db.query<{ request_hash: Buffer; result: Posted }>(
        'SELECT request_hash,result FROM wallet_idempotency WHERE key_hash=$1', [keyHash]);
      if (committed.rowCount) return this.replay(committed.rows[0], requestHash);
    }
    if (reducesBalance) {
      // 单独提交临近租借的续保/待核：后续冲正失败也不能回滚已经确认的权益保护。
      // 此处先走配额账户、服务器、租借、钱包的领域锁序，下面的冲正事务才锁钱包。
      let prepared: { rows: { allowed: boolean }[] } | undefined;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          prepared = await this.db.query<{ allowed: boolean }>(
            'SELECT rental_prepare_wallet_spend($1) AS allowed', [normalizedTarget]);
          break;
        } catch (error) {
          if (!['40001','40P01'].includes((error as {code?:string}).code ?? '')) throw error;
          if (attempt === 2) throw new AuthError(409, 'BILLING_RETRY_REQUIRED', '临近租借状态持续变化，请稍后重试冲正');
          await setTimeout(20 * (attempt + 1));
        }
      }
      if (!prepared?.rows[0]?.allowed) throw new AuthError(409, 'BILLING_PENDING', '账务待核，暂缓冲正');
      // Settle accrued image fees in their own transaction, even if the
      // reversal later fails its available balance check.
      await this.db.query('SELECT image_bill($1)', [normalizedTarget]);
    }
    const posted = await this.db.transaction(async client => {
      // 先抢占全局幂等键，再锁目标用户行和钱包；冲突请求会等待胜者提交。
      const prior = await client.query<{ request_hash: Buffer; result: Posted }>(
        'SELECT request_hash,result FROM wallet_idempotency WHERE key_hash=$1', [keyHash]);
      if (prior.rowCount) return this.replay(prior.rows[0], requestHash);
      // 使用事务级 advisory 锁覆盖尚不存在的键，同时让并发不同键正常按用户行串行。
      const lockId = keyHash.readBigInt64BE(0).toString();
      await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [lockId]);
      const raced = await client.query<{ request_hash: Buffer; result: Posted }>(
        'SELECT request_hash,result FROM wallet_idempotency WHERE key_hash=$1', [keyHash]);
      if (raced.rowCount) return this.replay(raced.rows[0], requestHash);
      await client.query('SELECT pg_advisory_xact_lock_shared(920029)');
      const target = await client.query<{ eligible: boolean }>('SELECT wallet_lock_student($1) AS eligible', [normalizedTarget]);
      if (!target.rows[0]?.eligible) throw new AuthError(404, 'NOT_FOUND', '学生账号不存在');
      await client.query('INSERT INTO wallet_accounts(user_id) VALUES ($1) ON CONFLICT DO NOTHING', [normalizedTarget]);
      if (reducesBalance) await client.query('SELECT image_bill_current($1)', [normalizedTarget]);
      const wallet = await client.query<{ balance_minor: string; reserved_minor: string; last_sequence: string }>('SELECT balance_minor,reserved_minor,last_sequence FROM wallet_accounts WHERE user_id=$1 FOR UPDATE', [normalizedTarget]);
      const before = BigInt(wallet.rows[0].balance_minor);
      const amount = BigInt(amountMinor);
      let signed = amount;
      if (kind === 'reversal') {
        const original = await client.query<{ amount_minor: string; target_user_id: string; kind: Kind; signed_minor: string }>(
          `SELECT t.amount_minor,t.target_user_id,t.kind,e.amount_minor AS signed_minor FROM wallet_transactions t
           JOIN wallet_entries e ON e.transaction_id=t.id AND e.side='wallet' WHERE t.id=$1`, [normalizedOriginal]);
        if (!original.rowCount || original.rows[0].kind === 'reversal' ||
          (!compensation && original.rows[0].kind !== 'initial_grant') || original.rows[0].target_user_id !== normalizedTarget ||
          original.rows[0].amount_minor !== amountMinor) throw invalid();
        signed = -BigInt(original.rows[0].signed_minor);
        const reversed = await client.query('SELECT 1 FROM wallet_transactions WHERE original_transaction_id=$1', [normalizedOriginal]);
        if (reversed.rowCount) throw new AuthError(409, 'ALREADY_REVERSED', '这笔发放已冲正');
      }
      const after = before + signed;
      if (after < BigInt(wallet.rows[0].reserved_minor)) throw new AuthError(422, 'INSUFFICIENT_BALANCE', '可用余额不足，无法冲正');
      if (reducesBalance) {
        const due = await client.query<{ allowed: boolean }>('SELECT rental_wallet_spend_allowed($1) AS allowed',[normalizedTarget]);
        if (!due.rows[0].allowed) throw new AuthError(409,'BILLING_PENDING','请先处理临近或逾期订单，暂缓减少余额');
      }
      if (after > 9223372036854775807n) throw invalid();
      const id = randomUUID();
      const at = (await client.query<{ at: Date }>('SELECT clock_timestamp() AS at')).rows[0].at;
      const sequence = (BigInt(wallet.rows[0].last_sequence) + 1n).toString();
      await client.query('UPDATE wallet_accounts SET balance_minor=$2,updated_at=$3,last_sequence=$4 WHERE user_id=$1', [normalizedTarget, after.toString(), at, sequence]);
      await client.query(`INSERT INTO wallet_transactions(id,kind,target_user_id,actor_user_id,original_transaction_id,amount_minor,reason,occurred_at,wallet_sequence)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [id, kind, normalizedTarget, user.id, normalizedOriginal, amountMinor, reason, at, sequence]);
      await client.query(`INSERT INTO wallet_entries(transaction_id,side,user_id,amount_minor) VALUES
        ($1,'wallet',$2,$3),($1,'platform',NULL,$4)`, [id, normalizedTarget, signed.toString(), (-signed).toString()]);
      await client.query(`INSERT INTO wallet_audit(id,transaction_id,actor_user_id,target_user_id,reason,balance_before_minor,balance_after_minor,request_id,occurred_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [randomUUID(), id, user.id, normalizedTarget, reason, before.toString(), after.toString(), requestId, at]);
      const result: Posted = { id, kind, targetUserId: normalizedTarget, amountMinor,
        balanceBeforeMinor: before.toString(), balanceAfterMinor: after.toString(), occurredAt: at,
        reason, actorUserId: user.id, originalTransactionId: normalizedOriginal };
      await client.query('INSERT INTO wallet_idempotency(key_hash,request_hash,transaction_id,result) VALUES ($1,$2,$3,$4)',
        [keyHash, requestHash, id, JSON.stringify(result)]);
      return result;
    });
    if (kind === 'initial_grant') {
      // The grant is already committed. Rental renewal takes its domain locks before
      // the image account and wallet; a pending rental leaves recovery to the Worker.
      try { await this.db.query('SELECT image_resume($1)',[normalizedTarget]); }
      catch (error) { console.error('镜像补发后恢复待重试',normalizedTarget,error); }
    }
    return posted;
  }
  private replay(row: { request_hash: Buffer; result: Posted }, expected: Buffer) {
    if (!row.request_hash.equals(expected)) throw new AuthError(409, 'IDEMPOTENCY_CONFLICT', '幂等键已用于不同请求');
    return row.result;
  }
}

