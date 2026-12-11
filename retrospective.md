# GRIDLINE 两个 Sprint 复盘

## 两个 Sprint 的结果

Sprint 1 建立身份、余额、资源市场、GPU 配额和小时租借闭环。Sprint 2 补齐日租、独立无卡、保留恢复、模板与镜像、通知及运营保障。到 2026-12-11，两个 Sprint 共 9 个 Epic、31 个 Story 在状态文件中为 `done`。项目用户确认常规操作与七项受控场景复验通过。 [Sprint 规划](_bmad-output/implementation-artifacts/sprint-plan.md) · [Sprint 1 当时复盘](_bmad-output/implementation-artifacts/sprint-1-retrospective-2026-11-28.md) · [人工验收](_bmad-output/implementation-artifacts/manual-acceptance-2026-12-11.md)

## PPT 第 29 页度量表

2026-12-11 从同一代码基线实测学生端和管理端的通知未读角标。两路各 1 个难度相近的故事，相同评审标准和 Chrome/PostgreSQL 验收，正式项目历史数据另列。 [实验 A 实测报告与原始证据](_bmad-output/implementation-artifacts/experiment-a.md)

| 指标 | 完整 BMAD（X） | 直接实现（Y） | X − Y |
| --- | ---: | ---: | ---: |
| 平均单故事会话轮数 | 6 | 3 | +3 次 |
| 代码评审首轮通过率 | 0%（0/1） | 0%（0/1） | 0 个百分点 |
| 违反 project-context 的次数 | 0 | 1 | −1 次 |
| 与 ADR 冲突的实现次数 | 0 | 0 | 0 次 |
| 返工故事数 | 0 | 0 | 0 个故事 |

首轮统一浏览器检查 X 通过 7/9，Y 通过 8/9。两组首轮评审均要求修订，复验均通过 9/9。返工只统计置为 done 后再次修改实现的故事。

## 可复核的项目历史量

| 数据 | 实际结果 | 取数方法与边界 |
| --- | --- | --- |
| 冲刺状态流转 | 31 个故事、9 个 Epic 均为 done。状态文件有 34 次 Git 提交记录 | [Sprint Status](_bmad-output/implementation-artifacts/sprint-status.yaml) 及 `git log -- _bmad-output/implementation-artifacts/sprint-status.yaml` |
| 置 done 后修改过的故事 | 可复核下限 3/31，分别为 6.2、7.1、8.2 | 主线状态提交分别为 `b5bdd3d`、`4126461`、`baec38c`。后续代码提交分别为 `93fa217`、`546322b`、`3023f78`。样本来自主线中能与 Story 编号配对的修复及增强 |
| 接近收尾的系统回归 | Linux 非备份全量 200/202，两个失败分别定向复验通过。Windows 升级和真实备份 7/7。Chrome 全量 49/57，八项在 9.3 基线复现，9.4 定向 5/5 | [9.4 验收原文](_bmad-output/implementation-artifacts/story-9-4-acceptance.md)。这些结果反映不同版本及覆盖范围 |
| 100 并发性能 | 市场 p95 234.4ms，购买 p95 1876ms，1 笔成交 | 同一份 9.4 验收的实际 PostgreSQL 回归 |

## 实验 A 结论与复盘问题

1. **规划投入的净收益。** 这个样本发现完整规划少触发一次主题规约违反，多使用三个独立会话。首轮通过率和 ADR 冲突相同。若线性外推到 12 个同类故事，完整路径多 36 个上下文、少 12 次同类规约违反。两路实际共同评审时长为 181 秒与 82.5 秒，仅这一环节约多 19.7 分钟。人工投入未分项计时，当前无法确认净收益足以抵消规划。
2. **哪些条件可能反转。** 轻量故事和小团队更难摊薄额外规划。多人并行且需要统一容量、钱包、权限等契约时，先明确架构边界更可能减少下游协调。若频繁变更，需实记同步文档及约束的投入。
3. **哪些规约实际约束了实现。** X 按项目规约第 11 条复用已有主题令牌，Y 初稿硬编码颜色，评审后修正。两路都因服务端统计临时错误和读数刷新而请求变更。完整规划样本同样在折叠侧栏出现缺陷，按相同验收条件复测才能确认问题已经解决。 [项目上下文](_bmad-output/planning-artifacts/project-context.md) · [实验 A](_bmad-output/implementation-artifacts/experiment-a.md)

## 实验 B

按组员要求，此项不纳入本次交付。教师变更输入未发生。

## 仍需补证的质量边界

月度 99.9% 可用率需生产式完整月观测，NVDA 或 VoiceOver 系统级实测尚未记录。现有备份恢复、键盘交互和焦点测试见 [NFR 证据矩阵](_bmad-output/implementation-artifacts/requirements-verification.md)。后续若继续完善，优先修复八项浏览器基线回归和保留更完整的实验会话导出。交付时 Windows Chrome 定向 7/7，Windows 100 并发场景仍有 HTTP 500。当前复验与原 Linux 基线见 [需求证据附表](_bmad-output/implementation-artifacts/requirements-verification.md#2026-12-11-交付复验)。
