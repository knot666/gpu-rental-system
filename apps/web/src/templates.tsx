import { useEffect, useState } from 'react';
import { ConfirmDialog, EmptyState, ErrorState, LoadingState } from './components';

export type TemplateVersion = { id:string; code:string; title:string; version:number; createdAt:string };
export const templateLabel = (item: Pick<TemplateVersion,'code'|'title'|'version'>) => `${item.title} · ${item.code} / v${item.version}`;
type PrivateImage = {id:string;name:string;sizeGiB:number;sourceInstanceId:string;sourceServerId:string;sourceDataState:string;createdAt:string;templateTitle:string;templateVersion:number;templateVersionId:string};
type ImageLibrary = {account:{quotaGiB:number;usedGiB:number;remainingGiB:number;notice:string;billingState:'active'|'frozen';rateMinorPerGiBHour:string;chargedMinor:string;frozenAt:string|null;resumedAt:string|null};images:PrivateImage[]};
type QuotaAccount = {userId:string;email:string;quotaGiB:number;usedGiB:number;overQuotaGiB:number;billingState:'active'|'frozen'};
const publicImages=import.meta.env.VITE_PUBLIC_IMAGES==='true';
const publicImageRental=publicImages&&import.meta.env.VITE_PUBLIC_IMAGE_RENTAL==='true';
const imageUseEnabled=publicImageRental||import.meta.env.VITE_INTERNAL_IMAGES==='true';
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

