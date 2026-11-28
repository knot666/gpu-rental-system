---
sprint: 1
epics: [1, 2, 3]
date: 2026-11-28
verdict: rejected
criteria: declared
headless: false
---

# GRIDLINE Sprint 1 正式阶段复盘

## 复盘摘要

Sprint 1 计划交付 13 个 Story（1.1—1.5、2.1—2.3、3.1—3.5），目标是在隔离环境形成小时 GPU 从身份、资源与配额、模拟余额，到购买、滚动预留、计费、结束及故障待核的真实数据库内部闭环。普通用户正式购买入口应保持关闭；真实 GPU、支付、日租/无卡成交、数据清理、空闲回收和完整通知均不属于 Sprint 1 的完成声明。[Sprint 计划](sprint-plan.md)；[Epic 1 实施上下文](epic-1-context.md)；[Epic 2 实施规格](spec-2-epic-gpu-quota.md)；[Epic 3 实施规格](spec-3-epic-hourly-rental.md)

截至 2026-11-28，13 个 Story 中 2 个为 `done`（1.1、1.2），11 个为 `review`（1.3—1.5、2.1—2.3、3.1—3.5）。Epic 1—3 均为 `in-progress`。后三批次均已留存实施、自测、视觉证据；Epic 2、3 也有独立评审记录，但集中人工审核尚未完成。Sprint 1 的计划完成定义因此尚未满足，机器验收结论为 **rejected**。这不是对技术实现质量的否定，也不等于可跳过待办；结论来自 `sprint-status.yaml` 中仍未进入 `done` 的 11 个 Story。[Sprint 状态](sprint-status.yaml)；[Epic 2 独立评审](epic-2-independent-review.md)；[Epic 3 批次验收](epic-3-batch-acceptance.md)

### Git 和证据范围

- 当前 HEAD 为 `34feed373a27fbf8bb9b617ef4662f9818b2bd54`（小时租借批次）；历史中 Story 1.1 的 `b28217dc992ea247eef0a2046d66dccf0ffd25cc` 是根提交，没有父提交。因此没有可比较的 Sprint 1 开始前 Git 基线。若用空树作左端，差异会包含整套项目、规划、代理技能和 Story 1.1 初始化（550 个文件、42,295 行新增），不能作为 Sprint 1 代码变更量或效率统计。
- 后续可见提交依次为 Story 1.2、钱包、市场、市场评审修复、资源池/价格、Node 26 最终检查记录、Epic 2 和 Epic 3 共 8 个提交。提交主题大多不含 Story ID，Story 归因需由实施/验收文件辅助；不能从提交数推出实际开发时长或效率变化。
- 主要证据可用：定稿 `sprint-plan.md`、`sprint-status.yaml`、Epic 1—3 实施上下文/规格、13 份 Story 验收材料、Epic 2/3 独立评审、Epic 3 集中验收、`deferred-work.md`、PRD/UX/Architecture 与人工决策 `.memlog.md`，以及测试命令和环境记录。
- 缺失/限制：未发现可供本次分析的独立会话日志；Git 无项目创建前基线；此复盘没有重新启动应用、重跑测试或重新评审整个仓库。测试结果均引用已有记录，未冒称本轮验证。
- 未发现此前 Sprint/Epic 复盘文件；复盘前的 `sprint-status.yaml` 未见 `action_items`，故没有前次行动项可核对。复盘前其 `last_updated` 为 2026-11-27，而 Epic 3 批次验收记录日期为 2026-11-28；Story/Epic 状态与验收记录一致。本次按复盘流程更新了 Epic 1—3 的 retrospective 跟踪键和行动项，因此文件时间戳现已更新。

## 目标与实际完成

