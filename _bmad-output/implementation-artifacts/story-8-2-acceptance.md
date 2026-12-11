# Story 8.2 权益、费用与异常通知独立验收

2026-12-07，独立上下文验收 Agent `/root/scope_9_2` 对合并提交 `a152620` 完成验收。Story 8.2 实现提交为 `5c91a69`。

## 独立验收结论

**PASS**

用户人工审核通过（用户授权验收 Agent 代为执行，非用户逐项亲测）。

本轮独立构建通过，49 个集成及浏览器测试全部通过，0 个失败、0 个跳过。已实际查看学生及管理员浅深色 React/V4 对照的全部八张截图。Story 状态由根 Agent 根据合并结果更新。

### 独立执行命令

在 `E:\SE\.gridline-local\story-8-2-dev` 执行下列命令，使用 PostgreSQL 18 端口 55435 的随机独立 `_test` 数据库。

```powershell
npm.cmd run build
node --env-file=E:/SE/.gridline-local/story-4-1-test/runtime.env --test --test-concurrency=1 tests/notice.integration.test.mjs tests/browser.notice.test.mjs tests/browser.retention-cleanup.test.mjs tests/monitor.integration.test.mjs tests/billing.integration.test.mjs
node --env-file=E:/SE/.gridline-local/story-4-1-test/runtime.env --test --test-concurrency=1 tests/daily-rental.integration.test.mjs tests/cardless-end.integration.test.mjs
```

| 独立验证范围 | 结果 |
| --- | --- |
| 通知专项集成 | 8/8 |
| 通知 Chrome | 5/5 |
| 既有保留清理 Chrome | 5/5 |
| 独立监测集成 | 9/9 |
| Story 9.1 账单集成回归 | 5/5 |
| 日租及无卡结束真实领域回归 | 17/17 |

第一组 32 项约 82 秒，第二组 17 项约 18 秒。完整本机日志为 `E:\SE\.gridline-local\story-8-2-independent-build.log`、`E:\SE\.gridline-local\story-8-2-independent-final.log`、`E:\SE\.gridline-local\story-8-2-independent-sources.log`。

### 验收条件与缺陷关闭

- 同事务事件回滚、唯一业务键、受限 Worker 投递、失败重试、过期租约重领及旧尝试回写均通过。恢复后可见通知保持一条，失败及超时历史保留。
- 026 到 027 的带历史数据升级通过。价格、配额、保留、有效日租及未解决监测和清理异常保留原时间并进入统一中心。初审提出的旧管理员异常遗漏已通过回填实现关闭。账务待核异常回填同时完成 SQL 复核，专项升级夹具未单独构造该分支。
- 真实低余额购买、无卡余额耗尽、日租到期及五小时空闲回收均验证领域入口生成通知。监测首个回收用例明确检查 `idle_reclaimed` 通知事件仅一条。日租、无卡通知目标时间与实际权益和结束记录一致。
- 超过 100 条通知的 API 和 Chrome 分页通过，包含旧重要提醒发现及外来游标拒绝。原实例超过 100 条订单后从提醒进入详情的兼容回归通过。
- 通知详情、已读和目标深链验证本人归属及角色权限。旧提醒点击重新校验现况，过期动作降级，管理员异常仅显示元数据。
- 保留 72/24 小时、日租截止和资金保障截止均保持业务原始时刻。延迟、失败及重试不修改权益截止。Chrome 在不同浏览器时区下核对 Asia/Shanghai 到秒展示。
- 请求失败后的重试、已读持久化、清理请求响应丢失后按原键恢复、管理员异常解决状态刷新均通过。
- 已查看八张截图，关键文字、时间和操作可读，侧栏、顶栏、列表与异常卡片沿用 V4。真实对象 ID、准确截止、已读和当前动作补充符合本 Story 要求。

通知 Worker 的预先取消信号已通过实际调用验证，并验证未发生领取。崩溃恢复通过真实租约重领和旧尝试拒绝测试验证。本轮未执行通知 Worker 操作系统级 SIGTERM 进程测试。

浏览器重跑更新了四张 Story 8.2 正式页面截图。旧 Story 6.3 测试生成的四张变动截图已还原到本轮开始前的提交内容。

## 实现与逐项操作

