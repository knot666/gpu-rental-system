# Story 6.1 验收记录

状态：Story 6.1 独立技术验收 PASS，按用户预先授权的代理审核规则记为**用户人工审核通过**，Story 状态更新为 `done`。这句记录的是用户授权 Agent 验收通过即代为审核的流程结论；实际测试、截图检查和判定由独立验收 Agent 执行，用户没有亲自逐项操作。日期：2026-12-02。候选提交：`9952e3c22b430004919c0af2ddad13309b9096c2`。

## 独立验收结论

独立验收 Agent 在另一份隔离克隆中只读核对冻结规格矩阵、代码、真实 PostgreSQL 测试、浏览器与 16 张 V4 截图，判定 Story 6.1 核心 AC **PASS，附保留项**。构建、Lint、保留集成测试 3/3、浏览器测试 1/1、日租及无卡回归 17/17 均通过；小时回归排除两项 Windows SIGTERM 断言后 25/25 通过。未过滤小时套件复跑两次均为 21/27：两项信号退出期望与 Windows 返回不符，其后四项容量/并发失败可能受中断后测试清理影响；过滤后四项均通过。**未过滤套件不能记为全通过**。独立验收未改代码和状态。

独立验收逐张确认 16 张 1280×800 截图：V4 导航、列表、详情双栏保留；正式详情的结束收据占更多垂直空间，小时/无卡侧栏的模拟费用小数较长，作为后续视觉优化记录，不阻断本 Story 的服务器与截止展示。日志 D01–D16 有 16 条可追溯历史人工决策，D01–D10 有否决/实质修改依据，32 个相对链接有效；缺原话处如实标待核，本轮没有新增人工决策。PPT 十项清单如实列出尚缺的课程交付物，Story 技术 PASS 不等于整门作业交付完成。

## 四场景矩阵

| 场景 | 实测证据 | 结果 |
| --- | --- | --- |
| 小时/日租/无卡真实结束 | `tests/retention.integration.test.mjs` 第一用例逐模式购买、结束、查验 `(ended, stopped, retained)`，`retained_until - ended_at = 15×86400 秒`；GPU/CPU/内存和个人 GPU 配额占用下降，存储不变；提交后与 `rental_allocations` 汇总相等；同键重试截止不变。结束后运行 Worker，关联账务流水不再增加，存储仍占容量。 | 聚焦用例通过 |
| 日租中途关机/切无卡 | 第二用例通过运行态 API 依次切为 `stopped`、`cpu_running`，两次均保持 `active`、四维占用与分配、个人 GPU 配额占用、`retained_until = null`。浏览器测试也确认活跃列表不显示“免费保留至”。 | 聚焦用例通过 |
| 账务待核 | 第三用例注入钱包预留计数不一致，结束返回 `billing_pending`；资源与存储维持，截止为空；修复后 Worker 按 `accepted_end_at` 结束并设 15 天截止。 | 通过 |
| 跨账户读取 | 第一用例在结束前后都确认非属主列表不含目标订单、详情返回 403/404；结束结果请求也返回 403/404。原实例只由属主读取服务器与截止。 | 聚焦用例通过 |

## 构建与测试

- `npm.cmd run build`：通过。
- `npm.cmd run lint`：通过。
- `node --env-file=<隔离环境> --test tests/retention.integration.test.mjs`：本轮修改后 3/3 通过，真实 PostgreSQL 18；覆盖个人配额、结束后存储不计新增费用和属主隔离。
- `node --env-file=<隔离环境> --test tests/browser.retention.test.mjs`：本轮修改后 1/1 通过；浏览器时区为 America/Los_Angeles，从 API 权威值逐模式核对列表、详情及结束收据的原服务器和上海秒级截止，并保留 V4 截图。
- `tests/daily-rental.integration.test.mjs`：前次开发自测 11/11 通过；本轮未重跑。
- `tests/cardless-end.integration.test.mjs`：前次开发自测 6/6 通过；本轮未重跑。
- `tests/rental.integration.test.mjs`：21/27 通过，6 失败。2 项为 Windows 上 SIGTERM 返回 `signal: SIGTERM` 与用例期望 `code: 0` 不符；另 4 项在跨机并发/容量场景出现计数差异或新购 409，原因及其与本 Story 的关系**待独立复验**。该套未通过，不据此宣称小时回归通过。

