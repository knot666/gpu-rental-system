---
title: 'Story 8.2 权益、费用与异常通知'
type: 'feature'
created: '2026-12-06'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: 'dadc314e8be37d7139a52b2306ae10442a4a4fbc'
context:
  - '_bmad-output/implementation-artifacts/epic-8-context.md'
---

<frozen-after-approval reason="用户此前全权授权继续 BMAD 实施与独立验收">

## Intent

**Problem:** 现有价格、配额、数据保留提醒分散，日租到期、费用余额、空闲回收和异常缺统一通知；用户难以从一个地方判断权益变化及下一步。

**Approach:** 使用与业务事件同库事务提交的统一通知外发箱、幂等站内投递和本人通知中心。既有通知来源与新事件汇入同一时间线，并保留各来源原有行为。

## Boundaries & Constraints

**Always:** 通知包含对象、原因、事件与准确截止时刻、当前可执行动作；Asia/Shanghai 展示精确到秒。日租截止按购买的完整 24 小时块，运行中小时/无卡价格变更至少提前 24 小时；数据清理按 72/24 小时各一次。业务键包含接收者、类型、对象及计划时刻，重复投递仅显示一条。失败和超时可追踪、重试、告警，不延长权益或清理截止。读取、已读和目标深链按当前用户及对象归属复核；已失效动作退化为“查看现况”。管理员只见本权限范围内异常元数据。通知支持配额、价格、保留、日租到期、小时费用/余额、空闲回收和监测/账务异常。未来 Story 9.3 紧急处置使用同一事件入口，在其事件源建成前不伪造实际通知。

**Never:** 不发送真实邮件或真实支付信息；不把通知投递结果当成计费/权益事务成功条件；不复制私有订单详情到管理员异常通知；不让失败重试产生重复可见行。

## I/O & Edge-Case Matrix

| 场景 | 输入/状态 | 预期 | 失败处理 |
| --- | --- | --- | --- |
| 关键事件 | 价格、配额、日租、费用、空闲回收、保留、异常源写入 | 同事务留下唯一业务事件，Worker 至少一次投递，中心显示对象/原因/时刻/动作 | 失败保留尝试次数和原因，租借与清理截止不变 |
| 重投/并发 | 同键重复事件、领取租约超时或旧尝试回写 | 用户只见一条，旧尝试不能覆盖新结果 | 租约到期可重领，管理员可见告警 |
| 归属/过期 | 他人读取或访问深链；提醒后对象已结束/清理 | 他人 404/403；本人只能查看现况 | 不泄露对象内容，也不重启过期动作 |

</frozen-after-approval>

## Code Map

- `db/migrations/007_catalog_admin.sql`、`010_quota.sql`、`021_retention_cleanup.sql`：现有价格、增额和 72/24 小时保留外发箱；保留其事务语义和业务键，接入统一中心。
- `db/migrations/013_rental_purchase.sql`、`014_rental_billing.sql`、`017_daily_rental_end.sql`、`026_monitor_idle.sql`：订单、费用审计、日租精确截止、账务异常和空闲回收来源；新增迁移不能修改既有结算锁序。
- `apps/api/src/worker/`：各领域 Worker 及监测/保留 Worker；新通知 Worker 使用独立租约、可重试结果。
- `apps/api/src/app.module.ts`、`apps/api/src/auth/`：新增学生/管理员受保护 API，重用会话与 CSRF；数据库 SECURITY DEFINER 函数限制直接表权限。
- `apps/web/src/price-notices.tsx`、`main.tsx`：现有学生中心只合并价格/保留；换成统一列表，管理员入口与已读、动作状态接入。
- `tests/`：隔离 PostgreSQL 18 及 Chrome 验证；不触碰演示库 55432。

## Tasks & Acceptance

**Execution:**
- [x] `db/migrations/027_unified_notices.sql`：通知事件/外发箱/站内行、来源触发或事务写入、唯一键、领取/完成/失败告警与受限读取/已读函数。
- [x] `apps/api/src/notice/`、`apps/api/src/worker/notice-worker.ts`、`scripts/notice-worker.mjs`：本人及管理员 API、受限 Worker 与可重复投递。
- [x] `apps/web/src/price-notices.tsx`、`main.tsx`：统一时间线、准确时间、已读与过期动作，学生及管理员各自入口。
- [x] `tests/notice.integration.test.mjs` 及浏览器定向用例：矩阵全部边界、72/24 去重、失效动作、跨账户深链与投递故障。
- [x] `story-8-2-acceptance.md`、`sprint-status.yaml`：开发自测后保持 `review`，由独立 Agent 验收后再设 `done`。

