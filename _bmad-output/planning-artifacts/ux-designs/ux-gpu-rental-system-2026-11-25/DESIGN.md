---
name: GRIDLINE 算力云控制台
description: 现代极简的虚拟 GPU 算力控制台；以品牌蓝、辅助紫和四维数据色建立清楚层级。
status: final
created: 2026-11-25
updated: 2026-11-26
sources:
  - ../../briefs/brief-gpu-rental-system-2026-11-25/brief.md
  - ../../prds/prd-gpu-rental-system-2026-11-25/prd.md
colors:
  canvas: '#FFFFFF'
  surface: '#FFFFFF'
  surface-subtle: '#F4F6FF'
  ink: '#17191D'
  ink-muted: '#525968'
  border: '#E6E8EB'
  field-border: '#A8AFB8'
  primary: '#4056D7'
  primary-hover: '#3247C3'
  secondary: '#6558A9'
  primary-soft: '#EEF1FF'
  secondary-soft: '#F3F1FA'
  gpu: '#4056D7'
  cpu: '#25816D'
  memory: '#6558A9'
  storage: '#A66D2E'
  on-primary: '#FFFFFF'
  focus: '#4056D7'
  success: '#326E59'
  success-bg: '#EDF6F1'
  warning: '#8A6630'
  warning-bg: '#FAF4E7'
  danger: '#A54A4E'
  danger-bg: '#FBEFEF'
  inactive: '#525968'
  inactive-bg: '#F2F2F4'
  canvas-dark: '#121315'
  surface-dark: '#1B1C1F'
  surface-subtle-dark: '#1C2234'
  ink-dark: '#ECECF0'
  ink-muted-dark: '#B9BCC8'
  border-dark: '#313238'
  field-border-dark: '#8B8D98'
  primary-dark: '#9DABFF'
  secondary-dark: '#B7A8F0'
  gpu-dark: '#9DABFF'
  cpu-dark: '#76CBB4'
  memory-dark: '#B7A8F0'
  storage-dark: '#E0B67D'
  focus-dark: '#9DABFF'
  success-dark: '#8FC4A9'
  success-bg-dark: '#23352C'
  warning-dark: '#D6B47C'
  warning-bg-dark: '#3A3329'
  danger-dark: '#E0A1A4'
  danger-bg-dark: '#3B292C'
typography:
  page-title: {fontFamily: 'Geist, Inter, PingFang SC, Microsoft YaHei, sans-serif', fontSize: '40px', fontWeight: '630', lineHeight: '1.15'}
  page-title-compact: {fontFamily: 'Geist, Inter, PingFang SC, Microsoft YaHei, sans-serif', fontSize: '24px', fontWeight: '650', lineHeight: '1.35'}
  section-title: {fontFamily: 'Geist, Inter, PingFang SC, Microsoft YaHei, sans-serif', fontSize: '20px', fontWeight: '600', lineHeight: '1.35'}
  body: {fontFamily: 'Inter, PingFang SC, Microsoft YaHei, sans-serif', fontSize: '14px', fontWeight: '400', lineHeight: '1.6'}
  label: {fontFamily: 'Inter, PingFang SC, Microsoft YaHei, sans-serif', fontSize: '13px', fontWeight: '550', lineHeight: '1.5'}
  meta: {fontFamily: 'Inter, PingFang SC, Microsoft YaHei, sans-serif', fontSize: '12px', fontWeight: '400', lineHeight: '1.5'}
  metric: {fontFamily: 'Geist, Inter, PingFang SC, Microsoft YaHei, sans-serif', fontSize: '28px', fontWeight: '650', lineHeight: '1.25'}
