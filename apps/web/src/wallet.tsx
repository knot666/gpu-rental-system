import { ReconciliationPanel } from './reconciliation';
import React, { useEffect, useRef, useState } from 'react';
import { Button, EmptyState, LoadingState } from './components';
import { BillingOrders, localTime, money } from './billing';

type RecordRow = { id: string; kind: 'initial_grant' | 'reversal' | 'rental_charge' | 'daily_prepay' | 'daily_refund' | 'image_charge'; targetUserId?: string; targetEmail?: string;
  actorUserId?: string; amountMinor: string; reason: string; occurredAt: string; originalTransactionId: string | null; rentalId?: string | null; imageBillingPeriodId?: string | null; relatedPrepayId?: string | null };
const ledgerLabels: Record<RecordRow['kind'], string> = {
  initial_grant:'模拟余额发放', reversal:'模拟余额冲正', rental_charge:'租借按秒费用', daily_prepay:'按天 GPU 全额预扣', daily_refund:'按天 GPU 主动退租退款', image_charge:'个人镜像存储秒费',
};
type ReservationEvent = { id:string; rentalId:string; deltaMinor:string; occurredAt:string; reason:string };
type Recipient = { id: string; email: string };
async function load<T>(path: string): Promise<T> {
  const response = await fetch(`/api/v1${path}`, { credentials: 'same-origin', cache: 'no-store' });
  if (response.status === 401) window.dispatchEvent(new Event('gridline:session-expired'));
  if (!response.ok) throw new Error('读取失败，请稍后重试');
  return response.json() as Promise<T>;
}
export function WalletPage({ admin, csrfToken, balanceMinor, balanceError, refresh }: {
  admin: boolean; csrfToken: string; balanceMinor: string | null; balanceError: boolean; refresh: () => void;
}) {
  const [billingTab, setBillingTab] = useState<'orders' | 'ledger'>('ledger');
  const [selectedOrder, setSelectedOrder] = useState<string | null>(null);
  const [walletStats,setWalletStats]=useState<{reservedMinor:string;availableMinor:string;spentMinor:string;netSpendMinor:string}|null>(null);
  const [records, setRecords] = useState<RecordRow[] | null>(null);
  const [reservationEvents,setReservationEvents]=useState<ReservationEvent[]>([]);
  const [nextPage, setNextPage] = useState<string | null>(null);
  const [recordsLoading, setRecordsLoading] = useState(false);
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [recipientSearch, setRecipientSearch] = useState('');
  const [recipientError, setRecipientError] = useState(false);
  const [recipientLoading, setRecipientLoading] = useState(false);
  const [recipientRetry, setRecipientRetry] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [dialog, setDialog] = useState(false);
  const [working, setWorking] = useState(false);
  const [recipient, setRecipient] = useState('');
  const [amount, setAmount] = useState('500.00');
  const [reason, setReason] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const pendingKey = useRef<string | null>(null);
  const requestBody = useRef('');
  async function reload(cursor?: string) {
    setRecordsLoading(true);
    try {
      const path = admin ? '/admin/wallet/records' : '/wallet/me/records';
      const result = await load<{ records: RecordRow[]; nextCursor: string | null }>(`${path}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);
      setRecords(old => cursor ? [...(old ?? []), ...result.records] : result.records);
      setNextPage(result.nextCursor); setError('');
    } catch { setRecords(old => old ?? []); setError('流水读取失败，请重试。'); }
    finally { setRecordsLoading(false); }
  }
  useEffect(() => { void reload(); if(!admin){void load<{reservedMinor:string;availableMinor:string;spentMinor:string;netSpendMinor:string}>('/wallet/me').then(setWalletStats).catch(()=>setWalletStats(null));void load<{events:ReservationEvent[]}>('/wallet/me/reservation-events').then(data=>setReservationEvents(data.events)).catch(()=>setReservationEvents([]));} }, [admin,balanceMinor]);
  useEffect(() => {
    if (!admin) return;
    let active = true;
    setRecipientLoading(true);
    const timer = setTimeout(() => {
      void load<{ recipients: Recipient[] }>(`/admin/wallet/recipients?search=${encodeURIComponent(recipientSearch)}`)
        .then(x => { if (active) { setRecipients(x.recipients); setRecipientError(false); } })
        .catch(() => { if (active) { setRecipients([]); setRecipientError(true); } })
        .finally(() => { if (active) setRecipientLoading(false); });
    }, 200);
    return () => { active = false; clearTimeout(timer); };
  }, [admin, recipientSearch, recipientRetry]);
  useEffect(() => {
    if (!dialog) return;
    dialogRef.current?.querySelector<HTMLElement>('select')?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setDialog(false); trigger.current?.focus(); }
      if (event.key === 'Tab' && dialogRef.current) {
        const items = [...dialogRef.current.querySelectorAll<HTMLElement>('button, input, select')].filter(x => !x.hasAttribute('disabled'));
        if (event.shiftKey && document.activeElement === items[0]) { event.preventDefault(); items.at(-1)?.focus(); }
        else if (!event.shiftKey && document.activeElement === items.at(-1)) { event.preventDefault(); items[0]?.focus(); }
      }
    };
    document.addEventListener('keydown', onKey); return () => document.removeEventListener('keydown', onKey);
  }, [dialog]);
  async function issue(event: React.FormEvent) {
    event.preventDefault();
    const valid = /^(?:0|[1-9]\d{0,12})(?:\.\d{1,2})?$/.test(amount) && Number(amount) > 0;
    if (!recipient || !valid || !reason.trim()) { setError('请选择学生并输入有效的正数金额与原因，最多两位小数。'); return; }
    const [whole, decimal = ''] = amount.split('.');
    const amountMinor = (BigInt(whole) * 100n + BigInt(decimal.padEnd(2, '0'))).toString();
    if (amountMinor.length > 15) { setError('金额超出可发放范围。'); return; }
    const body = JSON.stringify({ targetUserId: recipient, amountMinor, reason: reason.trim() });
    if (requestBody.current !== body) { pendingKey.current = crypto.randomUUID(); requestBody.current = body; }
    setWorking(true); setError('');
    try {
      const response = await fetch('/api/v1/admin/wallet/grants', { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken, 'Idempotency-Key': pendingKey.current! }, body });
      const result = await response.json();
      if (response.status === 401) window.dispatchEvent(new Event('gridline:session-expired'));
      if (!response.ok) throw new Error(result.message || '发放未成立，请重试');
      pendingKey.current = null; requestBody.current = '';
      setDialog(false); trigger.current?.focus(); setNotice(`已发放 ${money(amountMinor)} 币，流水号 ${result.id}`);
      setReason(''); await reload(); refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : '发放未成立，请重试'); }
    finally { setWorking(false); }
  }
  if (!admin) return <div className="v3-page">
    <div className="v3-head"><div><div className="v3-eyebrow">FINANCE / 模拟结算</div><h1 tabIndex={-1}>余额与费用。</h1><p>订单、预扣、预留、实扣与退款分开记录，所有金额均为平台模拟币。</p></div></div>
    <div className="v3-bill-stats"><div><div className="v3-eyebrow">AVAILABLE BALANCE</div><strong>{walletStats ? money(walletStats.availableMinor) : balanceMinor === null ? '—' : money(balanceMinor)} 币</strong><span>当前模拟余额</span></div><div><div className="v3-eyebrow">RUNNING RESERVE</div><strong>{walletStats ? money(walletStats.reservedMinor) : '—'} 币</strong><span>运行预留 · 不计已消费</span></div><div><div className="v3-eyebrow">RECORDED SPEND</div><strong>{walletStats ? money(walletStats.netSpendMinor) : '—'} 币</strong><span>累计净支出 · 含日租预扣</span></div></div>
    {balanceError && <p className="notice bad" role="alert">余额读取失败，当前金额不可用。<Button onClick={refresh}>重试余额</Button></p>}
    <div className="v3-tabline"><button type="button" className={billingTab === 'orders' ? 'active' : ''} aria-pressed={billingTab === 'orders'} onClick={() => setBillingTab('orders')}>订单</button><button type="button" className={billingTab === 'ledger' ? 'active' : ''} aria-pressed={billingTab === 'ledger'} onClick={() => setBillingTab('ledger')}>资金流水 · {records?.length ?? 0}</button></div>
    {billingTab === 'orders' ? <BillingOrders selectedId={selectedOrder} onSelect={setSelectedOrder}/> : <>
    {error && <p className="notice bad" role="alert">{error} <Button onClick={() => void reload()}>重试流水</Button></p>}
    <section aria-label="我的模拟币流水"><div className="v3-ledger-row head"><span>时间</span><span>类型</span><span>关联对象</span><span>金额</span><span>结果</span></div>
      {records?.map(row => <div className="v3-ledger-row" key={row.id}><div>{localTime(row.occurredAt)}<small>Asia/Shanghai</small></div><div><b>{ledgerLabels[row.kind]}</b></div><div>{row.rentalId ? `租借 ${row.rentalId.slice(0,8)}` : row.id.slice(0, 8)}<small>{row.reason}</small><details><summary>流水关联</summary><small style={{ overflowWrap: 'anywhere' }}>{row.id}</small>{row.originalTransactionId && <small>原交易 {row.originalTransactionId}</small>}{row.relatedPrepayId && <small>同订单原预扣 {row.relatedPrepayId}</small>}{(row.rentalId || row.imageBillingPeriodId) && <button type="button" className="v3-linkbtn" onClick={() => { setSelectedOrder(row.rentalId ?? `image-${row.imageBillingPeriodId}`); setBillingTab('orders'); }}>查看费用依据</button>}</details></div><div><b>{BigInt(row.amountMinor) > 0n ? '+' : ''}{money(row.amountMinor)} 币</b></div><div>已记账</div></div>)}
      {recordsLoading && records === null ? <LoadingState label="正在读取流水…" spinner={false}/> : records?.length === 0 && !error ? <EmptyState description="暂无模拟币流水"/> : null}</section>
    <section aria-label="租借预留流水"><h2>租借预留变动</h2><div className="v3-ledger-row head"><span>时间</span><span>类型</span><span>关联订单</span><span>冻结变动</span><span>结果</span></div>{reservationEvents.map(event=><div className="v3-ledger-row" key={event.id}><div>{localTime(event.occurredAt)}</div><div>{event.reason}</div><div>租借 {event.rentalId.slice(0,8)}</div><div>{BigInt(event.deltaMinor)>0n?'+':''}{money(event.deltaMinor)} 币</div><div>已记录</div></div>)}</section>
    {nextPage && <Button onClick={() => void reload(nextPage)} disabled={recordsLoading}>加载更多流水</Button>}
    </>}
    <div className="v3-notice-inline"><b>费用规则</b><span>{import.meta.env.VITE_INTERNAL_RENTAL === 'true' ? (import.meta.env.VITE_INTERNAL_DAILY_RENTAL === 'true' ? '小时 GPU 与独立无卡按实际秒数结算并滚动冻结；内部日租购买时预扣全部日块。' : '小时 GPU 与独立无卡在内部环境按实际秒数与价格段结算；运行中滚动冻结资金。日租尚未开放。') : '租借与计费功能尚未开放；'}冲正以新流水记录，历史记录不可改写。</span></div>
  </div>;
  return <>
    <div className="page-head"><div><div className="eyebrow">ADMIN WORKSPACE / 虚拟资源平台</div><h1 tabIndex={-1}>余额与对账</h1><p>模拟余额发放、订单、预留、扣费与退款按不可静默改写的流水核对。</p></div>
      <div className="head-actions"><Button ref={trigger} onClick={() => { setError(''); setDialog(true); }}>发放模拟余额</Button></div></div>
    <ReconciliationPanel csrfToken={csrfToken} refresh={refresh}/>
    {notice && <p className="notice good" role="status">{notice}</p>}{error && <p className="notice bad" role="alert">{error} <Button onClick={() => void reload()}>重试流水</Button></p>}
    <section className="panel" aria-label="余额发放与冲正记录"><div className="table-wrap"><table className="table wallet-table"><colgroup><col style={{ width: '24%' }}/><col style={{ width: '21%' }}/><col style={{ width: '18%' }}/><col style={{ width: '20%' }}/><col style={{ width: '17%' }}/></colgroup><thead><tr><th>时间</th><th>流水类型</th><th>对象</th><th>金额</th><th>状态</th></tr></thead><tbody>{records?.map(row => <tr key={row.id}><td>{localTime(row.occurredAt).replace(/^\d{4}\//, '').replace('/', '-')}<br/><span className="tiny">Asia/Shanghai</span></td><td>{ledgerLabels[row.kind]}</td><td><span className="wallet-object" title={row.targetEmail}>{row.targetEmail}</span><details className="wallet-actor"><summary>操作者与原因</summary><code>{row.actorUserId}</code><p>{row.reason}</p><Button onClick={() => void navigator.clipboard.writeText(row.actorUserId || '')}>复制操作者 ID</Button></details></td><td className="money">{BigInt(row.amountMinor) > 0n ? '+' : ''}{money(row.amountMinor)} 币</td><td><span className="badge good">已记账</span></td></tr>)}</tbody></table></div>
      {recordsLoading && records === null ? <LoadingState label="正在读取流水…" spinner={false}/> : records?.length === 0 && !error ? <EmptyState description="暂无模拟币流水"/> : null}</section>
    {nextPage && <Button onClick={() => void reload(nextPage)} disabled={recordsLoading}>加载更多流水</Button>}
    {dialog && <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !working) { setDialog(false); trigger.current?.focus(); } }}><div className="modal" role="dialog" aria-modal="true" aria-labelledby="issue-title" ref={dialogRef}><h2 id="issue-title">发放模拟余额</h2><p>仅为平台内模拟币，不涉及真实支付；金额、操作者和原因进入审计流水。</p><form onSubmit={event => void issue(event)}><label className="form-label" htmlFor="recipient-search">搜索学生邮箱</label><input id="recipient-search" className="field" value={recipientSearch} onChange={event => setRecipientSearch(event.target.value)} style={{ width: '100%' }}/><label className="form-label" htmlFor="issue-recipient" style={{ marginTop: 14 }}>学生</label><select id="issue-recipient" className="field" required value={recipient} onChange={event => setRecipient(event.target.value)} style={{ width: '100%' }}><option value="">选择学生账号</option>{recipient && !recipients.some(x => x.id === recipient) && <option value={recipient}>已选择的学生</option>}{recipients.map(x => <option key={x.id} value={x.id}>{x.email}</option>)}</select>{recipientLoading && <span role="status">正在搜索学生…</span>}{recipientError && <p className="notice bad" role="alert">学生列表读取失败。<Button onClick={() => setRecipientRetry(x => x + 1)}>重试学生列表</Button></p>}<label className="form-label" htmlFor="issue-amount" style={{ marginTop: 14 }}>金额（币）</label><input className="field" id="issue-amount" inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} required style={{ width: '100%' }}/><label className="form-label" htmlFor="issue-reason" style={{ marginTop: 14 }}>原因</label><input className="field" id="issue-reason" value={reason} onChange={event => setReason(event.target.value)} maxLength={500} required style={{ width: '100%' }}/>{error && <p className="notice bad" role="alert">{error}</p>}<div className="modal-footer"><Button onClick={() => { setDialog(false); trigger.current?.focus(); }} disabled={working}>取消</Button><Button type="submit" variant="primary" disabled={working}>{working ? '正在发放…' : '确认发放'}</Button></div></form></div></div>}
  </>;
}
export { money };
