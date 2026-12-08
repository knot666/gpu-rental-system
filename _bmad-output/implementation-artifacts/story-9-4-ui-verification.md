# Story 9.4 Chrome 与 V4 对照

在本机 Chrome、正式 React 入口和独立 PostgreSQL 18 测试库中验证管理员运营概览和运营统计。截图中的账户、金额和订单由隔离测试创建。

| 页面 | 视口 | 主题 | V4 原型 | 正式页面 |
| --- | --- | --- | --- | --- |
| 运营概览 | 1280×800 | 浅色 | [原型](visual-evidence/story-9-4/admin-v4-admin-light-1280x800.png) | [正式](visual-evidence/story-9-4/admin-react-admin-light-1280x800.png) |
| 运营概览 | 1280×800 | 深色 | [原型](visual-evidence/story-9-4/admin-v4-admin-dark-1280x800.png) | [正式](visual-evidence/story-9-4/admin-react-admin-dark-1280x800.png) |
| 运营概览 | 655×800 | 浅色 | [原型](visual-evidence/story-9-4/admin-v4-admin-light-655x800.png) | [正式](visual-evidence/story-9-4/admin-react-admin-light-655x800.png) |
| 运营概览 | 655×800 | 深色 | [原型](visual-evidence/story-9-4/admin-v4-admin-dark-655x800.png) | [正式](visual-evidence/story-9-4/admin-react-admin-dark-655x800.png) |
| 运营统计 | 1280×800 | 浅色 | [原型](visual-evidence/story-9-4/admin-v4-analytics-light-1280x800.png) | [正式](visual-evidence/story-9-4/admin-react-analytics-light-1280x800.png) |
| 运营统计 | 1280×800 | 深色 | [原型](visual-evidence/story-9-4/admin-v4-analytics-dark-1280x800.png) | [正式](visual-evidence/story-9-4/admin-react-analytics-dark-1280x800.png) |
| 运营统计 | 655×800 | 浅色 | [原型](visual-evidence/story-9-4/admin-v4-analytics-light-655x800.png) | [正式](visual-evidence/story-9-4/admin-react-analytics-light-655x800.png) |
| 运营统计 | 655×800 | 深色 | [原型](visual-evidence/story-9-4/admin-v4-analytics-dark-655x800.png) | [正式](visual-evidence/story-9-4/admin-react-analytics-dark-655x800.png) |

八组对照的标题位置、四张指标卡及列宽与 V4 一致，页面无整体横向溢出。正式页面以真实金额和时间替换示例值，并新增口径提示、空态及可对账明细。窄屏下数据表沿用 V4 的表内滚动。[布局测量](visual-evidence/story-9-4/paired-layout-measurements.json) · [完整报表](visual-evidence/story-9-4/admin-react-analytics-full-page.png)

Chrome 实际验证从运营概览进入统计，切换服务器、历史型号、模式、结束类别、原因和时间，使用键盘操作及读取图表替代表格，并遍历超过 100 笔实际订单。旧区间显示区间及“无数据”，部分覆盖区间显示覆盖起点，学生访问被拒绝。NVDA 与 VoiceOver 仍由 Sprint 1 无障碍验收项跟踪。[无数据截图](visual-evidence/story-9-4/admin-react-analytics-empty-range.png)