| 范围 | 计划目标 | 实际证据与状态 |
| --- | --- | --- |
| 身份与工作区（1.1—1.2） | 会话/角色/对象权限；V4 React 工作区与基础无障碍 | 两个 Story 均 `done`。1.1 有真实 PostgreSQL 18.7、Chrome、权限/CSRF/会话测试记录；1.2 有 V4 成对截图、浅深主题/窄屏/键盘/缩放及公共组件测试。读屏软件人工听读和操作仍未执行，按人工决定延期到 Sprint 2 系统级验收。 |
| 钱包、市场、资源池与价格（1.3—1.5） | 模拟余额、只读市场、资源容量与版本价格管理 | 三个 Story 均 `review`。记录包含追加式双分录、不可变审计链、受限写函数、价格版本和通知外发箱；Node 26.13.1、PG18、`npm test` 40/40、浏览器 20/20 记录。待第三批次集中人工审核；数据库共享凭据身份绑定、数据库停摆期独立失败审计和真实租借目标调价集成仍未验收。 |
| 配额（2.1—2.3） | 申请/撤回、审批及新 GPU 配额策略 | 三个 Story 均 `review`。Epic 2 记录 Node 26.13.1、PG18 下 lint/typecheck/build 通过，集成 45/45、浏览器 21/21；独立复核覆盖幂等、撤回/审批竞争、日历月边界、通知重试及时间精度。3.2 的真实 Rental 权威占用集成已在 Epic 3 批次衔接，不应把 Epic 2 单独验收写成已交付完整购买闭环。 |
| 小时 GPU（3.1—3.5） | 原子购买、滚动资金保障、秒费、结束、唯一结果与故障恢复 | 五个 Story 均 `review`。Epic 3 记录 Node 26.13.1、PG18：完整集成 72/72、租借专项 27/27、Chrome 22/22、lint/typecheck/build 通过。包含 100 请求争最后一张卡 1 成功/99 冲突、跨机同人配额 2 成功/98 冲突、幂等原键找回、账务待核保权、恢复后已保障费用仅记一次和 Worker 故障演练。均为本机隔离负载，不代表生产 SLO 或容量承诺。 |

上述结果形成了与计划相符的**内部小时链路技术证据**，但验收的最后一步——集中人工审核和状态签收——尚未完成。系统级开放门槛也仍有必须完成的延期验收，因此不得宣称 Sprint 1 已验收完成或产品已正式开放。[Story 1.2 验收与延期决定](story-1-2-acceptance.md)；[第三批次最终技术检查](batch-3-node26-final-check.md)；[Epic 3 批次验收](epic-3-batch-acceptance.md)

## 规划文档对开发的指导效果

### PRD

定稿 PRD 与 2026-11-26 的 MD-12 决策稳定了迭代边界：取消主动续期和租期中改规格，小时滚动资金保障仍属于原订单；按天租借等结束后按当时余量新购；不引入预约、队列和旧订单优先。实施规格将这些约束落实到选配、配额、锁序、账务和服务端错误边界。现有证据没有显示 Sprint 1 又把这些被取消的产品规则带回实现。[PRD](../planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/prd.md)；[PRD 决策日志](../planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md)；[Epic 3 规格](spec-3-epic-hourly-rental.md)

### UX

获审核的 V4 被明确作为实现基准，Story 1.2 之后的前端工作留下正式页面与 V4 同条件对照截图及差异说明。Story 1.3—3.5 的图像和比较文件覆盖主题、代表性窄屏及关键流程；产品状态和金额来自服务端，V4 固定模拟数据保留为视觉参考。实际读屏测试被明确延期而未被误记为通过。指导效果是可追溯的视觉继承和清楚的未验范围，尚不能证明所有页面/状态都已经完整人工验收。[UX DESIGN](../planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/DESIGN.md)；[UX EXPERIENCE](../planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/EXPERIENCE.md)；各 Story 的 `visual-evidence/` 与 `visual-comparison.md`

### Architecture

Architecture Spine 和各 Epic 实施上下文持续约束模块写入所有权、全局锁序、锁后数据库业务时刻、容量父锁、幂等请求、Wallet 双分录/冻结、Rental 权益与 Instance/数据状态分离、数据库受限写路径和审计。Epic 2/3 的测试记录对并发、唯一约束冲突、回滚和价格/时间边界给出具体证据。架构文档同时没有掩盖单一共享数据库运行凭据下的身份伪造边界，也没有把同库审计说成能覆盖数据库停摆期失败操作。[Architecture Spine](../planning-artifacts/architecture/architecture-gpu-rental-system-2026-11-25/ARCHITECTURE-SPINE.md)；[Solution Design](../planning-artifacts/architecture/architecture-gpu-rental-system-2026-11-25/SOLUTION-DESIGN.md)；[一致性检查](../planning-artifacts/architecture/architecture-gpu-rental-system-2026-11-25/CONSISTENCY-CHECK.md)

