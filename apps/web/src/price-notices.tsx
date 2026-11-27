import React, { useEffect, useState } from 'react';
import { Button, LoadingState } from './components';
type Notice = { id: string; serverId: string; title: string; content: string; createdAt: string; effectiveAt: string };
const timestamp = (date: string) => new Intl.DateTimeFormat('zh-CN',{ timeZone: 'Asia/Shanghai',year: 'numeric',month: '2-digit',day: '2-digit',hour: '2-digit',minute: '2-digit' }).format(new Date(date));
export function PriceNoticesPage({ onServer }: { onServer: (id: string) => void }) {
  const [notices,setNotices] = useState<Notice[]>([]);
  const [loading,setLoading] = useState(true);
  const [error,setError] = useState('');
  const [version,setVersion] = useState(0);
  useEffect(() => {
    let live = true; setLoading(true); setError('');
    void fetch('/api/v1/student/notices',{ credentials: 'same-origin',cache: 'no-store' })
      .then(async response => { if (!response.ok) throw new Error('通知暂时无法加载。'); return response.json() as Promise<{ notices: Notice[] }>; })
      .then(result => { if (live) { setNotices(result.notices); setLoading(false); } })
      .catch(() => { if (live) { setError('通知暂时无法加载。'); setLoading(false); } });
    return () => { live = false; };
  },[version]);
  return <><div className="page-head"><div><div className="eyebrow">STUDENT WORKSPACE / 虚拟资源平台</div><h1 tabIndex={-1}>通知中心</h1><p>提醒包含对象、原因、时刻和下一步；送达失败不延长已购权益或数据保留。</p></div></div>
    {loading ? <LoadingState label="正在加载通知…"/> : error ? <div className="notice bad" role="alert">{error} <Button onClick={() => setVersion(value => value+1)}>重试</Button></div> :
      <div className="panel">{notices.length ? notices.map(notice => <div className="price-notice-row" key={notice.id}>
        <div><div className="tiny">价格调整 · {timestamp(notice.createdAt)} (Asia/Shanghai)</div><strong>{notice.title}</strong><span className="subtle">{notice.content} · {timestamp(notice.effectiveAt)} 生效</span></div>
        <button className="link" onClick={() => onServer(notice.serverId)}>查看对象 →</button>
      </div>) : <div className="price-notices-empty" role="status"><strong>当前没有提醒</strong><br/>关键事件会显示在这里。</div>}</div>}
  </>;
}
