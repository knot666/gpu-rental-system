# Story 6.2 技术验收记录

状态：**用户人工审核通过**；Story 6.2 独立验收 PASS，可标记 `done`。用户预先授权以验收 Agent 的通过作为审核依据；实际检查由独立验收 Agent 执行，并非用户亲自操作测试。日期：2026-12-03。

## 独立验收结论

验收 Agent 在隔离副本 `6033b8a` 中审查数据库锁序、保留截止、旧订单费用与存储归属、属主权限及幂等；独立运行构建、lint、真实 PostgreSQL 恢复集成 6/6 和 Chrome 浏览器 2/2，均通过。核看 V4 和正式页浅、深主题四张 1280×800 截图，布局与原服务器锁定行为符合设计。未发现阻断缺陷。浏览器测试首次与构建并行时发生构建产物竞态；构建完成后顺序复跑 2/2 通过。旧小时套件在 Windows 的未过滤 SIGTERM 断言差异仍存在，本次仅将过滤后的 25/25 记为通过。PPT 十项产物仍有下表缺口，不能据此声称整项作业已完成。

## 验收矩阵

| 场景 | 证据 | 结果 |
| --- | --- | --- |
| 三模式原机新购 | `tests/restore.integration.test.mjs` 对小时、日租、独立无卡逐一结束后恢复。新 Rental 关联同一 Instance，旧单保持 `ended`，实例转 `active_data`，原截止清空。 | 通过 |
| 存储归属与费用 | 历史 `storage_gib` 不改；旧分配退出持有，新分配成为唯一持有者。规格 2→3 GiB 时容量只增加 1 GiB；低于原保留量拒绝。日租只预扣一次，小时与无卡建立各自冻结。 | 通过 |
| 截止与并发 | 两次并发同键只返回同一新订单；不同键同时恢复至多一单，旧单费用、预留和钱包流水快照不变。持有服务器锁超过数据库截止后请求失败，数据态与截止不变。 | 通过 |
| 条件变化 | 停售、GPU/CPU/内存容量不足、存储增量不足、个人 GPU 配额不足、全日预扣余额不足、价格版本变化、试图更换原环境模板均按提交时拒绝；失败无第二单，余额与保留态不变。 | 通过 |
| 权限与结果未知 | 非属主报价、恢复及查询已提交恢复结果均返回 404；属主原键查询与重试结果一致，异请求同键 409。 | 通过 |
| 浏览器 | `tests/browser.restore.test.mjs` 从保留实例详情进入锁定原服务器的选配页；定点旧订单读取失败可重试，错误服务器路由被拒绝，低于原保留存储时仍显示下限。提交结果未知时按原键查询恢复。恢复后旧单费用详情可达，实例再次结束后旧单仍显示历史状态。价格变化与过期错误可见；非上海时区核对上海秒级截止。 | 通过 |

## 构建与测试

- `npm.cmd run build`：通过。
- `npm.cmd run lint`：通过。
- `node --env-file=<隔离环境> --test --test-concurrency=1 tests/restore.integration.test.mjs tests/browser.restore.test.mjs`：审查修复后真实 PostgreSQL 18 与 Chrome，8/8 通过（恢复集成 6/6、浏览器 2/2）。
- `node --env-file=<隔离环境> --test --test-concurrency=1 tests/retention.integration.test.mjs tests/daily-rental.integration.test.mjs tests/cardless-end.integration.test.mjs`：20/20 通过。初次未指定串行时，旧日租测试在事务内 DDL 遇到 `55006`；删除新增的多余订单延迟触发器后串行复跑通过。
- `node --env-file=<隔离环境> --test --test-skip-pattern=SIGTERM tests/rental.integration.test.mjs`：25/25 通过。Windows 上未过滤套件有已知 SIGTERM 退出断言问题；本轮没有声称未过滤套件通过。

## V4 对照

`visual-evidence/story-6-2/` 保存同一 1280×800 视口正式恢复选配页与 V4 原型的浅、深主题各一组，共 4 张。正式页沿用 V4 的步骤、模式卡、四维输入、订单摘要、按钮与导航；正式页使用真实服务器、余额和订单数据。正式页将“更换主机”替换为“原服务器已锁定”，符合原机恢复规则。V4 的保留截止提示已在正式页以 `Asia/Shanghai` 秒级显示。正式页的真实数据与 V4 固定示例值不同，不作为视觉缺陷。截图仍需独立评审核看。

## PPT 第 33 页十项产物现状

| # | 产物 | 当前状态 |
| --- | --- | --- |
| 1 | `product-brief.md` | 有对应 brief 内容，指定根路径与文件名缺失。 |
| 2 | `PRD.md` | 有规划目录下的 `prd.md`，指定根路径与文件名缺失。 |
| 3 | `architecture.md` | 有 `ARCHITECTURE-SPINE.md` 与 `SOLUTION-DESIGN.md`，单文件缺失。 |
| 4 | `epics.md`＋stories | 规划目录下的 `epics.md` 存在，根路径不符。 |
| 5 | `project-context.md` | 项目级单文件缺失；Epic context 不能替代。 |
| 6 | `sprint-status.yaml` | 实施目录中存在，根路径不符；Story 6.2 已按授权审核通过并更新为 `done`。 |
| 7 | 源码＋测试 | 存在；旧小时套件未过滤 Windows 结果仍待平台处理。 |
| 8 | `decision-log.md` | 根目录存在；本 Story 没有新增有证据的人工决策，故未追加。 |
| 9 | `retrospective.md` | 仅有 Sprint 1 回顾，最终项目单文件缺失。 |
| 10 | `README.md`＋10 分钟录屏 | README 存在但范围待更新；录屏文件或可核验链接缺失。 |

## 后续门槛

Story 6.3 的通知、删除与到期清理不在本 Story 范围。最终交作业仍需补齐上述 PPT 产物，并处理批次验收与演示录屏。