| 检查项 | 操作步骤 | 预期结果 | 开发证据 |
| --- | --- | --- | --- |
| 学生统一通知中心 | 学生登录后点击顶栏铃铛或侧栏通知中心 | 价格、配额、保留、日租、费用及余额、空闲回收通知按本人归属显示，包含对象、原因、发生和准确截止时刻 | PG 来源适配和 5 个通知 Chrome 用例 |
| 已读持久化 | 点击一条未读通知的标记已读，刷新页面 | 已读保留，重复点击不增加站内行 | HTTP 与 Chrome 断言 |
| 当前动作复核 | 显示保留提醒后清理该实例，再点击旧提醒 | 显示最新清理状态，原恢复或删除操作随对象现况失效 | Chrome 真实清理与点击竞态 |
| 本人对象入口 | 从保留提醒打开实例，从订单通知打开对应实例，从价格通知进入服务器，从配额通知进入配额 | 接口重新校验当前账号，订单 ID 转换为实例 ID 后进入正确详情 | Chrome 覆盖实例及订单，API 覆盖对象归属 |
| 跨账号权限 | 另一学生请求通知详情或打开实例链接，学生请求管理员故障接口 | 404 或 403，无法读取或执行他人通知动作 | 受限账号 HTTP 和 Chrome |
| 管理员异常 | 管理员进入通知中心，修复异常后点击刷新现况 | 显示对象元数据及待处理或已解决状态，通知正文保持通用诊断摘要 | Chrome 检查私有诊断串未进入页面 |
| 至少一次投递 | 令首次投递失败，再模拟下一次发送租约过期，第三次重领完成，旧尝试随后回写 | 单条可见通知，旧尝试无效，失败和超时历史在恢复后可追踪 | PG 真实 `notice_claim`/`notice_finish`，受限 Worker |
| 精确截止 | 查看 72/24 小时保留、日租到期、余额资金保障通知 | 通知截止等于业务表原始时刻，浏览器在其他时区仍显示上海时区到秒 | PG 与 Chrome 的独立时间格式断言 |
| 历史发现 | 生成超过 100 条通知后点击加载更早通知 | 能发现旧重要提醒，新通知并发投递保持已有游标边界稳定 | PG 105 条及 Chrome 102 条 |
| 升级兼容 | 在 026 数据库生成既有价格、配额、保留、活跃日租及未解决管理员异常，再运行迁移 | 原业务时刻保留，通知进入统一中心，重投保持唯一 | 专项升级集成测试 |
| 请求失败恢复 | 中断通知列表或管理员故障请求，恢复后点击重试 | 可恢复列表，管理员故障请求失败时已读得的收件箱仍可见 | Chrome 网络故障注入 |
| 真实领域入口 | 低余额购买、日租 Worker 到期、无卡余额耗尽、模拟监测满五小时回收 | 对应业务事务生成唯一通知事件，目标截止与账务权益结果一致 | 真实 API/Worker 定向测试 |

## 开发测试结果

- `npm.cmd run build`、`npm.cmd run lint`、`npm.cmd run typecheck` 均通过。
- 通知专项集成 8/8 通过。
- 通知、日租、无卡结束、配额、价格管理及保留清理联合 PG18 回归 50/50 通过。
- 通知 Chrome 5/5，既有保留清理 Chrome 5/5，共 10/10 通过。
- 真实监测回收、日租到期及无卡余额结束定向入口 3/3 通过。后两项同时包含在 50 项联合回归中。
- 原小时租借独立筛选批次 25/25 通过。整个旧租借文件曾因监测用例共享数据导致计数、配额和容量级联失败，同时 Windows SIGTERM 两项存在环境差异。主 Agent 正处理独立测试隔离，最终整套结果待补充。

测试使用独立 PG18 55435 随机测试库、合成账号、API 运行角色及通知 Worker 角色。测试日志位于工作区外 `E:/SE/.gridline-local/story-8-2-regression.log`、`story-8-2-final-browser.log`、`story-8-2-sources.log`、`story-8-2-hourly-isolated.log`。同库事务回滚与来源适配用例包含直接构造领域行，真实业务入口证据单独列示。

## V4 对照

证据目录为 `visual-evidence/story-8-2/`，含学生及管理员两种代表状态的浅色和深色 React/V4 对照，共八张，视口均为 1280×800。

- 学生通知继续使用 V4 的侧栏、顶栏、标题位置、列表面板、逐行间距及右侧动作。真实业务补充完整对象 ID、准确发生和截止时刻、已读状态。正式页面一条提醒与原型两条示例对应不同测试数据。
- 管理员通知继承 V4 异常卡片背景、边框、字体、间距和浅深主题。卡片增加当前处理状态及刷新、已读操作，显示真实异常对象。原型的示例待审提示随真实业务数据替换。
- 顶栏、侧栏合成账号和余额来自测试环境。开发 Agent 已查看生成图片，未发现卡片文本裁切、重叠或动作不可见。
- 既有 Story 6.3 浏览器回归生成的旧截图已还原，新增证据集中保存在本故事目录。