**综合判断：** 三类规划材料在本 Sprint 中是可操作约束，不只是背景文档；规格文件把跨 Story 契约和验收边界带进实现。未观察到需要本复盘直接改写 PRD、UX 或 Architecture 的已证实偏差。尚未验收的实现和开放前置项应按各自证据关闭，不能靠修订规划文字来替代。

## 审核方式调整与效果

项目记录体现的路径是：Story 1.1 先逐项独立评审和人工验收；在 Sprint/批次规则确定后，Story 1.2 及后续工作按依赖稳定度成批推进，普通 Story 在技术前置满足后连续开发，低/中风险集中评审，高/极高风险另做不同上下文的针对性复核，批次末集中人工审核。Epic 2 的 2.2、2.3 与 Epic 3 的 3.2—3.5 都有独立风险评审及复核记录。决策记录说明此安排依据已批准的批次边界、Story 依赖与风险等级；没有记录可支持“节省了多少时间”或“效率提升多少”，本复盘不作此类量化结论。[Sprint 计划](sprint-plan.md)；[Story 1.1 验收](story-1-1-acceptance.md)；[Epic 2 独立评审](epic-2-independent-review.md)；[Epic 3 独立评审](epic-3-independent-reviews.md)

**实际效果：** 可以在批次内处理相邻 Story 的契约问题，而没有把代码评审、测试通过或批次演示误当作人工签收。Epic 3 的独立复核发现了锁后重验/唯一约束、延迟 Worker 覆盖、钱包锁等待、待核事务升级与有界停机、原键找回等风险，记录显示补丁及定向复测关闭了确定性阻断。Epic 2 记录也有日期精度、有限通知领取/重试、游标和并发竞争等修复。代价是多个 Story 在 `review` 中聚集，批次结果要等集中人工审核；Sprint 状态如实保留了这个门槛。

## AI 开发问题与人工决策

以下是材料明确记载的实例，不推断模型内部原因：

- 初始 UX 原型 `console.html` 未通过用户视觉审核，随后经过 V2/V3，最终形成 V4；用户确认 V4 为正式基准，后续实施被要求继承而非自行重设计。[UX 决策日志](../planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/.memlog.md)
- PRD 早期出现过预约/续期/租期中改规格方向；人工 MD-12 明确取消相关行为并同步 PRD、UX、V4 和 Architecture。Epic 3 规格因此明确小时预留只延续当前订单，日租/无卡实际成交留后续批次。[PRD 决策日志](../planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md)；[Architecture 决策日志](../planning-artifacts/architecture/architecture-gpu-rental-system-2026-11-25/.memlog.md)
- 独立评审反复发现实现和早期测试中的遗漏，包括配额授权到期展示、无效时间值/微秒边界、并发申请与审批、限量游标、待通知重试；小时链路则有丢响应后键丢失、账务故障只写日志、故障恢复升级回滚、锁等待停机无界、正费用未强断言等。人工确立的控制方式是让不同上下文针对高风险 Story 独立查验，要求定向真实 PG/浏览器证据并保留未完成边界，而不是接受开发自测陈述。[Epic 2 Review Triage](spec-2-epic-gpu-quota.md)；[Epic 3 Review Triage](spec-3-epic-hourly-rental.md)；[Epic 3 独立评审](epic-3-independent-reviews.md)
- 第三批次记录曾报告 Node 26 期间正式 API TLS 失败，因此从镜像取得的 Node.js 发行包在解压前按官方 SHA-256 校验；记录说明未下载或更改项目依赖。此处作为已有安全处理证据引用，不是本轮安装行为。[Node 26 最终检查](batch-3-node26-final-check.md)
- 人工明确把 Story 1.2 的 VoiceOver/NVDA 真实听读和操作延期到 Sprint 2 系统级验收；自动化语义、键盘或缩放测试不等价于读屏验收。此延期保留普通用户开放限制，没有撤销无障碍要求。[Story 1.2 验收](story-1-2-acceptance.md)；[Sprint 计划](sprint-plan.md)

缺少可读的会话日志，无法进一步区分每个问题是由具体 AI 轮次、工具环境、测试写法或人工规格变更直接引起。以上只报告实施、评审和决策文档中的事实。

