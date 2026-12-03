---
title: 'Story 6.2 原服务器即时新购并恢复'
type: 'feature'
created: '2026-12-02'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '24ebf9dc6efda6a26bdf83d3a94ac4605e36d558'
context:
  - '_bmad-output/implementation-artifacts/epic-6-context.md'
  - '_bmad-output/implementation-artifacts/spec-6-1-three-mode-retention.md'
  - '_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console-visual-v4.html'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 保留实例目前只能查看截止，不能在原服务器重新购买资源接续数据与环境。

**Approach:** 从保留实例进入锁定原服务器的既有选配流程；按当前条件成立新订单，并在同一事务中激活原实例。

## Boundaries & Constraints

**Always:** 仅本人、`retained` 且数据库最终 `effective_at < retained_until` 可恢复；重新选小时、日租或无卡模式及完整规格，复核停售、四维容量、全租期配额、现价、余额和模板。旧订单永久 `ended`、旧价与旧优先权不继承；新订单关联同一实例并重新计费。原存储仅计占一次，新增存储只占差额；新存储规格低于保留量时明确拒绝以保护数据。失败、超时重试与并发冲突不改原截止、数据、占用或钱包；同键同请求返回唯一结果，不同请求拒绝。成功/失败均可解释，截止时区为 Asia/Shanghai 秒级。

**Never:** 不做跨服务器迁移、旧单续期、未来预约、恢复时换环境来源、6.3 删除/通知/到期清理或个人镜像；不在页面快照时预占资源，不用客户端时间决定截止。

## I/O & Edge-Case Matrix

| 场景 | 输入/状态 | 预期 | 失败处理 |
| --- | --- | --- | --- |
| 三模式恢复 | 截止前本人确认，原机可售且条件足额 | 原实例 `active_data`，新 Rental 按所选模式成立；旧单 ended；存储计占一次 | 同键重试同结果，不双扣 |
| 存储变更 | 新规格等于/大于保留量 | 仅增量占容量，历史规格仍可追溯 | 低于保留量或增量不足整笔拒绝 |
| 截止竞态 | 最后一秒、锁等待跨截止、双恢复 | 锁后单次数据库时刻判定；最多一次成功 | 截止及之后/已恢复拒绝，原截止不延长 |
| 条件变化 | 停售、任一容量/配额/余额/价格变化 | 按提交时规则复核 | 具体错误，零部分占用/扣费 |
| 权限与结果未知 | 他人请求、响应丢失后原键查询 | 仅属主可见唯一结果 | 403/404；异请求同键冲突 |

</frozen-after-approval>

## Code Map

- `db/migrations/013_rental_purchase.sql:rental_instances/rental_allocations/rental_verify_capacity`：实例与订单分离；活跃分配计计算量，全部历史分配目前计存储，恢复需转为单一存储持有者。
- `db/migrations/018_cardless_purchase.sql:rental_purchase/rental_read`：最新三模式原子购买、幂等、锁序、价格及钱包逻辑；新增迁移复用同一核心，不复制规则。
- `db/migrations/015_daily_rental_purchase.sql:rental_verify_day_order`：历史分配规格须保留，不得清零旧 `storage_gib`。
- `apps/api/src/rental/rental.service.ts`、`rental.controller.ts`：接入恢复命令、错误映射和原键结果查询，保留普通购买入口。
- `apps/web/src/rental.tsx`、`main.tsx`：复用选配/确认/结果不明查询；V4 保留实例的恢复入口和原机锁定。
- `tests/retention.integration.test.mjs`、`tests/browser.retention.test.mjs`：可复用真实 PG、Vite、Chrome 与 V4 截图夹具。

## Tasks & Acceptance

**Execution:**
- [x] `db/migrations/020_instance_restore.sql`：新增安全的存储持有归属、延迟容量核对与共享购买恢复事务；保留历史订单规格，并保护固定锁序、截止、幂等、钱包。
- [x] `apps/api/src/rental/rental.service.ts`、`rental.controller.ts`：属主恢复、报价及结果查询 API；错误给出停售/容量/配额/余额/过期原因。
- [x] `apps/web/src/rental.tsx`、`main.tsx`：保留实例恢复入口、原机锁定选配、确认与未知结果查询；沿用 V4 视觉。
- [x] `tests/restore.integration.test.mjs`：真实 PG 测三模式、存储差额、个人配额/账本、截止/锁等待/并发、停售、容量、余额、越权和幂等；既有三模式回归。
- [x] `tests/browser.restore.test.mjs`、`package.json`、`_bmad-output/implementation-artifacts/visual-evidence/story-6-2/`：浏览器流程与浅深同视口 V4 截图，并纳入常规测试。
- [x] `_bmad-output/implementation-artifacts/story-6-2-acceptance.md`：记录独立验收、测试命令、V4 差异与 PPT 十项产物当前缺项；`decision-log.md` 只追加有证据的新人工决策。

