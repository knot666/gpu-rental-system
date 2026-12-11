---
title: 'Story 6.2 恢复页隔离新购镜像选项'
type: 'bugfix'
created: '2026-12-11'
status: 'done'
route: 'oneshot'
review_loop_iteration: 0
context: ['AGENTS.md']
---

<frozen-after-approval reason="人工验收发现恢复按钮被错误禁用">

## Intent

同一标签页曾选择个人镜像用于新购时，原机恢复页会读到新购偏好，尽管恢复报价正常仍禁用确认按钮。恢复入口使用原订单固定的环境来源，独立于新购镜像偏好。满足真实报价、存储与权限条件的恢复应能进入确认。

</frozen-after-approval>

## Implementation Notes

- 验收基线 `01f49205bd1ac7d4c1cdfb523fc84e56d202d6b9`。同一保留实例报价 200，只有保留新购镜像选择时按钮禁用。
- 恢复页不读取新购镜像选择。新购仍可读取该偏好，恢复原环境及各项服务端检查沿用既有逻辑。
- 独立评审核对恢复路由会重新挂载选配组件，旧镜像偏好不会进入恢复组件，未发现问题。
- 真实 Chrome 与隔离 PostgreSQL 的恢复浏览器测试 2/2；覆盖保留新购镜像选项、价格变更、保留过期及结果重试。类型检查及修改范围 lint 通过。浅深 V4 对照本地保存在 `E:/SE/.gridline-local/manual-acceptance-main/restore-visual`。
- 原验收实例使用两种标签页状态均可打开确认弹窗，验证后取消。用户可继续亲测成交。
