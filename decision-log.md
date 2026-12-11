# GRIDLINE 决策日志

本日志记录仓库现有证据可追溯的**人工产品与流程决策**。课程格式采用 D-001 至 D-018，编号与旧短编号 D01 至 D18 逐一对应。标记“否决/实质修改”的条目表示来源明确记载人工覆盖旧提案或否决原型；其余是人工确认。各 `.memlog.md` 多为追加式摘要，单条原话、精确日期和当时完整 AI 提案若未保存，均标为**待核**。文档同步仅证明规则入稿，不等于功能实现或人工验收。

## 人工否决或实质修改 AI 提案

### D-001 日期待核 自选服务器取代自动匹配与等待队列
- **触发** Product Brief，归档第 8–9 条。会话精确轮次待核。早期方案包含自动匹配、排队重试与固定时段预约。
- **智能体的建议** 按阶段实现即时租借、自动匹配、等待队列，再加预约冲突处理。 归档中的理由或缺口为「当时的取舍理由未留原话」。
- **人工判断与依据** 关联 FR-1/3/4。用户改为自主选服务器的小时即时租借与按天模式；资源不足时自行改选或放弃，以控制复杂度。**实质修改**。
- **结果** 自动改配与等待队列退出现行范围。
- **事后验证** [Brief 记忆](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/.memlog.md) 的 override 记录和 [PRD](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/prd.md) 现行范围一致；最初对话原文待核。

### D-002 日期待核 新增额立即替换旧增额
- **触发** Product Brief，归档第 16–17 条。会话精确轮次待核。旧增额未到期时再次批准。
- **智能体的建议** 早期理解为较早审批结果优先，新结果不立即覆盖。 归档中的理由或缺口为「保留较早审批的原始理由未归档」。
- **人工判断与依据** 关联 FR-6/20，AD-4。用户用“基础 2＋新批准 2＝4”纠正旧结果优先，后明确最新增额替换、不叠加。**否决旧规则**。
- **结果** 旧增额被新批准值取代。
- **事后验证** [Brief 记忆](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/.memlog.md) 连续 override/decision 与 [PRD](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/prd.md) 配额规则一致；原对话措辞待核。 [Story 2.2 验收](./_bmad-output/implementation-artifacts/story-2-2-acceptance.md) 核对了增额替换与月末截止。

### D-003 日期待核 独立产品规划取代课程规模裁剪
- **触发** Product Brief，两条 override。会话精确轮次待核。早期草稿以课程背景、人员和固定周期限制首版范围。
- **智能体的建议** 镜像、环境能力按课程规模裁剪，具体版本安排当时未定。 归档中的理由或缺口为「受早期草稿的课程人数与工期约束」。
- **人工判断与依据** 关联 FR-10/16。用户要求按独立完整产品、用户价值和依赖规划，不以四人四周删减功能。**实质修改**。
- **结果** 个人镜像和预设模板等纳入当前核心，迁移和交互式助手后置。
- **事后验证** [Brief 记忆](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/.memlog.md) 两条 override 及 [Brief](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/brief.md)；具体原草稿待核。

### D-004 日期待核 取消未来预约与容量日历
- **触发** PRD，归档第 7、69 条。会话精确轮次待核。早期 PRD 为按天自然日预约、共享未来容量日历与预约优先级。
- **智能体的建议** 保留未来预约并按自然日整段确认。 归档中的理由或缺口为「原方案按自然日计算未来预约容量」。
- **人工判断与依据** 关联 FR-4，AD-15。用户改为小时和日租均只购买当前可用资源；日租从成交起按连续 24 小时块。**否决旧方案**。
- **结果** 未来预约、逐日余量和相关 FR 作废。
- **事后验证** [PRD 记忆](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md) 的 override 与 [Sprint 规划](./_bmad-output/implementation-artifacts/sprint-plan.md) 当前基线一致；源会话精确日期待核。 [Story 4.1 验收](./_bmad-output/implementation-artifacts/story-4-1-acceptance.md) 核对当前容量及 24 小时日块。

