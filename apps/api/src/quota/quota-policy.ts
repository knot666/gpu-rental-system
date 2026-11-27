import type { PoolClient } from 'pg';

/** 已确认且未结束的 GPU 权益；从 PostgreSQL 读取时传 UTC 微秒精度字符串，避免 JS Date 毫秒截断。 */
export type QuotaTime = Date | string;
export type ConfirmedGpuEntitlement = { gpu: number; startsAt: QuotaTime; endsAt: QuotaTime | null };
export type QuotaCheck = { effectiveAt: Date; effectiveAtMicros: string; limit: number; occupied: number; available: number };
const timePattern = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)\.(\d{1,6})Z$/;
function micros(value: QuotaTime): bigint {
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) throw new Error('权益时间无效');
    return BigInt(value.getTime()) * 1000n;
  }
  const match = typeof value === 'string' ? timePattern.exec(value) : null;
  if (!match) throw new Error('权益时间无效');
  const base = new Date(`${match[1]}.000Z`);
  if (!Number.isFinite(base.getTime()) || base.toISOString().slice(0,19)!==match[1]) throw new Error('权益时间无效');
  return BigInt(base.getTime())*1000n + BigInt(match[2].padEnd(6,'0'));
}
/**
 * 购买调用者须先在同一事务执行 quota_lock_account(userId)，再按全局锁序锁定 Rental 权威权益、
 * 构造完整已确认快照，最后调用本检查；内部重复取得账户锁不会改变锁序。
 * 不能先读/锁 Rental 再等待账户锁，也不能在账户锁前读取快照后直接使用。
 * 本 Epic 不包含 Rental 表或购买事务；日租检查目标 `[effectiveAt,endAt)` 的全部已知节点。
 */
export async function checkGpuAddition(client: PoolClient, userId: string, gpu: number,
  mode: 'hour'|'day'|'none', entitlements: readonly ConfirmedGpuEntitlement[], endAt?: QuotaTime): Promise<QuotaCheck> {
  if (!Number.isSafeInteger(gpu) || gpu<0 || !['hour','day','none'].includes(mode) ||
    (mode==='none' && gpu!==0) || (mode!=='none' && gpu===0)) throw new Error('GPU 数量无效');
  if (mode==='none') {
    const result=await client.query<{at: Date;at_us: string}>(`WITH snap AS (SELECT clock_timestamp() AS at)
      SELECT at,(extract(epoch FROM at)*1000000)::bigint::text AS at_us FROM snap`);
    return { effectiveAt: result.rows[0].at,effectiveAtMicros:result.rows[0].at_us,limit:2,occupied:0,available:2 };
  }
  if (mode==='day' && endAt===undefined) throw new Error('日租区间无效');
  const endUs=mode==='day' ? micros(endAt!) : null;
  const confirmed=entitlements.map(entry=>{
    if (!Number.isSafeInteger(entry.gpu) || entry.gpu<1) throw new Error('权益快照无效');
    const start=micros(entry.startsAt),end=entry.endsAt===null?null:micros(entry.endsAt);
    if (end!==null && end<=start) throw new Error('权益快照无效');
    return {gpu:entry.gpu,start,end};
  });
  await client.query('SELECT quota_lock_account($1)',[userId]);
  const grants=await client.query<{extra_gpu: number; start_us: string; end_us: string; replaced_us: string | null}>(`
    SELECT extra_gpu,(extract(epoch FROM starts_at)*1000000)::bigint::text AS start_us,
      (extract(epoch FROM expires_at)*1000000)::bigint::text AS end_us,
      CASE WHEN replaced_at IS NULL THEN NULL ELSE (extract(epoch FROM replaced_at)*1000000)::bigint::text END AS replaced_us
    FROM quota_policy_grants($1)`,[userId]);
  const now=await client.query<{at: Date;at_us: string}>(`WITH snap AS (SELECT clock_timestamp() AS at)
    SELECT at,(extract(epoch FROM at)*1000000)::bigint::text AS at_us FROM snap`);
  const effectiveAt=now.rows[0].at,atUs=BigInt(now.rows[0].at_us);
  if (endUs!==null && endUs<=atUs) throw new Error('日租区间无效');
  if (confirmed.some(entry=>entry.start>atUs)) throw new Error('未来开始的权益不能作为已确认占用快照');
  const rights=grants.rows.map(g=>({extra:g.extra_gpu,start:BigInt(g.start_us),end:BigInt(g.end_us),replaced:g.replaced_us===null?null:BigInt(g.replaced_us)}));
  const stop=endUs ?? atUs+1n,points=new Set<bigint>([atUs]);
  if (mode==='day') {
    for (const g of rights) for (const point of [g.start,g.end,g.replaced]) if (point!==null && point>atUs && point<stop) points.add(point);
    for (const e of confirmed) if (e.end!==null && e.end>atUs && e.end<stop) points.add(e.end);
  }
  let first: QuotaCheck | null=null;
  for (const point of [...points].sort((a,b)=>a<b?-1:a>b?1:0)) {
    const occupied=confirmed.reduce((total,e)=>total+(e.start<=point && (e.end===null || e.end>point)?e.gpu:0),0);
    const extra=rights.filter(g=>g.start<=point && g.end>point && (g.replaced===null || g.replaced>point)).at(-1)?.extra ?? 0;
    const limit=2+extra;
    const snapshot={effectiveAt,effectiveAtMicros:atUs.toString(),limit,occupied,available:Math.max(0,limit-occupied)};
    if (!first) first=snapshot;
    if (occupied+gpu>limit) throw Object.assign(new Error('GPU 配额不足'),{code:'GPU_QUOTA_EXCEEDED',at:new Date(Number(point/1000n)),atMicros:point.toString()});
  }
  return first!;
}
