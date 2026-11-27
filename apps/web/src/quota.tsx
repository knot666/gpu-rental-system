import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, ConfirmDialog, EmptyState, ErrorState, FormField, LoadingState, StatusBadge } from './components';

type Request = { id: string; userId: string; applicantEmail: string; extraGpu: number; occupiedGpu: number; currentExtraGpu: number; reason: string; status: string; createdAt: string;
  decidedAt: string | null; decisionReason: string | null; effectiveAt: string | null; expiresAt: string | null };
type Current = { baseGpuLimit: number; extraGpuLimit: number; gpuLimit: number; occupiedGpu: number; availableGpu: number;
  overLimit: boolean; expiresAt: string | null };
const date = (value: string | null) => value ? new Intl.DateTimeFormat('zh-CN',{ timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false }).format(new Date(value)) : '—';
const labels: Record<string,string> = {pending:'待审',withdrawn:'已撤回',approved:'已批准',rejected:'已驳回',replaced:'已替换',expired:'已到期'};
async function request<T>(path: string, csrf?: string, body?: unknown, key?: string): Promise<T> {
  const response=await fetch(`/api/v1${path}`,{ credentials:'same-origin',cache:'no-store',method:body===undefined?'GET':'POST',
    headers:body===undefined?{}:{ 'Content-Type':'application/json','X-CSRF-Token':csrf!, 'Idempotency-Key':key! },
    body:body===undefined?undefined:JSON.stringify(body) });
  const data=await response.json();
  if (!response.ok) {
    if (response.status===401) window.dispatchEvent(new Event('gridline:session-expired'));
    throw new Error(data.message || '请求失败');
  }
  return data as T;
}
async function allRequests(path: string): Promise<Request[]> {
  const result: Request[]=[];let cursor: string | null=null;
  do {
    const page: {requests: Request[];nextCursor: string | null}=await request(`${path}${cursor?`?cursor=${encodeURIComponent(cursor)}`:''}`);
    result.push(...page.requests);cursor=page.nextCursor;
  } while (cursor);
  return result;
}
const stat = (label: string,value: number,caption?: string,prefix='') => <div className="panel stat" key={label}><div className="label">{label}</div><div className="metric">{prefix}{value} <small>张</small></div>{caption && <div className="caption">{caption}</div>}</div>;

