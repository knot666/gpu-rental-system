# Story 4.2 日租运行态 V4 对照

正式页和 V4 在同一 Chrome 会话的独立页面中按 1280×800 视口、相同主题和相同日租状态截图。V4 用预置的日租 A100，正式页用测试库内实际买到的日租 RTX 4090，因此设备、费用、时间和记录条数来自各自数据。

| 状态 | 正式页 | V4 |
| --- | --- | --- |
| 无卡运行列表 | [正式页](react-cpu-list-light-1280x800.png) | [V4](v4-cpu-list-light-1280x800.png) |
| 无卡运行时发起关机 | [正式页](react-shutdown-confirmation-light-1280x800.png) | [V4](v4-shutdown-confirmation-light-1280x800.png) |
| 已关机列表 | [正式页](react-stopped-list-light-1280x800.png) | [V4](v4-stopped-list-light-1280x800.png) |
| 已关机详情浅色 | [正式页](react-stopped-detail-light-1280x800.png) | [V4](v4-stopped-detail-light-1280x800.png) |
| 已关机详情深色 | [正式页](react-stopped-detail-dark-1280x800.png) | [V4](v4-stopped-detail-dark-1280x800.png) |

列表沿用分列和行内快捷操作，详情沿用「权益与操作」侧栏。无卡运行与已关机分别沿用 V4 的绿色和灰色标记，并继续提供状态文字。日租关机确认沿用 V4 的中性说明样式及蓝色主确认按钮。正式页在关机确认中列出仍占用的 GPU、CPU、内存、存储、配额和原租期截止。关机后仍能查看同一个日租订单的占用和预扣金额。V4 的监测、提前退租和保存镜像控件归后续功能，当前实现使用状态文字和已购规格，不展示示例监测读数。
