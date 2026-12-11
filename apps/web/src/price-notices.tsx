import { useEffect, useState } from 'react';
import { Button, LoadingState } from './components';

type Notice = {
  id: string;
  kind: string;
  objectKind: string;
  objectId: string;
  title: string;
  reason: string;
  occurredAt: string;
  targetAt: string;
  readAt: string | null;
  action: string;
  incidentState: 'open' | 'resolved' | null;
};
type Failure = {
  eventId: string;
  kind: string;
  objectKind: string;
  objectId: string;
  state: string;
  attempts: number;
  lastError: string | null;
  history: { attempt: number; state: string; error: string | null }[];
};
type Props = {
  admin: boolean;
  csrfToken: string;
  onServer: (id: string) => void;
  onInstance: (id: string) => void;
  onQuota: () => void;
  onRead: () => void;
};
type NoticePage = { notices: Notice[]; nextCursor: string | null };
const kindLabels: Record<string, string> = {
  price_change: '价格变化', quota_approved: '增额批准', quota_rejected: '增额驳回',
  quota_expiring: '增额失效提醒', retention_72: '72 小时提醒', retention_24: '24 小时提醒',
  daily_expiring: '日租到期提醒', daily_ended: '日租结束', hourly_charge: '小时费用',
  balance_risk: '余额风险', balance_insufficient: '余额不足', idle_reclaimed: '空闲回收',
  billing_pending: '账务待核', data_cleaned: '数据清理', monitor_exception: '监测异常',
  billing_exception: '账务异常', retention_exception: '清理异常',
};
const objectLabels: Record<string, string> = {
  server: '服务器', quota: '配额申请', instance: '实例', rental: '订单', incident: '异常对象',
};
const deliveryLabels: Record<string, string> = {
  pending: '等待投递', sending: '等待租约重试', failed: '投递失败', sent: '已恢复投递',
};
const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
const timestamp = (value: string) => timeFormat.format(new Date(value));

async function load<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...options });
  if (!response.ok) throw new Error('通知或对象暂时无法访问，请重试');
  return response.json() as Promise<T>;
}

