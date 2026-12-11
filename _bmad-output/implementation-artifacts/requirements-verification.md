# 需求追溯与测试证据

## 教师抽查链

| 需求 | 架构决策 | 故事与可执行验收 | 测试与证据 |
| --- | --- | --- | --- |
| [FR-2 容量与并发原子约束](../planning-artifacts/PRD.md#51-选配与即时容量) | [ADR-007](../planning-artifacts/architecture.md#架构决策记录)，AD-2/3/13 | [Story 3.2](../planning-artifacts/epics.md#story-32-原子购买小时-gpu)。100 请求争最后一张 GPU，仅一个成功，Worker 重领仍只认一笔有效扣款。四维缺口分别拒绝且回滚 | [租借集成测试](../../tests/rental.integration.test.mjs) 中「100 请求竞争单卡，只有一笔成功；Worker 重领不双扣」及「跨服务器配额与 GPU/CPU/内存/存储四维具体缺口，拒绝均全回滚」。[Story 3.2 验收](story-3-2-acceptance.md) |
| [FR-12 日租提前退租与退款](../planning-artifacts/PRD.md#53-价格余额与结算) | [ADR-008](../planning-artifacts/architecture.md#架构决策记录)，AD-6/7/15 | [Story 4.3](../planning-artifacts/epics.md#story-43-日租到期主动退租及退款)。未来日块按冻结原价退还，恰好到边界则下一个日块尚未开始。重放及并发只结算一次 | [日租集成测试](../../tests/daily-rental.integration.test.mjs) 中「日租退租按冻结日块退款，冲突/重放只结算一次，失败时全部回滚」及「退租恰逢第二日开始时退第二日及之后，Worker 重复也不认列已退日块」。[Story 4.3 验收](story-4-3-acceptance.md) |

其余 FR 在 [Epic 需求映射](../planning-artifacts/epics.md) 可按编号查找。每个 Story 的实施卡及 Given/When/Then 验收条件保存在本目录，状态以 [Sprint Status](sprint-status.yaml) 为准。

## 31 个 Story 验收入口

单项记录分别保留开发自测和独立评审。部分历史条目的「用户人工审核通过」由验收 Agent 按组员授权执行。组员亲自确认的常规功能和七项受控复验统一见 [人工验收汇总](manual-acceptance-2026-12-11.md)。

| Epic | 独立 Story 验收记录 |
| --- | --- |
| 1 | [1.1 登录、会话及对象权限](story-1-1-acceptance.md) · [1.2 V4 工作区基础与无障碍规范](story-1-2-acceptance.md) · [1.3 管理员发放初始模拟余额](story-1-3-acceptance.md) · [1.4 指定服务器的即时资源市场](story-1-4-acceptance.md) · [1.5 管理员维护资源池与价格政策](story-1-5-acceptance.md) |
| 2 | [2.1 学生查看额度并申请或撤回增额](story-2-1-acceptance.md) · [2.2 管理员审批并计算有效月](story-2-2-acceptance.md) · [2.3 新 GPU 购买的完整配额校验](story-2-3-acceptance.md) |
| 3 | [3.1 三模式选配与成交确认](story-3-1-acceptance.md) · [3.2 原子购买小时 GPU](story-3-2-acceptance.md) · [3.3 小时订单滚动资金预留与秒费](story-3-3-acceptance.md) · [3.4 小时主动结束与确认关机](story-3-4-acceptance.md) · [3.5 购买结果查询与账务故障保护](story-3-5-acceptance.md) |
| 4 | [4.1 即时购买完整连续日块](story-4-1-acceptance.md) · [4.2 日租有卡、无卡和关机切换](story-4-2-acceptance.md) · [4.3 日租到期、主动退租及退款](story-4-3-acceptance.md) |
| 5 | [5.1 即时购买独立无卡实例](story-5-1-acceptance.md) · [5.2 无卡关机与余额结束](story-5-2-acceptance.md) |
| 6 | [6.1 三模式结束后的保留权益](story-6-1-acceptance.md) · [6.2 原服务器即时新购并恢复](story-6-2-acceptance.md) · [6.3 提醒、主动删除与到期清理](story-6-3-acceptance.md) |
| 7 | [7.1 预设环境模板与来源版本](story-7-1-acceptance.md) · [7.2 保存并使用个人镜像](story-7-2-acceptance.md) · [7.3 镜像存储计费与余额冻结](story-7-3-acceptance.md) · [7.4 删除个人镜像与管理额度](story-7-4-acceptance.md) |
| 8 | [8.1 模拟监测及小时空闲回收](story-8-1-acceptance.md) · [8.2 权益、费用与异常通知](story-8-2-acceptance.md) |
| 9 | [9.1 学生订单、余额和可追溯账单](story-9-1-acceptance.md) · [9.2 管理员发放余额与全量对账](story-9-2-acceptance.md) · [9.3 限定事由的紧急结束](story-9-3-acceptance.md) · [9.4 可核对的运营统计](story-9-4-acceptance.md) |

## NFR 证据矩阵

| [PRD 条目](../planning-artifacts/PRD.md#7-非功能需求) | 验收断言 | 可运行测试和已存档结果 | 当前边界 |
| --- | --- | --- | --- |
| NFR-1 一致性 | 100 次竞争仅 1 单成交，四维资源无超卖，失败回滚，同一请求不重复扣费，配额拒绝和已确认权益例外分别验证 | [购买与账务集成](../../tests/rental.integration.test.mjs)、[配额集成](../../tests/quota.integration.test.mjs)、[日租集成](../../tests/daily-rental.integration.test.mjs)。[Story 9.4 回归](story-9-4-acceptance.md) 记录 1 成交、99 拒绝 | Linux 隔离基线通过。Windows 复测含异常响应，见下表 |
| NFR-2 计时与金额 | 分段秒费只在结算时舍入，日块连续 24h，月末增额日期正确，保留截止为 15×24h，账单可对流水 | [小时计费](../../tests/rental.integration.test.mjs)、[日租结算](../../tests/daily-rental.integration.test.mjs)、[配额](../../tests/quota.integration.test.mjs)、[保留](../../tests/retention.integration.test.mjs)。[Story 3.3](story-3-3-acceptance.md)、[Story 4.3](story-4-3-acceptance.md)、[Story 6.1](story-6-1-acceptance.md) | 金额为模拟币最小记账单位 |
| NFR-3 响应 | 100 并发查询 p95 ≤2 秒，购买确认 p95 ≤5 秒，重放查到同一结果 | [目录](../../tests/catalog.integration.test.mjs)、[购买](../../tests/rental.integration.test.mjs)、[购买恢复](story-3-5-acceptance.md)。[Story 9.4](story-9-4-acceptance.md) 实测 234.4ms / 1876ms | 该数值来自 Linux 隔离基线。Windows 复测未完整达到业务响应断言，见下表 |
| NFR-4 可用性 | 账务待核期间保留权益与资金冻结，恢复后核对订单、钱包与容量，并验证备份可恢复 | [对账](../../tests/reconciliation.integration.test.mjs)、[加密备份](../../tests/backup.integration.test.mjs)。[Story 9.2](story-9-2-acceptance.md) 记录 Linux 对账与真实恢复 | 月度 99.9% 须部署后按整月有效请求观测，仓库尚无实测 |
| NFR-5 权限与审计 | 非法会话及跨用户读取/写入拒绝，管理操作与系统任务留来源、时刻、原因及结果 | [身份](../../tests/auth.integration.test.mjs)、[容量和价格](../../tests/catalog-admin.integration.test.mjs)、[配额](../../tests/quota.integration.test.mjs)、[余额](../../tests/wallet.integration.test.mjs)、[紧急结束](../../tests/emergency.integration.test.mjs)、[监测](../../tests/monitor.integration.test.mjs)、[清理](../../tests/retention-cleanup.integration.test.mjs)。[Story 9.3](story-9-3-acceptance.md) | 覆盖列举的角色、对象和场景 |
| NFR-6 数据安全 | 未到期或已恢复数据不得由清理任务删除，失败可重领，个人镜像独立 | [清理与恢复竞态](../../tests/retention-cleanup.integration.test.mjs)、[恢复](../../tests/restore.integration.test.mjs)、[镜像](../../tests/image.integration.test.mjs)。[Story 6.3](story-6-3-acceptance.md) 及 [人工受控复验](manual-acceptance-2026-12-11.md) | 虚拟实例的状态与容量模型 |
| NFR-7 可理解性 | 键盘可操作关键按钮，状态有文字，组件焦点可见，费用和保留截止有独立呈现 | [公共组件可访问性](../../tests/components.accessibility.test.mjs)、[日租界面](../../tests/browser.daily-rental.test.mjs)、[V4 工作区验收](story-1-2-acceptance.md)、[人工验收](manual-acceptance-2026-12-11.md) | NVDA、VoiceOver 系统级体验尚无实测 |

完整回归口径见 [复盘](../../retrospective.md)。FR-15 可选邮件分支与 Story 8.2 的邮件扩展预留，当前演示覆盖统一站内通知。



## 2026-12-11 交付复验

| 验证 | 结果 |
| --- | --- |
| 启动前检查 | 交付复验使用 Node.js 26.13.0 构建、lint、类型检查通过。相同依赖锁的新目录在已获授权的 Windows 权限下 `npm ci --offline --no-audit --no-fund` 通过 |
| 数据库初始化 | PostgreSQL 18.7 隔离空库用 `npm run migrate` 通过全部 32 项迁移 |
| Chrome 关键路径 | `node --test --test-concurrency=1 tests/browser.daily-rental.test.mjs tests/components.accessibility.test.mjs` 7/7。覆盖日租购买、状态切换、退款和键盘/焦点 |
| Windows 日租集成 | `node --test tests/daily-rental.integration.test.mjs` 10/11。两项退租与退款边界断言通过。混合模式争抢中仅一笔成交，但预期 99 次业务拒绝只收到 78 次，仍有错误响应 |
| Windows 单卡抢购 | `tests/rental.integration.test.mjs` 中 100 请求竞争场景在新隔离库复跑。仅一笔成交，其余响应包含 66 次业务拒绝和 33 次 HTTP 500。此前 Linux 结果见 9.4 验收。本次 Windows 压测不计作 NFR-1/3 全部断言通过 |

交付核对使用独立数据库，当前测试结果与 2026-12-11 用户功能复验记录分别存档。
