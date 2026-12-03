# Story 6.3 技术验收记录

状态：**用户人工审核通过**；Story 6.3 独立验收 PASS，标记 `done`。用户预先授权以验收 Agent 的通过作为审核依据；实际检查由独立验收 Agent 执行，并非用户亲自操作。日期：2026-12-03。

## 独立验收结论

验收 Agent 在隔离候选提交 `b8b3dc10fed009cb66f37bc62e6455c59d1d8ed4` 复核规格、迁移、锁序、权限、Worker、界面和 8 张 V4 对照图；独立运行构建、lint、真实 PostgreSQL 五套共 40/40 和 Chrome 5/5，全部通过。四行验收矩阵均有实际运行证据；审查发现及修补见规格 Review Triage Log。主 Agent 另复跑小时租赁过滤 Windows 已知 SIGTERM 断言后的 25/25，未声称未过滤套件通过。

## 实现范围

- `021_retention_cleanup.sql` 新增 `cleaned` 数据态、零存储持有者约束、单实例释放、本人删除幂等结果、唯一 72/24 小时提醒、站内投递外发箱、到期任务租约、清理审计与失败告警记录。提醒与清理均在服务器和实例锁后重验数据库时间及状态；到期领域事务与任务领取分离。
- API 增加属主删除、原键结果查询和提醒读取。Worker 使用独立受限角色，扫描、领取、投递和清理；失败保留记录并允许租约到期重领。
- 正式页沿 V4 保留实例详情提供不可恢复删除确认，清理后显示现况；通知列表显示实例、原因、上海时区秒级截止和实例入口。未知提交结果保存原键并先查询。

## 验收矩阵

| 场景 | 实际运行测试 | 结果 |
| --- | --- | --- |
| 72/24 小时提醒 | `retention-cleanup.integration.test.mjs` 的 “72/24-hour notices are unique, delivered, and keep the deadline”及“a restored instance starts a new retention cycle with its own 72/24 reminders”：重复扫描无重复；失败后重领、投递和属主读取；截止快照不变；新保留周期重新生成提醒。“notice scan skips a locked server and registers another server in the same pass”验证一台服务器锁超时不阻塞另一台登记；“delivery skips a notice after its retention cycle is deleted”验证过时提醒可追溯地跳过。 | 通过 |
| 本人删除 | “owner delete is scoped, idempotent, and releases only its holder”：越权拒绝、同键同结果、异请求同键冲突、仅目标存储释放、历史订单留存。`browser.retention-cleanup.test.mjs`：确认框取消不变，确认后为 `cleaned`。 | 通过 |
| 到期清理 | “expiry cleanup reclaims leases, records failures, and cannot clean early or restored data”及“expired cleanup lease cannot be extended by its former claimant”：失败告警、租约重领、旧领取者拒绝、到期清理与审计；未到期及已恢复实例不入领取。 | 通过 |
| 竞态与时间 | “owner delete rechecks database time after waiting for the server lock”：锁等待跨截止后拒绝；“expiry cleanup and restore contend on one server; expiry alone wins after deadline”和“owner delete and restore contend before deadline; exactly one state path wins”以真实双连接争锁，核对仅一次状态转换、存储计数和旧订单。 | 通过 |
| 受限 Worker | “restricted worker can deliver reminders and clean expired instances”、“worker records a failed cleanup and reclaims it after the lease expires”及“worker records a failed reminder delivery and retries it after the lease”：独立受限角色完成投递和清理；注入数据库写入失败后记录异常，租约失效后重领成功。 | 通过 |
| 管理员告警 | “admin retention alert endpoint returns failures and rejects students”及浏览器“admin audit page shows open cleanup failure and resolved state”：仅管理员可读；失败时待处理，清理完成后已解决。 | 通过 |

## 构建与回归

- `npm.cmd run build`、`npm.cmd run lint`：通过。
- 隔离 PostgreSQL 18：审查修复后主 Agent 独立复跑定向 `retention-cleanup.integration.test.mjs` 14/14，以及 `restore.integration.test.mjs` 6/6、`retention.integration.test.mjs`＋`daily-rental.integration.test.mjs`＋`cardless-end.integration.test.mjs` 20/20，全部通过。
- Chrome：最新定向 `browser.retention-cleanup.test.mjs` 5/5，通过；覆盖删除响应丢失后原键查询、两类通知独立加载与重试、管理员告警状态、超过最近 100 单的定点实例访问。首次运行 4/5，发现清理后存储条仍为 100%；修复后重跑 5/5。浏览器测试使用非上海时区运行，界面仍展示上海时区秒级截止。
- 本轮修改后主 Agent 复跑全量 `npm.cmd run build` 和 `npm.cmd run lint`，均通过；Windows 已知 SIGTERM 断言之外的小时租赁测试 25/25 通过，未声称未过滤套件通过。

## V4 对照

`visual-evidence/story-6-3/` 保存 1280×800 浅、深主题的通知与保留实例页面，各有 React/V4 对照，共 8 张；本轮重新生成 React 实例截图。导航、侧栏、色彩、排版、通知行、详情双栏及危险按钮沿 V4。正式页使用真实实例 ID 和服务端截止。详情将 Story 6.1 的“结束结果清单”移至操作区之后，1280×800 首屏可见恢复和删除按钮；清单仍可在列表查看。正式页通知的价格消息来自真实 API，本次夹具只有一条保留提醒；V4 是两条固定示例消息，内容和行数差异来自数据。

## PPT 第 33 页十项产物现状

沿用 Story 6.2 验收时的清单：brief、PRD、architecture、epics、project context 与 sprint status 的指定根路径/文件名仍有缺口；源码和测试本 Story 已更新；`decision-log.md` 无新增人工决策；最终项目回顾单文件与 10 分钟演示录屏仍缺。当前代码和截图不能代表 PPT 十项产物已齐备。

## 真实边界与待办

- `cleaned` 表示平台配额释放及原实例不可恢复；模拟系统未执行真实物理磁盘擦除。
- 邮箱投递和 Epic 8.2 统一通知中心未实现。本 Story 的通知是当前站内列表及独立保留外发箱。
- 视觉差异：实例详情“已发生费用”在测试零价格下显示很长的小数并折行。独立验收比对基线提交确认该直接输出行为在 Story 6.3 前已存在；本 Story 的恢复与删除按钮仍在首屏可用。已在 `deferred-work.md` 记录格式化精度与浏览器断言，未将此差异计作已修复。
- 已过截止但 Worker 尚未清理时，前置实例页仍可能显示恢复/删除按钮；数据库会拒绝越界写入。该状态投影改进已在 `deferred-work.md` 留存。保留通知历史当前限最近 100 条，Epic 8.2 统一通知中心可评估分页。
