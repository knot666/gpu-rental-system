- source_spec: `_bmad-output/implementation-artifacts/spec-1-3-admin-initial-balance.md`
  summary: 为事务回滚及数据库不可用时的失败管理命令设计独立可靠的持久审计通道。
  evidence: 已提交发放和冲正受同事务审计及延迟约束保证；失败事务回滚同库审计，数据库故障期无法在该库保存失败结果。当前无成功变更漏审计，后续运营与故障处置设计需明确失败记录的可靠性门槛。
- source_spec: `_bmad-output/implementation-artifacts/spec-2-epic-gpu-quota.md`
  summary: Story 8.2 将配额审批结果及临时增额到期外发箱接入实际站内通知投递与失败恢复。
  evidence: Epic 2 只有可领取的事务外发箱及通知负载，尚无面向学生的实际通知消费者；Sprint 计划把统一通知中心和送达验收置于 Story 8.2，本批次不能称到期提醒已投递。