## 工程成果：并发、资金、权限与恢复

### 并发一致性

已记录的工程措施包括数据库容量/钱包约束、部分唯一索引、事务内锁序、容量父锁和幂等操作键；配额与 Rental 权益在购买交易中衔接。Epic 2 真实 PostgreSQL 测试覆盖同键/异键审批和撤回竞争；Epic 3 记录 100 请求争最后一张卡仅一笔成功，以及跨机同用户配额竞争 2 笔成功。测试所用本机数据库和负载边界已在验收记录中说明。[Epic 2 独立评审](epic-2-independent-review.md)；[Epic 3 批次验收](epic-3-batch-acceptance.md)

### 资金安全

Wallet 以追加双分录、零和校验、不可修改过账记录、冻结汇总和非负余额作为边界；小时费用按价格段/秒计算，周期按累计值差额入账，终结时统一舍入并释放未用冻结。记录显示账务事务故障时待核保留权益和冻结，恢复后以可保障时间补算；浏览器对丢失响应通过原键获取唯一结果。上述是隔离测试与实现证据，不等于真实支付或生产资金闭环。[Story 1.3 验收](story-1-3-acceptance.md)；[Story 3.3 验收](story-3-3-acceptance.md)；[Story 3.5 验收](story-3-5-acceptance.md)

### 权限控制

HTTP 路由记录覆盖会话、角色、对象归属、CSRF 和隐藏非本人对象；数据库运行角色与迁移角色分离，受限函数持有业务写权限，普通运行账号不得直接改写容量、价格、通知、账本等私有表。仍未解决的重要边界是共享 API 数据库凭据如果泄露且攻击者取得任意 SQL 执行能力，能够伪造受限函数接收的终端身份参数；当前 HTTP 层对象权限不能证明数据库独立绑定了最终用户身份。此项需系统级评估及复测，复盘不把它降格为已解决。[batch-3-node26-final-check.md](batch-3-node26-final-check.md)；[Story 1.5 验收](story-1-5-acceptance.md)

### 故障恢复

Epic 3 记录了 Worker 租约到期重领、attempt 代次保护、幂等恢复、故障待核、告警升级和受控处置；测试覆盖账本写入失败、恢复期间重复执行、数据库锁等待下 SIGTERM 有界退出，以及恢复后有保障费用只记一次。数据库完全不可用时，同库无法可靠持久化失败操作审计，尚需库外通道和恢复对账演练。实际 GPU/支付/通知消费者不在现有集成范围。[Epic 3 独立评审](epic-3-independent-reviews.md)；[deferred-work.md](deferred-work.md)

## 尚未解决的技术债务与延期验收

按现有 `deferred-work.md` 及关联实施记录，以下事项仍需保留为正式开放前/系统级验收工作：

1. **失败管理命令的独立审计通道：** 同事务审计在事务回滚时也回滚，数据库故障期间不可用。需选定库外持久记录/告警机制，并演练关联请求 ID、恢复和对账。[deferred-work.md](deferred-work.md)
2. **共享数据库凭据下的终端身份绑定：** 分析凭据泄露和任意 SQL 执行下的威胁；评估角色/连接隔离或可信身份绑定，轮换凭据并验证不能冒充其他用户/管理员。[batch-3-node26-final-check.md](batch-3-node26-final-check.md)
3. **实际读屏验收：** 在系统级真实支持环境中由 VoiceOver/NVDA 等执行听读与键盘操作，涵盖两类工作区、字段错误、状态通知、表格/图表替代内容和对话框焦点，记录版本/步骤，修复复测并人工签收。[sprint-plan.md](sprint-plan.md)
4. **租借与事件列表分页：** `rental_read` 和 `rental_incident_read` 目前限制为 100 条且无游标；超过 100 条后旧订单/事件不易发现。内部试验负载尚未超过该边界，正式开放前需补稳定分页并验证历史可发现性。[deferred-work.md](deferred-work.md)；[Epic 3 Review Triage](spec-3-epic-hourly-rental.md)
5. **通知真正送达：** 配额与租借可生成并领取/重试事务外发箱事件，但学生通知消费者和正式送达验收属于 Story 8.2；须验证过期权益不误通知、去重、失败重试与送达证据。[deferred-work.md](deferred-work.md)；[epic-2-independent-review.md](epic-2-independent-review.md)
6. **未接入的外部和生命周期能力：** 真实 GPU、支付、服务器连接、日租和独立无卡成交、Epic 6 清理、Epic 8 空闲回收与通知均在 Sprint 2/后续范围，当前内部小时闭环不得等同于正式可租产品。[sprint-plan.md](sprint-plan.md)；[epic-3-batch-acceptance.md](epic-3-batch-acceptance.md)

