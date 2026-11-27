# Epic 2 独立评审与批次验收报告（2026-11-27）

状态：Story 2.1—2.3 待集中人工审核；本记录不代表租借购买链或正式通知送达已验收。

## 实际操作入口

使用项目现有 Node.js v26.13.1 和已配置的 PostgreSQL；本轮已将 010—012 应用至本地 `gridline_dev`，并启动 `npm run dev:api` 与 `npm run dev:web`，Web 页面与 API CSRF 入口均返回 HTTP 200。浏览器登录后通过导航或 `http://127.0.0.1:5173/student/quota`（学生）、`http://127.0.0.1:5173/admin/approvals`（管理员）操作；市场摘要位于 `/student/market`。申请、撤回、批准和驳回均写入真实 PostgreSQL，预览入口仍独立。开发进程停止时可用 `npm run build`、`npm run dev:api`、`npm run dev:web` 重新启动。

## 验证结果

| Story | 功能与边界 | 证据 |
| --- | --- | --- |
| 2.1 | 基础 2 张；正整数和理由；本人申请/撤回、越权隐藏、同键幂等；待审不写服务器占用或钱包 | [2.1 验收](story-2-1-acceptance.md)，[V4/正式页浅色 1280](visual-evidence/story-2-1/react-light-1280.png)、[V4 对照](visual-evidence/story-2-1/v4-light-1280.png)，同目录深色与 655px |
| 2.2 | 同键并发只返回一项结果；异键二次审批与撤回竞争只一方成功；新批准替换旧增额；1 月 31 日、闰年 2 月末、跨年截止；审计、外发箱与受限角色 | [2.2 验收](story-2-2-acceptance.md)，[正式页浅色 1280](visual-evidence/story-2-2/react-light-1280.png)、[V4 对照](visual-evidence/story-2-2/v4-light-1280.png)，同目录深色与 655px |
| 2.3 | 服务端策略：小时成交点、日租已知完整区间、降额旧权益继续、超额拒绝新 GPU、独立无卡零占用；数据库微秒边界 | [2.3 验收](story-2-3-acceptance.md)，[超额正式页](visual-evidence/story-2-3/react-over-limit-light-1280.png)、[V4 对照](visual-evidence/story-2-3/v4-over-limit-light-1280.png) |

Node.js **v26.13.1**、真实 PostgreSQL 18 隔离测试库：`npm run lint`、`npm run typecheck`、`npm run build` 通过；`npm test` **45/45**、`npm run test:browser` **21/21**。视觉修正后 `tests/browser.quota.test.mjs` **1/1** 复测。测试执行过程中重写的 Epic 1 旧截图已恢复原版本。数据库迁移为增量 010→011→012，未下载新依赖。

## 独立评审与修复

- 首轮由不同上下文的盲审、边界审查和验证缺口审查覆盖全批次；逐项结论见 [批次规格的 Review Triage Log](spec-2-epic-gpu-quota.md)。已修复到期状态与页面定时刷新、审批理由残留、超百条历史游标、有限通知领取与失败重试、通知限定负载、权益无效时间及 PostgreSQL 微秒判断；补齐通过路径、市场增额和账户锁竞争测试。
- Story 2.2 高风险针对性复核：无剩余可触发阻断或中风险问题；独立核对幂等、账户→旧授权→申请锁序、撤回竞争、月末/闰年/跨年、受限权限和通知重试。该代理为只读静态评审；真实数据库测试由本批次完整回归承担。
- Story 2.3 高风险针对性复核：时间节点、超额保护与无卡路径无剩余可触发阻断；指出未来 Rental 接入的锁序注释有歧义，已修为**先锁配额账户、再锁 Rental 并构造权威快照、最后调用策略**。Story 3.2 必须按该顺序接入并在同事务重测。
- 655px 管理员长邮箱曾挤压理由栏；复用现有横向可滚动表格和截断展示后重新截取同条件截图，理由保持单行，完整邮箱可通过标题查看。其他差异主要是 V4 固定姓名、余额、占用和历史与正式账号真实状态不同，未重设计布局。

## 未完成的集成边界

配额通知目前是事务内排队、可领取与失败重试；Story 8.2 才接实际送达消费者。若旧授权到期提醒被领取后、新审批替换发生在真正投递前，消费者须投递前重验，不能发送失效提醒。Story 2.3 只使用注入的已确认权益快照；Story 3.2 的真实 Rental 权威占用、购买同事务和日租交易尚未接入或验收。普通用户购买入口仍关闭。已登记的共享数据库凭据身份绑定、数据库停摆期失败审计和实际读屏听读仍按 Sprint 系统级验收执行。
