import { useEffect, useRef, useState } from 'react';
import { Button, Card, ConfirmDialog, ErrorState, LoadingState } from './components';
import { localTime } from './billing';

interface Rental {
  id: string; instanceId: string; serverId: string; mode: string; status: string;
  gpu: number; cpu: number; memoryGiB: number; storageGiB: number; runState: string;
  startsAt: string; scheduledEndAt: string | null; endedAt: string | null; endReason: string | null;
  postedMinor: string; refundedMinor: string;
}
interface Breakdown { dailyPrice?: string; dayIndex?: number; remainingSeconds?: string; currentRefundMinor?: string; futureRefundMinor?: string }
interface Receipt {
  id: string; mode: string; status: string; postedMinor: string; refundedMinor: string;
  endedAt?: string; snapshotAt?: string; retainedUntil: string; refundBreakdown: Breakdown;
}
interface AuditState { status: string; runState: string; dataState: string }
interface AuditDetail extends Rental {
  category: string; reason: string; evidence: string; actorUserId: string; refundBreakdown: Breakdown;
  audit: {
    id: string; occurredAt: string; before: AuditState; after: AuditState; retainedUntil: string;
    released: { gpu: number; cpu: number; memoryGiB: number };
    notice: { eventId: string; state: string; deliveredAt: string | null } | null;
  };
}
const labels: Record<string, string> = { hour: '小时 GPU', day: '日租 GPU', none: '独立无卡',
  gpu_running: '有卡运行', cpu_running: '无卡运行', stopped: '已关机', running: '运行中',
  active: '运行中', ended: '已结束', billing_pending: '账务待核', active_data: '使用中', retained: '保留中',
  security_incident: '安全事件', severe_state_error: '严重状态错误', platform_failure: '平台故障',
  pending: '待发送', sending: '发送中', sent: '已送达', failed: '发送失败，等待重试' };
const endpoint = '/api/v1/admin/operations/rentals';

async function readResponse(response: Response) {
  if (response.status === 401) window.dispatchEvent(new Event('gridline:session-expired'));
  const body = await response.json();
  if (!response.ok) throw new Error(body.message ?? '请求失败，请重试');
  return body;
}

