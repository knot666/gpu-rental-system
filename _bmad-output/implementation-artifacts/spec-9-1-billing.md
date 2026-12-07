---
title: 'Story 9.1 学生订单、余额和可追溯账单'
type: 'feature'
created: '2026-12-07'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '4d255df2e434f80f5811cc2e773f4a35804b47d0'
context:
  - '_bmad-output/implementation-artifacts/epic-9-context.md'
---

<frozen-after-approval reason="用户全权授权剩余 Story 开发与独立验收">

## Intent

**Problem:** 学生现有流水页缺完整订单与计费依据，无法由价格段、秒数、日块和镜像占用复算消费。

**Approach:** 在现有钱包页面增加本人历史订单和按对象的费用明细，复用不可变价格、账本、预留、日块和镜像计费段，提供可筛选分页及关联流水。

## Boundaries & Constraints

**Always:** 覆盖小时、日租、无卡、镜像和余额发放/冲正；金额以精确字符串返回。按原计费时间和历史价格段复算，显示豁免、累计舍入及镜像进位，退款/冲正关联原交易。所有对象查询按本人授权，时间精确到秒并以 Asia/Shanghai 展示。列表有分页筛选、加载/失败和空态；已有钱包接口保持兼容。

**Never:** 不修改历史账本或以查询触发计费；不添加真实支付；不把待核费用显示成已收；不暴露他人订单。

## I/O & Edge-Case Matrix

| 场景 | 输入 | 结果 | 失败处理 |
| --- | --- | --- | --- |
| 四类账单 | 小时/日/无卡订单及镜像期间 | 显示成交、精确时间、历史价格与全部关联扣退费，数值可复算 | 待核状态明确标注 |
| 筛选分页 | 模式、状态、日期和游标 | 稳定排序，分页无重复遗漏，空结果明确 | 非法筛选 400 |
| 对象权限 | 他人订单或镜像期间 | 不返回对象数据 | 404 |
| 退款与冲正 | 已退款/冲正交易 | 保留原交易关联和退款依据 | 无成功订单无有效租借费用 |

</frozen-after-approval>

## Code Map

- `apps/api/src/wallet/wallet.service.ts`、`wallet.controller.ts`：复用余额、流水、权限及分页。
- `db/migrations/028_billing_read.sql`：受限只读函数，从 `hourly_rentals`、历史价格、日块、预留、账本和 `image_billing_periods` 返回证据。
- `apps/web/src/wallet.tsx`：保持管理员余额发放，学生增加订单/账单详情；V4 在规划 mockups。
- `tests/restore.integration.test.mjs`、`tests/browser.wallet.test.mjs`：复用独立数据库及 Chrome 验证方式。

## Tasks & Acceptance

- [x] 迁移 028 实现本人订单、明细、镜像期间和流水读取。
- [x] 钱包 API 增加筛选分页及明细，复用现有余额和预留数据。
- [x] 钱包前端展示订单及四类计费依据，兼容原管理员页面。
- [x] 独立 PG18 集成测试矩阵及 Chrome/V4 视觉证据。
- [x] 记录实际验证与待独立验收状态。

Given 历史变价、日块、镜像进位及退款，when 学生查询，then 可根据公开单价和时长复算到一次最小单位舍入差。Given 未成功购买，when 查询账单，then 不出现有效租借扣费。

## Implementation Notes

根 Agent 协调独立评审；当前开发使用隔离分支及随机独立测试数据库。028 编号避开并行 Story 8.2 的 027。

实现新增 `GET /api/v1/wallet/me/orders` 与 `GET /api/v1/wallet/me/orders/:id`，只接受当前学生身份，模式、状态、开始日期和排他结束日期筛选按开始时间生效。每页 50 条，微秒时间和完整对象 ID 组成稳定游标。镜像对象使用 `image-期间ID`。

已有 `spentMinor` 保持小时及无卡扣费语义，新增 `netSpendMinor` 汇总租借扣费、日租预扣、日租退款及镜像费用，页面明确标注含日租预扣。历史日租退款没有原交易列值，读取投影通过同订单唯一预扣推导 `relatedPrepayId`，显示“同订单原预扣”。原交易原有字段保持原样。

计费查询使用已持久化的 `accounted_through`、`cost_units`、冻结日块和镜像计费期间。小时/无卡输出四维历史单价、精确秒数、故障豁免和精确费用。日租输出冻结四维价格、完整日块、累计 HALF_UP 相邻差额及预扣/确认费用/退款。镜像输出历史费率、政策生效时间、进位和豁免。

## Spec Change Log

2026-12-07，在实现中补充历史日租退款的只读关联表达、净支出独立字段、日历严格校验及大小写对象规范化，维持现有写路径和账本记录。

## Review Triage Log

| 独立反馈 | 结论和处理 | 证据 |
| --- | --- | --- |
| IMAGE-1 被正则接纳但 SQL 使用大小写敏感分支，可能 500 | medium，已在 API 将合法对象 ID 和游标 ID 统一小写 | 镜像详情用例覆盖大写请求与原请求相同响应 |
| Date.parse 接纳溢出日期，PG 拒绝后返回 500 | medium，已严格核验闰年、日期、时间及时区，游标共用验证，区间比较保留微秒 | 2026-02-30、0000年、24时、超范围偏移及非法游标均返回 400，微秒合法区间返回 200 |
| 分页未覆盖同时间边界 | 补测试 | 105 个镜像期间和 2 个真实订单，相同开始时间横跨第 50 条，107 条无重复遗漏 |
| 故障豁免跨变价与待核读取覆盖不足 | 补测试 | 故障状态只读不变更钱包，真实 rental_recover 产生跨两段价格豁免并可复算 |

上述反馈由根 Agent 分配的独立审查 Agent 提供。最终独立验收结论由根 Agent 汇总，本文件不将开发验证记为用户亲自操作。

## Verification

2026-12-07，`npm run build`、`npm run lint`、`npm run typecheck` 通过。

`tests/billing.integration.test.mjs` 共 5 组通过。真实 PostgreSQL 18 随机 `_test` 数据库和受限运行角色覆盖四模式复算、非零小时/无卡实际扣费、日块退款、镜像结转冻结、稳定分页和筛选、对象权限、异常输入、失败购买零扣费、冲正关联及故障豁免。

`tests/browser.billing.test.mjs` 共 1 组通过。真实 Chrome 覆盖空态、三模式真实购买结束及镜像期间、订单筛选、四类费用明细、退款关联、详情焦点、失败重试、页面无横向溢出与无脚本错误。截图 12 张存于 `visual-evidence/story-9-1/`，浅深主题及 1280×800、655×800 的 V4 对比结论见该目录 `README.md`。

最近一轮定向运行结果 6/6，日志保存于本地 `E:/SE/.gridline-local/story-9-1-final-tests.log`。旧钱包套件最初使用历史共享测试库出现 `image_bill_current` 缺失，根 Agent 接手使用外层随机数据库复测。该次失败不计为通过，完整项目回归以根 Agent 的记录为准。

2026-12-07，独立验收 6/6 通过，按用户授权将 Story 标记为 `done`。验收过程及授权执行方式见 `story-9-1-acceptance.md`。另在随机新库执行旧钱包集成测试 9/9 通过。
