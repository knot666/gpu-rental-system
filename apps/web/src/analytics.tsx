import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Button, Card, EmptyState, ErrorState, FormField, LoadingState, TableContainer } from './components';
import { localTime, money } from './billing';

type Mode = 'hour' | 'day' | 'none' | 'image';
type EndKind = 'active' | 'normal' | 'emergency';
type Reason = 'shutdown' | 'terminate' | 'balance_insufficient' | 'expired' | 'idle_reclaimed' | 'emergency';
type Section = 'rentals' | 'ledger' | 'users';
type Resource = 'gpu' | 'cpu' | 'memoryGiB' | 'storageGiB';
type Capacity = Record<Resource, { ratePercent: string | null; occupiedUnitSeconds: string | null;
  totalUnitSeconds: string | null; baselineUnitSeconds: string | null; retainedUnitSeconds: string | null }>;
interface Group {
  rentalCount: number; durationSeconds: string; normalEnds: number; emergencyEnds: number;
  revenueMinor: string; netSpendMinor: string;
}
interface Rental {
  id: string; instanceId: string; userId: string; serverId: string; gpuModel: string | null; mode: Mode;
  startsAt: string; endedAt: string | null; releasedAt: string | null; releaseAuditId: string | null;
  endKind: EndKind; endReason: Reason | null; durationSeconds: string;
}
interface Ledger {
  id: string; kind: string; occurredAt: string; userId: string; mode: Mode; orderId: string | null; imagePeriodId: string | null;
  originalTransactionId: string | null; walletSpendMinor: string; revenueMinor: string;
}
interface Consumer { id: string; userId: string; userEmail: string; netSpendMinor: string; revenueMinor: string }
type Detail =
  | { section: 'rentals'; items: Rental[]; nextCursor: string | null; firstCursor: string }
  | { section: 'ledger'; items: Ledger[]; nextCursor: string | null; firstCursor: string }
  | { section: 'users'; items: Consumer[]; nextCursor: string | null; firstCursor: string };
interface Report {
  range: { from: string; to: string; effectiveTo: string; asOf: string };
  choices: { servers: Array<{ id: string; name: string }>; gpuModels: string[] };
  coverage: { hasData: boolean; partial: boolean; from: string | null };
  summary: Group;
  capacity: Capacity;
  models: Array<Group & { gpuModel: string | null }>;
  modes: Array<Group & { mode: Mode }>;
  endReasons: Array<{ reason: Reason; endKind: EndKind; count: number }>;
  revenue: Record<keyof typeof revenueLabels, string>;
  trends: Array<{ from: string; to: string; capacity: Capacity }>;
  currentGpu: { total: number | null; occupied: number | null };
  attention: { pendingQuota: number; monitorAlerts: number; reconciliationHolds: number };
  detail: Detail;
}
const modes: Record<Mode, string> = { hour: '小时 GPU', day: '日租 GPU', none: '独立无卡', image: '个人镜像' };
const endKinds: Record<EndKind, string> = { active: '未结束', normal: '正常结束', emergency: '紧急结束' };
const endReasons: Record<Reason, string> = { shutdown: '确认关机', terminate: '主动退租', balance_insufficient: '余额不足',
  expired: '自然到期', idle_reclaimed: '空闲回收', emergency: '紧急处置' };
const resources: Record<Resource, string> = { gpu: 'GPU（张）', cpu: 'CPU（核）', memoryGiB: '内存（GiB）', storageGiB: '存储（GiB）' };
const revenueLabels = {
  hourMinor: '小时 GPU 扣费', noneMinor: '独立无卡扣费', imageMinor: '镜像存储扣费', dayRecognizedMinor: '日租块确认收入',
  emergencyRevenueRefundMinor: '紧急结束退回已确认收入', recognizedCompensationMinor: '关联收入冲正（带符号）',
  dailyPrepayMinor: '日租预扣', emergencyFutureRefundMinor: '紧急结束未开始日块退款',
  normalDeferredRefundMinor: '正常结束未开始日块退款', deferredCompensationMinor: '关联日租预扣与退款冲正（带符号）',
};
const ledgerKinds: Record<string, string> = {
  rental_charge: '租借扣费', image_charge: '镜像扣费', daily_prepay: '日租预扣', daily_refund: '日租退款',
  day_recognition: '日块确认收入', emergency_revenue_adjustment: '紧急退款收入调整', reversal: '冲正补偿',
};
const sections: Record<Section, string> = { rentals: '租借明细', ledger: '消费流水', users: '用户消费' };
const currency = (minor: string) => money(minor) + ' 币';
const percentage = (value: string | null) => value === null ? '—' : Number(value).toFixed(1) + '%';
const hours = (seconds: string) => new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 }).format(Number(seconds) / 3600);
const rows = <T extends string>(labels: Record<T, string>) => Object.entries(labels) as Array<[T, string]>;

