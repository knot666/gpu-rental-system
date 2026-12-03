---
title: 'Story 7.1 预设环境模板与来源版本'
type: 'feature'
created: '2026-12-03'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: 'd255dff8368485451807a88243dc4849c2b46731'
context:
  - '_bmad-output/implementation-artifacts/epic-7-context.md'
  - '_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console-visual-v4.html'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 平台虽持久化默认模板版本，但管理员不能发布新版本，学生报价只能用固定 Ubuntu，实例详情也无法清楚追溯创建来源。

**Approach:** 为预设环境建立只追加发布与可选择的版本列表；新购按学生选择的已发布版本成交，实例长期保留创建时来源。

## Boundaries & Constraints

**Always:** 仅管理员能发布新版本；同一模板代码的版本并发发布须串行且唯一，已发布内容不能 UPDATE/DELETE。学生可读取所有可用版本、选择明确版本并在报价/确认/实例详情看到代码、标题和版本；无模板时给明确空态。小时、日租和独立无卡新购都可选择已发布模板，仍需完整容量、配额、余额、价格校验；提交时重新确认模板存在，不能换走已创建实例的来源版本。恢复保留实例继续沿原环境版本，不允许趁恢复改来源。展示为虚拟环境，不暗示真实安装。

**Never:** 不实现个人镜像保存、镜像来源新购、镜像额度/计费/冻结或模板就地编辑；不改写既有实例的来源、不放宽购买或恢复的业务门槛。

## I/O & Edge-Case Matrix

| 场景 | 输入/状态 | 预期 | 失败处理 |
| --- | --- | --- | --- |
| 管理员发布 | 同代码新版本，两次并发 | 各有唯一递增版本和审计，旧版不变 | 越权/非法内容拒绝，零半版本 |
| 学生选择 | 版本列表、三模式即时购买 | 报价及成交记录选定版本，完整业务校验仍生效 | 失效/伪造版本拒绝且不建单 |
| 来源追溯 | 新版发布前后的旧实例和恢复 | 旧实例仍显示创建时版本；恢复不换版 | 改写已发布版或实例来源被拒绝 |
| 空态 | 无可用模板/读取失败 | 明确提示与重试，不提交默认假版本 | 保留选择与可操作下一步 |

</frozen-after-approval>

## Code Map

- `db/migrations/013_rental_purchase.sql`：`rental_template_versions` 已有 `(code,version)` 唯一键与 UPDATE/DELETE 拒绝触发器；`rental_instances.template_version_id` 保存来源，但实例来源更新尚需约束。
- `db/migrations/018_cardless_purchase.sql`：当前 `rental_quote` 固定最新 Ubuntu，`rental_read` 未返回可读来源；在新迁移中替换有效函数，不改旧迁移。
- `db/migrations/020_instance_restore.sql`：最新 `rental_purchase` 日租/无卡强制最新 Ubuntu；恢复检查原实例模板版本，必须保留这一保护。
- `apps/api/src/rental/rental.service.ts`、`rental.controller.ts`：报价/购买传递模板版本，实例详情读模型；`apps/api/src/app.module.ts` 注册新模板服务。
- `apps/api/src/catalog/catalog-admin.service.ts`、`catalog-admin.controller.ts`：管理员命令及角色双层校验样式可复用，不把模板写入服务器/价格域。
- `apps/web/src/rental.tsx`：Step 03 固定默认模板，实例详情仅显示“默认环境模板”；接入真实版本选择、失败/空态与来源展示。
- `apps/web/src/main.tsx`、`styles.css`：学生 images、管理员 templates 目前是 V4 预览路由；用现有 V4 类名落地真实模板页。
- `tests/rental.integration.test.mjs`、`daily-rental.integration.test.mjs`、`cardless-rental.integration.test.mjs`、`restore.integration.test.mjs`、`browser.rental.test.mjs`：沿用真实 PG/Chrome 夹具，留意旧测试对“最新 Ubuntu”的前置假设。

## Tasks & Acceptance

**Execution:**
- [x] `db/migrations/022_template_versions.sql`：追加安全发布命令/审计与只读列表，保护不可变模板及实例来源；更新报价、三模式购买和实例来源读模型。
- [x] `apps/api/src/template/`、`apps/api/src/app.module.ts`：学生列表、管理员发布、输入/权限/错误映射，API 仅调用受限 SQL 命令。
- [x] `apps/api/src/rental/`：报价接收选定版本，购买沿原子路径校验；恢复沿原模板。
- [x] `apps/web/src/rental.tsx`、`main.tsx`、必要的模板页面与样式：V4 风格的列表、选配、管理发布和实例来源，含空态及错误重试。
- [x] `tests/template-versions.integration.test.mjs`、`tests/browser.template-versions.test.mjs`、`package.json`：覆盖矩阵、并发、越权、三模式和前置回归。
- [x] `_bmad-output/implementation-artifacts/visual-evidence/story-7-1/`、`story-7-1-acceptance.md`：同视口浅深 V4 对照、测试及 PPT 十项产物现状。

