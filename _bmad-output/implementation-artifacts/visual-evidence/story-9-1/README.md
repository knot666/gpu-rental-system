# Story 9.1 视觉与浏览器验证

2026-12-07 在真实 Chrome、中文 locale 下执行 `tests/browser.billing.test.mjs`，使用独立 PostgreSQL 18 随机测试数据库与真实 API。

## 对比条件

V4 原型为 `console-visual-v4.html` 的学生余额与账单订单页，正式页面为学生余额与账单订单页。两者分别采用 1280×800、655×800 视口和浅色、深色主题，截图使用 fullPage 保存全部内容。

| 条件 | 正式页面 | V4 |
| --- | --- | --- |
| 浅色 1280×800 | student-react-orders-light-1280x800.png | student-v4-orders-light-1280x800.png |
| 深色 1280×800 | student-react-orders-dark-1280x800.png | student-v4-orders-dark-1280x800.png |
| 浅色 655×800 | student-react-orders-light-655x800.png | student-v4-orders-light-655x800.png |
| 深色 655×800 | student-react-orders-dark-655x800.png | student-v4-orders-dark-655x800.png |

另外保存 `student-react-day-detail-light.png`、`student-react-hour-detail-light.png`、`student-react-none-detail-light.png`、`student-react-image-detail-light.png` 四张真实费用明细。

## 检查结论

标题、三栏余额摘要、页签、五列账单行、颜色、字体、边距和窄屏两列折行沿用 V4 的既有 CSS。页面检查在四组条件均无文档横向溢出。

正式订单页增加验收要求中的方式、状态和日期筛选。该区域复用既有 `.field`、`.v3-action-row` 和 Button 样式。四类真实订单替换原型的三条示例，金额、状态、精确时间、订单 ID 和资源规格随真实数据库数据变化。订单页签不显示未经计数的总数量。净支出说明标注日租预扣，预留另列。

费用明细采用现有 panel、summary-row 和标题样式，展示历史价格、日块、豁免及关联流水。原型的实例详情入口调整为费用依据入口以完成 Story 9.1 的复算要求。开发检查已查看浅色宽屏、深色窄屏、原型宽屏以及日租明细，未发现遮挡关键账单内容的问题。

测试同时验证空结果、日期筛选、模式筛选、各模式费用依据、同订单退款原预扣关联、明细标题焦点及网络失败后重试。最终截图与定向测试通过，独立视觉验收由根 Agent 汇总。
