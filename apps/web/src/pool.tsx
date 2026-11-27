import React, { useEffect, useRef, useState } from 'react';
import { Button, LoadingState } from './components';

type Dimension = { total: number; occupied: number; available: number };
type Price = { versionId: string; effectiveAt: string; gpuHourly: string; gpuDaily: string; cpuHourly: string; memoryGiBHourly: string; storageGiBHourly: string };
type Server = { id: string; name: string; gpuModel: string; onSale: boolean; gpu: Dimension; cpu: Dimension;
  memoryGiB: Dimension; storageGiB: Dimension; dailyRentalMaxDays: number; price: Price;
  configRevision: string; nextPrice: { versionId: string; effectiveAt: string } | null };
type Draft = { reason: string; gpuModel: string; onSale: boolean; gpuTotal: number; cpuTotal: number; memoryGiBTotal: number;
  storageGiBTotal: number; dailyRentalMaxDays: number; expectedRevision: string; price?: { effectiveAt: string; gpuHourly: string; gpuDaily: string;
    cpuHourly: string; memoryGiBHourly: string; storageGiBHourly: string } };
const stamp = (value: string) => new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(value));
const draftOf = (server: Server): Draft => ({ reason: '', gpuModel: server.gpuModel, onSale: server.onSale, gpuTotal: server.gpu.total,
  cpuTotal: server.cpu.total, memoryGiBTotal: server.memoryGiB.total, storageGiBTotal: server.storageGiB.total,
  dailyRentalMaxDays: server.dailyRentalMaxDays, expectedRevision: server.configRevision });
const priceOf = (server: Server) => ({ effectiveAt: new Date(Date.now() + 25 * 3600_000).toISOString(),
  gpuHourly: server.price.gpuHourly, gpuDaily: server.price.gpuDaily, cpuHourly: server.price.cpuHourly,
  memoryGiBHourly: server.price.memoryGiBHourly, storageGiBHourly: server.price.storageGiBHourly });
