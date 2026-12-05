---
title: 'Story 7.3 镜像存储计费与余额冻结'
type: 'feature'
created: '2026-12-05'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: 'bf62df92d0a4f5e9c7024f333aca58cbc16b9116'
context:
  - '_bmad-output/implementation-artifacts/epic-7-context.md'
  - '_bmad-output/planning-artifacts/ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console-visual-v4.html'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 7.2 的私人镜像可内部保存，却没有真实秒费、资金门禁与余额不足保护，不能形成可信的消费闭环。

**Approach:** 对本人所有镜像的存储总量按实际秒数统一计费，余额不能支付下一秒时在准确边界冻结；管理员补发后从恢复时刻重新计费。内部完成保存、收费、冻结、补足、再使用验收。正式用户写入口依 Epic 7 交付门槛待 7.4 删除/调额闭环通过后再开放。

## Boundaries & Constraints

**Always:** 用户级单一计费/冻结状态；余额与镜像费用可追溯且幂等；镜像费只用未被租借预留的可用额，待核租借先按 AD-3/8 核算和续保，核算失败拒绝新消费。冻结后停止计费并禁止所有新保存/新使用写入口，旧镜像只读保留，不负账、不删除、不追收冻结时间。补发余额从恢复时刻计费，不能把冻结期当作应付秒数。报价与购买、保存与 Worker 均重验资金和冻结状态。界面说明费率、总量、累计费用、冻结/恢复时间及下一步，按 V4 浅深原型展示。

**Never:** 不挪用租借预留、不按单镜像独立冻结、不生成重复秒费、不对冻结时段补账；不做 7.4 的删除、管理员调额或正式入口开放，不执行真实镜像制作。

## I/O & Edge-Case Matrix

| 场景 | 输入/状态 | 预期 | 失败处理 |
| --- | --- | --- | --- |
| 聚合秒费 | 同用户多镜像及 Worker 重试 | 总 GiB 乘有效秒费；流水唯一且可复算 | 重试不重复扣费 |
| 资金边界 | 余额仅够部分秒或与小时续保争余额 | 先保障租借；镜像只扣未预留额，到首次付不起的下一秒冻结 | 无负账、无半笔 |
| 冻结/恢复 | 余额耗尽后保存/报价/购买；管理员补发 | 所有镜像写入口拒绝；旧镜像可读；补发后按恢复时刻重新开始 | 不追收冻结期 |
| 并发变更 | 保存与计费竞争、重复补发/Worker | 统一锁序与时间边界，新镜像只从保存成功时起计费 | 不超额、不重复流水 |

</frozen-after-approval>

## Code Map

- `db/migrations/023_private_images.sql`：镜像账户、私有快照、保存及镜像来源报价/成交；在新迁移延伸用户级计费状态与资金门禁，不改旧迁移。
- `db/migrations/017_daily_rental_end.sql`、`018_cardless_purchase.sql`：当前账本 kind/校验与 `rental_prepare_wallet_spend` 最新定义；按其约束接入镜像扣费。
- `apps/api/src/worker/rental-worker.ts`、`scripts/rental-worker.mjs`：现有可重试 Worker 模式；镜像任务单独处理且与续保锁序一致。
- `apps/api/src/wallet/wallet.service.ts`：管理员余额发放；补发事务触发或安排准确恢复时刻。
- `apps/api/src/image/image.service.ts`、`rental/rental.service.ts`：7.2 内部开关和服务端保存/使用门禁；正式开关继续关闭。
- `apps/web/src/templates.tsx`、`rental.tsx`、`public/visual-preview.html`：只读镜像、来源选配与 V4 设计；显示真实计费/冻结状态，仍注明正式入口未开放。
- `tests/image.integration.test.mjs`、`browser.image.test.mjs`：隔离 PostgreSQL 与 Chrome 夹具；新增矩阵回归并注册实际执行。

## Tasks & Acceptance

**Execution:**
- [x] `db/migrations/024_image_billing.sql`：用户聚合秒费、准确冻结/恢复、不可重复扣费账本、同事务资金门禁与可读状态。
- [x] `apps/api/src/image/`、`wallet/`、`rental/`、`worker/` 及脚本：接入冻结检查、补发恢复和可重试镜像计费 Worker。
- [x] `apps/web/src/templates.tsx`、`rental.tsx`：显示实际费用与状态，内部保存/使用路径可验收；正式写入口仍关闭。
- [x] `tests/image.integration.test.mjs`、`tests/browser.image.test.mjs`：运行矩阵所有行及保存→收费→冻结→补发→再使用，保留正式 403 断言与 V4 浅深截图。
- [x] `story-7-3-acceptance.md`：记录命令、结果、Agent 审核与 PPT/BMAD 产物差额。

**Acceptance Criteria:**
- Given 已保存镜像，when 来源实例清理且镜像继续计费，then 镜像仍在、费用归本人、余额与流水一致。
- Given 冻结及补发余额，when 查看页面并尝试写入，then 状态/下一步准确，冻结时全拒绝、恢复后内部路径可再次使用。
- Given 普通用户未开放正式入口，when 直接调用保存/镜像来源购买，then 服务端拒绝；7.4 完成前不宣称正式上线。

