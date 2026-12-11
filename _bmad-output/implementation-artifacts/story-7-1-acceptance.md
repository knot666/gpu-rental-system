# Story 7.1 验收记录：预设环境模板与来源版本

- 状态：用户人工审核通过。用户在本会话预授权验收 Agent 代为审核；实际操作与复核由独立验收 Agent 完成，并非用户现场逐项手测。
- 范围：管理员发布不可变预设环境版本，学生选择版本进行小时 GPU、日租 GPU、独立无卡购买，实例来源及原机恢复锁定版本。个人镜像属于 Story 7.2–7.4。

## 已执行证据

| 检查 | 操作与预期 | 结果 |
| --- | --- | --- |
| 发布与权限 | 并发发布同代码两版，学生发布被拒，版本及发布记录不可修改/删除；同键重放与异文冲突；核对审计行为者和原因 | `template-versions.integration.test.mjs` 2/2，通过 |
| 选配与三模式 | 选择旧版报价和购买；余额不足不建单；新版发布后旧实例仍返回原版本，旧版原机恢复锁定来源 | 同上，2/2，通过 |
| 旧业务回归 | 无卡、日租、原机恢复及小时租用核心用例 | 无卡+日租 25/25；恢复 6/6；小时租用排除两条已知 Windows SIGTERM 用例后 25/25，通过 |
| 页面与视觉 | 管理员发布、学生选择旧版购买、详情追溯、失败重试、空态阻止购买、错误响应与首次进入默认选择；React/V4 同视口浅深色截图 | `browser.template-versions.test.mjs` 2/2，通过；`visual-evidence/story-7-1/` 20 张截图 |
| 构建与静态检查 | `npm.cmd run build`、`npm.cmd run lint` | 通过 |

Windows 全量小时租用测试仍含两条既有 Worker SIGTERM 用例，在 Windows 上未通过；这两条曾于 Linux 独立复验。其失败会让同文件后续 4 条用例受到测试数据影响。本次不把 Windows 全量运行记为通过。

评审修复后重跑：Story 7.1 + 无卡 + 日租 + 恢复数据库用例合计 33/33；浏览器 2/2；小时租用排除上述两条 Windows 专属 SIGTERM 用例后 25/25；构建与 lint 均通过。BMAD 三层评审的逐项处理理由在规格的 `Review Triage Log`。

## 作业 PPT 十项产物核对（截至本故事）

| PPT 要求 | 仓库现状与收尾项 |
| --- | --- |
| `product-brief.md` | 已有 `_bmad-output/planning-artifacts/briefs/.../brief.md`；交付前按教师文件名整理入口与内容核对。 |
| `PRD.md` | 已有 `_bmad-output/planning-artifacts/prds/.../prd.md`；交付前核对 FR 编号、至少两条可测 NFR 与范围外说明。 |
| `architecture.md` | 已有 `ARCHITECTURE-SPINE.md`、`SOLUTION-DESIGN.md` 和评审文件；交付前整理入口并逐条核对 ADR≥5。 |
| `epics.md + stories` | 已有 `epics.md`、各故事实施/验收文档；最终核对故事数与可直接翻译为测试的验收标准。 |
| `project-context.md` | 已有各 Epic context；仍需交付级总入口并核对技术栈版本及至少 8 条规则。 |
| `sprint-status.yaml` | 已纳入版本控制，Sprint 1 与 Sprint 2 有多次提交；Story 7.1 待独立验收后才改 `done`。 |
| 源码 + 测试 | 已有源码、真实 PostgreSQL/浏览器测试；最终需逐项建立 NFR 到测试证据的映射。 |
| `decision-log.md` | 仓库根目录已有；最终需审计不少于 15 条真实决策及其中不少于 5 条人工否决或实质修改 AI 输出的原始证据，不把 Agent 测试冒充人工决策。 |
| `retrospective.md` | 已有 Sprint 1 回顾；Sprint 2 及交付级度量、实验 A 结论、实验 B 影响分析待补。教师不会下发变更，实验 B 按已知条件说明。 |
| `README.md + 演示录屏` | README 已有，最终需核对启动、分工和 AI 使用声明；仓库尚未发现约 10 分钟演示录屏。 |

## 独立验收

独立验收 Agent 在隔离副本只读复核规格、Epic 7、Story 7.1、迁移/API/前端和测试，独立运行 `npm.cmd run build`、`npm.cmd run lint`、真实 PostgreSQL 组合测试 33/33、小时租用可运行部分 25/25、浏览器测试 2/2，并检查 React/V4 浅深色模板选择与实例来源截图。结论 **PASS**，未发现 Story 7.1 阻断项；可按用户既有预授权登记为「用户人工审核通过」。Agent 未把其操作描述成用户现场操作。Windows Worker SIGTERM 两项仍按上述限制记录；实例卡片的长费用文本换行属于既有视觉待办，非本故事阻断项。

## 2026-12-11 人工验收反馈与修订

- 用户亲测发布模板时收到合并错误提示，询问规则并要求页面提供简单提示。本次人工修改由用户明确提出。 [决策日志 D17](../../decision-log.md)
- 修订后，三个字段下均显示填写要求。提交无效输入时标记第一个无效字段并说明规则。Chrome 与真实隔离 PostgreSQL 测试 2/2 通过，覆盖三字段校验、有效发布及版本递增。类型检查和修改范围 lint 通过。
- 1280×800 浅深主题保留既有两列布局，实际表单增加字段下方的提示行。 [浅色正式](visual-evidence/story-7-1/publish-field-hints/react-admin-templates-light-1280x800.png) · [浅色 V4](visual-evidence/story-7-1/publish-field-hints/v4-admin-templates-light-1280x800.png) · [深色正式](visual-evidence/story-7-1/publish-field-hints/react-admin-templates-dark-1280x800.png) · [深色 V4](visual-evidence/story-7-1/publish-field-hints/v4-admin-templates-dark-1280x800.png)
- 2026-12-11 用户确认除七项受控场景外，其余人工验收通过。模板发布提示纳入该确认范围。 [人工验收汇总](manual-acceptance-2026-12-11.md)
