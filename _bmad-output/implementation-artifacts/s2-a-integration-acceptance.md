# Sprint 2 · S2-A 集成验收证据

日期：2026-12-03。结论：**内部技术里程碑 PASS**；不代表普通用户正式开放、Sprint 2 结项或 PPT 十项产物齐备。验收 Agent 对 Story 6.3 给出独立 PASS；用户已预先授权以 Agent 的通过作为对应 Story 审核依据，实际测试由 Agent 执行。

## 范围与状态

S2-A 覆盖 Story 4.1—4.3（日租）、5.1—5.2（独立无卡）、6.1—6.3（保留、恢复、清理），共 8 个 Story。`sprint-status.yaml` 中这 8 个 Story 均为 `done`，Epic 4、5、6 均为 `done`。逐 Story 的验收条件与结果见同目录各 `story-4-1` 至 `story-6-3-acceptance.md`，规划门槛见 `sprint-plan.md`。

## 本次集成证据

| 门槛 | 证据 | 结论 |
| --- | --- | --- |
| 三模式结束后保留及原机新购恢复 | 真实 PostgreSQL 18：`retention.integration.test.mjs`、`daily-rental.integration.test.mjs`、`cardless-end.integration.test.mjs` 20/20；`restore.integration.test.mjs` 6/6。 | 通过 |
| 提醒、本人删除、到期清理 | `retention-cleanup.integration.test.mjs` 14/14，包含双连接恢复/删除/清理竞态、跨截止锁等待、同实例第二保留周期、失败注入与任务租约重领。 | 通过 |
| 浏览器与 V4 | `browser.retention-cleanup.test.mjs` 5/5；Story 6.3 保存实例与通知页浅深主题 V4/React 对照 8 张。 | 通过 |
| 构建与静态检查 | 主 Agent 与独立验收 Agent 均运行 `npm.cmd run build`、`npm.cmd run lint`，通过。 | 通过 |
| 小时前置回归 | Windows 上排除既知 SIGTERM 退出断言后，`rental.integration.test.mjs` 25/25。未过滤套件不宣称通过。 | 有平台差异，已如实记录 |

## 运行与后续边界

保留提醒和清理需要独立受限账号及持续运行的 `npm run worker:retention` 进程；启动条件见根目录 `README.md`。`cleaned` 是模拟平台的数据不可恢复状态与存储配额释放，不代表物理磁盘擦除。邮箱投递和统一通知中心属后续 Epic 8.2；费用显示、截止后按钮投影及通知历史分页的已知缺口见 `deferred-work.md`。

PPT 第 33 页十项最终产物仍有根路径/单文件命名、项目级 context、最终 retrospective 与 10 分钟演示录屏缺口。S2-A 通过不能替代最终作业验收。