**Acceptance Criteria:**
- Given 同一事件多次交付，when Worker 重领或补偿，then 同一用户只能看到一条业务通知，失败记录可查可重试。
- Given 用户打开通知及目标，when 当前状态或对象归属变化，then 动作依当前状态可执行或转查看现况，非本人不能读取/操作。
- Given 小时费用、余额不足、日租到期、闲置回收或数据清理，when 对应状态产生，then 通知时间与账务/权益记录一致，延迟投递不改变其截止。

## Implementation Notes

仅在隔离分支开发。用户此前明确全权授权继续实施及独立验收；本规格在此授权下冻结。Story 9.3 紧急结束尚不存在，当前只实现通用通知入口并将该来源依赖留待 Story 9.3。

## Spec Change Log

## Review Triage Log

- 开发复核发现余额风险检查在 `paid_through` 更新时读取尚未完成的预留快照，已迁到购买、结算及恢复审计源，按本次资金保障不足 60 秒判定。真实低余额购买测试通过。
- 主 Agent 指出固定 100 条会使旧提醒不可发现。已补投递时间与 UUID 稳定游标，API 和 Chrome 均覆盖超过 100 条及并发新增后的翻页边界。
- 开发复核发现管理员监测和账务提醒被导向保留清理页。已改为通知中心内刷新当前异常元数据，查询当前处理状态，保持管理员权限范围。
- 只读审查提出升级后已有未解决异常的发现路径，已回填现有监测、账务待核及清理异常，并在 026→027 升级测试中核对。
- 原始来源适配测试含人工构造审计行。补充真实低余额购买、日租 Worker 到期、无卡余额耗尽、监测五小时回收入口断言，区分适配层测试与业务入口证据。
- 独立验收由主 Agent 另行安排，结论待写入 `story-8-2-acceptance.md`。

## Design Notes

业务外发箱与可见通知分离，领取/完成采用租约与尝试号；来源用稳定业务键去重。动作在读取时依据目标现况计算，不信任通知创建时的快照。

## Verification

2026-12-07 在独立 PG18 55435 测试集群创建随机测试库。API 与通知 Worker 使用不同受限账号，测试结束自动删除测试库与随机登录角色。

| 命令或范围 | 开发验证结果 |
| --- | --- |
| `npm.cmd run build` | PASS |
| `npm.cmd run lint` | PASS |
| `npm.cmd run typecheck` | PASS |
| `tests/notice.integration.test.mjs` | 8/8 PASS，包含 026→027 升级、事务回滚、来源去重、真实低余额购买、失败与超时历史、跨账号 API、精确截止、游标分页 |
| notice、daily-rental、cardless-end、quota、catalog-admin、retention-cleanup 六文件联合回归 | 50/50 PASS |
| `tests/browser.notice.test.mjs` 与 `tests/browser.retention-cleanup.test.mjs` | 10/10 PASS，真实 Chrome，学生与管理员、已读、对象入口、过期动作、权限、请求恢复及超过 100 条历史 |
| 真实日租到期、无卡余额耗尽及监测回收定向入口 | 3/3 PASS，事件键及截止与业务结果一致 |
| 原小时租借用例独立批次 | 25/25 PASS，过滤掉两个 Windows SIGTERM 用例及前置监测共享数据组 |
| `git diff --check` | PASS |

曾执行整个旧 `rental.integration.test.mjs`，10/36 通过。前九个监测用例占用同一测试库后，原首购测试全表计数期望 1 实际 13，引发后续配额及容量级联失败，另有 Windows SIGTERM 退出语义差异。主 Agent 正单独整理监测测试隔离，最终整文件回归由主 Agent 记录。本故事没有将该次全文件执行记作通过。

V4 证据在 `visual-evidence/story-8-2/`。学生列表与管理员异常卡片各有浅色、深色 React/V4 对照，共 8 张，视口均为 1280×800。沿用 V4 布局与设计令牌，新增业务 ID、精确时刻、当前状态、已读和历史分页。对照分析见验收草稿。

BMAD v6.12.1 已有成功渲染的工作流记录。恢复任务时生成缓存目录 ACL 拒绝当前账号读取，按主 Agent 确认沿用此前已读取工作流与冻结规格继续实施，保留该环境事实。

2026-12-07，最终独立验收 49/49 通过。根 Agent 补充 Linux 租赁 27/27、通知 10/10（包含真实 SIGTERM/SIGINT 及账务异常历史升级）全部通过，Story 已按授权标记 done。具体命令与范围见 story-8-2-acceptance.md。
