import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../apps/web/src/styles.css';
import { Button, FormField, Card, TableContainer, ChartContainer, StatusBadge, ConfirmDialog, LoadingState, EmptyState, ErrorState } from '../../apps/web/src/components';
function Fixture() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [filteredOpen, setFilteredOpen] = useState(false);
  return <main><h1>组件无障碍测试</h1><Button onClick={() => setOpen(true)}>打开确认</Button>
    <Button variant="primary">主要按钮</Button><Button variant="accent">强调按钮</Button><Button variant="danger">危险按钮</Button><Button variant="ghost">次要按钮</Button>
    <FormField label="名称" hint="请输入名称" error="名称不能为空" aria-describedby="external-help"/><p id="external-help">额外说明</p>
    <Card><h2>卡片标题</h2><StatusBadge>普通</StatusBadge><StatusBadge tone="good">成功</StatusBadge><StatusBadge tone="warn">警告</StatusBadge><StatusBadge tone="bad">错误</StatusBadge></Card>
    <TableContainer label="示例表格"><table className="table"><thead><tr><th>名称</th></tr></thead><tbody><tr><td>测试</td></tr></tbody></table></TableContainer>
    <ChartContainer title="图表" description="数据说明" dataTable={<table><caption>图表数据</caption><tbody><tr><th>时刻</th><td>1</td></tr></tbody></table>}><svg><circle cx="10" cy="10" r="5"/></svg></ChartContainer>
    <LoadingState/><EmptyState title="暂无数据" description="尚未接入"/><ErrorState description="连接失败" onRetry={() => {}}/>
    <ConfirmDialog open={open} title="确认操作" confirmLabel="确认" onCancel={() => setOpen(false)} onConfirm={() => setBusy(true)} busy={busy}>确认后继续</ConfirmDialog>
    <Button onClick={() => setFilteredOpen(true)}>打开筛选测试</Button>
    <ConfirmDialog open={filteredOpen} title="焦点筛选" confirmLabel="完成" onCancel={() => setFilteredOpen(false)} onConfirm={() => setFilteredOpen(false)}>
      <input type="hidden" aria-label="隐藏字段"/>
      <div hidden><button type="button">隐藏按钮</button></div>
      <div inert><button type="button">不可交互按钮</button></div>
      <div aria-hidden="true"><button type="button">辅助技术隐藏按钮</button></div>
      <fieldset disabled><button type="button">字段组禁用按钮</button></fieldset>
      <a href="#outside" tabIndex={-1}>程序焦点链接</a>
      <label>有效输入<input /></label>
    </ConfirmDialog>
  </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
