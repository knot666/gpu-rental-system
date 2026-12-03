import { useEffect, useState } from 'react';
import { Button, LoadingState } from './components';

type PriceNotice = { id:string;serverId:string;title:string;content:string;createdAt:string;effectiveAt:string };
type RetentionNotice = {id:string;instanceId:string;serverId:string;hoursBefore:number;retainedUntil:string;
 createdAt:string;dataState:string;action:'restore_or_delete'|'view'};
const timestamp=(date:string)=>new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',
 day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(new Date(date));

export function PriceNoticesPage({onServer,onInstance}:{onServer:(id:string)=>void;onInstance:(id:string)=>void}) {
 const [prices,setPrices]=useState<PriceNotice[]>([]);
 const [retention,setRetention]=useState<RetentionNotice[]>([]);
 const [priceLoading,setPriceLoading]=useState(true),[retentionLoading,setRetentionLoading]=useState(true);
 const [priceError,setPriceError]=useState(false),[retentionError,setRetentionError]=useState(false);
 const [priceVersion,setPriceVersion]=useState(0),[retentionVersion,setRetentionVersion]=useState(0);
 useEffect(()=>{let live=true;setPriceLoading(true);setPriceError(false);
  void fetch('/api/v1/student/notices',{credentials:'same-origin',cache:'no-store'})
   .then(async response=>{if(!response.ok)throw new Error();return response.json() as Promise<{notices:PriceNotice[]}>})
   .then(data=>{if(live)setPrices(data.notices)}).catch(()=>{if(live)setPriceError(true)})
   .finally(()=>{if(live)setPriceLoading(false)});
  return()=>{live=false};
 },[priceVersion]);
 useEffect(()=>{let live=true;setRetentionLoading(true);setRetentionError(false);
  void fetch('/api/v1/student/rentals/retention-notices',{credentials:'same-origin',cache:'no-store'})
   .then(async response=>{if(!response.ok)throw new Error();return response.json() as Promise<{notices:RetentionNotice[]}>})
   .then(data=>{if(live)setRetention(data.notices)}).catch(()=>{if(live)setRetentionError(true)})
   .finally(()=>{if(live)setRetentionLoading(false)});
  return()=>{live=false};
 },[retentionVersion]);
 const entries=[...prices.map(value=>({kind:'price' as const,value,date:value.createdAt})),
  ...retention.map(value=>({kind:'retention' as const,value,date:value.createdAt}))]
  .sort((a,b)=>b.date.localeCompare(a.date));
 return <><div className="page-head"><div><div className="eyebrow">STUDENT WORKSPACE / 虚拟资源平台</div>
  <h1 tabIndex={-1}>通知中心</h1><p>提醒包含对象、原因、时刻和下一步；送达失败不延长已购权益或数据保留。</p></div></div>
  {(priceLoading||retentionLoading)&&<LoadingState label="正在加载通知…"/>}
  {priceError&&<div className="notice bad" role="alert">价格通知暂时无法加载。 <Button onClick={()=>setPriceVersion(value=>value+1)}>重试价格通知</Button></div>}
  {retentionError&&<div className="notice bad" role="alert">保留提醒暂时无法加载。 <Button onClick={()=>setRetentionVersion(value=>value+1)}>重试保留提醒</Button></div>}
   <div className="panel">{entries.length?entries.map(entry=>entry.kind==='price'?<div className="price-notice-row" key={`p-${entry.value.id}`}>
    <div><div className="tiny">价格调整 · {timestamp(entry.value.createdAt)} (Asia/Shanghai)</div>
     <strong>{entry.value.title}</strong><span className="subtle">{entry.value.content} · {timestamp(entry.value.effectiveAt)} 生效</span></div>
    <button className="link" onClick={()=>onServer(entry.value.serverId)}>查看对象 →</button>
   </div>:<div className="price-notice-row" key={`r-${entry.value.id}`}>
    <div><div className="tiny">数据保留 · {entry.value.hoursBefore} 小时提醒 · {timestamp(entry.value.createdAt)} (Asia/Shanghai)</div>
     <strong>实例 {entry.value.instanceId.slice(0,8)} 的保留数据即将到期</strong>
     <span className="subtle">原因：保留截止临近。原服务器 {entry.value.serverId} · 截止 {timestamp(entry.value.retainedUntil)}（Asia/Shanghai）。
      {entry.value.action==='view'?' 当前状态已变化，请查看现况。':' 可进入实例恢复或主动删除。'}</span></div>
    <button className="link" onClick={()=>onInstance(entry.value.instanceId)}>{entry.value.action==='view'?'查看现况 →':'查看并操作 →'}</button>
   </div>):!priceLoading&&!retentionLoading&&!priceError&&!retentionError?<div className="price-notices-empty" role="status"><strong>当前没有提醒</strong><br/>关键事件会显示在这里。</div>:null}</div>
 </>;
}
