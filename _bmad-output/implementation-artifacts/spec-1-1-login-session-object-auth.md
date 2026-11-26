---
title: 'Story 1.1 登录、会话及对象权限'
type: 'feature'
created: '2026-11-26'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: 'NO_VCS'
context: ['_bmad-output/implementation-artifacts/epic-1-context.md']
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** GRIDLINE 尚无应用代码，学生和管理员无法安全登录，未来个人对象缺乏统一服务端授权边界。

**Approach:** 初始化定稿技术栈的最小项目，交付持久化用户、角色、会话与授权服务，并用登录界面和受保护 API 证明权限隔离。

## Boundaries & Constraints

**Always:** React/TypeScript/Vite、NestJS、Node 26 LTS、PostgreSQL 18；固定正式依赖和锁文件；实际 PostgreSQL 验证；服务端会话、HttpOnly/Secure/SameSite Cookie、成熟有盐哈希、登录限流、CSRF、轮换、到期失效；每个 API 服务端检查身份、角色、对象归属及独立紧急权限；统一错误结构。遵循 V4 与 DESIGN 的品牌和颜色。实施与测试后状态仅到 review。

**Never:** 不提前建立订单、钱包、资源池、配额、镜像等后续业务表和模块；不实现后续 Story 页面或紧急结束业务；不以 SQLite 或纯 Mock 代替数据库行为；不将未通过人工审核的 Story 标为 done。

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|---|---|---|---|
| 登录 | 有效学生/管理员凭据 | 新会话，返回本人角色，旧会话失效 | 失败统一凭据错误且限流 |
| 失效 | 登出、超时、旧会话重放 | 不能继续访问受保护 API | 401 |
| 对象权限 | 学生访问他人对象；普通管理员访问私有内容 | 服务端拒绝，数据不变 | 隐藏对象 404 |
| 紧急权限 | 普通管理员进入紧急权限入口 | 无操作权限 | 403 |
| CSRF | 非安全方法缺少/伪造令牌或跨来源 | 请求不执行 | 403 |

</frozen-after-approval>

## Code Map

- `apps/web/`、`apps/api/`、`packages/contracts/`、`db/migrations/`：目前不存在，需按架构初始化。
- `_bmad-output/planning-artifacts/architecture/architecture-gpu-rental-system-2026-11-25/ARCHITECTURE-SPINE.md`：AD-1/11/14、技术与结构基线。
- `_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/DESIGN.md` 与 `mockups/console-visual-v4.html`：前端视觉约束；不复制原型本地假数据。
- `_bmad-output/implementation-artifacts/sprint-status.yaml`：仅修改 Epic 1 与 Story 1.1 状态。

## Tasks & Acceptance

**Execution:**
- [x] `package.json`、`package-lock.json`、`apps/*/package.json`、`packages/contracts/`：创建固定版本工作区，核对兼容性及安全性。
- [x] `db/migrations/`、`apps/api/src/auth/`：创建仅身份/角色/会话/必要审计迁移及认证授权服务。
- [x] `apps/api/src/`：实现登录、登出、本人查询、角色和对象守卫、限流/CSRF/错误契约。
- [x] `apps/web/src/`：按 V4 设计令牌实现最小登录及身份工作区、角色菜单与权限错误。
- [x] `tests/`、`.github/workflows/ci.yml`、`.env.example`、`README.md`：建立真实 PostgreSQL 测试、构建/静态检查/CI、启动与环境说明。
- [x] `sprint-status.yaml`、本实施文件：记录测试、命令、文件及风险，完成后置 review。

**Acceptance Criteria:**
- Given 未登录用户，when 访问受保护深链/API，then 获得 401 且不泄露个人对象。
- Given 学生或普通管理员，when 读取/写入非授权对象或紧急权限入口，then 404/403 且没有业务写入。
- Given 成功登录，when 登出、过期或旧令牌重放，then 旧会话不能继续访问。
- Given 浏览器提交写请求，when CSRF 或来源验证失败，then 拒绝且不产生副作用。
- Given 实际 PostgreSQL 18，when 执行迁移和集成测试，then 身份、会话和权限约束通过。

## Implementation Notes

本机初始环境 Node 24.16.0，未发现 PostgreSQL 客户端和 Docker。实施时从 Node.js 官方渠道取得 Node 26.13.1、从 PostgreSQL 官方源码构建 PostgreSQL 18.7，均由主代理校验 SHA-256；未使用来源不明的安装包。实际 PostgreSQL 18.7 运行在本机 127.0.0.1:55432，开发库和独立测试库均已迁移。

新增文件：根目录 `package.json`、`package-lock.json`、`eslint.config.mjs`、`.nvmrc`、`.gitignore`、`.env.example`、`README.md`；`apps/api/` NestJS 认证 API；`apps/web/` React 登录与身份工作区；`packages/contracts/` 类型契约；`db/migrations/001_auth.sql`、`db/rollbacks/001_auth.sql`；`scripts/migrate.mjs`、`scripts/rollback.mjs`、`scripts/create-user.mjs`；`tests/auth.integration.test.mjs`；`.github/workflows/ci.yml`。CI 固定 PostgreSQL 18.7。未创建后续业务表和业务页面。