async function fetchReport(query: string, signal: AbortSignal): Promise<Report> {
  const response = await fetch('/api/v1/admin/analytics?' + query, { credentials: 'same-origin', cache: 'no-store', signal });
  if (response.status === 401) window.dispatchEvent(new Event('gridline:session-expired'));
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) throw new Error(typeof body?.message === 'string' ? body.message : '运营数据暂时无法加载');
  return body;
}

function useReport(query: string) {
  const [attempt, setAttempt] = useState(0);
  const [response, setResponse] = useState<{ query: string; attempt: number; report?: Report; error?: string } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void fetchReport(query, controller.signal).then(report => {
      if (!controller.signal.aborted) setResponse({ query, attempt, report });
    }).catch((error: Error) => {
      if (!controller.signal.aborted) setResponse({ query, attempt, error: error.message });
    });
    return () => controller.abort();
  }, [query, attempt]);
  const current = response?.query === query && response.attempt === attempt ? response : null;
  return { report: current?.report, error: current?.error, loading: !current, retry: () => setAttempt(value => value + 1) };
}

function AnalyticsHeader({ overview = false }: { overview?: boolean }) {
  return <div className="page-head"><div>
    <div className="eyebrow">ADMIN WORKSPACE / 虚拟资源平台</div>
    <h1 tabIndex={-1} aria-label={overview ? '管理员工作区' : undefined}>{overview ? '运营概览' : '运营统计'}</h1>
    <p>{overview ? '虚拟资源池的容量、租借、模拟收入和异常概况。' : '按服务器、GPU 型号、时间段、类别和结束原因核对占用与模拟收入。'}</p>
  </div></div>;
}

function Metrics({ items }: { items: Array<{ label: string; value: ReactNode; unit?: string; caption?: string }> }) {
  return <div className="stat-grid">{items.map(item => <section className="panel stat" key={item.label}>
    <div className="label">{item.label}</div><div className="metric">{item.value}{item.unit && <small> {item.unit}</small>}</div>
    {item.caption && <div className="caption">{item.caption}</div>}
  </section>)}</div>;
}

function Coverage({ report }: { report: Report }) {
  const { range, coverage } = report;
  return <div className="analytics-coverage" role="status">
    <p className="subtle">统计区间 <time dateTime={range.from}>{localTime(range.from)}</time> 至 <time dateTime={range.to}>{localTime(range.to)}</time>，包含起点，截止不含。时区 Asia/Shanghai。</p>
    {new Date(range.effectiveTo) < new Date(range.to) && <p className="subtle">仅统计到当前快照 {localTime(range.asOf)}。</p>}
    {coverage.partial && coverage.hasData && <p className="notice warn">
      历史仅部分可核对。容量起始基线{coverage.from ? '为 ' + localTime(coverage.from) : '缺失'}，已显示可核对区间内的记录。
    </p>}
  </div>;
}

function ReportTable({ title, columns, children }: { title: string; columns: string[]; children: ReactNode }) {
  return <TableContainer label={title}><table className="table">
    <thead><tr>{columns.map(column => <th scope="col" key={column}>{column}</th>)}</tr></thead>
    <tbody>{children}</tbody>
  </table></TableContainer>;
}

