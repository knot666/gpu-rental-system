---
title: 'Story 6.3 保留提醒、主动删除与到期清理'
type: 'feature'
created: '2026-12-03'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '39ec2b56655e35df5cceacb9a845f57860b94dee'
context:
  - '_bmad-output/implementation-artifacts/epic-6-context.md'
  - '_bmad-output/implementation-artifacts/spec-6-2-original-server-recovery.md'
  - '_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console-visual-v4.html'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 保留实例有固定截止和恢复能力，但没有清理提醒、本人删除或到期清理，15 天数据生命周期尚未闭环。

**Approach:** 在现有实例状态、通知外发箱和 Worker 模式上补齐提醒、主动删除及到期清理，所有写操作由 PostgreSQL 状态与时间裁定。

## Boundaries & Constraints

**Always:** 三模式保留实例在截止前 72/24 小时各有唯一站内提醒；提醒含实例、原因、上海时区秒级截止和可执行入口，投递失败留痕且不延长截止。本人可在截止前确认不可恢复的后果后主动删除；到期 Worker 只清理仍 `retained` 的目标实例。删除与清理只释放该实例当前持有存储并标 `cleaned`，保留历史订单/费用/审计；失败可重领、重试、告警，重复执行无额外释放。恢复、删除、清理遵守服务器→实例→持有分配的锁序，在锁后按数据库时刻重验，保留期内系统零误删，个人镜像不受影响。

**Never:** 不修改原保留截止，不删除其他用户实例、订单历史或个人镜像；不以浏览器时间、未加锁快照或任务扫描时间代替领域事务重验；不把尚未实现的邮箱投递、Epic 8.2 统一通知中心或真实物理磁盘擦除宣称完成。

## I/O & Edge-Case Matrix

| 场景 | 输入/状态 | 预期 | 失败处理 |
| --- | --- | --- | --- |
| 72/24 小时提醒 | 仍保留、节点已到且截止未到 | 每节点一条属主站内通知，重复扫描无重复 | 记录失败并重试，不改截止 |
| 本人删除 | 截止前保留实例，确认后提交 | 仅原实例变 `cleaned`，存储归还一次，结果可查询 | 越权拒绝；同键同结果；取消无变化 |
| 到期清理 | 截止已到且仍保留 | 目标实例清理并留下系统审计 | 失败告警、租约重领；重跑不重放释放 |
| 竞态 | 恢复/删除/清理并发或锁等待跨截止 | 仅一条合法状态路径胜出，容量恒等 | 输方明确返回现况或可重试错误 |

</frozen-after-approval>

## Code Map

- `db/migrations/013_rental_purchase.sql`：`rental_instances.data_state` 仅活跃/保留；扩展 `cleaned` 并保留历史行。
- `db/migrations/020_instance_restore.sql`：`storage_holder`、延迟持有者约束与容量核对；清理需允许 `cleaned` 零持有者，不能改变活跃/保留恰一持有者。
- `db/migrations/014_rental_billing.sql`、`017_daily_rental_end.sql`：租约 Worker 模式及最新到期处理；新清理任务应与计费待核隔离。
- `db/migrations/007_catalog_admin.sql`、`008_catalog_outbox_lease.sql`、`009_catalog_admin_hardening.sql`：站内通知、外发箱、领取/重领及属主读取可复用，但现表为价格域，需独立保留事件键/投递数据。
- `apps/api/src/rental/rental.service.ts`、`rental.controller.ts`：属主命令、40001/40P01 重试与原键结果查询；增加删除和保留通知读取。
- `apps/api/src/worker/rental-worker.ts`、`scripts/rental-worker.mjs`：Worker 入口模式；不能在通知失败时修改保留截止。
- `apps/web/src/rental.tsx`、`price-notices.tsx`、`main.tsx`：保留实例详情、通知路由；沿 V4 删除确认和通知列表，显示真实服务端状态。
- `tests/retention.integration.test.mjs`、`restore.integration.test.mjs`、`browser.retention.test.mjs`：真实 PostgreSQL、Chrome 与 V4 视觉夹具。

## Tasks & Acceptance

