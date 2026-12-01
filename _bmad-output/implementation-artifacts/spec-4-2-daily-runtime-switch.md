---
title: 'Story 4.2 日租实例运行态切换'
type: 'feature'
created: '2026-12-01'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: 'e308026533d4389ac43060b5cd2a7b540561ea12'
context: ['AGENTS.md']
---

<frozen-after-approval reason="human-owned intent">

## Intent

学生可以在有效日租租期内，通过实例列表或详情切换有卡、无卡和关机，清楚区分运行态与持续占用的权益。

## Boundaries & Constraints

按用户、服务器、租借及实例的锁序在数据库内重新检查所有权与半开有效期。切换只更新运行态及其版本并追加审计，保持日块、原截止、权益、数据、四维资源、配额和账务。小时订单仍走原结束命令，日租不参加小时空闲回收。到期释放、提前退租及退款属于 4.3。

## I/O & Edge-Case Matrix

| 场景 | 预期 |
| --- | --- |
| 活跃日租有卡 → 无卡 → 关机 → 有卡 | 运行态改变，四维资源、GPU 配额、原截止及费用不变 |
| 取消关机确认 | 无网络写入，状态保持 |
| 重放同键同体、同键异体或旧版本 | 返回原结果或冲突，无重复审计，也不覆盖其他操作 |
| 他人、管理员、小时、到期或锁等待跨截止 | 拒绝切换，无持久副作用 |
| 日租已空闲 5 小时 | 原小时 Worker 不领取或结束日租 |

</frozen-after-approval>

## Code Map

- `016_daily_runtime_switch.sql` 复用 013 运行态版本字段和 015 日租细节读取，新增受限命令与可恢复的幂等结果。
- `apps/api/src/rental/` 沿用学生对象鉴权、请求摘要和重试。
- `apps/web/src/rental.tsx` 沿用 V4 快捷操作按钮及确认弹窗样式，独立于小时结束流程。
- `tests/daily-rental.integration.test.mjs` 和 `tests/browser.daily-rental.test.mjs` 重用现有合成账号与测试库。

## Tasks & Acceptance

- [x] 实现受限 SQL 和 API 命令，保持局部状态写入及幂等。
- [x] 实现实例列表和详情三态按钮、关机确认与明确的持续占用提示。
- [x] PostgreSQL 验证完整矩阵，Chrome 验证列表、详情、取消及 V4 同条件截图。

## Implementation Notes

- `016_daily_runtime_switch.sql` 新增受限原子命令，按数据库锁后时钟校验半开租期。仅更新实例运行态和已有版本字段，追加状态审计与独立幂等回执。
- 列表与详情按运行状态给出 V4 操作。确认关机先说明持续占用、原截止和费用，取消不会发出写请求。结果未知时可按原键重试。
- 实测隔离 PostgreSQL 18.7 日租专项 7/7，独立 Chrome 日租专项 2/2，build 和 ESLint 通过。Windows 保持原有 POSIX 专项的执行边界。
- [视觉对照与差异](visual-evidence/story-4-2/visual-comparison.md)覆盖无卡列表、关机确认和已关机详情浅深主题。

## Spec Change Log

## Review Triage Log

- 最终候选独立验收通过：隔离 PostgreSQL 日租 7/7、Chrome 日租 2/2、小时 PostgreSQL 25/25（Windows 过滤两个 Linux 信号用例）、小时 Chrome 1/1。

- 独立验收发现日租关机确认沿用了小时结束的警示底色和红色确认样式。改为符合 V4 的中性说明及蓝色主确认，保留持续占用、日费和原截止说明。小时结束样式保持原有交互。
- 复查实例列表时补齐 V4 无卡绿色、关机灰色圆点及对应浏览器断言。已结束和账务待核继续用原标记。

## Verification

- `npm run build` 与 `npm run lint`
- 独立 PostgreSQL 日租专项测试及 Chrome 日租专项，排除 Windows 原生 POSIX 信号的小时回归。
