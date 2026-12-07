---
title: 'Story 9.2 管理员发放余额与全量对账'
type: feature
created: '2026-12-07'
status: in-progress
route: dispatch
story_key: 9-2-管理员发放余额与全量对账
baseline_commit: 780584f00eda66ff667825c4ed5d95d50b0fbab2
review_loop_iteration: 0
context:
  - E:/SE/.gridline-local/story-9-2-dev/AGENTS.md
  - E:/SE/.gridline-local/story-9-2-dev/_bmad-output/implementation-artifacts/epic-9-context.md
---

<frozen-after-approval reason="父任务已明确授权完整 Story 9.2 范围与实施">

## Intent

管理员复用既有模拟余额发放路径，核对资金、权益、资源和恢复状态。每次对账保存真实证据，差异冻结受影响新售并保护已有权益。纠正以追加关联交易或经验证的快照修复审计完成。数据库故障期间保存独立持久审计，并在恢复后幂等导入。

## Boundaries & Constraints

使用迁移 029，兼容已有历史数据与 Story 9.1。保持四组件架构、受限数据库角色、固定 search_path、整数最小货币单位及不可改写账本。发放保持唯一 WalletService.post 写路径。查询对账在一致 MVCC 快照中完成。冻结与购买在幂等键之后、业务行锁之前使用一致顺序的事务 advisory gate，支持相同成功请求重放。运行态继续保留已确认资源和权益，不能依据坏计数结束或清理。

对账包含双分录零和、审计/幂等/序列链、钱包余额和冻结、订单预留、日块及收入/退款、容量基线/分配、GPU 配额占用、实例存储持有者、镜像用量/期间/扣费。历史已恢复及已清理实例按当前持有者核对。额度上限降低后，合法存量权益仍保留。

修复完整账本可推导的派生快照须记录前后值、操作者、原因、请求关联。权威历史损坏保留告警，使用经验证备份恢复。财务补偿关联原交易并写相反双分录，同一原交易最多冲正一次，订单原始毛额及补偿净额分别展示。

真实加密备份使用 AES-256-GCM、随机 nonce、完整性认证及 pg_dump/pg_restore，密钥和凭据不进入日志、清单和代码。恢复演练在新建随机 `_test` 数据库完成，验证完整性、业务摘要与恢复后对账。API 延迟、Worker 心跳和实际任务滞后均需可见告警。月度 99.9% 为持续运行目标。

## I/O & Edge-Case Matrix

| 场景 | 输入与状态 | 预期结果 |
| --- | --- | --- |
| 既有发放 | 相同键与相同/不同参数 | 只入账一次或返回幂等冲突，审计含操作者和原因 |
| 干净全量核对 | 多模式、镜像、结束、恢复、清理历史 | 零差异，记录检查时间、规则和结果 |
| 快照损坏 | 钱包、冻结、容量、配额、镜像派生值错误 | 指出对象及预期/实际值，暂停受影响新售 |
| 权威记录损坏 | 单边分录、缺日块、错误收入、遗漏退款 | 告警持续，不能误判修复或改写历史 |
| 并发冻结 | 新购买、恢复或镜像保存与核对并发 | 全序决定先后，冻结后无新售，成功旧键可重放 |
| 权益保护 | 冻结时 Worker 到期/余额不足/清理 | 保留已确认权益、资源和数据，记录可重试故障 |
| 补偿 | 原扣费/发放及重复请求 | 追加关联反向交易、双分录、审计和幂等结果，净额一致 |
| 恢复 | 重启 Worker、导入故障审计 | 再次对账，故障事件按 UUID 去重，租约可重领 |
| 父子约束 | 父/子记录 INSERT UPDATE DELETE | 提交时验证完整聚合，历史不可改写检查仍生效 |
| 加密演练 | 真实 dump、正确/错误密钥、截断/篡改文件 | 认证成功后恢复新库并对账，认证失败不导入 |
| 运行健康 | 心跳过期、实际待办滞后、慢 API、数据库断连 | 阈值告警、关联请求、独立持久事件，恢复后导入 |
| 管理界面 | 学生/管理员、浅深色及两尺寸 | 学生拒绝管理接口，管理员查看证据并执行有原因的命令 |

</frozen-after-approval>

## Code Map

- `db/migrations/003_wallet.sql`、`005_*`、`024_image_billing.sql` 定义账本、序列及最新校验逻辑。
- `db/migrations/013_*` 至 `026_*` 定义租借、日块、恢复、清理、镜像和监测。
- `db/migrations/028_billing_read.sql` 提供学生本人账单投影。
- `apps/api/src/wallet/wallet.service.ts` 提供既有唯一发放/冲正路径。
- `apps/api/src/worker/` 与 `scripts/*-worker.mjs` 提供可重领单轮 Worker。
- `apps/web/src/wallet.tsx` 及 V4 `console-visual-v4.html` 的 ledger 页面提供管理员界面基准。
- `tests/billing.integration.test.mjs` 提供随机隔离 PG18 数据库与受限 API fixture。

## Tasks & Acceptance

- [ ] 迁移 029 实现一致快照全量对账、运行记录、差异证据、冻结、审计及父子 I/U/D 约束。
- [ ] 在购买、恢复、镜像和自动结算/清理实际路径落实冻结并发与权益保护。
- [ ] 复用发放写路径，实现可追溯补偿、派生快照恢复及账单净额。
- [ ] 管理员 API 和继承 V4 的管理页面显示核对、冻结、修复及健康证据。
- [ ] 独立持久故障审计、恢复导入、Worker 心跳/滞后、API 延迟告警。
- [ ] 真实加密备份恢复命令及隔离恢复验证。
- [ ] 隔离 PG18 全矩阵、真实 Chrome/V4 四组截图、构建与回归验证。
- [ ] 保存实际验证输出，交独立 Agent 复核，完成前保持 in-progress。

## Implementation Notes

- 父任务授权由当前开发 Agent 直接实施，独立验收由另一上下文负责。
- 9.1 验收和测试隔离补丁已移植，分别为 d41b101 和 780584f。
- 全部数据库测试使用 55435 的随机 `_test` 数据库。演示库 55432 保留供用户操作。

## Spec Change Log

## Review Triage Log

## Verification

- `npm run build`、`npm run lint`、`npm run typecheck`。
- 新对账集成测试及已有钱包、账单、日租、恢复、镜像、监测定向回归。
- 实际 `pg_dump` 加密和 `pg_restore` 新库恢复，比较摘要及全量核对。
- Chrome 同视口浅深色 1280×800、655×800，保存正式管理页面与 V4 对照。
