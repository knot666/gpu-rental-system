---
title: 'Story 7.2 保存并使用个人镜像'
type: 'feature'
created: '2026-12-03'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '53006578bfacdf1b7c8996c20968ab4ca612491e'
context:
  - '_bmad-output/implementation-artifacts/epic-7-context.md'
  - '_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console-visual-v4.html'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 当前只有平台模板，学生不能把自己的虚拟环境与磁盘状态留作独立镜像；来源实例清理后配置无法复用。

**Approach:** 建立本人私有的镜像快照、个人镜像额度和来源追溯；内部验收路径可用镜像新购，正式保存与使用须等 Story 7.3 的计费、冻结和资金门禁闭环通过后开放。

## Boundaries & Constraints

**Always:** 快照大小取来源实例的虚拟存储规格，记录环境来源、磁盘快照元数据、来源实例和创建时刻，不复制租借权益、余额、配额、监测或真实文件。来源实例须属于本人且未清理；保存只锁个人镜像账户并核额度，不增减服务器四维占用；并发保存或额度缩减不得超额或留下半镜像。镜像列表与使用只允许本人；来源实例结束/清理不删除镜像。镜像来源新购走既有原子购买路径，仍重验容量、适用配额、余额、价格与幂等，实例固定不可变来源；恢复不切换来源。普通用户正式写入口在 7.3 前保持关闭，内部验收需显式开关并有服务端门禁。

**Never:** 不在 7.2 启用正式保存/使用，不实现镜像存储收费、余额冻结/恢复、删除或管理员额度管理；不把镜像计入服务器存储占用，不执行真实镜像制作或软件安装。

## I/O & Edge-Case Matrix

| 场景 | 输入/状态 | 预期 | 失败处理 |
| --- | --- | --- | --- |
| 保存与额度 | 同用户并发保存、剩余额度不足、缩额竞争 | 额度内一次一镜像，账户占用等于快照合计；服务器四维不变 | 拒绝超额并整笔回滚，幂等重放不重复占用 |
| 所有权与清理 | 他人镜像/实例、来源实例被清理 | 仅本人可列/保存/使用；已存镜像清理后仍在 | 越权或已清理来源拒绝且无半单 |
| 镜像来源购买 | 三模式内部新购、旧镜像及恢复 | 固定镜像快照来源；完整容量/配额/余额/价格校验，恢复沿原来源 | 失效镜像或资金/资源不足不建单 |
| 开放门禁 | 普通运行未启用内部镜像开关 | 可解释只读状态，保存/使用写入口不可达 | 服务端明确拒绝，不由前端单独控制 |

</frozen-after-approval>

## Code Map

- `db/migrations/013_rental_purchase.sql`、`020_instance_restore.sql`、`021_retention_cleanup.sql`：实例、存储持有者和清理流程；清理只释放服务器存储，不应触碰独立镜像。
- `db/migrations/022_template_versions.sql`：当前 `rental_quote`、`rental_purchase`、`rental_read` 和实例来源保护；镜像来源须保留底层模板并增加不可变镜像快照引用，不绕开购买命令。
- `apps/api/src/rental/rental.service.ts`、`rental.controller.ts`：报价、购买、恢复及幂等校验；内部镜像来源分支仍调用共享事务命令。
- `apps/api/src/template/`、`app.module.ts`：角色校验和受限 SQL 命令样式；镜像单独服务/路由。
- `apps/web/src/templates.tsx`、`rental.tsx`、`main.tsx`：学生镜像页、选配与实例详情；7.2 显示只读镜像/额度和正式入口未开放说明，避免暗示已收费或可正式使用。
- `tests/template-versions.integration.test.mjs`、`restore.integration.test.mjs`、`browser.template-versions.test.mjs`：真实 PostgreSQL 与 Chrome 夹具；镜像测试须用隔离数据库和内部开关。

## Tasks & Acceptance

**Execution:**
- [x] `db/migrations/023_private_images.sql`：镜像账户/快照/审计、额度锁与保存幂等、私有列表、实例不可变镜像来源；更新原子报价/购买/恢复/读取路径。
- [x] `apps/api/src/image/`、`app.module.ts`、`rental.service.ts`：内部保存/列表/镜像来源购买与严格开关、权限和错误映射。
- [x] `apps/web/src/templates.tsx`、`rental.tsx`、`.env.example`：V4 相符的本人镜像只读与来源说明，正式写操作保持关闭；如内部 UI 由开关启用，须标明仅验收环境。
- [x] `tests/image.integration.test.mjs`、`tests/browser.image.test.mjs` 及回归：覆盖矩阵中的并发、越权、清理、三模式新购和原机恢复，不把后续计费当已实现。
- [x] `story-7-2-acceptance.md`、`visual-evidence/story-7-2/`：记录真实测试、同视口 V4 浅深对照及 PPT/BMAD 产物状态。

