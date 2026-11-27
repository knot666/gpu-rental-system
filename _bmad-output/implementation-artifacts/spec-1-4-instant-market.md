---
title: 'Story 1.4 指定服务器的即时资源市场'
type: 'feature'
created: '2026-11-27'
status: 'in-review'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '0e1c6a6f920df4dafbd5b80933c92a39101f7cd2'
context: ['_bmad-output/implementation-artifacts/epic-1-context.md']
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 学生无法依据可信余量、型号、价格、额度和余额比较服务器。

**Approach:** 建立受控种子的持久目录、四维容量与价格只读快照；将 V4 学生市场迁入真实页面，连接 Story 1.3 钱包和基础额度读取。

## Boundaries & Constraints

**Always:** 指定服务器四维总量/已占/可用、GPU 型号、快照时刻和适用价格；GPU 售罄仍展示基础三维及无卡示例价；本人基础 2 张与已占 GPU 只读契约；100 并发 p95 ≤2 秒；V4 同条件截图。

**Never:** 将快照视为成交保证；模拟购买、租借、计费、未来预约、续期、排队或配额增额写入；读屏延期项不得标为通过。

## I/O & Edge-Case Matrix

| 场景 | 输入/状态 | 结果 | 错误 |
| --- | --- | --- | --- |
| 列表/详情 | 登录学生、受控服务器 | 四维、型号、价格、余额、额度、快照 | 无权限拒绝 |
| 售罄 | GPU 可用为零，基础资源有余 | 不可售 GPU，基础余量和无卡参考价仍显示 | 购买禁用 |
| 搜索/刷新 | 无匹配或价格变化 | 空态或新快照，旧价不承诺 | 离线/加载明确提示 |

</frozen-after-approval>

## Code Map

- `apps/api/src/app.module.ts`、`db/db.service.ts`：注册 Catalog 查询，复用事务与 Auth；`db/migrations`：服务器容量、价格版本、受控种子和 runtime 最小权限。
- `apps/web/src/main.tsx`：Workspace 的 `go()` 与余额 chip；正式 `/student/market`，其余未实现入口仍隔离。
- `apps/web/src/components.tsx`：Card、状态、加载/错误/空态；`styles.css` 164—186 的 `.v3-market-*`、`.v3-four`、`.no-gpu` 和 V4 四维色。
- `console-visual-v4.html` 的 `market()`：已审核列表/筛选/详情形态；本地购买行为不用。
- `tests/auth.integration.test.mjs`：真实 PG+HTTP 范式，测试库串行；`tests/browser.auth.test.mjs`：浏览器回归。

## Tasks & Acceptance

**Execution:**
- [ ] `db/migrations/006_catalog.sql` — 最小四维容量、价格版本、约束、受控种子和受限权限，后续管理/分配复用。
- [ ] `apps/api/src/catalog/*`、`app.module.ts` — 服务器列表/详情、本人基础 GPU 额度/占用与钱包摘要只读 API，时间同一快照。
- [ ] `apps/web/src/main.tsx` — V4 学生市场的真实筛选、搜索、刷新、详情及四维可用量；关闭购买入口。
- [ ] `tests/catalog.integration.test.mjs`、浏览器测试 — 售罄、空态、越权、100 并发查询性能。
- [ ] `story-1-4-acceptance.md` 和视觉证据 — 同视口/主题截图、差异、集中评审与结果。

**Acceptance Criteria:**
- Given GPU 售罄但基础资源有余，when 浏览市场，then 四维总量/占用/余量均清楚，GPU 不可售且无卡示例价可见。
- Given 登录学生，when 查看市场，then 显示持久余额、本人基础额度及已占，不能读取他人的钱包。
- Given 目录或价格变化，when 刷新，then 快照时刻及价格更新，旧快照不承诺成交。
- Given 100 并发查询，when 记录耗时，then p95 ≤2 秒。

## Implementation Notes

## Spec Change Log

## Review Triage Log

- 独立集中评审发现详情页头快照误标、无卡示例价缺少重新报价提示、空目录列表与本人摘要不同快照三项。已分别修复并补 PostgreSQL/浏览器回归；同一评审代理在不同上下文聚焦复核三项全部关闭，无剩余阻断。批次人工审核待进行。

## Verification

**Commands:** `npm run lint`; `npm run typecheck`; `npm test`; `npm run test:browser`，真实隔离 PostgreSQL。