export function StudentTemplatesPage({userId,csrfToken,onMarket}:{userId:string;csrfToken:string;onMarket:()=>void}) {
  const deleteStore=`gridline:image-delete:${userId}`;
  const {items,error,retry}=useTemplates();
  const [tab,setTab]=useState<'templates'|'images'>('templates');
  const [images,setImages]=useState<ImageLibrary|null>(null);
  const [imageError,setImageError]=useState('');
  const [imageRevision,retryImages]=useState(0);
  const [deleteTarget,setDeleteTarget]=useState<PrivateImage|null>(null);
  const [deleteBusy,setDeleteBusy]=useState(false);
  const [deleteNotice,setDeleteNotice]=useState('');
  const [pendingDelete,setPendingDelete]=useState<{id:string;key:string}|null>(()=>{try{return JSON.parse(sessionStorage.getItem(deleteStore)??'null')}catch{return null}});
  async function deleteImage(){if(!deleteTarget)return;setDeleteBusy(true);setDeleteNotice('');try{
    const key=pendingDelete?.id===deleteTarget.id?pendingDelete.key:crypto.randomUUID();setPendingDelete({id:deleteTarget.id,key});sessionStorage.setItem(deleteStore,JSON.stringify({id:deleteTarget.id,key}));
    const response=await fetch(`/api/v1/student/images/${deleteTarget.id}/delete`,{method:'POST',credentials:'same-origin',headers:{Origin:location.origin,'X-CSRF-Token':csrfToken,'Content-Type':'application/json','Idempotency-Key':key},body:JSON.stringify({confirm:true})});
    const body=await response.json().catch(()=>null);if(!response.ok)throw new Error(body?.message||'删除失败，请按原键重试');
    setPendingDelete(null);sessionStorage.removeItem(deleteStore);setDeleteTarget(null);setDeleteNotice(`${deleteTarget.name} 已删除；已释放 ${deleteTarget.sizeGiB} GiB 额度，已有实例不受影响。`);retryImages(value=>value+1);
  }catch(cause){setDeleteNotice(cause instanceof Error?cause.message:'删除失败，请重试')}finally{setDeleteBusy(false)}}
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
    {tab==='images'?<><div className="v3-library-lead"><div><span>个人镜像总量 / 额度</span><strong>{images?`${images.account.usedGiB} / ${images.account.quotaGiB} GiB`:'读取中'}</strong></div><div><span>可用额度</span><strong>{images?`${Math.max(0,images.account.remainingGiB)} GiB`:'—'}</strong></div><div><span>累计镜像费</span><strong>{images?`${(Number(images.account.chargedMinor)/100).toFixed(2)} 币`:'—'}</strong></div><div><span>计费状态</span><strong>{images?.account.billingState==='frozen'?'已冻结 · 只读':publicImageRental?'计费中 · 可保存与使用':publicImages?'计费中 · 可保存与删除':'计费中 · 正式入口未开放'}</strong></div></div>
      {images&&images.account.usedGiB>images.account.quotaGiB&&<p className="notice bad" role="status">当前超额 {images.account.usedGiB-images.account.quotaGiB} GiB；已有镜像保留，删除可释放额度，新增保存须先调整额度。</p>}
      {images&&<p className={images.account.billingState==='frozen'?'notice bad':'notice'} role="status">费率 {Number(images.account.rateMinorPerGiBHour)} 分/GiB·小时（{(Number(images.account.rateMinorPerGiBHour)/100).toFixed(3)} 币/GiB·小时），按本人镜像总量与实际秒数累计。冻结时间：{imageTime(images.account.frozenAt)}；最近恢复：{imageTime(images.account.resumedAt)}。{images.account.billingState==='frozen'?'请联系管理员补发模拟余额；冻结期间不可保存或使用，仍可删除旧镜像释放额度，且不补扣冻结期费用。':'补发后从恢复时刻继续计费。'}</p>}
      {deleteNotice&&<p className="notice" role="status">{deleteNotice}</p>}
      {imageError?<ErrorState description={imageError} onRetry={()=>retryImages(value=>value+1)}/>:images===null?<LoadingState label="读取个人镜像与额度…"/>:images.images.length===0?<EmptyState description={publicImages?'暂无个人镜像。可从本人实例详情保存虚拟环境快照。':'暂无个人镜像。正式保存入口将在后续验收完成后开放。'}/>:images.images.map(image=><div className="v3-library-row" key={image.id}><div><b>{image.name}</b><span className="sub">本人私有 · 虚拟环境快照</span></div><div>{image.sourceServerId} / {image.sourceInstanceId.slice(0,8)}<span className="sub">实例来源 · {image.templateTitle} / v{image.templateVersion}</span></div><div>{image.sizeGiB} GiB</div><div>只读<span className="sub">{image.sourceDataState==='cleaned'?'来源已清理':'来源可追溯'}</span></div><div className="v4-row-actions">{imageUseEnabled&&images.account.billingState==='active'?<button className="v3-linkbtn" onClick={()=>{sessionStorage.setItem(`gridline:selected-image:${userId}`,image.id);sessionStorage.setItem(`gridline:selected-template:${userId}`,image.templateVersionId);onMarket()}}>{publicImages?'使用镜像 ↗':'内部验收使用 ↗'}</button>:<span className="sub">{images.account.billingState==='frozen'?'冻结期间不可使用':'正式使用待开放'}</span>}{(publicImages||imageUseEnabled)&&<button className="v4-inline-danger" onClick={()=>{setDeleteNotice('');setDeleteTarget(image)}}>删除</button>}</div></div>)}
      <p className="notice" role="status">{publicImageRental?'个人镜像按存储占用模拟计费；可从实例详情保存、从此页使用或删除。':publicImages?'个人镜像可保存和删除；镜像来源新购须等对应租借方式满足正式开放条件。':'个人镜像已按存储占用模拟计费。保存、使用和删除的正式入口尚未开放。'}</p>
      <ConfirmDialog open={!!deleteTarget} title="删除个人镜像" confirmLabel="确认删除" danger busy={deleteBusy} onCancel={()=>setDeleteTarget(null)} onConfirm={()=>void deleteImage()}><p>删除镜像 <b>{deleteTarget?.name}</b>（{deleteTarget?.sizeGiB} GiB）。将结清删除前的模拟费用，停止后续费用并释放额度。已由此镜像创建的实例不受影响；删除后不能再用它创建新实例。</p>{deleteNotice&&<p className="notice bad" role="alert">{deleteNotice}</p>}</ConfirmDialog>
      </>:<>
    {error?<ErrorState description={error} onRetry={retry}/>:items===null?<LoadingState label="读取预设环境版本…"/>:items.length===0?<div role="status"><EmptyState description="暂无可用模板。请联系管理员发布版本。"/><button className="v3-quiet" onClick={retry}>重试读取</button></div>:<>
      <div className="v3-library-lead"><div><span>来源类型</span><strong>平台预设</strong></div><div><span>版本</span><strong>创建时固定</strong></div><div><span>适用</span><strong>GPU / 独立无卡</strong></div></div>
      {items.map(item=><div className="v3-library-row" key={item.id}><div><b>{item.title}</b><span className="sub">虚拟环境 · {item.code}</span></div><div>代码 {item.code}<span className="sub">已发布版本</span></div><div>v{item.version}</div><div>可用</div><div><button className="v3-linkbtn" onClick={()=>{sessionStorage.setItem(`gridline:selected-template:${userId}`,item.id);onMarket()}}>以此选配 ↗</button></div></div>)}
      <p className="v3-footnote">模板更新不追改已创建实例；购买时仍会核验资源、配额、模拟余额及价格。</p></>}</>}
  </div>;
}

