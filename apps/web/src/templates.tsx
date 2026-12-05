import { useEffect, useState } from 'react';
import { EmptyState, ErrorState, LoadingState } from './components';

export type TemplateVersion = { id:string; code:string; title:string; version:number; createdAt:string };
export const templateLabel = (item: Pick<TemplateVersion,'code'|'title'|'version'>) => `${item.title} · ${item.code} / v${item.version}`;
type PrivateImage = {id:string;name:string;sizeGiB:number;sourceInstanceId:string;sourceServerId:string;sourceDataState:string;createdAt:string;templateTitle:string;templateVersion:number;templateVersionId:string};
type ImageLibrary = {account:{quotaGiB:number;usedGiB:number;remainingGiB:number;notice:string;billingState:'active'|'frozen';rateMinorPerGiBHour:string;chargedMinor:string;frozenAt:string|null;resumedAt:string|null};images:PrivateImage[]};
const imageTime=(value:string|null)=>value?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'medium',timeStyle:'medium'}).format(new Date(value)):'—';

async function templates(admin:boolean):Promise<TemplateVersion[]> {
  const response=await fetch(`/api/v1/${admin?'admin':'student'}/templates`,{credentials:'same-origin',cache:'no-store'});
  const body=await response.json().catch(()=>null);
  if(!response.ok)throw new Error(body?.message||'模板读取失败，请重试');
  if(!body || !Array.isArray(body.templates) || !body.templates.every((item:unknown)=>{
    if(!item || typeof item!=='object')return false;
    const value=item as Record<string,unknown>;
    return typeof value.id==='string' && /^[1-9]\d*$/.test(value.id) && typeof value.code==='string' &&
      typeof value.title==='string' && typeof value.version==='number' && Number.isInteger(value.version) && value.version>0 &&
      typeof value.createdAt==='string' && !Number.isNaN(Date.parse(value.createdAt));
  }))throw new Error('模板响应无效，请重试');
  return body.templates as TemplateVersion[];
}

export function useTemplates(admin=false) {
  const [items,setItems]=useState<TemplateVersion[]|null>(null);
  const [error,setError]=useState('');
  const [revision,retry]=useState(0);
  useEffect(()=>{let active=true;setItems(null);setError('');
    void templates(admin).then(data=>{if(active)setItems(data)}).catch(cause=>{if(active)setError(cause.message)});
    return()=>{active=false};
  },[admin,revision]);
  return {items,error,retry:()=>retry(value=>value+1)};
}

export function StudentTemplatesPage({userId,onMarket}:{userId:string;onMarket:()=>void}) {
  const {items,error,retry}=useTemplates();
  const [tab,setTab]=useState<'templates'|'images'>('templates');
  const [images,setImages]=useState<ImageLibrary|null>(null);
  const [imageError,setImageError]=useState('');
  const [imageRevision,retryImages]=useState(0);
  useEffect(()=>{let active=true;setImages(null);setImageError('');
    void fetch('/api/v1/student/images',{credentials:'same-origin',cache:'no-store'}).then(async response=>{
      const body=await response.json().catch(()=>null);
      if(!response.ok||!body||!body.account||!Array.isArray(body.images))throw new Error(body?.message||'个人镜像读取失败，请重试');
      if(active)setImages(body as ImageLibrary);
    }).catch(cause=>{if(active)setImageError(cause.message)});
    return()=>{active=false};
  },[imageRevision]);
  useEffect(()=>{if(tab!=='images'||images?.account.billingState!=='frozen')return;
    const timer=window.setInterval(()=>{void fetch('/api/v1/student/images',{credentials:'same-origin',cache:'no-store'})
      .then(response=>response.ok?response.json():null).then(body=>{if(body?.account&&Array.isArray(body.images))setImages(body as ImageLibrary)})
      .catch(()=>undefined)},10000);
    return()=>window.clearInterval(timer);
  },[tab,images?.account.billingState]);
  return <div className="v3-page"><div className="v3-head"><div><div className="v3-eyebrow">ENVIRONMENTS / 预设环境</div><h1>镜像与运行环境。</h1><p>选择已发布的预设环境创建虚拟实例。来源版本在创建时固定。</p></div><button className="v3-quiet" onClick={onMarket}>浏览算力市场 ↗</button></div>
    <div className="v3-tabline"><button className={tab==='templates'?'active':''} aria-pressed={tab==='templates'} onClick={()=>setTab('templates')}>预设环境模板</button><button className={tab==='images'?'active':''} aria-pressed={tab==='images'} onClick={()=>setTab('images')}>个人镜像</button></div>
    {tab==='images'?<><div className="v3-library-lead"><div><span>个人镜像总量 / 额度</span><strong>{images?`${images.account.usedGiB} / ${images.account.quotaGiB} GiB`:'读取中'}</strong></div><div><span>可用额度</span><strong>{images?`${images.account.remainingGiB} GiB`:'—'}</strong></div><div><span>累计镜像费</span><strong>{images?`${(Number(images.account.chargedMinor)/100).toFixed(2)} 币`:'—'}</strong></div><div><span>计费状态</span><strong>{images?.account.billingState==='frozen'?'已冻结 · 只读':'计费中 · 正式入口未开放'}</strong></div></div>
      {images&&<p className={images.account.billingState==='frozen'?'notice bad':'notice'} role="status">费率 {Number(images.account.rateMinorPerGiBHour)} 分/GiB·小时（{(Number(images.account.rateMinorPerGiBHour)/100).toFixed(3)} 币/GiB·小时），按本人镜像总量与实际秒数累计。冻结时间：{imageTime(images.account.frozenAt)}；最近恢复：{imageTime(images.account.resumedAt)}。{images.account.billingState==='frozen'?'请联系管理员补发模拟余额；旧镜像只读保留，冻结期间不收费。':'补发后从恢复时刻继续计费。'}</p>}
      {imageError?<ErrorState description={imageError} onRetry={()=>retryImages(value=>value+1)}/>:images===null?<LoadingState label="读取个人镜像与额度…"/>:images.images.length===0?<EmptyState description="暂无个人镜像。正式保存入口将在后续验收完成后开放。"/>:images.images.map(image=><div className="v3-library-row" key={image.id}><div><b>{image.name}</b><span className="sub">本人私有 · 虚拟环境快照</span></div><div>{image.sourceServerId} / {image.sourceInstanceId.slice(0,8)}<span className="sub">实例来源 · {image.templateTitle} / v{image.templateVersion}</span></div><div>{image.sizeGiB} GiB</div><div>只读<span className="sub">{image.sourceDataState==='cleaned'?'来源已清理':'来源可追溯'}</span></div><div>{import.meta.env.VITE_INTERNAL_IMAGES==='true'&&images.account.billingState==='active'?<button className="v3-linkbtn" onClick={()=>{sessionStorage.setItem(`gridline:selected-image:${userId}`,image.id);sessionStorage.setItem(`gridline:selected-template:${userId}`,image.templateVersionId);onMarket()}}>内部验收使用 ↗</button>:<span className="sub">正式使用待开放</span>}</div></div>)}
      <p className="notice" role="status">个人镜像已按存储占用模拟计费。保存与使用正式入口待 Story 7.4 删除与调额闭环通过后开放；当前仅显示已有快照。</p>
      </>:<>
    {error?<ErrorState description={error} onRetry={retry}/>:items===null?<LoadingState label="读取预设环境版本…"/>:items.length===0?<div role="status"><EmptyState description="暂无可用模板。请联系管理员发布版本。"/><button className="v3-quiet" onClick={retry}>重试读取</button></div>:<>
      <div className="v3-library-lead"><div><span>来源类型</span><strong>平台预设</strong></div><div><span>版本</span><strong>创建时固定</strong></div><div><span>适用</span><strong>GPU / 独立无卡</strong></div></div>
      {items.map(item=><div className="v3-library-row" key={item.id}><div><b>{item.title}</b><span className="sub">虚拟环境 · {item.code}</span></div><div>代码 {item.code}<span className="sub">已发布版本</span></div><div>v{item.version}</div><div>可用</div><div><button className="v3-linkbtn" onClick={()=>{sessionStorage.setItem(`gridline:selected-template:${userId}`,item.id);onMarket()}}>以此选配 ↗</button></div></div>)}
      <p className="v3-footnote">模板更新不追改已创建实例；购买时仍会核验资源、配额、模拟余额及价格。</p></>}</>}
  </div>;
}

