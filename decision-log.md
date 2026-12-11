# GRIDLINE 决策日志

本日志记录 18 条可追溯的人工产品与流程决策。每条按触发、智能体的建议、人工判断与依据、结果、事后验证记录。

D-001、D-002、D-004、D-005、D-008、D-009、D-010 有历史人工覆盖归档。D-017、D-018 有本轮反馈与代码证据。历史会话的日期、轮次和原话以各条可查的归档为准。

## D-001 日期待核 自选服务器取代自动匹配与等待队列

- **触发** Product Brief，归档第 8–9 行。会话精确轮次待核。早期方案包含自动匹配、排队重试与固定时段预约。
- **智能体的建议** 按阶段实现即时租借、自动匹配、等待队列，再加预约冲突处理。原始取舍理由未存。
- **人工判断与依据** 关联 FR-1/3/4。用户改为自主选择服务器，按小时即时租借或按天预约。资源不足时由用户改选或放弃，以控制复杂度。按天预约后来由 D-004 改为即时购买。**实质修改**。 [Brief 记忆](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/.memlog.md) 第 8–9 行明确记为 `override`，原始对话待核。
- **结果** 自动改配与等待队列退出现行范围。 当前范围已写入 [Brief](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/brief.md)。
- **事后验证** [PRD](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/prd.md) 的现行范围与覆盖决定一致。

## D-002 日期待核 新增额立即替换旧增额

- **触发** Product Brief，归档第 16–17 行。会话精确轮次待核。旧增额未到期时再次批准。
- **智能体的建议** 早期理解为较早审批结果优先，新结果不立即覆盖。沿用较早审批的理由未归档。
- **人工判断与依据** 关联 FR-6/20，AD-4。用户用“基础 2＋新批准 2＝4”纠正旧结果优先，后明确最新增额替换、不叠加。**否决旧规则**。 [Brief 记忆](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/.memlog.md) 第 16–17 行有明确的 `override` 和后续 `decision`，旧提案仅见摘要，原对话措辞待核。
- **结果** 旧增额被新批准值取代。 替换规则已写入 [PRD](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/prd.md)。
- **事后验证** [Story 2.2 验收](./_bmad-output/implementation-artifacts/story-2-2-acceptance.md) 核对了增额替换及月末截止。

## D-003 日期待核 独立产品规划取代课程规模裁剪

- **触发** Product Brief，两条 override。会话精确轮次待核。早期草稿以课程背景、人员和固定周期限制首版范围。
- **智能体的建议** 早期草稿按课程人数和工期讨论首版范围，镜像及环境功能的版本安排当时待定。
- **人工判断与依据** 关联 FR-10/16。用户要求按独立完整产品、用户价值和依赖规划，不以四人四周删减功能。**实质修改**。
- **结果** 个人镜像和预设模板等纳入当前核心，迁移和交互式助手后置。
- **事后验证** [Brief 记忆](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/.memlog.md) 两条 override 及 [Brief](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/brief.md)；具体原草稿待核。

## D-004 日期待核 取消未来预约与容量日历

- **触发** PRD，归档第 7、69 行。会话精确轮次待核。早期 PRD 为按天自然日预约、共享未来容量日历与预约优先级。
- **智能体的建议** 保留未来预约并按自然日整段确认，以自然日作为未来预约容量的计算单位。
- **人工判断与依据** 关联 FR-4，AD-15。用户改为小时和日租均只购买当前可用资源；日租从成交起按连续 24 小时块。**否决旧方案**。 [PRD 记忆](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md) 第 7、69 行保留旧提案与 `override`，源会话精确日期待核。
- **结果** 未来预约、逐日余量和相关 FR 作废。 [Brief](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/brief.md) 的双模式边界与 [Sprint 规划](./_bmad-output/implementation-artifacts/sprint-plan.md) 基线已同步。
- **事后验证** [Story 4.1 验收](./_bmad-output/implementation-artifacts/story-4-1-acceptance.md) 核对当前容量及 24 小时日块。

## D-005 日期待核 小时滚动秒费取代整小时预购/手动续期

