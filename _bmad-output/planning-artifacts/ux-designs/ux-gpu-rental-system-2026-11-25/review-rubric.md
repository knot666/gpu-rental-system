# Spine Pair Review — gpu-rental-system

## Overall verdict

两份主文档已建立可用的 UX 契约：学生与管理员工作区分离，四个 PRD UJ 均有具名、编号、关键时刻和失败路径；FR-1—24 均可找到页面/交互落点，已废止的预约、自动匹配、等待队列未作为现行入口。仍有一处日租延长的政策表达缺口，以及色彩对比与版本固定的细节需要修正后再交付实施。

## 1. Flow coverage — adequate

核对 PRD §4 UJ-1—4、§5 FR-1—24 与 EXPERIENCE.md 的 Key Flows、状态矩阵和覆盖索引。四条 UJ 均原名出现，且有具名角色、编号、关键时刻、失败路径。其他功能由镜像/模板与管理员账务两条旅程补充。FR-1—24 有聚合索引，但索引本身不代替具体行为。

### Findings

- **high** 日租延长仅写“完整日块”和“配置上限”，缺少“原订单连续租期总长度不能通过反复延长超过配置上限”的界面约束，用户可能将上限误解为每次可加天数（EXPERIENCE.md §Component Patterns/configurator、§Interaction Primitives、UJ-2；PRD FR-4）。*Fix:* 在实例详情延长表单显示当前累计日块、配置总上限与仍可延长日块；超出总上限时禁用确认并说明原因。
- **medium** 环境来源虽显示模板版本，但未明确模板升级不追改已创建实例的 UX 反馈；版本升级后的详情和模板列表可能让用户误解原环境已变化（EXPERIENCE.md §Information Architecture/镜像与环境、§Key Flows/镜像与模板复用；PRD FR-10）。*Fix:* 在来源选择和实例详情注明“创建时版本”，新版本可供新建选择，既有实例版本保持原值。

## 2. Token completeness — adequate

DESIGN.md frontmatter YAML 可解析；18 个颜色值均为 HEX，字体、圆角、间距与 14 个组件令牌存在；正文及组件中的 `{path.to.token}` 已定义。声明了 4.5:1 文本、3:1 非文本目标，并对关键色实际计算。

### Findings

- **medium** `{colors.inactive}`（#64748B）在 `{colors.inactive-bg}`（#F1F5F9）上对比度约 4.34:1，低于文档宣称的常规文字 4.5:1；若用于暂停/禁用状态标签，文字较难辨识（DESIGN.md §Colors、frontmatter colors/status-badge）。*Fix:* 加深 inactive 前景或另指定通过 4.5:1 的状态文字色，并复核状态组合。
- **medium** `{colors.border}`（#CBD5E1）在 `{colors.surface}`（#FFFFFF）上仅约 1.48:1；form-field 边界若是识别输入区域的唯一非文本线索，未达文档的 3:1 目标（DESIGN.md §Colors、§Components/form-field）。*Fix:* 为可交互表单边界单列更深的 token，或以足够对比的背景/下划线辅助识别；分隔线可维持浅色。

## 3. Component coverage — strong

frontmatter 的 app-shell、navigation、resource-row、capacity-meter、configurator、cost-summary、status-badge、button、data-table、chart-panel、notice、confirmation-dialog、form-field、empty-state 在两份 Components 表中一一对应，均有视觉和行为规则。

### Findings

无。

## 4. State coverage — adequate

IA 的 9 个学生页面与 9 个管理员页面全部映射到 State Patterns 表，覆盖正常、空白/筛选无结果、加载、失败/权限及资源不足或业务受限。全局离线、超时结果查询和焦点行为分别在 State Patterns、Interaction Primitives、Accessibility Floor 描述。确认弹框与资源竞争有操作级路径。

### Findings

无阻断项；若后续增加页面，需同步扩展状态矩阵。

## 5. Visual reference coverage — adequate

`wireframes/core-screens.html` 是唯一原型，mockups/ 与 imports/ 为空。两份主文档均在相关章节链接原型并说明布局用途，且声明主文档在冲突时优先。原型覆盖六个关键屏，管理员账务、资源池与统计仍依靠主文档页面和状态表。

### Findings

- **low** 原型市场以多行卡片示例呈现，而 DESIGN.md §Components/resource-row 规定型号、余量、计价摘要与操作“同一行”；实现者可能对紧凑列表的布局作不同理解（DESIGN.md §Components/resource-row；wireframes/core-screens.html §01）。*Fix:* 将文字改为同一资源单元内按响应式分组，或调整原型为同一行；以主文档为准。

## 6. Bloat & overspecification — adequate

DESIGN.md 视觉令牌与 EXPERIENCE.md 行为分工明确，PRD 规则主要按引用和简要交互后果表达；页面与状态矩阵足以供下游定位。少量复述（FR 覆盖索引、重大 UX 选择）有审查价值。

### Findings

无。

## 7. Inheritance discipline — adequate

所有 sources 路径可解析；UJ 名称与 PRD 一致；颜色和组件引用均解析。小时、按天、独立无卡、数据保留和镜像术语一致；历史预约只以禁止入口和反模式出现。

### Findings

无独立发现；日租上限与模板固定语义见 §1。

## 8. Shape fit — strong

DESIGN.md 八节完全按规范顺序；EXPERIENCE.md 的 Foundation、Information Architecture、Voice and Tone、Component Patterns、State Patterns、Interaction Primitives、Accessibility Floor、Key Flows 均具备；Responsive & Platform 与 Inspiration & Anti-patterns 对浏览器适配和竞品参考有实际用途。

### Findings

无。

## Mechanical notes

- Ruby 标准 YAML 解析两份 frontmatter 成功；sources 六处均解析到现存文件。
- 所有 `{colors.*}` 等令牌引用可解析；FR-1—24、UJ-1—4 在 EXPERIENCE.md 有引用。
- 无 Mermaid；原型仅 `wireframes/core-screens.html`，两份主文档链接均有效。
- 评审发现计数：high 1、medium 3、low 1、critical 0。

## 修订复核（2026-11-25）

- **high 已关闭：** EXPERIENCE.md 的延长表单、交互规则和 UJ-2 显示累计日块、连续租期总上限、剩余可延长日块，并禁止超限确认；低保真原型也补充该说明。
- **medium 已关闭：** 模板来源明确“创建时版本”，新版本不追改既有实例；实例详情保留来源版本。
- **medium 已关闭：** 暂停/禁用文字调整为 `#526173`，在 `#F1F5F9` 上对比度 5.78:1；交互字段边界独立设为 `#64748B`，在白底上对比度 4.76:1，分隔线保留原浅色。
- **low 已关闭：** resource-row 改为同一资源单元内响应式分组，与多行卡片原型一致。

复核后未发现仍开放的高/中/低项。总体结论：现行主文档及核心原型可供集中 UX 审核；四项体验选择仍待产品负责人确认，故状态保持 `review`。