function GpuTrend({ report }: { report: Report }) {
  const points = report.trends.map((row, index) => {
    const value = row.capacity.gpu.ratePercent;
    const x = 16 + index * 608 / Math.max(1, report.trends.length - 1);
    return value === null ? null : { x, y: 142 - Number(value) * 1.22 };
  });
  const segments: Array<Array<{ x: number; y: number }>> = [];
  for (const [i, point] of points.entries()) {
    if (!point) continue;
    if (i === 0 || !points[i - 1]) segments.push([point]);
    else segments.at(-1)?.push(point);
  }
  if (segments.length === 0) return <EmptyState title="无数据" description="所选区间没有可核对的 GPU 容量。"/>;
  return <>
    <svg className="chart" viewBox="0 0 640 160" aria-hidden="true">
      {[20, 60, 102, 142].map(y => <line key={y} x1={16} x2={624} y1={y} y2={y}/>)}
      {segments.map(segment => {
        const first = segment[0], last = segment.at(-1)!;
        return <g key={first.x}>
          <polygon className="area" points={[[first.x, 142], ...segment.map(p => [p.x, p.y]), [last.x, 142]].map(p => p.join(',')).join(' ')}/>
          <polyline points={segment.map(p => p.x + ',' + p.y).join(' ')}/>
          {segment.length === 1 && <circle cx={first.x} cy={first.y} r={3} fill="currentColor"/>}
        </g>;
      })}
    </svg>
    <div className="chart-labels">
      <time dateTime={report.trends[0].from}>{localTime(report.trends[0].from)}</time>
      {report.trends.length > 2 && <time dateTime={report.trends[Math.floor(report.trends.length / 2)].from}>
        {localTime(report.trends[Math.floor(report.trends.length / 2)].from)}
      </time>}
      <time dateTime={report.trends.at(-1)!.to}>{localTime(report.trends.at(-1)!.to)}</time>
    </div>
    <details className="analytics-chart-data"><summary>查看图表数据</summary>
      <ReportTable title="GPU 占用趋势图表数据" columns={['时段起点', '时段截止', 'GPU 占用率', '已占张秒', '容量张秒']}>
        {report.trends.map(row => <tr key={row.from}><td>{localTime(row.from)}</td><td>{localTime(row.to)}</td>
          <td>{percentage(row.capacity.gpu.ratePercent)}</td><td>{row.capacity.gpu.occupiedUnitSeconds ?? '无数据'}</td>
          <td>{row.capacity.gpu.totalUnitSeconds ?? '无数据'}</td></tr>)}
      </ReportTable>
    </details>
  </>;
}

export function AdminOverview({ go }: { go: (id: string) => void }) {
  const { report, error, loading, retry } = useReport('');
  const now = report?.currentGpu;
  const attention = report?.attention;
  const hasAttention = attention && attention.pendingQuota + attention.monitorAlerts + attention.reconciliationHolds > 0;
  return <><AnalyticsHeader overview/>
    {loading && <LoadingState label="正在加载运营概览…"/>}
    {error && <ErrorState description={error} onRetry={retry}/>}
    {report && <>
      <Metrics items={[
        { label: 'GPU 容量占用率', value: now?.total && now.occupied !== null ? (now.occupied * 100 / now.total).toFixed(1) : '—',
          unit: now?.total ? '%' : undefined, caption: now?.total ? now.occupied + ' / ' + now.total + ' 张已占 · 当前快照' : '无可用容量数据' },
        { label: '近 7 日租借次数', value: report.summary.rentalCount, unit: '次', caption: '小时 / 按天 / 无卡分列' },
        { label: '近 7 日模拟收入', value: money(report.summary.revenueMinor), unit: '币', caption: '与交易流水核对' },
        { label: '待处理', value: (attention?.pendingQuota ?? 0) + (attention?.monitorAlerts ?? 0) + (attention?.reconciliationHolds ?? 0),
          unit: '项', caption: '配额审批 · 监测告警 · 对账冻结' },
      ]}/>
      <div className="two-col"><Card>
        <div className="line-head"><div><h2 className="section-title">GPU 占用趋势</h2><p className="section-sub">过去 24 小时 · 虚拟资源池</p></div>
          <button className="link" onClick={() => go('analytics')}>查看统计 →</button>
        </div>
        <GpuTrend report={report}/>
        <div className="chart-labels"><span>按服务器、GPU 型号、租借类型和结束原因进一步筛选</span></div>
      </Card><Card><div className="line-head"><h2 className="section-title">需要处理</h2></div>
        <div className="admin-attention">
          {!hasAttention && <EmptyState description="当前无待处理事项"/>}
          {!!attention?.pendingQuota && <div className="notice warn"><b>{attention.pendingQuota} 条临时增额申请待审</b></div>}
          {!!attention?.monitorAlerts && <div className="notice"><b>{attention.monitorAlerts} 条模拟监测告警</b></div>}
          {!!attention?.reconciliationHolds && <div className="notice warn"><b>{attention.reconciliationHolds} 项对账冻结</b> · <button className="link" onClick={() => go('ledger')}>查看对账</button></div>}
        </div>
        <div className="separator"/><button className="link" onClick={() => go('approvals')}>前往配额审批 →</button>
      </Card></div>
    </>}
  </>;
}

