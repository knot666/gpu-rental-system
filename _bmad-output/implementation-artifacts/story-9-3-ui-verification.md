# Story 9.3 独立浏览器复核

2026-12-08 在本机 Chrome 和隔离 PostgreSQL 18 测试库运行 `tests/browser.emergency.test.mjs`，3 项通过。Nest API 使用受限运行角色，通知由独立受限 Worker 实际投递。截图的账号、订单与证据均为合成测试数据。

## V4 对照

| 视口 | 主题 | V4 原型 | 正式 React 页面 |
| --- | --- | --- | --- |
| 1280×800 | 浅色 | [截图](visual-evidence/story-9-3/admin-v4-operations-light-1280x800.png) | [截图](visual-evidence/story-9-3/admin-react-operations-light-1280x800.png) |
| 1280×800 | 深色 | [截图](visual-evidence/story-9-3/admin-v4-operations-dark-1280x800.png) | [截图](visual-evidence/story-9-3/admin-react-operations-dark-1280x800.png) |
| 655×800 | 浅色 | [截图](visual-evidence/story-9-3/admin-v4-operations-light-655x800.png) | [截图](visual-evidence/story-9-3/admin-react-operations-light-655x800.png) |
| 655×800 | 深色 | [截图](visual-evidence/story-9-3/admin-v4-operations-dark-655x800.png) | [截图](visual-evidence/story-9-3/admin-react-operations-dark-655x800.png) |

对照页保留 V4 的侧栏、面包屑、标题、表格、徽标、主题和紧急权限警告。真实 UUID、三类订单、刷新按钮及权限控制使列宽和行高与原型示例略有不同。四组均无页面级横向溢出。655 像素下长表仍依 V4 规则在表格内横向滚动，靠右的动作在初始截图中部分裁切，浏览器测试以焦点进入该列并从键盘打开审计。[视口检查](visual-evidence/story-9-3/viewport-verification.json)

## 交互复核

- 确认对话框显示对象、三类限定事由、证据与原因、事务受理时结算、日租当前比例退款和未来块退款。取消和 Escape 恢复原按钮焦点，键盘循环保持在对话框内。 [窄屏确认](visual-evidence/story-9-3/admin-react-daily-confirm-light-655x800.png)
- 小时、日租和无卡均通过正式操作入口结束。小时单响应及首次结果查询同时丢失后，原键重试返回原结果，账务、资源释放和通知只发生一次。 [日租回执](visual-evidence/story-9-3/admin-react-daily-receipt-light.png) · [小时重放](visual-evidence/story-9-3/admin-react-hour-replayed-receipt-light.png) · [无卡回执](visual-evidence/story-9-3/admin-react-cardless-receipt-light.png)
- 页面重载后可在 655 像素视口通过键盘打开已结束日租的处置审计。核对操作者、事由及证据、运行和数据状态前后值、释放量、退款、原保留截止与已送达通知。学生通知中心收到真实 Worker 投递的对应通知。 [持久审计](visual-evidence/story-9-3/admin-react-persisted-audit-light-655x800.png) · [学生通知](visual-evidence/story-9-3/student-react-emergency-notice-light.png)
- 普通管理员只读，学生无法进入管理接口。授权在对话框打开后撤销时，提交显示权限错误。取消旧日租对话框后，即使旧预估迟于新无卡预估返回，也不会覆盖新订单。 [只读页面](visual-evidence/story-9-3/admin-react-no-emergency-grant-light.png) · [授权撤销](visual-evidence/story-9-3/admin-react-revoked-after-open-light.png) · [切换订单](visual-evidence/story-9-3/admin-react-switched-order-quote-light.png)

原始浏览器与数据库测试结果保存在 `E:/SE/.gridline-local/story-9-3-independent-final.log`。本轮完成 Chrome 键盘与两个视口测试，NVDA 和 VoiceOver 验收仍沿用 Sprint 1 追踪项。