- **触发** PRD，归档第 17、42–44 行。会话精确轮次待核。固定小时终点和手动续期会打断持续计算。
- **智能体的建议** 原 PRD 规定整小时购买、原结束前手动确认续期，以购买的整小时数确定结束时刻。
- **人工判断与依据** 关联 FR-3/11，AD-8。用户要求按实际秒数比例收费并自动持续使用。**实质修改**。 [PRD 记忆](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md) 第 17、42–44 行保留旧规则和明确的 `override`。
- **结果** 小时滚动资金保障属于原订单。 规则已写入 [Brief](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/brief.md) 的小时计费和 [PRD](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/prd.md)。
- **事后验证** [Story 3.3 验收](./_bmad-output/implementation-artifacts/story-3-3-acceptance.md) 核对秒费和滚动资金预留。

## D-006 日期待核 降额不强停已有正常租借

- **触发** PRD，两版增额到期决定。会话精确轮次待核。临时 GPU 增额到期或低额替换后，占用可能超过新上限。
- **智能体的建议** 旧 PRD 提案在到期时终止超额小时租借，以立即消除超额占用。原始理由待核。
- **人工判断与依据** 关联 FR-5，AD-4。用户要求已确认的正常小时/日租继续，限制新增直至占用回到额度。**否决强停**。
- **结果** 既有权益受保护。
- **事后验证** [PRD 记忆](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md) 先载旧 decision、后载覆盖 decision；[架构记忆](./_bmad-output/planning-artifacts/architecture/architecture-gpu-rental-system-2026-11-25/.memlog.md) AD-4 同步。 [Story 2.3 验收](./_bmad-output/implementation-artifacts/story-2-3-acceptance.md) 给出额度权益边界。

## D-007 日期待核 空闲回收采用综合信号

- **触发** PRD、架构，两版空闲信号和 AD-9。会话精确轮次待核。小时闲置回收规则会影响正常实验。
- **智能体的建议** 旧文本以连续 5 小时“未使用 GPU 显存”判断，以显存作为观测信号。完整理由待核。
- **人工判断与依据** 关联 FR-8/21，AD-9。用户要求综合模拟 GPU 计算利用率、计算活动和连续时长；缺测不得误回收。**实质修改**。
- **结果** 仅有效观察达到 5 小时才回收小时租借。
- **事后验证** [PRD 记忆](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md) 两版记录、[架构记忆](./_bmad-output/planning-artifacts/architecture/architecture-gpu-rental-system-2026-11-25/.memlog.md) AD-9； [Story 8.1 验收](./_bmad-output/implementation-artifacts/story-8-1-acceptance.md) 与人工复验汇总给出有效空闲及缺测边界。

## D-008 日期待核 极简灰阶方向取代蓝色主视觉

- **触发** UX，归档第 7、10 行。会话精确轮次待核。UX 初稿建议浅色蓝色主操作的响应式控制台。
- **智能体的建议** 以蓝色为主要视觉。选色理由未归档。
- **人工判断与依据** 关联 NFR-7。用户指定 Linear 为主、Vercel 控制台为辅，黑白灰和低饱和强调色，浅深主题及紧凑导航。**否决旧视觉方向**。 [UX 记忆](./_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/.memlog.md) 第 7、10 行分别记录 AI 的 `assumption` 与用户的 `override`。
- **结果** 视觉方向重定。 后续视觉演进见 [UX 设计](./_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/DESIGN.md)。
- **事后验证** 设计记录显示灰阶方向延续至 V4 的迭代过程，最终逐像素签收需另见对应版本的验收记录。

## D-009 日期待核 首版高保真原型未通过

- **触发** UX，归档第 12 条。会话精确轮次待核。`mockups/console.html` 完成首轮高保真演示。
- **智能体的建议** 提交首版模拟原型供集中审核，用高保真稿检查工作台和市场的视觉表达。
- **人工判断与依据** 关联 NFR-7，项目上下文规则 11。用户未通过其视觉，要求保留旧文件并制作 V2，先重做工作台和市场。**明确否决**。 [UX 记忆](./_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/.memlog.md) 第 12 行明确记载未通过及重做要求，逐项视觉理由待核。
- **结果** 保留 [首版原型](./_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console.html)，新增 [V2 原型](./_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console-visual-v2.html)，后续继续迭代 V3 和 V4。
- **事后验证** 仓库同时保留首版与 V2，可对照核查旧稿保留和 V2 重做是否落实。

## D-010 日期待核 MD-12 取消主动续期与租期内改规格

