# Story 1.1 独立评审问题修复记录

日期：2026-11-26。本文件保留 Story 1.1 两轮独立评审后的问题修复、自测及截图证据。前文各轮的 `review` 状态是当时的真实状态；最终人工验收与 `done` 决定记录于文末及 `story-1-1-acceptance.md`。

## 评审发现与修复

| 评审发现 | 修复方式 | 主要文件 | 验证证据 |
| --- | --- | --- | --- |
| 登录限流并发竞态 | 在单个 PostgreSQL 事务中按摘要排序，对账号与来源额度执行 `INSERT ... ON CONFLICT DO UPDATE ... RETURNING`；行锁串行化同一键的检查及占用。 | `apps/api/src/auth/auth.service.ts` | 真实 PG18 对同一账号和同一来源各执行 10 次并发错误密码测试：每组 5 次 401、5 次 429；完整集成测试结果见下文。 |
| API 与迁移共用高权限账号 | 002 迁移建立 `gridline_runtime` NOLOGIN 组并只授予所需表/列权限。迁移脚本只使用 `MIGRATION_DATABASE_URL`；API 启动时拒绝超级用户、对象所有者及具有 TRUNCATE 权限的账号。 | `db/migrations/002_auth_runtime.sql`、`apps/api/src/db/db.service.ts`、`scripts/`、`.env.example` | 真实 PG18 运行角色执行 TRUNCATE/UPDATE/DELETE 审计记录、修改触发器、SET ROLE/绕过约束均被拒绝。 |
| 代理 IP 信任边界不清 | 默认不信任转发头；仅配置明确的 `TRUSTED_PROXY_CIDRS` 时由 Express 按可信代理链解析 `req.ip`，API 只监听本机。 | `apps/api/src/config.ts`、`apps/api/src/main.ts`、`apps/api/src/auth/auth.controller.ts`、`README.md` | 集成测试覆盖客户端伪造 `X-Forwarded-For` 与可信代理转发；来源额度由实际客户端 IP 占用。 |
| 前端会话失效处理不完整 | 页面恢复焦点与受保护导航重新验证会话；API 401 清除身份并转到登录，网络/服务故障显示可重试错误状态。 | `apps/web/src/main.tsx` | 真实 Chrome 测试覆盖过期会话后焦点恢复、401 与网络故障分流。 |
| 当前页面偏离 V4 | 直接迁入 V4 的品牌标记、最终设计令牌、颜色、66px 顶栏、230px 侧栏及共享布局与组件样式。 | `apps/web/src/styles.css`、`apps/web/src/main.tsx` | 同一 Chrome、1280×800、浅色主题截图；当前页与 V4 原型并排比较，见下文。 |
| `npm test` 依赖预生成 contracts 声明 | 测试命令先构建 contracts，再构建 API 并运行集成测试。 | `package.json` | 移走预生成产物后独立执行 `npm test`，见下文。 |
| 浏览器/安全/并发验收覆盖不足 | 增加真实 Chrome 登录、角色导航、会话故障测试；集成测试增加 Cookie 完整安全属性、已有账号错误密码、并发登录与运行角色越权断言。 | `tests/browser.auth.test.mjs`、`tests/auth.integration.test.mjs`、`.github/workflows/ci.yml` | 真实 Chrome 与 PG18 测试结果见下文。 |
| 审计追踪不完整 | 轮换旧会话时记录 `session_replaced`；失败登录记录目标用户 ID（已知用户）及 HMAC 目标键摘要；不记录密码或原始会话令牌。 | `apps/api/src/auth/auth.service.ts`、`db/migrations/002_auth_runtime.sql` | 集成测试检查事件和摘要字段；代码与数据库模式中无密码/原始令牌审计列。 |

## 视觉比对范围

V4 原型包含学生与管理员工作区，但没有登录表单。Story 1.1 的登录页继承 `DESIGN.md` 与 V4 的品牌、字体、配色和装饰线条；学生/管理员当前页面只呈现本 Story 的身份、会话、角色信息，因此与 V4 后续业务区域的内容不同。对比重点为共同出现的顶栏、品牌、侧栏、主内容边距、色彩及排版；不提前迁移 Story 1.2 及之后的业务页面或模拟数据。

截图目录：`_bmad-output/implementation-artifacts/visual-evidence/story-1-1/`，包括 `login-current-light-1280x800.png`、`student-current-light-1280x800.png`、`student-v4-light-1280x800.png`、`admin-current-light-1280x800.png`、`admin-v4-light-1280x800.png`。

## 本轮修改文件清单