认证使用 PostgreSQL 中的用户、角色、独立紧急授权、单用户有效会话、登录失败限流和不可修改审计记录。数据库只保存会话令牌摘要；Cookie 设置 HttpOnly、Secure、SameSite=Strict；密码以随机盐和 Node 内置 scrypt 保存。登录轮换旧会话，登出和到期逐请求失效；所有写请求校验精确 Origin、Fetch Metadata 和会话绑定 CSRF。归属读/写接口仅验证权限，不读写业务对象。浏览器端显示数据库返回的身份，无本地假账号或业务数据。

后续模块接入时需调用同一服务端归属和角色判断；目前的 `access/ownership` 是授权验证接口，不对应真实业务对象。生产部署仍需配置 HTTPS、独立数据库备份和密钥管理；迁移账号与受限 API 运行账号已通过 002 迁移和启动检查分离。

## Spec Change Log

## Review Triage Log

2026-11-26：独立 Code Review 未获人工通过，八类发现全部接受并进入修复。登录限流原子性、AD-13 数据库受限角色、代理 IP 信任边界、前端会话失效、V4 视觉一致性、干净检出测试、浏览器及安全验收覆盖、审计追踪均列入修复。逐项代码与测试证据记录在 `story-1-1-review-repair.md`；本轮不改变 Story 验收条件，不启动 Story 1.2。修复完成后仍保持 `review`，等待第二轮独立 Code Review 和人工审核。

2026-11-26 第二轮：独立 Code Review 已关闭第一轮全部发现；人工接受新发现的两项 P2。成功登录来源额度预占未释放，以及建号命令与登录表单/API 输入边界不一致，均已聚焦修复。代码、失败复现、最终测试与修改清单见 `story-1-1-review-repair.md` 的“第二轮聚焦修复”。未修改 V4 样式、原验收条件或后续 Story。状态保持 `review`，等待对这两项的聚焦复核。

2026-11-26 最终验收：用户明确接受独立 Code Review 与最终聚焦复核结论，确认 Story 1.1 通过最终人工验收，并指示不再追加评审。前述评审与修复记录均保留；本次仅将状态从 `review` 更新为 `done`。验收依据与逐项 AC 结果见 `story-1-1-acceptance.md`，不启动 Story 1.2。

## Verification

**Commands and results:** Node 26.13.1 下 `npm ci` 成功；`npm audit` 与生产依赖审计均为 0 漏洞；`npm run lint`、`npm run typecheck`、`npm run build` 全部通过。实际 PostgreSQL 18.7 上执行 `npm run migrate` 成功；`TEST_DATABASE_URL` 指向独立 PostgreSQL 18 测试库时 `npm test` 的 9 项集成测试全部通过。覆盖登录与限流、旧会话轮换、登出与过期、对象归属读写、管理员私有对象拒绝、紧急权限、CSRF/来源检查及数据库审计约束。

**Rollback:** 在独立 PostgreSQL 18.7 `gridline_rollback_test` 库执行 `npm run migrate`、`npm run rollback:auth -- 001_auth.sql gridline_rollback_test`，随后查询确认 `auth_users`/`auth_sessions` 不存在且迁移记录已移除；错误确认名被拒绝，原开发库未受影响。回滚仅允许 `*_dev`/`*_test` 库。

**Browser:** 主代理在本机浏览器验证学生登录、学生访问 `/admin` 无权限、退出后受保护深链回到登录、管理员显示紧急权限未授予，窄屏页面可读。

**修复轮次证据：** 详见 `story-1-1-review-repair.md`。旧版 9 项集成测试和初次浏览器检查属于首次实施证据；修复后的最终 lint、typecheck、build、完整 PG18 集成测试、真实 Chrome 浏览器测试和 V4 对比截图以修复记录为准。`sprint-status.yaml` 的 Story 1.1 状态维持 `review`。

**第二轮聚焦修复验证：** Node 26.13.1、真实 PostgreSQL 18.7、系统 Chrome 下，`npm run lint`、`npm run typecheck`、`npm run build` 均通过；`npm test` **18/18**，`npm run test:browser` **5/5**。新增测试包括成功登录时来源计数 99 的反复释放、不同用户共用来源、成功/失败请求并发、邮箱与密码长度边界、建号脚本创建的账号实际浏览器登录。详见 `story-1-1-review-repair.md`。

**最终状态：** 2026-11-26 人工验收通过；独立 Code Review 与最终聚焦复核结论已接受。Story 1.1 为 `done`，Epic 1 仍 `in-progress`，Story 1.2 仍 `backlog`。最终收尾未改动应用代码或测试；最后一次完整验证结果沿用上段已获接受的证据。
