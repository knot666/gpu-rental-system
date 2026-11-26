import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AUTH_EMAIL_MAX_LENGTH, AUTH_PASSWORD_MAX_LENGTH, AUTH_PASSWORD_MIN_LENGTH, isValidAuthPassword, normalizeAuthEmail } from '@gridline/contracts/auth-input.mjs';
import type { ApiError, AuthResult, Identity } from '@gridline/contracts';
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

function WorkspaceIcon() {
  return <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5M5.5 9.5V21h13V9.5M9.5 21v-6h5v6"/></svg>;
}

function App() {
  const [view, setView] = useState<View>({ kind: 'loading' });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [path, setPath] = useState(window.location.pathname);
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => localStorage.getItem('gridline-theme') === 'dark' ? 'dark' : 'light');
  const requestVersion = useRef(0);
  const viewRef = useRef<View>(view);
  viewRef.current = view;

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
    const onPop = () => { setPath(window.location.pathname); void checkSession(); };
    const onFocus = () => { if (document.visibilityState === 'visible') void checkSession(); };
    const onVisible = () => { if (document.visibilityState === 'visible') void checkSession(); };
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
  function navigate(to: string) {
    window.history.pushState({}, '', to); setPath(to); setMobileOpen(false);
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
  if (view.kind === 'loading') return <div className="loading" role="status">正在核验会话…</div>;
  if (view.kind === 'unavailable') return <main className="service-unavailable"><div className="brand"><Logo/></div><section role="alert"><p className="eyebrow">CONNECTION STATUS</p><h1>暂时无法验证会话</h1><p>网络或服务暂不可用。当前登录状态未知，请重试。</p><button className="btn primary" onClick={() => void checkSession()}>重新尝试</button></section></main>;
  if (view.kind === 'signedOut') return <main className="login-shell">
    <div className="login-brand">
      <div className="brand"><Logo/></div>
      <div className="login-intro"><p className="v2-kicker">虚拟 GPU 算力平台</p><h1>算力，尽在掌握。</h1><p>登录后进入你的专属工作区。所有资源与费用均为模拟数据。</p></div>
      <svg className="v4-hero-lines" viewBox="0 0 316 120" aria-hidden="true"><path d="M0 100H106L162 44H292"/><path d="M26 118H128L186 60H316"/><path d="M76 119L144 51H228"/><circle cx="162" cy="44" r="3"/><circle cx="186" cy="60" r="3"/></svg>
    </div>
    <section className="login-panel" aria-labelledby="login-title"><p className="eyebrow">ACCOUNT ACCESS</p><h2 id="login-title">登录 GRIDLINE</h2><p className="muted">使用管理员分配的账号和密码。</p>{view.notice && <p className="notice good" role="status">{view.notice}</p>}
      <form onSubmit={login}><label htmlFor="email">电子邮箱</label><input id="email" type="email" value={email} onChange={event => setEmail(event.target.value)} autoComplete="username" required maxLength={AUTH_EMAIL_MAX_LENGTH}/><label htmlFor="password">密码</label><input id="password" type="password" value={password} onChange={event => setPassword(event.target.value)} autoComplete="current-password" required minLength={AUTH_PASSWORD_MIN_LENGTH} maxLength={AUTH_PASSWORD_MAX_LENGTH}/>{error && <p className="notice bad" role="alert">{error}</p>}<button className="btn primary" disabled={working}>{working ? '正在验证…' : '登录'}</button></form>
    </section>
  </main>;

  const { user, csrfToken } = view;
  const route = path === '/' || path === '/login' ? (user.role === 'admin' ? '/admin' : '/student') : path;
  const forbidden = route === '/admin' && user.role !== 'admin' || route === '/student' && user.role !== 'student' || !['/admin', '/student'].includes(route);
  const ownPath = user.role === 'admin' ? '/admin' : '/student';
  const workspaceName = user.role === 'admin' ? '管理员工作区' : '学生工作区';
  return <div className={`app ${user.role === 'admin' ? 'v4-admin' : 'v4-student'}`}>
    <aside className={`sidebar${collapsed ? ' collapsed' : ''}${mobileOpen ? ' mobile-open' : ''}`}>
      <div className="brand"><Logo/><button className="collapse" aria-label={collapsed ? '展开导航' : '折叠导航'} onClick={() => setCollapsed(!collapsed)}>‹</button></div>
      <div className="nav-scroll"><div className="nav-label">{user.role === 'admin' ? 'OPERATIONS' : 'WORKSPACE'}</div><nav aria-label="主导航"><button className={`nav-item${!forbidden ? ' active' : ''}`} title={workspaceName} onClick={() => navigate(ownPath)}><WorkspaceIcon/><span>{workspaceName}</span></button></nav><div className="nav-label">ACCOUNT</div><button className="nav-item" title="退出登录" onClick={() => void logout(csrfToken)} disabled={working}><span className="nav-symbol" aria-hidden="true">↗</span><span>退出登录</span></button></div>
      <div className="sidebar-foot"><div className="identity"><div className="avatar">{user.email.slice(0, 1).toUpperCase()}</div><span>{user.email}<br/><small>模拟环境 · Asia/Shanghai</small></span></div></div>
    </aside>
    <div className="main"><div className="topbar"><div className="topbar-leading"><button className="icon-btn mobile-toggle" aria-label="打开导航" onClick={() => setMobileOpen(!mobileOpen)}>☰</button><span className="crumb">GRIDLINE <span className="crumb-divider">/</span> {workspaceName} <span className="crumb-divider">/</span> <b>{forbidden ? '无权限' : '身份工作区'}</b></span></div><div className="top-actions"><span className="balance-chip">模拟平台 · 身份验证</span><button className="icon-btn" aria-label="切换浅色或深色主题" onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}>{theme === 'light' ? '☾' : '☀'}</button><span className="role-btn">{user.role === 'admin' ? '管理员视图' : '学生视图'}</span></div></div>
      <main className="workspace" id="content">
        <div className="v2-page-head v4-brand-hero"><div><div className="v2-kicker">{workspaceName} <span>/</span> 身份与权限</div><h1>{forbidden ? '无权访问此页面' : workspaceName}</h1><p>{forbidden ? '你的账号不具备此工作区的访问权限。' : `欢迎，${user.email}。身份与会话已由服务端确认。`}</p></div><svg className="v4-hero-lines" viewBox="0 0 316 120" aria-hidden="true"><path d="M0 100H106L162 44H292"/><path d="M26 118H128L186 60H316"/><path d="M76 119L144 51H228"/><circle cx="162" cy="44" r="3"/><circle cx="186" cy="60" r="3"/></svg></div>
        {forbidden ? <section className="permission" role="alert"><button className="btn primary" onClick={() => navigate(ownPath)}>返回我的工作区</button></section> : <><div className="identity-facts"><section><span className="fact-label">当前角色</span><strong>{user.role === 'admin' ? '管理员' : '学生'}</strong><p>页面和 API 均根据当前身份授权。</p></section><section><span className="fact-label">会话状态</span><strong>已登录</strong><p>会话有时效，退出后立即失效。</p></section>{user.role === 'admin' && <section><span className="fact-label">紧急权限</span><strong>{user.emergencyAccess ? '已独立授予' : '未授予'}</strong><p>普通管理员不具备紧急操作权限。</p></section>}</div><section className="identity-note"><h2>准备就绪</h2><p>后续资源、钱包和实例功能将在各自 Story 中接入。这里仅展示已验证的身份状态。</p></section></>}
        {error && <p className="notice bad" role="alert">{error}</p>}
      </main>
    </div>
  </div>;
}

createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);
