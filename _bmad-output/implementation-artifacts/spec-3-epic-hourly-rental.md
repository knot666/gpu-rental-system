---
title: 'Epic 3 小时 GPU 即时租借与计费闭环'
type: 'feature'
created: '2026-11-28'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '1a1b59018f01ca0e44b8e6f5b71bfe25e92a52c7'
context: ['_bmad-output/implementation-artifacts/epic-3-context.md', '_bmad-output/implementation-artifacts/sprint-plan.md']
---

<frozen-after-approval reason="用户明确授权本批次五个 Story 连续开发并集中人工验收">

## Intent

**Problem:** 现有市场、配额与模拟钱包尚无真实 Rental 购买、滚动计费、结束和故障待核闭环。

**Approach:** 依 Story 3.1→3.5 将 V4 选配和小时实例接入真实 PostgreSQL 原子事务、同单资金保障与可恢复的 Worker；逐项保留验收和独立评审证据。

## Boundaries & Constraints

**Always:** Node 26、真实 PostgreSQL、架构 0→5 锁序、锁后数据库时刻、四维和 Rental 权威配额、不可变价格段、双分录与预留同事务；短额最多整数秒、最终一次舍入、待核权益保护；V4 同条件截图，受限运行账号和服务端对象权限。

**Never:** 不开放普通用户租借入口、日租/独立无卡成交、预约/续期/租期改规格、真实 GPU/支付/服务器连接；不实现 Epic 4 及以后清理、空闲回收和统一通知；不标记 done。

## I/O & Edge-Case Matrix

| 场景 | 输入/状态 | 结果 | 失败处理 |
| --- | --- | --- | --- |
| 首购竞争 | 最后一张卡、跨服务器同人配额、同键重试 | 唯一单及预留，四维无超卖 | 具体缺口，全回滚；超时原键查询 |
| 续保/结束 | 价格段、短额、重复 Worker、主动退租 | 连续 paid_through、秒费、一次终结释放 | 待核保权益，确证不足按最后可付秒结束 |
| 故障 | 钱包不可核、Worker 停摆、待核退租 | 受限新消费、告警、受理时刻可查、恢复补算 | 不凭过期时钟自动释放或追收无保障费用 |

</frozen-after-approval>

## Code Map

- `apps/api/src/db/db.service.ts`、`auth/*`、`app.module.ts`：受限连接、事务、会话/CSRF；注册租借与任务入口。
- `apps/api/src/quota/quota-policy.ts`：复用完整政策，改为接受同一锁后时刻；购买先锁配额账户，再锁服务器及 Rental 构造微秒权益。
- `db/migrations/003_wallet.sql`—`012_quota_review_fixes.sql`：旧迁移不可改；钱包只有总余额与发放/冲正，需增量预留、消费、对账及约束。`006_catalog.sql` 的种子占用是无来源容量基线，延迟校验须显式计入。
- `apps/api/src/catalog/*`：复用服务器父锁、价格版本及通知目标契约；禁止绕过受限函数写容量。
- `apps/web/src/main.tsx`、`market.tsx`、`components.tsx`、`styles.css`：正式路由、市场契约、确认弹窗与已迁移 V4 样式；不复制预览本地业务逻辑。
- `tests/quota.integration.test.mjs`、`tests/browser.quota.test.mjs`：随机隔离 PG 库、受限角色、真实浏览器与 V4 成对截图范式。

## Tasks & Acceptance

**Execution:**
- [x] `db/migrations/013_*`、`apps/api/src/rental/*`：3.1 默认不可变模板版本、报价与三模式选配只读契约；3.2 原子小时购买、结果查询、最小余额结束。
- [x] `db/migrations/014_*`、`apps/api/src/rental/*`、`apps/api/src/worker/*`：3.3 滚动预留、秒费、分段及最终结算；3.4 同一路径主动结束；3.5 待核、事件升级及受控恢复。
- [x] `apps/web/src/*`：V4 选配、确认、小时实例、余额和待核状态；未实现模式阻止正式成交。
- [x] `tests/*rental*`：真实 PostgreSQL 100 并发、锁等待、回滚、幂等、账本与故障注入；记录环境、负载、成功率和 p95。
- [x] `_bmad-output/implementation-artifacts/story-3-*-acceptance.md` 与 `visual-evidence/story-3-*`：五份独立实施/验收，成对截图及差异；3.2—3.5 各由独立上下文 Agent 针对性评审并复核。

**Acceptance Criteria:**
- Given 已审核的 V4，when 选择三模式并更改规格，then 报价、余额、模板版本、快照及确认后果同屏可见，取消无写入，未实现模式明确不可成交。
- Given 多人争最后四维资源及同人跨机配额，when 100 并发购买，then 至多合法成功数、无半占/双单/双扣/负账，失败可查询或明确重选。
- Given 可控秒时钟及多段价格，when Worker 续保/重领及结束，then 原订单连续保障，累计周期向下取整、终结一次舍入、冻结释放和余额/账本一致。
- Given 账务中断或提交结果不明，when 查询、重试、待核退租及恢复，then 权益保留、消费门禁、告警升级、费用截止及唯一最终结果可追溯。

## Implementation Notes

## Spec Change Log

## Review Triage Log

