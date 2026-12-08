---
title: 'Story 9.4 可核对的运营统计'
type: feature
created: '2026-12-08'
status: done
route: dispatch
story_key: 9-4-可核对的运营统计
baseline_commit: 54c42eaef5981fe6bc85028042f883fbf8899281
review_loop_iteration: 1
context:
  - ./AGENTS.md
  - ./_bmad-output/implementation-artifacts/epic-9-context.md
---

<frozen-after-approval reason="用户授权完整剩余 Story 的开发与独立验收">

## Intent

管理员从运营概览和运营统计核对虚拟资源池占用、租借次数与实际时长、模拟收入、用户消费、型号分布和结束原因。

## Boundaries & Constraints

沿用 V4 和受限数据库权限。统计只读，返回实例元数据、关联订单和流水标识。区间采用 UTC 精确时间的左闭右开，以同一数据库快照产生结果，界面显示上海时间。按服务器、历史型号、租借模式、结束类别和原始原因筛选。保留精确数值和来源，不公开镜像名称、文件、终止证据或用户磁盘内容。

## I/O & Edge-Case Matrix

| 场景 | 预期 |
| --- | --- |
| 区间两端落在开始或结束 | 次数按成交、结束数按生效结束、秒数按实际权益与区间交集 |
| 配置改动或 Worker 延迟 | 订单用成交型号，容量用历史配置和实际释放时点 |
| 日租切换、恢复、清理 | 运行切换不放弃日租 GPU；结束留存储；恢复交接与清理按真实事件 |
| 费用、紧急退款和冲正 | 认列收入与钱包消费分开，可回查日块、退款和原流水 |
| 选中空区间或历史缺口 | 标区间和无数据或部分覆盖，分母未知不显示零占用 |
| 普通管理员、学生和鉴权失效 | 管理员看报表，学生与失效身份拒绝，查询无写入 |
| 多页和并发 | 稳定游标，汇总与该次快照内明细一致，保留筛选 |

</frozen-after-approval>

## Code Map

- `006_catalog.sql`、`009_catalog_admin_hardening.sql` 和 `013_rental_purchase.sql` 提供配置审计、迁移时间和起始容量。
- `hourly_rentals`、`rental_allocations`、`rental_audit` 和 `retention_audit` 提供权益、释放、存储交接和删除事实。
- `wallet_transactions`、`wallet_entries`、`rental_day_recognition_entries` 和 `rental_emergency_actions` 提供两个账务时钟。
- `apps/web/src/main.tsx` 和 V4 原型的 admin、analytics 页面提供正式导航与布局。

## Tasks & Acceptance

- [x] `db/migrations/031_operational_analytics.sql` 实施只读管理员投影。
- [x] `apps/api/src/operations/analytics.controller.ts` 校验范围、筛选与游标。
- [x] `apps/web/src/analytics.tsx` 与主导航接入 V4 运营概览与报表。
- [x] `tests/analytics-independent.integration.test.mjs` 验证隔离数据库中真实报表、校验、权限和只读。
- [x] 汇总独立账务及容量复算、V4 对比和升级证据。
- [x] 核对整套回归及最终定向复验，归档独立验收结果。

Given 管理员查询有效时间及服务器/型号，When 打开运营统计，Then 订单、容量、费用、结束原因和用户消费可据事件独立核算。

Given 数据缺失、输入错误或无权限，When 查询，Then 返回有区分的状态，无业务状态修改或内容泄露。

## Implementation Notes

## Spec Change Log

## Review Triage Log

- 独立验收复现首屏已取快照、旧业务时间的购买仍未提交时，下一页原本会计入这笔购买并改变汇总。迁移以同事务追加来源交易发布记录，游标签署筛选、管理员、快照、边界及数据库实例，只有原快照可见的源记录参与各页计算。返回第一页使用同一书签。服务重启或恢复后需刷新报表取得新书签。
- 聚合与容量分别采用权益生效结束和实际释放时间。定向测试用日租真实 Worker 延迟结算，核对租借秒数与 GPU 张秒。
- Chrome 复核修正筛选输入丢失秒和毫秒的问题，验证两种视口和浅深主题的运营概览与统计。

## Design Notes

容量以占用单位秒除以总容量单位秒，另列保留存储。初始容量有归档起点但没有归属订单。个人镜像按用户聚合收费，保留无服务器归属。日租预扣及未赚取部分退款使用账本消费口径，认列使用日块和紧急收入退款；补偿另列可核对项。

## Verification

- 构建、lint、类型检查通过。独立真实 PG18 测试 5/5，无失败或跳过。
- Chrome 5/5。两个页面共八组 1280×800、655×800 浅深主题对比。 [V4 对照](story-9-4-ui-verification.md)
- Windows 真实备份恢复和历史迁移 7/7。030→031 保持 78 张既有表的摘要，按原表复算报表。
- Linux 全量 200/202。两项分别在修正后的报表定向复验和 API 信号定向复验中通过。全项目 Chrome 中 8 项既有基线失败和正式开放边界详见 [最终验收](story-9-4-acceptance.md)。