- **触发** PRD、架构，归档第 17–19、87 行与 MD-12。会话精确轮次待核。此前 PRD/UX/架构仍有日租延长与变规格问题。
- **智能体的建议** 历史方案保留按天续期、新增日块和资源净增校验，以便在原规格下连续使用，并仅校验新增资源量。
- **人工判断与依据** 关联 FR-3/4，AD-15。用户最终取消所有主动续期及租期内改规格；结束后按届时资源重新即时购买，旧订单无优先权。**否决旧方案**。 [PRD 记忆](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md) 第 17–19、87 行保留旧规则及 MD-12 的后续人工覆盖。
- **结果** PRD、Brief、UX、V4、架构同步；小时滚动预留仍属原订单。 现行范围见 [Brief](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/brief.md)。
- **事后验证** [架构记忆](./_bmad-output/planning-artifacts/architecture/architecture-gpu-rental-system-2026-11-25/.memlog.md) 的 AD-15 和 [Sprint 规划](./_bmad-output/implementation-artifacts/sprint-plan.md) 基线均反映 MD-12。

## D-011 日期待核 配额审批与购买分离

- **触发** Product Brief、PRD，配额与购买边界归档。会话精确轮次待核。超额请求可能被误建为待审租借并占资源。
- **智能体的建议** 此前曾有“配额内自动审批、超额人工审批”的租借耦合方案，将审批放在超额租借流程中。原始理由待核。
- **人工判断与依据** 关联 FR-5/6/20，AD-4。用户确认增额在配额页单独申请，不绑服务器、不建订单、不预占、不扣费；超额购买直接拒绝。
- **结果** 审批只改变个人额度。
- **事后验证** [Brief 记忆](./_bmad-output/planning-artifacts/briefs/brief-gpu-rental-system-2026-11-25/.memlog.md) 早期方案和 [PRD 记忆](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md) 后续 decision； [Story 2.1 验收](./_bmad-output/implementation-artifacts/story-2-1-acceptance.md) 核对增额申请不建立订单。

## D-012 日期待核 三模式实例数据统一保留且免费

- **触发** PRD，保留权益 decision。会话精确轮次待核。租借结束后的 CPU、内存、存储与实例数据权益需定界。
- **智能体的建议** 原始备选方案及理由未归档。
- **人工判断与依据** 关联 FR-15，AD-5/7。用户确认三模式结束均释放计算资源，仅原实例存储与数据连续保留 15×24 小时；保留期免费。
- **结果** 存储继续占容量，不产生模拟存储费。
- **事后验证** [PRD 记忆](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md) 保留相关 `decision`。[Story 6.1 验收](./_bmad-output/implementation-artifacts/story-6-1-acceptance.md) 归档了 PostgreSQL 自测与独立验收。开发 Agent 在自测中未发现数据库结束事务缺口，因此沿用既有迁移并补充独立测试与展示。该实施判断的人工接受、修改或否决均待核，人工覆盖计数只依据上方产品决策的证据。

## D-013 日期待核 基础 GPU 并发配额定为 2

- **触发** PRD，基础额度 decision/change。会话精确轮次待核。Brief 中“基础 2 张”原只是示例。
- **智能体的建议** 基础上限的原始提案及理由未归档。
- **人工判断与依据** 关联 FR-5/6，AD-4。用户正式确认每位学生基础并发 2 张，生效增额另加，历史增额不叠加。
- **结果** PRD 固定上限口径。
- **事后验证** [PRD 记忆](./_bmad-output/planning-artifacts/prds/prd-gpu-rental-system-2026-11-25/.memlog.md) decision/change； [Story 2.2 验收](./_bmad-output/implementation-artifacts/story-2-2-acceptance.md) 给出基础配额和增额计算。

## D-014 日期待核 架构六项技术路线

- **触发** 架构，§1 评审及技术路线 decision/event。会话精确轮次待核。架构草稿提出模块化单体及前后端、数据库、Worker 方案待集中审核。
- **智能体的建议** 模块化单体、React/TypeScript/Vite、NestJS、PostgreSQL、数据库驱动 Worker、显式 SQL 核心仓储。共享事务用于维持一致性，数据库驱动 Worker 减少独立基础设施。六项理由见方案设计。
- **人工判断与依据** 关联 ADR-001–006，NFR-1/4。用户集中确认六项，Node.js 26 LTS 保留；逐项取舍理由见方案文件，用户原话待核。
- **结果** 架构脊柱定稿并作为实现基线。
- **事后验证** [架构记忆](./_bmad-output/planning-artifacts/architecture/architecture-gpu-rental-system-2026-11-25/.memlog.md) decision/event 与 [方案设计](./_bmad-output/planning-artifacts/architecture/architecture-gpu-rental-system-2026-11-25/SOLUTION-DESIGN.md)； [架构 ADR 表](./_bmad-output/planning-artifacts/architecture.md) 对照六项备选及取舍。课堂评审机器仍需验证。