export function QuotaPage({csrfToken}: {csrfToken: string}) {
  const [current,setCurrent]=useState<Current|null>(null),[items,setItems]=useState<Request[]>([]);
  const [loading,setLoading]=useState(true),[error,setError]=useState(''),[message,setMessage]=useState('');
  const [dialog,setDialog]=useState<'apply'|'withdraw'|null>(null),[selected,setSelected]=useState<Request|null>(null);
  const [extra,setExtra]=useState('2'),[reason,setReason]=useState(''),[busy,setBusy]=useState(false);
  const [refreshVersion,setRefreshVersion]=useState(0);
  const commandKey=useRef(crypto.randomUUID());
  const refresh=useCallback(async()=>{
    setLoading(true);setError('');
    try { const [summary,history]=await Promise.all([request<Current>('/quota/current'),allRequests('/quota/requests')]);
      setCurrent(summary);setItems(history);setRefreshVersion(v=>v+1); }
    catch(e) {setError(e instanceof Error?e.message:'配额读取失败');} finally {setLoading(false);}
  },[]);
  useEffect(()=>{void refresh();},[refresh]);
  useEffect(()=>{
    if (!current?.expiresAt) return;
    const delay=Math.max(25,Math.min(24*60*60*1000,new Date(current.expiresAt).getTime()-Date.now()+25));
    const timer=setTimeout(()=>void refresh(),delay);
    return ()=>clearTimeout(timer);
  },[current?.expiresAt,refreshVersion,refresh]);
  async function submit() {
    if (dialog==='apply' && (!/^\d+$/.test(extra) || Number(extra)<1 || Number(extra)>2147483645 || !reason.trim())) {setMessage('请输入正整数增额及申请理由');return;}
    if (!dialog) return;
    setBusy(true);setMessage('');
    const key=commandKey.current;
    try {
      if (dialog==='apply') await request('/quota/requests',csrfToken,{extraGpu:Number(extra),reason:reason.trim()},key);
      else await request(`/quota/requests/${selected!.id}/withdraw`,csrfToken,{},key);
      setDialog(null);setReason('');commandKey.current=crypto.randomUUID();setMessage(dialog==='apply'?'增额申请已提交；待审期间配额不变':'待审申请已撤回；有效配额不变');
      await refresh();
    } catch(e) {setMessage(e instanceof Error?e.message:'操作失败');} finally {setBusy(false);}
  }
  return <>
    <div className="page-head"><div><div className="eyebrow">GPU QUOTA / 个人额度</div><h1 tabIndex={-1}>配额管理</h1><p>临时增额申请独立于资源租借，不绑定服务器、订单、资源占用或费用。</p></div><Button variant="primary" onClick={()=>{commandKey.current=crypto.randomUUID();setReason('');setExtra('2');setSelected(null);setMessage('');setDialog('apply');}}>＋ 申请临时增额</Button></div>
    {loading?<LoadingState/>:error?<ErrorState description={error} onRetry={()=>void refresh()}/>:current&&<>
      <div className="stat-grid">{stat('基础 GPU 配额',current.baseGpuLimit)}{stat('最新有效增额',current.extraGpuLimit,current.expiresAt?`至 ${date(current.expiresAt)}`:'当前无有效增额','+')}{stat('当前已占用',current.occupiedGpu)}{stat('当前可新增',current.availableGpu,'日租还需检验完整目标租期')}</div>
      <div className="notice" style={{marginTop:16}}>新增额获批时立即替换旧增额，有效一个日历月（Asia/Shanghai）。若额度降低，已有正常租借继续；超额期间不能新增 GPU 租借；日租不支持续期。</div>
      {current.overLimit&&<div className="notice warn" role="status">当前已占超过现行额度；已有合法权益继续，不能新增 GPU。</div>}
      <section className="panel" style={{marginTop:17}}><div className="panel-pad line-head"><h2 className="section-title">申请记录</h2></div>
        {items.length?<div className="table-wrap" role="region" aria-label="申请记录" tabIndex={0}><table className="table"><thead><tr><th>申请时间</th><th>增额</th><th>理由</th><th>状态</th><th>操作 / 审批信息</th></tr></thead><tbody>{items.map(item=><tr key={item.id}><td>{date(item.createdAt)}</td><td>+{item.extraGpu} 张</td><td>{item.reason}</td><td><StatusBadge tone={item.status==='pending'?'warn':item.status==='approved'?'good':'neutral'}>{labels[item.status]||item.status}</StatusBadge></td><td>{item.status==='pending'?<Button onClick={()=>{commandKey.current=crypto.randomUUID();setSelected(item);setMessage('');setDialog('withdraw');}}>撤回</Button>:<>{item.decisionReason&&<div>审批理由：{item.decisionReason}</div>}{item.expiresAt&&<div>截止：{date(item.expiresAt)}</div>}</>}</td></tr>)}</tbody></table></div>:<EmptyState title="暂无申请记录" description="申请和审批结果将显示在这里。"/>}</section>
    </>}
    {message&&<p className={`notice ${dialog?'bad':'good'}`} role="status">{message}</p>}
    <ConfirmDialog open={!!dialog} title={dialog==='apply'?'申请临时 GPU 增额':'撤回待审申请'} confirmLabel={dialog==='apply'?'提交申请':'撤回'} onConfirm={()=>void submit()} onCancel={()=>{setDialog(null);setReason('');setExtra('2');setSelected(null);setMessage('');}} busy={busy}>
      {dialog==='apply'?<><p>只申请个人并发配额；不绑定服务器、不产生订单、占用或费用。批准后最新增额立即替换旧增额，有效一个日历月。</p><FormField label="申请额外 GPU 张数" type="number" min="1" step="1" value={extra} onChange={e=>{commandKey.current=crypto.randomUUID();setExtra(e.target.value);}}/><FormField label="申请理由" value={reason} maxLength={500} onChange={e=>{commandKey.current=crypto.randomUUID();setReason(e.target.value);}}/></>:<p>撤回后这条申请不能再审批，当前有效额度保持不变。</p>}
    </ConfirmDialog>
  </>;
}
export function ApprovalsPage({csrfToken}: {csrfToken:string}) {
  const [items,setItems]=useState<Request[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState(''),[message,setMessage]=useState('');
  const [selected,setSelected]=useState<Request|null>(null),[reason,setReason]=useState(''),[busy,setBusy]=useState(false);
  const decisionKeys=useRef({approve:crypto.randomUUID(),reject:crypto.randomUUID()});
  const refresh=useCallback(async()=>{setLoading(true);setError('');try {setItems(await allRequests('/admin/quota/requests'));}catch(e){setError(e instanceof Error?e.message:'读取失败');}finally{setLoading(false);}},[]);
  useEffect(()=>{void refresh();},[refresh]);
  useEffect(()=>{
    const next=items.map(item=>item.expiresAt?new Date(item.expiresAt).getTime():Infinity).filter(time=>time>Date.now()).sort((a,b)=>a-b)[0];
    if (!next) return;
    const timer=setTimeout(()=>void refresh(),Math.max(25,Math.min(24*60*60*1000,next-Date.now()+25)));
    return ()=>clearTimeout(timer);
  },[items,refresh]);
  async function decide(decision:'approve'|'reject') {
    if (!selected || !reason.trim()) {setMessage('请填写审批理由');return;}
    setBusy(true);setMessage('');
    try {await request(`/admin/quota/requests/${selected.id}/decisions`,csrfToken,{decision,reason:reason.trim()},decisionKeys.current[decision]);
      setSelected(null);setReason('');setMessage(decision==='approve'?'新增额立即生效并替换旧额；既有正常租借继续':'申请已驳回；有效配额不变');await refresh();}
    catch(e) {setMessage(e instanceof Error?e.message:'审批失败');} finally {setBusy(false);}
  }
  const pending=items.filter(x=>x.status==='pending');
  return <><div className="page-head"><div><div className="eyebrow">ADMIN / GPU QUOTA</div><h1 tabIndex={-1}>配额审批</h1><p>只审批学生个人临时增额；不绑定服务器、不检查指定机器余量。</p></div></div>
    {loading?<LoadingState/>:error?<ErrorState description={error} onRetry={()=>void refresh()}/>:<><div className="panel"><div className="panel-pad line-head"><h2 className="section-title">待处理申请</h2><StatusBadge tone={pending.length?'warn':'neutral'}>{pending.length?`${pending.length} 条待审`:'暂无待审'}</StatusBadge></div>
      {pending.length?<div className="table-wrap" role="region" aria-label="待处理申请" tabIndex={0}><table className="table quota-approvals-table"><thead><tr><th>申请人</th><th>基础/已占</th><th>现行增额</th><th>本次申请</th><th>理由</th><th>操作</th></tr></thead><tbody>{pending.map(item=><tr key={item.id}><td><span className="quota-applicant" title={item.applicantEmail}>{item.applicantEmail}</span></td><td>2 / {item.occupiedGpu} 张</td><td>+{item.currentExtraGpu} 张</td><td>+{item.extraGpu} 张</td><td><span className="quota-reason" title={item.reason}>{item.reason}</span></td><td><Button onClick={()=>{decisionKeys.current={approve:crypto.randomUUID(),reject:crypto.randomUUID()};setReason('');setSelected(item);setMessage('');}}>处理申请</Button></td></tr>)}</tbody></table></div>:<EmptyState title="暂无待审申请" description="审批结果和历史变更会保留审计记录。"/>}</div>
      <div className="notice" style={{marginTop:16}}>批准瞬间立即生效一个日历月，最新增额替换旧增额。降低额度不终止已有正常租借，但限制后续新增 GPU；日租不支持续期。</div>
      <section className="panel" style={{marginTop:17}}><div className="panel-pad line-head"><h2 className="section-title">审批历史</h2></div>{items.filter(x=>x.status!=='pending').map(item=><div className="summary-row" key={item.id}><span>{item.applicantEmail} · +{item.extraGpu} 张 · {item.reason}</span><span>{labels[item.status]||item.status} · {date(item.decidedAt)}{item.decisionReason&&` · 审批理由：${item.decisionReason}`}{item.expiresAt&&` · 截止：${date(item.expiresAt)}`}</span></div>)}</section></>}
    {message&&<p className={`notice ${selected?'bad':'good'}`} role="status">{message}</p>}
    <ConfirmDialog open={!!selected} title="处理临时增额申请" confirmLabel="批准" onConfirm={()=>void decide('approve')} onCancel={()=>{setSelected(null);setReason('');setMessage('');}} busy={busy}>
      <p>申请 +{selected?.extraGpu} 张；基础 2 张、当前增额 +{selected?.currentExtraGpu} 张、已占 {selected?.occupiedGpu} 张。批准即刻生效并替换旧增额，一个日历月后失效。降低额度不会强停已有正常租借。</p>
      <FormField label="审批理由" value={reason} maxLength={500} onChange={e=>{decisionKeys.current={approve:crypto.randomUUID(),reject:crypto.randomUUID()};setReason(e.target.value);}}/>
      <Button variant="danger" disabled={busy} onClick={()=>void decide('reject')}>驳回</Button>
    </ConfirmDialog>
  </>;
}