export function PriceNoticesPage({ admin, csrfToken, onServer, onInstance, onQuota, onRead }: Props) {
  const [notices, setNotices] = useState<Notice[]>([]);
  const [failures, setFailures] = useState<Failure[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const [working, setWorking] = useState<string | null>(null);
  const [feedback, setFeedback] = useState('');
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const base = `/api/v1/${admin ? 'admin' : 'student'}/notification-center`;

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError('');
    // A delivery-alert outage must not hide an otherwise readable inbox.
    void load<NoticePage>(base)
      .then(data => { if (live) { setNotices(data.notices); setNextCursor(data.nextCursor); } })
      .catch(cause => { if (live) setError(String(cause.message)); })
      .finally(() => { if (live) setLoading(false); });
    if (admin) {
      void load<{ failures: Failure[] }>(`${base}/failures`)
        .then(data => { if (live) setFailures(data.failures); })
        .catch(() => { if (live) setError('投递故障暂时无法加载，请重试'); });
    }
    return () => { live = false; };
  }, [base, admin, version]);

  async function loadMore() {
    if (!nextCursor) return;
    setWorking('pagination');
    setError('');
    try {
      const data = await load<NoticePage>(`${base}?after=${encodeURIComponent(nextCursor)}`);
      setNotices(items => [...items, ...data.notices]);
      setNextCursor(data.nextCursor);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '历史通知暂时无法加载');
    } finally {
      setWorking(null);
    }
  }

  async function markRead(item: Notice) {
    const current = await load<Notice>(`${base}/${item.id}/read`, {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' },
      body: '{}',
    });
    setNotices(items => items.map(value => value.id === item.id ? current : value));
    onRead();
    return current;
  }

  async function open(item: Notice, readOnly = false) {
    setError('');
    setFeedback('');
    setWorking(item.id);
    try {
      // The server rechecks ownership and current action state at every click.
      const current = item.readAt
        ? await load<Notice>(`${base}/${item.id}`)
        : await markRead(item);
      setNotices(items => items.map(value => value.id === item.id ? current : value));
      if (readOnly) return;
      if (admin) {
        setFeedback(`${current.title} · ${current.incidentState === 'open' ? '待处理' : '已解决'}`);
        return;
      }
      if (current.objectKind === 'server') onServer(current.objectId);
      if (current.objectKind === 'quota') onQuota();
      if (current.objectKind === 'instance') onInstance(current.objectId);
      if (current.objectKind === 'rental') {
        const detail = await load<{ instanceId: string }>(`/api/v1/student/rentals/${current.objectId}`);
        onInstance(detail.instanceId);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法打开目标');
    } finally {
      setWorking(null);
    }
  }

  return <>
    <div className="page-head"><div>
      <div className="eyebrow">{admin ? 'ADMIN' : 'STUDENT'} WORKSPACE / 虚拟资源平台</div>
      <h1 tabIndex={-1}>通知中心</h1>
      <p>{admin ? '管理员有权查看的异常元数据及投递记录。' : '提醒包含对象、原因、时刻和下一步。'}所有时间为 Asia/Shanghai。</p>
    </div></div>
    {loading && <LoadingState label="正在加载通知…"/>}
    {error && <div className="notice bad" role="alert">
      {error} <Button onClick={() => setVersion(value => value + 1)}>重试</Button>
    </div>}
    {feedback && <div className="notice" role="status">{feedback}</div>}
    {admin && failures.length > 0 && <section className="panel panel-pad" aria-label="投递故障">
      <h2 className="section-title">投递故障与恢复记录</h2>
      {failures.map(failure => <div className="price-notice-row" key={failure.eventId}>
        <div>
          <strong>{kindLabels[failure.kind] || failure.kind} · {objectLabels[failure.objectKind]} {failure.objectId}</strong>
          <span className="subtle">{deliveryLabels[failure.state]} · 尝试 {failure.attempts} 次 · {failure.lastError || '历史失败记录已保留'}</span>
          {failure.history.map(attempt => <span className="subtle" key={attempt.attempt}>
            第 {attempt.attempt} 次 · {attempt.error}
          </span>)}
        </div>
      </div>)}
    </section>}
    <div className={admin ? 'panel panel-pad notice-center-admin' : 'panel'}>
      {notices.map(item => <div className={`price-notice-row${admin ? ' notice' : ''}`} key={item.id}>
        <div>
          <div className="tiny">{kindLabels[item.kind] || item.kind} · 发生 {timestamp(item.occurredAt)} (Asia/Shanghai) · {item.readAt ? '已读' : '未读'}</div>
          <strong>{item.title} · {objectLabels[item.objectKind]} {item.objectId}</strong>
          <span className="subtle">原因 {item.reason} · 事件/截止 {timestamp(item.targetAt)} (Asia/Shanghai)</span>
          {item.incidentState && <span className="subtle">{item.incidentState === 'open' ? '待处理' : '已解决'}</span>}
        </div>
        <div className="notice-actions">
          <button className="link" disabled={working !== null} onClick={() => void open(item)}>
            {admin ? '刷新现况 →' : item.action === 'view' ? '查看现况 →' : '查看并操作 →'}
          </button>
          {!item.readAt && <button className="link" disabled={working !== null} onClick={() => void open(item, true)}>标记已读</button>}
        </div>
      </div>)}
      {!loading && !error && notices.length === 0 && <div className="price-notices-empty" role="status">
        <strong>当前没有提醒</strong><br/>关键事件会显示在这里。
      </div>}
      {nextCursor && <div className="panel-pad"><Button disabled={working !== null} onClick={() => void loadMore()}>加载更早通知</Button></div>}
    </div>
  </>;
}
