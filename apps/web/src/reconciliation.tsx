import { useEffect, useRef, useState } from 'react';
import { Button } from './components';
import { localTime } from './billing';

interface Finding { rule: string; scope_type: string; scope_id: string; object_id: string; expected: string; actual: string }
interface Run { id: string; occurred_at: string; actor_id: string | null; reason: string; findings: Finding[] }
interface Summary {
  runs: Run[];
  holds: { scope_type: string; scope_id: string; run_id: string }[];
  actions: { id: string; action: string; reason: string; occurred_at: string; evidence: unknown }[];
}
interface Health {
  workers: { component: string; seen_at: string | null; lag_seconds: string | null; stale: boolean; delayed: boolean; failed: boolean }[];
  api: { operation: string; requests: number; p95_ms: number; failures: number; slow: boolean }[];
  events: { id: string; occurred_at: string; component: string; operation: string; error_code: string | null; outcome: string }[];
  availabilityTarget: string;
}

export function ReconciliationPanel({ csrfToken, refresh }: { csrfToken: string; refresh: () => void }) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [reason, setReason] = useState('');
  const [original, setOriginal] = useState('');
  const [evidence, setEvidence] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<{ input: string; key: string } | null>(null);
  async function reload() {
    try {
      const responses = await Promise.all(['/admin/reconciliation', '/admin/reconciliation/health'].map(path => fetch('/api/v1' + path)));
      if (responses.some(response => response.status === 401)) window.dispatchEvent(new Event('gridline:session-expired'));
      if (responses.some(response => !response.ok)) throw new Error('对账证据读取失败，请重试');
      setSummary(await responses[0].json());
      setHealth(await responses[1].json());
      setError('');
    } catch (cause) { setError(cause instanceof Error ? cause.message : '读取失败'); }
  }
  useEffect(() => { void reload(); }, []);
  async function command(kind: 'runs' | 'repairs' | 'corrections') {
    if (!reason.trim() || (kind === 'corrections' && (!original.trim() || !evidence.trim()))) {
      setError('请输入操作原因，补偿还需原交易号及核查依据'); return;
    }
    const body = JSON.stringify({ reason: reason.trim(), ...(kind === 'corrections' ? { originalTransactionId: original.trim(), evidence: evidence.trim() } : {}) });
    const input = kind + body;
    if (pending.current?.input !== input) pending.current = { input, key: crypto.randomUUID() };
    setBusy(true); setMessage(''); setError('');
    try {
      const response = await fetch('/api/v1/admin/reconciliation/' + kind, { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken, 'Idempotency-Key': pending.current.key }, body });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message ?? '操作失败，请重试');
      pending.current = null;
      setMessage(kind === 'corrections' ? `已追加补偿交易 ${result.id}` : `核对已记录 ${result.id}，差异 ${result.findings.length} 项`);
      await reload(); refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : '操作失败'); }
    finally { setBusy(false); }
  }
  return <section className="panel" aria-label="全量对账">
    <div className="line-head"><div><h2 className="section-title">全量对账</h2>
      <p className="section-sub">核对账本、钱包预留、日块、资源分配、配额及镜像。差异期间保留已有权益并暂停受影响新售。</p></div>
      <Button onClick={() => void reload()} disabled={busy}>刷新证据</Button></div>
    {error && <p role="alert" className="notice bad">{error}</p>}
    {message && <p role="status" className="notice good">{message}</p>}
    <label className="form-label">操作原因<input className="field" value={reason} maxLength={240} onChange={event => setReason(event.target.value)} disabled={busy}/></label>
    <div className="head-actions"><Button onClick={() => void command('runs')} disabled={busy}>执行全量对账</Button>
      <Button onClick={() => void command('repairs')} disabled={busy}>修复可推导快照并复核</Button></div>
    <p>当前冻结范围 {summary?.holds.length ?? '—'} 个。最近核对 {summary?.runs[0] ? localTime(summary.runs[0].occurred_at) : '尚无记录'}。</p>
    {summary?.holds.map(hold => <p key={hold.scope_type + hold.scope_id} style={{ overflowWrap: 'anywhere' }}>
      {hold.scope_type === 'user' ? '用户' : '服务器'} {hold.scope_id} · 新售暂停</p>)}
    {summary?.runs[0]?.findings.length === 0 && <p className="notice good">最近一次全量核对未发现差异</p>}
    <div className="table-wrap" tabIndex={0}><table className="table"><caption>最近核对差异</caption><thead><tr><th>规则与对象</th><th>预期</th><th>实际</th></tr></thead>
      <tbody>{summary?.runs[0]?.findings.map(finding => <tr key={finding.rule + finding.object_id}>
        <td>{finding.rule}<br/>{finding.object_id}</td><td>{finding.expected}</td><td>{finding.actual}</td></tr>)}</tbody></table></div>
    <details><summary>追加财务补偿</summary>
      <p>按原交易全额追加相反方向的流水，原订单金额和关联依据均保留。请先核查原交易和操作原因。</p>
      <label className="form-label">原交易号<input className="field" value={original} onChange={event => setOriginal(event.target.value)} disabled={busy}/></label>
      <label className="form-label">核查依据<input className="field" value={evidence} maxLength={250} onChange={event => setEvidence(event.target.value)} disabled={busy}/></label>
      <Button onClick={() => void command('corrections')} disabled={busy}>追加关联补偿</Button></details>
    <details><summary>核对与修复历史</summary>{summary?.runs.map(run => <div key={run.id} style={{ overflowWrap: 'anywhere' }}>
      <p>{localTime(run.occurred_at)} · 差异 {run.findings.length} 项 · {run.reason}</p>
      <small>{run.id} · {run.actor_id ?? '系统 Worker'}</small></div>)}
      {summary?.actions.map(action => <details key={action.id}><summary>{localTime(action.occurred_at)} · {action.action} · {action.reason}</summary>
        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{JSON.stringify(action.evidence, null, 2)}</pre></details>)}</details>
    <details><summary>运行健康与故障恢复证据</summary>
      <p>{health?.availabilityTarget}</p>
      <div className="table-wrap" tabIndex={0}><table className="table"><caption>后台任务心跳与滞后</caption><thead><tr><th>任务</th><th>最近心跳</th><th>滞后秒数</th><th>告警</th></tr></thead>
        <tbody>{health?.workers.map(worker => <tr key={worker.component}><td>{worker.component}</td>
          <td>{worker.seen_at ? localTime(worker.seen_at) : '尚未收到'}</td><td>{worker.lag_seconds ?? '—'}</td>
          <td>{worker.stale ? '心跳缺失或过期' : worker.failed ? '最近处理失败' : worker.delayed ? '处理滞后' : '正常'}</td></tr>)}</tbody></table></div>
      {health?.api.map(item => <p key={item.operation}>{item.operation} · {item.requests} 次 · P95 {Math.round(item.p95_ms)} ms · 失败 {item.failures} 次 · {item.slow ? '延迟超阈值' : '阈值内'}</p>)}
      {health?.events.map(event => <p key={event.id}>{localTime(event.occurred_at)} · {event.component} · {event.operation} · {event.outcome} {event.error_code}</p>)}
    </details>
  </section>;
}
