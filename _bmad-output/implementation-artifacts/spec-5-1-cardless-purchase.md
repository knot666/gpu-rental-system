---
title: 'Story 5.1 即时购买独立无卡实例'
type: 'feature'
created: '2026-12-01'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '3504aa360c2a4a577621bb30e3538ed272b25a1f'
context:
  - '_bmad-output/implementation-artifacts/epic-5-context.md'
  - '_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console-visual-v4.html'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** GPU 售罄或个人 GPU 配额为零时，现有选配页只展示无卡示意，服务端仍要求 GPU 正整数，学生无法购买基础资源。

**Approach:** 将独立无卡接入现有原子购买、钱包与滚动预留链路，以 GPU=0 创建初始 `(active,cpu_running,active_data)` 实例，并在 V4 选配、确认和实例页面呈现真实服务端状态。

## Boundaries & Constraints

**Always:** 仅占 CPU、内存、存储；GPU 容量和个人配额为零仍可购买。三项基础资源与下一秒余额在锁后核验，任一不足整笔回滚；同键同请求返回同一结果，异请求拒绝。按价格段与实际秒数计费，优先预留 60 秒，不足时保障可付整数秒；续保沿同一订单并复用待核保护。独立无卡不受 GPU 闲置回收。前端遵守定稿 V4 视觉，完整标明无 GPU 权益。

**Never:** 不把日租内部的无卡运行改成独立无卡订单；不实现 Story 5.2 的关机、余额结束及后续 Epic 6 的保留清理；不引入续期、预约或租期内扩缩容。

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
| --- | --- | --- | --- |
| GPU 售罄 | GPU 余量与个人配额为 0，基础资源和余额充足 | 成功生成 GPU=0 的独立订单、实例、分配和预留，初始无卡运行 | 无 GPU 缺口提示 |
| 基础资源不足 | CPU、内存或存储任一维度不足 | 无订单、占用、冻结或扣费 | 明确指出不足维度 |
| 余额不足 | 连下一秒也不能支付 | 无订单、负余额或部分占用 | 返回可用余额不足 |
| 并发/重试 | 100 请求争最后基础容量，或同键重试 | 不超卖，重试返回原结果，账本与容量一致 | 异请求复用键拒绝 |
| 持续使用 | 价格变更、Worker 重试或账务暂不可核 | 原订单连续滚动保障并按秒分段计费，待核时保持占用 | 不误回收或重复计费 |

</frozen-after-approval>

## Code Map

- `apps/api/src/rental/rental.service.ts` 的 `quote/spec/purchase` 当前限定 hour/day 与正数 GPU；加入 none 严格校验、报价及幂等请求摘要。
- `db/migrations/013_rental_purchase.sql` 定义原始表/分配 CHECK；不得回改历史迁移，以新迁移调整 GPU=0 约束。
- `db/migrations/015_daily_rental_purchase.sql`、`017_daily_rental_end.sql` 覆写最终购买、报价、读取与到期 SQL；新迁移须基于最终定义扩展，保留日租结算与固定锁序。
- `db/migrations/014_rental_billing.sql` 的价格段成本、预留、续保、恢复函数可复用；检查最新迁移对 hour 的硬编码。
- `apps/api/src/worker/rental-worker.ts` 使用数据库到期处理；无卡续保须进入原链路，GPU 空闲回收不处理该模式。
- `apps/web/src/rental.tsx` 的 none 选项和基础报价是未开放示意；接入真实 GPU=0 报价、确认、购买、实例识别。
- `apps/web/src/wallet.tsx` 的相关模式文案随真实订单调整，保留 V4 设计令牌。
- `tests/rental.integration.test.mjs`、`tests/daily-rental.integration.test.mjs` 和浏览器测试提供真实 PostgreSQL、浏览器及回归基座。

## Tasks & Acceptance

**Execution:**
- [x] `db/migrations/018_cardless_purchase.sql`：扩展模式、GPU=0 数据约束、无卡报价/购买/读取/Worker 续保，并保留既有小时与日租语义。
- [x] `apps/api/src/rental/rental.service.ts`：校验无卡请求、价格及结果契约，继续使用同一幂等入口。
- [x] `apps/web/src/rental.tsx`、`apps/web/src/wallet.tsx`：真实无卡选配和购买反馈，V4 样式及实例状态可辨。
- [x] `tests/cardless-rental.integration.test.mjs`：覆盖锁后容量、余额、100 并发、幂等、价格段、滚动预留、故障待核及 GPU=0 配额。
- [x] `tests/browser.cardless-rental.test.mjs`、`_bmad-output/implementation-artifacts/visual-evidence/story-5-1/`：浏览器流程、浅深主题与 V4 同视口截图对照。

