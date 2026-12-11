# Story 2.3 新 GPU 购买的完整配额校验

状态：`done`。2026-12-01，验收 Agent 按用户授权完成单项复核。后续组员确认的集中复验见 [人工验收汇总](manual-acceptance-2026-12-11.md)。
独立验收 Agent 实测：隔离 PostgreSQL 配额专项 5/5，Chrome 验证超额提示。小时成交、跨服务器配额、锁后重验及真实降额与退租、新购交错在租借专项复跑中通过。日租区间按策略测试验收。

## 实施与验收

- `apps/api/src/quota/quota-policy.ts` 导出 `checkGpuAddition(client,userId,gpu,mode,confirmedEntitlements,endAt)`，供未来购买者在原事务中调用。通过受限数据库函数锁用户账户，校验权益时间后用 PostgreSQL 时钟捕获业务时刻；以已确认权益快照计入占用。授权与权益边界使用数据库 epoch 微秒和 UTC 微秒字符串，拒绝无效时间及未来开始却声称已确认的权益。
- 小时购买只检验成交时刻，日租检查整个 `[成交时刻,endAt)` 的授权生效、替换、失效及旧权益起止节点，任一节点 `已占 + 新增 > 有效额度` 就抛出 `GPU_QUOTA_EXCEEDED`。独立无卡零 GPU 跳过账户配额占用；策略本身只读，不中断既有权益或写资金/容量。
- `tests/quota.integration.test.mjs` 5/5 真实 PostgreSQL 通过，策略组验证旧权益超额、零 GPU 无卡、允许的小时与日租、无效及未来权益、授权失效后 1 微秒的边界、跨增额失效的日租整笔拒绝和无副作用，并验证审批与策略共用账户锁。

## V4 证据

`visual-evidence/story-2-3/react-over-limit-light-1280.png` 与 `v4-over-limit-light-1280.png`：同视口浅色配额页。正式页用已确认占用夹具呈现超额警示和 0 可新增；V4 只含原型固定占用，因此差异是必要的服务端业务提示。没有正式购买页面或入口，此 Story 不冒称购买链视觉验收。

## Story 3.2 真实购买链补验

Epic 3 的 `rental_purchase` 已在同一数据库事务调用与审批共用的 `quota_lock_account`，锁定服务器与实际 Rental 权益后，以 `quota_current_grant` 和未结束 Rental 的权威 GPU 占用重验成交时刻的可购买额度，并与容量、资金预留和订单一起提交或回滚。它在 SQL 内实现小时购买的等价校验，**没有直接调用** TypeScript 的 `checkGpuAddition`；该策略仍供其原有日租区间规则与测试使用。跨服务器同账户并发的专项结果及独立评审结论以 Story 3.2 的最终验收记录为准。日租尚未开放成交，不能据此宣称其真实购买链已接通。原 Epic 2 人工审核状态不变，详见 `epic-2-independent-review.md`。