## D-015 日期待核 V4 为正式前端实现基准

- **触发** Sprint 规划，前端实施约束补充。会话精确轮次待核。前端 Story 需要从高保真原型迁移。
- **智能体的建议** 原始提案及理由未归档。现有记录保留了对 V4 实现基准的人工确认。
- **人工判断与依据** 关联 NFR-7，项目上下文规则 11。用户确认 V4 是正式视觉与交互基准，页面、令牌、布局与交互应继承；模拟数据可替换真实 API。
- **结果** 各前端 Story 须同视口同主题截图对照。
- **事后验证** [Sprint 规划](./_bmad-output/implementation-artifacts/sprint-plan.md) “前端实施约束补充”、[AGENTS.md](./AGENTS.md) 及 Story 6.1 的 16 张对照图； [人工验收汇总](./_bmad-output/implementation-artifacts/manual-acceptance-2026-12-11.md) 记录后续实际页面验收。

## D-016 日期待核 两 Sprint 与分批人工审核

- **触发** Sprint 规划，人工流程决策记录。会话精确轮次待核。9 Epic、31 Story 需设内部验收与正式开放边界。
- **智能体的建议** 具体的原始方案及理由未归档。
- **人工判断与依据** 关联 NFR-1/4/5，项目上下文规则 12。用户确认 Sprint 1 小时链只做内部闭环，Sprint 2 汇合三模式与运营保障；后又以风险分级和批次审核代替逐 Story 人工停点。
- **结果** 普通 Story 可在前置满足后连续开发，高风险 Story 要不同上下文独立评审，批次末人工审核。
- **事后验证** [Sprint 规划](./_bmad-output/implementation-artifacts/sprint-plan.md) “迭代边界”和“人工流程决策记录”、[AGENTS.md](./AGENTS.md)；各 Story 实际状态须以 sprint-status 另核。 [Sprint Status](./_bmad-output/implementation-artifacts/sprint-status.yaml) 与人工验收汇总记录最终结果。

## D-017 2026-12-11 模板发布失败提示补充字段规则（人工修改）

- **触发** Story 7.1 人工验收。本次对话以问题「管理员发布新模板时……有什么要求吗？」定位。用户亲测 Story 7.1 管理员发布模板，实际收到「模板代码、标题或发布原因无效」，需要另问具体填写要求。
- **智能体的建议** 发布表单显示示例占位文字，提交后统一显示后端的通用错误。先前实现的具体取舍理由未记录。原页面可由提交 `93fa217` 中的 `apps/web/src/templates.tsx` 核对。
- **人工判断与依据** 用户要求「那应该要简单提示一下吧」〔节选〕。对应 FR-10 和 NFR-7，表单应让用户直接看到填写规则并修正错误。见 [关键会话摘录](./_bmad-output/implementation-artifacts/ai-session-evidence.md)。
- **结果** 在字段下常驻显示允许字符或长度，提交时标记第一个不符合要求的字段并说明规则。
- **事后验证** 修订版纳入 2026-12-11 用户确认通过的常规验收范围。 [Story 7.1 验收记录](./_bmad-output/implementation-artifacts/story-7-1-acceptance.md)

## D-018 2026-12-11 通知中心侧边栏显示未读数（人工修改）

- **触发** Story 8.2 人工验收。本次对话以用户提出未读数的发言定位。用户继续验收时指出，侧边栏的通知中心入口应显示未读数量。
- **智能体的建议** 侧栏入口只有铃铛和文字。未读状态需要进入通知中心逐条查看。旧设计理由未记录。可由提交 `546322b` 中的 `apps/web/src/main.tsx` 核对。
- **人工判断与依据** 用户要求「你这个通知中心侧边栏应该也要显示未读信息的个数吧，用红色小圈包含数字的大众方式。」对应 FR-22 和 NFR-7，入口直接呈现当前用户的未读数量。见 [关键会话摘录](./_bmad-output/implementation-artifacts/ai-session-evidence.md)。
- **结果** 学生和管理员侧栏显示当前账号全量未读通知的红色数字角标，标记已读后更新。超过 99 条时显示 `99+`，无未读时隐藏。
- **事后验证** 修订版纳入 2026-12-11 用户确认通过的常规验收范围。 [Story 8.2 验收记录](./_bmad-output/implementation-artifacts/story-8-2-acceptance.md)
