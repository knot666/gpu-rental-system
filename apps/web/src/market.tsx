import { useEffect, useMemo, useState } from 'react';
import { EmptyState, ErrorState, LoadingState } from './components';
import { money } from './wallet';

type Dimension = { total: number; occupied: number; available: number };
type Server = { id: string; name: string; gpuModel: string; onSale: boolean; gpu: Dimension; cpu: Dimension;
  memoryGiB: Dimension; storageGiB: Dimension; snapshotAt: string; price: { versionId: string; effectiveAt: string;
  gpuHourly: string; gpuDaily: string; cpuHourly: string; memoryGiBHourly: string; storageGiBHourly: string } };
type Mine = { baseGpuLimit: number; extraGpuLimit: number; gpuLimit: number; availableGpu: number; occupiedGpu: number; quotaExpiresAt: string | null; balanceMinor: string; snapshotAt: string };
type Listing = { servers: Server[]; snapshotAt: string; mine: Mine };
const fmt = (value: string | number) => Number(value).toFixed(2);
const localTime = (value: string) => new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(value));
const fullTime = (value: string) => new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(value));
async function read<T>(path: string): Promise<T> {
  const response = await fetch(`/api/v1/student/market/${path}`, { credentials: 'same-origin', cache: 'no-store' });
  if (!response.ok) throw new Error(response.status === 401 ? '会话已失效，请重新登录。' : '资源快照暂时无法加载，请检查网络后重试。');
  return response.json() as Promise<T>;
}
function resource(label: string, value: Dimension, unit: string, className: string) {
  return <div className={className}><span>{label}可用 / 总量</span><b>{value.available} <small>/ {value.total} {unit} · 已占 {value.occupied}</small></b></div>;
}
function example(s: Server) {
  return fmt(8 * Number(s.price.cpuHourly) + 32 * Number(s.price.memoryGiBHourly) + 120 * Number(s.price.storageGiBHourly));
}
export function MarketPage({ serverId, onServer, onBack, onConfigure }: { serverId?: string;
  onServer: (id: string) => void; onBack: () => void; onConfigure?: (id: string) => void }) {
  const [listing, setListing] = useState<Listing | null>(null);
  const [mine, setMine] = useState<Mine | null>(null);
  const [detail, setDetail] = useState<Server | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('all');
  const [model, setModel] = useState('all');
  const [minCards, setMinCards] = useState('all');
  const [priceCeil, setPriceCeil] = useState('all');
  const [sort, setSort] = useState('recommended');
  const [search, setSearch] = useState('');
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true); setError(''); setDetail(null);
    // 列表和详情是两个独立请求；本人摘要始终注明它来自列表快照。
    void read<Listing>('servers')
      .then(async list => active ? { list, selected: serverId ? await read<{ server: Server }>(`servers/${encodeURIComponent(serverId)}`) : null } : null)
      .then(payload => { if (active && payload) { setListing(payload.list); setMine(payload.list.mine); setDetail(payload.selected?.server ?? null); setLoading(false); } })
      .catch(cause => { if (active) { setError(cause instanceof Error ? cause.message : '资源快照暂时无法加载'); setLoading(false); } });
    return () => { active = false; };
  }, [serverId, version]);
  useEffect(() => {
    if (!mine?.quotaExpiresAt) return;
    const delay=Math.max(25,Math.min(24*60*60*1000,new Date(mine.quotaExpiresAt).getTime()-Date.now()+25));
    const timer=setTimeout(()=>setVersion(v=>v+1),delay);
    return ()=>clearTimeout(timer);
  },[mine]);
  const filtered = useMemo(() => (listing?.servers ?? []).filter(s =>
    (tab === 'all' || (tab === 'gpu' ? s.gpu.available > 0 && s.onSale : s.gpu.available === 0)) &&
    (model === 'all' || s.gpuModel === model) && (minCards === 'all' || s.gpu.available >= Number(minCards)) &&
    (priceCeil === 'all' || Number(s.price.gpuHourly) <= Number(priceCeil)) &&
    `${s.name} ${s.gpuModel}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
    .sort((a, b) => sort === 'price' ? Number(a.price.gpuHourly) - Number(b.price.gpuHourly) :
      sort === 'cards' ? b.gpu.available - a.gpu.available : 0), [listing, tab, model, minCards, priceCeil, sort, search]);
  const current = detail;
  const shownSnapshot = !loading && !error ? (serverId ? current?.snapshotAt : listing?.snapshotAt) : undefined;
  return <div className="v3-page market-page">
    <div className="v3-head"><div><div className="v3-eyebrow">COMPUTE / 即时资源</div><h1 tabIndex={-1}>{serverId ? (current?.name ?? '服务器详情') : '选择适合你的 GPU。'}</h1><p>{serverId ? '指定服务器的四维容量与当前适用价格。' : '按型号比较主机余量与价格，查看指定服务器的 GPU、CPU、内存和存储。'}</p></div>
      <div className="v2-snapshot"><span className="v2-live-dot"/> 资源快照 <strong>{shownSnapshot && <time dateTime={shownSnapshot}>{localTime(shownSnapshot)}</time>}</strong><small>Asia/Shanghai</small></div></div>
    {!loading && !error && mine && <div className="market-own" role="status">本人 GPU 配额：基础 {mine.baseGpuLimit} 张{mine.extraGpuLimit>0&&<> · 有效增额 +{mine.extraGpuLimit} 张 · 当前可新增 {mine.availableGpu} 张 · 截止 <time dateTime={mine.quotaExpiresAt!}>{fullTime(mine.quotaExpiresAt!)}</time></>} · 已占 {mine.occupiedGpu} 张 · 模拟余额 {money(mine.balanceMinor)} 币 <small>· 列表快照 <time dateTime={mine.snapshotAt}>{fullTime(mine.snapshotAt)}</time></small></div>}
    {loading ? <LoadingState label="正在加载资源快照…"/> : error ? <ErrorState description={error} onRetry={() => setVersion(v => v + 1)}/> : serverId && current ? <>
      <button className="v3-linkbtn" onClick={onBack}>← 返回算力市场</button>
      <div className="v3-market-row market-detail-row"><div><div className="v3-model-top">{current.name} · {current.onSale ? '当前目录' : '暂停新售'}</div><h2><span className="v4-model-chip">GPU</span>{current.gpuModel}</h2><div className="v3-model-sub">价格版本 {current.price.versionId} · {fullTime(current.price.effectiveAt)} 生效</div></div>
        <div className="v3-available"><small>GPU 可用 / 总量</small><div><strong>{current.gpu.available}</strong><small> / {current.gpu.total} 张 · 已占 {current.gpu.occupied}</small></div><div className="v3-cap"><i style={{ width: `${current.gpu.total ? current.gpu.available / current.gpu.total * 100 : 0}%` }}/></div><small>{!current.onSale ? '暂停新售 · 当前余量不可购买' : current.gpu.available ? '当前有卡余量' : 'GPU 售罄'}</small></div>
        <div className="v3-four">{resource('CPU ', current.cpu, '核', 'v4-cpu')}{resource('内存 ', current.memoryGiB, 'GiB', 'v4-memory')}{resource('存储 ', current.storageGiB, 'GiB', 'v4-storage')}</div>
        <div className="v3-price"><strong>{fmt(current.price.gpuHourly)} 币</strong><small>GPU / 张·小时 · 基础资源另计</small><span className="v4-no-card-example">独立无卡示例价 {example(current)} 币/小时</span><small>依实际配置重新报价</small></div></div>
      <div className="v3-notice-inline"><b>当前状态</b><span>{fullTime(current.snapshotAt)} 快照；{onConfigure ? current.onSale ? current.gpu.available ? '可选配小时 GPU 或独立无卡。' : 'GPU 售罄，仍可选配独立无卡。' : '当前暂停新售。' : '购买功能尚未开放。'}此余量与价格不构成成交保证。</span>{onConfigure && <button className="v3-primary" onClick={() => onConfigure(current.id)}>选配资源 ↗</button>}</div>
    </> : <>
      <div className="v3-tabline" role="group" aria-label="主机筛选">{[['all','全部主机'],['gpu','有卡可用'],['none','GPU 售罄']].map(([value,label]) => <button key={value} className={tab === value ? 'active' : ''} aria-pressed={tab === value} onClick={() => setTab(value)}>{label}</button>)}</div>
      <div className="v3-market-filter">
        <div className="v3-filter-field"><label htmlFor="gpu-model">GPU 型号</label><select id="gpu-model" value={model} onChange={e => setModel(e.target.value)}><option value="all">全部型号</option>{[...new Set(listing?.servers.map(s => s.gpuModel))].map(name => <option key={name}>{name}</option>)}</select></div>
        <div className="v3-filter-field"><label htmlFor="min-cards">可用卡数</label><select id="min-cards" value={minCards} onChange={e => setMinCards(e.target.value)}><option value="all">不限</option>{[1,2,4].map(n => <option key={n} value={n}>至少 {n} 张</option>)}</select></div>
        <div className="v3-filter-field"><label htmlFor="price-ceil">GPU 小时价上限</label><select id="price-ceil" value={priceCeil} onChange={e => setPriceCeil(e.target.value)}><option value="all">不限</option>{[10,20,30].map(n => <option key={n} value={n}>{n} 币</option>)}</select></div>
        <div className="v3-filter-field"><label htmlFor="market-sort">排序</label><select id="market-sort" value={sort} onChange={e => setSort(e.target.value)}><option value="recommended">资源目录顺序</option><option value="price">GPU 小时价升序</option><option value="cards">可用卡数降序</option></select></div>
        <div className="v3-filter-field grow"><label htmlFor="search">搜索</label><input id="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="型号或服务器编号"/></div>
        <div className="v3-filter-meta">{filtered.length} 台主机 · <button className="v3-linkbtn" onClick={() => setVersion(v => v + 1)}>刷新余量 ↗</button></div>
      </div>
      {filtered.length ? <div>{filtered.map(s => <article key={s.id} className={`v3-market-row ${!s.onSale ? 'paused' : s.gpu.available ? 'has-gpu' : 'no-gpu'}`}><div><div className="v3-model-top">{!s.onSale ? 'PAUSED' : s.gpu.available ? 'IN STOCK' : 'GPU UNAVAILABLE'} · {s.name}</div><h2><span className="v4-model-chip">GPU</span>{s.gpuModel}</h2><div className="v3-model-sub">虚拟服务器 · {s.gpu.total} 张 GPU 总量 · 已占 {s.gpu.occupied}</div></div>
        <div className="v3-available"><small>即时可用 GPU</small><div><strong>{s.gpu.available}</strong><small> / {s.gpu.total} 张</small></div><div className="v3-cap"><i style={{ width: `${s.gpu.total ? s.gpu.available / s.gpu.total * 100 : 0}%` }}/></div><small className={!s.gpu.available ? 'sold' : ''}>{!s.onSale ? '暂停新售' : s.gpu.available ? '当前有卡余量' : 'GPU 售罄 · 可选配独立无卡'}</small></div>
        <div className="v3-four">{resource('CPU ', s.cpu, '核', 'v4-cpu')}{resource('内存 ', s.memoryGiB, 'GiB', 'v4-memory')}{resource('存储 ', s.storageGiB, 'GiB', 'v4-storage')}</div>
        <div className="v3-price">{s.gpu.available ? <><strong>{fmt(s.price.gpuHourly)} <small style={{ display: 'inline' }}>币</small></strong><small>GPU / 张·小时 · 基础资源另计{s.onSale ? '' : ' · 暂停新售'}</small></> : <><strong>{example(s)} <small style={{ display: 'inline' }}>币/小时</small></strong><span className="v4-no-card-example">独立无卡参考价</span><small className="v4-no-card-detail">8 核 CPU · 32 GiB 内存 · 120 GiB 存储；GPU 0 张，依实际配置重新报价</small><span className="v4-no-card-legacy">{s.gpuModel} 有卡价 {fmt(s.price.gpuHourly)} 币/张·小时 · {s.onSale ? '当前售罄' : '暂停新售'}</span></>}
          <button className="v3-linkbtn" onClick={() => onServer(s.id)}>查看服务器 ↗</button></div></article>)}</div> : <EmptyState description="当前筛选没有匹配主机。" action={<button className="v3-linkbtn" onClick={() => { setTab('all'); setModel('all'); setMinCards('all'); setPriceCeil('all'); setSearch(''); }}>清除全部筛选</button>}/>}
      <div className="v3-notice-inline"><b>容量说明</b><span>GPU、CPU、内存、实例存储逐维显示即时快照；GPU 售罄的可售主机仍可进入独立无卡选配。价格与余量随时可能变化，快照不承诺成交。</span></div>
    </>}
  </div>;
}
