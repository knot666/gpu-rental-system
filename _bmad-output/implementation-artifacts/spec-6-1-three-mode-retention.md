---
title: 'Story 6.1 三模式结束后的保留权益'
type: 'feature'
created: '2026-12-02'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '234e08a51cee5325e3874a6bd1f926ba595c80a0'
context:
  - '_bmad-output/implementation-artifacts/epic-6-context.md'
  - '_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console-visual-v4.html'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 三模式保留尚无统一验收，列表也未明确原服务器与截止时区。

**Approach:** 验证三模式真实结束事务，补齐列表/详情展示，归档 V4 与独立验收证据。

## Boundaries & Constraints

**Always:** 只在计算租借真正结束时，从有效结束时刻免费保留 15×86400 秒；日租运行态切换不启动倒计时。GPU/CPU/内存及 GPU 配额同事务释放；原服务器存储继续占容量且不收费，提交后计数自洽。待核保全占用，恢复后按原边界定截止。UTC 为服务端权威，界面标 Asia/Shanghai 并显示到秒；仅本人可查。

**Never:** 不做 6.2 恢复购买和 6.3 提醒/删除/清理；不释放保留存储，不以关机、切态或任务时间代替有效结束时刻；不改计费/退款。

## I/O & Edge-Case Matrix

| 场景 | 输入或状态 | 预期结果 | 失败处理 |
| --- | --- | --- | --- |
| 小时/日租/无卡真实结束 | 主动、到期或余额边界 | `(ended, stopped, retained)`；仅存储占用，截止=有效结束+15 天 | 同键重试不延长截止或重复释放 |
| 日租中途关机/无卡切换 | 日租仍有效 | 不生成保留截止，四维和配额仍占用 | 状态冲突按原规则拒绝 |
| 账务待核 | 结束请求已受理但未核账 | 仍占计算资源与存储，未开始保留 | 恢复后按受理/保障边界定截止 |
| 跨账户读取 | 非属主请求实例或截止 | 不泄露实例、原服务器、存储或截止 | 403/404 且无状态改动 |

</frozen-after-approval>

## Code Map

- `db/migrations/013_rental_purchase.sql`：活跃分配计计算量，所有分配计存储；延迟容量约束可复用。
- `db/migrations/017_daily_rental_end.sql`、`018_cardless_purchase.sql`、`019_cardless_end.sql`：三模式结束/恢复函数现已写保留态；仅修复实测缺口。
- `018_cardless_purchase.sql:rental_read`、`apps/api/src/rental/rental.service.ts`：已有属主过滤、服务器和截止字段。
- `apps/web/src/rental.tsx:fmt/EndReceipt/RentalsPage`：沿用 V4 结构，补原服务器和秒级时区说明。
- 三模式现有集成及浏览器测试供回归。

## Tasks & Acceptance

**Execution:**
- [x] `tests/retention.integration.test.mjs`：真实 PG 覆盖三模式结束、最终事务容量/存储计数、日租切状态、待核恢复、跨账户读取和同键重复；若发现业务缺口，仅以独立迁移修正。
- [x] `apps/web/src/rental.tsx`：列表与详情显示原服务器、Asia/Shanghai 秒级截止及免费保留状态；待核与日租未结束状态不得误报。
- [x] `tests/browser.retention.test.mjs` 与 `_bmad-output/implementation-artifacts/visual-evidence/story-6-1/`：验证列表/详情的三模式保留、原服务器、时区和同视口浅深 V4 对照，记录实际差异。
- [x] `decision-log.md`：仅记录有证据的真实决策，注明人工对 AI 建议的接受、修改或否决及其理由，不凑数。
- [x] `_bmad-output/implementation-artifacts/story-6-1-acceptance.md`：保存独立验收、测试、V4 差异及 PPT 十项产物现状；未完成项如实标注。

**Acceptance Criteria:**
- Given 任一模式计算租借真正结束，when 同事务提交，then 计算资源和 GPU 配额释放、原实例存储继续占用且免费，截止精确等于有效结束时刻后 15×86400 秒。
- Given 日租只是关机或切无卡，when 学生查看实例，then 原权益仍在且没有保留截止。
- Given 保留实例的属主打开列表或详情，when 查看截止，then 能看到原服务器和 Asia/Shanghai 精确到秒的时刻；非属主无法获取该数据。

## Implementation Notes

## Spec Change Log

## Review Triage Log

2026-12-02 三层审查（Blind Hunter 12 项、Edge Case Hunter 0 项、Verification Gap 2 项），逐项裁定：