rounded: {sm: '4px', md: '8px', lg: '12px', full: '9999px'}
spacing: {'1': '4px', '2': '8px', '3': '12px', '4': '16px', '5': '24px', '6': '32px', '7': '48px'}
components:
  app-shell: {background: '{colors.canvas}', foreground: '{colors.ink}', divider: '{colors.border}'}
  navigation: {background: '{colors.surface}', active: '{colors.primary-soft}', active-ink: '{colors.primary}'}
  resource-row: {background: '{colors.surface}', border: '{colors.border}', radius: '{rounded.sm}'}
  capacity-meter: {track: '{colors.surface-subtle}', fill: '{colors.gpu}', risk: '{colors.warning}'}
  configurator: {background: '{colors.surface}', border: '{colors.border}', radius: '{rounded.lg}'}
  cost-summary: {background: '{colors.surface-subtle}', foreground: '{colors.ink}', radius: '{rounded.md}'}
  status-badge: {neutral: '{colors.inactive-bg}', neutral-ink: '{colors.inactive}', warning: '{colors.warning-bg}', danger: '{colors.danger-bg}', radius: '{rounded.full}'}
  instance-quick-action: {primary: '{colors.primary}', danger: '{colors.danger}', focus: '{colors.focus}'}
  button: {primary: '{colors.primary}', primary-foreground: '{colors.on-primary}', border: '{colors.field-border}', radius: '{rounded.sm}'}
  data-table: {background: '{colors.surface}', divider: '{colors.border}', header: '{colors.surface-subtle}'}
  chart-panel: {background: '{colors.surface}', divider: '{colors.border}', accent: '{colors.gpu}'}
  notice: {info: '{colors.surface-subtle}', warning: '{colors.warning-bg}', danger: '{colors.danger-bg}'}
  confirmation-dialog: {background: '{colors.surface}', border: '{colors.border}', radius: '{rounded.lg}'}
  form-field: {background: '{colors.surface}', border: '{colors.field-border}', focus: '{colors.focus}', radius: '{rounded.sm}'}
  empty-state: {background: '{colors.surface}', foreground: '{colors.ink-muted}'}
---

# GRIDLINE 算力云控制台 · 视觉规范

## Brand & Style

GRIDLINE 是现代极简主义的专业云控制台：保留三条并行线的 Logo、“算力，尽在掌握。”标语、紧凑侧栏和清楚的数据分区。以 Linear 的字体与交互细节、Vercel 控制台的布局密度、Stripe 的数据可视化层级为参考原则，不复刻其页面。黑白灰仍是界面底色，{colors.primary} 用于主要动作与导航反馈，{colors.secondary} 用于辅助层级；浅蓝紫色仅用于品牌区、重点状态或费用/操作摘要。首页几何线条沿用 Logo 的并行计算轨迹，保持低对比度，不覆盖内容。默认浅色，深色主题拥有独立的可读配色。系统的虚拟性质始终由文案说明。

## Colors

浅色主题以 {colors.canvas} / {colors.surface} 为底，{colors.surface-subtle}、{colors.primary-soft}、{colors.secondary-soft} 局部区分摘要、选中与无卡状态。正文用 {colors.ink} / {colors.ink-muted}，细分隔线用 {colors.border}；交互字段用 {colors.field-border}。主要按钮、导航选中线、核心链接与焦点采用 {colors.primary}，深色主题改用 {colors.primary-dark}，并确保按钮上的文字独立匹配。{colors.secondary} 用于眉题、次级数据和成本趋势。成功、风险、错误各自使用语义色并始终伴随文字，禁用/暂停与“容量为零”分别说明。

四维数据色固定：GPU = {colors.gpu}，CPU = {colors.cpu}，内存 = {colors.memory}，实例存储 = {colors.storage}；深色分别对应 `{colors.gpu-dark}`、`{colors.cpu-dark}`、`{colors.memory-dark}`、`{colors.storage-dark}`。同一资源在市场、选配、详情监控和管理员资源池保持同色，但数值和单位始终可独立识别。GPU 售罄的服务器使用局部浅紫背景、明确的“GPU 售罄”文字，并展示独立无卡的基础资源示例价格；示例费用不得被误认为最终成交价。

两套主题的正文、关键状态文字和主按钮文字目标对比度 ≥4.5:1；非文本焦点与输入边界 ≥3:1。细分隔线不承担唯一的状态表达。图表线条还须有标签或可读数据表。验收时按最终渲染字体、状态和浏览器缩放复核。

## Typography

学生端主页面标题用 {typography.page-title.fontSize}，管理员密集页面用 {typography.page-title-compact.fontSize}，分区标题用 {typography.section-title.fontSize}。正文、字段标签和更新时间分别使用 {typography.body.fontSize}、{typography.label.fontSize}、{typography.meta.fontSize}；辅助信息优先提高对比度和行高，避免靠大量极小灰字制造层级。金额、数量和时间采用等宽数字特性，保留模拟币精度与完整单位。中文优先系统字形，拉丁数字可用 Geist/Inter 回退字族。

## Layout & Spacing

桌面：紧凑且可折叠的侧栏、顶部角色/通知/余额区，内容区自适应；详情页主栏与右侧费用/操作栏形成清楚的阅读顺序。导航最多两级，详情通过面包屑回退。列表与配置优先行、分组和细边框；密集数据可横向浏览时固定关键标识列。区块间距用 {spacing.5} 或 {spacing.6}，字段间用 {spacing.3} / {spacing.4}。工作区内容上限 1540px，支持 1280px 笔记本完整呈现关键购买动作。

