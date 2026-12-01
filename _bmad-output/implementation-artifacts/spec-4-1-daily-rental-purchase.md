---
title: 'Story 4.1 即时日租购买'
type: 'feature'
created: '2026-12-01'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '1dfb19a0998ff0b254091e3f85a7a09cb8a94b9e'
context: ['AGENTS.md']
---

<frozen-after-approval reason="human-owned intent">

## Intent

学生在内部验收环境选定主机和完整日数后一次成交，当场获得 GPU 权益，并看到确定的预扣与到期时间。

## Boundaries & Constraints

复用既有容量、钱包、审批、幂等、V4 选配和结果找回。购买后四维规格、价格版本和日块不可变。只有内部开关同时许可时可购买；日租运行态切换、实际到期释放及退款分别由 4.2、4.3 承担。没有续期、改规格、预约或优先新购。

## I/O & Edge-Case Matrix

| 输入 | 预期 |
|---|---|
| 成交两日，起点跨自然日或月末 | 相同本地时刻 48 小时后的截止，连续半开日块与一次预扣 |
| 授权在目标区间内失效并导致超额 | 拒绝，余额、容量、权益均不变 |
| 天数超过管理员上限、余额不足、价格或报价版本变化 | 拒绝并要求重新确认，无半笔交易 |
| 并发争最后一张卡，或同一键重放 | 仅一单占用成功；同体返回原结果，异体冲突 |

</frozen-after-approval>

## Code Map

- SQL 013 的购买函数与容量/账务触发器、014 的小时 Worker 和钱包序列账本，增量迁移保持已应用版本不变。
- 租借服务处理请求校验、事务错误和结果找回，钱包服务投影本人和管理流水。
- React 选配、实例及钱包组件沿用 V4，使用独立日租开关与后端报价，保持小时路径。

## Tasks & Acceptance

- [x] `db/migrations/015_daily_rental_purchase.sql` 增加不可变日块与预付，按统一锁序检查全段并提交；区分小时 Worker。
- [x] `apps/api/src/rental/rental.service.ts` 识别日数、模式与版本，复用购买和查询。
- [x] `apps/web/src/rental.tsx` 和钱包显示后端价格、日数上限、结束时间和预扣，使用现有 V4 样式。
- [x] `tests/daily-rental.integration.test.mjs` 覆盖真实 PostgreSQL 的时间、价变、额度、幂等、回滚和并发；通过浏览器验证成交和 V4 对照。
- Given 活跃日租，when 访问实例或尝试既有小时结束动作，then 只显示本日租权益与预扣，小时结束命令不会写入日租。

## Implementation Notes

- 增量迁移 015 统一小时与日租的容量、订单、配额和资金约束，日租按连续半开日块保存不可变的成交条款与预扣金额。
- 内部日租沿用 V4 的选配、确认、实例和流水布局。加入服务器报价、天数上限、预计截止和预扣，日租入口仅供启用相应内部开关的环境使用。
- 锁定日数及规格。运行态切换、到期释放与退款分别由 Story 4.2 和 4.3 承接。

## Spec Change Log

- 既有规格约束沿用；将 V4 预览和正式页的弹窗及账本定位分别限定在对应组件。

## Review Triage Log

- 独立验收 Agent 确认一次全额预扣、整笔拒绝、跨模式单卡竞争及小时数据库回归符合原验收标准。
- Chrome 确认保留 V4 交互层级，固定示例价格和配额替换为服务端实时数据。

## Design Notes

延续权威订单表与约束，保留物理表名兼容既有 SQL，显式按模式隔离小时记账。日块分摊使用累计金额舍入差，确保全部块金额和订单预扣相等。

## Verification

- 构建与 lint 已通过。
- PostgreSQL 18.7 日租专项 5/5、原小时回归 25/25（Windows 排除两项 POSIX SIGTERM 用例）、Chrome 日租 1/1。
- V4 同条件截图与差异记录见 [视觉对照](visual-evidence/story-4-1/visual-comparison.md)。
