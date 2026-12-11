# GRIDLINE 决策日志

本日志记录仓库现有证据可追溯的**人工产品与流程决策**。标记“否决/实质修改”的条目表示来源明确记载人工覆盖旧提案或否决原型；其余是人工确认。各 `.memlog.md` 多为追加式摘要，单条原话、精确日期和当时完整 AI 提案若未保存，均标为**待核**。文档同步仅证明规则入稿，不等于功能实现或人工验收。

## 人工否决或实质修改 AI 提案

### D01 自选服务器取代自动匹配与等待队列
- 触发：早期方案包含自动匹配、排队重试与固定时段预约。
- AI 建议：按阶段实现即时租借、自动匹配、等待队列，再加预约冲突处理。
- 人工判断与依据：用户改为自主选服务器的小时即时租借与按天模式；资源不足时自行改选或放弃，以控制复杂度。**实质修改**。
- 结果：自动改配与等待队列退出现行范围。事后验证：[Brief 记忆](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/.memlog.md) 的 override 记录和 [PRD](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/prd.md) 现行范围一致；最初对话原文待核。

### D02 新增额立即替换旧增额
- 触发：旧增额未到期时再次批准。
- AI 建议：早期理解为较早审批结果优先，新结果不立即覆盖。
- 人工判断与依据：用户用“基础 2＋新批准 2＝4”纠正旧结果优先，后明确最新增额替换、不叠加。**否决旧规则**。
- 结果：旧增额被新批准值取代。事后验证：[Brief 记忆](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/.memlog.md) 连续 override/decision 与 [PRD](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/prd.md) 配额规则一致；原对话措辞待核。

### D03 独立产品规划取代课程规模裁剪
- 触发：早期草稿以课程背景、人员和固定周期限制首版范围。
- AI 建议：镜像、环境能力按课程规模裁剪，具体版本安排当时未定。
- 人工判断与依据：用户要求按独立完整产品、用户价值和依赖规划，不以四人四周删减功能。**实质修改**。
- 结果：个人镜像和预设模板等纳入当前核心，迁移和交互式助手后置。事后验证：[Brief 记忆](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/.memlog.md) 两条 override 及 [Brief](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/brief.md)；具体原草稿待核。

### D04 取消未来预约与容量日历
- 触发：早期 PRD 为按天自然日预约、共享未来容量日历与预约优先级。
- AI 建议：保留未来预约并按自然日整段确认。
- 人工判断与依据：用户改为小时和日租均只购买当前可用资源；日租从成交起按连续 24 小时块。**否决旧方案**。
- 结果：未来预约、逐日余量和相关 FR 作废。事后验证：[PRD 记忆](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md) 的 override 与 [Sprint 规划](./_bmad-output/implementation-artifacts/sprint-plan.md) 当前基线一致；源会话精确日期待核。

### D05 小时滚动秒费取代整小时预购/手动续期
- 触发：固定小时终点和手动续期会打断持续计算。
- AI 建议：原 PRD 规定整小时购买、原结束前手动确认续期。
- 人工判断与依据：用户要求按实际秒数比例收费并自动持续使用。**实质修改**。
- 结果：小时滚动资金保障属于原订单。事后验证：[PRD 记忆](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md) 的 override 和 [PRD](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/prd.md)；实账验证需按 Story 3.x 证据另核。

### D06 降额不强停已有正常租借
- 触发：临时 GPU 增额到期或低额替换后，占用可能超过新上限。
- AI 建议：旧 PRD 提案在到期时终止超额小时租借。
- 人工判断与依据：用户要求已确认的正常小时/日租继续，限制新增直至占用回到额度。**否决强停**。
- 结果：既有权益受保护。事后验证：[PRD 记忆](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md) 先载旧 decision、后载覆盖 decision；[架构记忆](./_bmad-output/planning-artifacts/architecture/architecture-gpu-rental-system-2026-11-25/.memlog.md) AD-4 同步。运行态验收另核。

### D07 空闲回收采用综合信号
- 触发：小时闲置回收规则会影响正常实验。
- AI 建议：旧文本以连续 5 小时“未使用 GPU 显存”判断。
- 人工判断与依据：用户要求综合模拟 GPU 计算利用率、计算活动和连续时长；缺测不得误回收。**实质修改**。
- 结果：仅有效观察达到 5 小时才回收小时租借。事后验证：[PRD 记忆](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md) 两版记录、[架构记忆](./_bmad-output/planning-artifacts/architecture/architecture-gpu-rental-system-2026-11-25/.memlog.md) AD-9；真实监测验收待 Story 8.1。

### D08 极简灰阶方向取代蓝色主视觉
- 触发：UX 初稿建议浅色蓝色主操作的响应式控制台。
- AI 建议：以蓝色为主要视觉。
- 人工判断与依据：用户指定 Linear 为主、Vercel 控制台为辅，黑白灰和低饱和强调色，浅深主题及紧凑导航。**否决旧视觉方向**。
- 结果：视觉方向重定。事后验证：[UX 记忆](./_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/.memlog.md) assumption/override；最终视觉又经后续 V4 演进，不能把初次方向视作最终逐像素签收。

