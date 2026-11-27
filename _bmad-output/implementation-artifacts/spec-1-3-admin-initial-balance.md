---
title: 'Story 1.3 管理员发放初始模拟余额'
type: 'feature'
created: '2026-11-27'
status: 'in-review'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: 'd0adeb3eaa075903a61fa0c8d06cf4196596b061'
context: ['_bmad-output/implementation-artifacts/epic-1-context.md']
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 学生尚无可用模拟余额，管理员无法可追溯地发放；后续购买缺乏可靠的钱包基座。

**Approach:** 建立最小 Wallet、不可改写双分录、幂等发放、审计与本人只读 API，在 V4 工作区显示真实余额和发放操作。

## Boundaries & Constraints

**Always:** 正整数最小单位、零和交易及钱包快照同事务；锁序、服务端角色/对象授权、原因和操作者审计；冲正追加反向交易；真实 PostgreSQL 约束测试。

**Never:** 真实支付、透支、直接修改已过账分录、购买与扣费伪入口；读屏实际验收仍未执行。

## I/O & Edge-Case Matrix

| 场景 | 输入 | 结果 | 错误 |
| --- | --- | --- | --- |
| 发放 | 管理员、学生、正数金额、原因、幂等键 | 钱包增加，双分录零和，学生本人可见 | 不存在用户、金额非法均拒绝 |
| 重试 | 同键同体/不同体 | 原结果/冲突 | 不重复入账 |
| 越权 | 学生写、跨人读 | 无写入/无数据 | 403 |
| 故障 | 分录或审计失败 | 整笔回滚 | 无孤立钱包变动 |

</frozen-after-approval>

## Code Map

- `apps/api/src/app.module.ts`：注册 Wallet 控制器/服务；复用 `auth/auth.service.ts` 的管理员及本人断言、全局 Session/CSRF guard。
- `apps/api/src/db/db.service.ts`：事务 PoolClient；`db/migrations/001_auth.sql`、`002_auth_runtime.sql`：递增迁移与 runtime 最小权限范式。
- `apps/web/src/main.tsx`：Workspace 路由、余额 chip/学生首页；`components.tsx` 与 `styles.css`：V4 公共组件和既有账本/弹窗样式。
- `tests/auth.integration.test.mjs`：真实 PG 隔离库、HTTP+CSRF 测试基座；避免并行 TRUNCATE。

## Tasks & Acceptance

**Execution:**
- [x] `db/migrations/003_wallet.sql` — 钱包/双分录/幂等/审计、延迟零和与快照核对、不可变触发器和受限角色权限。
- [x] `apps/api/src/wallet/*`、`app.module.ts` — 发放、本人余额、管理员可审计发放记录及统一错误。
- [x] `apps/web/src/main.tsx` — V4 的余额及管理员发放/流水真实页，复用组件；不暴露支付。
- [x] `tests/wallet.integration.test.mjs`、浏览器测试 — 回滚、精度、权限、并发同键/异键与实际操作。
- [x] `story-1-3-acceptance.md` 与视觉证据 — 记录 AC、截图、命令和独立针对性评审。

**Acceptance Criteria:**
- Given 授权管理员和有效金额/原因，when 发放，then 钱包可用余额、零和分录、审计同事务提交，本人可查。
- Given 同键重试或不同请求，when 发放，then 原结果或 409，绝无双发。
- Given 非授权者或失败事务，when 发放，then 无余额和账本副作用。
- Given 已过账分录，when 更新或删除，then 数据库拒绝；冲正必须追加交易。

## Implementation Notes

- 金额 API 使用整数字符串最小单位，发放/冲正写入幂等表、钱包、双分录与审计单事务；前端 100 最小单位显示为 1.00 币。
- 管理员接口：`POST /api/v1/admin/wallet/grants`，`POST /api/v1/admin/wallet/reversals`，`GET /api/v1/admin/wallet/records`，`GET /api/v1/admin/wallet/recipients`；本人只读 `GET /api/v1/wallet/me`、`GET /api/v1/wallet/me/records`。参见 `story-1-3-acceptance.md`。