**Execution:**
- [x] `db/migrations/021_retention_cleanup.sql`：新增清理状态、单实例存储释放、属主删除/结果、唯一提醒、租约领取/完成、审计与失败告警；恢复竞态按统一锁序重验。
- [x] `apps/api/src/rental/rental.service.ts`、`rental.controller.ts`：接入本人删除、原键查询及属主提醒读取，错误与权限可解释。
- [x] `apps/api/src/worker/retention-worker.ts`、`scripts/retention-worker.mjs`、`package.json`：扫描提醒与到期任务，分离领取和领域事务，支持过期重领与失败记录。
- [x] `apps/web/src/rental.tsx`、`price-notices.tsx`、`main.tsx`：V4 风格删除确认、清理状态和 72/24 提醒入口；提交结果未知走原键查询。
- [x] `tests/retention-cleanup.integration.test.mjs`、`tests/browser.retention-cleanup.test.mjs`：真实 PG/Chrome 覆盖矩阵、跨账户、时钟/锁等待、租约重领和回归。
- [x] `_bmad-output/implementation-artifacts/visual-evidence/story-6-3/`、`story-6-3-acceptance.md`：同视口浅深 V4 对照、开发自测、PPT 产物现状和真实缺口；独立验收结论在评审后补记。

**Acceptance Criteria:**
- Given 任一模式已结束并进入保留，when Worker 在提醒节点运行，then 属主各收到唯一站内提醒且不改变固定截止。
- Given 保留实例，when 属主删除或截止清理胜出，then 实例标 `cleaned`、仅其存储释放一次、历史及镜像保留。
- Given 恢复与清理/删除并发，when 锁后复核，then 不误删已恢复实例，也不允许截止后恢复。

## Implementation Notes

## Spec Change Log

## Review Triage Log

2026-12-03 三层审查中，Verification Gap 层完成；Blind 与 Edge 层因账号用量上限未产出结论，不将其记为通过。已验证发现逐项裁定：