export function AdminTemplatesPage({csrfToken}:{csrfToken:string}) {
  const fieldRules = {
    code: '2–32 个字符，以小写英文字母开头，仅使用小写字母、数字和短横线。',
    title: '2–120 个字符，可使用中文。',
    reason: '4–500 个字符，简述本次发布的原因。',
  };
  const {items,error,retry}=useTemplates(true);
  const [code,setCode]=useState('');const [title,setTitle]=useState('');const [reason,setReason]=useState('');
  const [busy,setBusy]=useState(false);const [notice,setNotice]=useState('');
  const [invalidField,setInvalidField]=useState<keyof typeof fieldRules | null>(null);
  const [pending,setPending]=useState<{payload:string;key:string}|null>(null);
  async function publish(){
    setNotice('');
    if (!/^[a-z][a-z0-9-]{1,31}$/.test(code)) { setInvalidField('code'); return; }
    if (title.trim().length < 2 || title.trim().length > 120) { setInvalidField('title'); return; }
    if (reason.trim().length < 4 || reason.trim().length > 500) { setInvalidField('reason'); return; }
    setInvalidField(null);setBusy(true);try{
    const payload=JSON.stringify({code,title,reason});const key=pending?.payload===payload?pending.key:crypto.randomUUID();setPending({payload,key});
    const response=await fetch('/api/v1/admin/templates',{method:'POST',credentials:'same-origin',headers:{Origin:location.origin,'X-CSRF-Token':csrfToken,'Content-Type':'application/json','Idempotency-Key':key},body:payload});
    const body=await response.json().catch(()=>null);if(!response.ok)throw new Error(body?.message||'发布失败');
    setPending(null);setNotice(`已发布 ${templateLabel(body)}`);setTitle('');setReason('');retry();
  }catch(cause){setNotice(cause instanceof Error?cause.message:'发布失败，请重试')}finally{setBusy(false)}}
  return <div className="v3-page"><div className="v3-head"><div><div className="v3-eyebrow">ENVIRONMENTS / 模板管理</div><h1>预设环境模板。</h1><p>按代码顺序发布新版本；已发布内容不可修改或删除。</p></div></div>
    <AdminImageQuotas csrfToken={csrfToken}/>
    <div className="two-col"><section className="panel panel-pad"><h2 className="section-title">已发布版本</h2><div className="separator"/>{error?<ErrorState description={error} onRetry={retry}/>:items===null?<LoadingState label="读取模板版本…"/>:items.length===0?<EmptyState description="暂无模板。填写右侧信息发布首版。"/>:items.map(item=><div className="summary-row" key={item.id}><b>{templateLabel(item)}</b><span className="subtle">已发布</span></div>)}</section>
      <section className="panel panel-pad">
        <h2 className="section-title">发布新版本</h2><p className="subtle">同代码自动递增版本。环境为虚拟来源元数据。</p>
        <label className="form-label" htmlFor="template-code">模板代码</label>
        <input className="field template-field" id="template-code" value={code} onChange={event=>{setCode(event.target.value);if(invalidField==='code')setInvalidField(null);}} placeholder="gridline-ubuntu" aria-describedby="template-code-hint" aria-invalid={invalidField==='code'}/>
        <p className="form-help" id="template-code-hint">{fieldRules.code}</p>
        <label className="form-label" htmlFor="template-title">版本标题</label>
        <input className="field template-field" id="template-title" value={title} onChange={event=>{setTitle(event.target.value);if(invalidField==='title')setInvalidField(null);}} placeholder="Ubuntu 24.04 · CUDA 基础环境" aria-describedby="template-title-hint" aria-invalid={invalidField==='title'}/>
        <p className="form-help" id="template-title-hint">{fieldRules.title}</p>
        <label className="form-label" htmlFor="template-reason">发布原因</label>
        <textarea className="field template-field template-reason" id="template-reason" value={reason} onChange={event=>{setReason(event.target.value);if(invalidField==='reason')setInvalidField(null);}} placeholder="例如：更新 Ubuntu 基础环境" aria-describedby="template-reason-hint" aria-invalid={invalidField==='reason'}/>
        <p className="form-help" id="template-reason-hint">{fieldRules.reason}</p>
        <button className="btn accent" disabled={busy} onClick={()=>void publish()}>{busy?'发布中…':'发布版本'}</button>
        {invalidField&&<p className="notice bad" role="alert">请检查{({code:'模板代码',title:'版本标题',reason:'发布原因'})[invalidField]}。{fieldRules[invalidField]}</p>}
        {notice&&<p className="notice" role="status">{notice}</p>}
      </section></div>
  </div>;
}

