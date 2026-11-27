# Story 2.3 新 GPU 购买的完整配额校验

状态：`review`；高风险针对性独立评审和完整回归通过，等待集中人工审核。

## 实施与验收

- `apps/api/src/quota/quota-policy.ts` 导出 `checkGpuAddition(client,userId,gpu,mode,confirmedEntitlements,endAt)`，供未来购买者在原事务中调用。通过受限数据库函数锁用户账户，校验权益时间后用 PostgreSQL 时钟捕获业务时刻；以已确认权益快照计入占用。授权与权益边界使用数据库 epoch 微秒和 UTC 微秒字符串，拒绝无效时间及未来开始却声称已确认的权益。
- 小时购买只检验成交时刻，日租检查整个 `[成交时刻,endAt)` 的授权生效、替换、失效及旧权益起止节点，任一节点 `已占 + 新增 > 有效额度` 就抛出 `GPU_QUOTA_EXCEEDED`。独立无卡零 GPU 跳过账户配额占用；策略本身只读，不中断既有权益或写资金/容量。
- `tests/quota.integration.test.mjs` 5/5 真实 PostgreSQL 通过，策略组验证旧权益超额、零 GPU 无卡、允许的小时与日租、无效及未来权益、授权失效后 1 微秒的边界、跨增额失效的日租整笔拒绝和无副作用，并验证审批与策略共用账户锁。

## V4 证据

`visual-evidence/story-2-3/react-over-limit-light-1280.png` 与 `v4-over-limit-light-1280.png`：同视口浅色配额页。正式页用已确认占用夹具呈现超额警示和 0 可新增；V4 只含原型固定占用，因此差异是必要的服务端业务提示。没有正式购买页面或入口，此 Story 不冒称购买链视觉验收。

## 待 Story 3.2 的明确接口边界

购买事务必须先与审批共用账户锁，再按全局锁序锁定并构造真实 Rental 未结束且已确认权益快照，调用本策略后在同事务占用与提交；日租目标完整区间由日租购买者提供。当前只有测试注入快照，没有 Rental 权威表或真实购买事务；3.2 必须针对该集成重测并复核锁序。高风险不同上下文代理发现的未来接入说明歧义已修正，其余检查通过，详见 `epic-2-independent-review.md`；人工审核待执行。
