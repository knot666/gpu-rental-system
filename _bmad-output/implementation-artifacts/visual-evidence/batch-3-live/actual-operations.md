# 第三批次隔离开发库实际操作

2026-11-27，Chrome 1280×800 浅色，通过本机 `http://localhost:5173` 正式页面操作；PostgreSQL 18.1 独立 `gridline_dev` 核对。演示账号保存在权限 0600 的本地 `.env.batch3-credentials`，不入 Git。

| 操作 | 页面证据 | 数据库核对 |
| --- | --- | --- |
| 管理员给演示学生发放 125.25 模拟币 | `admin-wallet-grant-1280x800.png` | 钱包余额 `0 → 12525` 最小单位；学生账单与市场显示 125.25 币。 |
| 管理员将 S-01 GPU 总量增加 1 | `admin-capacity-updated-1280x800.png` | 总量 `8 → 9`，已占保持 `5`；前后状态写入审计。 |
| 管理员以确认表单追加未来价格 | `admin-price-confirm-1280x800.png`、`admin-price-version-updated-1280x800.png` | GPU 小时价新增版本 `8.5000`，旧版本 `8.4000` 未改写；新版本于 2026-11-28 19:30:14 Asia/Shanghai 生效。 |
| 学生查看本人市场及余额流水 | `student-market-balance-1280x800.png`、`student-wallet-balance-1280x800.png` | 本人余额 12525 最小单位；市场当前价格在未来生效前仍为旧版本。 |

逐项查询值在 `actual-operations.json`。这组演示没有调用购买、租借或计费，也没有伪造活跃订单；价格通知的目标用户与外发箱故障重试由 Story 1.5 的隔离测试夹具验证。
