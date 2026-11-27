---
title: 'Story 1.5 管理员维护资源池与价格政策'
type: 'feature'
created: '2026-11-27'
status: 'in-review'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '6b1baf0'
context: ['_bmad-output/implementation-artifacts/epic-1-context.md']
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 受控目录种子尚不能由管理员安全更新四维容量、新售状态、价格与日租上限。

**Approach:** 在 Story 1.4 的目录模型上提供受审计的管理命令，锁服务器父行并维护不可变价格版本、最小站内通知和事务外发箱；V4 资源页接真实 API。

## Boundaries & Constraints

**Always:** 四维非负整数与占用下界、受限运行角色、锁序/幂等键、管理员权限、原因和前后状态审计；新价格版本及生效时刻；运行中小时/无卡受影响用户至少提前 24 小时的站内通知与可重试外发箱；V4 同条件截图。

**Never:** 缩容挤掉已确认权益，停售终止旧单，静默改旧成交价；未来预约、等待队列、续期及租期内扩缩容；购买/计费未实施时不得假装其端到端验证通过。

## I/O & Edge-Case Matrix

| 场景 | 输入/状态 | 结果 | 错误 |
| --- | --- | --- | --- |
| 缩容 | 拟定某维小于已占 | 整笔不变，提示该维 | 422 |
| 停售 | 已有占用 | 未来新售禁用，既有占用保留 | 无权限 403 |
| 调价 | 未来生效版本 | 历史版本不变；受影响活跃目标通知同事务 | 负价拒绝、发送失败可重试 |
| 重试/竞态 | 同键重复，容量并发变动 | 唯一结果、锁后复核 | 异体同键 409 |

</frozen-after-approval>

## Code Map

- `db/migrations/006_catalog.sql`：Story 1.4 server_capacity 与价格版本；新增迁移扩展审计、通知/外发箱、受限写入函数和约束。
- `apps/api/src/catalog/*`、`app.module.ts`：Catalog 查询/管理员命令，复用 Auth 管理员断言、`DbService.transaction` 和幂等契约。
- `apps/web/src/main.tsx`：管理员正式 pool 路由；`components.tsx` 和 `styles.css` 中 V4 表格、弹窗、状态和资源色。
- `console-visual-v4.html` 的 `pool()`：八列表格、新售及 GPU ±1 视觉结构；扩展四维和价格编辑但保持形态。
- `tests/auth.integration.test.mjs`：真实 PostgreSQL 隔离库/权限模式；浏览器测试同 V4 状态。

## Tasks & Acceptance

**Execution:**
- [x] `db/migrations/007_catalog_admin.sql` — 受限容量函数、价格不可变性、通知/外发箱和审计约束；008 追加投递租约与 fencing。
- [x] `apps/api/src/catalog/*`、`app.module.ts` — 原子容量/上下架/价格/上限命令与管理查询、锁序和目标通知。
- [x] `apps/web/src/main.tsx` — V4 管理员资源管理正式页，真实状态、反馈、禁用和确认。
- [x] `tests/catalog-admin.integration.test.mjs`、浏览器测试 — 行锁/竞态、约束、权限、版本、外发箱失败重试。
- [x] `story-1-5-acceptance.md` 与视觉证据 — 明确 3.2/4.1 未实现购买/租借集成依赖及独立评审。

**Acceptance Criteria:**
- Given 已占大于拟定容量，when 缩容，then 整笔拒绝、指出维度、占用与权益不变。
- Given 停售，when 管理员修改，then 既有占用继续，未来新购/恢复的服务端契约拒绝。
- Given 调价，when 配置新生效版本，then 旧版本不可改写；若影响活跃小时/无卡，至少提前 24 小时同事务创建目标通知，失败可重试且不提前变价。
- Given 未授权或重复命令，when 修改，then 服务端拒绝或返回同一结果，不重复审计和通知。

## Implementation Notes

- 目录写入收敛到 `catalog_admin_command`；运行账号仅获必要 SELECT 与受控函数执行权。站内通知向本人可读，独立 worker 角色持有外发箱领取/完成权限。
- 007 与 008 已在共享测试库应用，迁移文本冻结。测试文件各自创建并删除随机隔离 `_test` 数据库，避免更改 1.4 目录种子与截图状态。
- 当前购买和恢复尚未实现；`catalog_lock_for_new_sale` 仅为后续 Allocation 提供同事务父锁和停售守卫，真实交易链待 3.2/4.1 验证。

## Spec Change Log

- 2026-11-27：原实施起点 `6b1baf0` 保留作为 `baseline_commit`；Story 1.4 在并行独立评审后以 `0a75d91` 追加聚焦修复，1.5 最终前置代码包含两次提交。该记录不改变已冻结的 Story 意图或验收条件。

## Review Triage Log

- 2026-11-27，独立针对性评审发现六项：不同幂等键旧快照并发丢更新、价格弹窗在 800px 视口裁切、运行角色可全表读取私有通知等数据且函数身份参数可伪造、价格审计缺旧版本、失败通知重排缺原因/审计/幂等、通知提交边界可能不足 24 小时。009 增量迁移与 API/UI 修复前五项的可执行路径；调价在锁后及通知写入后复核 24 小时加 5 分钟余量，并记载显式长事务的剩余边界。
- 独立不同上下文 Agent 聚焦只读复核：六项均有对应处理，未发现 Story 1.5 入 `review` 的阻断。共享运行凭据持有者仍可在数据库函数参数中冒充终端用户；当前 HTTP 经会话、管理员及本人检查，复核未发现普通请求可自行传入身份或执行任意 SQL。评审裁定为已披露的架构风险，后续若要求数据库凭据被滥用时仍隔离身份，须设计分离角色/连接。

## Verification

**Commands:** `npm run lint`; `npm run typecheck`; `npm test`; `npm run test:browser`，真实隔离 PostgreSQL。

专项隔离 PostgreSQL 集成 6/6、Chrome 浏览器 2/2；最终共享测试库全量 PostgreSQL 40/40、浏览器 20/20，详见 `story-1-5-acceptance.md`。独立针对性评审及聚焦复核已通过，进入 `review`，人工审核待完成。
