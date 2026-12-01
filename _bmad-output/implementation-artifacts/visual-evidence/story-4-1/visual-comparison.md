# Story 4.1 日租购买 V4 对照

对照使用 Chrome 1280×800，统一 Asia/Shanghai 时区。选配和确认使用 S-01、1 张 GPU、8 核 CPU、32 GiB 内存、100 GiB 存储、连续两日、1650.00 币初始余额。

| 状态 | 正式页 | V4 |
| --- | --- | --- |
| 浅色选配 | [正式页](react-config-light-1280x800.png) | [V4](v4-config-light-1280x800.png) |
| 深色选配 | [正式页](react-config-dark-1280x800.png) | [V4](v4-config-dark-1280x800.png) |
| 浅色确认 | [正式页](react-confirmation-light-1280x800.png) | [V4](v4-confirmation-light-1280x800.png) |
| 浅色实例详情 | [正式页](react-instance-detail-light-1280x800.png) | [V4](v4-instance-detail-light-1280x800.png) |
| 浅色资金流水 | [正式页](react-wallet-light-1280x800.png) | [V4](v4-wallet-light-1280x800.png) |

正式页沿用三模式卡片、四维表单、右侧费用摘要及确认弹窗。正式截图中的 596.16 币和 V4 预设的 507.20 币来自各自价格数据；真实账户配额及截止时间也由服务端提供。实际预扣流水显示负金额并标为「已记账」。正式摘要增加当前报价、价格版本和成交复核信息，确认按钮在 800 px 视口中需要稍向下滚动，Chrome 实测可操作。日租详情展示成交日块与生效截止，运行态切换、退租及退款由后续故事承接。