## Sprint 2 风险、依赖与建议

Sprint 2 计划包含 18 个 Story 和三个内部集成里程碑。主要风险不在于 Story 数量本身，而在于完成和验证大量跨模块写路径及生命周期边界：[Sprint 计划](sprint-plan.md)

- **数据保留/恢复与日租、无卡（S2-A）：** 4.1—4.3、5.1—5.2、6.1—6.3 的清理时序需要和 Epic 3 已有结束/保留状态、费用释放衔接；真实 PostgreSQL 的清理与恢复竞态、重复 Worker、误删保护是前置验收。恢复只能是原服务器即时新购，不能继承旧权益或清理截止。
- **模板、镜像、监测与通知（S2-B）：** 6.1 和 7.1 是镜像消费相关前置；7.2—7.4 全部通过前镜像入口不得正式开放。镜像费用/冻结要复用钱包所有权，缺测监测不得触发空闲回收，小时五小时空闲回收需有效完整观察窗。8.2 的通知消费者还承接 Epic 2/3 的已排队事件。
- **账单、全量对账与紧急处置（S2-C）：** 9.1 需汇入小时、日租、无卡及镜像账务；9.2 全量对账必须覆盖所有消费、释放和恢复路径；9.3 紧急结束需要专门权限、理由、证据、审计和正确结算。不能用现有小时专项测试替代全量账务核对。
- **测试/发布风险：** Sprint 1 验收证据目前集中在本机隔离 PostgreSQL 和浏览器环境，无法证明生产型持续负载、部署升级或外部服务可用性。Sprint 2 应在真实 PostgreSQL 并发与故障注入下保持迁移可重放；按计划在所有系统级延期验收及相关 Story 审核完成前关闭普通用户正式入口。

建议先完成人工确认 Sprint 1 11 个 `review` Story，并处理/明确其系统级遗留边界，再沿已批准依赖推进 Sprint 2；每个里程碑用真实数据库和端到端证据验收。可在已验证接口稳定的模块间并行实现，但涉及共享 Wallet、容量、权益状态的最终集成应串行复核。这里不启动任何 Sprint 2 Story。

## 流程简化与必须保留的评审

### 可继续简化

- 同一授权批次内，接口稳定且依赖已满足的普通低/中风险 Story 可连续实现；避免每个小改动都等待一次单独人工状态确认。每个 Story 仍各自保留验收记录和证据。
- 将同一批次的 lint/typecheck/build、全量自动回归、重复视觉证据清点和跨 Story API 合约检查集中运行；保留可追溯的专项失败/修复结果，不重复抄录无关通过输出。
- 用批次末集中人工审核和已验证的既有截图/测试记录减少重复演示；任何 Story 的 `done` 状态仍只能由实际人工签收支持。
- 复盘/报告只基于新增或改变的范围；当前项目从无父提交根节点起步，后续需建立稳定的 Sprint 起始标签/提交作为代码差异基线，并让提交主题包含 Story ID，减少下一轮归因歧义。

### 必须保留

- 3.2/3.3/3.5 等极高风险并发、扣费和故障恢复写路径，以及任何账本、权限、容量锁序或数据库函数权限的改变，必须由不同上下文独立评审并用真实 PostgreSQL 定向验证；自测不可替代。
- 风险较高 Story 的边界竞争、异键/同键、价格/时钟边界、事务回滚和恢复演练；需对跨 Story 组合做集成复核，不能只分别评审单个 diff。
- 真实读屏测试、权限/凭据威胁评估、数据库停摆故障审计、正式通知投递、数据清理和全量对账属于正式开放门槛，不能以自动测试、截图、独立静态评审或批次结束代替。
- 每个前端 Story 的 V4 同条件截图与差异结论，及每个 Story 的独立实施状态；批量化不意味着合并验收记录或把 `review` 自动改为 `done`。