- 后端与数据库：`apps/api/src/auth/auth.service.ts`、`apps/api/src/auth/auth.controller.ts`、`apps/api/src/config.ts`、`apps/api/src/db/db.service.ts`、`apps/api/src/main.ts`、`db/migrations/002_auth_runtime.sql`、`db/rollbacks/002_auth_runtime.sql`、`db/rollbacks/001_auth.sql`。
- 前端：`apps/web/src/main.tsx`、`apps/web/src/styles.css`。
- 命令与测试：`scripts/migrate.mjs`、`scripts/rollback.mjs`、`scripts/create-user.mjs`、`tests/auth.integration.test.mjs`、`tests/browser.auth.test.mjs`、`package.json`、`package-lock.json`、`.github/workflows/ci.yml`。
- 配置与记录：`.env.example`、`README.md`、`_bmad-output/implementation-artifacts/spec-1-1-login-session-object-auth.md`、`_bmad-output/implementation-artifacts/sprint-status.yaml`、本文件、`visual-evidence/story-1-1/visual-comparison.md` 及上述五张截图。

## 执行与结果

本机复验使用 Node.js 26.13.1、npm 11.20.0、PostgreSQL 18.7、系统 Chrome，数据库为名称以 `_test` 结尾的隔离测试库。依赖按固定锁文件执行 `npm ci --ignore-scripts --audit=false`（通过，298 包），随后 `npm audit --audit-level=low` 为 **0 漏洞**。安装过程未执行第三方安装脚本。

为验证干净检出场景，先将 `packages/contracts/dist` 与 `apps/api/dist` 移出项目，再直接执行 `npm test`。该命令自行构建 contracts 与 API，初次 **14/14 通过**。随后追加同来源、不同账号并发测试；第一次运行 **14/15**，因测试把共享来源额度留在封锁状态，影响后续代理测试。已让该测试在 `finally` 中恢复 fixture，并重新运行完整真实 PostgreSQL 18 集成测试，最终 **15/15 通过**。覆盖账号及来源并发额度、Cookie、已有账号错密、审计事件、代理边界、运行角色限制、会话与对象权限。最后独立重跑 `npm run lint`、`npm run typecheck`、`npm run build`，均退出码 0；`npm run test:browser` 在实际 Chrome 中 **4/4 通过**，覆盖学生/管理员登录与导航、401 与服务故障分流、V4 同条件截图。所有数据库行为均使用实际 PostgreSQL 18；未以 SQLite 或 Mock 替代。

实际执行命令（Node 26 和 PostgreSQL 18 位于本机临时目录；数据库密码通过权限为 600 的本机临时文件注入，未记录明文）：

```bash
PATH=/tmp/gridline-node26/node-v26.13.1-darwin-arm64/bin:$PATH npm ci --ignore-scripts --audit=false
PATH=/tmp/gridline-node26/node-v26.13.1-darwin-arm64/bin:$PATH npm audit --audit-level=low
# 使用 node:fs.renameSync 将 packages/contracts/dist、apps/api/dist 移至本机临时目录
PGPASSWORD="$(cat /tmp/gridline-pg18-password)" TEST_DATABASE_URL=postgresql://gridline@127.0.0.1:55432/gridline_test PATH=/tmp/gridline-node26/node-v26.13.1-darwin-arm64/bin:$PATH npm test
PATH=/tmp/gridline-node26/node-v26.13.1-darwin-arm64/bin:$PATH npm run lint
PATH=/tmp/gridline-node26/node-v26.13.1-darwin-arm64/bin:$PATH npm run typecheck
PATH=/tmp/gridline-node26/node-v26.13.1-darwin-arm64/bin:$PATH npm run build
PGPASSWORD="$(cat /tmp/gridline-pg18-password)" TEST_DATABASE_URL=postgresql://gridline@127.0.0.1:55432/gridline_test PATH=/tmp/gridline-node26/node-v26.13.1-darwin-arm64/bin:$PATH npm run test:browser
```

迁移及受控回滚：002 迁移在真实 PostgreSQL 18 上应用，运行组权限验证通过；在一次性 `_test` 库验证 002→001 回滚。迁移凭据与 API 运行凭据分别使用 `MIGRATION_DATABASE_URL`、`DATABASE_URL`；`TEST_DATABASE_URL` 仅用于测试。单独视觉核对见 `visual-evidence/story-1-1/visual-comparison.md`，五张 PNG 实际尺寸均为 1280×800。

## 剩余风险与人工决策

- V4 中没有登录界面可作像素对应，因此登录页按 `DESIGN.md` 与 V4 共有视觉规则实现，并保留实际截图供人工复核。
- 当前身份工作区与 V4 业务概览内容不相同，因为订单、资源池、钱包等属于后续 Story。不得为了视觉一致而提前加入这些业务或原型假数据。
- 本轮不改变已批准的产品需求、业务规则或架构脊柱；只落实 AD-13 受限运行角色并修复 Story 1.1。第二轮独立 Code Review 与人工审核前，Story 1.1 不得标记 `done`。
- 生产部署仍需在实际环境中配置 HTTPS、专用迁移凭据/运行凭据、可信代理列表、密钥管理与备份；本轮验证覆盖本机隔离 PG18 和 Chrome，未执行生产部署。
- CI 已加入真实 Chrome 浏览器测试任务，但本地复验不能替代远端 CI 运行结果；第二轮评审可复跑仓库工作流。