function AdminImageQuotas({csrfToken}:{csrfToken:string}) {
  const quotaStore='gridline:image-quota:pending';
  const [accounts,setAccounts]=useState<QuotaAccount[]|null>(null);
  const [error,setError]=useState('');
  const [revision,retry]=useState(0);
  const [target,setTarget]=useState<QuotaAccount|null>(null);
  const [quota,setQuota]=useState('');
  const [reason,setReason]=useState('');
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [pending,setPending]=useState<{payload:string;key:string}|null>(()=>{try{return JSON.parse(sessionStorage.getItem(quotaStore)??'null')}catch{return null}});
  useEffect(()=>{let active=true;setAccounts(null);setError('');void fetch('/api/v1/admin/image-quotas',{credentials:'same-origin',cache:'no-store'}).then(async response=>{
    const body=await response.json().catch(()=>null);if(!response.ok||!body||!Array.isArray(body.accounts))throw new Error(body?.message||'镜像额度读取失败');
    if(active)setAccounts(body.accounts as QuotaAccount[]);
  }).catch(cause=>{if(active)setError(cause.message)});return()=>{active=false}},[revision]);
  async function changeQuota(){if(!target)return;setBusy(true);setNotice('');try{
    const value=Number(quota);if(!quota.trim()||!Number.isSafeInteger(value)||value<0||value>1000000||reason.trim().length<2||reason.trim().length>500)throw new Error('请输入 0–1000000 GiB 整数额度和 2–500 字原因');
    const payload=JSON.stringify({quotaGiB:value,reason:reason.trim()});const key=pending?.payload===`${target.userId}:${payload}`?pending.key:crypto.randomUUID();setPending({payload:`${target.userId}:${payload}`,key});sessionStorage.setItem(quotaStore,JSON.stringify({payload:`${target.userId}:${payload}`,key}));
    const response=await fetch(`/api/v1/admin/image-quotas/${target.userId}`,{method:'POST',credentials:'same-origin',headers:{Origin:location.origin,'X-CSRF-Token':csrfToken,'Content-Type':'application/json','Idempotency-Key':key},body:payload});
    const body=await response.json().catch(()=>null);if(!response.ok)throw new Error(body?.message||'额度调整失败，请重试');
    setNotice(`${target.email} 镜像额度已从 ${body.previousQuotaGiB} 调为 ${body.quotaGiB} GiB。`);setPending(null);sessionStorage.removeItem(quotaStore);setTarget(null);setReason('');retry(value=>value+1);
  }catch(cause){setNotice(cause instanceof Error?cause.message:'额度调整失败')}finally{setBusy(false)}}
  return <section className="panel panel-pad image-quota-panel" aria-label="个人镜像额度"><div className="v3-eyebrow">IMAGE QUOTA / 个人额度</div><h2 className="section-title">个人镜像额度</h2><p className="subtle">逐人调整虚拟快照上限。缩额不会删除已有镜像；超额时阻止新增保存。</p>
    {notice&&<p className="notice" role="status">{notice}</p>}
    {error?<ErrorState description={error} onRetry={()=>retry(value=>value+1)}/>:accounts===null?<LoadingState label="读取个人镜像额度…"/>:accounts.length===0?<EmptyState description="暂无学生镜像账户。"/>:<div className="table-wrap"><table className="table"><thead><tr><th>学生</th><th>已用 / 额度</th><th>计费状态</th><th>额度状态</th><th>操作</th></tr></thead><tbody>{accounts.map(account=><tr key={account.userId}><td>{account.email}</td><td>{account.usedGiB} / {account.quotaGiB} GiB</td><td>{account.billingState==='frozen'?'已冻结':'计费中'}</td><td>{account.overQuotaGiB>0?<span className="badge bad">超额 {account.overQuotaGiB} GiB</span>:<span className="badge good">额度内</span>}</td><td><button className="v3-linkbtn" onClick={()=>{setTarget(account);setQuota(String(account.quotaGiB));setReason('');setNotice('')}}>调整额度 ↗</button></td></tr>)}</tbody></table></div>}
    <ConfirmDialog open={!!target} title="调整个人镜像额度" confirmLabel="确认调整" busy={busy} confirmDisabled={!quota.trim()||!Number.isSafeInteger(Number(quota))||Number(quota)<0||Number(quota)>1000000||reason.trim().length<2||reason.trim().length>500} onCancel={()=>setTarget(null)} onConfirm={()=>void changeQuota()}><p><b>{target?.email}</b> 当前占用 {target?.usedGiB} GiB，原额度 {target?.quotaGiB} GiB。缩额后已有镜像保留，超额期间不可新增保存。</p><label className="form-label" htmlFor="image-quota-value">新额度（GiB）</label><input className="field template-field" id="image-quota-value" type="number" min="0" max="1000000" step="1" value={quota} onChange={event=>setQuota(event.target.value)}/><label className="form-label" htmlFor="image-quota-reason">调整原因</label><textarea className="field template-field template-reason" id="image-quota-reason" value={reason} onChange={event=>setReason(event.target.value)}/>{notice&&<p className="notice bad" role="alert">{notice}</p>}</ConfirmDialog>
  </section>;
}