**Acceptance Criteria:**
- Given 管理员发布新版，when 查阅旧实例，then 来源仍为创建时的不可变版本。
- Given 学生选择任一已发布版本，when 三模式新购，then 仍执行完整资源、配额、余额和价格校验并固定来源。
- Given 无模板或模板读取失败，when 打开选配，then 显示真实空态/错误和可重试路径，不以假默认值提交。

## Implementation Notes

开发 Agent 首次将代码写入主仓库；本轮将 Story 7.1 文件逐个复制到隔离副本并在隔离 PostgreSQL 18 验证，未覆盖主仓库其他故事的既有未提交文档。旧的“新版发布后旧版失效”测试断言与本故事的可选旧版规则冲突，已调整为检查旧版保留和默认报价变化；新测试直接验证旧版可成交。Windows Worker SIGTERM 两项属于既有平台差异，本轮小时租用回归明确跳过后 25/25 通过。

## Spec Change Log

## Review Triage Log

| 发现 | 判定与证据 | 处理 |
| --- | --- | --- |
| Edge-1 版本号达到整数上限 | `low`：`next_version` 为 integer，理论上加一溢出；达到 21 亿次同代码发布才可触发。 | 拒绝：课堂项目不可达，额外分支无日常价值。 |
| Edge-2 发布响应丢失后重试 | `medium`：发布命令每次插入新行，无幂等键；结果未知时重试会多发一版。 | 修复发布幂等。 |
| Gap-1 发布审计值未验证 | `medium`：测试只查审计行不可删，未核 actor/reason；固定错误值可逃过测试。 | 补真实行值断言。 |
| Gap-2 列表顺序与默认选择未验证 | `medium`：列表按代码及版本排序，配置页默认首项；现有浏览器测试预先选择，未覆盖新会话默认。 | 补默认选择断言。 |
| Blind-1 发布缺幂等键 | `medium`：与 Edge-2 同一根因。 | 随 Edge-2 修复。 |
| Blind-2 管理员看不到发布者和原因 | `low`：审计在数据库可查，页面只展示版本，运营人员无法直接查原因；Story 7.1 的用户流程未要求审计查阅页。 | 记录后续管理可视化，不阻塞版本发布。 |
| Blind-3 种子版本没有发布记录 | `medium`：013 的 Ubuntu 种子先于本迁移，022 新增发布表未回填；来源并非本轮人工发布。 | 在验收文档明确种子来源，后续审计模型可补系统发布记录。 |
| Blind-4 学生空模板页无刷新按钮 | `low`：空态仅提示稍后重试，页面不自动刷新。 | 直接补重试操作。 |
| Blind-5 选择跨账号沿用 | `medium`：单一 sessionStorage 键在同浏览器切换学生账号后仍存在；可能选到上个账号留存的版本。 | 按用户区分选择键。 |
| Blind-6 无版本 ID 的报价缺来源字段 | `medium`：旧七参数报价仍返回旧形状，新页面明确传 ID，但旧调用方获得不一致的 API 结构。 | 统一七参数报价响应。 |
| Blind-7 ID 长度仅 16 位 | `low`：数据库 bigint 可超过 16 位，当前前端和 API 正则会拒绝；系统在可预见规模下不会达到此值。 | 拒绝：修复需新增更复杂的上界校验，日常不可达。 |
| Blind-8 成功响应结构不校验 | `low`：自有 API 若返回结构错误，`.map` 或 `.some` 会崩溃而非错误态。 | 直接补结构校验。 |
| Blind-9 不分页模板列表 | `low`：版本全部返回，规模很大时会慢；项目当前版本少，未有可达性能证据。 | 拒绝：新分页接口增加范围与复杂度。 |
| Blind-10 自选旧版的恢复未实测 | `medium`：既有恢复测试仅固定默认版本，新测试仅买旧版，未同时覆盖新版发布后恢复。 | 补真实 PostgreSQL 回归。 |

## Design Notes

版本由数据库在同代码发布时顺序分配；旧版本继续可选择，除非未来产品明确引入下架规则。环境只有来源元数据，系统不执行真实软件安装。

## Verification

**Commands:**
- `npm.cmd run build`、`npm.cmd run lint`：通过。
- 隔离 PostgreSQL 18：模板/无卡/日租/恢复组合 33/33；小时租用跳过两条已知 Windows Worker SIGTERM 用例后 25/25。
- Chrome：管理员发布、学生选择、空态/错误重试、旧来源详情 2/2；保存 20 张 React/V4 浅深同视口对照。
- 独立验收 Agent 同步复验以上命令和截图，结论 PASS；按用户本会话预授权记录验收结果。
