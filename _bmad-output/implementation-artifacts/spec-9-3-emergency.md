---
title: 'Story 9.3 限定事由的紧急结束'
type: feature
created: '2026-12-07'
status: review
route: dispatch
story_key: 9-3-限定事由的紧急结束
baseline_commit: afd9f368dd548109226d2dce62a4d4dccdea6e5b
review_loop_iteration: 1
context:
  - E:/SE/.gridline-local/story-9-3-dev/AGENTS.md
  - E:/SE/.gridline-local/story-9-3-dev/_bmad-output/implementation-artifacts/epic-9-context.md
---

<frozen-after-approval reason="用户已授权当前开发批次，主任务明确启动完整 Story 9.3">

## Intent

具有专门权限的管理员因安全事件、严重状态错误或平台故障结束订单，精确结算已用权益，原子释放计算资源、保留数据并通知本人。普通资源竞争不得作为强停理由。

## Boundaries & Constraints

使用迁移 030、既有模块化单体和受限数据库函数。操作限定三种枚举事由，原因和证据必填。取得业务锁后重新验证账号、管理员角色和未撤销的专门授权，并持有授权锁直到提交。管理员页面仅呈现运行元数据。

小时和无卡复用历史价格段精确秒费，终结一次 HALF_UP，保留待核豁免及已确认权益。日租按固定 86400 秒块，当前块剩余秒乘冻结日价一次 HALF_UP，未来块按已分配整数金额全退。成交价 .006 的三块金额 [1,0,1]，第二块已用 10% 时当前退款 1、未来退款 1，保留原认列并追加收入调整。原始块和既有认列不可改写。

命令按幂等键、共享对账 gate、配额、服务器、订单、实例、镜像及钱包锁序执行。退款、资源释放、15×24 小时保留、真实操作者审计、唯一通知外发箱和幂等结果同事务。Story 9.2 的冻结及账务待核保护持续生效。正式开放及后续统计仍按既有 Sprint 门槛推进。

## I/O & Edge-Case Matrix

| 场景 | 输入 | 预期 |
| --- | --- | --- |
| 授权 | 学生、普通管理员、被停用或撤销授权 | 拒绝且领域状态不变，锁等待期间撤销同样生效 |
| 原因 | 空原因/证据、资源竞争、未知枚举 | 拒绝 |
| 小时/无卡 | 正常运行、历史价格段、已有豁免 | 精确已用秒费，单次终结舍入，真实管理员记录 |
| 日租 | 三运行态、块边界、零分当前块、小数秒 | 当前块比例退款及未来块全退可逐项复算 |
| 幂等 | 同键同参、同键异参、重复不同键 | 原结果重放或冲突，资金释放通知唯一 |
| 并发 | 主动结束、到期、两管理员同时处置 | 一个结算胜者，失败操作不产生部分状态 |
| 故障 | 冻结、不可核账务、通知插入失败 | 保全已有权益或整笔回滚，独立故障审计可追踪 |
| 历史与读取 | 029旧数据、补偿、账单、全量对账 | 升级前后历史保持，紧急净收入和退款一致 |
| UI | 普通/专门管理员、浅深色、两尺寸 | V4布局、权限提示、确认/取消、同键重试及结果回执 |

</frozen-after-approval>

## Code Map

- `db/migrations/018_cardless_purchase.sql` 的 rental_advance_step 复用小时/无卡结算。
- `017_daily_rental_end.sql` 的日租认列、结束和退款约束需要兼容追加紧急退款证据。
- `027_unified_notices.sql` 的 notice_enqueue 与 notice_rental_source 提供事务通知。
- `029_reconciliation.sql` 提供共享 gate、冻结、资金核对及账单补偿投影。
- `apps/api/src/auth/auth.service.ts` 复用 assertEmergency，数据库再次验证授权。
- `apps/web/src/main.tsx` 将已有 operations 导航接正式页面，继承 V4 表格与确认对话框。

## Tasks & Acceptance

- [x] `030_emergency_end.sql` 实现授权、幂等、三模式结束、追加日租调整、原子通知审计及完整约束。
- [x] `apps/api/src/operations/emergency.controller.ts` 实现管理员元数据分页及专门结束入口。
- [x] `apps/web/src/emergency.tsx` 与主导航实现 V4 元数据、确认与回执。
- [x] 账单与对账兼容紧急退款，保留普通结束约束和既有历史。
- [x] 隔离 PG18 定向测试与 029→030 升级验证。
- [ ] Linux 完整回归。
- [x] 独立 Chrome/V4 证据和代码复核。
- [ ] 最终验收记录和主分支合并。

Given 有效授权与三类事由，When 执行紧急结束，Then 同事务结算、保留、通知和审计。

Given 任何拒绝或竞争失败，When 查询旧订单及账务，Then 无重复资金、释放或通知。

## Implementation Notes

- 独立开发目录基于主仓提交创建，未复制主仓未提交内容。
- render 首次因 PATH 缺少 uv 未启动，主任务提供已安装正式路径后成功执行渲染。
- 开发由当前子 Agent 实施，独立代码验收由其他上下文执行，浏览器证据和升级测试按主任务分工。

## Spec Change Log

## Review Triage Log

- 按已开始块 `starts_at < T < ends_at`、未开始块 `starts_at >= T` 处理精确边界。最大长度原因以明示字段保存，账本摘要控制在既有长度限制内。
- 受限数据库角色通过专用函数读取分页元数据和本人原键结果。对话框按请求序号丢弃已退出订单的迟到预估。
- 已结束订单保留可重新打开的审计，显示明确列出的前后状态、释放、退款、原始保留截止与通知投递。后续恢复或清理不改写历史处置记录。
- 双管理员、主动结束与紧急结束的真实锁等待通过 `pg_blocking_pids` 验证。小时及无卡实际故障恢复生成的豁免从跨价格段费用中扣除。

## Verification

- `b95d633` 为实现和测试提交。构建、lint、类型检查通过，PG18 受限运行角色核心测试 7/7 通过。
- 独立验收在 Windows 隔离 PG18 和 Chrome 运行 13/13，无失败、无跳过。包含真实浏览器 3 项及数据库边界、权限与竞态 10 项。主任务也单独复验了历史价格和恢复豁免用例，1/1 通过。
- V4 四组截图覆盖 1280×800、655×800 的浅深主题，详见 [独立浏览器复核](story-9-3-ui-verification.md)。
- 主任务在最终 030 上执行 029→030 升级和真实备份恢复，共 6/6。升级保持 76 张旧表摘要一致，旧日租经新接口结束后资金、保留及通知可核对。