**Acceptance Criteria:**
- Given GPU 余量与个人配额均为零但基础资源足额，when 学生确认无卡购买，then 获得独立无卡实例且 GPU/配额占用仍为零。
- Given 任一基础维度或下一秒余额不足，when 提交购买，then 事务整体拒绝且无半订单、半占用或半账。
- Given 无卡订单持续运行及价格段变化，when Worker 推进，then 同一订单按秒连续预留、结算且不会被 GPU 闲置规则回收。

## Implementation Notes

- 候选基线为 `3504aa360c2a4a577621bb30e3538ed272b25a1f`。018 迁移扩展已有小时购买/续保和 017 日租实现，已成交单的后台锁改用 `rental_lock_existing_quota_account`，显式用户操作仍核验学生身份。
- 独立无卡购买页面与实例状态继承 V4，GPU=0 时无 GPU 配额占用；无卡主动结束入口留到 5.2。既有滚动账务在确证余额耗尽时会自动结束无卡订单，此路径需独立评审并在 5.2 完整验收。
- 开发侧报告：构建、lint、无卡 PostgreSQL 8 项、日租 11 项、Windows 支持的小时 25 项及浏览器 1 项通过，V4 浅深主题 8 张截图。主 Agent 复跑无卡 8 项，全部通过。
- 复审修复后主 Agent 在隔离 PostgreSQL 复跑无卡 14 项、日租 11 项、Windows 支持的小时 25 项，合计 50/50；构建、lint 通过。独立验收 Agent 在独立副本复跑 50/50、浏览器 1/1，另验无卡主动结束和运行态切换在 5.2 前拒绝 1/1。最终文案修复后浏览器 1/1 独立复验通过。

## Spec Change Log

## Review Triage Log

- blind-1 `high/patch`：018 的 `occupied+p_gpu>quota_limit` 对 GPU=0 仍检查旧 GPU 超额；旧 GPU 增额到期可触发无卡误拒绝。
- blind-2 `medium/patch`：018 对无卡仅验模板 ID 存在，旧版或无关模板仍可能由 API 购买；当前页面仅提供默认模板。
- blind-3 `medium/patch`：014 的 `rental_post_charge` 固定写“小时 GPU 秒费”，018 无卡直接调用，账本原因会误导对账。
- blind-4 `medium/patch`：`market.tsx` 的售罄、详情及页脚文案仍称只能查看或购买未开放，遮蔽已开放的内部无卡路径。
- blind-5 `low/patch`：选配页仅据可用余额正数启用无卡按钮；报价已有预计可支付秒数，零秒时可直接提示不足，最终仍由服务端核验。
- blind-6 `medium/defer`：购买后由 `main.tsx` 通用 `onResult` 跳到实例列表，没有独立购买清单；此流程在 3.2 的小时、4.1 的日租已存在，本故事复用而未改变，留待统一结果体验调整。
- blind-7 `medium/patch`：现有 100 请求测试同一用户，账户锁先串行，未充分验证跨账号服务器父行争抢。
- blind-8 `medium/patch`：现有无卡测试未单独覆盖 1—59 秒短额预留、下一秒不足和最终舍入边界。
- blind-9 `medium/patch`：价格段测试只验初始冻结，尚缺跨价格边界后的真实入账与续保断言。
- blind-10 `medium/patch`：故障测试停在待核，尚缺恢复后重复 Worker 不重扣、不重复释放的断言。
- blind-11 `medium/patch`：浏览器测试直接访问配置 URL，未走 GPU 售罄市场行到无卡购买的发现路径。
- edge-1 `high/patch`：提示中的拟议 `p_gpu>0` 守卫尚不存在；核实 018 原式仍会误拒绝 GPU=0，与 blind-1 同根因。
- gap-1 `medium/patch`：实际无卡订单虽插入 `no_card` 活跃调价目标，但测试未从真实购买触发管理员提前通知；现有目录测试只用手工目标，可能掩盖漏插目标。
- acceptance-1 `low/patch`：独立验收指出日租启用时说明未列无卡；直接补齐三模式文案并由浏览器及 V4 浅深对照复验通过。

## Verification

**Commands:**
- `npm.cmd run build`、`npm.cmd run lint`：构建和静态检查通过。
- `node --env-file=<隔离测试环境文件> --test tests/cardless-rental.integration.test.mjs`：真实 PostgreSQL 边界和并发通过。
- `node --env-file=<隔离测试环境文件> --test tests/rental.integration.test.mjs tests/daily-rental.integration.test.mjs`：既有模式回归通过。
- `node --test tests/browser.cardless-rental.test.mjs`：正式页面购买及 V4 对照证据通过。
