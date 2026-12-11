import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AUTH_EMAIL_MAX_LENGTH, AUTH_PASSWORD_MAX_LENGTH, AUTH_PASSWORD_MIN_LENGTH, isValidAuthPassword, normalizeAuthEmail } from '@gridline/contracts/auth-input.mjs';
import type { ApiError, AuthResult, Identity } from '@gridline/contracts';
import { Button, EmptyState as SharedEmptyState, FormField, LoadingState } from './components';
import { WalletPage, money } from './wallet';
import { MarketPage } from './market';
import { RentalConfigPage, RentalsPage } from './rental';
import { AdminTemplatesPage, StudentTemplatesPage } from './templates';
import { PoolPage } from './pool';
import { EmergencyPage } from './emergency';
import { AdminOverview, AnalyticsPage } from './analytics';
import { PriceNoticesPage } from './price-notices';
import { QuotaPage, ApprovalsPage } from './quota';
import './styles.css';

type View = { kind: 'loading' } | { kind: 'signedOut'; notice?: string } | { kind: 'signedIn'; user: Identity; csrfToken: string } | { kind: 'unavailable' };

class HttpFailure extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api/v1${path}`, { credentials: 'same-origin', cache: 'no-store', ...init });
  const json = await response.json().catch(() => null) as (ApiError & T) | null;
  if (!response.ok) {
    const failure = new HttpFailure(response.status, json?.code || 'HTTP_ERROR', json?.message || '服务暂不可用');
    if (response.status === 401 && path !== '/auth/login' && path !== '/auth/csrf' && path !== '/auth/me') window.dispatchEvent(new Event('gridline:session-expired'));
    throw failure;
  }
  if (!json) throw new Error('服务返回了无效响应');
  return json as T;
}

function message(cause: unknown, fallback: string) { return cause instanceof HttpFailure ? cause.message : fallback; }

function Logo() {
  return <><span className="brand-mark" aria-hidden="true"><i/><i/><i/></span><span className="brand-name" aria-label="GRIDLINE">GRIDLINE <span className="tiny">/ COMPUTE</span></span></>;
}

const icons: Record<string, React.ReactNode> = {
  grid: <><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></>,
  market: <><path d="M3 8h18M5 8l1 12h12l1-12M8 8V5a4 4 0 0 1 8 0v3"/></>,
  server: <><rect x="3" y="3" width="18" height="8" rx="2"/><rect x="3" y="13" width="18" height="8" rx="2"/><path d="M7 7h.01M7 17h.01M11 7h7M11 17h7"/></>,
  image: <><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8" cy="8" r="1"/><path d="m3 17 6-6 4 4 3-3 5 5"/></>,
  quota: <><path d="M4 20V9m5 11V4m5 16v-7m5 13V7"/></>,
  bill: <><path d="M5 3h14v18l-3-2-4 2-4-2-3 2zM8 8h8M8 12h8"/></>,
  bell: <><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/></>,
  shield: <><path d="M12 2 4 6v6c0 5 3 8 8 10 5-2 8-5 8-10V6zM9 12l2 2 4-4"/></>,
  collapse: <><path d="M9 3H4a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h5M9 3v18m6-13-4 4 4 4M11 12h10"/></>,
  menu: <path d="M4 6h16M4 12h16M4 18h16"/>,
  moon: <path d="M20 15a8 8 0 0 1-11-11A8 8 0 1 0 20 15z"/>,
  sun: <><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></>,
};
function Icon({ name }: { name: string }) { return <svg className="ico" viewBox="0 0 24 24" aria-hidden="true">{icons[name] || icons.grid}</svg>; }
type NavItem = { id: string; label: string; icon: string };
const studentNav: NavItem[] = [
  { id: 'overview', label: '概览', icon: 'grid' }, { id: 'market', label: '算力市场', icon: 'market' },
  { id: 'instances', label: '实例', icon: 'server' }, { id: 'images', label: '镜像与环境', icon: 'image' },
  { id: 'quota', label: '配额管理', icon: 'quota' }, { id: 'billing', label: '余额与账单', icon: 'bill' },
];
const adminNav: NavItem[] = [
  { id: 'admin', label: '运营概览', icon: 'grid' }, { id: 'pool', label: '资源池', icon: 'server' },
  { id: 'operations', label: '实例与租借', icon: 'market' }, { id: 'approvals', label: '配额审批', icon: 'shield' },
  { id: 'ledger', label: '余额与对账', icon: 'bill' }, { id: 'templates', label: '镜像额度与模板', icon: 'image' },
  { id: 'analytics', label: '运营统计', icon: 'quota' }, { id: 'audit', label: '异常与审计', icon: 'bell' },
];
const chartValues = [18, 22, 30, 26, 33, 41, 38, 45, 51, 48, 54, 63, 58, 61, 55, 67, 72, 69, 65, 58, 49, 43, 36, 28];
function PreviewChart({ admin = false }: { admin?: boolean }) {
  const w = 680, h = 245;
  const points = chartValues.map((value, index) => `${20 + index * (w - 40) / (chartValues.length - 1)},${h - 18 - value * (h - 48) / 100}`).join(' ');
  return <svg className="v2-plot" viewBox={`0 0 ${w} ${h}`} role="img" aria-label={admin ? '视觉预览：虚拟 GPU 占用趋势' : '视觉预览：模拟 GPU 计算利用率走势'}>
    <g className="v2-grid"><line x1="20" x2={w - 20} y1="34" y2="34"/><line x1="20" x2={w - 20} y1="130" y2="130"/><line x1="20" x2={w - 20} y1={h - 18} y2={h - 18}/></g>
    <polyline className="v2-chart-area" points={`20,${h - 18} ${points} ${w - 20},${h - 18}`}/><polyline className="v2-chart-line" points={points}/><circle className="v2-point" cx={w - 20} cy="172" r="4"/>
  </svg>;
}
function EmptyState({ children }: { children: React.ReactNode }) { return <SharedEmptyState className="workspace-empty" role="status" description={children}/>; }
function StudentHome({ preview, go, balanceMinor, quota }: { preview: boolean; go: (id: string) => void; balanceMinor: string | null; quota?: { occupiedGpu: number; gpuLimit: number; extraGpuLimit: number } | null }) {
  return <>
    <div className="v2-page-head v4-brand-hero"><div><div className="v2-kicker">个人工作区 <span> / </span> {preview ? '视觉预览' : '已验证会话'}</div><h1 tabIndex={-1} aria-label="学生工作区">算力，尽在掌握。</h1><p>{preview ? '查看正在运行的资源、模拟监测与即将发生的费用。' : `身份与会话已验证；资源与费用将在后续 Story 接入。`}</p></div><svg className="v4-hero-lines" viewBox="0 0 316 120" aria-hidden="true"><path d="M0 100H106L162 44H292"/><path d="M26 118H128L186 60H316"/><path d="M76 119L144 51H228"/><circle cx="162" cy="44" r="3"/><circle cx="186" cy="60" r="3"/></svg><button className="v2-main-action" onClick={() => go('market')}>浏览算力市场 <span>↗</span></button></div>
    <div className="v2-overview-layout"><section className="v2-hero" aria-label="GPU 计算活动"><div className="v2-hero-top"><div><div className="v2-eyebrow">计算活动 · {preview ? '模拟监测' : '尚未接入'}</div><div className="v2-hero-value">{preview ? '28' : '—'}<span>{preview ? '%' : ''}</span><em>{preview ? '当前计算利用率' : '待接入真实监测'}</em></div></div><div className="v2-segments" aria-label="时间范围"><button className="selected" disabled={!preview}>24 小时</button></div></div><div className="v2-chart-zone"><div className="v2-y-axis"><span>100%</span><span>50%</span><span>0%</span></div>{preview ? <PreviewChart/> : <EmptyState>暂无真实监测数据</EmptyState>}</div><div className="v2-x-axis"><span>{preview ? '昨日 14:00' : '时间范围待接入'}</span><span>{preview ? '今日 02:00' : ''}</span><span>{preview ? '今日 14:00' : ''}</span></div><div className="v2-chart-foot"><span><i className="v2-pip"/> {preview ? '来自运行中有卡实例的模拟 GPU 计算信号' : '监测将在实例功能完成后显示'}</span><button onClick={() => go('instances')}>查看实例 <span>↗</span></button></div>{preview && <table className="sr-only"><caption>视觉预览图表替代表格：过去 24 小时模拟 GPU 计算利用率</caption><thead><tr><th>时刻</th><th>利用率</th></tr></thead><tbody><tr><td>昨日 14:00</td><td>18%</td></tr><tr><td>今日 02:00</td><td>61%</td></tr><tr><td>今日 14:00</td><td>28%</td></tr></tbody></table>}</section>
      <aside className="v2-right-rail"><div className="v2-rail-block"><div className="v2-eyebrow">资源占用</div><div className="v2-rail-title"><strong>{preview ? <>2<small> / 4</small></> : quota ? <>{quota.occupiedGpu}<small> / {quota.gpuLimit}</small></> : '—'}</strong><span>GPU 配额已占</span></div><div className="v2-capacity"><i style={{ width: preview ? '50%' : quota ? `${Math.min(100,quota.occupiedGpu/quota.gpuLimit*100)}%` : '0%' }}/></div><div className="v2-rail-note">{preview ? '基础 2 张 · 临时增额 +2 张' : quota ? `基础 2 张 · 临时增额 +${quota.extraGpuLimit} 张` : '配额读取中'}</div></div><div className="v2-rail-block"><div className="v2-eyebrow">实例状态</div><div className="v2-rail-title"><strong>{preview ? '2' : '—'}</strong><span>台运行中</span></div><div className="v2-rail-note">{preview ? '1 台实例的数据处于免费保留期' : '实例状态尚未接入'}</div></div><div className="v2-rail-block"><div className="v2-eyebrow">模拟余额</div><div className="v2-rail-title"><strong>{preview ? '1650.00' : balanceMinor === null ? '—' : money(balanceMinor)}</strong><span>币</span></div><button className="v2-text-link" onClick={() => go('billing')}>查看余额与账单 <span>↗</span></button></div></aside></div>
    <div className="v2-lower"><section className="v2-flow-list"><div className="v2-section-head"><div><div className="v2-eyebrow">运行资产</div><h2>我的实例</h2></div><button onClick={() => go('instances')}>查看全部 <span>↗</span></button></div>{preview ? <><div className="v2-instance-line"><span className="v2-status-dot"/><span className="v2-instance-main"><strong>A100 80GB</strong><small>i-2407 · Compute S-03</small></span><span className="v2-instance-type">按天 GPU</span><span className="v2-instance-state">有卡运行</span></div><div className="v2-instance-line"><span className="v2-status-dot"/><span className="v2-instance-main"><strong>H100 SXM</strong><small>i-2391 · Compute S-02</small></span><span className="v2-instance-type">独立无卡</span><span className="v2-instance-state">无卡运行</span></div></> : <EmptyState>暂无真实实例；实例功能将在后续 Story 接入。</EmptyState>}</section><section className="v2-spend"><div className="v2-section-head"><div><div className="v2-eyebrow">费用观察</div><h2>模拟费用趋势</h2></div><button onClick={() => go('billing')}>账单 <span>↗</span></button></div><div className="v2-spend-total"><strong>{preview ? '1512.19' : '—'}</strong><span>币 · {preview ? '近 7 日已记录' : '尚无真实账单'}</span></div>{preview ? <div className="v2-bars" role="img" aria-label="视觉预览：过去七日模拟费用趋势">{[6, 7, 9, 8, 12, 100, 5].map((value, index) => <div className="v2-bar-slot" key={index}><i style={{ height: `${value}%` }}/><span>{['周三', '周四', '周五', '周六', '周日', '周一', '周二'][index]}</span></div>)}</div> : <EmptyState>费用数据尚未接入</EmptyState>}<div className="v2-spend-foot">{preview ? '包含按天预扣与无卡实例计费；资金预留不算已发生费用。' : '模拟费用将在计费 Story 接入；当前余额与发放流水可在余额页查看。'}</div>{preview && <table className="sr-only"><caption>视觉预览费用趋势替代表格</caption><tbody><tr><th>周一</th><td>最高</td></tr><tr><th>周二</th><td>较低</td></tr></tbody></table>}</section></div>
    {preview ? <div className="v2-alert-line"><span>即将处理</span><strong>示例：实例 i-2318 将于 11 月 28 日清理</strong><button onClick={() => go('notifications')}>查看提醒 <span>↗</span></button></div> : <div className="v2-alert-line"><span>当前状态</span><strong>身份与会话已由服务端确认</strong><span>学生权限</span></div>}
  </>;
}
type RetentionFailure={id:string;instanceId:string;attempt:string;detail:string;occurredAt:string;status:'open'|'resolved';dataState:string};
function RetentionIncidentsPage(){
 const [items,setItems]=useState<RetentionFailure[]>([]),[error,setError]=useState(''),[loading,setLoading]=useState(true),[version,setVersion]=useState(0);
 useEffect(()=>{let live=true;setLoading(true);setError('');
  void api<{failures:RetentionFailure[]}>('/admin/rental-incidents/retention').then(data=>{if(live)setItems(data.failures)})
   .catch(cause=>{if(live)setError(message(cause,'清理告警暂时无法加载'))}).finally(()=>{if(live)setLoading(false)});
  return()=>{live=false};
 },[version]);
 return <><div className="page-head"><div><div className="eyebrow">OPERATIONS / 异常与审计</div><h1 tabIndex={-1}>保留清理告警</h1>
  <p>清理失败记录持续保留；实例已清理或恢复时标为已解决。</p></div></div>
  {loading&&<LoadingState label="正在加载清理告警…"/>}
  {error&&<div className="notice bad" role="alert">{error} <Button onClick={()=>setVersion(value=>value+1)}>重试</Button></div>}
  {!loading&&!error&&<div className="panel"><div className="table-wrap"><table className="table"><thead><tr><th>时刻</th><th>实例</th><th>失败原因</th><th>状态</th></tr></thead>
   <tbody>{items.map(item=><tr key={item.id}><td>{new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'medium'}).format(new Date(item.occurredAt))}</td>
    <td>{item.instanceId.slice(0,8)}</td><td>{item.detail}</td><td>{item.status==='open'?'待处理':'已解决'} · {item.dataState}</td></tr>)}</tbody></table>
   {!items.length&&<div className="v2-empty">当前没有保留清理告警。</div>}</div></div>}
 </>;
}

function App() {
  const [view, setView] = useState<View>({ kind: 'loading' });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [balanceMinor, setBalanceMinor] = useState<string | null>(null);
  const [balanceError, setBalanceError] = useState(false);
  const [balanceVersion, setBalanceVersion] = useState(0);
  const [unread, setUnread] = useState<{ account: string; count: number } | null>(null);
  const [unreadVersion, setUnreadVersion] = useState(0);
  const [quotaSummary, setQuotaSummary] = useState<{ occupiedGpu: number; gpuLimit: number; extraGpuLimit: number } | null>(null);
  const [path, setPath] = useState(window.location.pathname);
  const [collapsed, setCollapsed] = useState(() => window.matchMedia('(min-width: 768px) and (max-width: 1279px)').matches);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [narrow, setNarrow] = useState(() => window.matchMedia('(max-width: 767px)').matches);
  const [helpOpen, setHelpOpen] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => localStorage.getItem('gridline-theme') === 'dark' ? 'dark' : 'light');
  const mobileTrigger = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const helpTrigger = useRef<HTMLButtonElement>(null);
  const helpDialog = useRef<HTMLDivElement>(null);
  const requestVersion = useRef(0);
  const pendingNavigationFocus = useRef(false);
  const viewRef = useRef<View>(view);
  viewRef.current = view;
  const noticeRole = view.kind === 'signedIn' ? view.user.role : null;
  const noticeAccount = view.kind === 'signedIn' ? `${view.user.role}:${view.user.id}` : null;
  const unreadCount = unread?.account === noticeAccount ? unread?.count ?? 0 : 0;
  useEffect(() => {
    if (!noticeRole || !noticeAccount) { setUnread(null); return; }
    let request: AbortController | undefined;
    function refresh() {
      if (document.hidden) return;
      request?.abort();
      const controller = new AbortController();
      request = controller;
      void api<{ unreadCount: number }>(`/${noticeRole}/notification-center/unread-count`, { signal: controller.signal })
        .then(data => {
          if (!controller.signal.aborted && Number.isSafeInteger(data.unreadCount) && data.unreadCount >= 0) {
            setUnread({ account: noticeAccount!, count: data.unreadCount });
          }
        }).catch(() => { /* Keep the last count while the request is unavailable. */ });
    }
    refresh();
    const timer = window.setInterval(refresh, 30000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      request?.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [noticeAccount, noticeRole, unreadVersion]);
  useEffect(() => {
    if (view.kind !== 'signedIn' || view.user.role !== 'student') { setBalanceMinor(null); setBalanceError(false); return; }
    let active = true;
    void api<{ balanceMinor: string }>('/wallet/me').then(data => { if (active) { setBalanceMinor(data.balanceMinor); setBalanceError(false); } })
      .catch(() => { if (active) { setBalanceMinor(null); setBalanceError(true); } });
    return () => { active = false; };
  }, [view.kind === 'signedIn' ? view.user.id : '', balanceVersion]);
  useEffect(() => {
    if (view.kind !== 'signedIn' || view.user.role !== 'student') { setQuotaSummary(null); return; }
    let active = true;
    void api<{ occupiedGpu: number; gpuLimit: number; extraGpuLimit: number }>('/quota/current')
      .then(data => {if (active) setQuotaSummary(data);}).catch(() => {if (active) setQuotaSummary(null);});
    return () => {active = false;};
  }, [view.kind === 'signedIn' ? view.user.id : '', path]);

  const checkSession = useCallback(async () => {
    const version = ++requestVersion.current;
    const wasSignedIn = viewRef.current.kind === 'signedIn';
    setView({ kind: 'loading' });
    try {
      const data = await api<AuthResult>('/auth/me');
      if (version === requestVersion.current) setView({ kind: 'signedIn', ...data });
    } catch (cause) {
      if (version !== requestVersion.current) return;
      if (cause instanceof HttpFailure && cause.status === 401) {
        setView({ kind: 'signedOut', notice: wasSignedIn ? '会话已失效，请重新登录。' : undefined });
        if (window.location.pathname !== '/login') { window.history.replaceState({}, '', '/login'); setPath('/login'); }
      }
      else setView({ kind: 'unavailable' });
    }
  }, []);

  useEffect(() => {
    void checkSession();
    const onPop = () => { pendingNavigationFocus.current = true; setPath(window.location.pathname); void checkSession(); };
    const onFocus = () => { if (document.visibilityState === 'visible') { setBalanceVersion(v => v + 1); void checkSession(); } };
    const onVisible = () => { if (document.visibilityState === 'visible') { setBalanceVersion(v => v + 1); void checkSession(); } };
    const onUnauthorized = () => {
      ++requestVersion.current;
      setView({ kind: 'signedOut', notice: '会话已失效，请重新登录。' });
      window.history.replaceState({}, '', '/login'); setPath('/login');
    };
    window.addEventListener('popstate', onPop);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('gridline:session-expired', onUnauthorized);
    return () => {
      ++requestVersion.current;
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('gridline:session-expired', onUnauthorized);
    };
  }, [checkSession]);
  useEffect(() => { document.documentElement.dataset.theme = theme; localStorage.setItem('gridline-theme', theme); }, [theme]);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 767px)');
    const onChange = () => { setNarrow(media.matches); if (!media.matches) setMobileOpen(false); };
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);
  useEffect(() => {
    const compact = window.matchMedia('(min-width: 768px) and (max-width: 1279px)');
    const onBandChange = () => setCollapsed(compact.matches);
    compact.addEventListener('change', onBandChange);
    return () => compact.removeEventListener('change', onBandChange);
  }, []);
  useEffect(() => {
    if (narrow && !mobileOpen && sidebarRef.current?.contains(document.activeElement)) mobileTrigger.current?.focus();
  }, [narrow, mobileOpen]);
  useEffect(() => {
    if (!mobileOpen && !helpOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (helpOpen) { setHelpOpen(false); helpTrigger.current?.focus(); }
        else { setMobileOpen(false); mobileTrigger.current?.focus(); }
      }
      if (event.key === 'Tab' && (helpOpen || mobileOpen)) {
        const container = helpOpen ? helpDialog.current : sidebarRef.current;
        if (!container) return;
        const focusable = [...container.querySelectorAll<HTMLElement>('button, a, input, select, [tabindex]:not([tabindex="-1"])')].filter(el => !el.hasAttribute('disabled') && el.getClientRects().length > 0);
        if (focusable.length) {
          if (event.shiftKey && document.activeElement === focusable[0]) { event.preventDefault(); focusable.at(-1)?.focus(); }
          else if (!event.shiftKey && document.activeElement === focusable.at(-1)) { event.preventDefault(); focusable[0].focus(); }
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen, helpOpen]);
  useEffect(() => { if (helpOpen) helpDialog.current?.querySelector<HTMLElement>('button')?.focus(); }, [helpOpen]);
  useEffect(() => { if (mobileOpen) sidebarRef.current?.querySelector<HTMLElement>('.mobile-close')?.focus(); }, [mobileOpen]);
  useEffect(() => {
    if (!pendingNavigationFocus.current || view.kind === 'loading') return;
    pendingNavigationFocus.current = false;
    requestAnimationFrame(() => document.querySelector<HTMLElement>('.workspace h1, .isolated-preview-bar strong, .login-panel h2')?.focus({ preventScroll: true }));
  }, [path, view.kind]);
  function navigate(to: string) {
    pendingNavigationFocus.current = true;
    window.history.pushState({}, '', to); setPath(to); setMobileOpen(false); setHelpOpen(false);
    window.scrollTo(0, 0);
    if (to.endsWith('/billing')) setBalanceVersion(v => v + 1);
    if (to !== '/login') void checkSession();
  }
  async function login(event: React.FormEvent) {
    event.preventDefault();
    const normalizedEmail = normalizeAuthEmail(email);
    if (!normalizedEmail || !isValidAuthPassword(password)) {
      setError('请输入有效邮箱及 12–1024 个字符的密码。');
      return;
    }
    setError(''); setWorking(true);
    try {
      const bootstrap = await api<{ csrfToken: string }>('/auth/csrf');
      const data = await api<AuthResult>('/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': bootstrap.csrfToken },
        body: JSON.stringify({ email: normalizedEmail, password }),
      });
      ++requestVersion.current;
      setPassword('');
      setView({ kind: 'signedIn', ...data });
      navigate(data.user.role === 'admin' ? '/admin' : '/student');
    } catch (cause) { setError(message(cause, '无法连接服务，请检查网络后重试。')); }
    finally { setWorking(false); }
  }
  async function logout(csrfToken: string) {
    setWorking(true); setError('');
    try {
      await api('/auth/logout', { method: 'POST', headers: { 'X-CSRF-Token': csrfToken } });
      ++requestVersion.current;
      setView({ kind: 'signedOut', notice: '已安全退出。' }); navigate('/login');
    } catch (cause) {
      if (cause instanceof HttpFailure && cause.status === 401) { setView({ kind: 'signedOut', notice: '会话已失效，请重新登录。' }); navigate('/login'); }
      else setError(message(cause, '无法连接服务，请稍后重试退出。'));
    }
    finally { setWorking(false); }
  }
  if (view.kind === 'loading') return <LoadingState className="loading" label="正在核验会话…" spinner={false}/>;
  if (view.kind === 'unavailable') return <main className="service-unavailable"><div className="brand"><Logo/></div><section role="alert"><p className="eyebrow">CONNECTION STATUS</p><h1>暂时无法验证会话</h1><p>网络或服务暂不可用。当前登录状态未知，请重试。</p><Button variant="primary" onClick={() => void checkSession()}>重新尝试</Button></section></main>;
  if (view.kind === 'signedOut') return <main className="login-shell">
    <div className="login-brand">
      <div className="brand"><Logo/></div>
      <div className="login-intro"><p className="v2-kicker">虚拟 GPU 算力平台</p><h1>算力，尽在掌握。</h1><p>登录后进入你的专属工作区。所有资源与费用均为模拟数据。</p></div>
      <svg className="v4-hero-lines" viewBox="0 0 316 120" aria-hidden="true"><path d="M0 100H106L162 44H292"/><path d="M26 118H128L186 60H316"/><path d="M76 119L144 51H228"/><circle cx="162" cy="44" r="3"/><circle cx="186" cy="60" r="3"/></svg>
    </div>
    <section className="login-panel" aria-labelledby="login-title"><p className="eyebrow">ACCOUNT ACCESS</p><h2 tabIndex={-1} id="login-title">登录 GRIDLINE</h2><p className="muted">使用管理员分配的账号和密码。</p>{view.notice && <p className="notice good" role="status">{view.notice}</p>}
      <form onSubmit={login}><FormField label="电子邮箱" id="email" type="email" value={email} onChange={event => setEmail(event.target.value)} autoComplete="username" required maxLength={AUTH_EMAIL_MAX_LENGTH}/><FormField label="密码" id="password" type="password" value={password} onChange={event => setPassword(event.target.value)} autoComplete="current-password" required minLength={AUTH_PASSWORD_MIN_LENGTH} maxLength={AUTH_PASSWORD_MAX_LENGTH}/>{error && <p className="notice bad" role="alert">{error}</p>}<Button type="submit" variant="primary" disabled={working}>{working ? '正在验证…' : '登录'}</Button></form>
    </section>
  </main>;

  const { user, csrfToken } = view;
  const ownPath = user.role === 'admin' ? '/admin' : '/student';
  const workspaceName = user.role === 'admin' ? '管理员工作区' : '学生工作区';
  const nav = user.role === 'admin' ? adminNav : studentNav;
  const route = path === '/' || path === '/login' ? ownPath : path;
  const prefix = `${ownPath}/preview/`;
  const previewId = route.startsWith(prefix) ? route.slice(prefix.length) : null;
  const allowedPreview = previewId === (user.role === 'admin' ? 'admin' : 'overview') || !!(previewId && (nav.some(item => item.id === previewId) || previewId === 'notifications'));
  const rentalConfigure = import.meta.env.VITE_INTERNAL_RENTAL === 'true' || (import.meta.env.VITE_PUBLIC_IMAGES === 'true' && import.meta.env.VITE_PUBLIC_IMAGE_RENTAL === 'true');
  const instanceRoutes = import.meta.env.VITE_INTERNAL_RENTAL === 'true' || import.meta.env.VITE_PUBLIC_IMAGES === 'true';
  const configMatch = rentalConfigure && user.role === 'student' ? /^\/student\/market\/([a-z][a-z0-9-]{1,31})\/configure(?:\/([0-9a-f-]{36})\/([0-9a-f-]{36}))?$/.exec(route) : null;
  const focusInstance = instanceRoutes && user.role === 'student' ? /^\/student\/instances\/([0-9a-f-]{36})$/.exec(route)?.[1] : undefined;
  const realInstances = instanceRoutes && user.role === 'student' && (route === '/student/instances'||!!focusInstance);
  const marketMatch = user.role === 'student' ? /^\/student\/market(?:\/([a-z][a-z0-9-]{1,31}))?$/.exec(route) : null;
  const realWallet = route === `${ownPath}/${user.role === 'admin' ? 'ledger' : 'billing'}`;
  const realPool = user.role === 'admin' && route === '/admin/pool';
  const realOperations = user.role === 'admin' && route === '/admin/operations';
  const realAnalytics = user.role === 'admin' && route === '/admin/analytics';
  const realNotices = route === `${ownPath}/notifications`;
  const realQuota = user.role === 'student' && route === '/student/quota';
  const realApprovals = user.role === 'admin' && route === '/admin/approvals';
  const realIncidents = user.role === 'admin' && route === '/admin/retention-incidents';
  const realTemplates = (user.role === 'admin' && route === '/admin/templates') || (user.role === 'student' && route === '/student/images');
  const forbidden = route !== ownPath && !allowedPreview && !realOperations && !realAnalytics && !realWallet && !marketMatch && !realPool && !realNotices && !realQuota && !realApprovals && !realIncidents && !realTemplates && !configMatch && !realInstances;
  const preview = !!previewId && allowedPreview;
  const activeId = previewId || (realAnalytics ? 'analytics' : realOperations ? 'operations' : configMatch ? 'market' : realInstances ? 'instances' : marketMatch ? 'market' : realPool ? 'pool' : realNotices ? 'notifications' : realQuota ? 'quota' : realApprovals ? 'approvals' : realIncidents ? 'audit' : realTemplates ? (user.role === 'admin' ? 'templates' : 'images') : realWallet ? (user.role === 'admin' ? 'ledger' : 'billing') : user.role === 'admin' ? 'admin' : 'overview');
  const currentLabel = forbidden ? '无权限' : preview ? `${nav.find(item => item.id === activeId)?.label || '通知中心'} · 视觉预览` : realAnalytics ? '运营统计' : realOperations ? '实例与租借' : configMatch ? '资源选配' : realInstances ? '实例' : marketMatch ? '算力市场' : realPool ? '资源池' : realNotices ? '通知中心' : realQuota ? '配额管理' : realApprovals ? '配额审批' : realIncidents ? '异常与审计' : realTemplates ? (user.role === 'admin' ? '预设环境模板' : '镜像与环境') : realWallet ? (user.role === 'admin' ? '余额与对账' : '余额与账单') : user.role === 'admin' ? '运营概览' : '概览';
  function go(id: string) { navigate(id === 'overview' || id === 'admin' ? ownPath : id === 'market' && user.role === 'student' ? '/student/market' : id === 'instances' && instanceRoutes && user.role === 'student' ? '/student/instances' : id === 'operations' && user.role === 'admin' ? '/admin/operations' : id === 'analytics' && user.role === 'admin' ? '/admin/analytics' : id === 'pool' && user.role === 'admin' ? '/admin/pool' : id === 'quota' && user.role === 'student' ? '/student/quota' : id === 'approvals' && user.role === 'admin' ? '/admin/approvals' : id === 'audit' && user.role === 'admin' ? '/admin/retention-incidents' : id === 'notifications' ? `${ownPath}/notifications` : id === 'images' && user.role === 'student' ? '/student/images' : id === 'templates' && user.role === 'admin' ? '/admin/templates' : id === 'ledger' || id === 'billing' ? `${ownPath}/${id}` : `${ownPath}/preview/${id}`); }
  if (preview) return <div className="isolated-preview">
    <header className="isolated-preview-bar"><div><strong tabIndex={-1}>视觉预览 · V4 示例</strong><span>所有数值和操作只在隔离原型中模拟，不读取或写入当前账号的业务数据。</span></div><div className="isolated-preview-actions"><Button ref={helpTrigger} onClick={() => setHelpOpen(true)}>预览说明</Button><Button aria-label="切换浅色或深色主题" onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}><Icon name={theme === 'light' ? 'moon' : 'sun'}/></Button><Button variant="primary" onClick={() => navigate(ownPath)}>返回正式首页</Button></div></header>
    <iframe key={`${user.role}-${activeId}-${theme}`} className="isolated-preview-frame" title={`${currentLabel} · 隔离原型`} sandbox="allow-scripts" src={`/visual-preview.html?role=${user.role}&page=${encodeURIComponent(activeId)}&theme=${theme}`}/>
    {helpOpen && <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) { setHelpOpen(false); helpTrigger.current?.focus(); } }}><div className="modal" role="dialog" aria-modal="true" aria-labelledby="preview-help-title" ref={helpDialog}><h2 id="preview-help-title">关于视觉预览</h2><p>这是独立的 V4 原型副本。操作仅修改隔离页面内的示例状态，不会请求正式业务 API。请返回正式首页查看当前账号的真实身份与会话状态。</p><Button variant="primary" onClick={() => { setHelpOpen(false); helpTrigger.current?.focus(); }}>关闭</Button></div></div>}
  </div>;
  return <div className={`app ${user.role === 'admin' ? 'v4-admin' : 'v4-student'}`}>
    {mobileOpen && <button className="mobile-scrim" aria-label="关闭导航" onClick={() => { setMobileOpen(false); mobileTrigger.current?.focus(); }}/>}
    <aside ref={sidebarRef} inert={narrow && !mobileOpen} className={`sidebar${collapsed ? ' collapsed' : ''}${mobileOpen ? ' mobile-open' : ''}`} aria-label={`${workspaceName}侧栏`}>
      <div className="brand"><Logo/><button className="collapse" aria-label={collapsed ? '展开导航' : '折叠导航'} aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}><Icon name="collapse"/></button><button className="icon-btn mobile-close" aria-label="关闭导航" onClick={() => { setMobileOpen(false); mobileTrigger.current?.focus(); }}>×</button></div>
      <div className="nav-scroll"><div className="nav-label">{user.role === 'admin' ? 'OPERATIONS' : 'WORKSPACE'}</div><nav aria-label="主导航">{nav.map((item, index) => <button key={item.id} className={`nav-item${activeId === item.id && !forbidden ? ' active' : ''}`} aria-label={index === 0 ? workspaceName : item.label} aria-current={activeId === item.id && !forbidden ? 'page' : undefined} title={item.label} onClick={() => go(item.id)}><Icon name={item.icon}/><span>{item.label}</span></button>)}</nav><div className="nav-label">ACCOUNT</div><button className={`nav-item notice-nav${activeId === 'notifications' && !forbidden ? ' active' : ''}`} onClick={() => go('notifications')} title="通知中心" aria-label="通知中心" aria-description={unreadCount > 0 ? `${unreadCount} 条未读通知` : undefined} aria-current={realNotices ? 'page' : undefined}><Icon name="bell"/><span>通知中心</span>{unreadCount > 0 && <b className="notice-unread" aria-hidden="true">{unreadCount > 99 ? '99+' : unreadCount}</b>}</button></div>
      <div className="sidebar-foot"><div className="identity"><div className="avatar">{user.email.slice(0, 1).toUpperCase()}</div><span>{user.email}<br/><small>模拟环境 · Asia/Shanghai</small></span></div><button className="sidebar-logout" onClick={() => void logout(csrfToken)} disabled={working}>退出登录</button><button className="sidebar-preview" aria-label="查看 V4 视觉预览" title="查看 V4 视觉预览" onClick={() => navigate(`${ownPath}/preview/${user.role === 'admin' ? 'admin' : 'overview'}`)}><span className="sidebar-preview-label">查看 V4 视觉预览 ↗</span><span className="sidebar-preview-icon" aria-hidden="true">▣</span></button></div>
    </aside>
    <div className="main"><div className="topbar"><div className="topbar-leading"><button ref={mobileTrigger} className="icon-btn mobile-toggle" aria-label="打开导航" aria-expanded={mobileOpen} onClick={() => setMobileOpen(true)}><Icon name="menu"/></button><span className="crumb">GRIDLINE <span className="crumb-divider">/</span> {workspaceName} <span className="crumb-divider">/</span> <b>{currentLabel}</b></span></div><div className="top-actions"><span className="balance-chip">{user.role === 'admin' ? '模拟资源池 · 运营视图' : `模拟余额 · ${balanceError ? '读取失败' : balanceMinor === null ? '读取中' : `${money(balanceMinor)} 币`}`}</span><button className="icon-btn icon-wrap" aria-label="通知中心" onClick={() => go('notifications')}><Icon name="bell"/></button><button className="icon-btn" aria-label="切换浅色或深色主题" onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}><Icon name={theme === 'light' ? 'moon' : 'sun'}/></button><span className="role-btn" aria-label={`当前角色：${user.role === 'admin' ? '管理员' : '学生'}`}>{user.role === 'admin' ? '管理员视图' : '学生视图'} <span aria-hidden="true">⌄</span></span></div></div>
      <main className="workspace" id="content">
        {forbidden ? <><div className="page-head"><div><div className="eyebrow">ACCESS / 权限</div><h1 tabIndex={-1}>无权访问此页面</h1><p>你的账号不具备此工作区的访问权限。</p></div></div><section className="permission" role="alert"><Button variant="primary" onClick={() => navigate(ownPath)}>返回我的工作区</Button></section></> : <>
          {realAnalytics ? <AnalyticsPage/> : realOperations ? <EmergencyPage csrfToken={csrfToken} emergencyAccess={user.emergencyAccess}/> : configMatch ? <RentalConfigPage key={`${user.id}:${configMatch[1]}:${configMatch[2]??''}:${configMatch[3]??''}`} userId={user.id} serverId={configMatch[1]} restoreId={configMatch[2]} restoreRentalId={configMatch[3]} csrfToken={csrfToken} onBack={() => navigate(configMatch[2]?'/student/instances':`/student/market/${configMatch[1]}`)} onResult={() => { setBalanceVersion(v => v+1);navigate('/student/instances'); }}/> : realInstances ? <RentalsPage userId={user.id} csrfToken={csrfToken} onMarket={() => navigate('/student/market')} onRestore={r => navigate(`/student/market/${r.serverId}/configure/${r.instanceId}/${r.id}`)} onBalanceChanged={() => setBalanceVersion(v => v + 1)} focusInstanceId={focusInstance}/> : marketMatch ? <MarketPage serverId={marketMatch[1]} onServer={id => navigate(`/student/market/${id}`)} onBack={() => navigate('/student/market')} onConfigure={rentalConfigure ? id => navigate(`/student/market/${id}/configure`) : undefined}/> : realTemplates ? (user.role === 'admin' ? <AdminTemplatesPage csrfToken={csrfToken}/> : <StudentTemplatesPage userId={user.id} csrfToken={csrfToken} onMarket={() => navigate('/student/market')}/>) : realPool ? <PoolPage csrfToken={csrfToken}/> : realQuota ? <QuotaPage csrfToken={csrfToken}/> : realApprovals ? <ApprovalsPage csrfToken={csrfToken}/> : realNotices ? <PriceNoticesPage admin={user.role==='admin'} csrfToken={csrfToken} onServer={id => navigate(`/student/market/${id}`)} onInstance={id => navigate(`/student/instances/${id}`)} onQuota={()=>navigate('/student/quota')} onRead={()=>setUnreadVersion(version=>version+1)}/> : realIncidents ? <RetentionIncidentsPage/> : realWallet ? <WalletPage admin={user.role === 'admin'} csrfToken={csrfToken} balanceMinor={balanceMinor} balanceError={balanceError} refresh={() => setBalanceVersion(v => v + 1)}/> : activeId === 'overview' && user.role === 'student' ? <StudentHome preview={false} go={go} balanceMinor={balanceMinor} quota={quotaSummary}/> : <AdminOverview go={go}/>}
        </>}
        {error && <p className="notice bad" role="alert">{error}</p>}
      </main>
    </div>
  </div>;
}

createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);