**Acceptance Criteria:**
- Given 截止前的保留实例，when 本人按当前条件购买，then 原实例及环境数据转活跃、新订单产生、旧订单不变且四维占用与账务自洽。
- Given 截止或任何校验失败，when 请求恢复，then 保留状态、截止、原实例和钱包均不变，页面给出可操作的原因。
- Given 并发或结果未知，when 重试/查询，then 最多一个新订单和一次有效扣费，其他请求不能取得他人结果。

## Implementation Notes

## Spec Change Log

## Review Triage Log

2026-12-03 三层独立审查（Blind 10、Edge 2、Verification Gap 1）逐项裁定：

| 来源/发现 | 裁定与证据 | 处理 |
| --- | --- | --- |
| Blind 1：旧订单从实例列表消失 | medium：`currentRentals` 以实例 ID 去重，新订单占先，旧订单详情不可从页面进入，违背历史费用可查。 | 修复显示旧订单入口并区分历史权益 |
| Blind 2：旧订单读取当前数据态 | medium：`rental_read` 联接实例当前状态，恢复后旧 `ended` 订单呈 `active_data` 且截止为空；历史展示会误导。 | 旧订单以历史订单状态和原截止展示，另说明当前实例已恢复 |
| Blind 3：环境名称写死 Ubuntu | medium：页面硬编码名称，恢复报价只保证原模板版本；其他模板会被错标。 | 显示原环境的真实名称或中性来源说明 |
| Blind 4：预填失败未处理 | medium：预填租借请求无 `catch`，失败时保留默认值且无原因。 | 提示读取失败并提供重试 |
| Blind 5：预填依赖只含 100 单的列表 | medium：`rental_read` 限 100；旧实例可能不在列表。此上限原已存在，但新增恢复页直接依赖它。 | 恢复 URL 携带已有旧 Rental ID，并用现成的属主详情 API 定点读取；历史列表分页另列后续工作 |
| Blind 6：存储低于原值时提示消失 | medium：报价拒绝导致 `quote` 为空，最低原存储量提示依赖 `quote`。 | 从已读保留实例显示原存储量，不依赖有效报价 |
| Blind 7：URL 主机与实例主机不一致 | low：报价依据实例主机，但页面 `serverId` 来自 URL，可能进入永久不匹配状态。 | 直接校验/纠正路由主机 |
| Blind 8：浏览器未走错误和未知结果分支 | medium：新 UI 分支有实际用户路径，现有浏览器仅测成功小时。 | 补至少过期/报价变化与未知结果的浏览器断言 |
| Blind 9：不同键并发未测 | medium：现有并发只用同键，不证明双不同键仅一笔成功。 | 补真实 PG 并发测试 |
| Blind 10：旧订单账务未断言不变 | medium：恢复前后只看新单流水，旧单金额、预留与流水尚无回归证据。 | 补旧单账务快照比较 |
| Gap 1：旧订单不可达 | medium：和 Blind 1 同一去重路径，浏览器只查 DB 行数而未查页面可达。 | 与 Blind 1 同修，补浏览器断言 |
| Edge 1：旧订单从实例页消失 | medium：和 Blind 1 同一根因，实例页去重隐藏历史记录。 | 与 Blind 1 同修 |
| Edge 2：预填失败无错误 | medium：和 Blind 4 同一未捕获请求根因。 | 与 Blind 4 同修 |

上述问题由本 Story 的展示/验证路径引入或暴露，均需在本轮修复。列表超过 100 条的通用分页仍见 Sprint 1 回顾待办，但恢复页必须能定点读到目标实例。

路由：上述 13 条均为 `patch`，共用根因按表内标注合并处理；修复只涉及现有详情读取、展示条件、错误处理及测试断言，不需修改冻结意图或新增购买业务规则。

## Design Notes

存储规格代表已为实例保留的容量，尚无实际已用字节量；允许小于保留量会无法证明原数据仍安全。因此本 Story 只允许持平或增加。历史 `rental_allocations.storage_gib` 不变，另用持有标记/实例键转移当前计占权；延迟约束保证每实例最多一位持有者。后续 6.3 清理将只释放该持有者，不触及个人镜像。

## Verification

2026-12-03：独立验收 Agent 对候选提交 `6033b8a` 复核后给出 PASS；详见 `story-6-2-acceptance.md`。用户已预先授权以验收 Agent 的通过作为本 Story 审核依据。

**Commands:**
- `npm.cmd run build`、`npm.cmd run lint`：通过。
- `node --env-file=<隔离环境> --test tests/restore.integration.test.mjs tests/browser.restore.test.mjs`：新矩阵全部通过。
- `node --env-file=<隔离环境> --test tests/retention.integration.test.mjs tests/daily-rental.integration.test.mjs tests/cardless-end.integration.test.mjs`：前置三模式通过；小时回归单独记录 Windows SIGTERM 平台断言。