### D-005 日期待核 小时滚动秒费取代整小时预购/手动续期
- **触发** PRD，归档第 17、42–44 条。会话精确轮次待核。固定小时终点和手动续期会打断持续计算。
- **智能体的建议** 原 PRD 规定整小时购买、原结束前手动确认续期。 归档中的理由或缺口为「以整小时预购给定确定的旧结束边界」。
- **人工判断与依据** 关联 FR-3/11，AD-8。用户要求按实际秒数比例收费并自动持续使用。**实质修改**。
- **结果** 小时滚动资金保障属于原订单。
- **事后验证** [PRD 记忆](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md) 的 override 和 [PRD](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/prd.md)； [Story 3.3 验收](./_bmad-output/implementation-artifacts/story-3-3-acceptance.md) 核对秒费和滚动资金预留。

### D-006 日期待核 降额不强停已有正常租借
- **触发** PRD，两版增额到期决定。会话精确轮次待核。临时 GPU 增额到期或低额替换后，占用可能超过新上限。
- **智能体的建议** 旧 PRD 提案在到期时终止超额小时租借。 归档中的理由或缺口为「试图在降额时立刻消除超额占用，原始理由待核」。
- **人工判断与依据** 关联 FR-5，AD-4。用户要求已确认的正常小时/日租继续，限制新增直至占用回到额度。**否决强停**。
- **结果** 既有权益受保护。
- **事后验证** [PRD 记忆](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md) 先载旧 decision、后载覆盖 decision；[架构记忆](./_bmad-output/planning-artifacts/architecture/architecture-gpu-rental-system-2026-11-25/.memlog.md) AD-4 同步。 [Story 2.3 验收](./_bmad-output/implementation-artifacts/story-2-3-acceptance.md) 给出额度权益边界。

### D-007 日期待核 空闲回收采用综合信号
- **触发** PRD、架构，两版空闲信号和 AD-9。会话精确轮次待核。小时闲置回收规则会影响正常实验。
- **智能体的建议** 旧文本以连续 5 小时“未使用 GPU 显存”判断。 归档中的理由或缺口为「以显存作为可观测信号，完整理由待核」。
- **人工判断与依据** 关联 FR-8/21，AD-9。用户要求综合模拟 GPU 计算利用率、计算活动和连续时长；缺测不得误回收。**实质修改**。
- **结果** 仅有效观察达到 5 小时才回收小时租借。
- **事后验证** [PRD 记忆](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md) 两版记录、[架构记忆](./_bmad-output/planning-artifacts/architecture/architecture-gpu-rental-system-2026-11-25/.memlog.md) AD-9； [Story 8.1 验收](./_bmad-output/implementation-artifacts/story-8-1-acceptance.md) 与人工复验汇总给出有效空闲及缺测边界。

### D-008 日期待核 极简灰阶方向取代蓝色主视觉
- **触发** UX，归档第 7、10 条。会话精确轮次待核。UX 初稿建议浅色蓝色主操作的响应式控制台。
- **智能体的建议** 以蓝色为主要视觉。 归档中的理由或缺口为「具体选用蓝色的理由待核」。
- **人工判断与依据** 关联 NFR-7。用户指定 Linear 为主、Vercel 控制台为辅，黑白灰和低饱和强调色，浅深主题及紧凑导航。**否决旧视觉方向**。
- **结果** 视觉方向重定。
- **事后验证** [UX 记忆](./_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/.memlog.md) assumption/override；最终视觉又经后续 V4 演进，不能把初次方向视作最终逐像素签收。

### D-009 日期待核 首版高保真原型未通过
- **触发** UX，归档第 12 条。会话精确轮次待核。`mockups/console.html` 完成首轮高保真演示。
- **智能体的建议** 提交该版本供集中视觉审核；其为模拟原型。 归档中的理由或缺口为「用高保真稿检查工作台与市场的视觉表达」。
- **人工判断与依据** 关联 NFR-7，项目上下文规则 11。用户未通过其视觉，要求保留旧文件并制作 V2，先重做工作台和市场。**明确否决**。
- **结果** 新增 `console-visual-v2.html`，后继续 V3/V4。
- **事后验证** [UX 记忆](./_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/.memlog.md) change 记录及 [V2](./_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console-visual-v2.html) 文件；用户的逐项视觉理由待核。