## Spec Change Log

## Review Triage Log

2026-11-27 独立上下文三视角评审（blind、edge、verification-gap），逐项核实并一次集中修复：

| 发现 | 判定与证据 | 处理 |
| --- | --- | --- |
| 学生资格检查与禁用/撤角色竞争 | high；原查询不锁账号和角色 | `wallet_lock_student` 加共享锁并实测等待后拒绝 |
| 审计字段与交易不一致 | high；原延迟触发器只检查审计存在 | 004 核对字段、增量与冲正关联；005 核对完整余额链 |
| 冲正关联可引用异人/异金额 | high；原数据库未守护该关联 | 004 延迟约束及真实 PG 反例 |
| 失败操作无持久审计 | medium；回滚及数据库不可用时不能用原事务持久保存失败 | 记录技术债务；已提交操作的审计受数据库约束 |
| 本人流水超过 100 条 | medium；固定 LIMIT 100 | 50 条稳定游标分页及跨页测试 |
| 管理员流水超过 100 条 | medium；固定 LIMIT 100 | 同上，页面加载更多 |
| 收款人超过 500 人 | medium；原下拉限前 500 | 邮箱搜索、真实库第 501 人测试 |
| 学生余额跨会话变化后陈旧 | medium；原只在登录及手动刷新读 | 进入余额页及窗口获焦刷新 |
| 顶栏余额失败仍显示读取中 | medium；原错误状态混同加载 | 独立错误提示及重试 |
| 流水失败仍显示读取中 | medium；原 `records=null` 未结束加载 | 错误态与重试按钮 |
| 收款人加载失败无重试 | medium；原弹框空列表 | 搜索/重试入口 |
| 管理流水“已核对” | high；尚未执行 9.2 对账 | 改“已记账” |
| 操作者 ID 仅 title 中完整 | low；键盘难以取得 | 可见完整值与复制 |
| 学生首页过时文案 | low；余额/流水已接入 | 更正文案 |
| 学生流水缺验收断言 | medium；仅余额断言不足 | API/浏览器覆盖归属、符号、原因 |
| 管理流水字段缺断言 | medium；原只断言 ID | API/浏览器覆盖目标、操作者、金额、原因和前后值 |
| 管理员冲正显示为正数 | high；原取交易正金额 | 使用钱包分录负额并断言 |
| edge 的学生资格、双侧分页、500 人和两类失败态六项 | carried；与上述相同位置和结果 | 聚焦复核六项均关闭 |
| 审计前后余额成对伪造 | high；实际 0→1 可伪写 100→101 | 005 单调序号和历史链回填，独立 PG 反例被拒绝 |
| 大量学生夹具后的浏览器发放 | high；默认前 50 找不到目标 | 邮箱搜索；独立 PG→Chrome 顺序复测 2/2 |

聚焦独立复核：审计伪造事务在真实 PostgreSQL 延迟约束被拒；001—004 旧库两笔交易经 005 回填并重复迁移无改写；>500 学生后浏览器发放 2/2 通过。剩余阻断无，不再做无边界评审。

## Verification

**Commands:** `npm run lint`; `npm run typecheck`; `npm test`; `npm run test:browser`，均使用真实隔离 PostgreSQL 和浏览器。

2026-11-27：隔离 PostgreSQL 18.1 `gridline_test`，`npm test` 27/27；Chrome `npm run test:browser` 14/14；lint/typecheck/build 通过。浅深主题、1280×800/655×800 页面截图见 `visual-evidence/story-1-3/visual-comparison.md`。Node 26 与实际读屏验证仍未执行；前者为环境复核风险，后者按已批准决策延至 Sprint 2，正式开放受限。技术及独立评审通过，待批次人工审核。