function GroupTable<T extends Group>({ title, groups, groupLabel, identify }: {
  title: string; groups: T[]; groupLabel: string; identify: (row: T) => string;
}) {
  return <Card><h2 className="section-title">{title}</h2>
    {groups.length ? <ReportTable title={title} columns={[groupLabel, '租借次数', '实际时长（小时）', '模拟收入', '正常结束', '紧急结束']}>
      {groups.map(row => <tr key={identify(row)}><th scope="row">{identify(row)}</th><td>{row.rentalCount} 次</td>
        <td title={row.durationSeconds + ' 秒'}>{hours(row.durationSeconds)}</td><td>{currency(row.revenueMinor)}</td>
        <td>{row.normalEnds}</td><td>{row.emergencyEnds}</td></tr>)}
    </ReportTable> : <EmptyState title="无数据" description="该区间没有匹配的订单或费用。"/>}
  </Card>;
}

function AnalyticsDetail({ detail }: { detail: Detail }) {
  if (!detail.items.length) return <EmptyState title="无数据" description="当前筛选下没有匹配的明细。"/>;
  if (detail.section === 'rentals') return <ReportTable title="租借明细" columns={['订单 / 实例 / 用户', '服务器 / 型号', '租借类型', '开始 / 结束', '结束类别与原因', '区间时长（秒）', '容量释放']}>
    {detail.items.map(order => <tr key={order.id}>
      <td className="analytics-identifiers"><code>{order.id}</code><br/><code>{order.instanceId}</code><br/><code>{order.userId}</code></td>
      <td>{order.serverId} / {order.gpuModel ?? '型号未知'}</td><td>{modes[order.mode]}</td>
      <td>{localTime(order.startsAt)}<br/>{localTime(order.endedAt)}</td>
      <td>{endKinds[order.endKind]}{order.endReason && ' · ' + endReasons[order.endReason]}</td><td>{order.durationSeconds}</td>
      <td>{localTime(order.releasedAt)}{order.releaseAuditId && <><br/><code>{order.releaseAuditId}</code></>}</td>
    </tr>)}
  </ReportTable>;
  if (detail.section === 'ledger') return <ReportTable title="消费流水" columns={['时间', '类别', '流水 / 关联原流水', '订单 / 镜像计费期间', '用户', '钱包净支出', '模拟收入']}>
    {detail.items.map(item => <tr key={item.id}>
      <td>{localTime(item.occurredAt)}</td><td>{ledgerKinds[item.kind] ?? item.kind} · {modes[item.mode]}</td>
      <td><code>{item.id}</code>{item.originalTransactionId && <><br/><code>{item.originalTransactionId}</code></>}</td>
      <td><code>{item.orderId ?? item.imagePeriodId ?? '—'}</code></td><td><code>{item.userId}</code></td>
      <td>{currency(item.walletSpendMinor)}</td><td>{currency(item.revenueMinor)}</td>
    </tr>)}
  </ReportTable>;
  return <ReportTable title="用户消费" columns={['用户', '用户 ID', '钱包净支出', '模拟收入']}>
    {detail.items.map(item => <tr key={item.id}><th scope="row">{item.userEmail}</th><td><code>{item.userId}</code></td>
      <td>{currency(item.netSpendMinor)}</td><td>{currency(item.revenueMinor)}</td></tr>)}
  </ReportTable>;
}