## Implementation Notes

开发仅在 `E:\SE\.gridline-local\story-7-3-dev` 隔离分支进行；主仓库有其他历史脏文件。用 `E:\SE\.gridline-local\story-4-1-test\runtime.env` 的隔离 PostgreSQL 18（端口 55435），勿影响演示库 55432。费率须为可持久化、可复算政策，V4 的 `0.018 币/GiB·小时` 可作默认值；不足最小记账单位的累计秒费应有确定舍入规则，不能逐秒丢失分数或提前冻结。用户对本 Story 的规格和 Agent 验收已有持续授权。

实现以用户级账户聚合 0.018 币/GiB·小时并结转不足一分的费用；数据库记录计费区间、边界和关联双分录。首次审查后的锁序、已累积费用先结清、Worker 领取/退避、受限权限、冻结后原键重放、UI 重试键及真实浏览器闭环均已修正。正式开关依 Epic 7 交付表保持关闭。独立验收 Agent 最终 PASS；无未解决的本 Story 阻断项。

## Spec Change Log

## Review Triage Log

| 来源与发现 | 判定与证据 | 处理 |
| --- | --- | --- |
| 初审：保存与计费锁序反向 | high：保存先锁镜像，续保可先锁钱包，存在死锁环。 | 统一钱包→镜像锁序，新增并发保存/计费测试。 |
| 初审：冲正与普通购买吞掉已累积镜像费 | high：减少可用余额时未先结算镜像费，可追溯费用被事后豁免。 | 两类写路径先结清镜像费用，补回归断言。 |
| 初审：失败账户挡住后续 100 人 | medium：固定按最旧领取且无退避会饥饿后续用户。 | 加领取租约和失败退避，测超过领取限额的账户。 |
| 初审：仅直接调用计费底层函数 | medium：未覆盖真实租借续保锁序。 | 增实际并发/API/受限 Worker 断言。 |
| 盲审：受限 Worker 缺执行权限 | high：独立账号不能调用镜像计费/领取函数。 | 单独授权并以受限账号执行测试。 |
| 盲审：Worker 启动说明缺失 | medium：部署时不会自动运行镜像计费。 | README 与示例环境变量写明独立进程和重启。 |
| 盲审：保存成功后冻结使原键重试失败 | high：资金预检早于幂等查询。 | 先查已提交同键同文结果，异文冲突不变。 |
| 盲审：镜像购买成功后冻结使原键重试失败 | high：购买同样先经过资金预检。 | 增购买原键结果预检与冻结后重放测试。 |
| 盲审：镜像流水可缺计费区间或错关联 | high：初版只建可空外键，不能保证账本对应费用。 | 加 kind/区间互斥约束和用户、金额复合外键。 |
| 盲审：每三秒扫描全部活跃账户 | medium：无款项到期也频繁写入计费区间。 | 成功领取后至少间隔 30 秒再扫描，写入口仍实时结算。 |
| 盲审：迟到 Worker 覆盖新领取结果 | medium：初版完成接口只传用户 ID。 | 领取令牌限定本次完成，旧令牌无法清除新状态。 |
| 盲审：页面保存丢响应会换新键 | medium：重复点击可能新增两份收费镜像。 | 保留待定键与请求体，结果确定后才清理。 |
| 盲审：补发后当前页面仍禁用保存 | low：镜像账户只随实例变化读取。 | 冻结时刷新账户并显示恢复结果。 |
| 盲审：受限 Worker 没有端到端测试 | medium：超级用户测试不能发现权限缺口。 | 增受限账号真实 Worker 断言。 |
| 边界审查：丢响应重复保存 | medium：与盲审页面保存键同根因。 | 同一待定键修复并测重试。 |
| 边界审查：会话中旧镜像 ID 挡住有效模板 | low：镜像不在返回列表时仍保持旧选择。 | 清除无效会话选择，回到有效模板。 |
| 验证缺口：内部选镜像购买未走浏览器 | medium：直接 API 测试无法证明页面发送镜像 ID。 | Chrome 真实点击并断言实例 `source_image_id`。 |
| 验证缺口：实例页保存未走浏览器 | medium：直接 API 测试无法证明表单可用。 | Chrome 从实例详情保存并检查个人镜像列表。 |
| 首次独立验收：浏览器误选旧镜像 | medium：测试用最后一个操作按钮，和列表顺序相反。 | 按镜像名称定位行；复验浏览器 2/2 PASS。 |

## Design Notes

`epics.md` Story 7.3 局部文字称闭环后开放，但同文件“正式功能开放条件”表明确要求 7.2—7.4（含删除/调额）均通过；按该专门门槛执行，7.3 只验收受控内部入口。冻结是账户级时间区间，不把已预留租借资金作为可用额。时间以数据库捕获的 UTC 业务时刻为准，页面按 Asia/Shanghai 显示。

## Verification

**Commands:**
- `npm.cmd run build`、`npm.cmd run lint`：全部通过。
- 隔离 PostgreSQL 18 上执行镜像、钱包、租借/Worker 相关集成测试：矩阵每行有已执行断言，账本可复算。
- Chrome 浏览器执行镜像端到端与 1280×800 V4 浅深对照：冻结/恢复及正式门禁可见。
