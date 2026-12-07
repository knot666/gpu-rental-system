# Story 9.2 开发验证与独立复核

## 当前状态

2026-12-07，Story 9.2 独立技术验收通过，状态为 done。验收代码为 b1e9ff0，根任务完成 Linux 修复后复跑并核对独立评审、浏览器及备份证据。

用户人工审核通过（用户授权验收 Agent 代为执行，非用户逐项亲测）。本次授权验收不计作用户亲自否决或实质修改 AI 输出的决策条目。

## 实现与验收映射

| 验收内容 | 实现及实际证据 |
| --- | --- |
| 管理员发放模拟余额 | 复用 WalletService.post，保留管理员权限、原因、幂等键、双分录及事务审计 |
| 全量一致快照 | migration 029 的 reconciliation_findings 在同一语句快照核对钱包、预留、订单、日块、收入、退款、容量、配额、实例和镜像 |
| 差异证据 | immutable reconciliation_runs 保存规则、对象、预期与实际值，reconciliation_actions 保存修复及释放前后证据 |
| 冻结范围 | 按用户或服务器冻结，购买和镜像保存首先处理成功幂等重放，随后在统一 advisory gate 下检查冻结 |
| 已有权益 | 小时租可以进入 billing_pending 并保留 paid_through、分配、已计费金额，日租结束与存储清理同受保护 |
| 并发次序 | 独立 reconciliation-race 集成测试真实购买和对账两个取得 gate 的先后次序，检查最终订单和冻结 |
| 财务补偿 | 关联原交易、相反双分录、同一原交易最多一次冲正，学生账单显示原始费用、补偿和净额 |
| 派生快照修复 | 仅由完整权威记录推导钱包、容量、配额和镜像使用快照，权威账本损坏时拒绝自动修复 |
| 父子完整性 | 延迟约束覆盖相关表 INSERT、UPDATE、DELETE，保留既有不可变检查的优先报错 |
| 故障持久审计 | 独立文件目录、UUID、独占写入、fsync、原子改名，数据库恢复后幂等导入 |
| 崩溃恢复 | pending 文件包含写入进程 PID，仅回收已退出进程的完整记录，真实子进程在 fsync 后改名前退出后验证恢复及去重 |
| API 正常关闭 | SIGTERM、SIGINT 接入 Nest 生命周期，等待异步审计落盘。Linux 子进程测试延迟改名并验证 6 个实际 HTTP 响应的 requestId 均保留 |
| 运行健康 | 实际 API 请求 p95、6 类 Worker 心跳、最近失败及真实任务滞后，读请求 2 秒、购买 5 秒、心跳 90 秒、滞后 120 秒告警 |
| 加密恢复 | 真实 PG18 pg_dump、AES-256-GCM、认证后 pg_restore 新随机测试库，比较所有 public 表摘要及约束、触发器，再全量对账 |
| 旧数据升级 | 从 001–028 真实业务数据升级 029，71 张既有表摘要保持一致，检查运行中日租、恢复、清理、镜像扣费及新交易 |
| 管理界面 | 管理员钱包页继承 V4，原因必填、重复命令保护、冻结/修复/补偿/健康与历史展示，学生管理端点拒绝 |

## 实际验证

- Windows 完整集成回归记录于 `E:/SE/.gridline-local/story-9-2-full-final.log`。当次 178 项，174 通过，2 项 Windows SIGTERM 行为失败，2 项 POSIX 测试跳过。该轮包含 backup 5 项和升级 1 项，Chrome 另行运行。
- 随后的审计修复及实际并发补测记录于 `E:/SE/.gridline-local/story-9-2-reconciliation-final.log`。对账和竞态共 14 项，12 通过，0 失败，2 项 API POSIX 信号测试在 Windows 明确跳过。
- 独立 Agent 复核对账与升级曾获得 10/10，真实购买竞态新增 2/2。复核指出 pending 崩溃窗口、API 信号关闭和冻结入口测试精度问题，当前实现及测试已经修复。
- 主任务 Linux 已执行通知、清理、租借 Worker 定向 51/51，覆盖 Windows 涉及的信号场景，日志为 `E:/SE/.gridline-local/linux-verify/story-9-2-notice-cleanup-rental.log`。
- Linux 首轮完整集成排除已在 Windows 实际验证的 backup 5 项，共 178 项，177 通过、1 失败、0 跳过，487.53 秒。两个 API 信号关闭测试全部通过。唯一失败来自故障注入连接使用 Windows 网关地址的端口 1，在 WSL 表现为连接中断；测试已改用明确的本机 `127.0.0.1:1`，保留原 ECONNREFUSED 断言，修复后复跑结果见下文最终独立验收。
- 最终生产构建、lint、typecheck 通过。最后健康状态展示修正后的对账 12 项和 Chrome 2 项合计 14 项，12 通过、0 失败、2 项 POSIX 信号测试在 Windows 跳过，耗时 43.19 秒。日志为 `E:/SE/.gridline-local/story-9-2-final-targeted-browser.log`，Chrome 两项全部通过且已重生成四组对比图。
- 数据库测试全部使用 PG18 55435 上的随机 `_test` 数据库。旧测试整体运行时额外套一层随机测试库。演示数据库位于 55432。

## 最终独立验收

根任务在 Linux 对 b1e9ff0 执行 reconciliation、reconciliation-race、reconciliation-upgrade 三组测试，15/15 通过，0 失败、0 跳过，耗时 79.42 秒。日志为 `E:/SE/.gridline-local/linux-verify/story-9-2-final-targeted.log`。该次实际执行包含故障地址修复后的 API/Worker 断连恢复、两项 API 信号退出、崩溃日志恢复、真实购买与冻结双次序竞态及历史升级。

独立验收 Agent scope_9_2 已复核最终实现、Windows 定向记录、Chrome 与备份原始日志，根任务的 Linux 15/15 满足其最终通过条件。全套覆盖依据为首轮 Linux 177/178、唯一失败修复后的上述 15/15，以及 Windows 真实备份恢复 5/5。首轮完整运行的失败记录保留，未声明重新执行整套后获得 178/178。

对 `780584f..b1e9ff0` 执行的格式检查报告五处文件末尾额外空行，其中包含继承文件。该格式问题不影响功能验收，本记录不将该范围描述为格式检查通过。

## 浏览器与备份证据

真实 Chrome 管理员及学生测试、V4 对比和截图见同目录 `story-9-2-ui-verification.md` 及 `visual-evidence/story-9-2/`。包含 1280×800、655×800 的浅深色四组正式页面与原型、修复历史及运行健康。

加密格式、认证失败路径、真实恢复摘要和约束检查详见 `story-9-2-backup-verification.md`。正式操作需要配置独立备份密钥及 PostgreSQL 工具路径。

## 运行及证据边界

故障事件同步 fsync 后返回。成功 HTTP 延迟样本异步落盘，正常关闭会等待写入完成。进程在异步写入完成前遭强制终止时，该未完成样本仍可能缺失。已完整写入并 fsync 的 pending 事件可在写入进程退出后恢复。

月度 99.9% 是持续运行目标，本轮功能测试和隔离演练未形成整月可用率测量。管理员执行纠正仍需填写真实原因和原始证据。开发与独立验收不会产生虚构的用户否决记录。