interface Filters { from: string; to: string; serverId: string; gpuModel: string; mode: string; endKind: string; endReason: string }
const shanghaiInput = (time: number) => new Date(time + 8 * 3600_000).toISOString().slice(0, 23);
function preset(draft: Filters, days: number): Filters {
  const now = Date.now();
  return { ...draft, from: shanghaiInput(now - days * 86400_000), to: shanghaiInput(now) };
}
function timestamp(local: string) { return local ? new Date(local + '+08:00').toISOString() : ''; }

function SelectFilter({ name, label, value, options, change }: {
  name: string; label: string; value: string; options: Array<[string, string]>; change: (value: string) => void;
}) {
  return <div><label className="form-label" htmlFor={'analytics-' + name}>{label}</label>
    <select id={'analytics-' + name} value={value} onChange={event => change(event.target.value)}>
      <option value="">全部</option>{options.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
    </select></div>;
}

export function AnalyticsPage() {
  const [draft, setDraft] = useState<Filters>(() => preset({ from: '', to: '', serverId: '', gpuModel: '', mode: '', endKind: '', endReason: '' }, 7));
  const [applied, setApplied] = useState<Filters | null>(null);
  const [activeRange, setActiveRange] = useState(7);
  const [section, setSection] = useState<Section>('rentals');
  const [pages, setPages] = useState<string[]>([]);
  const [firstCursor, setFirstCursor] = useState<string | null>(null);
  const [formError, setFormError] = useState('');
  const [choices, setChoices] = useState<Report['choices']>({ servers: [], gpuModels: [] });
  const params = new URLSearchParams({ section });
  if (applied) for (const [key, value] of Object.entries(applied)) if (value) {
    params.set(key, key === 'from' || key === 'to' ? timestamp(value) : value);
  }
  const cursor = pages.at(-1) ?? firstCursor;
  if (cursor) params.set('cursor', cursor);
  const { report, error, loading, retry } = useReport(params.toString());
  useEffect(() => { if (report) setChoices(report.choices); }, [report]);
  function update(key: keyof Filters, value: string) { setDraft(current => ({ ...current, [key]: value })); }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!draft.from || !draft.to || draft.from >= draft.to) { setFormError('结束时间须晚于开始时间。'); return; }
    setFormError('');
    setActiveRange(0);
    setApplied(draft);
    setPages([]);
    setFirstCursor(null);
    retry();
  }
  function selectPreset(days: number) {
    const next = preset(draft, days);
    setDraft(next);
    setApplied(next);
    setActiveRange(days);
    setPages([]);
    setFirstCursor(null);
    setFormError('');
  }
  const filters: Array<{ key: keyof Filters; label: string; values: Array<[string, string]> }> = [
    { key: 'serverId', label: '服务器', values: choices.servers.map(server => [server.id, server.name]) },
    { key: 'gpuModel', label: 'GPU 型号', values: choices.gpuModels.map(model => [model, model]) },
    { key: 'mode', label: '租借类型', values: rows(modes).filter(([id]) => id !== 'image') },
    { key: 'endKind', label: '结束类别', values: rows(endKinds) },
    { key: 'endReason', label: '结束原因', values: rows(endReasons) },
  ];
  return <><AnalyticsHeader/>
    <div className="toolbar"><div className="range" aria-label="时间范围">
      {[7, 30].map(days => <Button className={'small ' + (activeRange === days ? 'active' : '')} key={days}
        aria-pressed={activeRange === days} onClick={() => selectPreset(days)}>近 {days} 日</Button>)}
    </div><span className="tiny">仅显示实例和账务元数据</span></div>
    <form onSubmit={submit} className="filter-row analytics-filters" aria-label="运营统计筛选">
      <FormField label="开始时间" type="datetime-local" step="0.001" value={draft.from} onChange={e => update('from', e.target.value)}/>
      <FormField label="结束时间" type="datetime-local" step="0.001" value={draft.to} onChange={e => update('to', e.target.value)}/>
      {filters.map(filter => <SelectFilter key={filter.key} name={filter.key} label={filter.label} value={draft[filter.key]}
        options={filter.values} change={value => update(filter.key, value)}/>)}
      <Button variant="primary" type="submit">应用筛选</Button>
    </form>
    {formError && <p className="notice bad" role="alert">{formError}</p>}
    {loading && <LoadingState label="正在加载运营统计…"/>}
    {error && <ErrorState description={error} onRetry={() => {
      if (cursor) { setPages([]); setFirstCursor(null); }
      else retry();
    }}/>}
    {report && <><Coverage report={report}/>
      {!report.coverage.hasData ? <EmptyState title="无数据" description="该时间区间和筛选条件下暂无可核对记录。"/> : <>
        <Metrics items={[
          { label: 'GPU 容量占用率', value: percentage(report.capacity.gpu.ratePercent) },
          { label: '租借总时长', value: hours(report.summary.durationSeconds), unit: '小时', caption: report.summary.rentalCount + ' 次租借开始' },
          { label: '模拟收入', value: money(report.summary.revenueMinor), unit: '币', caption: '用户钱包净支出 ' + currency(report.summary.netSpendMinor) },
          { label: '正常 / 紧急结束', value: <>{report.summary.normalEnds} <small>/ {report.summary.emergencyEnds}</small></> },
        ]}/>
        <GroupTable title="GPU 型号租借分布" groups={report.models} groupLabel="GPU 型号" identify={row => row.gpuModel ?? '历史型号未知'}/>
        <p className="tiny">租借与流水按成交时的服务器型号归集。租借次数按开始时刻计，时长按权益与统计区间的交集计。</p>
        <GroupTable title="租借类型汇总" groups={report.modes} groupLabel="租借类型" identify={row => modes[row.mode]}/>
        <Card><h2 className="section-title">四维容量占用</h2>
          <p className="section-sub">占用率按历史配置及实际持有时间核算。已选租借类型或结束筛选时，仅计算匹配租借贡献。</p>
          <ReportTable title="四维容量占用" columns={['资源', '占用率', '已占单位秒', '总容量单位秒', '其中基线单位秒', '其中保留单位秒']}>
            {rows(resources).map(([key, label]) => {
              const stat = report.capacity[key];
              return <tr key={key}><th scope="row">{label}</th><td>{percentage(stat.ratePercent)}</td>
                <td>{stat.occupiedUnitSeconds ?? '无数据'}</td><td>{stat.totalUnitSeconds ?? '无数据'}</td>
                <td>{stat.baselineUnitSeconds ?? '—'}</td><td>{stat.retainedUnitSeconds ?? '—'}</td></tr>;
            })}
          </ReportTable>
        </Card>
        <Card><h2 className="section-title">结束原因</h2>
          {report.endReasons.length ? <ReportTable title="结束原因统计" columns={['类别', '原因', '次数']}>
            {report.endReasons.map(row => <tr key={row.reason}><td>{endKinds[row.endKind]}</td><th scope="row">{endReasons[row.reason]}</th><td>{row.count}</td></tr>)}
          </ReportTable> : <EmptyState title="无数据" description="所选区间没有匹配的订单结束。"/>}
        </Card>
        <Card><h2 className="section-title">模拟收入与钱包消费口径</h2>
          <p className="section-sub">日租收入按日块确认和收入调整计算。预扣、未开始日块退款及其冲正反映在钱包消费。镜像账单仅在全资源汇总中列示。</p>
          <ReportTable title="模拟收入明细" columns={['项目', '金额（模拟币）']}>
            {rows(revenueLabels).map(([key, label]) => <tr key={key}><th scope="row">{label}</th><td>{currency(report.revenue[key])}</td></tr>)}
          </ReportTable>
        </Card>
        <Card><div className="range" aria-label="明细类别">
          {rows(sections).map(([key, label]) => <Button key={key} className={'small ' + (key === section ? 'active' : '')}
            aria-pressed={key === section} onClick={() => { setSection(key); setPages([]); setFirstCursor(null); }}>{label}</Button>)}
        </div>
          <AnalyticsDetail detail={report.detail}/>
          {(pages.length > 0 || report.detail.nextCursor) && <div className="toolbar analytics-pagination">
            <Button disabled={!pages.length} onClick={() => setPages(value => value.slice(0, -1))}>上一页</Button>
            <span className="subtle">第 {pages.length + 1} 页</span>
            <Button disabled={!report.detail.nextCursor} onClick={() => {
              const next = report.detail.nextCursor;
              if (next) {
                setFirstCursor(report.detail.firstCursor);
                setPages(value => [...value, next]);
              }
            }}>下一页</Button>
          </div>}
        </Card>
      </>}
    </>}
  </>;
}
