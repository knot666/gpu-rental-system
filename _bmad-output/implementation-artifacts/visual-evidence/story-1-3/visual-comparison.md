# Story 1.3 V4 对照（2026-11-27）

真实 Chrome 在相同 1280×800、655×800 视口和浅色/深色主题下打开 V4 原型与正式 React 页面。正式页使用独立 PostgreSQL 18 测试库：管理员向测试学生实际发放 123.45 模拟币，学生重登录后读取本人余额与流水。原型使用其内置演示数据；金额和条数不可作为像素相等目标。

| 页面 | 浅色桌面 | 深色桌面 | 浅色窄屏 | 深色窄屏 |
| --- | --- | --- | --- | --- |
| 管理员余额与对账 | [V4](admin-v4-ledger-light-1280x800.png) / [正式](admin-react-ledger-light-1280x800.png) | [V4](admin-v4-ledger-dark-1280x800.png) / [正式](admin-react-ledger-dark-1280x800.png) | [V4](admin-v4-ledger-light-655x800.png) / [正式](admin-react-ledger-light-655x800.png) | [V4](admin-v4-ledger-dark-655x800.png) / [正式](admin-react-ledger-dark-655x800.png) |
| 学生余额与费用 | [V4](student-v4-billing-light-1280x800.png) / [正式](student-react-billing-light-1280x800.png) | [V4](student-v4-billing-dark-1280x800.png) / [正式](student-react-billing-dark-1280x800.png) | [V4](student-v4-billing-light-655x800.png) / [正式](student-react-billing-light-655x800.png) | [V4](student-v4-billing-dark-655x800.png) / [正式](student-react-billing-dark-655x800.png) |

对照结论：侧栏、顶栏、设计令牌、色彩、标题层级、发放按钮、管理员表头与学生财务指标/页签/流水布局沿用 V4。正式页的金额、时间、对象和流水条数来自真实 API；管理员发放后增加可读的成功结果提示及审计信息，V4 原型中的其他费用/订单仅为演示，因此正式页明确标记未接入并禁用订单页签，避免伪造支付或租借。长邮箱按 V4 列宽截断；操作者列可展开完整 ID 并复制。账本状态显示“已记账”，冲正金额带负号。窄屏保持 V4 的列宽与导航形态。图像差异集中于演示数据与真实发放状态，没有自行改变页面结构。实际读屏听读尚未执行，按 Sprint 2 系统级验收延期项跟踪。