| 来源/发现 | 裁定与核实依据 | 处理 |
| --- | --- | --- |
| Blind 1：规格 `in-review` 与自测称未独立验收 | false：`in-review` 表示进入审查，并非 `done`；自测声明未通过独立验收与之相容。 | 驳回 |
| Blind 2：规格 Verification 写三模式回归“通过”，小时套件实为 21/27 | medium：规格中的命令后写了通过，而自测有六项失败。 | 修正规格的执行事实，复验失败项 |
| Blind 3：勾选独立验收任务过早 | medium：自测文件明言不是独立验收。 | 已恢复未完成；独立验收后再勾选 |
| Blind 4：新测试只跑主动结束 | false：矩阵允许各路径由至少一个通过的测试覆盖；既有 `daily-rental.integration.test.mjs` Worker 到期、`rental.integration.test.mjs` 小时短余额、`cardless-end.integration.test.mjs` 无卡短余额覆盖其他结束边界。 | 复验既有用例后确认 |
| Blind 5：待核只测无卡 | false：矩阵为账务待核通用行为；既有 `rental.integration.test.mjs` 覆盖小时待核与恢复。日租预扣后结束路径由既有日租结束用例验证。 | 无新增模式组合要求 |
| Blind 6：新测试未覆盖失败事务回滚 | false：矩阵要求提交后原子释放和待核保全；新测试检查提交后完整计数、待核保持，旧日租测试覆盖余额失败原子。 | 无需为此新添回滚注入 |
| Blind 7：未验证保留存储免费 | medium：新测试仅核查存储占用，未证明保留期间不产生钱包扣款。 | 补钱包/账本断言 |
| Blind 8：未核查学生 GPU 配额 | medium：只核查服务器占用不能证明个人配额释放；日租切态也需保持。 | 补个人配额断言 |
| Blind 9：只在 s03 测容量，旧小时套件四项失败 | false：流程复测小时套件以 `--test-skip-pattern=SIGTERM` 排除两项 Windows 信号断言后，全部 25/25 通过，包括跨机竞争、容量与配额交错；开发自测的四项失败未复现。 | 驳回，保留原始失败记录 |
| Blind 10：跨账户只在结束前核查 | medium：保留态新增服务器与截止展示，结束前的拒绝不能证明结束后仍拒绝。 | 补结束后 API 断言 |
| Blind 11：上海时区浏览器只核查时间形状 | medium：错误转换仍可能通过当前断言。 | 在非上海浏览器时区核对 API UTC 时间的上海秒级格式 |
| Blind 12：截图未做比较 | false：自测记录已逐组记录 16 张 V4 对照的布局与数据差异，像素相等并非已审批要求。 | 交独立验收再观察 |
| Gap 1：新增浏览器测试未进入 CI | medium：`package.json` 的 `test:browser` 显式列文件，漏列本测试，CI 调用该脚本。 | 加入脚本 |
| Gap 2：浏览器断言未核对服务器和截止值 | medium：只断言标签和正则，错值可漏检，收据未断言。 | 补逐模式 API 实值比对及收据断言 |

复核结果：Gap 1/2 及 Blind 7/8/10/11 已补断言并通过；流程复测构建、Lint、保留 PG 3/3、浏览器 1/1、日租 11/11、无卡 6/6，小时排除 Windows 两项 SIGTERM 后 25/25。独立验收 Agent 在隔离克隆重复上述验证并逐张检查 16 张截图，Story 6.1 核心 AC 判 PASS；未过滤小时套件 21/27 和视觉长费用文本为保留项，详情见验收记录。按用户预先授权的代理审核规则，状态记 `done`。

## Verification

**Commands:**
- `npm.cmd run build`、`npm.cmd run lint`：通过。
- `node --env-file=<隔离环境> --test tests/retention.integration.test.mjs`：真实 PG 全场景通过。
- `node --env-file=<隔离环境> --test tests/browser.retention.test.mjs`：浏览器与 V4 对照通过。
- `node --env-file=<隔离环境> --test tests/rental.integration.test.mjs tests/daily-rental.integration.test.mjs tests/cardless-end.integration.test.mjs`：日租 11/11、无卡结束 6/6；小时开发自测 21/27，流程复测以 `--test-skip-pattern=SIGTERM` 排除两项 Windows 信号断言后 25/25 全通过（原四项容量/并发失败未复现）。完整无过滤小时套件仍未证明在 Windows 全通过。