function responseError(value: unknown) { return value instanceof Error ? value.message : '资源更新失败，请稍后重试。'; }
export function PoolPage({ csrfToken }: { csrfToken: string }) {
  const [servers, setServers] = useState<Server[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [selected, setSelected] = useState<Server | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [detailOnly, setDetailOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);
  const opener = useRef<HTMLButtonElement | null>(null);
  const dialog = useRef<HTMLDivElement | null>(null);
  const pending = useRef<{ body: string; key: string } | null>(null);
  useEffect(() => {
    let live = true; setLoading(true); setError('');
    void fetch('/api/v1/admin/catalog/servers', { credentials: 'same-origin', cache: 'no-store' })
      .then(async response => { if (!response.ok) throw new Error('资源池暂时无法加载，请重试。'); return response.json() as Promise<{ servers: Server[] }>; })
      .then(result => { if (live) { setServers(result.servers); setLoading(false); } })
      .catch(cause => { if (live) { setError(responseError(cause)); setLoading(false); } });
    return () => { live = false; };
  }, [version]);
  useEffect(() => {
    if (!selected) return;
    dialog.current?.querySelector<HTMLElement>('input,select,button')?.focus();
    const keys = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) close();
      if (event.key !== 'Tab' || !dialog.current) return;
      const items = [...dialog.current.querySelectorAll<HTMLElement>('input,select,button')].filter(el => !el.hasAttribute('disabled'));
      if (event.shiftKey && document.activeElement === items[0]) { event.preventDefault(); items.at(-1)?.focus(); }
      else if (!event.shiftKey && document.activeElement === items.at(-1)) { event.preventDefault(); items[0]?.focus(); }
    };
    document.addEventListener('keydown', keys);
    return () => document.removeEventListener('keydown', keys);
  }, [selected, busy]);
  function close() { setSelected(null); setDraft(null); setDetailOnly(false); setError(''); pending.current = null; opener.current?.focus(); }
  function open(server: Server, trigger: HTMLButtonElement, change?: Partial<Draft>, detail = false) {
    opener.current = trigger; setSelected(server); setDraft({ ...draftOf(server), ...change }); setDetailOnly(detail); setError(''); pending.current = null;
  }
  async function submit(server: Server, body: Draft) {
    setBusy(true); setError(''); setFeedback('');
    const text = JSON.stringify(body);
    if (!pending.current || pending.current.body !== text) pending.current = { body: text, key: crypto.randomUUID() };
    try {
      const response = await fetch(`/api/v1/admin/catalog/servers/${encodeURIComponent(server.id)}/commands`, {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Origin: location.origin,
          'X-CSRF-Token': csrfToken, 'Idempotency-Key': pending.current.key }, body: text });
      const result = await response.json().catch(() => null) as { message?: string; affectedUsers?: number } | null;
      if (response.status === 409) {
        close(); setFeedback('资源配置已变化，已刷新目录。请查看最新状态后重新确认。');
        setVersion(value => value + 1); return;
      }
      if (!response.ok) throw new Error(result?.message || '资源更新失败，请稍后重试。');
      setFeedback(`已更新 ${server.name}${result?.affectedUsers ? `；已为 ${result.affectedUsers} 位受影响用户创建站内通知` : ''}。`);
      close(); setVersion(value => value + 1);
    } catch (cause) { setError(responseError(cause)); } finally { setBusy(false); }
  }
  const field = (label: string, id: keyof Draft, min = 0) => <label className="pool-field">{label}<input className="field" type="number" min={min} step="1" required value={String(draft?.[id] ?? '')}
    onChange={event => setDraft(current => current && { ...current, [id]: Number(event.target.value) })}/></label>;
  const priceField = (label: string, id: keyof NonNullable<Draft['price']>) => <label className="pool-field">{label}<input className="field" type="number" min="0" step="0.0001" required value={draft?.price?.[id] ?? ''}
    onChange={event => setDraft(current => current?.price ? { ...current, price: { ...current.price, [id]: event.target.value } } : current)}/></label>;
  return <>
    <div className="page-head"><div><div className="eyebrow">ADMIN WORKSPACE / 虚拟资源平台</div><h1 tabIndex={-1}>资源池</h1><p>四维总量、已售占用、即时可用与新售状态；缩容不能低于已确认占用。</p></div></div>
    {feedback && <p className="notice good" role="status">{feedback}</p>}
    {loading ? <LoadingState label="正在加载资源池…"/> : error && !selected ? <p className="notice bad" role="alert">{error} <Button onClick={() => setVersion(value => value + 1)}>重试</Button></p> : !servers.length ? <div className="notice" role="status">暂无服务器资源；请联系平台维护人员。<Button onClick={() => setVersion(value => value + 1)}>刷新</Button></div> : <div className="panel"><div className="table-wrap" tabIndex={0} role="region" aria-label="资源池表格"><table className="table"><thead><tr><th>服务器</th><th>GPU 型号</th><th>GPU 可用/总量</th><th>CPU 可用/总量</th><th>内存可用/总量</th><th>存储可用/总量</th><th>新售</th><th>操作</th></tr></thead><tbody>{servers.map(server => <tr key={server.id}>
      <td><button className="pool-server-link" onClick={event => open(server,event.currentTarget,{},true)} aria-label={`查看 ${server.name} 配置及价格`}>{server.name}</button></td><td>{server.gpuModel}</td>
      <td className="pool-gpu">{server.gpu.available} / {server.gpu.total} 张</td>
      <td className="pool-cpu">{server.cpu.available} / {server.cpu.total} 核</td>
      <td className="pool-memory">{server.memoryGiB.available} / {server.memoryGiB.total} GiB</td>
      <td className="pool-storage">{server.storageGiB.available} / {server.storageGiB.total} GiB</td>
      <td><span className={`badge ${server.onSale ? 'good' : 'warn'}`}>{server.onSale ? '可售' : '暂停新售'}</span></td>
      <td><div className="pool-actions"><Button onClick={event => open(server,event.currentTarget,{ onSale: !server.onSale })}>{server.onSale ? '暂停新售' : '恢复新售'}</Button>
        <Button onClick={event => open(server,event.currentTarget,{ gpuTotal: server.gpu.total + 1 })}>+1 GPU</Button>
        <Button disabled={server.gpu.total <= server.gpu.occupied} onClick={event => open(server,event.currentTarget,{ gpuTotal: server.gpu.total - 1 })}>-1 GPU</Button></div></td>
    </tr>)}</tbody></table></div></div>}
    <div className="notice pool-hint">缩容不能低于已占用量，停售不影响已有租借。影响运行中小时与无卡用户的价格调整至少提前 24 小时通知。</div>
    {selected && draft && <div className="modal-cover" onMouseDown={event => { if (event.target === event.currentTarget && !busy) close(); }}><div className="modal pool-modal" role="dialog" aria-modal="true" aria-labelledby="pool-modal-title" ref={dialog}>
      <h2 id="pool-modal-title">{detailOnly ? `${selected.name} · 配置与价格` : `确认修改 ${selected.name}`}</h2>
      {detailOnly ? <><p className="subtle">{selected.gpuModel} · {selected.onSale ? '可售' : '暂停新售'} · 日租上限 {selected.dailyRentalMaxDays} 天</p>
        <dl className="pool-detail-grid"><div><dt>GPU</dt><dd>{selected.gpu.available} / {selected.gpu.total} 张 · 已占 {selected.gpu.occupied}</dd></div>
          <div><dt>CPU</dt><dd>{selected.cpu.available} / {selected.cpu.total} 核 · 已占 {selected.cpu.occupied}</dd></div>
          <div><dt>内存</dt><dd>{selected.memoryGiB.available} / {selected.memoryGiB.total} GiB · 已占 {selected.memoryGiB.occupied}</dd></div>
          <div><dt>存储</dt><dd>{selected.storageGiB.available} / {selected.storageGiB.total} GiB · 已占 {selected.storageGiB.occupied}</dd></div></dl>
        <p className="subtle">GPU 小时价 {selected.price.gpuHourly} 币 · GPU 日价 {selected.price.gpuDaily} 币<br/>
          CPU {selected.price.cpuHourly} / 内存 {selected.price.memoryGiBHourly} / 存储 {selected.price.storageGiBHourly} 币·小时<br/>
          价格版本 {selected.price.versionId} · {stamp(selected.price.effectiveAt)} 生效
          {selected.nextPrice && <><br/>下一版本 {selected.nextPrice.versionId} · {stamp(selected.nextPrice.effectiveAt)} 生效</>}</p>
        <div className="modal-footer"><Button onClick={close}>关闭</Button><Button onClick={() => { setDetailOnly(false); setDraft(draftOf(selected)); }}>编辑配置</Button>
          <Button variant="primary" onClick={() => { setDetailOnly(false); setDraft({ ...draftOf(selected),price: priceOf(selected) }); }}>调整价格</Button></div></> : <><p className="subtle">容量改变前会按四维重新核验已占用量；暂停新售不终止既有权益。</p>
      <form onSubmit={event => { event.preventDefault(); void submit(selected,draft); }}>
        <label className="pool-field">GPU 型号<input className="field" required maxLength={100} value={draft.gpuModel} onChange={event => setDraft({ ...draft, gpuModel: event.target.value })}/></label>
        <label className="pool-field">新售状态<select className="field" value={draft.onSale ? 'yes' : 'no'} onChange={event => setDraft({ ...draft, onSale: event.target.value === 'yes' })}><option value="yes">可售</option><option value="no">暂停新售</option></select></label>
        <div className="pool-form-grid">{field('GPU 总量（张）','gpuTotal')}{field('CPU 总量（核）','cpuTotal')}{field('内存总量（GiB）','memoryGiBTotal')}{field('存储总量（GiB）','storageGiBTotal')}{field('日租上限（天）','dailyRentalMaxDays',1)}</div>
        {draft.price && <><h3>新价格版本</h3><div className="pool-form-grid">{priceField('GPU 小时价','gpuHourly')}{priceField('GPU 日价','gpuDaily')}{priceField('CPU 小时价','cpuHourly')}{priceField('内存 GiB 小时价','memoryGiBHourly')}{priceField('存储 GiB 小时价','storageGiBHourly')}</div>
          <label className="pool-field">新价格生效时间（Asia/Shanghai）<input className="field" type="datetime-local" required value={draft.price.effectiveAt && Number.isFinite(Date.parse(draft.price.effectiveAt)) ? new Date(Date.parse(draft.price.effectiveAt) + 8 * 3600_000).toISOString().slice(0,16) : ''} onChange={event => setDraft({ ...draft, price: { ...draft.price!, effectiveAt: event.target.value && Number.isFinite(Date.parse(`${event.target.value}:00+08:00`)) ? new Date(`${event.target.value}:00+08:00`).toISOString() : '' } })}/></label>
          <p className="subtle">若影响运行中小时或无卡租借，生效时间须留出至少 24 小时和提交余量；旧价格版本和历史成交价格不可改写。</p></>}
        <label className="pool-field">修改原因<input className="field" required maxLength={500} value={draft.reason} onChange={event => setDraft({ ...draft, reason: event.target.value })}/></label>
        {error && <p className="notice bad" role="alert">{error}</p>}
        <div className="modal-footer"><Button type="button" disabled={busy} onClick={close}>取消</Button><Button type="submit" variant="primary" disabled={busy}>{busy ? '正在提交…' : '确认修改'}</Button></div>
      </form>
      </>}
    </div></div>}
  </>;
}
