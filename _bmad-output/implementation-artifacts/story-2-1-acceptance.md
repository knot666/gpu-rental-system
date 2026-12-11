# Story 2.1 学生查看额度并申请或撤回增额

状态：`done`。2026-12-01，验收 Agent 按用户授权完成单项复核。后续组员确认的集中复验见 [人工验收汇总](manual-acceptance-2026-12-11.md)。
独立验收 Agent 实测：隔离 PostgreSQL 18.7 配额专项 5/5，Chrome 1/1。覆盖申请和撤回、权限、幂等、超百条历史分页，以及待审不改变占用或费用和到期更新。

## 实施与验收

- `db/migrations/010_quota.sql`、`011_quota_runtime.sql` 和增量修复 `012_quota_review_fixes.sql` 增加账户、申请、授权、幂等、审计、外发箱和受限游标读取；`apps/api/src/quota/quota.service.ts` 和控制器提供本人额度、完整分页历史、详情、申请与撤回。到期状态由数据库快照时刻计算。运行账号不直接写配额表。
- `apps/api/src/catalog/catalog.service.ts` 的市场本人摘要增加有效增额、总额、可新增和失效时刻。`apps/web/src/quota.tsx` 迁移 V4 的统计、提示、申请表、记录和撤回弹窗，遍历历史页，到期自动重取；弹窗重新打开时清空旧理由。市场展示有效增额、可新增和截止，并在到期重取。
- Given 正整数及非空理由，When 学生申请并撤回，Then 申请状态持久改变，而额度、服务器占用及钱包流水不变；重复同键返回同结果，异请求同键冲突，他人对象隐藏为 404。HTTP CSRF、角色和输入验证沿既有防护。
- 真实 PostgreSQL：`tests/quota.integration.test.mjs` 5/5 通过，含超百条历史游标与到期状态；浏览器：`tests/browser.quota.test.mjs` 1/1 通过，含真实数据加载后截图、弹窗状态、超百条历史、到期更新和批准后市场 API/UI。

## V4 证据

同视口、浅/深主题：`visual-evidence/story-2-1/react-light-1280.png` 与 `v4-light-1280.png`、`react-dark-1280.png` 与 `v4-dark-1280.png`；655px：`react-light-655.png` 与 `v4-light-655.png`。正式申请弹窗：`react-apply-modal-655.png`。

差异：V4 固定 +2、已占 1 和两条历史；正式测试账号初始 +0、已占 0、无历史，这是后端真实状态。正式页沿用 V4 的布局、统计卡、表格和弹窗；页眉来源标识、账号与余额由正式会话填写。空态是没有伪造历史时的实际状态。

## 风险与待审

独立于购买链，无服务器或钱包写入。当前 `student_gpu_usage` 是市场阶段只读派生夹具；真实 Rental 权威占用待 Story 3.2 接入。批次代码评审发现的到期状态、超百条历史、审批理由展示等问题已修复并复测，详见 `epic-2-independent-review.md`；人工视觉确认待执行。