export function EmergencyPage({ csrfToken, emergencyAccess }: { csrfToken: string; emergencyAccess: boolean }) {
  const [items, setItems] = useState<Rental[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<Rental | null>(null);
  const [quote, setQuote] = useState<Receipt | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [audit, setAudit] = useState<AuditDetail | null>(null);
  const [auditTarget, setAuditTarget] = useState<string | null>(null);
  const [auditError, setAuditError] = useState('');
  const [category, setCategory] = useState('');
  const [reason, setReason] = useState('');
  const [evidence, setEvidence] = useState('');
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState('');
  const pending = useRef<{ key: string; input: string } | null>(null);
  const quoteSequence = useRef(0);
  const auditSequence = useRef(0);
  const auditPanel = useRef<HTMLDivElement>(null);
  const auditTrigger = useRef<HTMLButtonElement | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  async function load(next?: string) {
    setLoading(true);
    try {
      const data = await readResponse(await fetch(endpoint + (next ? '?cursor=' + next : '')));
      setItems(previous => next ? [...previous, ...data.items] : data.items);
      setCursor(data.nextCursor); setError('');
    } catch (failure) { setError((failure as Error).message); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []);
  useEffect(() => { if (auditTarget) auditPanel.current?.focus(); }, [auditTarget]);
  async function openAudit(id: string, button?: HTMLButtonElement) {
    const sequence = ++auditSequence.current;
    if (button) auditTrigger.current = button;
    setAuditTarget(id); setAudit(null); setAuditError('');
    try {
      const detail = await readResponse(await fetch(`${endpoint}/${id}`));
      if (sequence === auditSequence.current) setAudit(detail);
    } catch (failure) {
      if (sequence === auditSequence.current) setAuditError((failure as Error).message);
    }
  }
  function closeAudit() {
    auditSequence.current++;
    setAuditTarget(null);
    auditTrigger.current?.focus();
  }
  async function open(item: Rental, button: HTMLButtonElement) {
    const sequence = ++quoteSequence.current;
    trigger.current = button; setSelected(item); setCategory(''); setReason(''); setEvidence('');
    setDialogError(''); setQuote(null); pending.current = null;
    try {
      const result = await readResponse(await fetch(`${endpoint}/${item.id}/emergency-quote`));
      if (sequence === quoteSequence.current) setQuote(result);
    } catch (failure) { if (sequence === quoteSequence.current) setDialogError((failure as Error).message); }
  }
  function close() {
    if (busy) return;
    quoteSequence.current++;
    setSelected(null); trigger.current?.focus();
  }
  async function submit() {
    if (!selected || busy) return;
    if (!category || !reason.trim() || !evidence.trim()) { setDialogError('请选择限定事由，并填写原因和证据'); return; }
    const input = JSON.stringify({ category, reason: reason.trim(), evidence: evidence.trim(), confirm: true });
    if (pending.current?.input !== input) pending.current = { input, key: crypto.randomUUID() };
    setBusy(true); setDialogError('');
    try {
      const response = await fetch(`${endpoint}/${selected.id}/emergency-end`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken, 'Idempotency-Key': pending.current.key },
        body: input,
      });
      setReceipt(await readResponse(response)); setSelected(null); trigger.current?.focus(); await load();
    } catch (failure) {
      // A committed response can be lost. Query the original key before presenting retry.
      try {
        const result = await fetch(endpoint + '/emergency-result?key=' + pending.current.key);
        if (!result.ok) throw failure;
        setReceipt(await result.json()); setSelected(null); trigger.current?.focus(); await load();
      } catch { setDialogError((failure as Error).message); }
    } finally { setBusy(false); }
  }
  function breakdown(value: Pick<Receipt, 'mode' | 'postedMinor' | 'refundedMinor' | 'retainedUntil' | 'refundBreakdown'>) {
    const refund = value.refundBreakdown;
    return <><p>已收费用 {value.postedMinor} 分 · 退款 {value.refundedMinor} 分</p>
      {value.mode === 'day' && <p>当前第 {refund.dayIndex ?? '—'} 块，冻结日价 {refund.dailyPrice} 币，
        剩余 {refund.remainingSeconds} 秒。当前块退款 {refund.currentRefundMinor} 分，未来块退款 {refund.futureRefundMinor} 分。
        当前块按冻结日价 × 100 × 剩余秒数 ÷ 86400，HALF_UP 一次舍入。</p>}
      <p>数据保留截止 {localTime(value.retainedUntil)}</p></>;
  }
  return <>
    <div className="page-head"><div><div className="eyebrow">OPERATIONS / 实例</div><h1>实例与租借</h1>
      <p>管理员仅查看实例状态、订单、容量与异常元数据；默认无权浏览学生数据内容。</p></div><Button onClick={() => void load()} loading={loading}>刷新</Button></div>
    {error && <ErrorState description={error} onRetry={() => void load()}/>}
    {receipt && <section className="notice good" aria-label="紧急结束结果" role="status"><strong>紧急结束已完成</strong>
      <p>订单 <span className="mono">{receipt.id}</span> · 结束时间 {localTime(receipt.endedAt!)}</p>{breakdown(receipt)}</section>}
    {auditTarget && <div ref={auditPanel} tabIndex={-1} aria-label="紧急处置审计">
      <Card aria-labelledby="emergency-audit-title">
        <div className="page-head"><h2 id="emergency-audit-title" className="section-title">紧急处置审计</h2>
          <Button onClick={closeAudit}>关闭审计</Button></div>
        {auditError ? <ErrorState description={auditError} onRetry={() => void openAudit(auditTarget)}/>
          : !audit ? <LoadingState label="正在加载处置审计…"/> : <>
            <p>订单 <span className="mono">{audit.id}</span> · 处置时间 {localTime(audit.audit.occurredAt)}</p>
            <p>审计编号 <span className="mono">{audit.audit.id}</span> · 操作者 <span className="mono">{audit.actorUserId}</span></p>
            <p>限定事由 · {labels[audit.category]}</p><p>原因 · {audit.reason}</p><p>证据 · {audit.evidence}</p>
            <div className="table-wrap"><table className="table" aria-label="处置前后状态"><thead><tr>
              <th>阶段</th><th>订单状态</th><th>运行态</th><th>数据状态</th>
            </tr></thead><tbody>
              {([['处置前', audit.audit.before], ['处置后', audit.audit.after]] as const).map(([stage, state]) =>
                <tr key={stage}><th scope="row">{stage}</th><td>{labels[state.status]}</td>
                  <td>{labels[state.runState]}</td><td>{labels[state.dataState]}</td></tr>)}
            </tbody></table></div>
            <p>释放 GPU {audit.audit.released.gpu} 张 · CPU {audit.audit.released.cpu} 核 · 内存 {audit.audit.released.memoryGiB} GiB</p>
            {breakdown({ ...audit, retainedUntil: audit.audit.retainedUntil })}
            {audit.audit.notice ? <p>用户通知 · {labels[audit.audit.notice.state]} · <span className="mono">{audit.audit.notice.eventId}</span>
              {audit.audit.notice.deliveredAt && ` · ${localTime(audit.audit.notice.deliveredAt)}`}</p> : <p>未找到用户通知记录</p>}
          </>}
      </Card>
    </div>}
    <section className="panel"><div className="table-wrap"><table className="table"><thead><tr>
      <th>实例 / 服务器</th><th>GPU 权益</th><th>运行态</th><th>占用</th><th>费用 / 时限</th><th>操作</th>
    </tr></thead><tbody>{items.map(item => <tr key={item.id}>
      <td><div className="mono">{item.instanceId}</div><div className="tiny">{item.serverId} · {item.id}</div></td>
      <td><span className="badge">{labels[item.mode]} · {item.gpu} 张</span></td>
      <td><span className="badge">{labels[item.status]}</span><div className="tiny"><span className="badge">{labels[item.runState] ?? item.runState}</span></div></td>
      <td>{item.cpu} CPU · {item.memoryGiB} GiB<div className="tiny">{item.storageGiB} GiB 存储</div></td>
      <td>{item.postedMinor} 分<div className="tiny">{item.scheduledEndAt ? localTime(item.scheduledEndAt) : '按已用秒数结算'}</div></td>
      <td>{item.endReason === 'emergency'
        ? <Button onClick={event => void openAudit(item.id, event.currentTarget)}>查看处置审计</Button>
        : emergencyAccess && item.status === 'active'
          ? <Button variant="danger" onClick={event => void open(item, event.currentTarget)}>紧急结束…</Button> : '仅运行元数据'}</td>
    </tr>)}</tbody></table>{!items.length && !loading && <div className="empty">当前没有租借订单</div>}</div></section>
    {cursor && <Button loading={loading} onClick={() => void load(cursor)}>加载更多</Button>}
    <div className="notice warn" style={{ marginTop: 15 }}>紧急结束仅限具专门权限的管理员，事由为安全事件、严重状态错误或平台故障；需证据、原因、结算、通知与审计。其他用户需要资源不是强停理由。</div>
    {selected && <ConfirmDialog open title="确认紧急结束" onCancel={close} onConfirm={() => void submit()}
      confirmLabel="确认紧急结束" danger busy={busy} confirmDisabled={!quote}>
      <p>订单 <span className="mono">{selected.id}</span> · {labels[selected.mode]}</p>
      {quote && <section aria-label="紧急结束预估"><p>预估时刻 {localTime(quote.snapshotAt!)}，最终以事务受理时刻结算。</p>{breakdown(quote)}</section>}
      <label className="form-label" htmlFor="emergency-category">限定事由</label>
      <select className="field" id="emergency-category" value={category} disabled={busy} onChange={event => setCategory(event.target.value)}>
        <option value="">请选择</option><option value="security_incident">安全事件</option>
        <option value="severe_state_error">严重状态错误</option><option value="platform_failure">平台故障</option>
      </select>
      <label className="form-label" htmlFor="emergency-reason">处置原因</label>
      <textarea className="field" id="emergency-reason" value={reason} maxLength={500} disabled={busy} onChange={event => setReason(event.target.value)}/>
      <label className="form-label" htmlFor="emergency-evidence">证据或记录编号</label>
      <textarea className="field" id="emergency-evidence" value={evidence} maxLength={2000} disabled={busy} onChange={event => setEvidence(event.target.value)}/>
      {dialogError && <div className="notice bad" role="alert">{dialogError}</div>}
    </ConfirmDialog>}
  </>;
}