## 第二轮聚焦修复（2026-11-26）

第二轮独立 Code Review 已确认第一轮问题全部关闭。人工决定只修复以下两项新 P2；本节是第二轮修复的增量记录，前文保留第一轮实际执行历史。

| 新发现 | 代码修复 | 验证证据 |
| --- | --- | --- |
| 成功登录消耗来源失败额度 | `auth.service.ts` 保留账号/来源 HMAC 键的固定排序及 PostgreSQL 事务预占。验密失败时两个预占计数随事务提交；成功时清除账号失败记录，并在同一事务内将来源计数减去本次预占的 1、清除本次触发的封锁状态，保留原有来源失败数。限流拒绝时事务回滚本次预占，另写限流审计；其他数据库异常也由事务回滚，不留下虚假的失败计数，错误不被当作成功。 | 真实 PG18 中来源已有 99 次失败时，四次不同/重复用户有效登录均为 201 且来源仍为 99；来源已有 96 次时，两个有效和两个错误请求并发后来源为 98。原同账号与同来源 10 并发失败各 5×401/5×429 的测试继续通过。 |
| 建号命令、登录 API、表单输入边界不一致 | `packages/contracts/auth-input.mjs` 是三处唯一的运行时规则：邮箱去首尾空白并转小写，按有效邮箱格式及 254 字符上限校验；密码按 UTF-16 码元计 12–1024，与 HTML `minLength/maxLength` 相同。建号命令在写库前校验，按实际输入长度拒绝超限，不再按终端数据块数量截断；终端先进入无回显模式再提示输入。 | 真实 PG18/API 测试覆盖非法邮箱、254/255 边界、11/12/1024/1025 密码边界及多码元字符。真实 Chrome 测试用建号脚本创建 12 与 1024 字符密码账号，实际登录成功；脚本拒绝非法/超长邮箱和 11/1025 字符密码，拒绝后数据库没有该账号。 |

本轮实际修改文件：`apps/api/src/auth/auth.service.ts`、`apps/web/src/main.tsx`、`packages/contracts/auth-input.mjs`、`packages/contracts/auth-input.d.mts`、`scripts/create-user.mjs`、`tests/auth.integration.test.mjs`、`tests/browser.auth.test.mjs`、`tests/create-user-pty.py`、`README.md`、Story 实施文件、本修复记录及 `sprint-status.yaml`。`apps/web/src/styles.css`、V4 原型、数据库迁移、其他业务模块和依赖版本均未改动。

最终执行命令与结果（Node.js 26.13.1、PostgreSQL 18.7、系统 Chrome；数据库密码由本机私有文件注入）：

```bash
PATH=/tmp/gridline-node26/node-v26.13.1-darwin-arm64/bin:$PATH npm run lint       # 通过
PATH=/tmp/gridline-node26/node-v26.13.1-darwin-arm64/bin:$PATH npm run typecheck  # 通过
PATH=/tmp/gridline-node26/node-v26.13.1-darwin-arm64/bin:$PATH npm run build      # 通过
PGPASSWORD="$(cat /tmp/gridline-pg18-password)" TEST_DATABASE_URL=postgresql://gridline@127.0.0.1:55432/gridline_test PATH=/tmp/gridline-node26/node-v26.13.1-darwin-arm64/bin:$PATH npm test              # 18/18
PGPASSWORD="$(cat /tmp/gridline-pg18-password)" TEST_DATABASE_URL=postgresql://gridline@127.0.0.1:55432/gridline_test PATH=/tmp/gridline-node26/node-v26.13.1-darwin-arm64/bin:$PATH npm run test:browser  # 5/5
```

测试过程中有两次已排除的失败：首次浏览器运行发现 Vite 开发服务器不能直接以 ESM 命名导入 contracts 编译出的 CommonJS，已将共用规则放进 contracts 的独立 ESM 模块；另一轮发现伪终端测试助手在开启无回显之前送入超长密码会阻塞，已让建号命令先切换无回显模式，并确认测试密码不被回显。修正后完整检查均通过。没有安装新依赖或下载安装包。

V4 样式未改变；浏览器测试仍在相同 1280×800、浅色条件下生成现行页面与 V4 截图，既有视觉对比结论维持有效。Story 1.1 继续为 `review`，只等待上述两项的聚焦复核和人工审核；不进入 Story 1.2。

## 最终人工验收（2026-11-26）

用户明确确认 Story 1.1 通过最终人工验收，接受独立 Code Review 与最终聚焦复核结论，并要求不再进行额外评审。此决定关闭本文件中待复核的两项 P2；全部历史发现、失败复现、修复过程、测试及视觉证据原样保留。Story 实施文件和 Sprint 状态同步为 `done`，正式验收清单见 `story-1-1-acceptance.md`。本次收尾未修改应用代码，不启动 Story 1.2。
