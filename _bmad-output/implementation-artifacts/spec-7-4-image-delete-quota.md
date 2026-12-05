---
title: 'Story 7.4 删除个人镜像与管理额度'
type: 'feature'
created: '2026-12-05'
status: 'ready-for-dev'
route: 'dispatch'
review_loop_iteration: 0
context:
  - '_bmad-output/implementation-artifacts/epic-7-context.md'
  - '_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console-visual-v4.html'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 镜像可保存并按秒计费，但本人不能删除不再需要的镜像，管理员也不能安全调整个人上限；因此 Epic 7 的正式保存与使用仍不能开放。

**Approach:** 增加可审计、幂等的本人镜像删除与管理员按人调额，在同一资金边界结清删除前费用并释放额度；完成整个保存→计费→冻结→补足→使用/删除闭环后提供普通用户正式入口。

## Boundaries & Constraints

**Always:** 删除只限本人且需确认；冻结时仍可删，冻结期不追收费。删除与计费、保存、购买并发遵守租借保障→钱包→镜像账户→镜像的锁序；删除先结算至单一数据库业务时刻，再停止此镜像后续秒费与释放额度，只执行一次。保留墓碑和拒绝访问审计，不级联删除已有实例/来源快照。管理员调额须记录操作者、原因、前后额度、时刻及幂等结果；低于现用量时旧图保留、显示超额、拒绝新保存。无权删除返回不泄露归属的错误且留持久审计。正式写入口开放必须有服务端门禁、普通学生 UI 和端到端验收；镜像报价/购买仍复用既有原子租借路径。

**Never:** 不物理删除虚拟快照或账本历史、不改已建实例来源、不挪用租借预留、不对冻结时段补扣；不把本故事扩展到真实文件/软件安装或其他 Epic。

## I/O & Edge-Case Matrix

| 场景 | 输入/状态 | 预期 | 失败处理 |
| --- | --- | --- | --- |
| 删除与费用 | 活跃镜像、计费 Worker 并发 | 仅一次结清至删除边界，后续总 GiB 减少；额度释放，实例继续 | 重试不双扣/双减 |
| 冻结删除 | 用户已冻结 | 可删且释放额度；剩余镜像只读，冻结时段零费用 | 不因欠费拒绝删除 |
| 缩额/竞争 | 管理员将额度降到已用量以下，同时保存 | 旧图保留、超额可见，锁后新保存拒绝 | 无半图/半调额 |
| 越权与重试 | 他人删除、同键重放/改文 | 非本人拒绝并留审计；同键同文返回原结果，改文冲突 | 不泄露他人信息 |
| 正式入口 | 前四项和 7.2/7.3 闭环通过 | 学生可在正式 UI 保存、使用、删除；管理员可调额 | 关闭开关时服务端仍拒绝写入 |

</frozen-after-approval>

## Code Map

- `db/migrations/023_private_images.sql`：`image_accounts`、不可变镜像、保存键和仅 `saved` 审计；新迁移以墓碑/独立拒绝审计扩展，不重写旧迁移。
- `db/migrations/024_image_billing.sql`：用户聚合秒费、钱包→账户锁序、`image_bill_locked`、保存/读/镜像报价及购买；删除先结算同一截止再降 `used_gib`，所有读取和使用过滤墓碑。
- `apps/api/src/image/{image.controller,image.service}.ts`：学生读/存；新增删除与管理员调额 API，认证、CSRF、幂等及错误映射沿用现有习惯。
- `apps/api/src/rental/rental.service.ts`：镜像来源正式门禁，报价与成交均需检查活跃归属；已有实例恢复继续固定来源。
- `apps/web/src/templates.tsx`、`rental.tsx`、`main.tsx`、`styles.css`：学生镜像/实例、管理员镜像额度与模板入口；V4 删除确认，正式保存/使用和冻结状态清晰。
- `tests/image.integration.test.mjs`、`browser.image.test.mjs`：隔离 PostgreSQL 18 和 Chrome；沿用 7.3 夹具，覆盖五行矩阵及 V4 浅深对照。

## Tasks & Acceptance

**Execution:**
- [ ] `db/migrations/025_image_lifecycle.sql`：墓碑删除、额度变更、同事务计费与审计、幂等及所有活跃镜像过滤。
- [ ] `apps/api/src/image/`、`rental/`：学生删除、管理员调额、正式/内部开关与服务端权限。
- [ ] `apps/web/src/templates.tsx`、`rental.tsx`、`main.tsx`：正式保存/使用、删除确认、管理员调额与超额/冻结提示；V4 浅深布局。
- [ ] `tests/image.integration.test.mjs`、`tests/browser.image.test.mjs`：每个矩阵场景都真实运行；全闭环及正式开启/关闭门禁。
- [ ] `story-7-4-acceptance.md`、`visual-evidence/story-7-4/`：独立验收、真实结果、PPT/BMAD 产物核对和截图。

**Acceptance Criteria:**
- Given 镜像来源实例已被清理或镜像已用于新实例，when 本人删除镜像，then 已建实例和快照可继续查看/运行，镜像不再可新购。
- Given 管理员降低额度至现用以下，when 学生查看并尝试保存，then 显示准确超额且新保存整笔拒绝；提高额度后可重新保存。
- Given Epic 7 全链路通过，when 普通学生在正式页面保存、购买、删除，then 不依赖内部测试开关且数据库、费用、审计一致。

## Implementation Notes

只在 `E:\SE\.gridline-local\story-7-4-dev` 隔离分支开发；主仓库原有其他故事未提交修改须保留。真实测试用 `E:\SE\.gridline-local\story-4-1-test\runtime.env` 对应的隔离 PostgreSQL 18（55435），演示库 55432 不动。对无权删除的审计需要在拒绝返回前持久提交，不能在抛异常的同事务里写后回滚。正式入口须在 Agent PASS 后才切换为可对普通用户使用；开发和测试期间通过显式开关验收。

## Spec Change Log

## Review Triage Log

## Design Notes

镜像记录保留墓碑可同时保全审计、保存键重放和已有实例来源；列表、读、报价、购买只看未删除图。管理员缩额不删除任何镜像。`epics.md` 的 Epic 7 正式开放条件要求 Story 7.2—7.4 全部通过，与 7.3 局部“闭环后开放”文字冲突时按专门开放表执行。

## Verification

**Commands:**
- `npm.cmd run build`、`npm.cmd run lint`、`npm.cmd run typecheck`：通过。
- 隔离 PostgreSQL 的镜像、钱包、租借并发/账本测试：矩阵五行均有已执行断言。
- Chrome 正式与关闭门禁、学生/管理员流程及 1280×800 V4 浅深对照：通过。
