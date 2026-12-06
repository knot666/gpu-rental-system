---
title: 'Story 8.1 模拟监测及小时空闲回收'
type: 'feature'
created: '2026-12-05'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '73a26c2319a3dfe64b776031f5dee9468eb6e809'
context:
  - '_bmad-output/implementation-artifacts/epic-8-context.md'
  - '_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console-visual-v4.html'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 学生目前看不到可信的模拟 GPU 活动与监测质量，平台也无法在有充分证据时回收连续空闲的小时 GPU；误把缺测当空闲会损害已购权益。

**Approach:** 为小时订单建立可复核的模拟样本与连续空闲判定，展示监测图表/表格，并用可重试 Worker 在满五小时后复用统一结束结算路径。日租和独立无卡只显示适用的监测信息，不因空闲结束。

## Boundaries & Constraints

**Always:** 样本明确标“模拟”，含单调序号、采样时刻、GPU 计算利用率、计算活动、显存占用及读写活动和各指标有效性；缺测不得补零。首个全部有效且空闲样本时刻为 `idle_since`；相邻有效样本间隔 ≤2 分钟，且五小时截止有有效样本覆盖，才可回收。任一计算/显存读写活动、关键指标失效、超窗缺测、同指标同时间戳冲突均清零计时并标明原因，监测故障暂停回收但正常计费继续。Worker 领取与领域事务分离，结束前在锁内重新核验小时活跃状态及完整证据；结束、费用、资源/配额释放、15 天数据保留和审计幂等。用户只读本人监测数据。

**Never:** 不从静态显存占用推断活动，不凭单个零值或过期样本回收；不把监测故障写成 `billing_pending`，不绕开既有结束事务，不触发真实硬件命令，不扩展 Story 8.2 的全量通知中心。

## I/O & Edge-Case Matrix

| 场景 | 输入/状态 | 预期 | 失败处理 |
| --- | --- | --- | --- |
| 五小时边界 | 完整空闲序列覆盖 4h59m / 5h | 前者保留、后者只结束小时单一次，账务与资源一致 | 重跑不双结算 |
| 监测无效 | 缺测 >2m、某指标失效、冲突或迟到样本 | 计时清零、可见告警、断点不补零，不回收 | 正常计费继续 |
| 活动与静态占用 | 计算或显存读写活动；仅有静态占用 | 前者重置；后者可继续计时 | 指标来源可复核 |
| 模式与竞争 | 日租/无卡；小时主动结束与 Worker 并发 | 前两者不回收；后者唯一结束结果 | 不重复释放/退款 |

</frozen-after-approval>

## Code Map

- `db/migrations/014_rental_billing.sql`、`017_daily_rental_end.sql`、`018_cardless_purchase.sql`、`019_cardless_end.sql`：复用统一结算/保留与 Worker 领取模式；新增迁移扩展 `idle_reclaimed` 系统原因和监测专用审计，不能调用会设 `billing_pending` 的 `rental_mark_worker_failure`。
- `apps/api/src/rental/rental.service.ts`、`apps/api/src/worker/rental-worker.ts`：现有本人授权、结束命令和租借 Worker；监测写/读与回收命令须在锁内重新判定。
- `apps/web/src/rental.tsx`：实例详情监测占位；依 V4 展示模拟标签、采样时间、质量、倒计时、断点图表和可读表格。
- `tests/rental.integration.test.mjs`、`tests/browser.rental.test.mjs`：隔离 PostgreSQL 及 Chrome 真实路径，覆盖矩阵与授权/视觉状态。

## Tasks & Acceptance

**Execution:**
- [x] `db/migrations/026_monitor_idle.sql`：样本、冲突/时间窗判定、领取及系统结束命令，复用账务与保留事务并留审计。
- [x] `apps/api/src/monitor/`、`apps/api/src/worker/`：本人只读、可复现模拟采样、可重试回收；监测故障不影响租借计费。
- [x] `apps/web/src/rental.tsx` 及必要路由/样式：V4 监测图表与表格，清晰区分活动、缺测、冲突及计时。
- [x] `tests/rental.integration.test.mjs`、`tests/browser.rental.test.mjs`：四行矩阵、越权、Worker 重领/竞争和浅深视觉证据。
- [x] `story-8-1-acceptance.md` 与 `sprint-status.yaml`：开发验证先记录为待独立验收、状态 `review`；独立验收后再补真实结论与 `done`。

**Acceptance Criteria:**
- Given 小时订单拥有完整有效的五小时空闲样本，when Worker 处理，then 仅一次按统一结束路径结算，释放计算资源和配额，实例数据免费保留至结束后 15×24 小时。
- Given 用户打开本人实例详情，when 样本缺失、冲突或有活动，then 图表显示断点/活动和准确采样时刻，文字与表格解释计时为何归零；他人不能读取。

## Implementation Notes

只在 `E:\SE\.gridline-local\story-8-1-dev` 隔离分支开发；演示库 55432 不动，测试使用隔离 PostgreSQL 18。此前 Story 7.4 已进入主仓库，主仓库原有未提交验收文件必须保留。正式租借入口仍受 Sprint 2 总门槛限制。

开发自测：build、lint、typecheck 通过；隔离 PostgreSQL 新增四个监测集成用例均通过，Chrome Story 8.1 用例通过。迁移曾遗漏既有 `runtime_switch` 和 `restore` 审计事件，已补齐，并复跑日租切换和三模式恢复。旧版整套 `browser.rental` 在 Story 3 价格提示步骤超时，未计为通过。

## Spec Change Log

## Review Triage Log

