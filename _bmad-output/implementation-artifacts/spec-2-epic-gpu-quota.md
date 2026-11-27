---
title: 'Epic 2 GPU 配额管理批次'
type: 'feature'
created: '2026-11-27'
status: 'in-review'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '48af189cf85223a6bd576205d27ed92507785430'
context:
  - '_bmad-output/implementation-artifacts/epic-2-context.md'
  - '_bmad-output/implementation-artifacts/sprint-plan.md'
---

<frozen-after-approval reason="用户已明确授权 Epic 2 连续开发和集中验收">

## Intent

**Problem:** 当前只有基础两张 GPU 的市场只读摘要，学生无法独立申请临时增额，管理员无法审批，服务端尚无完整的新增 GPU 配额策略。

**Approach:** 按 Story 2.1、2.2、2.3 依赖顺序完成持久申请、审批及可供未来购买事务调用的配额判定，并在 V4 定稿工作区迁移对应页面。

## Boundaries & Constraints

**Always:** 基础 2 张；待审不占服务器资源或资金；最新批准正整数额替换旧额并立即生效一个 Asia/Shanghai 日历月；锁后 PostgreSQL 时钟为业务时刻；降额保全已有权益，超额时拒绝新增；独立无卡不占 GPU；日租首次购买检查完整已知区间；权限、幂等、审计及事务外发箱齐备。逐 Story 使用真实 PostgreSQL、Node 26 与 V4 同条件截图。

**Never:** 不实现 Epic 3 购买或虚构 Rental 权威占用已集成；不擅自修改 V4 视觉；不将本批次标记 done 或开放租借购买入口。

## I/O & Edge-Case Matrix

| 场景 | 输入/状态 | 预期 | 错误 |
| --- | --- | --- | --- |
| 申请/撤回 | 本人正整数额与理由、待审申请 | 只改变申请状态，无占用及费用 | 越权隐藏对象；重复键同结果；异请求冲突 |
| 批准/驳回 | 管理员原因、与撤回并发 | 唯一决议，批准替换旧额并记录到期 | 重复决议不叠加；败方冲突 |
| 月末 | 1 月 31 日 10:00 Asia/Shanghai | 非闰年 2 月 28 日 10:00 截止，跨年同理 | 截止瞬间失效 |
| GPU 新增 | 已确认权益快照及小时/日租目标 | 小时检查成交点；日租全部已知节点 | 任一点不足整笔拒绝；无卡零 GPU 跳过 |

</frozen-after-approval>

## Code Map

- `apps/api/src/catalog/catalog.service.ts`：市场本人基础配额及已占摘要，扩展同一读取契约。
- `apps/api/src/db/db.service.ts`：pg 事务；`db/migrations/009_catalog_admin_hardening.sql`：受限函数、审计和外发箱范式；新增 010 增量迁移，不授运行角色直写。
- `apps/api/src/auth`、`apps/api/src/common`：会话、CSRF、统一错误；沿用对象权限。
- `apps/web/src/main.tsx`：quota/approvals 预览路由，迁移真实页面；`apps/web/src/components.tsx`、`components.css`、`styles.css`：V4 公共组件及样式。
- `_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console-visual-v4.html`：`quotaPage()`、`approvals()` 与弹窗为正式视觉基准，模拟状态不可作为写入逻辑。
- `tests/catalog-admin.integration.test.mjs`、`tests/browser.catalog.test.mjs`：真实 PostgreSQL 隔离库、受限角色、浏览器截图测试模式。

## Tasks & Acceptance

**执行：**
- [x] `db/migrations/010_quota.sql` 与 `apps/api/src/quota/*`：申请、撤回、审批、时钟、唯一决议、审计与外发箱；限定读取和通知租约增量位于 `011_quota_runtime.sql`，游标、到期状态、有限领取、失败重试与去敏负载修复位于 `012_quota_review_fixes.sql`。
- [x] `apps/api/src/catalog/catalog.service.ts` 及配额策略模块：本人摘要与可事务调用的 GPU 新增检查，明确真实 Rental 接入边界。
- [x] `apps/web/src/*`：复用 V4 组件迁移学生配额和管理员审批页面及操作。
- [x] `tests/*quota*`：真实数据库权限、并发、幂等、月末、超额、日租分段与 HTTP 测试。
- [x] `_bmad-output/implementation-artifacts/story-2-{1,2,3}-acceptance.md` 与 `visual-evidence/story-2-*`：逐 Story 代码、AC、测试、V4 成对截图和独立评审已归档；状态均为 `review`，等待集中人工审核。

