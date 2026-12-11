# GRIDLINE 研究生实验室 GPU 云算力租借与实例管理平台

GRIDLINE 面向研究生实验室的共享算力使用者和资源管理员。课程交付版使用模拟 GPU、模拟余额和虚拟实例，支持小时租借、连续日租、独立无卡、数据保留与恢复、模板与个人镜像、监测回收、通知、对账和运营报表。两个 Sprint 共 9 个 Epic、31 个 Story，组员已确认隔离环境中的常规功能和七项受控场景通过。 [验收汇总](_bmad-output/implementation-artifacts/manual-acceptance-2026-12-11.md)

## 课程交付索引

| 顺序 | 产物 | 入口 |
| --- | --- | --- |
| 1 | 产品简报 | [product-brief.md](_bmad-output/planning-artifacts/product-brief.md) |
| 2 | PRD | [PRD.md](_bmad-output/planning-artifacts/PRD.md) |
| 3 | 架构及 ADR | [architecture.md](_bmad-output/planning-artifacts/architecture.md) |
| 4 | Epic 与 Stories | [epics.md](_bmad-output/planning-artifacts/epics.md) · [31 个 Story 逐项验收](_bmad-output/implementation-artifacts/requirements-verification.md#31-个-story-验收入口) |
| 5 | 项目上下文 | [project-context.md](_bmad-output/planning-artifacts/project-context.md) |
| 6 | 冲刺跟踪 | [sprint-status.yaml](_bmad-output/implementation-artifacts/sprint-status.yaml) · [冲刺计划](_bmad-output/implementation-artifacts/sprint-plan.md) |
| 7 | 源码与测试 | [Web](apps/web/) · [API](apps/api/) · [迁移](db/migrations/) · [测试](tests/) · [FR/ADR/Story 追溯及 NFR 证据](_bmad-output/implementation-artifacts/requirements-verification.md) |
| 8 | 人机决策日志 | [decision-log.md](decision-log.md) |
| 9 | 复盘 | [retrospective.md](retrospective.md) · [实验 A 实测报告与证据](_bmad-output/implementation-artifacts/experiment-a.md) |
| 10 | 启动、分工、AI 声明及演示 | 当前 README · [课程说明 Word](README.docx) · [10 分钟演示脚本](_bmad-output/implementation-artifacts/demo-script.md) |

## 评审核对

课程功能验收使用隔离数据库。并发验证保留 Linux 通过记录及后续 Windows 复测中的 HTTP 500。月度 99.9% 可用率和实际读屏软件待实测。人工覆盖的历史归档与本轮原话均可从决策条目追溯，完整会话导出和 10 分钟成片待归档。 [NFR 证据](_bmad-output/implementation-artifacts/requirements-verification.md) · [决策日志](decision-log.md) · [AI 会话证据](_bmad-output/implementation-artifacts/ai-session-evidence.md)

## 本地运行

需要 Node.js 26.x、npm、PostgreSQL 18.x。浏览器自动化需要本机 Chrome。Windows 上若 npm 工作区链接报 EPERM，可启用 Windows 开发者模式、在获准的管理员终端安装，或在 WSL 中运行。实际版本由 [锁文件](package-lock.json) 固定。

1. 在本机 PostgreSQL 新建数据库 `gridline_dev`，用具备建表及创建迁移所需权限组的数据库账号执行迁移。在仓库根目录把 [.env.example](.env.example) 复制为 `.env`，填写该账号的 `MIGRATION_DATABASE_URL`。连接串中密码的特殊字符需进行 URL 编码。
2. 填写至少 32 字符的随机 `SESSION_SECRET`，保留 `APP_ORIGIN=http://localhost:5173`、`PORT=3000`。仅在隔离演示库把 `ENABLE_INTERNAL_RENTAL`、`ENABLE_INTERNAL_DAILY_RENTAL`、`ENABLE_INTERNAL_IMAGES` 设置为 `true`。
3. 安装依赖并执行全部迁移，最新为 `032_notice_unread_count.sql`。

```bash
npm ci
npm run migrate
```

4. 在数据库管理员的 psql 会话创建运行角色。以下用 `\password` 交互设置登录密码。

```sql
CREATE ROLE gridline_api LOGIN;
\password gridline_api
GRANT gridline_runtime TO gridline_api;
```

将此角色的连接串填入根目录 `.env` 的 `DATABASE_URL`。随后在交互终端创建两种应用账号，分别输入至少 12 字符的密码。初始资源和一个可用环境模板由迁移提供，学生模拟余额由管理员登录后发放。

```bash
npm run create-user -- student@example.test student
npm run create-user -- admin@example.test admin
npm run build
npm run dev:api
```

5. 在 `apps/web/.env.local` 配置隔离演示的 Vite 开关，然后在另一终端启动前端。根目录 `.env` 供 API 与命令脚本读取。

```dotenv
VITE_INTERNAL_RENTAL=true
VITE_INTERNAL_DAILY_RENTAL=true
VITE_INTERNAL_IMAGES=true
```

```bash
npm run dev:web
```

用浏览器打开 [本地演示页面](http://localhost:5173/)。Vite 将 `/api` 代理到 `127.0.0.1:3000`。学生、管理员分别使用不同的浏览器配置文件，避免共享会话 Cookie。将真实密码与密钥放在本地，生产部署使用 HTTPS。已审核的 V4 原型见 [前端实现约束](AGENTS.md)。

### 完整演示所需 Worker

为每个常驻进程建立独立 PostgreSQL 登录角色。给角色授予表中的权限组，在根目录 `.env` 配置连接串。若示例文件未列出 `RENTAL_WORKER_DATABASE_URL` 或 `RETENTION_WORKER_DATABASE_URL`，按表补入这两个变量。三个进程使用同名环境变量时，可以在各自终端用进程环境覆盖该值，Node 优先读取进程环境。API 与 Worker 使用同一个受保护的 `OPERATIONAL_AUDIT_DIR`。构建后分别在独立终端运行。

| 进程 | 权限组 | 连接变量 | 启动命令 |
| --- | --- | --- | --- |
| 租借结算与到期 | `gridline_rental_worker` | `RENTAL_WORKER_DATABASE_URL` | `npm run worker:rental` |
| 模拟监测与回收 | `gridline_rental_worker` | `RENTAL_WORKER_DATABASE_URL` | `npm run worker:monitor` |
| 账务对账 | `gridline_rental_worker` | `RENTAL_WORKER_DATABASE_URL` | `npm run worker:reconciliation` |
| 镜像计费 | `gridline_rental_worker` | `IMAGE_WORKER_DATABASE_URL` | `npm run worker:image` |
| 保留提醒和清理 | `gridline_retention_worker` | `RETENTION_WORKER_DATABASE_URL` | `npm run worker:retention` |
| 站内通知 | `gridline_notice_worker` | `NOTICE_WORKER_DATABASE_URL` | `npm run worker:notice` |

可先登录管理员为演示学生发放模拟余额，再用学生账号进入即时市场完成购买。运行全部 Worker 后再进行自然到期、镜像计费和通知实验。加密备份与恢复另需 PostgreSQL 18 客户端工具及单独备份登录角色。 [备份与恢复记录](_bmad-output/implementation-artifacts/story-9-2-backup-verification.md)

## 分工与协作证据


| 组员 | 负责的交付材料 | 汇报及交付 |
| --- | --- | --- |
| 陈言泷（2601020042，组长） | 产品分析、PRD、冲刺计划与需求追溯 | 说明真实使用场景、范围取舍及需求如何落到 Story |
| 许宇轩（2601020018，组员） | 系统架构、资源与配额、小时租借和并发一致性 | 讲解 ADR、四维容量、抢卡测试及账务约束 |
| 甘伟鸿（2601020038，组员） | 日租、无卡、保留恢复、模板和镜像工作流 | 演示三模式状态、退款及实例恢复，归集相关验收证据 |
| 赵宇欣（2601020033，组员） | 模拟监测、通知、运营和对账、跨故事质量验证 | 汇总测试和实验 A 度量，演示运营保障并归档录屏 |

| Git 作者 | 已归档贡献示例 |
| --- | --- |
| `knot` | V4 工作区、余额、市场与价格、配额、小时租借、Sprint 1 阶段复盘，代表提交 `d0adeb3`、`1a1b590`、`34feed3`、`ffc6dc8` |
| `DriOgon` | 身份基础、Sprint 2 实现与独立审核记录、验收修订和交付整理，代表提交 `b28217d`、`3504aa3`、`143f128`、`bfbcf3e` |

可用 `git shortlog -sn HEAD` 和 `git log --all --oneline` 查看提交分布。课堂里程碑签收以课堂记录为准。

## AI 使用声明

项目使用 BMAD-Method v6.12.1 和 Codex 桌面，涵盖产物起草、代码、测试、独立评审和交付整理。本交付核对会话主模型为 GPT-6。详细历史模型标识须从会话原记录核定。具体人工覆盖、开发/评审执行者与摘录见 [AI 会话证据](_bmad-output/implementation-artifacts/ai-session-evidence.md) 与 [决策日志](decision-log.md)。

## Worker 与历史维护细节

### 保留提醒与到期清理 Worker

迁移至 `021_retention_cleanup.sql` 后，数据库管理员为持续运行的保留 Worker 创建独立登录账号并授予 `gridline_retention_worker`。将该账号连接串配置为 `RETENTION_WORKER_DATABASE_URL`，在独立进程中运行 `npm run worker:retention`。该命令持续扫描；`RETENTION_WORKER_POLL_MS` 可设为 1000–30000 毫秒，默认 3000。部署时须将进程纳入服务管理并在崩溃后重启，否则不会自动产生站内提醒或到期清理。Worker 领取租约 30 秒，到期可重领；清理失败写入告警，管理员可在“异常与审计”查看待处理或已解决状态。API 账号与 Worker 账号不得共用迁移凭据。

```sql
CREATE ROLE gridline_retention_service LOGIN PASSWORD '<独立随机密码>';
GRANT gridline_retention_worker TO gridline_retention_service;
```

本阶段的 `cleaned` 是实例不可再恢复且释放平台存储配额，不代表实际物理擦除。Story 8.2 将提醒汇入统一站内通知中心，由独立通知 Worker 投递。真实 PostgreSQL 与 Chrome 的隔离验证见 `tests/retention-cleanup.integration.test.mjs`、`tests/browser.retention-cleanup.test.mjs`；测试账号、失败注入和测试库不得用于生产。

### 统一站内通知 Worker（Story 8.2）

迁移至 `027_unified_notices.sql` 后，创建独立登录账号并授予 `gridline_notice_worker`。把连接串配置到 `NOTICE_WORKER_DATABASE_URL`，构建 API 后运行 `npm run worker:notice`。`NOTICE_WORKER_POLL_MS` 范围为 1000–30000 毫秒，默认 3000。进程应由服务管理器维护并自动重启。

```sql
CREATE ROLE gridline_notice_service LOGIN PASSWORD '<独立随机密码>';
GRANT gridline_notice_worker TO gridline_notice_service;
```

通知来源与业务写入同事务进入外发箱。Worker 用 30 秒租约及尝试号投递到站内列表，失败或租约超时可重领，重复完成保持单条可见通知。管理员通知中心可查失败、超时及恢复后的历史。业务截止时刻保持原值。数据库不可用期间，进程错误写到标准错误输出，需由运行环境持续采集。

学生和管理员从顶栏或侧栏进入各自通知中心。列表按投递时间和 ID 稳定分页，点击“加载更早通知”可查看超过 100 条的历史。已读和目标操作按当前账号、归属及对象状态复核。管理员查看异常元数据和当前处理状态，学生可打开本人实例、服务器或配额页面。时间按 Asia/Shanghai 显示到秒。

保留 Worker 继续负责生成 72/24 小时提醒和清理任务，租借及监测 Worker 继续产生相应业务事件，通知 Worker 负责最终站内投递。升级迁移补入已有价格、配额、保留提醒、活跃日租到期提醒及未解决管理员异常。Story 9.3 紧急结束来源由该故事接入 `notice_enqueue`。验证见 `tests/notice.integration.test.mjs` 和 `tests/browser.notice.test.mjs`。

### 个人镜像计费 Worker（Story 7.3 内部验收）

迁移至 `024_image_billing.sql` 后，数据库管理员创建独立登录账号并授予受限 `gridline_rental_worker` 权限组。将连接串填入 `IMAGE_WORKER_DATABASE_URL`，构建 API 后以独立常驻进程运行 `npm run worker:image`，并交由服务管理器在崩溃后重启。`IMAGE_WORKER_POLL_MS` 为扫描间隔，范围 1000–30000 毫秒，默认 3000；每个成功领取的账户至少间隔 30 秒才再次扫描。Worker 使用 30 秒租约和领取令牌，过期任务不会覆盖新领取者的重试状态。API、镜像 Worker 和迁移账号分别使用独立凭据。未部署此 Worker 时，钱包交易仍会同步结清相关镜像费，但静置账户不会持续计费或自动冻结。

```sql
CREATE ROLE gridline_image_service LOGIN PASSWORD '<独立随机密码>';
GRANT gridline_rental_worker TO gridline_image_service;
```

### 模拟监测与空闲回收 Worker（Story 8.1）

迁移至 `026_monitor_idle.sql` 后，为监测进程创建独立受限登录账号，并授予 `gridline_rental_worker`；将其连接串放在 `RENTAL_WORKER_DATABASE_URL`，构建 API 后运行 `npm run worker:monitor`。它每 30 秒扫描并生成可复现的模拟样本，随后领取满足五小时完整有效空闲证据的小时订单，在锁内重核并走统一结束结算。日租和独立无卡不执行空闲回收；监测异常不改变正常计费状态。

```sql
CREATE ROLE gridline_monitor_service LOGIN PASSWORD '<独立随机密码>';
GRANT gridline_rental_worker TO gridline_monitor_service;
```

将进程交由服务管理器自动重启。运维应监测进程存活、最近样本与当前时间差、未处理订单数，以及 `GET /api/v1/admin/monitor-alerts` 的未解决告警和尝试次数。样本超过两分钟未更新会中断空闲证据；检查连接或进程后重启，下一轮会补发新的当前样本并重新开始连续观察，不能回填缺测为零。数据库故障时进程日志仍须由部署平台采集；数据库恢复后再核对告警和采样延迟。API、监测 Worker 与迁移账号使用不同凭据。

Story 7.4 验收通过后，可用 `ENABLE_PUBLIC_IMAGES=true` 与 `VITE_PUBLIC_IMAGES=true` 开放个人镜像保存和删除。镜像来源新购还需 `ENABLE_PUBLIC_IMAGE_RENTAL=true` 与 `VITE_PUBLIC_IMAGE_RENTAL=true`；该独立开关须在相应租借模式满足 Epic 3–5、8 的正式开放门槛后启用。镜像来源日租仍须单独的内部日租门禁；后续正式开放日租时需覆盖切换、退租与退款的完整操作。仅开启镜像开关不会开放普通模板购买、实例恢复或日租状态切换。服务端始终再次核对镜像归属、计费冻结、容量、配额及余额。

应用账号由管理员在交互终端创建：

```bash
npm run create-user -- student@example.com student
npm run create-user -- admin@example.com admin
```

命令以无回显方式读取密码。建号命令、登录 API 与浏览器表单共用邮箱规则（去首尾空白、转小写、格式有效且不超过 254 字符）及密码长度规则（12–1024 个 UTF-16 码元，与表单长度属性一致）。超出边界时拒绝建号，不截断密码。管理员默认没有紧急权限；该权限只能通过独立的 `auth_emergency_grants` 授权数据授予，当前 Story 不提供授权操作页面。

迁移会建立不可登录的 `gridline_runtime` 权限组。数据库管理员须另建 API 专用 LOGIN 账号并授予该组；API 启动时会拒绝超级用户或未取得受限组权限的连接。迁移账号不得用于 API 的 `DATABASE_URL`。生产环境还需把迁移和 API 凭据分别保管。

在执行 `npm run migrate` 后，使用迁移账号在目标数据库创建独立 API 登录角色（密码请用安全随机值，不写入仓库）：

```sql
CREATE ROLE gridline_api LOGIN PASSWORD '<独立随机密码>';
GRANT gridline_runtime TO gridline_api;
```

将该账号的连接串填入 `DATABASE_URL`。`MIGRATION_DATABASE_URL` 只供迁移、受控回滚和交互式创建用户使用。

默认 `TRUSTED_PROXY_CIDRS` 留空，API 忽略客户端提供的 `X-Forwarded-For`，仅使用 TCP 对端地址。经反向代理部署时，只填写实际受控代理的 IP/CIDR（逗号分隔），并使 API 只能被这些代理访问；不要信任全网段或直接开放 API。可信代理链提供的真实客户端 IP 用于来源限流，未经可信代理的转发头一律不计入。

## 验证

将 `TEST_DATABASE_URL` 指向**独立** PostgreSQL 18 测试库的迁移/fixture 账号，再运行以下命令。请从终端设置 TEST_DATABASE_URL，确保测试子进程继承该变量。

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run test:browser
```

`npm test` 会先构建共享 contracts 和 API，再自动迁移测试库、清理仅身份相关表、建立测试账号，并以独立受限运行角色启动 HTTP API 验证真实数据库约束。测试账号 `student@example.test`、`other@example.test`、`admin@example.test` 的密码由 `TestPassword` 后接 `-2026!` 组成，仅用于隔离的测试库。测试会清空原有测试库身份数据，请勿指向开发或生产库。`npm run test:browser` 使用本机 Chrome 实际操作登录与角色页面；设置 `CHROME_PATH` 可指定已安装的 Chrome 可执行文件。测试运行可能重置其目标隔离数据库的测试数据。最新实测范围见 NFR 证据矩阵。

需要回滚 Story 1.1 迁移时，先备份目标库，再设置 `MIGRATION_DATABASE_URL`，依次执行 `npm run rollback:auth -- 002_auth_runtime.sql <准确数据库名>` 与 `npm run rollback:auth -- 001_auth.sql <准确数据库名>`。命令仅接受实际名称以 `_dev` 或 `_test` 结尾的 PostgreSQL 18 库，且要求参数再次准确确认库名；迁移未应用或有后续表依赖时会在事务中失败，避免级联删除。回滚只删除身份相关表、审计触发器与函数，保留迁移记录表和其他模块；集群级的不可登录权限组保留，以免影响其他数据库。生产库不提供自动回滚，须走备份恢复与变更审核。

## API 与授权规则

- `GET /api/v1/auth/csrf` 建立短期预登录 CSRF 令牌。
- `POST /api/v1/auth/login` 使用预登录令牌和同源 `Origin`；成功后轮换会话，吊销该用户旧会话。
- `GET /api/v1/auth/me` 返回当前身份与会话绑定的 CSRF 令牌。
- `POST /api/v1/auth/logout` 立即吊销当前会话。
- `GET/PUT /api/v1/access/ownership/:ownerId` 是后续模块调用的归属授权验证接口，不读写业务对象。学生及管理员访问别人的私有对象均返回 404。
- `GET /api/v1/access/admin` 和 `GET /api/v1/access/emergency` 分别验证管理员角色与独立紧急权限。后者不执行业务紧急操作。

所有非安全方法要求 `Origin` 严格等于 `APP_ORIGIN`，并提交 `X-CSRF-Token`；认证错误均返回 `{code,message,details,requestId}`。会话原始令牌只在 HttpOnly Cookie 中传输，数据库仅存其 SHA-256 摘要。会话有效期 8 小时。登录在同一 PostgreSQL 事务内按固定顺序原子预占账号和来源额度：失败保留两项计数；成功清除本账号计数、只释放本次来源预占并保留此前来源失败数；数据库异常回滚本次全部预占。来源或账号达到封锁额度时返回 429。