三层构建审查按各发现独立核实；下表的 `修复` 项由开发上下文补丁及定向测试承担，最终全量回归由主任务复核。相同根因仍逐条记录。`延期` 项在 `deferred-work.md` 留下正式开放前边界，不计为当前完整通知或完整历史能力。

| 来源 | 判定与可达证据 | 处理 |
| --- | --- | --- |
| Blind 1 单次 Worker | high：脚本一次扫描后退出，没有持续驱动，已保障单可能过期。 | 修复：持续轮询和停机控制。 |
| Blind 2 故障只记 stderr | high：收费事务反复回滚时状态仍可为 active，库可用时没有持久待核事件。 | 修复：独立失败处置事务；整库不可用仍受既有库外审计限制。 |
| Blind 3 告警未送达 | medium：库内 `rental_incidents`/actions 可读，但没有实际通知消费者。 | 延期：定稿 Sprint 计划将统一通知投递放在 Story 8.2；当前值班需轮询/监控。 |
| Blind 4 刷新丢购买键 | high：操作键仅在组件 ref，刷新后无法原键查询。 | 修复：按用户保存待决操作并在页面重入时查询。 |
| Blind 5 改规格清键 | high：未知提交结果时修改规格会清掉键，随后可新购。 | 修复：待决操作未核清前阻止新意图。 |
| Blind 6 刷新丢结束键 | high：结束键同样仅在列表组件 ref。 | 修复：保存并恢复首次结束操作及查询。 |
| Blind 7 费用展示 | medium：运行详情只有已记整数分，未给快照精确已发生费用及一小时预计。 | 修复：服务端读模型与 V4 详情文案区分。 |
| Blind 8 冻结流水 | medium：原钱包记录查询只取交易，用户不能核对预留变化。 | 修复：增加冻结/释放活动记录及页面关联。 |
| Blind 9 费用关联对象 | medium：流水只显示交易 ID，无法辨认多笔订单的秒费归属。 | 修复：传递 Rental ID 并在页面显示。 |
| Blind 10 实例前 100 | medium：`rental_read` 列表有 LIMIT 100，无分页；较早订单不在列表。 | 延期：原键/已知 ID 可查，本批次仅内部验收；正式开放前补历史分页。 |
| Blind 11 bigint 精度 | high：JSON bigint 被浏览器解析为 number，超安全整数可错误展示。 | 修复：金额十进制字符串端到端。 |
| Blind 12 零价零余额 | medium：SQL 可零冻结首购，前端仅因可用额为零禁用。 | 修复：零价可确认。 |
| Edge 1 持续收费异常 | high：与 Blind 2 同根因，错误分支只打日志并解除租约。 | 修复：独立失败处置事务。 |
| Edge 2 待决改规格 | high：与 Blind 5 同根因，旧单可能已提交。 | 修复：先核旧结果再允许新意图。 |
| Edge 3 零价门禁 | medium：与 Blind 12 同根因，可达零价配置。 | 修复：按实际所需预留决定。 |
| Edge 4 ack 负责人 | low：首次确认由不同管理员执行时 UPDATE 指向新管理员，响应仍使用旧 `incident.assigned_to`。 | 修复：返回实际确认者。 |
| Edge 5 事件前 100 | medium：受控事件清单 LIMIT 100，没有游标，积压时后续事件不可见。 | 延期：值班量级受限的内部验收；正式开放前补分页。 |
| Verification 1 钱包三金额 | medium：旧钱包测试无冻结，租借浏览器仅截图，错误可用额会漏检。 | 修复：实租账户 API/页面金额与账本断言。 |
| Verification 2 待核退租页面 | medium：原浏览器钱包可核，结束走成功结算分支，页面待核提示未验证。 | 修复：注入钱包失配后的页面受理、权益保留及恢复断言。 |
| 最新复核：持续异常升级 | high：`rental_recover` 异常回滚掉内部升级，独立失败记录函数只维持 warning。 | 修复：失败记录独立事务按原待核时刻调用升级；真库 6/31 分钟及重复告警断言，原评审上下文复核通过。 |
| 最新复核：锁等待停机 | medium：Worker 等待数据库锁时原进程无查询/连接超时，SIGTERM 无有界退出。 | 修复：连接、语句、锁和客户端查询超时；真库持锁子进程约 4.1 秒退出，原评审上下文复核通过。 |
| 最新复核：正费用断言 | medium：原 Worker 恢复测试允许 0 入账，漏收已保障时段也可通过。 | 修复：约 49 秒高价已保障窗口必须产生正费用且只有一笔收费，再次扫描不双扣。 |
| 最新复核：刷新及离页原键 | medium：浏览器未覆盖退租 POST 到达前断连离页；购买刷新测试未强制键和订单增量。 | 修复：Chrome 定向 1/1，刷新/离页后按存储原键复用请求，分别断言唯一新单及唯一退租操作；原评审上下文复核通过。 |

## Design Notes

既有钱包 `balance_minor` 为现金总额；增量设计必须使可用额=总额−冻结，保留旧发放/冲正审计链，不能将种子占用伪装成订单。目标报价用服务端精确十进制，前端只展示估算；价格变动需原确认键重新确认。

## Verification

**Commands:**
- `npm run lint && npm run typecheck && npm run build`：静态与构建通过。
- `npm test`：真实隔离 PostgreSQL 全回归及新租借集成测试通过。
- `npm run test:browser`：真实正式页操作、V4 对照和键盘验证通过。
