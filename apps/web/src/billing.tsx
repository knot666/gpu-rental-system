import React, { useEffect, useRef, useState } from 'react';
import { Button, EmptyState, LoadingState } from './components';

type Order = {
  id: string; mode: string; status: string; startsAt: string; endsAt: string | null;
  serverId: string | null; objectId: string; chargedMinor: string; prepaidMinor: string;
  gpu?: number; cpu?: number; memoryGiB?: number; storageGiB?: number;
};
type Transaction = {
  id: string; kind: string; amountMinor: string; occurredAt: string; reason: string;
  originalTransactionId: string | null; relatedPrepayId?: string | null;
};
type Segment = {
  priceVersionId: string; startsAt: string; endsAt: string; seconds: string; waivedSeconds: string;
  hourlyPrice: string; gpuHourly: string; cpuHourly: string; memoryGiBHourly: string; storageGiBHourly: string; exactMinor: string;
};
type Block = {
  index: number; startsAt: string; endsAt: string; priceVersionId: string; dailyPrice: string; amountMinor: string;
  gpuDaily: string; cpuHourly: string; memoryGiBHourly: string; storageGiBHourly: string;
};
type Detail = Order & {
  instanceId?: string; scheduledEndAt?: string | null; accountedThrough?: string; paidThrough?: string;
  endReason?: string | null; initialPriceVersionId?: string; gpu?: number; cpu?: number; memoryGiB?: number; storageGiB?: number;
  refundedMinor?: string; reservedMinor?: string; exactMinor?: string; rounding: string;
  compensationMinor?: string; netChargedMinor?: string;
  emergency?: { reason: string; category: string; revenueRefundMinor: string; futureRefundMinor: string;
    refundBreakdown: { dailyPrice?: string; remainingSeconds?: string; currentRefundMinor?: string; futureRefundMinor?: string } };
  usedGiB?: number; rateMinorPerGiBHour?: string; seconds?: string; carryBeforeMinor?: string;
  carryAfterMinor?: string; waivedMinor?: string; exactPeriodMinor?: string; policyEffectiveAt?: string;
  priceSegments?: Segment[]; dayBlocks?: Block[]; transactions: Transaction[];
  reservations?: { id: string; occurredAt: string; deltaMinor: string; reason: string }[];
  waivedPeriods?: { startsAt: string; endsAt: string; reason: string }[];
};
const modeLabels: Record<string, string> = { hour: '小时 GPU', day: '按天 GPU', none: '独立无卡', image: '个人镜像存储' };
const statusLabels: Record<string, string> = { active: '租借中', ended: '已结束', billing_pending: '账务待核', settled: '已结算', frozen: '已冻结' };
export const localTime = (iso?: string | null) => iso ? new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'medium',
}).format(new Date(iso)) : '—';
export const money = (minor: string) => {
  const value = BigInt(minor);
  const absolute = value < 0n ? -value : value;
  return `${value < 0n ? '-' : ''}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`;
};
async function read<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api/v1/wallet/me/orders${path}`, { credentials: 'same-origin', cache: 'no-store', signal });
  if (response.status === 401) window.dispatchEvent(new Event('gridline:session-expired'));
  if (!response.ok) throw new Error('账单读取失败，请重试。');
  return response.json() as Promise<T>;
}

export function BillingOrders({ selectedId, onSelect }: { selectedId: string | null; onSelect: (id: string | null) => void }) {
  const [filters, setFilters] = useState({ mode: '', status: '', from: '', to: '' });
  const [query, setQuery] = useState('');
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [detailError, setDetailError] = useState('');
  const request = useRef(0);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    const sequence = ++request.current;
    setLoading(true); setError(''); setOrders(null); setNext(null);
    void read<{ orders: Order[]; nextCursor: string | null }>(`?${query}`, controller.signal)
      .then(result => { if (sequence === request.current) { setOrders(result.orders); setNext(result.nextCursor); } })
      .catch(() => { if (!controller.signal.aborted) setError('订单读取失败，请重试。'); })
      .finally(() => { if (sequence === request.current) setLoading(false); });
    return () => controller.abort();
  }, [query, retry]);
  useEffect(() => {
    setDetail(null); setDetailError('');
    if (!selectedId) return;
    const controller = new AbortController();
    void read<Detail>(`/${encodeURIComponent(selectedId)}`, controller.signal)
      .then(result => { if (!controller.signal.aborted) setDetail(result); })
      .catch(() => { if (!controller.signal.aborted) setDetailError('费用明细读取失败或对象不存在，请重试。'); });
    return () => controller.abort();
  }, [selectedId, retry]);
  useEffect(() => { detailHeading.current?.focus(); }, [detail]);
  async function more() {
    if (!next || loading) return;
    const sequence = request.current;
    setLoading(true); setError('');
    try {
      const result = await read<{ orders: Order[]; nextCursor: string | null }>(`?${query}&cursor=${encodeURIComponent(next)}`);
      if (sequence === request.current) { setOrders(old => [...(old ?? []), ...result.orders]); setNext(result.nextCursor); }
    } catch { if (sequence === request.current) setError('下一页读取失败，请重试加载。'); }
    finally { if (sequence === request.current) setLoading(false); }
  }
  function apply(event: React.FormEvent) {
    event.preventDefault();
    const params = new URLSearchParams();
    if (filters.mode) params.set('mode', filters.mode);
    if (filters.status) params.set('status', filters.status);
    if (filters.from) params.set('from', `${filters.from}T00:00:00+08:00`);
    if (filters.to) params.set('to', `${filters.to}T00:00:00+08:00`);
    if (filters.from && filters.to && filters.from >= filters.to) { setError('结束日期须晚于开始日期。'); return; }
    setQuery(params.toString()); setRetry(value => value + 1); onSelect(null);
  }
  return <>
    <form onSubmit={apply} className="v3-action-row" aria-label="订单筛选">
      <label>方式 <select aria-label="方式" className="field" value={filters.mode} onChange={event => setFilters({ ...filters, mode: event.target.value })}>
        <option value="">全部方式</option>{Object.entries(modeLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>状态 <select aria-label="状态" className="field" value={filters.status} onChange={event => setFilters({ ...filters, status: event.target.value })}>
        <option value="">全部状态</option>{Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>开始日期 <input type="date" className="field" value={filters.from} onChange={event => setFilters({ ...filters, from: event.target.value })}/></label>
      <label>结束日期（不含） <input type="date" className="field" value={filters.to} onChange={event => setFilters({ ...filters, to: event.target.value })}/></label>
      <Button type="submit">筛选</Button>
    </form>
    {error && <p className="notice bad" role="alert">{error} <Button onClick={() => setRetry(value => value + 1)}>重新读取订单</Button></p>}
    <section aria-label="本人历史订单">
      <div className="v3-ledger-row head"><span>订单 / 实例</span><span>资源与方式</span><span>时间 / 状态</span><span>已记录费用</span><span>明细</span></div>
      {orders?.map(order => <div className="v3-ledger-row" key={order.id}>
        <div><b>{order.id.slice(0, 12)}</b><small>{order.serverId ?? '镜像聚合计费期间'}</small></div>
        <div>{modeLabels[order.mode]}<small>{order.mode === 'image' ? `${order.storageGiB} GiB` : `${order.gpu} GPU · ${order.cpu} CPU · ${order.memoryGiB} GiB · ${order.storageGiB} GiB`}</small></div>
        <div>{statusLabels[order.status] ?? order.status}<small>{localTime(order.startsAt)} · Asia/Shanghai</small></div>
        <div><b>{money(order.mode === 'day' ? order.prepaidMinor : order.chargedMinor)} 币</b><small>{order.mode === 'day' ? '整段预扣，退款见明细' : '累计实扣'}</small></div>
        <button type="button" className="v3-linkbtn" onClick={() => onSelect(order.id)}>费用明细 ↗</button>
      </div>)}
      {loading && <LoadingState label="正在读取订单…" spinner={false}/>}
      {orders?.length === 0 && !error && <EmptyState description="暂无符合筛选条件的订单"/>}
      {next && <Button onClick={() => void more()} disabled={loading}>加载更多订单</Button>}
    </section>
    {selectedId && <section className="panel panel-pad" aria-label="费用明细">
      <Button onClick={() => onSelect(null)}>关闭明细</Button>
      {detailError && <p role="alert" className="notice bad">{detailError} <Button onClick={() => setRetry(value => value + 1)}>重试明细</Button></p>}
      {!detail && !detailError && <LoadingState label="正在读取费用依据…"/>}
      {detail && <>
        <h2 tabIndex={-1} ref={detailHeading} style={{ scrollMarginTop: 100 }}>费用明细 · {modeLabels[detail.mode]}</h2>
        <p style={{ overflowWrap: 'anywhere' }}>订单 {detail.id} · {statusLabels[detail.status] ?? detail.status}</p>
        <p>以下时间均为 Asia/Shanghai，精确到秒。复算时使用各段精确秒数。</p>
        <div className="summary-row"><span>开始 / 结束</span><b>{localTime(detail.startsAt)} / {localTime(detail.endsAt)}</b></div>
        {detail.mode === 'image' ? <>
          <div className="summary-row"><span>占用 / 历史费率</span><b>{detail.usedGiB} GiB / {detail.rateMinorPerGiBHour} 分每 GiB·小时</b></div>
          <div className="summary-row"><span>价格政策生效时间</span><b>{localTime(detail.policyEffectiveAt)}</b></div>
          <p>本段 {detail.seconds} 秒 × {detail.usedGiB} GiB × {detail.rateMinorPerGiBHour} 分 ÷ 3600 = {detail.exactPeriodMinor} 分。</p>
          <p>前期结转 {detail.carryBeforeMinor} 分，豁免 {detail.waivedMinor} 分，本期实扣 {detail.chargedMinor} 分，结转下期 {detail.carryAfterMinor} 分。</p>
          {detail.compensationMinor !== undefined && <p>关联补偿 {money(detail.compensationMinor)} 币，补偿后净费用 {money(detail.netChargedMinor ?? detail.chargedMinor)} 币。</p>}
        </> : <>
          <div className="summary-row"><span>资源</span><b>{detail.gpu} GPU · {detail.cpu} CPU · {detail.memoryGiB} GiB 内存 · {detail.storageGiB} GiB 存储</b></div>
          <div className="summary-row"><span>初始价格版本</span><b>{detail.initialPriceVersionId}</b></div>
          <div className="summary-row"><span>已核算至</span><b>{localTime(detail.accountedThrough)}</b></div>
          <div className="summary-row"><span>计划到期 / 结束原因</span><b>{localTime(detail.scheduledEndAt)} / {detail.endReason ?? '—'}</b></div>
          <div className="summary-row"><span>预扣 / 当前预留</span><b>{money(detail.prepaidMinor)} / {money(detail.reservedMinor ?? '0')} 币</b></div>
          <div className="summary-row"><span>{detail.mode === 'day' ? '已确认费用 / 退款' : '累计实扣 / 退款'}</span><b>{money(detail.chargedMinor)} / {money(detail.refundedMinor ?? '0')} 币</b></div>
          {detail.compensationMinor !== undefined && <div className="summary-row"><span>关联补偿 / 补偿后净费用</span><b>{money(detail.compensationMinor)} / {money(detail.netChargedMinor ?? detail.chargedMinor)} 币</b></div>}
          <p>累计精确费用 {detail.exactMinor} 分。</p>
        </>}
        <p>{detail.rounding}</p>
        {detail.emergency && <section aria-label="紧急结束结算证据"><h3>紧急结束结算</h3>
          <p>{detail.emergency.reason}</p>
          {detail.mode === 'day' && <><p>冻结日价 {detail.emergency.refundBreakdown.dailyPrice} 币 × 100 ×
            剩余 {detail.emergency.refundBreakdown.remainingSeconds} 秒 ÷ 86400，HALF_UP 一次得到当前块退款 {detail.emergency.refundBreakdown.currentRefundMinor} 分。
            未来完整块退款 {detail.emergency.futureRefundMinor} 分。</p>
            <p>原收入认列保留，追加收入冲减 {detail.emergency.revenueRefundMinor} 分。</p></>}
        </section>}
        {detail.status === 'billing_pending' && <p className="notice warn" role="status">账务待核，已核算时间之后的费用等待确认。</p>}
        {!!detail.priceSegments?.length && <><h3>历史价格段</h3>{detail.priceSegments.map(segment => <div key={`${segment.priceVersionId}-${segment.startsAt}`}>
          <h4>价格版本 {segment.priceVersionId}</h4>
          <p>{localTime(segment.startsAt)} 至 {localTime(segment.endsAt)}，精确 {segment.seconds} 秒，豁免 {segment.waivedSeconds} 秒。</p>
          <p>单价（币/小时）GPU {segment.gpuHourly}，CPU {segment.cpuHourly}，内存/GiB {segment.memoryGiBHourly}，存储/GiB {segment.storageGiBHourly}。</p>
          <p>资源加权时价 {segment.hourlyPrice} 币 ×（{segment.seconds} − {segment.waivedSeconds}）秒 ÷ 3600 × 100 = {segment.exactMinor} 分。</p>
        </div>)}</>}
        {!!detail.dayBlocks?.length && <><h3>冻结价格日块</h3>{detail.dayBlocks.map(block => <div key={block.index} className="summary-row">
          <span>第 {block.index} 块 · {localTime(block.startsAt)} 至 {localTime(block.endsAt)}<br/>价格版本 {block.priceVersionId} · 连续 86400 秒<br/>
            GPU {block.gpuDaily} 币/天，CPU {block.cpuHourly}、内存/GiB {block.memoryGiBHourly}、存储/GiB {block.storageGiBHourly} 币/小时</span>
          <b>{block.dailyPrice} 币/天 · 预扣 {money(block.amountMinor)} 币</b>
        </div>)}</>}
        {!!detail.waivedPeriods?.length && <><h3>费用豁免期间</h3>{detail.waivedPeriods.map((period, index) => <p key={index}>{localTime(period.startsAt)} 至 {localTime(period.endsAt)} · {period.reason}</p>)}</>}
        <h3>关联资金流水</h3>
        {detail.transactions.length === 0 && <EmptyState description="尚无已记账资金流水"/>}
        {detail.transactions.map(transaction => <div key={transaction.id} style={{ overflowWrap: 'anywhere' }}>
          <p>{localTime(transaction.occurredAt)} · {transaction.reason} · {money(transaction.amountMinor)} 币</p>
          <p>流水 {transaction.id}{transaction.originalTransactionId && ` · 原交易 ${transaction.originalTransactionId}`}{transaction.relatedPrepayId && ` · 同订单原预扣 ${transaction.relatedPrepayId}`}</p>
        </div>)}
        {!!detail.reservations?.length && <details><summary>预留变动记录</summary>{detail.reservations.map(event => <p key={event.id}>{localTime(event.occurredAt)} · {event.reason} · {money(event.deltaMinor)} 币</p>)}</details>}
      </>}
    </section>}
  </>;
}
