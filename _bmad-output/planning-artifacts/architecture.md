# GRIDLINE 架构与 ADR

架构以 React 控制台、NestJS 模块化 API、独立 Worker 及 PostgreSQL 组成。购买、容量、配额和账务共享数据库事务。各 Worker 使用受限角色和可重领租约，通知通过事务外发箱投递。数据模型、状态机、模块边界和故障恢复见 [方案设计](architecture/architecture-gpu-rental-system-2026-11-25/SOLUTION-DESIGN.md) 与 [架构脊柱 AD-1–15](architecture/architecture-gpu-rental-system-2026-11-25/ARCHITECTURE-SPINE.md)。

## 架构决策记录

ADR-001 至 ADR-006 整理自方案设计 §1 的六项已确认取舍。ADR-007、ADR-008 为已定稿事务设计的补充整理，对应的 AD 编号用于回查原设计。两条中的备选及理由为基于事务约束整理的架构取舍。

| ADR | 上下文与关联 | 采纳的方案 | 被否决的备选方案与理由 | 代价及验证 |
| --- | --- | --- | --- | --- |
| ADR-001 模块化单体 | FR-2、FR-23、NFR-1 | 按领域分模块，共享 PostgreSQL 事务 | 微服务。购买会跨容量、订单和钱包，需额外处理分布式一致性与补偿 | 需要维护模块边界。并发购买实测核对容量与唯一扣费 |
| ADR-002 客户端控制台 | FR-1、FR-7、NFR-7 | React 19、TypeScript 6、Vite 8 | Next.js App Router。以登录后交互为主，引入额外 SSR 状态与 API 边界 | 静态首屏加载。通过 V4 同状态对比与键盘测试 |
| ADR-003 TypeScript API | FR-17、NFR-5 | NestJS 12，控制器与领域逻辑分离 | Spring Boot。事务能力成熟，首版采用双语言会增大维护面 | 保持框架装饰器在边界。授权和账户隔离测试 |
| ADR-004 PostgreSQL 18 | FR-2、FR-12、NFR-1/2 | PostgreSQL 的行锁、事务、约束和数值类型 | MySQL。可以实现，但复杂余额与并发规则需要重新做同等验证 | 单主库需要备份及恢复演练 |
| ADR-005 数据库驱动 Worker | FR-8、FR-15、FR-22、NFR-4/6，对应 AD-10 | 独立 Worker、数据库租约与事务外发箱 | Redis 队列。新增运维组件及数据库与队列的双写一致性问题 | 控制扫描负载，验证超时重领、失败重试与唯一投递 |
| ADR-006 显式 SQL | FR-2、FR-23、NFR-1/2 | 关键事务采用显式 SQL 仓储 | ORM 主导。关键锁序和条件更新仍需原生 SQL，容易分散审查路径 | 增加手写 SQL，以真实 PostgreSQL 集成测试检验 |
| ADR-007 即时容量原子分配 | FR-2、NFR-1/3，对应 AD-2、AD-3、AD-13 | 在同一事务按固定顺序锁定容量与权益，锁内重验并原子提交 | 查询阶段判定成功后在另一事务写入。快照可能失效，并发请求均可看到同一张空卡 | 争用时可能排队，验证 100 请求只产生一笔有效购买 |
| ADR-008 账务写入与冻结价 | FR-11/12/14/23、NFR-2，对应 AD-6、AD-7、AD-15 | 通过统一账务事务核对冻结日块、流水及退款 | 根据退租时现价重算或修改旧流水。结果无法按原始成交价复算，也破坏审计 | 必须保存原价格，测试边界退租、重放和回滚 |

实现依赖的精确补丁版本由 [锁文件](../../package-lock.json) 固定。验收抽查入口见 [需求追溯与 NFR 证据](../implementation-artifacts/requirements-verification.md)。