### D-010 日期待核 MD-12 取消主动续期与租期内改规格
- **触发** PRD、架构，归档第 17–19、87 条与 MD-12。会话精确轮次待核。此前 PRD/UX/架构仍有日租延长与变规格问题。
- **智能体的建议** 历史方案保留按天续期、新增日块和资源净增校验。 归档中的理由或缺口为「旧方案试图在原规格下连续使用并只校验新增量」。
- **人工判断与依据** 关联 FR-3/4，AD-15。用户最终取消所有主动续期及租期内改规格；结束后按届时资源重新即时购买，旧订单无优先权。**否决旧方案**。
- **结果** PRD、Brief、UX、V4、架构同步；小时滚动预留仍属原订单。
- **事后验证** [PRD 记忆](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md) MD-12、[架构记忆](./_bmad-output/planning-artifacts/architecture/architecture-gpu-rental-system-2026-11-25/.memlog.md) AD-15、[Sprint 规划](./_bmad-output/implementation-artifacts/sprint-plan.md) 基线。

## 其他人工确认

### D-011 日期待核 配额审批与购买分离
- **触发** Product Brief、PRD，配额与购买边界归档。会话精确轮次待核。超额请求可能被误建为待审租借并占资源。
- **智能体的建议** 此前曾有“配额内自动审批、超额人工审批”的租借耦合方案。 归档中的理由或缺口为「早期把审批作为超额租借的处理步骤，原始理由待核」。
- **人工判断与依据** 关联 FR-5/6/20，AD-4。用户确认增额在配额页单独申请，不绑服务器、不建订单、不预占、不扣费；超额购买直接拒绝。
- **结果** 审批只改变个人额度。
- **事后验证** [Brief 记忆](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/.memlog.md) 早期方案和 [PRD 记忆](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md) 后续 decision； [Story 2.1 验收](./_bmad-output/implementation-artifacts/story-2-1-acceptance.md) 核对增额申请不建立订单。

### D-012 日期待核 三模式实例数据统一保留且免费
- **触发** PRD，保留权益 decision。会话精确轮次待核。租借结束后的 CPU、内存、存储与实例数据权益需定界。
- **智能体的建议** 源记录未保存完整备选方案，待核。 归档中的理由或缺口为「原始理由待核」。
- **人工判断与依据** 关联 FR-15，AD-5/7。用户确认三模式结束均释放计算资源，仅原实例存储与数据连续保留 15×24 小时；保留期免费。
- **结果** 存储继续占容量，不产生模拟存储费。
- **事后验证** [PRD 记忆](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md) 相关 decision 与 [Story 6.1 开发自测](./_bmad-output/implementation-artifacts/story-6-1-acceptance.md) 的 PostgreSQL 结果； [Story 6.1 验收](./_bmad-output/implementation-artifacts/story-6-1-acceptance.md) 已归档独立验收。

### D-013 日期待核 基础 GPU 并发配额定为 2
- **触发** PRD，基础额度 decision/change。会话精确轮次待核。Brief 中“基础 2 张”原只是示例。
- **智能体的建议** 具体基础上限提案原文未保存，待核。 归档中的理由或缺口为「原始理由待核」。
- **人工判断与依据** 关联 FR-5/6，AD-4。用户正式确认每位学生基础并发 2 张，生效增额另加，历史增额不叠加。
- **结果** PRD 固定上限口径。
- **事后验证** [PRD 记忆](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md) decision/change； [Story 2.2 验收](./_bmad-output/implementation-artifacts/story-2-2-acceptance.md) 给出基础配额和增额计算。

### D-014 日期待核 架构六项技术路线
- **触发** 架构，§1 评审及技术路线 decision/event。会话精确轮次待核。架构草稿提出模块化单体及前后端、数据库、Worker 方案待集中审核。
- **智能体的建议** 模块化单体、React/TypeScript/Vite、NestJS、PostgreSQL、数据库驱动 Worker、显式 SQL 核心仓储。 归档中的理由或缺口为「采用共享事务控制一致性并减少独立基础设施，六项见方案设计」。
- **人工判断与依据** 关联 ADR-001–006，NFR-1/4。用户集中确认六项，Node.js 26 LTS 保留；逐项取舍理由见方案文件，用户原话待核。
- **结果** 架构脊柱定稿并作为实现基线。
- **事后验证** [架构记忆](./_bmad-output/planning-artifacts/architecture/architecture-gpu-rental-system-2026-11-25/.memlog.md) decision/event 与 [方案设计](./_bmad-output/planning-artifacts/architecture/architecture-gpu-rental-system-2026-11-25/SOLUTION-DESIGN.md)； [架构 ADR 表](./_bmad-output/planning-artifacts/architecture.md) 对照六项备选及取舍。课堂评审机器仍需验证。