以上保留原始开发自测结果，供对照独立验收；独立结果以本记录前部的“独立验收结论”为准。

## V4 视觉对照

`visual-evidence/story-6-1/` 保存 1280×800 同视口的正式页面与 V4 原型浅深主题截图：列表一组、小时/日租/无卡详情各一组，共 16 张。逐组实际渲染后核查，导航、页面层级、实例行与详情双栏沿用 V4。正式页面显示真实 UUID、真实服务器、秒级 `Asia/Shanghai` 截止；V4 是固定示例数据、短日期与“清理”措辞。V4 的“选配恢复/删除数据”属于 6.2/6.3，正式页面当前未呈现。正式页面长时区文本在列表列宽内换行，信息可见；未为此改动 V4 布局。

## PPT 第 33 页十项产物现状

按用户提供的第 33 页清单逐项核对本隔离仓库。以下“存在”仅为文件清点，内容质量、最终命名与课程验收仍待核；不以相关文档代替缺失产物。

| # | PPT 产物 | 实际路径与核对 | 状态 |
| --- | --- | --- | --- |
| 1 | `product-brief.md` | `_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/brief.md` 存在，内容为 Product Brief；指定文件名和仓库根路径均不符。 | 内容有对应物；命名/路径不符 |
| 2 | `PRD.md` | `_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/prd.md` 存在；大小写、命名及路径不符。 | 内容有对应物；命名/路径不符 |
| 3 | `architecture.md` | `_bmad-output/planning-artifacts/architecture/architecture-gpu-rental-system-2026-11-25/ARCHITECTURE-SPINE.md` 与 `SOLUTION-DESIGN.md` 存在；没有指定的单文件 `architecture.md`。 | 架构内容分散；命名/路径不符 |
| 4 | `epics.md`＋stories | `_bmad-output/planning-artifacts/epics.md` 存在，内含 9 个 Epic 和 Story 1.1—9.4 的独立小节；没有按 PPT 名称位于根目录。 | 内容有对应物；路径不符 |
| 5 | `project-context.md` | 全仓文件清点未发现；`epic-*-context.md` 是分 Epic 文件，不能冒充项目级上下文。 | 内容/文件缺失 |
| 6 | `sprint-status.yaml` | `_bmad-output/implementation-artifacts/sprint-status.yaml` 存在，路径与 PPT 默认根目录不符。Story 6.1 的有效状态以主仓文件为准，本隔离副本未同步状态。 | 文件存在；路径不符；主仓集成后为 `done` |
| 7 | 源码＋测试 | `apps/`、`packages/`、`db/migrations/` 与 `tests/` 存在；本 Story 新增测试见本记录。小时未过滤套件在 Windows 21/27，过滤两项 SIGTERM 后 25/25。 | 内容存在；未过滤回归未全绿 |
| 8 | `decision-log.md` | 仓库根目录 `decision-log.md` 已建立，列 16 条可追溯人工决定，内含 10 条明确否决或实质修改；来源摘要缺原话处已标待核。 | 指定路径存在；人工复核未完成 |
| 9 | `retrospective.md` | `_bmad-output/implementation-artifacts/sprint-1-retrospective-2026-11-28.md` 存在，只覆盖 Sprint 1；无指定名的项目/最终回顾。 | 部分内容有对应物；命名/范围不符 |
| 10 | `README.md`＋10 分钟录屏 | 根目录 `README.md` 存在，但仍以 Story 1.1 身份会话基础为题；全仓未发现录屏文件，也未找到 10 分钟演示的可核验链接。 | README 有但范围待更新；录屏缺失 |

## 决策与待办

根目录 `decision-log.md` 汇总 16 条历史人工决策，其中 10 条有来源支持否决或实质修改；这些不是本轮 Story 6.1 的新人工决策。独立审查与验收已完成。后续仍须处理 PPT 缺失产物、原话待核处及 Windows 未过滤小时回归与视觉保留项。
