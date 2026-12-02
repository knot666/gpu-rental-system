# Story 5.2 无卡关机与余额结束验收记录

状态：`done`。2026-12-02 用户人工审核通过。

独立验收 Agent 在候选提交 `c24911c` 的单独副本执行检查，结论为 PASS。无卡结束 PostgreSQL 专项 6/6；无卡、小时、日租浏览器流程 5/5；三模式 PostgreSQL 回归在排除两项 Windows SIGTERM 平台断言后 50/50。构建、lint 与依赖安装通过。完整 Windows 回归首次为 46/52：两项 SIGTERM 断言单独复现失败，随后四项小时租夹具用例隔离复跑 4/4 通过；未发现 Story 5.2 功能失败。

验收覆盖确认取消无写入、关机与主动结束、原键幂等、跨账户拒绝、Worker 到期与并发、价格分段和最终单次舍入、待核恢复、CPU 与内存释放、存储继续占用和数据保留 15×24 小时。V4 同视口浅深主题截图已核对，待核状态匹配；状态点颜色、辅助说明和夹具数据有非阻断性差异。

验收依据：`tests/cardless-end.integration.test.mjs`、`tests/browser.cardless-end.test.mjs`、`visual-evidence/story-5-2/`，以及已有三模式回归。验收 Agent 未改动候选源码或状态。