### D-015 日期待核 V4 为正式前端实现基准
- **触发** Sprint 规划，前端实施约束补充。会话精确轮次待核。前端 Story 需要从高保真原型迁移。
- **智能体的建议** 若曾建议将 V4 当普通参考，来源未记录，待核。 归档中的理由或缺口为「原始理由待核」。
- **人工判断与依据** 关联 NFR-7，项目上下文规则 11。用户确认 V4 是正式视觉与交互基准，页面、令牌、布局与交互应继承；模拟数据可替换真实 API。
- **结果** 各前端 Story 须同视口同主题截图对照。
- **事后验证** [Sprint 规划](./_bmad-output/implementation-artifacts/sprint-plan.md) “前端实施约束补充”、[AGENTS.md](./AGENTS.md) 及 Story 6.1 的 16 张对照图； [人工验收汇总](./_bmad-output/implementation-artifacts/manual-acceptance-2026-12-11.md) 记录后续实际页面验收。

### D-016 日期待核 两 Sprint 与分批人工审核
- **触发** Sprint 规划，人工流程决策记录。会话精确轮次待核。9 Epic、31 Story 需设内部验收与正式开放边界。
- **智能体的建议** 具体原始方案未记录，待核。 归档中的理由或缺口为「原始理由待核」。
- **人工判断与依据** 关联 NFR-1/4/5，项目上下文规则 12。用户确认 Sprint 1 小时链只做内部闭环，Sprint 2 汇合三模式与运营保障；后又以风险分级和批次审核代替逐 Story 人工停点。
- **结果** 普通 Story 可在前置满足后连续开发，高风险 Story 要不同上下文独立评审，批次末人工审核。
- **事后验证** [Sprint 规划](./_bmad-output/implementation-artifacts/sprint-plan.md) “迭代边界”和“人工流程决策记录”、[AGENTS.md](./AGENTS.md)；各 Story 实际状态须以 sprint-status 另核。 [Sprint Status](./_bmad-output/implementation-artifacts/sprint-status.yaml) 与人工验收汇总记录最终结果。

### D-017 2026-12-11 模板发布失败提示补充字段规则（人工修改）

- **触发** Story 7.1 人工验收。本次对话以问题「管理员发布新模板时……有什么要求吗？」定位。用户亲测 Story 7.1 管理员发布模板，实际收到「模板代码、标题或发布原因无效」，需要另问具体填写要求。
- **智能体的建议** 发布表单显示示例占位文字，提交后统一显示后端的通用错误。先前实现的具体取舍理由未记录。原页面可由提交 `93fa217` 中的 `apps/web/src/templates.tsx` 核对。
- **人工判断与依据** 用户要求原话为「那应该要简单提示一下吧。（把人工审核的部分加进去）」 对应 FR-10 和 NFR-7。字段错误可直接看见规则并修正。
- **结果** 在字段下常驻显示允许字符或长度，提交时标记第一个不符合要求的字段并说明规则。
- **事后验证** 修订版纳入 2026-12-11 用户确认通过的常规验收范围。 [Story 7.1 验收记录](./_bmad-output/implementation-artifacts/story-7-1-acceptance.md)

### D-018 2026-12-11 通知中心侧边栏显示未读数（人工修改）

- **触发** Story 8.2 人工验收。本次对话以用户提出未读数的发言定位。用户继续验收时指出，侧边栏的通知中心入口应显示未读数量。
- **智能体的建议** 侧栏入口只有铃铛和文字。未读状态需要进入通知中心逐条查看。旧设计理由未记录。可由提交 `546322b` 中的 `apps/web/src/main.tsx` 核对。
- **人工判断与依据** 用户要求原话为「你这个通知中心侧边栏应该也要显示未读信息的个数吧，用红色小圈包含数字的大众方式。」 对应 FR-22 和 NFR-7，入口直接呈现当前用户的未读数量。
- **结果** 学生和管理员侧栏显示当前账号全量未读通知的红色数字角标，标记已读后更新。超过 99 条时显示 `99+`，无未读时隐藏。
- **事后验证** 修订版纳入 2026-12-11 用户确认通过的常规验收范围。 [Story 8.2 验收记录](./_bmad-output/implementation-artifacts/story-8-2-acceptance.md)

