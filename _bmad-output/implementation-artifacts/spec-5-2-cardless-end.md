---
title: 'Story 5.2 无卡关机与余额结束'
type: 'feature'
created: '2026-12-02'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '11a789aa4d42462fb5503c29b6b7d928b957882c'
context:
  - '_bmad-output/implementation-artifacts/epic-5-context.md'
  - '_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console-visual-v4.html'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Story 5.1 的独立无卡实例可购买和按秒续保，但用户关机、主动结束仍被服务端拒绝，页面也没有可操作的结束入口；余额结束尚缺本故事的完整验收。

**Approach:** 沿用统一结束、钱包、Worker 与原键结果查询，使无卡运行可经确认关机或主动结束，并在余额耗尽时自动结束；三条路径均只结算一次、释放 CPU 和内存，保留实例数据与存储至有效结束后 15×24 小时。

## Boundaries & Constraints

**Always:** 无卡没有 GPU 权益或配额。取消确认不写状态；同键重试返回原结果，重复或并发结束不重复收费、释放或改变保留截止。按已用秒数和价格段计费，最终只舍入一次，未用预留释放、钱包非负。下一秒不可付时按最后可付边界结束；账务不可核先待核并保全占用，恢复后按首次受理或已保障边界结算。结束同事务释放 CPU/内存，存储仍占用并免费保留；页面分清无 GPU 权益、无卡运行、关机和待核。继承 V4 浅深主题与确认弹框。

**Never:** 不把日租权益内的无卡运行当独立无卡订单，不改变小时单及日租结束规则；不实现 Epic 6 的恢复、提醒、删除与到期清理，不把保留中的存储当作已释放。

## I/O & Edge-Case Matrix

| 场景 | 输入或状态 | 预期结果 | 失败处理 |
| --- | --- | --- | --- |
| 取消关机 | 活跃独立无卡，取消确认 | 原订单、运行态、占用和费用不变 | 无写入 |
| 确认关机/主动结束 | 活跃独立无卡 | 秒费结算；CPU/内存释放、存储保留、`retained_until=effective_end_at+15×86400s` | 原键重试返回同结果 |
| 余额耗尽 | 无法保障下一秒 | 最后可付边界结束，余额非负，单次释放 | 故障不当作欠费，先待核 |
| 并发与恢复 | 关机、Worker 续保/余额结束交错，或待核后恢复 | 仅一次有效结束与账本，截止和资源一致 | 未知提交结果按原键查询 |

</frozen-after-approval>

## Code Map

- `db/migrations/018_cardless_purchase.sql` 的 `rental_end_request` 明确拒绝 none；`rental_advance_step`、`rental_recover`、`rental_worker_is_due` 已处理无卡余额结束、待核、最终舍入及保留，019 迁移应基于这些最终定义增量扩展。
- `apps/api/src/rental/rental.service.ts` 的 `end/endResult` 已有 shutdown/terminate、幂等摘要与重试；`dailyRuntime` 仍只能操作日租。
- `apps/web/src/rental.tsx` 的 `end`、原键查询、确认弹框与 `EndReceipt` 可复用；无卡详情目前显示“后续版本开放”，列表仅给小时单关机按钮。
- `tests/cardless-rental.integration.test.mjs`、`tests/browser.cardless-rental.test.mjs` 是真实 PG 与 V4 浏览器基座；小时、日租测试须回归。

## Tasks & Acceptance

**Execution:**
- [x] `db/migrations/019_cardless_end.sql`：开放无卡用户主动结束，复用已有锁序、幂等、待核恢复与余额边界，保持日租/小时规则。
- [x] `apps/web/src/rental.tsx`：为独立无卡展示确认关机和主动结束，复用原键结果与结束清单，按 V4 明示费用、资源释放和数据保留。
- [x] `tests/cardless-end.integration.test.mjs`：真实 PG 覆盖取消无写入、原键重试、重复关机、关机与续保/余额结束竞争、短额最终舍入、待核恢复、跨账户拒绝、存储保留计数。
- [x] `tests/browser.cardless-end.test.mjs`、`_bmad-output/implementation-artifacts/visual-evidence/story-5-2/`：浏览器实测浅深主题的确认、取消、成功、待核/保留状态并与 V4 同视口对照。

