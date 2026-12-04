- source_spec: `_bmad-output/implementation-artifacts/spec-1-3-admin-initial-balance.md`
  summary: 为事务回滚及数据库不可用时的失败管理命令设计独立可靠的持久审计通道。
  evidence: 已提交发放和冲正受同事务审计及延迟约束保证；失败事务回滚同库审计，数据库故障期无法在该库保存失败结果。当前无成功变更漏审计，后续运营与故障处置设计需明确失败记录的可靠性门槛。
- source_spec: `_bmad-output/implementation-artifacts/spec-2-epic-gpu-quota.md`
  summary: Story 8.2 将配额审批结果及临时增额到期外发箱接入实际站内通知投递与失败恢复。
  evidence: Epic 2 只有可领取的事务外发箱及通知负载，尚无面向学生的实际通知消费者；Sprint 计划把统一通知中心和送达验收置于 Story 8.2，本批次不能称到期提醒已投递。
- source_spec: `_bmad-output/implementation-artifacts/spec-3-epic-hourly-rental.md`
  summary: Story 8.2 将租借账务责任事件接入实际通知投递和送达失败恢复。
  evidence: 当前五分钟告警及三十分钟责任升级在 PostgreSQL 记录并由受控值班 API 查询；没有实际投递消费者，值班人员需轮询或监控 Worker 输出。Sprint 计划明确把统一通知与实际投递放在 8.2，不能把内部事件记录宣称为已送达。
- source_spec: `_bmad-output/implementation-artifacts/spec-3-epic-hourly-rental.md`
  summary: 为本人租借历史和管理员账务事件清单加入稳定分页，避免超过 100 笔后旧项目从列表不可见。
  evidence: `rental_read` 与 `rental_incident_read` 均 `LIMIT 100` 且列表接口无游标。内部试验负载尚未超过 100，旧订单可用已知 ID 或原键查询；正式开放前须补分页和保留数据可发现性，不能将当前列表称为完整历史。
- source_spec: `_bmad-output/implementation-artifacts/spec-5-1-cardless-purchase.md`
  summary: 为三种租借模式统一增加购买成功后的完整结果清单。
  evidence: 现有 3.2 小时单及 4.1 日租购买成功后均由 `main.tsx` 导航到实例列表，5.1 沿用此流程。列表可核对模式、资源和权益，但没有独立成功清单；后续统一结果体验调整须覆盖三模式。
- source_spec: `_bmad-output/implementation-artifacts/spec-6-3-retention-reminders-delete-cleanup.md`
  summary: 保留截止已到而清理 Worker 尚未处理时，实例页仍显示恢复与删除按钮，应由服务器返回可操作状态并更新按钮。
  evidence: 这是 Story 6.1/6.2 已有页面投影行为；数据库领域命令正确拒绝截止后写入，但用户可能多点一次并看到错误。需与后续实例状态投影统一设计。
- source_spec: `_bmad-output/implementation-artifacts/spec-6-3-retention-reminders-delete-cleanup.md`
  summary: 格式化实例详情中已发生费用的显示精度，并用浏览器断言防止极长小数挤压 V4 右栏布局。
  evidence: 独立验收在 V4/React 1280×800 对照中看到测试零价格产生长 `0.000…` 文本；基线 `b5bdd3d` 已直接输出 `detail.accruedCost`，非 Story 6.3 引入，操作按钮仍可用。
- source_spec: `_bmad-output/implementation-artifacts/spec-7-1-versioned-environment-templates.md`
  summary: 为早于 Story 7.1 的默认 Ubuntu 种子版本补系统来源发布记录。
  evidence: 013 迁移创建默认版本，022 才引入管理员发布审计；现有发布表不能将历史种子归因于真实管理员。后续审计模型需区分系统种子与管理员发布。
- source_spec: `_bmad-output/implementation-artifacts/spec-7-2-private-image-save-use.md`
  summary: 正式开放个人镜像前为镜像列表加稳定分页，并限制派生快照血缘返回体的增长。
  evidence: 7.2 内部只读列表当前返回全部镜像及嵌套来源快照；大量镜像或长派生链会增大响应与页面负载，正式开放前需制定分页和血缘投影边界。