export function AdminTemplatesPage({csrfToken}:{csrfToken:string}) {
  const {items,error,retry}=useTemplates(true);
  const [code,setCode]=useState('');const [title,setTitle]=useState('');const [reason,setReason]=useState('');
  const [busy,setBusy]=useState(false);const [notice,setNotice]=useState('');
  const [pending,setPending]=useState<{payload:string;key:string}|null>(null);
  async function publish(){setBusy(true);setNotice('');try{
    const payload=JSON.stringify({code,title,reason});const key=pending?.payload===payload?pending.key:crypto.randomUUID();setPending({payload,key});
    const response=await fetch('/api/v1/admin/templates',{method:'POST',credentials:'same-origin',headers:{Origin:location.origin,'X-CSRF-Token':csrfToken,'Content-Type':'application/json','Idempotency-Key':key},body:payload});
    const body=await response.json().catch(()=>null);if(!response.ok)throw new Error(body?.message||'发布失败');
    setPending(null);setNotice(`已发布 ${templateLabel(body)}`);setTitle('');setReason('');retry();
  }catch(cause){setNotice(cause instanceof Error?cause.message:'发布失败，请重试')}finally{setBusy(false)}}
  return <div className="v3-page"><div className="v3-head"><div><div className="v3-eyebrow">ENVIRONMENTS / 模板管理</div><h1>预设环境模板。</h1><p>按代码顺序发布新版本；已发布内容不可修改或删除。</p></div></div>
    <div className="two-col"><section className="panel panel-pad"><h2 className="section-title">已发布版本</h2><div className="separator"/>{error?<ErrorState description={error} onRetry={retry}/>:items===null?<LoadingState label="读取模板版本…"/>:items.length===0?<EmptyState description="暂无模板。填写右侧信息发布首版。"/>:items.map(item=><div className="summary-row" key={item.id}><b>{templateLabel(item)}</b><span className="subtle">已发布</span></div>)}</section>
      <section className="panel panel-pad"><h2 className="section-title">发布新版本</h2><p className="subtle">同代码自动递增版本；环境仅为虚拟来源元数据。</p><label className="form-label" htmlFor="template-code">模板代码</label><input className="field template-field" id="template-code" value={code} onChange={event=>setCode(event.target.value)} placeholder="gridline-ubuntu"/><label className="form-label" htmlFor="template-title">版本标题</label><input className="field template-field" id="template-title" value={title} onChange={event=>setTitle(event.target.value)} placeholder="Ubuntu 24.04 · CUDA 基础环境"/><label className="form-label" htmlFor="template-reason">发布原因</label><textarea className="field template-field template-reason" id="template-reason" value={reason} onChange={event=>setReason(event.target.value)} placeholder="说明本次发布"/><button className="btn accent" disabled={busy} onClick={()=>void publish()}>{busy?'发布中…':'发布版本'}</button>{notice&&<p className="notice" role="status">{notice}</p>}</section></div>
  </div>;
}