| 来源/发现 | 初裁 | 发现时的证据与处理要求 |
| --- | --- | --- |
| 预审：026 审计约束漏旧事件 | high · patch | 020 已允许 `runtime_switch`、`restore`；初版 026 遗漏，现恢复并定向复跑切换/恢复。 |
| blind 1：迟到/失败事件被后续样本抹去 | high · patch | `monitor_evidence` 只比较最后事件与最后样本，旧 `idle_at` 可跨事件保留；须按时间重放。 |
| blind 2：多次取钟跨分钟 | medium · patch | `monitor_sample_targets` 中多个 `clock_timestamp()` 可得到不一致序号与时刻；须固定同一时刻。 |
| blind 3：历史全量重扫 | medium · patch | 每次读/领取都按样本全历史及冲突查询，租期增长增加成本；须限定安全证据窗口或检查点。 |
| blind 4：前 100 个长期占扫描额度 | medium · patch | 固定最早排序且每 30 秒最多 100，规模超出处理能力时后续样本失效；须公平处理与监测滞后。 |
| blind 5：自动回收后详情仍显示活跃 | medium · patch | 监测面板轮询不刷新订单，页面权益与实际结束不一致；须同步状态。 |
| blind 6：读取失败保留旧有效倒计时 | medium · patch | catch 仅设错误，旧 `data` 继续显示；须清除/压制旧证据。 |
| blind 7：原始 `idle_reclaimed` 原因 | low · patch | 结束清单未映射该原因；须给学生可理解文字。 |
| blind 8：横轴按序号而非时刻 | medium · patch | 不等间隔样本显示成等间隔，与时间窗要求不符；须按采样时刻定位。 |
| blind 9：Worker 故障无管理员可操作告警 | medium · patch | 仅 console/monitor_events，管理员无故障入口；须保留监测专用告警/重试可见性。 |
| blind 10：日租关机/无卡仍生成 GPU 活动 | medium · patch | 采样目标含所有日租，模拟器未读运行态；须与实例状态一致。 |
| blind 11：生产 Worker 无部署说明 | medium · patch | README 未列启动/受限权限与重启，漏部署会使功能失效；须补运维说明。 |
| edge 1：事件跨空闲区间 | high · patch | 与 blind 1 同根因，按事件时序重算并回归。 |
| edge 2：停用账户无法系统回收 | high · patch | `rental_end`→`rental_advance_step` 校验 `disabled_at IS NULL`；须用系统 `NULL` actor 路径并测试。 |
| edge 3：详情切换暂显前单样本 | medium · patch | `data` 未在 `rental.id` 改变时清空；须在新请求前清空。 |
| edge 4：孤立有效样本不画点 | low · patch | 仅长度 >1 的 segment 输出 polyline；须有单点标记。 |
| edge 5：图横轴时间不准确 | medium · patch | 与 blind 8 同根因，按真实时间定位。 |
| verification-gap 1：生产 Worker 未执行测试 | medium · patch | 测试只直调 SQL，删掉 Node Worker 调用仍能通过；须测试采样和回收入口。 |
| verification-gap 2：图表断点未断言 | medium · patch | 浏览器仅断言图可见；须断言无效区间未被折线跨越。 |
| verification-gap 其他：结束原因未翻译 | low · patch | 与 blind 7 同根因。 |

上述问题均已修复并完成定向开发验证。监测检查点由样本和事件触发器维护；候选回收仍复核最近五小时的连续有效样本，并保留检查点记录的真实 `idleSince`。迟到事件在写入时重放其后样本；同刻冲突、活动、缺测和陈旧样本均阻止回收。读取普通状态不扫描租期全历史，候选复核最多读取 721 条样本，超过上限保守拒绝。系统回收使用 `rental_advance(..., NULL, true)`，结束事务持锁复核证据；监测故障保留监测专用告警，不进入 `billing_pending`。独立验收 PASS，详见 `story-8-1-acceptance.md`。

## Design Notes

判定证据应由样本序列重算，不能仅信缓存 `idle_since`。监测失败单独审计并告警，费用 Worker 继续按原机制运行。

## Verification

**Commands:**
- `npm.cmd run build`、`npm.cmd run lint`、`npm.cmd run typecheck`：通过；最终差异 `git diff --check` 通过。
- 隔离 PostgreSQL 18（55435），用 `node --env-file=E:\SE\.gridline-local\story-4-1-test\runtime.env --test --test-name-pattern=... tests/rental.integration.test.mjs` 运行 8 个 Story 8.1 定向用例：五小时边界、缺测/冲突/活动/迟到事件、禁用学生、采样公平轮转、真实 Worker 单轮、退租竞争、日租/无卡均通过。日租切换与三模式恢复定向回归通过。
- 长历史定向用例通过：30 天 43,201 条分钟样本，原始 `idleSince` 保持准确；覆盖活动复位、回填事件复位、同刻冲突、陈旧样本与权限。隔离测试库中 `monitor_evidence` 三次读取分别约 10/4/4 ms；该读数仅作开发环境性能观察。
- Chrome `Story 8.1` 定向浏览器用例通过：真实时刻横轴、无效区间断线、孤立点、失败清空旧倒计时、自动回收后详情刷新、可读表格、浅深主题与对象权限。旧 Story 3 浏览器套件未纳入此轮最终验收。
- 独立验收 Agent 复跑 8/8 监测集成、Chrome 1/1、日租三态切换 1/1、三模式恢复 1/1，结论 PASS；按用户授权将 Sprint 状态更新为 `done`。合并由负责人继续。