**Acceptance Criteria:**
- Given 无卡实例正在运行，when 学生确认关机，then CPU/内存立即释放、存储数据免费保留，按实际秒数最终结算。
- Given 余额无法保障下一秒，when Worker 确证，then 最后可付边界结束且钱包非负；若账务暂不可核，then 先待核保全并可恢复。
- Given 同键重试或重复关机与 Worker 交错，when 读取最终结果，then 仅一次结算、释放及保留截止。

## Implementation Notes

## Spec Change Log

## Review Triage Log

| 来源与发现 | 判定 | 核实依据与处理 |
| --- | --- | --- |
| blind 1：无卡结束清单把 terminate 写为主动退租 | medium / patch | `EndReceipt` 使用通用原因标签，无卡界面称主动结束；改为按模式显示。 |
| blind 2：异常重试提示无卡 GPU 配额已释放 | medium / patch | `end()` 异常后的查询分支有固定“配额”文案；改为按模式显示。 |
| blind 3：恢复提示仍叫原退租结果 | low / patch | 恢复 effect 的文案保留了旧称谓；改为无卡适用的“原结束”，小时旧验收文案保留。 |
| blind 4：浏览器未点击无卡主动结束 | medium / patch | 浏览器脚本仅点击关机；补详情页 terminate 流程。 |
| blind 5：浏览器未进入无卡详情 | medium / patch | 新增详情按钮未被浏览器执行；与上一项同根因补测。 |
| blind 6：待核对照的 V4 仍是保留态 | medium / patch | 脚本对原型仅执行了结束，之后未切换待核；将原型调成相同状态。 |
| blind 7：截图未自动比对 | low / false | V4 要求同视口同主题代表状态并人工查看；已人工查看确认弹框与保留态，像素一致并非已批准标准；记录人工视觉结论即可。 |
| blind 8：PG 取消测试只读取两次状态 | medium / patch | 无取消动作，断言无法证明取消；由浏览器执行取消并核查审计，PG 测试移除误导性断言。 |
| blind 9：Worker 竞态未进入应续保边界 | medium / patch | `rental_recover` 在富余余额且刚成交时调用；补到期边界的并发断言。 |
| blind 10：整数速率无法证明最终单次舍入 | medium / patch | 当前每秒 2 分为整数；加入分数计费验证。 |
| blind 11：无价格段变化断言 | medium / patch | 现有专项测试未变更价格版本；补跨段结束验证。 |
| blind 12：待核恢复仅有用户关机路径 | medium / patch | Worker 余额结束的待核分支未覆盖；补余额边界故障恢复。 |
| edge 1：待核 V4 状态不匹配 | medium / patch | 与 blind 6 同一事实，保留独立记录并一起修。 |
| edge 2：取消 PG 断言无实际操作 | medium / patch | 与 blind 8 同一事实，保留独立记录并一起修。 |
| gap 1：cardless 浏览器测试不在 CI | medium / patch | `test:browser` 显式列文件且缺新文件；加入命令。 |
| gap 2：详情页主动结束无 UI 断言 | medium / patch | 与 blind 4/5 同一事实，保留独立记录并一起修。 |
| gap 其他 1：小时租标题回归 | high / patch | 既有浏览器测试等待“确认主动退租”；恢复小时模式原文案。 |
| gap 其他 2：小时待核关机入口消失 | high / patch | 既有浏览器测试在待核状态点击该按钮；保持小时原行为，只限制无卡。 |

## Verification

**Commands:**
- `npm.cmd run build`、`npm.cmd run lint`：构建与静态检查通过。
- `node --env-file=<隔离测试环境文件> --test tests/cardless-end.integration.test.mjs`：真实 PostgreSQL 结束与竞态通过。
- `node --env-file=<隔离测试环境文件> --test tests/cardless-rental.integration.test.mjs tests/rental.integration.test.mjs tests/daily-rental.integration.test.mjs`：三模式回归通过。
- `node --env-file=<隔离测试环境文件> --test tests/browser.cardless-end.test.mjs`：真实浏览器流程与 V4 对照通过。