## Elevation & Depth

常规层级靠明度、细分隔线、字体层级和留白；学生端以开放行布局为主，管理员端指标以连续信息带和分隔线呈现，避免四处独立白卡。仅浮层/确认对话框允许轻阴影。无大面积渐变、玻璃拟态、发光和装饰性插画。品牌几何线条是小面积、低对比度的功能性识别元素，不参与信息传达。

## Shapes

字段与按钮用 {rounded.sm}，资源行及摘要用 {rounded.md}，对话框用 {rounded.lg}。状态徽标保持低弧度，圆点仅配合文字。不同状态共享同一几何规则，不以过度圆角装饰操作面。

## Components

| 组件 | 视觉规格 |
| --- | --- |
| app-shell | 侧栏与正文为统一中性底；顶栏与正文以 {colors.border} 分开；模拟平台标记常驻顶栏，学生和管理员共享 Logo、字号、按钮、状态和图表色。 |
| navigation | 当前项有 {colors.primary-soft} 背景、品牌蓝文字和细选中线，悬停与键盘焦点反馈清楚；侧栏可折叠，角色切换不混排菜单。 |
| resource-row | GPU 型号为视觉主体，服务器编号次级；同排呈现空闲卡数、CPU/内存/存储余量和费用。GPU 售罄时独立无卡示例价优先，GPU 有卡价标为当前不可售；不以颜色代替状态文字。 |
| capacity-meter | 每维都有“可用/总量”文字；条形仅辅助比较，风险色只用于实际不足。 |
| configurator | 服务器与资源字段分组，小时/日/独立无卡为清晰的互斥选择，价格摘要始终相邻。 |
| cost-summary | 单价、预计、预扣/预留、余额与结算说明分行；模拟币金额数字对齐，估算注明非承诺。 |
| status-badge | “有卡运行 / 无卡运行 / 关机 / 数据保留 / 监测不可用”等完整文字，不用单色圆点。 |
| button | 主要操作用 {colors.primary}，深色主题用 {colors.primary-dark}；常用快捷操作用品牌文字按钮，危险操作用红色文字并二次确认。禁用状态给出原因。 |
| instance-quick-action | 列表末列按状态出现 1–2 个常用动作和详情入口；有卡/无卡转换用品牌色，关机与结束用危险色，确认弹窗仍是最终执行入口。 |
| data-table | 密集数据以分组表头、行分隔和对齐数字呈现；行操作是文字按钮，状态不只靠色块。 |
| chart-panel | GPU 主线用 {colors.gpu}，CPU/内存/存储分别用固定数据色；费用趋势用辅助紫。展示单位、时间范围、更新时间和可读替代数据；深色主题独立调节线/底对比度。 |
| notice | 信息、警告和故障分别有标题、对象、时间和动作；风险底色只用于局部。 |
| confirmation-dialog | 清楚列出不可逆结果、资源释放、费用/退款及保留截止；焦点醒目，主次操作位置稳定。 |
| form-field | 永久可见标签、单位、约束提示与错误文本；可交互边界使用 {colors.field-border}，焦点轮廓使用 {colors.focus}。 |
| empty-state | 说明空的含义并给一个可执行下一步；无插画占位，空白页仍保留导航和标题。 |

[v4 高保真交互原型](mockups/console-visual-v4.html)是本轮集中审核入口；[v3 原型](mockups/console-visual-v3.html)保留对照，[低保真工作台](wireframes/core-screens.html)保留信息架构草图。原型仅供审核，业务冲突以定稿 PRD 为准；本规范与 EXPERIENCE.md 已按最新人工产品决策同步定稿。

## Do's and Don'ts

| 应当 | 避免 |
| --- | --- |
| 同屏显示“实例运行状态”“GPU 权益”“四维占用”“费用” | 把关机写成日租资源已释放 |
| 在资源卡显示快照时刻和四维数字 | 用绿色“有货”替代容量校验 |
| 把精确到期时刻及 Asia/Shanghai 标清 | 将租借日说成自然日或午夜截止 |
| 用平铺分组、明晰表格和局部侧栏承载复杂操作 | 通用 Admin 模板、多层卡片嵌套、炫目渐变和无意义装饰 |
| 使用“模拟费用/模拟监测/虚拟实例” | 暗示真实支付、真实训练或硬件遥测 |
