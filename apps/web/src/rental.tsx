import { useEffect, useState } from 'react';
import { ConfirmDialog, EmptyState, ErrorState, LoadingState } from './components';
import { money } from './wallet';
import { templateLabel, useTemplates } from './templates';

type Mode='hour'|'day'|'none';
const dailyRuntimeEnabled = import.meta.env.VITE_INTERNAL_DAILY_RENTAL === 'true';
const dailyEnabled = dailyRuntimeEnabled;
const publicImages = import.meta.env.VITE_PUBLIC_IMAGES === 'true';
const internalImages = (publicImages && import.meta.env.VITE_PUBLIC_IMAGE_RENTAL === 'true') || import.meta.env.VITE_INTERNAL_IMAGES === 'true';
const imageSaveEnabled = publicImages || internalImages;
type ImageOption={id:string;name:string;sizeGiB:number;templateVersionId:string};
type Quote={serverId:string;serverName:string;gpuModel:string;gpu:number;cpu:number;memoryGiB:number;storageGiB:number;hourlyPrice:string;dailyPrice:string;noCardHourlyPrice:string;gpuPrice:string;basePrice:string;gpuLimit:number;occupiedGpu:number;availableGpu:number;priceVersionId:string;templateVersionId:string;templateCode:string;templateTitle:string;templateVersion:number;
 sourceImageId?:string|null;
 balanceMinor:string;availableMinor:string;snapshotAt:string;onSale:boolean;available:{gpu:number;cpu:number;memoryGiB:number;storageGiB:number};estimatedPayableSeconds:number|null;
 mode:'hour'|'day'|'none';dailyGpuPrice:string;dailyBasePrice:string;dailyMaxDays:number;dayCount:number|null;scheduledEndAt:string|null;dayPrepaidMinor:string|null;dayQuotaCovers:boolean|null;retainedStorageGiB?:number;retainedUntil?:string};
type RuntimeState = 'gpu_running' | 'cpu_running' | 'stopped';
type RuntimePending = { key:string; rentalId:string; runState:RuntimeState; runtimeVersion:string };
type Rental={id:string;serverId:string;serverName:string;gpuModel:string;instanceId:string;templateVersionId:string;templateCode:string;templateTitle:string;templateVersion:number;sourceImageId?:string|null;sourceImageName?:string|null;gpu:number;cpu:number;memoryGiB:number;storageGiB:number;status:'active'|'billing_pending'|'ended';
 runState:RuntimeState;runtimeVersion:string;dataState:string;retainedUntil:string|null;startsAt:string;endedAt:string|null;paidThrough:string;accountedThrough:string;postedMinor:string;reservedMinor:string;accruedCost:string|null;costSnapshotAt:string;estimatedHourlyPrice:string|null;mode?:'hour'|'day'|'none';scheduledEndAt?:string|null;dayCount?:number|null;dailyPrice?:string|null;prepaidMinor?:string|null;acceptedEndAt:string|null;billingPendingSince:string|null;endReason:string|null;refundedMinor?:string|null};