## 可核对的人工覆盖证据

可优先抽查 D-002、D-004、D-009 的历史覆盖，以及 D-017、D-018 的本轮原话与代码差异。[本轮关键对话摘录](./_bmad-output/implementation-artifacts/ai-session-evidence.md)

下表逐条对照仓库保存的早期提案/草稿、标为用户 `override` 或明确未通过的归档记录，以及定稿结果。它证明文档中有**至少 7 个不同的人工否决或实质修改记录**；归档摘要没有保存完整原始对话，不能据此编造逐字 AI 原文、精确发言时间或用户在本轮再次确认的结论。用户本轮表示记不清旧会话，故本表是**仓库证据核对**，不是新的人工签字。

| 条目 | 先前输出/提案 | 人工覆盖记录 | 定稿落点 | 证据强度 |
| --- | --- | --- | --- | --- |
| D-001 | 自动匹配、等待队列、固定时段预约 | [Brief 记忆](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/.memlog.md) 第 8–9 条：用户改为自主选服务器 | [Brief](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/brief.md) 的现行范围 | 明确 `override`，无逐字原始对话 |
| D-002 | 旧审批结果优先，新批准增额暂不生效 | [Brief 记忆](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/.memlog.md) 第 16–17 条：用户纠正并确定最新增额替换 | [PRD](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/prd.md) 配额规则 | 明确 `override`，旧提案仅见摘要 |
| D-004 | 未来自然日预约及共享容量日历 | [PRD 记忆](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md) 第 7、69 条：用户取消预约改即时购买 | [Brief](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/brief.md) 双模式边界 | 旧提案和 `override` 均存档 |
| D-005 | 整小时预购、到期前手动续期 | [PRD 记忆](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md) 第 17、42–44 条：用户改为按实际秒数自动持续 | [Brief](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/brief.md) 小时计费 | 旧规则及明确 `override` 均存档 |
| D-008 | 浅色蓝色主操作的 UX 初稿 | [UX 记忆](./_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/.memlog.md) 第 7、10 条：用户改为极简灰阶为主 | [UX 设计](./_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/DESIGN.md) 后续视觉演进 | AI `assumption` 与用户 `override` 均存档；非最终逐像素签收 |
| D-009 | 首版 `console.html` 高保真原型 | [UX 记忆](./_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/.memlog.md) 第 12 条：用户未通过，要求保留旧版并做 V2 | [旧版](./_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console.html)、[V2](./_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console-visual-v2.html) | 明确未通过及两版文件，具体口头理由未存 |
| D-010 | 日租延长和租期内变更规格 | [PRD 记忆](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md) 第 17–19、87 条：用户以 MD-12 取消 | [Brief](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/brief.md) 当前范围 | 旧规则及后续人工覆盖均存档 |

提交前如需教师检查“人工”真实性，应由用户查看这些条目并提供可用的原始聊天截图或导出记录；没有保存的原话保持“待核”，不得补写为引语。D-003、D-006、D-007 仍列在上文候选，不用于本表的七条保守计数。

## 本轮开发判断，尚非人工决策

Story 6.1 自测未发现数据库结束事务缺口，因此开发者未新增迁移，只补独立测试与展示。这是 AI 实施判断，见 [开发自测记录](./_bmad-output/implementation-artifacts/story-6-1-acceptance.md)；**人工接受、修改或否决均待核**，不计入 D-001–D-018。

截至 2026-12-11，本文件列有 18 条决策。D-001、D-002、D-004、D-005、D-008、D-009、D-010 有七条历史人工否决或实质修改的归档线索，原始对话待核。D-017、D-018 有本轮人工作业验收反馈原话和修改前后的代码证据。D-003、D-006、D-007 仍为候选。