**Acceptance Criteria:**
- Given 来源实例被合法清理，when 本人查看已保存镜像，then 快照仍独立存在且来源信息可追溯。
- Given 本人使用私有镜像内部新购，when 任一原子校验失败，then 不产生实例、订单或资源/钱包半状态。
- Given 未完成 7.3 资金闭环，when 普通学生访问正式页面/API，then 不可执行镜像保存与使用，且页面说明何时开放。

## Implementation Notes

开发 Agent 在隔离分支实现并以隔离 PostgreSQL 18、Chrome 真实复验；本轮由主 Agent 重跑构建、lint、数据库组合 10/10 和浏览器 1/1。正式写入口仍关闭，镜像计费与冻结不在 7.2 声称已实现。
三层 BMAD 评审的真实问题已修复并扩大测试；最终数据库组合 35/35，小时租用排除两条既有 Windows Worker SIGTERM 用例后 25/25，浏览器 1/1。独立验收 Agent 首次因 V4/React 已存镜像夹具不一致判 FAIL，修正为同一 32 GiB 状态及五列布局后重新复验 PASS。

## Spec Change Log

## Review Triage Log

| 发现 | 判定与证据 | 处理 |
| --- | --- | --- |
| Edge-1 关闭开关仍可镜像报价 | `medium`：`quote` 的镜像分支未检查内部开关，虽购买被拒，仍给出可购买外观。 | 补服务端报价门禁。 |
| Gap-1 浏览器测试未接 CI | `medium`：`package.json` 的 `test:browser` 缺新文件，CI 调用该命令。 | 加入脚本。 |
| Gap-2 同键异文未测 | `medium`：现有“改名”请求使用新键，无法检验请求哈希冲突。 | 补同键异文断言。 |
| Gap-3 实例镜像快照未测 | `medium`：只核 ID 与模板，若快照丢失现有测试仍绿。 | 补三模式与恢复的快照内容断言。 |
| Blind-1 存储小于镜像 | `high`：报价与购买仅检查服务器剩余量，不要求实例存储不小于镜像大小，无法容纳快照。 | 报价及成交双重拒绝并测原子性。 |
| Blind-2 关闭镜像开关仍可恢复 | `false`：恢复的是既有保留实例及其原来源，不选择镜像新建；Story 6.2 的恢复权益不能被后续镜像发布开关取消。 | 无需改动。 |
| Blind-3 镜像报价门禁 | `medium`：与 Edge-1 同一根因。 | 随 Edge-1 修复。 |
| Blind-4 恢复结果来源为空 | `medium`：恢复调用旧购买函数时 `p_image` 为空，结果 JSON 报 null，但实例来源保留。 | 结果读取原实例来源。 |
| Blind-5 派生快照读可删除镜像行 | `medium`：从镜像所建实例已保存来源快照，但再保存时回查当前镜像；未来删除将丢失祖先内容。 | 取实例不可变快照。 |
| Blind-6 同模板同大小快照元数据相同 | `false`：镜像行另存来源实例 ID、服务器、创建时间，虚拟环境没有真实文件状态；两条快照仍可追溯且不会复制真实数据。 | 无需改动。 |
| Blind-7 额度与列表两次查询快照不一致 | `low`：并发保存可在两个读之间发生，页面短暂显示旧额度与新列表；下一次读取会自洽。 | 补单次数据库快照读取，避免可见错配。 |
| Blind-8 列表无分页且祖先链增长 | `low`：大量镜像或长链会增加负载；当前内部路径版本量小，正式入口仍关闭。 | 记录后续正式开放前的规模治理。 |
| Blind-9 原子失败路径测试不足 | `medium`：现有价格失败检查不足以证明余额、容量、配额及镜像大小失败均无半状态。 | 补真实 PostgreSQL 断言。 |
| Blind-10 浏览器未测有镜像列表 | `medium`：只有空态截图与断言，实际行的来源和额度可能回归。 | 补有数据的 Chrome 用例及 V4 对照。 |

## Design Notes

个人镜像默认额度按 V4 原型的 500 GiB 作为开发种子值；7.4 再接管理员配置。快照是虚拟元数据，镜像来源实例保留底层模板版本，同时单独固定所选镜像及其创建时快照；未来删除镜像不得级联删除已创建实例。

## Verification

**Commands:**
- `npm.cmd run build`、`npm.cmd run lint`。
- 隔离 PostgreSQL 18 的镜像保存/列表/购买/恢复、现有模板/租借回归。
- Chrome 内部镜像路径与正式关闭状态，1280×800 浅深色 React/V4 对照。