### D09 首版高保真原型未通过
- 触发：`mockups/console.html` 完成首轮高保真演示。
- AI 建议：提交该版本供集中视觉审核；其为模拟原型。
- 人工判断与依据：用户未通过其视觉，要求保留旧文件并制作 V2，先重做工作台和市场。**明确否决**。
- 结果：新增 `console-visual-v2.html`，后继续 V3/V4。事后验证：[UX 记忆](./_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/.memlog.md) change 记录及 [V2](./_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console-visual-v2.html) 文件；用户的逐项视觉理由待核。

### D10 MD-12 取消主动续期与租期内改规格
- 触发：此前 PRD/UX/架构仍有日租延长与变规格问题。
- AI 建议：历史方案保留按天续期、新增日块和资源净增校验。
- 人工判断与依据：用户最终取消所有主动续期及租期内改规格；结束后按届时资源重新即时购买，旧订单无优先权。**否决旧方案**。
- 结果：PRD、Brief、UX、V4、架构同步；小时滚动预留仍属原订单。事后验证：[PRD 记忆](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md) MD-12、[架构记忆](./_bmad-output/planning-artifacts/architecture/architecture-gpu-rental-system-2026-11-25/.memlog.md) AD-15、[Sprint 规划](./_bmad-output/implementation-artifacts/sprint-plan.md) 基线。

## 其他人工确认

### D11 配额审批与购买分离
- 触发：超额请求可能被误建为待审租借并占资源。
- AI 建议：此前曾有“配额内自动审批、超额人工审批”的租借耦合方案。
- 人工判断与依据：用户确认增额在配额页单独申请，不绑服务器、不建订单、不预占、不扣费；超额购买直接拒绝。
- 结果：审批只改变个人额度。事后验证：[Brief 记忆](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/.memlog.md) 早期方案和 [PRD 记忆](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md) 后续 decision；接口验收另核。

### D12 三模式实例数据统一保留且免费
- 触发：租借结束后的 CPU、内存、存储与实例数据权益需定界。
- AI 建议：源记录未保存完整备选方案，待核。
- 人工判断与依据：用户确认三模式结束均释放计算资源，仅原实例存储与数据连续保留 15×24 小时；保留期免费。
- 结果：存储继续占容量，不产生模拟存储费。事后验证：[PRD 记忆](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md) 相关 decision 与 [Story 6.1 开发自测](./_bmad-output/implementation-artifacts/story-6-1-acceptance.md) 的 PostgreSQL 结果；独立评审未完成。

### D13 基础 GPU 并发配额定为 2
- 触发：Brief 中“基础 2 张”原只是示例。
- AI 建议：具体基础上限提案原文未保存，待核。
- 人工判断与依据：用户正式确认每位学生基础并发 2 张，生效增额另加，历史增额不叠加。
- 结果：PRD 固定上限口径。事后验证：[PRD 记忆](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md) decision/change；具体配额测试另核。

### D14 架构六项技术路线
- 触发：架构草稿提出模块化单体及前后端、数据库、Worker 方案待集中审核。
- AI 建议：模块化单体、React/TypeScript/Vite、NestJS、PostgreSQL、数据库驱动 Worker、显式 SQL 核心仓储。
- 人工判断与依据：用户集中确认六项，Node.js 26 LTS 保留；逐项取舍理由见方案文件，用户原话待核。
- 结果：架构脊柱定稿并作为实现基线。事后验证：[架构记忆](./_bmad-output/planning-artifacts/architecture/architecture-gpu-rental-system-2026-11-25/.memlog.md) decision/event 与 [方案设计](./_bmad-output/planning-artifacts/architecture/architecture-gpu-rental-system-2026-11-25/SOLUTION-DESIGN.md)；部署结果待核。

### D15 V4 为正式前端实现基准
- 触发：前端 Story 需要从高保真原型迁移。
- AI 建议：若曾建议将 V4 当普通参考，来源未记录，待核。
- 人工判断与依据：用户确认 V4 是正式视觉与交互基准，页面、令牌、布局与交互应继承；模拟数据可替换真实 API。
- 结果：各前端 Story 须同视口同主题截图对照。事后验证：[Sprint 规划](./_bmad-output/implementation-artifacts/sprint-plan.md) “前端实施约束补充”、[AGENTS.md](./AGENTS.md) 及 Story 6.1 的 16 张对照图；人工视觉签收仍待批次审核。

### D16 两 Sprint 与分批人工审核
- 触发：9 Epic、31 Story 需设内部验收与正式开放边界。
- AI 建议：具体原始方案未记录，待核。
- 人工判断与依据：用户确认 Sprint 1 小时链只做内部闭环，Sprint 2 汇合三模式与运营保障；后又以风险分级和批次审核代替逐 Story 人工停点。
- 结果：普通 Story 可在前置满足后连续开发，高风险 Story 要不同上下文独立评审，批次末人工审核。事后验证：[Sprint 规划](./_bmad-output/implementation-artifacts/sprint-plan.md) “迭代边界”和“人工流程决策记录”、[AGENTS.md](./AGENTS.md)；各 Story 实际状态须以 sprint-status 另核。

