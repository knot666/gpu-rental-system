# GRIDLINE 两个 Sprint 复盘

## 两个 Sprint 的结果

Sprint 1 建立身份、余额、资源市场、GPU 配额和小时租借闭环。Sprint 2 补齐日租、独立无卡、保留恢复、模板与镜像、通知及运营保障。到 2026-12-11，两个 Sprint 共 9 个 Epic、31 个 Story 在状态文件中为 `done`。项目用户确认常规操作与七项受控场景复验通过。 [Sprint 规划](_bmad-output/implementation-artifacts/sprint-plan.md) · [Sprint 1 当时复盘](_bmad-output/implementation-artifacts/sprint-1-retrospective-2026-11-28.md) · [人工验收](_bmad-output/implementation-artifacts/manual-acceptance-2026-12-11.md)

## PPT 第 29 页度量表

实验 A 尚无满足同一操作者、同日、同宿主和同模型条件的完整对照记录。下表保留实际测量口径。历史项目量单列，避免混入 X/Y 样本。 [实验 A 两组输入与记录表](_bmad-output/implementation-artifacts/experiment-a.md)

| 指标 | 完整 BMAD（X） | 直接实现（Y） | 怎么测 |
| --- | --- | --- | --- |
| 平均单故事会话轮数 | 待实测 | 待实测 | 从开始到置 done 开过的独立会话数，除以故事数 |
| 代码评审首轮通过率 | 待实测 | 待实测 | 首次 code-review 无变更请求的故事数 ÷ 总数 × 100% |
| 违反 project-context 的次数 | 待实测 | 待实测 | 按评审结论明确命中的项目规则条目计数 |
| 与 ADR 冲突的实现次数 | 待实测 | 待实测 | 记录评审或集成发现的独立架构偏离，重复报告去重 |
| 返工故事数 | 待实测 | 待实测 | 同一观察窗内，置 done 后又修改实现的故事数 |

## 可复核的项目历史量

| 数据 | 实际结果 | 取数方法与边界 |
| --- | --- | --- |
| 冲刺状态流转 | 31 个故事、9 个 Epic 均为 done。状态文件有 34 次 Git 提交记录 | [Sprint Status](_bmad-output/implementation-artifacts/sprint-status.yaml) 及 `git log -- _bmad-output/implementation-artifacts/sprint-status.yaml` |
| 置 done 后修改过的故事 | 可复核下限 3/31，分别为 6.2、7.1、8.2 | 主线状态提交分别为 `b5bdd3d`、`4126461`、`baec38c`。后续代码提交分别为 `93fa217`、`546322b`、`3023f78`。样本来自主线中能与 Story 编号配对的修复及增强 |
| 接近收尾的系统回归 | Linux 非备份全量 200/202，两个失败分别定向复验通过。Windows 升级和真实备份 7/7。Chrome 全量 49/57，八项在 9.3 基线复现，9.4 定向 5/5 | [9.4 验收原文](_bmad-output/implementation-artifacts/story-9-4-acceptance.md)。这些结果反映不同版本及覆盖范围 |
| 100 并发性能 | 市场 p95 234.4ms，购买 p95 1876ms，1 笔成交 | 同一份 9.4 验收的实际 PostgreSQL 回归 |

## 实验 A 结论与复盘问题

1. **规划投入的净收益。** 现阶段无法用对照数据判断正负。项目中可见架构及项目规约帮助定位锁序、对象授权和故障恢复问题。本次实测需分别填入五项的差值，并另计人工主动作业分钟。用 `12 × (Y 人工分钟 − X 人工分钟) − X 路径额外可复用规划分钟` 估算净时间收益。各计数单独乘以 12，禁止把百分比、次数和分钟相加。
2. **哪些条件可能反转。** 故事少、协作人少、领域熟悉且规则短时，可复用的规划投入难以摊薄。故事多、多人并行、跨钱包和容量事务的接口易冲突时，一次明确锁序和状态所有权可复用于多故事。变更频率高时须把同步维护成本实记入规划投入。
3. **哪些规约实际约束了实现。** 独立评审记录可核查规则 6（幂等与重试）、规则 9（服务端对象权限）、规则 10（运行角色最小权限）在调价重复提交、运行角色过宽和失败通知重排中触发修正。对账与优雅停机记录体现规则 12 的证据要求。具体复核入口为 [项目上下文](_bmad-output/planning-artifacts/project-context.md)、[Story 1.5](_bmad-output/implementation-artifacts/spec-1-5-resource-price-policy.md) 和 [Story 9.2](_bmad-output/implementation-artifacts/story-9-2-acceptance.md)。X/Y 完成后再按需求、架构、项目规约归因每个实际发现。

## 实验 B

按组员要求，此项不纳入本次交付。教师变更输入未发生。

## 仍需补证的质量边界

月度 99.9% 可用率需生产式完整月观测，NVDA 或 VoiceOver 系统级实测尚未记录。现有备份恢复、键盘交互和焦点测试见 [NFR 证据矩阵](_bmad-output/implementation-artifacts/requirements-verification.md)。后续若继续完善，优先修复八项浏览器基线回归和保存实验的原始会话。交付时 Windows Chrome 定向 7/7，Windows 100 并发场景仍有 HTTP 500。当前复验与原 Linux 基线见 [需求证据附表](_bmad-output/implementation-artifacts/requirements-verification.md#2026-12-11-交付复验)。