**验收标准：**
- Given 学生申请正整数增额，When 待审或撤回，Then 当前配额、服务器容量及钱包不变。
- Given 管理员批准，When 并发重试或学生撤回竞争，Then 只产生一个最终决议，最新批准替代旧额，月截止准确且审计可查。
- Given 已确认旧权益导致超额，When 检查新增 GPU，Then 旧权益不终止且任何新增 GPU 拒绝；独立无卡不计占。
- Given 日租区间跨已知降额节点，When 任一时刻额度不足，Then 整笔拒绝且无副作用。

## Implementation Notes

增量迁移 011、012 承接开发中已应用的测试/本地库；全新库依次应用 010、011、012。受限运行角色无申请和授权全表读取权限，通过限定游标函数读取。通知仅入队并提供受限 worker 领取/确认接口，实际投递属于 Story 8.2。Story 3.2 的 Rental 权威占用与购买同事务集成尚未实现。

## Spec Change Log

## Review Triage Log

首轮独立评审逐项核对（盲审 B、边界 E、验证 V；重复发现仍各留一条）：

- B1 medium：已到期授权仍标“已批准”；`requestView` 仅检查 `replaced_at`，应按截止显示到期。
- B2 medium：配额页持续打开时额度不会在截止刷新；`useEffect` 仅挂载刷新，须在失效边界重取。
- B3 high：通知失败后 `failed` 不被领取，临时失败永久停投；需受控重试。
- B4 medium：`NULL` 领取上限通过 SQL 三值逻辑，`LIMIT NULL` 不限量；直接校验。
- B5 deferred：本批次仅有事务外发箱，无实际通知消费者；Sprint 计划把统一通知送达列于 8.2，当前不能声称投递验收，保留集成边界。
- B6 medium：配额通知领取数据缺失截止/原因；worker 无申请表权限，需限定读取的通知负载。
- B7 high：固定 `LIMIT 100` 且无分页会遮蔽待审及历史；必须可继续读取。
- B8 medium：审批理由被截止时间覆盖，管理员历史也不显示；应可查看原因。
- B9 low：市场摘要未显示到期与基础额度的可新增；接口已有字段，直接呈现。
- B10 high：无效 `endsAt` 日期通过验证并可漏算占用；须拒绝。
- B11 high：未测审批与配额检查同账户竞争；补真实 PostgreSQL 并发验证。
- E1 high：同 B10，无效 `endsAt` 使占用漏算；重复确认。
- E2 high：PostgreSQL 微秒时间经 JavaScript Date 毫秒截断，边界可能提前放行；策略须用数据库原始精度判定或保留微秒契约。
- E3 medium：同 B1，授权到期状态未映射；重复确认。
- E4 high：同 B3，失败通知不会重试；重复确认。
- E5 medium：同 B4，NULL 上限；重复确认。
- E6 high：同 B7，百条截断；重复确认。
- E7 medium：取消审批弹窗后 `reason` 未清，下一申请继承旧理由；打开/取消时清空。
- E8 medium：截图在标题出现后可能尚处加载态；测试需等待数据与记录稳定。
- V1 medium：实际批准授权的月截止没有断言，单独函数测试不足以证明持久写路径；补整合断言。
- V2 high：正数 GPU 只有拒绝测试，策略若全部拒绝仍可绿；补允许的小时/日租案例。
- V3 high：日租未来开始的既有权益节点未测；补重叠超额边界。
- V4 medium：批准后市场 API 与 UI 未断言，增额摘要可回退未被发现；补集成和浏览器测试。

## Design Notes

审批按配额账户、旧授权、申请固定锁序串行；配额判定在调用者事务内锁账户并于锁后捕获时刻。测试可注入已确认权益快照，生产购买接入须待 Story 3.2 复核。

## Verification

Node.js v26.13.1、PostgreSQL 18 隔离测试库：`npm run lint`、`npm run typecheck`、`npm run build` 通过，完整 `npm test` **45/45**，完整 `npm run test:browser` **21/21**。655px 视觉修复后配额浏览器测试 **1/1** 重截成对截图。首轮三层独立评审的问题已修复或列明后续边界；2.2、2.3 的不同上下文针对性复核结果见 `epic-2-independent-review.md`。三 Story 进入 `review`，仅剩集中人工审核，未标 `done`。

**Commands:**
- `node -v`：Node 26。
- `npm test`：项目完整回归，使用真实 PostgreSQL 测试环境。
- `npm run build`：API 与 Web 构建通过。