### D17 模板发布失败提示补充字段规则（2026-12-11，人工修改）

- 触发：用户亲测 Story 7.1 管理员发布模板，实际收到「模板代码、标题或发布原因无效」，需要另问具体填写要求。
- AI 原实现：发布表单显示示例占位文字，提交后统一显示后端的通用错误。原页面可由提交 `93fa217` 中的 `apps/web/src/templates.tsx` 核对。
- 人工要求原话：「那应该要简单提示一下吧。（把人工审核的部分加进去）」
- 结果：在字段下常驻显示允许字符或长度，提交时标记第一个不符合要求的字段并说明规则。修订版纳入 2026-12-11 用户确认通过的常规验收范围。 [Story 7.1 验收记录](./_bmad-output/implementation-artifacts/story-7-1-acceptance.md)

### D18 通知中心侧边栏显示未读数（2026-12-11，人工修改）

- 触发：用户继续验收时指出，侧边栏的通知中心入口应显示未读数量。
- AI 原实现：侧栏入口只有铃铛和文字。未读状态需要进入通知中心逐条查看。可由提交 `546322b` 中的 `apps/web/src/main.tsx` 核对。
- 人工要求原话：「你这个通知中心侧边栏应该也要显示未读信息的个数吧，用红色小圈包含数字的大众方式。」
- 结果：学生和管理员侧栏显示当前账号全量未读通知的红色数字角标，标记已读后更新。超过 99 条时显示 `99+`，无未读时隐藏。修订版纳入 2026-12-11 用户确认通过的常规验收范围。 [Story 8.2 验收记录](./_bmad-output/implementation-artifacts/story-8-2-acceptance.md)

## 可核对的人工覆盖证据（2026-12-06 复核）

下表逐条对照仓库保存的早期提案/草稿、标为用户 `override` 或明确未通过的归档记录，以及定稿结果。它证明文档中有**至少 7 个不同的人工否决或实质修改记录**；归档摘要没有保存完整原始对话，不能据此编造逐字 AI 原文、精确发言时间或用户在本轮再次确认的结论。用户本轮表示记不清旧会话，故本表是**仓库证据核对**，不是新的人工签字。

| 条目 | 先前输出/提案 | 人工覆盖记录 | 定稿落点 | 证据强度 |
| --- | --- | --- | --- | --- |
| D01 | 自动匹配、等待队列、固定时段预约 | [Brief 记忆](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/.memlog.md) 第 8–9 条：用户改为自主选服务器 | [Brief](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/brief.md) 的现行范围 | 明确 `override`，无逐字原始对话 |
| D02 | 旧审批结果优先，新批准增额暂不生效 | [Brief 记忆](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/.memlog.md) 第 16–17 条：用户纠正并确定最新增额替换 | [PRD](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/prd.md) 配额规则 | 明确 `override`，旧提案仅见摘要 |
| D04 | 未来自然日预约及共享容量日历 | [PRD 记忆](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md) 第 7、69 条：用户取消预约改即时购买 | [Brief](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/brief.md) 双模式边界 | 旧提案和 `override` 均存档 |
| D05 | 整小时预购、到期前手动续期 | [PRD 记忆](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md) 第 17、42–44 条：用户改为按实际秒数自动持续 | [Brief](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/brief.md) 小时计费 | 旧规则及明确 `override` 均存档 |
| D08 | 浅色蓝色主操作的 UX 初稿 | [UX 记忆](./_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/.memlog.md) 第 7、10 条：用户改为极简灰阶为主 | [UX 设计](./_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/DESIGN.md) 后续视觉演进 | AI `assumption` 与用户 `override` 均存档；非最终逐像素签收 |
| D09 | 首版 `console.html` 高保真原型 | [UX 记忆](./_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/.memlog.md) 第 12 条：用户未通过，要求保留旧版并做 V2 | [旧版](./_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console.html)、[V2](./_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console-visual-v2.html) | 明确未通过及两版文件，具体口头理由未存 |
| D10 | 日租延长和租期内变更规格 | [PRD 记忆](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md) 第 17–19、87 条：用户以 MD-12 取消 | [Brief](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/brief.md) 当前范围 | 旧规则及后续人工覆盖均存档 |

提交前如需教师检查“人工”真实性，应由用户查看这些条目并提供可用的原始聊天截图或导出记录；没有保存的原话保持“待核”，不得补写为引语。D03、D06、D07 仍列在上文候选，不用于本表的七条保守计数。

## 本轮开发判断，尚非人工决策

Story 6.1 自测未发现数据库结束事务缺口，因此开发者未新增迁移，只补独立测试与展示。这是 AI 实施判断，见 [开发自测记录](./_bmad-output/implementation-artifacts/story-6-1-acceptance.md)；**人工接受、修改或否决均待核**，不计入上面的 16 条人工决定。

截至 2026-12-11，本文件列有 18 条决策。D01、D02、D04、D05、D08、D09、D10 有七条历史人工否决或实质修改的归档线索，原始对话待核。D17、D18 有本轮人工作业验收反馈原话和修改前后的代码证据。D03、D06、D07 仍为候选。