class RentalHttpError extends Error { constructor(public status:number,public code:string,message:string){super(message)} }
type MonitorSample={seq:number;sampledAt:string;computeUtil:number|null;computeActive:boolean|null;memoryMiB:number|null;memoryReadActive:boolean|null;memoryWriteActive:boolean|null;conflict:boolean;valid:{util:boolean;compute:boolean;memory:boolean;read:boolean;write:boolean}};
type MonitorData={mode:Mode;rentalStatus:Rental['status'];endReason:string|null;evidence:{reason:string;resetReason:string|null;idleSince:string|null;latestAt:string|null;idleSeconds:number;eligible:boolean};samples:MonitorSample[]};
const monitorReason:Record<string,string>={no_samples:'尚无样本',idle:'连续有效空闲',activity:'检测到计算或显存读写活动，计时归零',invalid_metrics:'关键指标无效，计时归零并暂停回收',conflict:'同一时刻指标冲突，计时归零并暂停回收',missing_or_late:'采样间隔超过 2 分钟或样本迟到，计时归零',missing_or_stale:'监测缺测或过期，计时归零并暂停回收',late_or_conflicting_sequence:'迟到或冲突样本，计时归零并暂停回收',late_or_out_of_window:'窗外样本，计时归零并暂停回收',worker_error:'监测处理故障，计时归零并暂停回收'};
function MonitorPanel({rental,onReclaimed}:{rental:Rental;onReclaimed:()=>void}) {
 const [data,setData]=useState<MonitorData|null>(null);const [error,setError]=useState('');
 const [refresh,setRefresh]=useState(0);
 useEffect(()=>{if(rental.mode==='none')return;let active=true;const update=()=>{void load<MonitorData>(`/${rental.id}/monitor`).then(value=>{if(active){setData(value);setError('');if(value.rentalStatus==='ended'&&rental.status!=='ended')onReclaimed()}}).catch(cause=>{if(active){setData(null);setError(cause.message)}})};update();const timer=window.setInterval(update,30000);return()=>{active=false;window.clearInterval(timer)}},[rental.id,rental.mode,rental.status,refresh]);
 if(rental.mode==='none')return <div className="v3-monitor-data"><div className="v3-eyebrow">SIMULATED TELEMETRY · 模拟</div><h2>计算活动</h2><p className="notice">独立无卡实例没有 GPU 计算或显存监测指标，也不适用空闲回收。</p></div>;
 const samples=data?.samples??[];const latest=samples.slice(-60);const lines:string[]=[];let segment:string[]=[];let previous:MonitorSample|undefined;
 const firstTime=latest.length?new Date(latest[0].sampledAt).getTime():0;
 const timeSpan=Math.max(1,latest.length?new Date(latest[latest.length-1].sampledAt).getTime()-firstTime:1);
 const point=(s:MonitorSample)=>`${(new Date(s.sampledAt).getTime()-firstTime)*100/timeSpan},${100-Number(s.computeUtil)}`;
 latest.forEach(s=>{const valid=!s.conflict&&Object.values(s.valid).every(Boolean)&&s.computeUtil!==null;
  if(!valid||(previous&&new Date(s.sampledAt).getTime()-new Date(previous.sampledAt).getTime()>120000)) {if(segment.length>1)lines.push(segment.join(' '));segment=[]}
  if(valid)segment.push(point(s));
  previous=s;
 });if(segment.length>1)lines.push(segment.join(' '));
 const reason=data?.evidence.reason??'no_samples';const quality=['idle','activity'].includes(reason)?'有效':'监测不可用';
 return <div className="v3-monitor-data" aria-label="模拟 GPU 监测"><div className="v3-monitor-header"><div><div className="v3-eyebrow">SIMULATED TELEMETRY · 模拟</div><h2>计算活动</h2><p>模拟样本 · 1 分钟采样 · 最近更新 {data?.evidence.latestAt?fmt(data.evidence.latestAt):'尚无'}</p></div><button className="v3-linkbtn" onClick={()=>setRefresh(v=>v+1)}>刷新监测</button></div>
  {error&&<p className="notice warn" role="status">监测读取失败：{error}</p>}
  <div className="v3-monitor-status"><b>监测质量：{quality}</b><span>{monitorReason[reason]??reason}</span>{data?.evidence.resetReason&&data.evidence.resetReason!==reason&&<span>上次计时归零：{monitorReason[data.evidence.resetReason]??data.evidence.resetReason}</span>}</div>
  {rental.mode==='hour'?<p className="v3-idle">连续有效空闲：{data?.evidence.idleSince?`${Math.floor(data.evidence.idleSeconds/3600)} 小时 ${Math.floor(data.evidence.idleSeconds%3600/60)} 分钟`:'0 分钟'} · {data?.evidence.eligible?'达到 5 小时，等待系统核验回收':`距离 5 小时回收还需 ${data?.evidence.idleSince?Math.max(0,Math.ceil((18000-data.evidence.idleSeconds)/60)):300} 分钟有效证据`}</p>:<p className="v3-idle">{rental.mode==='day'?'日租':'独立无卡'}不适用空闲回收。</p>}
  <div className="v3-monitor-chart" role="img" aria-label={`模拟 GPU 计算利用率图。${latest.length} 个样本；缺测或无效处断开。`}><svg viewBox="0 0 100 100" preserveAspectRatio="none"><line x1="0" y1="100" x2="100" y2="100"/><line x1="0" y1="50" x2="100" y2="50"/>{lines.map((points,index)=><polyline key={index} points={points}/>)}{latest.filter(s=>!s.conflict&&Object.values(s.valid).every(Boolean)&&s.computeUtil!==null).map(s=><circle key={s.seq} cx={(new Date(s.sampledAt).getTime()-firstTime)*100/timeSpan} cy={100-Number(s.computeUtil)} r="1.1"/>)}</svg><div className="chart-labels"><span>{latest[0]?fmt(latest[0].sampledAt):'—'}</span><span>GPU 计算利用率 %</span><span>{latest.at(-1)?fmt(latest.at(-1)!.sampledAt):'—'}</span></div></div>
  <div className="table-wrap"><table className="table v3-monitor-table"><caption>模拟 GPU 监测样本；无效指标保留为空白，采样断点不补零</caption><thead><tr><th>序号 / 采样时刻</th><th>计算利用率</th><th>计算活动</th><th>显存占用</th><th>显存读 / 写</th><th>质量</th></tr></thead><tbody>{latest.slice().reverse().map(s=>{const valid=Object.values(s.valid).every(Boolean);return <tr key={s.seq}><td>#{s.seq} · {fmt(s.sampledAt)}</td><td>{s.valid.util?`${s.computeUtil}%`:'—'}</td><td>{s.valid.compute?(s.computeActive?'有':'无'):'—'}</td><td>{s.valid.memory?`${s.memoryMiB} MiB`:'—'}</td><td>{s.valid.read?(s.memoryReadActive?'有':'无'):'—'} / {s.valid.write?(s.memoryWriteActive?'有':'无'):'—'}</td><td>{s.conflict?'时间戳冲突':valid?'有效':'指标失效'}</td></tr>})}</tbody></table></div>
 </div>;
}
const dayEstimate=(rate:string,days:number)=>{const [whole,fraction='']=rate.split('.');const units=BigInt(whole)*10000n+BigInt((fraction+'0000').slice(0,4));const cents=(units*BigInt(days)+50n)/100n;return `${cents/100n}.${(cents%100n).toString().padStart(2,'0')}`};
const fmt=(at:string)=>new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'medium'}).format(new Date(at));
const retentionTime=(at:string)=>`${new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(new Date(at))}（Asia/Shanghai）`;
const runLabel=(state:string)=>state==='gpu_running'?'有卡运行':state==='stopped'?'已关机':state==='cpu_running'?'无卡运行':state;
function instanceMarker(rental:Rental) {
 if (rental.status==='ended'||rental.status==='billing_pending') return 'warn';
 if (rental.mode==='none') return 'cpu';
 if (rental.mode!=='day') return '';
 return rental.runState==='cpu_running'?'cpu':rental.runState==='stopped'?'off':'';
}
const displayPrice=(value:string)=>Number(value).toFixed(2);
type PurchaseTerms = {serverId:string;gpu:number;cpu:number;memoryGiB:number;storageGiB:number;priceVersionId:string;templateVersionId:string;imageId?:string};
type PurchasePending = {key:string; body:PurchaseTerms & ({mode:'hour'|'none'} | {mode:'day';days:number});restoreId?:string};
type DailyEndQuote={refundedMinor:string;unstartedDays?:number;status:string};
type EndPending={key:string;rentalId:string;reason:'shutdown'|'terminate'};
const pendingStore=(userId:string,operation:'purchase'|'end'|'runtime')=>`gridline:rental:${userId}:${operation}`;
function saved<T>(name:string):T|null {try{return JSON.parse(sessionStorage.getItem(name)??'null') as T|null}catch{return null}}
async function load<T>(url:string):Promise<T>{const response=await fetch(`/api/v1/student/rentals${url}`,{credentials:'same-origin',cache:'no-store'});
 if(!response.ok){const data=await response.json().catch(()=>null);throw new Error(data?.message||'租借信息读取失败，请重试')}
 return response.json() as Promise<T>}
async function post<T>(url:string,csrf:string,body:unknown,key?:string):Promise<T>{const response=await fetch(`/api/v1/student/rentals${url}`,{
 method:'POST',credentials:'same-origin',headers:{Origin:location.origin,'X-CSRF-Token':csrf,'Content-Type':'application/json',...(key?{'Idempotency-Key':key}:{})},body:JSON.stringify(body)});
 const data=await response.json();if(!response.ok)throw new RentalHttpError(response.status,data.code||'',data.message||'操作失败');return data as T}
function EndReceipt({rental,current}:{rental:Rental|null;current:boolean}){if(!rental||rental.status!=='ended')return null;return <section className="notice good" aria-label="结束结果清单"><b>结束结果清单</b><div className="summary-row"><span>有效结束时刻</span><b>{rental.endedAt?fmt(rental.endedAt):'待刷新'}</b></div><div className="summary-row"><span>最终已记费用</span><b>{money(rental.postedMinor)} 币</b></div>{rental.mode==='day'&&<div className="summary-row"><span>退租退款</span><b>{money(rental.refundedMinor??'0')} 币</b></div>}<div className="summary-row"><span>{rental.mode==='none'?'释放计算资源':'释放计算资源与配额'}</span><b>{rental.mode==='none'?'无 GPU 权益 / ':`${rental.gpu} 张 GPU / `}{rental.cpu} 核 CPU / {rental.memoryGiB} GiB 内存</b></div><div className="summary-row"><span>原服务器 / 数据状态</span><b>{rental.serverName}（{rental.serverId}） · 原订单 {rental.storageGiB} GiB · {rental.dataState==='cleaned'?'数据已清理，不可恢复':current&&rental.dataState==='retained'&&rental.retainedUntil?`免费保留至 ${retentionTime(rental.retainedUntil)}`:'历史订单已结束，原保留截止不再适用'}</b></div><div className="summary-row"><span>结束原因</span><b>{rental.endReason==='expired'?'租期到期':rental.endReason==='terminate'?(rental.mode==='none'?'主动结束':'主动退租'):rental.endReason==='shutdown'?'确认关机':rental.endReason==='balance_insufficient'?'余额不足':rental.endReason==='idle_reclaimed'?'连续有效空闲 5 小时自动回收':rental.endReason??'—'}</b></div></section>}
export function RentalConfigPage({userId,serverId,restoreId,restoreRentalId,csrfToken,onBack,onResult}:{userId:string;serverId:string;restoreId?:string;restoreRentalId?:string;csrfToken:string;onBack:()=>void;onResult:()=>void}){
 const [mode,setMode]=useState<Mode>('hour');const [days,setDays]=useState(1);const [dailyMax,setDailyMax]=useState(30);const [spec,setSpec]=useState({gpu:1,cpu:8,memoryGiB:32,storageGiB:100});
 const [quote,setQuote]=useState<Quote|null>(null);const [loading,setLoading]=useState(true);const [error,setError]=useState('');
 const [confirm,setConfirm]=useState(false);const [working,setWorking]=useState(false);
 const [notice,setNotice]=useState('');const [quoteVersion,setQuoteVersion]=useState(0);
 const store=restoreId?`gridline:rental:${userId}:restore:${restoreId}`:pendingStore(userId,'purchase');
 const [unresolved,setUnresolved]=useState<PurchasePending|null>(()=>saved<PurchasePending>(store));
 const [restoreRental,setRestoreRental]=useState<Rental|null>(null);
 const [restoreLoading,setRestoreLoading]=useState(!!restoreId);
 const [restoreLoadError,setRestoreLoadError]=useState('');
 const {items:templates,error:templatesError,retry:retryTemplates}=useTemplates();
 const [selectedTemplateId,setSelectedTemplateId]=useState(()=>sessionStorage.getItem(`gridline:selected-template:${userId}`)??'');
 const [sourceImageId,setSourceImageId]=useState(()=>internalImages&&!restoreId?sessionStorage.getItem(`gridline:selected-image:${userId}`)??'':'');
 const [imageOptions,setImageOptions]=useState<ImageOption[]>([]);
 const selectedImage=imageOptions.find(image=>image.id===sourceImageId);
 useEffect(()=>{if(selectedImage)setSelectedTemplateId(selectedImage.templateVersionId)},[selectedImage?.id]);
 useEffect(()=>{if(!internalImages||restoreId)return;let active=true;
  void fetch('/api/v1/student/images',{credentials:'same-origin',cache:'no-store'}).then(response=>response.json()).then(body=>{
   if(active){const options:ImageOption[]=body.account?.billingState==='frozen'?[]:body.images??[];
    setImageOptions(options);
    if(!options.some(image=>image.id===sourceImageId)){setSourceImageId('');sessionStorage.removeItem(`gridline:selected-image:${userId}`)}}}).catch(()=>{if(active)setImageOptions([])});
  return()=>{active=false};
 },[restoreId,userId]);
 const [restoreReload,setRestoreReload]=useState(0);
 useEffect(()=>{if(restoreId||!templates?.length)return;if(!templates.some(item=>item.id===selectedTemplateId))setSelectedTemplateId(templates[0].id)},[restoreId,templates,selectedTemplateId]);
 function finish(item:PurchasePending){if(item.restoreId)sessionStorage.setItem(`gridline:rental:${userId}:restore-success`,'原实例恢复成功；新订单已开始，旧订单及费用记录保留。');onResult()}
 useEffect(()=>{const item=saved<PurchasePending>(store);if(!item)return;
  void load<{id:string}>(`/${item.restoreId?'restore-result':'purchase-result'}?key=${encodeURIComponent(item.key)}`).then(result=>{if(result.id){sessionStorage.removeItem(store);setUnresolved(null);finish(item)}})
   .catch(()=>setNotice('原购买结果尚未确定。只能查询并重试原选配。'));
 },[store]);
 useEffect(()=>{if(!restoreId)return;let active=true;setRestoreLoading(true);setRestoreLoadError('');setRestoreRental(null);
  if(!restoreRentalId){setRestoreLoadError('恢复链接缺少原订单 ID，请从实例详情重新进入。');setRestoreLoading(false);return()=>{active=false}}
  void load<Rental>(`/${encodeURIComponent(restoreRentalId)}`).then(prior=>{
   if(!active)return;
   if(prior.id!==restoreRentalId||prior.instanceId!==restoreId||prior.serverId!==serverId||prior.status!=='ended'||prior.dataState!=='retained'||!prior.retainedUntil)
    throw new Error('恢复链接与原订单、实例或服务器不匹配，请从保留实例重新进入。');
   setRestoreRental(prior);setSpec({gpu:Math.max(1,prior.gpu),cpu:prior.cpu,memoryGiB:prior.memoryGiB,storageGiB:prior.storageGiB});setMode(prior.mode==='none'?'none':'hour');setRestoreLoading(false);
  }).catch(cause=>{if(active){setRestoreLoadError(`原订单读取失败：${cause.message||'请重试。'}`);setRestoreLoading(false)}});
  return()=>{active=false};
 },[restoreId,restoreRentalId,serverId,restoreReload]);
 useEffect(()=>{let current=true;setLoading(true);setError('');
  if(restoreId&&!restoreRental){setLoading(false);return()=>{current=false}}
  if(!restoreId&&(!templates||!selectedTemplateId||!templates.some(item=>item.id===selectedTemplateId))){setQuote(null);setLoading(false);return()=>{current=false}}
  const query=new URLSearchParams(Object.entries({...spec,gpu:mode==='none'?0:spec.gpu}).map(([key,value])=>[key,String(value)]));
  if(!restoreId)query.set('templateVersionId',selectedTemplateId);
  if(!restoreId&&selectedImage)query.set('imageId',selectedImage.id);
  if(mode==='day'&&dailyEnabled){query.set('mode','day');query.set('days',String(days))} else if(mode==='none') query.set('mode','none')
  void load<Quote>(restoreId?`/restore-quote/${encodeURIComponent(restoreId)}?${query}`:`/quote/${encodeURIComponent(serverId)}?${query}`).then(data=>{
   if(current){setQuote(data);setDailyMax(data.dailyMaxDays??30);setLoading(false)}
  })
   .catch(e=>{if(current){setQuote(null);setError(e.message);setLoading(false)}});
  return()=>{current=false};
 },[serverId,restoreId,restoreRental,templates,selectedTemplateId,selectedImage?.id,spec.gpu,spec.cpu,spec.memoryGiB,spec.storageGiB,mode,days,quoteVersion]);
 const availableForMode=mode==='hour'||mode==='none'||(mode==='day'&&dailyEnabled&&(dailyRuntimeEnabled||!!selectedImage));
 const dayPrepaid=quote?.mode==='day'&&quote.dayCount===days?quote.dayPrepaidMinor:null;
 const dayEnd=dayPrepaid!=null?quote?.scheduledEndAt:null;
 const matchesSpec=quote&&quote.serverId===serverId&&quote.mode===mode&&quote.gpu===(mode==='none'?0:spec.gpu)&&quote.cpu===spec.cpu&&
  quote.memoryGiB===spec.memoryGiB&&quote.storageGiB===spec.storageGiB;
 const coversFunds=quote&&(mode==='day'
  ? dayPrepaid!=null&&BigInt(quote.availableMinor)>=BigInt(dayPrepaid)
  : mode==='none' ? quote.estimatedPayableSeconds===null || quote.estimatedPayableSeconds>=1
  : BigInt(quote.availableMinor)>0n||Number(quote.hourlyPrice)===0);
 const meetsQuota=quote&&(mode==='none'||quote.availableGpu>=spec.gpu)&&
  (mode!=='day'||(quote.dayQuotaCovers===true&&quote.dayCount===days&&days>=1&&days<=dailyMax));
 const canBuy=availableForMode&&!loading&&!error&&(!restoreId||!!restoreRental)&&!!quote&&(!sourceImageId||!!selectedImage)&&(import.meta.env.VITE_INTERNAL_RENTAL === 'true'||!!selectedImage)&&!!(restoreId||templates?.some(item=>item.id===quote.templateVersionId&&item.id===selectedTemplateId))&&(!selectedImage||quote.sourceImageId===selectedImage.id)&&matchesSpec&&quote.onSale&&meetsQuota&&coversFunds&&
  (mode==='none'||quote.available.gpu>=spec.gpu)&&quote.available.cpu>=spec.cpu&&quote.available.memoryGiB>=spec.memoryGiB&&
  quote.available.storageGiB>=spec.storageGiB&&(!restoreId||spec.storageGiB>=(restoreRental?.storageGiB??0))&&!unresolved;
 function change(name:keyof typeof spec,value:string){const parsed=Number(value);setSpec(old=>({...old,[name]:Number.isSafeInteger(parsed)?parsed:0}));setNotice(unresolved?'原购买尚未确定，请先按原键重试。':'')}
 async function buy(retry=false){
  let item=unresolved;
  if(!retry){
   if(!quote||!canBuy)return;
   const terms={...spec,gpu:mode==='none'?0:spec.gpu,serverId,priceVersionId:quote.priceVersionId,templateVersionId:quote.templateVersionId,...(selectedImage?{imageId:selectedImage.id}:{})};
   item={key:crypto.randomUUID(),body:mode==='day'?{...terms,mode:'day',days}:{...terms,mode:mode==='none'?'none':'hour'},restoreId};
  }
  if(!item)return;setWorking(true);setError('');
  sessionStorage.setItem(store,JSON.stringify(item));setUnresolved(item);
  try{const existing=await load<{id:string}>(`/${item.restoreId?'restore-result':'purchase-result'}?key=${encodeURIComponent(item.key)}`).catch(()=>null);
   if(!existing?.id)await post(item.restoreId?`/${item.restoreId}/restore`:'',csrfToken,item.body,item.key);
   sessionStorage.removeItem(store);setUnresolved(null);setConfirm(false);finish(item)}
  catch(cause){if(cause instanceof RentalHttpError&&cause.status<500){sessionStorage.removeItem(store);setUnresolved(null);setConfirm(false);setNotice(cause.code==='RESELECT_REQUIRED'?`${cause.message}。已刷新报价和余量，请重新核对并再次确认；原选配已保留。`:cause.message);setQuoteVersion(v=>v+1);return}
   try{const existing=await load<{id:string}>(`/${item.restoreId?'restore-result':'purchase-result'}?key=${encodeURIComponent(item.key)}`);if(existing.id){sessionStorage.removeItem(store);setUnresolved(null);setConfirm(false);finish(item);return}}
   catch{/* 结果未知；原请求体与键已持久保留。 */}
   setNotice('提交结果尚未确定。请按原操作键查询并重试原选配；不会创建第二笔订单。');setConfirm(false)}finally{setWorking(false)}
 }

 if(restoreId&&(restoreLoading||restoreLoadError))return <div className="v3-page"><div className="v3-head"><div><div className="v3-eyebrow">RESTORE / 重新购买</div><h1>读取原实例。</h1></div><button className="v3-quiet" onClick={onBack}>返回实例 ↗</button></div>{restoreLoading?<LoadingState label="正在核对原订单与实例…"/>:<ErrorState description={restoreLoadError} onRetry={()=>setRestoreReload(v=>v+1)}/>}</div>;
 return <div className="v3-page"><div className="v3-head"><div><div className="v3-eyebrow">{restoreId?'RESTORE / 重新购买':'DEPLOY / 资源选配'}</div><h1>{restoreId?'恢复原实例。':'配置计算资源。'}</h1><p>{restoreId?`原服务器 ${serverId} 已锁定。重新选择使用方式和四维规格，成功后原实例与数据恢复。`:'选择使用方式、四维规格与环境来源，再核对模拟费用。成功即开始。'}</p>{restoreId&&<p className="subtle"><b>保留截止</b> {restoreRental?.retainedUntil?retentionTime(restoreRental.retainedUntil):'读取中'} · 恢复失败不会延长该时刻；仅能在原服务器恢复。</p>}</div><button className="v3-quiet" onClick={onBack}>{restoreId?'返回实例 ↗':'返回市场 ↗'}</button></div>
 <div className="v3-config"><div><section className="v3-flow-step"><div className="v3-step-num">01</div><div className="v3-step-main"><h2>使用方式</h2><p>{dailyEnabled?'小时 GPU、按天 GPU 与独立无卡均可在内部验收环境成交。':'三种模式互斥选配；小时 GPU 与独立无卡可在内部验收环境成交。'}</p><div className="v3-modes">{([['hour','小时 GPU','有卡运行 · 按实际秒数计费'],['day','按天 GPU',dailyEnabled?'连续 24h 日块 · 全额预扣':'连续 24h 日块 · 尚未开放'],['none','独立无卡','不占 GPU 与个人配额 · 按秒计费']] as const).map(([value,label,description])=><button key={value} className={`v3-mode ${mode===value?'active':''}`} aria-pressed={mode===value} onClick={()=>setMode(value)}><b>{label}</b><span>{description}</span></button>)}</div></div></section>
 <section className="v3-flow-step"><div className="v3-step-num">02</div><div className="v3-step-main"><h2>指定主机与四维资源</h2><p>四维资源自主选配；提交时重新核验可售、配额、余额与价格。</p><div className="v3-selected-host"><div><b>{quote?.gpuModel??serverId}</b><small>{loading?'读取容量中':quote?`${quote.serverName} · GPU ${quote.available.gpu} 张可用 · 快照 ${fmt(quote.snapshotAt)}`:'容量不可读'}</small></div>{restoreId?<span className="tiny">原服务器已锁定</span>:<button className="v3-linkbtn" onClick={onBack}>更换主机 ↗</button>}</div><div className="v3-grid-inputs">{([['gpu','GPU 张数','张'],['cpu','CPU','核'],['memoryGiB','内存','GiB'],['storageGiB','实例存储','GiB']] as const).map(([key,label,unit])=><div key={key}><label className="form-label" htmlFor={`rental-${key}`}>{label}</label><div className="input-group"><input className="field" type="number" id={`rental-${key}`} min="1" step="1" disabled={key==='gpu'&&mode==='none'} value={key==='gpu'&&mode==='none'?0:spec[key]} onChange={event=>change(key,event.target.value)}/><span className="unit">{unit}</span></div><div className="form-help">可用 {quote?.available[key]??'—'} {unit}{key==='gpu'&&quote?` · 个人可新增 ${quote.availableGpu} 张`:''}{quote&&availableForMode&&(key!=='gpu'||mode!=='none')&&spec[key]>quote.available[key]?<span className="gl-field-error" role="status"> · {label} 余量不足</span>:null}{key==='gpu'&&mode!=='none'&&quote&&availableForMode&&spec.gpu>quote.availableGpu?<span className="gl-field-error" role="status"> · 个人配额不足</span>:null}</div></div>)}</div>{restoreId&&restoreRental&&<p className="form-help">原存储 {restoreRental.storageGiB} GiB 已保留；新规格不得低于原保留量，仅新增部分占用容量。</p>}{mode==='day'&&<div><label className="form-label" htmlFor="rental-days">首购日块数</label><div className="input-group"><input className="field" type="number" id="rental-days" min="1" max={dailyMax} step="1" value={days||''} onChange={event=>{const count=Number(event.target.value);setDays(Number.isInteger(count)?count:0)}}/><span className="unit">天</span></div><div className="form-help">{dailyEnabled?`每块连续 24 小时，首购上限 ${dailyMax} 日。`:'连续 24 小时日块；该模式尚未开放成交。'}</div></div>}</div></section>
 <section className="v3-flow-step"><div className="v3-step-num">03</div><div className="v3-step-main"><h2>镜像与运行环境</h2><p>选择已发布的虚拟环境；实例创建时固定来源版本。</p>{restoreId?<div className="notice">原实例环境：{restoreRental?`${restoreRental.sourceImageId?`个人镜像 ${restoreRental.sourceImageName} · `:''}${templateLabel({code:restoreRental.templateCode,title:restoreRental.templateTitle,version:restoreRental.templateVersion})}`:'读取中'}。恢复不能更换来源。</div>:templatesError?<ErrorState description={templatesError} onRetry={retryTemplates}/>:templates===null?<LoadingState label="正在读取预设环境版本…"/>:templates.length===0?<div className="notice warn" role="status">暂无可用模板。请联系管理员发布版本，然后重试。<button className="v3-linkbtn" onClick={retryTemplates}>重试读取</button></div>:<><label className="form-label" htmlFor="rental-template">预设环境模板版本</label><select id="rental-template" className="v3-source-select" value={selectedTemplateId} onChange={event=>{setSourceImageId('');setSelectedTemplateId(event.target.value);sessionStorage.setItem(`gridline:selected-template:${userId}`,event.target.value);sessionStorage.removeItem(`gridline:selected-image:${userId}`)}}>{templates.map(item=><option key={item.id} value={item.id}>{templateLabel(item)}</option>)}</select>{internalImages&&<><label className="form-label" htmlFor="rental-image">{publicImages?'本人镜像来源':'内部验收：本人镜像来源'}</label><select id="rental-image" className="v3-source-select" value={sourceImageId} onChange={event=>{const image=imageOptions.find(item=>item.id===event.target.value);setSourceImageId(event.target.value);if(image)setSelectedTemplateId(image.templateVersionId);sessionStorage.setItem(`gridline:selected-image:${userId}`,event.target.value)}}><option value="">使用上方预设模板</option>{imageOptions.map(image=><option key={image.id} value={image.id}>{image.name} · {image.sizeGiB} GiB</option>)}</select></>}<p className="form-help">{internalImages?'本人镜像购买仍在提交时重验资金与冻结状态。':'个人镜像正式使用待 Story 7.4 闭环验收后开放。'}</p></>}</div></section></div>
 <aside className="v3-summary"><div className="v3-eyebrow">ORDER SUMMARY</div><h2>费用与确认</h2><p className="v3-summary-note">所有金额仅为平台内模拟币</p><div className="summary-row"><span>使用方式</span><b>{mode==='hour'?'小时 GPU':mode==='day'?'按天 GPU':'独立无卡'}</b></div><div className="summary-row"><span>个人 GPU 配额</span><b>{quote?`${mode==='none'?0:spec.gpu} / ${quote.gpuLimit} 已占 ${quote.occupiedGpu}`:'—'}</b></div><div className="summary-row"><span>模拟余额 / 可用</span><b>{quote?`${money(quote.balanceMinor)} / ${money(quote.availableMinor)}`:'—'} 币</b></div><div className="separator"/><div className="summary-row"><span>GPU {mode==='none'?0:spec.gpu} 张</span><b>{quote?(mode==='none'?'0.00':displayPrice(mode==='day'?quote.dailyGpuPrice:quote.gpuPrice)):'—'}</b></div><div className="summary-row"><span>CPU / 内存 / 存储</span><b>{quote?displayPrice(mode==='day'?quote.dailyBasePrice:quote.basePrice):'—'}</b></div>{mode==='day'&&<div className="summary-row"><span>连续日块</span><b>{days||'—'} × 24h</b></div>}<div className="separator"/><div className="summary-row total"><span>{mode==='day'?`预计 ${days} 个完整日块预扣`:'预计 1 小时'}</span><b>{quote?(mode==='day'?(dayPrepaid!=null?money(dayPrepaid):dailyEnabled?'—':dayEstimate(quote.dailyPrice,Math.max(0,days))):mode==='none'?displayPrice(quote.noCardHourlyPrice):displayPrice(quote.hourlyPrice)):'—'} 币</b></div><div className="v3-summary-note">{mode!=='day'&&quote?.estimatedPayableSeconds!=null?`估计可支付 ${quote.estimatedPayableSeconds} 秒（非使用时长承诺）。`:''} {mode==='day'?(dailyEnabled?`${dayEnd?`预计截止 ${fmt(dayEnd)}（上海时间）。`:''}成交时固定价格和规格，并一次预扣。`:'日租预计全额预扣，当前不支持成交。'):mode==='none'?'GPU 权益与个人配额占用均为零；优先保障 60 秒，余额不足时仅保障可付整数秒。实际按秒结算。':'优先保障 60 秒；短额仅保障可付整数秒。实际按秒结算。'}服务器 {serverId} · 环境 {quote?templateLabel({code:quote.templateCode,title:quote.templateTitle,version:quote.templateVersion}):'—'} · 价格版本 {quote?.priceVersionId??'—'}，快照 {quote?fmt(quote.snapshotAt):'—'}。</div>
 {loading?<LoadingState label="正在获取服务端报价…"/>:error?<ErrorState description={error} onRetry={()=>setQuoteVersion(v=>v+1)}/>:!canBuy?<p className="notice warn" role="status">{!availableForMode?'此模式尚未实现，不能正式成交。':mode==='none'&&quote?.estimatedPayableSeconds===0?'可用余额不足以支付下一秒，请先补足模拟余额。':mode==='day'&&quote?.dayQuotaCovers===false?'个人 GPU 配额无法覆盖整个日租区间。':'容量、余额或选配不足；请手动调整。'}</p>:<p className="notice good">确认时再次核验，当前快照不保证成交。</p>}
 {notice&&<p className="notice warn" role="status">{notice}</p>}{unresolved&&<p className="notice warn" role="status">原购买结果待核；已保存原选配与操作键。<button type="button" className="v3-linkbtn" disabled={working} onClick={()=>void buy(true)}>查询并重试原购买</button></p>}<button className="v3-primary" disabled={!canBuy||working} onClick={()=>setConfirm(true)}>核对并确认 ↗</button></aside></div>
 {quote&&<ConfirmDialog open={confirm} title="确认即时购买" confirmLabel="确认购买" busy={working} onCancel={()=>setConfirm(false)} onConfirm={()=>void buy()}><p><b>{serverId}</b> · {mode==='day'?'按天 GPU':mode==='none'?'独立无卡':'小时 GPU'} · GPU {mode==='none'?0:spec.gpu} 张 / CPU {spec.cpu} 核 / 内存 {spec.memoryGiB} GiB / 存储 {spec.storageGiB} GiB</p><div className="notice">环境 {templateLabel({code:quote.templateCode,title:quote.templateTitle,version:quote.templateVersion})} · 价格版本 {quote.priceVersionId} · {mode==='day'?<>{days} 个连续日块 · 一次预扣 {money(dayPrepaid??'0')} 币 · 可用余额 {money(quote.availableMinor)} 币。成交即开始，截止根据实际成交时间计算。{quote.scheduledEndAt?<>按当前报价快照预计截止 {fmt(quote.scheduledEndAt)}（上海时间）。</>:null}</>:<>预计 1 小时 {mode==='none'?quote.noCardHourlyPrice:quote.hourlyPrice} 币 · 可用余额 {money(quote.availableMinor)} 币。成功后立即开始，{mode==='none'?'无 GPU 权益且不占个人 GPU 配额；':''}按实际秒数结算并滚动冻结；{mode==='none'?'':'结束后计算资源释放，实例数据免费保留 15×24 小时。'}</>}</div></ConfirmDialog>}</div>;
}
function DailyRuntimeActions({ rental, disabled, change, detail = false }: {
 rental:Rental; disabled:boolean; change:(rental:Rental, next:RuntimeState)=>void; detail?:boolean
}) {
 if (!dailyRuntimeEnabled || rental.mode !== 'day' || rental.status !== 'active' ||
   !rental.scheduledEndAt || Date.parse(rental.costSnapshotAt) >= Date.parse(rental.scheduledEndAt)) return null;
 const startClass = detail ? 'btn' : 'v4-inline-primary';
 const shutdownClass = detail ? 'btn danger' : 'v4-inline-danger';
 return <>
  {rental.runState !== 'gpu_running' &&
    <button className={startClass} disabled={disabled} onClick={()=>change(rental,'gpu_running')}>有卡开机</button>}
  {rental.runState !== 'cpu_running' &&
    <button className={startClass} disabled={disabled} onClick={()=>change(rental,'cpu_running')}>
      {rental.runState==='stopped'?'无卡开机':'切换无卡'}
    </button>}
  {rental.runState !== 'stopped' &&
    <button className={shutdownClass} disabled={disabled} onClick={()=>change(rental,'stopped')}>关机</button>}
 </>;
}

export function RentalsPage({userId,csrfToken,onMarket,onRestore,onBalanceChanged,focusInstanceId}:{userId:string;csrfToken:string;onMarket:()=>void;onRestore:(rental:Rental)=>void;onBalanceChanged:()=>void;focusInstanceId?:string}){
 const [rentals,setRentals]=useState<Rental[]|null>(null);const [error,setError]=useState('');const [version,setVersion]=useState(0);
 const [filter,setFilter]=useState('all');const [selected,setSelected]=useState<Rental|null>(null);const [detailId,setDetailId]=useState<string|null>(null);
 const [imageAccount,setImageAccount]=useState<{remainingGiB:number;overQuotaGiB:number;billingState:string;rateMinorPerGiBHour:string}|null>(null);
 const [imageName,setImageName]=useState('');const [imageSaving,setImageSaving]=useState(false);
 const imageSaveStore=`gridline:rental:${userId}:image-save`;
 const [pendingImageSave,setPendingImageSave]=useState<{key:string;body:{instanceId:string;name:string}}|null>(()=>saved(imageSaveStore));
 useEffect(()=>{if(!imageSaveEnabled||!detailId)return;let active=true;
  void fetch('/api/v1/student/images',{credentials:'same-origin',cache:'no-store'}).then(response=>response.json()).then(body=>{if(active)setImageAccount(body.account??null)}).catch(()=>{if(active)setImageAccount(null)});
  return()=>{active=false};
 },[detailId,version]);
 useEffect(()=>{if(imageAccount?.billingState!=='frozen'||!detailId)return;
  const timer=window.setInterval(()=>setVersion(value=>value+1),10000);
  return()=>window.clearInterval(timer);
 },[imageAccount?.billingState,detailId]);
 async function saveImage(instanceId:string){const item=pendingImageSave??{key:crypto.randomUUID(),body:{instanceId,name:imageName.trim()}};
  if(!item.body.name)return;setImageSaving(true);sessionStorage.setItem(imageSaveStore,JSON.stringify(item));setPendingImageSave(item);
  try{const response=await fetch('/api/v1/student/images',{method:'POST',credentials:'same-origin',headers:{Origin:location.origin,'X-CSRF-Token':csrfToken,'Content-Type':'application/json','Idempotency-Key':item.key},body:JSON.stringify(item.body)});
   const body=await response.json();if(!response.ok){if(response.status<500){sessionStorage.removeItem(imageSaveStore);setPendingImageSave(null)}throw new Error(body.message||'保存失败')}
   sessionStorage.removeItem(imageSaveStore);setPendingImageSave(null);setResult(`个人镜像 ${body.name} 已保存；从成功时刻开始按秒计费。`);setImageName('');setVersion(value=>value+1);
  }catch(cause){setResult(cause instanceof Error?cause.message:'镜像保存失败')}finally{setImageSaving(false)}}
 const [focusedRental,setFocusedRental]=useState<Rental|null>(null);
 const [reason,setReason]=useState<'shutdown'|'terminate'>('shutdown');const [working,setWorking]=useState(false);const [result,setResult]=useState(()=>{const key=`gridline:rental:${userId}:restore-success`;const notice=sessionStorage.getItem(key);sessionStorage.removeItem(key);return notice??''});const [endReceipt,setEndReceipt]=useState<Rental|null>(null);
 const [dailyEndQuote,setDailyEndQuote]=useState<DailyEndQuote|null>(null);
 const [dailyEndQuoteError,setDailyEndQuoteError]=useState('');
 const [dailyEndQuoteVersion,refreshDailyEndQuote]=useState(0);
 const [shutdown,setShutdown]=useState<Rental|null>(null);
 const runtimeStore=pendingStore(userId,'runtime');
 const [pendingRuntime,setPendingRuntime]=useState<RuntimePending|null>(()=>saved<RuntimePending>(runtimeStore));
 const [runtimeBusy,setRuntimeBusy]=useState(false);
 const endStore=pendingStore(userId,'end');const [unresolvedEnd,setUnresolvedEnd]=useState<EndPending|null>(()=>saved<EndPending>(endStore));
 const deleteStore=`gridline:rental:${userId}:delete`;
 const [deleteTarget,setDeleteTarget]=useState<Rental|null>(null);
 const [pendingDelete,setPendingDelete]=useState<{key:string;instanceId:string}|null>(()=>saved(deleteStore));
 const [deleteWorking,setDeleteWorking]=useState(false);
 useEffect(()=>{const item=saved<EndPending>(endStore);if(!item)return;
  void load<{status:string}>(`/end-result?key=${encodeURIComponent(item.key)}`).then(found=>{
   if(found.status){sessionStorage.removeItem(endStore);setUnresolvedEnd(null);setResult(found.status==='ended'?'结束结果已核对：计算资源与配额已释放。':'结束请求已受理，账务待核；资源仍保留。');setVersion(v=>v+1)}
  }).catch(()=>setResult('原退租结果尚未确定；请查询并重试原请求。'));
 },[endStore]);
 useEffect(()=>{let active=true;void load<{rentals:Rental[]}>('').then(data=>{if(active){setRentals(data.rentals);setError('')}}).catch(e=>{if(active)setError(e.message)});return()=>{active=false}},[version]);
 useEffect(()=>{if(!focusInstanceId)return;let active=true;
  const target=rentals?.find(r=>r.instanceId===focusInstanceId);
  if(target){setFocusedRental(null);setDetailId(target.id);return()=>{active=false}}
  void load<Rental>(`/instance/${encodeURIComponent(focusInstanceId)}`).then(item=>{
   if(active){setFocusedRental(item);setDetailId(item.id);setError('')}
  }).catch(cause=>{if(active)setError(cause.message)});
  return()=>{active=false};
 },[focusInstanceId,rentals,version]);
 useEffect(()=>{if(!pendingDelete)return;void load<{dataState:string}>(`/delete-result?key=${encodeURIComponent(pendingDelete.key)}`).then(found=>{
  if(found.dataState==='cleaned'){sessionStorage.removeItem(deleteStore);setPendingDelete(null);setDeleteTarget(null);setResult('删除结果已核对：实例数据不可恢复，存储已释放。');setVersion(v=>v+1)}
 }).catch(()=>{/* Keep the original key available to resolve an unknown result. */});},[deleteStore,pendingDelete]);
 const currentRentals=rentals?.filter((r,index,list)=>list.findIndex(item=>item.instanceId===r.instanceId)===index);
 const currentIds=new Set(currentRentals?.map(r=>r.id));
 const shown=rentals?.filter(r=>filter==='all'||(filter==='retained'?currentIds.has(r.id)&&r.status==='ended'&&r.dataState==='retained':
  filter==='pending'?r.status==='billing_pending':r.status==='active'&&r.runState===filter))??[];
 async function deleteRetained(retry=false) {
  const item=retry?pendingDelete:deleteTarget?{key:crypto.randomUUID(),instanceId:deleteTarget.instanceId}:null;
  if(!item)return;
  sessionStorage.setItem(deleteStore,JSON.stringify(item));setPendingDelete(item);setDeleteWorking(true);setError('');
  try {
   const found=await load<{dataState:string}>(`/delete-result?key=${encodeURIComponent(item.key)}`).catch(()=>null);
   const outcome=found?.dataState?found:await post<{dataState:string}>(`/${item.instanceId}/delete-retained`,csrfToken,{confirm:true},item.key);
   if(outcome.dataState==='cleaned'){
    sessionStorage.removeItem(deleteStore);setPendingDelete(null);setDeleteTarget(null);
    setResult('保留数据已删除且不可恢复；仅本实例存储已释放，个人镜像保留。');setVersion(v=>v+1);
   }
  } catch(cause) {
   if(cause instanceof RentalHttpError&&cause.status<500){sessionStorage.removeItem(deleteStore);setPendingDelete(null);setDeleteTarget(null);setError(cause.message);setVersion(v=>v+1)}
   else setResult('删除结果尚未确定。请用原操作键查询并重试。');
  } finally{setDeleteWorking(false)}
 }
 async function applyRuntime(item:RuntimePending) {
  setRuntimeBusy(true);
  setError('');
  setResult('');
  sessionStorage.setItem(runtimeStore,JSON.stringify(item));
  setPendingRuntime(item);
  try {
   const updated = await post<Pick<Rental,'runState'|'runtimeVersion'>>(
    `/${item.rentalId}/runtime`,csrfToken,{ runState:item.runState,runtimeVersion:item.runtimeVersion },item.key);
   setResult(`实例${runLabel(updated.runState)}。日租权益、资源和费用不变。`);
   sessionStorage.removeItem(runtimeStore);
   setPendingRuntime(null);
   setShutdown(null);
   setVersion(v=>v+1);
  } catch (cause) {
   setShutdown(null);
   if (cause instanceof RentalHttpError && cause.status < 500) {
    sessionStorage.removeItem(runtimeStore);
    setPendingRuntime(null);
    setError(cause.message);
    setVersion(v=>v+1);
   } else {
    setResult('运行状态变更结果尚未确定，请按原操作重试。');
   }
  } finally { setRuntimeBusy(false); }
 }
 function submitRuntime(rental:Rental, runState:RuntimeState) {
  if (runtimeBusy || pendingRuntime) return;
  void applyRuntime({ key:crypto.randomUUID(), rentalId:rental.id, runState, runtimeVersion:rental.runtimeVersion });
 }
 function chooseRuntime(rental:Rental, runState:RuntimeState) {
  if (runState==='stopped') setShutdown(rental);
  else submitRuntime(rental,runState);
 }
 const runtimeControls=<>
  {pendingRuntime&&!runtimeBusy&&<p className="notice warn" role="status">运行状态变更待核。
   <button type="button" className="v3-linkbtn" onClick={()=>void applyRuntime(pendingRuntime)}>查询并重试原操作</button></p>}
  <ConfirmDialog open={!!shutdown} title="确认关闭日租实例？" confirmLabel="确认关机"
   busy={runtimeBusy} onCancel={()=>setShutdown(null)} onConfirm={()=>{if(shutdown)submitRuntime(shutdown,'stopped')}}>
   {shutdown&&<><p>{shutdown.instanceId.slice(0,8)} · {shutdown.serverName??shutdown.serverId}</p>
    <div className="notice">关机后仍占用 {shutdown.gpu} 张 GPU、{shutdown.cpu} 核 CPU、
      {shutdown.memoryGiB} GiB 内存、{shutdown.storageGiB} GiB 存储及 GPU 配额，日费不变。
      原租期截止 {shutdown.scheduledEndAt?fmt(shutdown.scheduledEndAt):'—'}（上海时间）。</div></>}
  </ConfirmDialog>
 </>;
 useEffect(()=>{
  if(selected?.mode!=='day') return;
  let active=true;
  setDailyEndQuote(null);
  setDailyEndQuoteError('');
  void load<DailyEndQuote>(`/${selected.id}/end-quote`).then(quote=>{
   if(active)setDailyEndQuote(quote);
  }).catch(cause=>{if(active)setDailyEndQuoteError(cause.message)});
  return ()=>{active=false};
 },[selected,dailyEndQuoteVersion]);
 function selectDailyEnd(rental:Rental) {
  setDailyEndQuote(null);
  setDailyEndQuoteError('');
  setReason('terminate');
  setSelected(rental);
 }
 async function end(retry=false){if(!retry&&(!selected||unresolvedEnd||(selected.mode==='day'&&!dailyEndQuote)))return;
  const item=retry?unresolvedEnd:selected?{key:crypto.randomUUID(),rentalId:selected.id,reason}:null;if(!item)return;
  const cardless=(selected?.id===item.rentalId?selected:rentals?.find(r=>r.id===item.rentalId))?.mode==='none';
  sessionStorage.setItem(endStore,JSON.stringify(item));setUnresolvedEnd(item);setWorking(true);
  try{const found=await load<{status:string}>(`/end-result?key=${encodeURIComponent(item.key)}`).catch(()=>null);
   const response=found?.status?found:await post<{status:string}>(`/${item.rentalId}/end`,csrfToken,{reason:item.reason},item.key);
   sessionStorage.removeItem(endStore);setUnresolvedEnd(null);setSelected(null);setResult(response.status==='billing_pending'?(cardless?'结束待核：已受理结束请求，计算资源暂保留，恢复后按受理时刻核账。':'退租待核：已受理结束请求，资源和权益暂保留，恢复后按受理时刻核账。'):(cardless?'结束已确认：计算资源已释放，实例数据和存储免费保留 15×24 小时。':'结束已确认：计算资源和 GPU 配额已释放，实例数据按规则免费保留。'));if(response.status==='ended'){onBalanceChanged();try{setEndReceipt(await load<Rental>(`/${item.rentalId}`))}catch{setEndReceipt(null)}}setVersion(v=>v+1)}
  catch(e){if(e instanceof RentalHttpError&&e.status<500){sessionStorage.removeItem(endStore);setUnresolvedEnd(null);setError(e.message);return}
   try{const found=await load<{status:string}>(`/end-result?key=${encodeURIComponent(item.key)}`);if(found.status){sessionStorage.removeItem(endStore);setUnresolvedEnd(null);setSelected(null);setResult(found.status==='ended'?(cardless?'结束结果已核对：CPU 与内存已释放，存储继续保留。':'结束结果已核对：计算资源与配额已释放。'):'结束请求已受理，账务待核；资源仍保留。');if(found.status==='ended'){onBalanceChanged();try{setEndReceipt(await load<Rental>(`/${item.rentalId}`))}catch{setEndReceipt(null)}}setVersion(v=>v+1);return}}catch{/* 原键尚无已提交结果，保留供重试。 */}
   setResult('结束结果尚未确定；原请求与操作键已保存，请查询并重试。');setVersion(v=>v+1)}finally{setWorking(false)}}

 const dailyEndControl=selected?.mode==='day';
 const endTitle=dailyEndControl?'确认退租':reason==='shutdown'?'确认关机并结束':selected?.mode==='none'?'确认主动结束':'确认主动退租';
 const endControls=<ConfirmDialog open={!!selected} title={endTitle} confirmLabel={endTitle} danger busy={working}
  confirmDisabled={dailyEndControl&&!dailyEndQuote} onCancel={()=>setSelected(null)} onConfirm={()=>void end()}>
  <p>{selected?.instanceId.slice(0,8)} · {selected?.serverName??selected?.serverId}</p>
  <div className="notice warn">{selected?.mode==='none'?'无 GPU 权益。CPU、内存将在结算后释放，存储继续占用；实例数据和存储免费保留 15×24 小时。':'GPU、CPU、内存及配额在结算后释放，实例数据和存储免费保留 15×24 小时。'}
   {!dailyEndControl&&'按实际已用秒数及价格段计费，订单最终只舍入一次；未用冻结金额释放。账务待核时先记录受理时刻，资源暂不释放。'}</div>
  {dailyEndControl&&(dailyEndQuote
   ?<div className="notice warn">{dailyEndQuote.status==='ended'?'订单已经结束，以下为结算结果。':<>已开始的 24 小时块按原价结算。预计 {dailyEndQuote.unstartedDays} 个未开始完整块按原成交价退款。</>}
     {' '}预计退款 <b>{money(dailyEndQuote.refundedMinor)} 币</b>，实际金额随退租生效时刻确定。</div>
   :dailyEndQuoteError?<ErrorState description={dailyEndQuoteError} onRetry={()=>refreshDailyEndQuote(n=>n+1)}/>
    :<LoadingState label="读取日块退款金额…"/>)}
 </ConfirmDialog>;
 const deleteControls=<><ConfirmDialog open={!!deleteTarget} title="删除保留中的实例数据" confirmLabel="确认删除" danger
  busy={deleteWorking} onCancel={()=>setDeleteTarget(null)} onConfirm={()=>void deleteRetained()}>
  <p>{deleteTarget?.instanceId.slice(0,8)} · {deleteTarget?.serverName}</p>
  <div className="notice warn">确认删除该实例的磁盘、代码、数据集和环境后，将无法恢复。
   仅释放本实例存储；历史订单、费用和个人镜像保留。</div>
 </ConfirmDialog>{pendingDelete&&!deleteWorking&&<p className="notice warn" role="status">删除结果待核。
  <button type="button" className="v3-linkbtn" onClick={()=>void deleteRetained(true)}>查询并重试原操作</button></p>}</>;
 const detail=rentals?.find(r=>r.id===detailId)??(focusedRental?.id===detailId?focusedRental:null);
 const currentDetail=!!detail&&(currentIds.has(detail.id)||focusInstanceId===detail.instanceId);
 const dailyDetail=detail?.mode==='day';
 if(detail)return <div className="v3-page"><div className="v3-head"><div><div className="v3-eyebrow">INSTANCE / {detail.instanceId.slice(0,8)} · {detail.serverName??detail.serverId}</div><h1>{detail.gpuModel??detail.serverId} <span style={{fontWeight:420,color:'var(--muted)'}}>/ {detail.instanceId.slice(0,8)}</span></h1><p>{dailyDetail?'按天 GPU':detail.mode==='none'?'独立无卡':'小时 GPU'} · 创建来源 {detail.sourceImageId?`个人镜像 ${detail.sourceImageName} · `:''}{templateLabel({code:detail.templateCode,title:detail.templateTitle,version:detail.templateVersion})} · 创建于 {fmt(detail.startsAt)}</p></div><button className="v3-quiet" onClick={()=>setDetailId(null)}>返回实例列表 ↗</button></div>
 {result&&<p className="notice good" role="status">{result}</p>}{unresolvedEnd&&<p className="notice warn" role="status">{rentals?.find(r=>r.id===unresolvedEnd.rentalId)?.mode==='none'?'原结束结果待核。':'原退租结果待核。'}<button type="button" className="v3-linkbtn" disabled={working} onClick={()=>void end(true)}>{rentals?.find(r=>r.id===unresolvedEnd.rentalId)?.mode==='none'?'查询并重试原结束':'查询并重试原退租'}</button></p>}{error&&<ErrorState description={error} onRetry={()=>setVersion(v=>v+1)}/>}
 {imageSaveEnabled&&detail.dataState!=='cleaned'&&<section className="panel panel-pad" aria-label={publicImages?'保存个人镜像':'内部镜像保存'}><h2 className="section-title">{publicImages?'保存个人镜像':'保存个人镜像 · 内部验收'}</h2><p className="subtle">快照预计 {detail.storageGiB} GiB；剩余额度 {imageAccount?.remainingGiB??'读取中'} GiB。持续费用 {(Number(imageAccount?.rateMinorPerGiBHour??'1.8')*detail.storageGiB/100).toFixed(4)} 币/小时，按实际秒数计费。来源实例清理不删除镜像。</p><label className="form-label" htmlFor="save-image-name">镜像名称</label><input className="field" id="save-image-name" value={imageName} readOnly={!!pendingImageSave} onChange={event=>setImageName(event.target.value)} placeholder="实验环境快照"/><button className="btn accent" disabled={!!pendingImageSave||imageSaving||!imageAccount||imageAccount.billingState==='frozen'||detail.storageGiB>imageAccount.remainingGiB||imageName.trim().length<2} onClick={()=>void saveImage(detail.instanceId)}>{imageSaving?'保存中…':'确认保存镜像'}</button>{pendingImageSave&&<p className="notice warn" role="status">镜像保存结果待核。<button type="button" className="v3-linkbtn" disabled={imageSaving} onClick={()=>void saveImage(pendingImageSave.body.instanceId)}>按原键重试保存</button></p>}{imageAccount&&imageAccount.overQuotaGiB>0&&<p className="notice bad" role="status">当前镜像超额 {imageAccount.overQuotaGiB} GiB；已有镜像保留，新增保存须先调整额度。</p>}{imageAccount?.billingState==='frozen'&&<p className="notice bad" role="status">镜像账户已冻结；请联系管理员补发模拟余额。</p>}</section>}
 <div className="v3-detail-top"><section className="v3-monitor-shell"><MonitorPanel key={detail.id} rental={detail} onReclaimed={()=>{setVersion(v=>v+1);onBalanceChanged()}}/><div className="v3-mini-metrics"><div><span>CPU 占用</span><b>{detail.status==='ended'?'—':detail.cpu+' 核'}</b><small>{detail.status==='ended'?'已释放':'配额已占'}</small><div className="v3-mini-bar"><i style={{width:detail.status==='ended'?'0%':'100%'}}/></div></div><div><span>内存占用</span><b>{detail.status==='ended'?'—':detail.memoryGiB+' GiB'}</b><small>{detail.status==='ended'?'已释放':'配额已占'}</small><div className="v3-mini-bar"><i style={{width:detail.status==='ended'?'0%':'100%'}}/></div></div><div><span>原订单存储规格</span><b>{detail.dataState==='cleaned'?'0 GiB':`${detail.storageGiB} GiB`}</b><small>{detail.dataState==='cleaned'?'已释放':detail.status==='ended'&&detail.dataState!=='retained'?'当前实例已恢复':'持续占用'}</small><div className="v3-mini-bar"><i style={{width:detail.dataState==='cleaned'?'0%':'100%'}}/></div></div></div></section>
 <aside className="v3-side-action"><div className="v3-eyebrow">RESOURCE STATE</div><h2>权益与操作</h2><div className="summary-row"><span>原服务器</span><b>{detail.serverName}（{detail.serverId}）</b></div><div className="summary-row"><span>GPU 权益</span><b>{detail.status==='ended'||detail.mode==='none'?'无':`${detail.gpu} 张 · ${dailyDetail?'日租':'小时租借'}`}</b></div><div className="summary-row"><span>实例当前运行</span><b>{runLabel(detail.runState)}</b></div><div className="summary-row"><span>账务状态</span><b>{detail.status==='billing_pending'?'待核':detail.status==='ended'?'已结算':dailyDetail?'已预扣':'按秒计费'}</b></div><div className="summary-row"><span>基础资源</span><b>{detail.dataState==='cleaned'?'存储已释放':detail.status==='ended'?'仅存储':dailyDetail?
  `${detail.cpu} 核 CPU / ${detail.memoryGiB} GiB 内存 / ${detail.storageGiB} GiB 存储`:
  `${detail.cpu} 核 / ${detail.memoryGiB} GiB`}</b></div>{dailyDetail?<><div className="summary-row"><span>租期截止</span><b>{detail.scheduledEndAt?fmt(detail.scheduledEndAt):'—'}</b></div><div className="summary-row"><span>日块成交价</span><b>{detail.dailyPrice} 币 × {detail.dayCount} 天</b></div><div className="summary-row"><span>全额预扣</span><b>{money(detail.prepaidMinor??'0')} 币</b></div></>:<><div className="summary-row"><span>截至 {fmt(detail.costSnapshotAt)} 已发生费用</span><b>{detail.accruedCost} 币</b></div><div className="summary-row"><span>已入账整数费用</span><b>{money(detail.postedMinor)} 币</b></div><div className="summary-row"><span>预计一小时费用</span><b>{detail.estimatedHourlyPrice} 币</b></div><div className="summary-row"><span>冻结金额</span><b>{money(detail.reservedMinor)} 币</b></div></>}<div className="separator"/>{detail.status==='ended'?<><p className="subtle">原服务器 {detail.serverName}（{detail.serverId}）· {currentDetail&&detail.dataState==='retained'&&detail.retainedUntil?`数据免费保留至 ${retentionTime(detail.retainedUntil)}`:detail.dataState==='cleaned'?'数据已清理，不可恢复':'历史订单已结束；原实例已恢复，原保留截止不再适用'}。</p>{currentDetail&&detail.dataState==='retained'&&detail.retainedUntil&&<button className="btn accent" onClick={()=>onRestore(detail)}>在原服务器恢复 ↗</button>}{currentDetail&&detail.dataState==='retained'&&<button className="btn danger" disabled={deleteWorking||!!pendingDelete} onClick={()=>setDeleteTarget(detail)}>删除保留数据</button>}</>:dailyDetail?<><div className="v3-action-row"><DailyRuntimeActions detail rental={detail}
  disabled={runtimeBusy||!!pendingRuntime} change={chooseRuntime}/>
  {dailyRuntimeEnabled&&<button className="btn danger" disabled={working||!!unresolvedEnd} onClick={()=>selectDailyEnd(detail)}>退租</button>}</div>
  <p className="subtle">有卡、无卡或关机期间保留 GPU 权益、四维资源及配额，日费不变。</p></>:<><div className="v3-action-row"><button className="btn danger" disabled={working||!!unresolvedEnd||(detail.mode==='none'&&detail.status!=='active')} onClick={()=>{setReason('shutdown');setSelected(detail)}}>关机并结束</button><button className="btn danger" disabled={working||!!unresolvedEnd||(detail.mode==='none'&&detail.status!=='active')} onClick={()=>{setReason('terminate');setSelected(detail)}}>{detail.mode==='none'?'主动结束':'主动退租'}</button></div><p className="subtle">{detail.mode==='none'?'无 GPU 权益；持续按秒计费。结束后释放 CPU 与内存，存储和数据免费保留 15×24 小时。':'结束后释放计算资源并保留数据；'}待核时运行态与资源暂不改变。</p></>}</aside></div>
 <div className="v3-detail-bottom"><section><div className="v3-eyebrow">INSTANCE HISTORY</div><h2>状态与事件</h2><div className="summary-row"><span>租借起点</span><b>{fmt(detail.startsAt)}</b></div><div className="summary-row"><span>{dailyDetail?'租期截止':'已保障至'}</span><b>{fmt(detail.paidThrough)}</b></div>{!dailyDetail&&<div className="summary-row"><span>最后入账至</span><b>{fmt(detail.accountedThrough)}</b></div>}<div className="summary-row"><span>数据</span><b>{detail.status==='ended'&&currentDetail&&detail.dataState==='retained'&&detail.retainedUntil?`免费保留至 ${retentionTime(detail.retainedUntil)}`:detail.status==='ended'&&detail.dataState==='cleaned'?'数据已清理，不可恢复':detail.status==='ended'?'历史订单已结束；原实例已恢复':detail.status==='billing_pending'?'账务待核，尚未开始保留':'租借结束后免费保留 15×24 小时'}</b></div></section><section><div className="v3-eyebrow">COST TRACE</div><h2>模拟费用</h2><p className="v3-muted">{dailyDetail?'一次预扣全部日块，成交价格锁定。':'按实际秒数与价格分段计费；已记录费用与冻结金额分别显示。'}</p></section></div>
 <EndReceipt rental={endReceipt?.id===detail.id?endReceipt:detail} current={currentDetail}/>{endControls}{deleteControls}{runtimeControls}</div>;
 return <div className="v3-page"><div className="v3-head"><div><div className="v3-eyebrow">MY INSTANCES / 运行资产</div><h1>我的实例。</h1><p>GPU 权益、实例运行态和资源占用分别记录；状态变化不等于权益变化。</p></div><button className="v3-primary" onClick={onMarket}>租用新实例 ↗</button></div>
 <div className="v3-instance-summary"><div><strong>{currentRentals?.filter(r=>r.status!=='ended'&&r.runState!=='stopped').length??'—'}</strong><span>运行中 / 待核</span></div><div><strong>{currentRentals?.filter(r=>r.status!=='ended').reduce((n,r)=>n+r.gpu,0)??'—'}</strong><span>GPU 配额已占</span></div><div><strong>{currentRentals?.filter(r=>r.status==='ended'&&r.dataState==='retained').length??'—'}</strong><span>数据保留中</span></div></div>
 <div className="v3-tabline" role="group" aria-label="实例筛选">{[['all','全部'],['gpu_running','有卡运行'],['cpu_running','无卡运行'],['stopped','已关机'],['pending','账务待核'],['retained','数据保留']].map(([key,label])=><button key={key} className={filter===key?'active':''} aria-pressed={filter===key} onClick={()=>setFilter(key)}>{label}</button>)}</div>
 {result&&<p className="notice good" role="status">{result}</p>}{unresolvedEnd&&<p className="notice warn" role="status">{rentals?.find(r=>r.id===unresolvedEnd.rentalId)?.mode==='none'?'原结束结果待核。':'原退租结果待核。'}<button type="button" className="v3-linkbtn" disabled={working} onClick={()=>void end(true)}>{rentals?.find(r=>r.id===unresolvedEnd.rentalId)?.mode==='none'?'查询并重试原结束':'查询并重试原退租'}</button></p>}<EndReceipt rental={endReceipt} current={!!endReceipt&&currentIds.has(endReceipt.id)}/>{error&&<ErrorState description={error} onRetry={()=>setVersion(v=>v+1)}/>}{!rentals&&!error&&<LoadingState label="读取实例中…"/>}
 {rentals&&<><div className="v3-instance-head"><span/><span>实例 / 主机</span><span>使用方式与 GPU 权益</span><span>运行 / 数据状态</span><span>资源与费用</span><span/></div><div className="v3-instance-list">{shown.length?shown.map(r=><div className="v3-instance-row" key={r.id}><i className={`v3-status ${instanceMarker(r)}`}/><div><b>{r.instanceId.slice(0,8)}</b><span className="sub">原服务器 {r.serverName}（{r.serverId}）</span></div><div><b>{r.mode==='day'?'按天 GPU':r.mode==='none'?'独立无卡':'小时 GPU'}</b><span className="sub">{r.status==='ended'||r.mode==='none'?'无 GPU 权益':`${r.gpu} 张 GPU 权益`}</span></div><div><b>{r.status==='billing_pending'?(r.acceptedEndAt?r.mode==='none'?'结束待核 · 尚未释放资源':'退租待核 · 尚未释放资源':'账务待核 · 保留权益'):r.status==='ended'?(currentIds.has(r.id)&&r.dataState==='retained'?'数据保留':'历史订单 · 已结束'):runLabel(r.runState)}</b><span className="sub">{r.status==='ended'&&currentIds.has(r.id)&&r.dataState==='retained'&&r.retainedUntil?`免费保留至 ${retentionTime(r.retainedUntil)}`:r.status==='ended'&&r.dataState==='cleaned'?'数据已清理 · 不可恢复':r.status==='ended'?'原实例已恢复 · 原保留截止不再适用':r.status==='billing_pending'?'账务待核，尚未开始保留':`${r.mode==='day'?'租期截止':'已保障至'} ${fmt(r.paidThrough)}`}</span></div><div><b>{r.status==='ended'?`原订单存储规格 ${r.storageGiB} GiB`:`${r.cpu} 核 / ${r.memoryGiB} GiB / ${r.storageGiB} GiB`}</b><span className="sub">{r.mode==='day'?<>预扣 {money(r.prepaidMinor??'0')} 币 · {r.dayCount} 天</>:<>已记费用 {money(r.postedMinor)} 币 · 冻结 {money(r.reservedMinor)} 币</>}</span></div><div className="v4-row-actions"><DailyRuntimeActions rental={r} disabled={runtimeBusy||!!pendingRuntime} change={chooseRuntime}/>{r.status!=='ended'&&(r.mode==='hour'||r.mode==='none'&&r.status==='active')&&<button className="v4-inline-danger" disabled={working||!!unresolvedEnd} onClick={()=>{setReason('shutdown');setSelected(r)}}>关机并结束</button>}<button className="v3-linkbtn" onClick={()=>setDetailId(r.id)}>详情 ↗</button></div></div>):<EmptyState description="当前分类没有实例。"/>}</div></>}
 {endControls}{deleteControls}{runtimeControls}</div>;
}