| 来源/发现 | 裁定与证据 | 路由 |
| --- | --- | --- |
| Gap 1：Worker 失败记录缺端到端验证 | medium：现有测试直接调用失败记录 SQL，Worker 测试仅走成功分支；删去 Worker 的失败记录调用也不会使测试失败，真实清理异常可能不进管理员告警。 | patch：注入 Worker 处理错误，断言告警与重领 |
| Gap 2：删除结果未知恢复缺浏览器验证 | medium：现有浏览器只测正常确认，原键查询与刷新后恢复路径可坏而测试仍过。 | patch：模拟提交已成功但响应丢失，刷新并按原键取回结果 |
| Gap 3：清理后状态与事件仍写“已恢复” | low：`rental.tsx` 结束态后备文案未区分 `cleaned`，页面行动区虽正确，历史区会误导。 | patch：显示“已清理，不可恢复” |
| 主审追加：同实例再次保留的提醒唯一键 | high：`retention_notices` 仅以实例＋72/24 节点唯一，6.2 恢复后再次结束形成新截止时，旧提醒阻止新周期提醒。 | patch：唯一键加入保留截止，扫描按周期判重，补真实回归 |
| Blind 1：合法竞态被记失败、任务永久未完 | false：清理领取只在 `retained_until<=clock_timestamp()` 后产生；截止后属主删除和恢复均由领域函数拒绝。声称的“领取后合法恢复/删除”路径不可达。 | 不改 |
| Blind 2：提醒锁等待阻断整次扫描 | medium：`retention_scan` 同事务循环，单服务器锁超时会回滚已生成提醒并跳过其他服务器到期任务登记。 | patch：对单目标锁失败隔离并继续处理 |
| Blind 3：已失效提醒仍送达 | medium：`retention_finish_notice` 只核对领取状态，不重验实例和本次截止；恢复/删除/到期后旧提醒仍可进入站内列表。 | patch：送达前复核，过时任务留跳过结果 |
| Blind 4：失败告警无实际可见入口 | high：`alerted=true` 仅数据库布尔值，管理员 UI 未读取新增接口；若无人手动调用 API，清理失败不可见。 | patch：把清理失败接入管理员异常页，明确未解决状态 |
| Blind 5：重试成功后旧告警仍显活跃 | medium：`retention_failures_read` 只返回历史失败，不关联当前清理状态/完成时间。 | patch：返回现况与解决状态并在管理员页区分 |
| Blind 6：一类通知故障隐藏另一类 | medium：`PriceNoticesPage` 使用 `Promise.all`，任一 API 错误会令已有通知列表全部不可见。 | patch：分别加载、保留成功结果及各自错误 |
| Blind 7：清理后存储指标写已恢复 | medium：`rental.tsx` 的 `cleaned` 仍进入非 retained 后备标签且 100% 指标条，误示存储占用。 | patch：清理态显示已释放及零占用 |
| Blind 8：结束清单遮住操作且清理后文案过时 | medium：详情顶部 `EndReceipt` 把关键操作推至首屏外；清理后后备文案未写不可恢复。 | patch：详情先展示操作，清单在列表保留；清理态更新清单 |
| Blind 9：超过 100 单的提醒链接打不开 | medium：新通知仅给实例 ID，详情路由只查受限 100 单列表；旧实例链接不能达目标。 | patch：使用属主定点详情读取，不依赖列表分页 |
| Blind 10：过期未清理仍显示可恢复/删除按钮 | defer（既有 6.1/6.2 行为）：按钮依据保留态及截止字段展示；真正写入由数据库截止拒绝。Worker 延迟时会多一次错误点击，需在实例动作投影中补服务器可操作状态。 | 后续 UX/状态投影改进，不改变领域安全 |
| Blind 11：提醒列表最多 100 条 | low：当前本 Story 通知只读最近 100 条，极多历史提醒可能不可见；通用通知分页属 Epic 8.2，改动需新查询协议，日常触达概率低。 | 低概率且复杂，暂不改 |
| Blind 12：Worker 未纳入启动说明 | medium：仅新增 npm 脚本，未说明持续运行与受限 DB 账号配置；若无人启动则不会自动提醒/清理。 | patch：README 写明独立 Worker 启动、运行条件及演示验证 |
| Edge 1：已失效提醒仍送达 | medium：与 Blind 3 同一缺少状态重验路径。 | 与 Blind 3 同修 |
| Edge 2：过期 Worker 可续租约 | medium：`retention_cleanup_failure` UPDATE 只核 attempt，租约过期到重领前旧 Worker 可推迟合法重领。 | patch：要求 `lease_until>clock_timestamp()`，补测试 |
| Edge 3：清理后仍显示持有存储 | medium：与 Blind 7 同一 `cleaned` 后备显示路径。 | 与 Blind 7 同修 |
| Gap 4：提醒 Worker 失败分支未测 | medium：清理失败端到端已测，但提醒 Worker 异常处理只由 SQL 直接测试覆盖。 | patch：注入提醒完成失败，核失败状态与重领 |
| Gap 5：清理详情资源/指标文案不实 | medium：`cleaned` 后仍显示“仅存储”和“当前实例已恢复”，对应存储已经释放。 | 与 Blind 7 同修 |

上述需要修复的条目均为本轮可定位的代码/证据问题；同根因按表内合并，未改冻结产品意图。Blind 10 属前置页面状态投影缺口，已由数据库拒绝保护并留后续。Blind 11 的复杂分页不在本次高频路径，按低风险裁定不扩展协议。

## Design Notes

邮箱属于可选渠道；本 Story 先实现可验证的站内通知与投递/失败记录。模拟系统没有真实磁盘对象；`cleaned` 表示不可再恢复且释放平台存储配额，不能表述为已执行物理擦除。

## Verification

2026-12-03：独立验收 Agent 在隔离候选提交 `b8b3dc10fed009cb66f37bc62e6455c59d1d8ed4` 上给出 PASS；用户此前授权以验收 Agent 的 PASS 作为审核依据。实际检查由 Agent 执行，详见 `story-6-3-acceptance.md`。前置费用长小数视觉问题已记入待办，不作为本 Story 新缺陷。

**Commands:**
- `npm.cmd run build`、`npm.cmd run lint`：均通过。
- 隔离 PostgreSQL 18 的清理/恢复并发集成测试及既有三模式回归：全部通过。
- Chrome 浅深主题 V4 对比及删除、通知、清理状态浏览器测试：全部通过并留图。