## 行动项

以下均为建议，不在本复盘中实施。除人工审核项外，具体 owner 以相应 Story/系统级验收负责人承担，避免臆造个人姓名。

| ID | 建议行动 | Owner | 路由 | 依据 |
| --- | --- | --- | --- | --- |
| S1-01 | 对 1.3—1.5、2.1—2.3、3.1—3.5 完成集中人工验收；逐 Story 记录决定与理由，并仅在通过后更新 `done`。 | 产品/人工审核负责人 | 修复/签收 | `sprint-status.yaml`、各 Story 验收记录 |
| S1-02 | 设计并演练数据库停摆期间的库外失败操作持久审计、告警、请求关联和恢复对账。 | 安全/平台架构负责人 | 延期 | `deferred-work.md`、`batch-3-node26-final-check.md` |
| S1-03 | 完成共享 DB 凭据身份绑定威胁评估、隔离/轮换方案及越权复测。 | 安全/平台架构负责人 | 延期 | `batch-3-node26-final-check.md` |
| S1-04 | 按系统级计划执行 VoiceOver/NVDA 读屏与操作验收，修复并复测后签收。 | 无障碍 QA/人工审核负责人 | 延期 | `sprint-plan.md`、`story-1-2-acceptance.md` |
| S1-05 | 为本人租借历史与管理员账务事件列表实现稳定游标分页，测试超过 100 条后的可发现性和稳定排序。 | Rental/账单开发负责人 | 延期 | `deferred-work.md`、Epic 3 Review Triage |
| S1-06 | 在 Story 8.2 接入真实通知消费者，验证领取/重试、去重、投递前状态重验和送达记录。 | 通知 Story 负责人 | Sprint 2 依赖 | `deferred-work.md`、`epic-2-independent-review.md` |
| S1-07 | Sprint 2 按 S2-A/B/C 集成门槛执行真实 PostgreSQL 竞态、Worker 恢复、账务全量对账与开放门禁评审。 | Sprint 2 批次负责人 | Sprint 2 | `sprint-plan.md` |
| S1-08 | 为后续阶段创建明确基线标签/提交并在提交主题中包含 Story ID，确保复盘差异可按 Story 归因。 | 仓库维护负责人 | 流程改进 | 本文 Git 证据范围限制 |

## 行为验证

本轮未实际启动应用或重新执行端到端流程，也未重跑测试。结论引用已有记录：Story 1.1—1.5、Epic 2 批次及 Epic 3 批次的 PostgreSQL/浏览器测试输出和各自验收文档。读者可据对应记录区分测试已执行与本次未执行；本轮未把历史测试结果表述为新跑结果。

## 前次复盘跟进

未发现早先的 Epic/Sprint 复盘文档，也未在 `sprint-status.yaml` 中发现前次复盘行动项，故无可核对的前次行动项。

## 验收结论

**机器结论：rejected；标准：declared。** Sprint 1 的 13 个 Story 验收条件在 [sprint-plan.md](sprint-plan.md) 已声明。当前 `sprint-status.yaml` 记录 1.1、1.2 为 `done`，1.3—3.5 的 11 个 Story 为 `review`；按状态机定义，仍有 11 个未完成 Story。Epic 2/3 的独立评审和批次技术证据并不等同于集中人工验收，Epic 3 的集中验收记录亦明确五个 Story 均为 `review`。因此 Sprint 1 目前未达到完成定义，且不得将普通用户正式开放视为已批准。[sprint-status.yaml](sprint-status.yaml)；[Epic 3 批次验收](epic-3-batch-acceptance.md)

该结论不否认已记录的真实 PG 并发、账务和恢复测试成果；它说明 Sprint 的交付状态仍待人工审核和延期验收闭合。用户后续人工决定可覆盖本机器结论，但本复盘不代替该决定。

## 开放问题

- 共享数据库凭据身份绑定采用何种技术路线，以及库外失败审计的持久化和告警方案，需要系统级安全/架构验收决定。
- 列表分页的目标保留规模和正式开放前验证数据量，应在对应实现 Story 中确定并以实测验证。
- Story 1.2 的读屏测试环境、支持的浏览器/软件组合及具体验收人需依照 Sprint 2 系统级验收安排落定。