## 后续依赖与独立验收

Story 9.3 紧急结束事件源由后续故事接入通用 `notice_enqueue`。本故事已提供事务通知入口和受限投递流程，邮件为可选范围。运行时须同时配置产生领域事件的 Worker 与统一通知 Worker。

开发自测与只读意见已记入实施规格。独立验收已完成，结果及覆盖边界见本记录开头。开发测试结果保留作为先前实施证据，最终状态由主 Agent 根据本轮独立结果处理。

## Linux 与历史账务异常补验

2026-12-07，根 Agent 在 WSL Ubuntu、Linux 6.18.58.1、Node.js 26.13.0 下执行当前合并版本。Node 发行包已与官方 SHASUMS256.txt 校验。数据库经本机转发连接隔离 PostgreSQL 18 55435，测试各建随机数据库。

- 完整 `tests/rental.integration.test.mjs` 27/27 通过，0 跳过，包括两项真实租赁 Worker SIGTERM 优雅退出。
- 完整 `tests/notice.integration.test.mjs` 10/10 通过，0 跳过，包括真实受限通知 Worker 投递、SIGTERM/SIGINT 有界退出和重启后无重复。
- 026→027 升级夹具增加既有账务待核订单与告警，验证历史时间、未解决状态、对象及唯一通知，补齐此前仅静态核查的分支。

日志为 `E:/SE/.gridline-local/linux-verify/story-8-2-current-rental.log` 和 `E:/SE/.gridline-local/linux-verify/story-8-2-current-notice.log`。上述补验关闭先前段落所列信号测试与账务异常升级夹具缺口。Windows 对新增 POSIX 用例明确跳过，两项实际通过证据来自 Linux。

独立验收与补验通过，按用户授权将 Story 8.2 及 Epic 8 标记为 `done`，并关闭通知消费者回顾行动项。

## 合并后的全量数据库回归

2026-12-07，基于 `baec38c` 合并版本在 Linux / Node.js 26.13.0 执行全部 17 个 `tests/*.integration.test.mjs`，结果 163/163 通过，0 失败、0 跳过，耗时约 349 秒。运行使用新建的外层随机 `_test` 库，旧套件在该库运行，新套件继续创建各自随机库，结束后清理，避免历史共享测试库的迁移漂移。

等效命令为 `node --test --test-concurrency=1 tests/*.integration.test.mjs`。完整日志保存在 `E:/SE/.gridline-local/linux-verify/story-8-2-all-integration.log`，实际运行包装脚本为同目录 `run-all.mjs`。覆盖身份、钱包、资源池、配额、小时及日租、无卡、保留与恢复、模板、镜像、监测、通知和 Story 9.1 账单的当前集成测试。浏览器证据沿用本记录前述独立执行结果。

## 2026-12-11 人工验收反馈与修订

用户要求在通知中心侧栏入口用红色数字圆标显示未读数。此需求由用户在人工验收中提出。2026-12-11 用户确认除七项受控场景外，其余人工验收通过，未读角标纳入该确认范围。 [决策日志 D18](../../decision-log.md) · [人工验收汇总](manual-acceptance-2026-12-11.md)

- 迁移 032 提供按本人和角色查询的未读总数。侧栏登录后查询，标记已读后刷新，页面可见时每 30 秒检查新投递。未读数为 0 时隐藏，超过 99 时显示 `99+`，辅助技术可读取实际数字。
- 构建、修改范围 lint 与真实 Chrome、隔离 PG18 通知回归 5/5 通过。验证单条读完消失、102 条跨页计数、读旧通知后变成 101，以及学生请求管理员计数被拒绝。
- 1280×800 浅深主题保留 V4 的侧栏入口和角标位置，按人工要求改成红底白字。 [学生正式](visual-evidence/story-8-2/unread-badge/react-student-notifications-light-1280x800.png) · [学生 V4](visual-evidence/story-8-2/unread-badge/v4-student-notifications-light-1280x800.png) · [管理员正式](visual-evidence/story-8-2/unread-badge/react-admin-notifications-dark-1280x800.png) · [管理员 V4](visual-evidence/story-8-2/unread-badge/v4-admin-notifications-dark-1280x800.png)
