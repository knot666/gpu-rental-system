---
title: 'Story 1.2 V4 工作区基础与无障碍规范'
type: 'feature'
created: '2026-11-26'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: 'b28217dc992ea247eef0a2046d66dccf0ffd25cc'
context: ['_bmad-output/implementation-artifacts/epic-1-context.md']
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 已验收的认证工作区尚未完整迁移 V4，后续业务页面缺少统一布局、组件及无障碍基础。

**Approach:** 直接继承 V4 的完整样式和结构为 React 学生及管理员工作区，建立可复用组件与隔离视觉预览，保留真实会话和权限边界。

## Boundaries & Constraints

**Always:** V4 视觉、Logo、标语、角色导航、浅深主题、折叠侧栏、响应式；键盘、焦点、图表替代表格、200% 缩放与状态语义；同条件截图；Story 1.1 回归。

**Never:** 不新增业务数据或写入 API，不让固定模拟数据进入正式业务工作区，不允许前端切换服务端角色，不启动 Story 1.3。

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|---|---|---|---|
| 工作区 | 已登录学生或管理员 | V4 对应布局、角色菜单与真实身份 | 越权深链显示拒绝并可返回 |
| 主题与导航 | 桌面、窄屏、键盘 | 可切换主题/折叠或打开侧栏，焦点可见 | 抽屉可用 Esc 关闭 |
| 业务预览 | 未实现页面 | 明确“视觉预览”且仅展示 V4 示例 | 无业务写入口 |

</frozen-after-approval>

## Code Map

- `apps/web/src/main.tsx`：保留 api、checkSession、登录/退出及角色授权；扩展工作区。
- `apps/web/src/styles.css`：V4 完整 CSS 层叠迁移，追加无障碍修正。
- `apps/web/src/components.tsx`：公共组件，不持有业务数据。
- `console-visual-v4.html`：正式视觉基准，业务固定数据仅用于隔离预览。
- `tests/browser.auth.test.mjs`：Story 1.1 浏览器回归，应保留原权限断言。

## Tasks & Acceptance

**Execution:**
- [x] 迁移 V4 样式、Shell、学生/管理员首页和导航至 React。
- [x] 建立按钮、字段、面板、表格、图表、标签、弹窗、加载/空/错误组件。
- [x] 实现主题、折叠、移动抽屉、键盘和焦点管理。
- [x] 启动浏览器，同视口主题状态截取 V4 与 React 证据。
- [x] 运行静态检查、构建、认证和浏览器回归，独立评审并修复。
- [x] 更新本文件、验收报告及 sprint-status，最终只到 review。

**Acceptance Criteria:**
- Given 两种服务端身份，when 登录及浏览角色工作区，then 呈现 V4 视觉结构与各自导航，无权深链被拒绝。
- Given 1280px 和 655px 视口，when 切换浅深主题及侧栏，then 页面可读、操作可达并与同条件 V4 截图比较。
- Given 键盘用户，when 操作导航和弹窗，then 焦点可见、Esc 可关闭、关闭后焦点返回。
- Given 未开发业务入口，when 点击，then 仅有清晰标注的隔离视觉预览，不执行真实业务写入。
- Given Story 1.1 已验收功能，when 运行回归，then 认证、会话与服务端权限测试通过。

## Implementation Notes

2026-11-27：实现 React 正式工作区 Shell、学生与管理员首页、角色导航、浅深主题、折叠与窄屏抽屉；未实现业务使用明确标识、sandbox 隔离的 V4 原型视觉预览。公共组件位于 `../../apps/web/src/components.tsx`，已有页面复用按钮、字段、卡片、加载及空态组件。截图、比较与验收证据见 [视觉对比](visual-evidence/story-1-2/visual-comparison.md) 和 [验收记录](story-1-2-acceptance.md)。


2026-11-27 补验：Edge 实际 200% 页面缩放和默认字体 16px→32px、两角色侧栏已验证；修复大字号裁切、浅色交互边框与弹窗隐藏焦点。

2026-11-27 人工决策：实际 VoiceOver、NVDA 等读屏软件的听读与操作验证延期至 Sprint 2 系统级验收，必须完成且当前状态为**未执行**。应在支持的浏览器与读屏软件组合中覆盖学生、管理员及届时核心流程，核验导航、字段和错误、状态与结果、表格及图表替代内容、对话框焦点，并记录环境、版本、步骤、结果、问题修复及复测。该延期只改变验收时间，不取消无障碍要求；受影响功能在该项完成、阻断问题关闭及相关无障碍验收签收前不得向普通用户正式开放。依据本决策本 Story 进入 `review` 等待人工视觉审核；该审核不代表延期项通过。

2026-11-27 人工视觉验收：用户确认 Story 1.2 通过人工视觉验收，接受当前 V4 工作区与公共组件实现，并指示将 Story 标记为 `done`。上述读屏软件实测仍为**未执行**，继续作为 Sprint 2 系统级必验项，正式开放限制不变；本次未启动下一批开发。

## Spec Change Log

## Review Triage Log

2026-11-27：独立 blind、边界及验证评审发现窄屏隐藏焦点、预览弹窗焦点、忙碌状态取消、表单描述丢失、预览裸页标识、预览入口溢出、焦点重置、截图等待、断点与触屏尺寸、代表性导航覆盖等问题；经核实后修复并由独立代理聚焦复核。返回正式首页后可退出，故未新增预览退出按钮。CSS 缩放与等效视口仅为代表性模拟，不能证明全部 WCAG 验收。验收报告记录其余证据限制。


## Verification

**Commands:** Node 26 下 lint、typecheck、build 通过；真实 PostgreSQL 18 隔离库 `npm test` 18/18；真实 Chrome `npm run test:browser` 12/12（8 项工作区与 4 项组件）。代表性浅深主题对比度、触控及缩放检查通过，限制详见验收记录。
