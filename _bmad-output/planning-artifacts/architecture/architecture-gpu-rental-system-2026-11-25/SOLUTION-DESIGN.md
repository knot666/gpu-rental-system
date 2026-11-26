# GRIDLINE 系统架构设计

> 2026-11-26。业务基线：[PRD](../../prds/prd-gpu-rental-system-2026-11-25/prd.md)；体验基线：[DESIGN](../../ux-designs/ux-gpu-rental-system-2026-11-25/DESIGN.md)、[EXPERIENCE](../../ux-designs/ux-gpu-rental-system-2026-11-25/EXPERIENCE.md)、[V4 原型](../../ux-designs/ux-gpu-rental-system-2026-11-25/mockups/console-visual-v4.html)。六项选型与 Node.js 26 LTS 已获用户确认。UX 源文档由 Sally 单独定稿；原型中的固定数据、演示价格和本地 JS 状态不是后端业务规则。

## 1. 已确认技术路线

| 议题 | 方案与取舍 | 推荐 |
| --- | --- | --- |
| 系统形态 | A 模块化单体：一个数据库事务可覆盖容量、订单、钱包，部署简单，但须守住模块边界。B 微服务：独立扩容方便，但购买需要分布式一致性、补偿和消息设施，当前无必要。 | **A** |
| 前端 | A React 19.3 + TypeScript 6 + Vite 8.3 SPA：适合登录后高交互控制台，V4 迁移直接；首屏需静态资源加载。B Next.js App Router：路由/服务端渲染一体，但此产品主要是鉴权后的动态界面，增加服务端渲染状态与 API 边界。 | **A** |
| 后端 | A NestJS 12 + TypeScript：模块、守卫、验证和 OpenAPI 体系一致；要防止把框架装饰器渗透到领域层。B Spring Boot：成熟事务体系，但与前端双语言增加首版维护面。 | **A** |
| 数据库 | A PostgreSQL 18：选择仍受支持的成熟线，行锁、事务、约束、数值和时间类型满足核心一致性；单主库需备份与故障恢复。B MySQL：可行但当前团队无既有约束，复杂余额/并发规则需另做同等验证。 | **A** |
| 后台任务 | A 同代码库独立 worker + PostgreSQL 租约/外发箱：基础设施少，任务可重试；需限制扫描负载。B Redis 队列：吞吐高但增加运维与双写一致性。 | **A** |
| 数据访问 | A 显式 SQL 仓储 + 小型查询封装：锁顺序、条件更新和账本约束可审查；手写 SQL 较多。B ORM 主导：普通 CRUD 快，但关键事务仍需原生 SQL。 | **A，普通查询可用类型化查询器** |

版本以立项时的官方稳定线为基线，实际初始化锁定补丁版本并做安全审查；不在设计阶段下载安装包。[React 19.3](https://react.dev/versions)、[Vite 8.3 维护线](https://vite.dev/releases)、[Nest 12/TypeScript 6 迁移要求](https://docs.nestjs.com/migration-guide)、[Node 26 LTS](https://nodejs.org/en/about/previous-releases)、[PostgreSQL 18 支持期](https://www.postgresql.org/support/versioning/)及[行锁](https://www.postgresql.org/docs/18/explicit-locking.html)均已核对官方资料。具体补丁版本与依赖锁文件在实现时确定。

### 模块与运行时

```mermaid
flowchart TB
  B[浏览器 React 控制台] --> G[同源反向代理]
  G --> A[NestJS API]
  A --> C[认证/目录/配额/租借/实例/钱包/镜像/监测/通知/报表]
  W[独立 worker: 定时任务与外发箱] --> C
  C --> P[(PostgreSQL 主库)]
  P --> BK[加密备份与恢复演练]
```

API 进程不执行长轮询任务；Worker 调用同一应用服务，不绕过校验。首版只部署 Web、API、Worker、PostgreSQL 四组件，各一份运行实例。Catalog 管服务器、GPU 型号、价格和新售；Allocation 管容量计数；Quota 管额度；Rental 管小时/日/无卡权益和日块；Instance 管运行/数据保留；Wallet 管余额与账本；Image/Template 管来源版本；Monitor 管模拟样本和判定；Notice/Audit/Reporting 分别管理通知、审计和只读统计。报表从订单/账本与容量事件投影，不能反向改账。

## 2. 数据模型与 ER 图

```mermaid
erDiagram
  USER ||--|| WALLET : owns
  USER ||--|| QUOTA_ACCOUNT : owns
  USER ||--o{ QUOTA_REQUEST : submits
  USER ||--o{ INSTANCE : owns
  USER ||--o{ PERSONAL_IMAGE : owns
  SERVER ||--|| SERVER_CAPACITY : has
  SERVER ||--o{ INSTANCE : hosts
  INSTANCE ||--o{ RENTAL : has_history
  RENTAL ||--o{ RENTAL_DAY_BLOCK : freezes_price
  RENTAL ||--o{ PRICE_SEGMENT : accrues
  RENTAL ||--o{ RESERVATION : funds
  WALLET ||--o{ LEDGER_ENTRY : posts
  RENTAL ||--o{ LEDGER_ENTRY : references
  INSTANCE ||--o{ MONITOR_SAMPLE : samples
  TEMPLATE ||--o{ TEMPLATE_VERSION : publishes
  TEMPLATE_VERSION ||--o{ INSTANCE : seeds
  PERSONAL_IMAGE ||--o{ INSTANCE : seeds
  USER ||--o{ NOTIFICATION : receives
  USER ||--o{ AUDIT_EVENT : acts
  IDEMPOTENCY_REQUEST ||--o{ OUTBOX_EVENT : triggers
  JOB_CLAIM ||--o{ JOB_ATTEMPT : retries
```

| 表或聚合 | 关键字段与约束 |
| --- | --- |
| `user`, `user_role`, `session` | UUID、状态、密码哈希/会话哈希；角色 student/admin，紧急权限单独授予，服务端按对象归属检查。 |
| `server`, `server_capacity` | 型号、新售状态、四维 `capacity` 和 `occupied` 整数；CPU 为核、内存/存储为 MiB、GPU 为张；每维 CHECK 非负且占用不超容量。占用包含保留数据存储；`server_capacity` 是新售/价格/容量变更的共同串行化父锁。 |
| `quota_account`, `quota_request`, `quota_grant` | 账户基础值 2；申请正整数、原因及唯一最终决议；批准记录 `effective_at/expires_at`，最新批准替换前条；已有租借不被改写。账户行是用户 GPU 并发写入的串行化点。 |
| `instance`, `rental`, `rental_day_block` | 实例固定 owner/server/来源版本、`runtime_state`、`data_state`、保留截止、乐观版本；多段历史租借但最多一段活跃；日块各有 `[start,end)` 与冻结成交价；租借有模式、结束原因、开始/结束时刻和结算状态。 |
| `allocation` | 每租借四维占用快照及 `released_at`；保留存储转由实例持有；唯一活跃分配与容量计数保持可对账。 |
| `price_version`, `price_segment` | 服务器/型号/维度/模式价格及生效区间、通知时间；订单引用版本，变价产生新段；日块保存成交价而非读取当前价。 |
| `wallet`, `reservation`, `ledger_entry`, `ledger_txn` | 钱包可用/已预留整数；预留绑定订单、截止时刻与上界；账本交易键唯一，分录不可更新/删除，借贷和为零；平台对方账户体现模拟币发放、收入、退款。 |
| `personal_image`, `image_storage_period`, `template`, `template_version` | 镜像属主、大小、冻结状态、来源引用仅供追溯；模板发布后版本不可变，实例保存创建时版本/镜像快照；镜像删除不级联实例。 |
| `monitor_sample`, `idle_window` | 样本序号、采样时刻、利用率、计算活动、显存读写、有效性；同指标同时间戳冲突可检测；空闲起点仅是可复核派生状态。 |
| `idempotency_request`, `outbox_event`, `notification`, `audit_event`, `job_claim`, `job_attempt` | 命令键与请求哈希/响应；通知目标与状态；审计前后状态、证据、关联账本；任务唯一业务键、领取租约和重试信息。 |

主键 UUID，唯一约束包括 `(actor,operation,idempotency_key)`、`(rental_id,day_index)`、`(rental_id,settlement_kind)`、`(recipient_id,notice_kind,object_id,scheduled_at)`、`(job_kind,object_id,due_at)`。外键不对账本和审计做级联删除。实例数据删除表达为元数据状态；当前模拟系统的“代码/数据集”仅是模拟元数据/占用，不存放真实文件。若未来存真实文件，另设对象存储和删除证明，必须重审设计。

### 数据库约束及写权限

| 不变量 | PostgreSQL 落地 |
| --- | --- |
| 四维容量 | `server_capacity` 每维 `capacity >= 0`、`occupied >= 0`、`occupied <= capacity` 的 CHECK；运行角色只能经有条件更新函数调整计数，四维作为一次更新。延迟约束触发器在提交时比对分配表未释放的 GPU/CPU/内存和实例活跃/保留存储汇总。 |
| 活跃租借唯一 | `rental(instance_id) WHERE state IN ('active','billing_pending')` 部分唯一索引；所有活跃转移先关闭旧租借再建新租借，事务不跨越违反索引的中间状态。每个租借终结和退款事件各有唯一业务键。 |
| 钱包与冻结 | `wallet.available >= 0`、`wallet.held >= 0` CHECK；冻结交易经受限函数同步更新钱包和 reservation，延迟约束触发器校验 `held = SUM(active reservation.amount)`，并核对钱包可用/冻结快照分别等于该用户两类账本账户的净余额。账本账户按用户和类型唯一映射，平台收入/递延独立账户。运行角色不得直接改钱包或账户映射。 |
| 双分录 | `ledger_entry.amount_minor` 为非零有符号整数；每个 `ledger_txn` 的延期约束触发器提交前验证至少两条分录且 `SUM(amount_minor)=0`。`posted` 后禁止 UPDATE/DELETE；冲正创建新交易且引用原交易，唯一外部交易键防重复。 |
| 关系与版本 | FK 限制孤儿分配/日块/预留，`start < end` CHECK，模板版本及价格版本只追加。账本/审计不级联删除，运行角色仅授予所需表/函数权限。 |

延迟触发器必须覆盖相关父行及子分录的 INSERT/UPDATE/DELETE，不能只在父行插入时检查；核对在提交时进行。容量和钱包的计数约束能防负数/超上限，分配、预留和双分录汇总触发器防“计数正确但明细错误”。迁移需要附真实 PostgreSQL 约束失败测试。[部分唯一索引](https://www.postgresql.org/docs/18/indexes-partial.html)与[可延迟约束触发器](https://www.postgresql.org/docs/18/sql-createtrigger.html)由 PostgreSQL 18 支持。

## 3. 四维分配、配额和状态

购买事务：登记幂等请求 → 无锁发现相关逾期权益 → 预先整理全部锁行 → 按下表取锁 → 重验逾期集合并在同事务核对/结算到期权益 → 核验新售、来源权限、四维容量、配额、价格版本与余额 → 捕获一次业务 `effective_at` 并按该时刻复核边界 → 写分配/日块/租借/预留或预扣/账本/审计/外发箱 → 条件更新四维占用 → 提交唯一结果。锁集合在取锁后变化时回滚并重新发现，绝不逆序补锁。失败给具体短缺维度与重新报价要求；不留下半单。

### 全局锁矩阵

| 级别 | 行与排序 | 购买/恢复 | 结束/到期/清理 | 配额/镜像/管理 | Worker |
| --- | --- | --- | --- | --- | --- |
| 0 | `idempotency_request` 或 `job_claim` 唯一业务键 | 先占原命令键 | 先占结束键 | 先占管理键 | 领取事务只锁 claim 后提交；执行时再按全序开始 |
| 1 | `quota_account`、`image_account`、可变 `quota_grant`，按 `user_id`、表名、ID 升序 | GPU 买入锁 quota；镜像来源使用锁 image | GPU 结束需 quota 序列化；镜像冻结锁 image | 审批先 quota，旧授权变更仍在本级；镜像额度先 image | 所涉账户在服务器之前锁 |
| 2 | `server_capacity`，按 `server_id` 升序；是 `server` 新售与 `price_version` 写入的父锁 | 所选服务器与需核对的到期权益所在服务器 | 释放/清理所在服务器 | 缩容、停新售、变价先锁它 | 到期/闲置/清理均按此级 |
| 3 | `quota_request`、`instance`、`rental`、`allocation`、`reservation`，按表名及 UUID 升序 | 原实例/租借与目标逾期权益 | 目标租借/实例/分配 | 申请决议在 quota 后锁申请行 | claim 已提交，重启事务后按同序取业务行 |
| 4 | `wallet`，按 `user_id` 升序 | 预扣/预留及逾期结算 | 最终结算/退款 | 余额发放、镜像计费 | 周期结算/补账 |
| 5 | `ledger_txn`、`ledger_entry`、`audit_event`、`outbox_event` | 写结果 | 写结果 | 写结果 | 写结果 |

同一级多行统一按字节序 UUID 排序；`SELECT ... ORDER BY id FOR UPDATE` 的执行锁序仍须由实现测试验证，必要时逐行锁定。发现阶段只能无锁读取，不能先持有实例、任务或钱包锁再回头取 quota/server。审批取锁顺序固定为 quota→旧 grant→quota_request；镜像计费为 image_account→wallet；管理员余额发放只取 wallet；管理员停新售/变价/缩容先锁 `server_capacity`，再写 `server`/追加不可变 `price_version`，禁止任何写入绕过父锁。模板版本及价格版本只追加，读取旧版本无需额外锁。购买持有同一父锁读取最终新售/价格版本并以锁后 `effective_at` 重验。购买碰到逾期日租/小时权益时，先读出相关用户与租借 ID 形成完整集合，按 1→5 一次取锁，重验后在同事务完成到期结算和新购；内联核对只用购买命令键与租借唯一结算键，**不再取得 0 级 `job_claim`**。如集合变化则重试。所有减少钱包可用额的命令均须发现同用户临近到期租借，提前纳入 1—4 级锁集合，并在支出前优先续保；发现不足则回滚重试，不能在钱包锁后补取低级锁。任务领取使用 `SKIP LOCKED` 仅作任务分派，不能把它用于服务器容量行。所有跨模块命令遵守同一序列；超时/死锁重试保留幂等键。[PostgreSQL 行锁](https://www.postgresql.org/docs/18/explicit-locking.html)与[`SKIP LOCKED` 语义](https://www.postgresql.org/docs/18/sql-select.html)是此设计依据。

### 生效时间

PostgreSQL 的 `now()` 等于 `transaction_timestamp()`，固定为事务开始时刻；`statement_timestamp()` 为语句开始时刻；`clock_timestamp()` 是调用时的真实时钟，等待行锁后仍前进。购买、审批、主动关机/退租、恢复、价格配置的生效时刻，均在取锁并完成主要校验后用数据库 `clock_timestamp()` 捕获一次 `effective_at`，同一命令的订单/容量/账本/审计共用这个值；需按该时刻再次核验价格、配额和截止。**成功提交后，`effective_at` 是业务线性化点**；即使提交在截止时刻之后完成，也以捕获时刻的最终校验为准，期间不做外部调用或长计算，锁/事务超时则回滚。提交失败没有生效事件。日租到期用原 `end_at`，余额用已付覆盖截止，清理用原 `retain_until` 作为业务边界；Worker 实际执行时间只用于审计，不延后这些截止。用户等待锁和事务开始到捕获 `effective_at` 的时间不计入租借。数据库时间函数差异已按[官方文档](https://www.postgresql.org/docs/18/functions-datetime.html)核对。

同一服务器的 CPU/内存/GPU/存储计数按一个容量行锁串行化；不同服务器可并行。用户配额账户行串行化其所有 GPU 新购；已有占用的权威是未结束且已确认的 GPU 权益，缓存计数只能同事务维护并对账。日租在首次购买时冻结天数与四维规格，租期中无延长或改规格命令。订单结束后计算资源释放；再次使用必须按当时余量重新选配并创建新订单，不保留旧卡或旧价格。日租超额新权益检查在当前时刻及已知增额到期/替换节点分段计算，旧单占用始终计入且不重复算。若新批准的较低额度使旧日租成为例外，旧日块仍履行；结束后的新购重新校验。

```mermaid
stateDiagram-v2
  state Rental {
    [*] --> Active
    Active --> BillingPending: 计费暂不可核对
    BillingPending --> Active: 补算资金足额
    Active --> Ended: 主动/到期/余额/闲置/紧急
    BillingPending --> Ended: 补算余额不足或合规结束
  }
  state Runtime {
    [*] --> GpuRunning: 小时/日租新购
    [*] --> CpuRunning: 独立无卡新购
    GpuRunning --> CpuRunning: 仅日租切无卡
    GpuRunning --> Stopped: 日租关机
    CpuRunning --> GpuRunning: 日租有卡开机
    CpuRunning --> Stopped: 日租关机
    Stopped --> GpuRunning: 日租有卡开机
    Stopped --> CpuRunning: 日租无卡开机
    GpuRunning --> Stopped: 租借结束
    CpuRunning --> Stopped: 租借结束
  }
  state Data {
    [*] --> ActiveData
    ActiveData --> Retained: 租借结束
    Retained --> ActiveData: 原服务器重新购买成功
    Retained --> Cleaned: 到期或主动删除
  }
```

| 事件 | Rental | Runtime | Data | 容量/计费原子结果 |
| --- | --- | --- | --- | --- |
| 小时 GPU / 日租新购 | `active` | `gpu_running` | `active_data` | 占四维；小时预留、日租预扣。 |
| 独立无卡新购 | `active` | `cpu_running` | `active_data` | 只占 CPU/内存/存储，无 GPU/配额。 |
| 日租切无卡/有卡或关机 | 仍 `active` | `cpu_running/gpu_running/stopped` | 仍 `active_data` | 四维与日费均不变。 |
| 小时/独立无卡确认关机或主动结束 | `ended` | `stopped` | `retained` | 结算秒费、释放计算占用；存储转保留。 |
| 日租到期/主动退租/紧急结束 | `ended` | `stopped` | `retained` | 按对应退款规则处理，释放计算占用；存储转保留。 |
| 小时有效空闲满 5 小时 | `ended` | `stopped` | `retained` | 仅小时适用，结束原因 `idle_reclaimed`；同事务结算与释放。 |
| 小时/独立无卡确证余额不可支付下一秒 | `ended` | `stopped` | `retained` | `ended_at` 为最后可付边界；不产生负余额。 |
| 计费/Worker 暂时不可核对 | `billing_pending` | 保留原运行态及资源 | 仍 `active_data` | 冻结其他新支出、告警；补算资金足额则回 `active`，不足则按最后可付边界结束。 |
| 保留期成功恢复 | 新 Rental `active`，旧单仍 `ended` | GPU 购入 `gpu_running`，独立无卡购入 `cpu_running` | `active_data` | 原服务器即时新购；同事务撤销清理资格，存储不重复占。 |
| 保留期到期清理/主动删除 | 旧单仍 `ended` | `stopped` | `cleaned` | 仅释放实例存储；个人镜像不变。 |

三元组状态必须由同一应用服务事务转换，不能让两个 Worker 分别改 Rental 和 Data。结束时原子释放 GPU/CPU/内存及配额占用，存储从活跃转保留，设置 `retain_until = effective_end_at + 15×86400 秒`。恢复失败不更改截止；清理先按全局锁序锁服务器及实例，重验仍保留且到期后才释放存储。`billing_pending` 是技术待核状态，不改变 PRD 的有卡/无卡/关机文案；界面额外显示账务待核和已确认的覆盖截止。

## 4. 计费与资金一致性

金额采用模拟币最小记账单位的整数，内部单价用 `numeric` 精确到足够小数位；禁止浮点。所有正数费用与比例退款的“四舍五入”固定为 `ROUND_HALF_UP` 到最小记账单位，服务端与 PostgreSQL 必须给同一结果。日租首次购买时一次预扣全部日块金额并冻结成交价。主动退租按 `[start,end)` 计算：已开始块不退，未来完整块按各块原价全退；紧急结束时在同一事务先按有效结束时刻确认所有已开始块的收入，当前块未用秒数 × 该块冻结价 / 86400 后 `ROUND_HALF_UP` **一次**，从收入冲减；未来完整块按成交价整数从递延收入返还。恰在块边界时该块未开始。退款交易键绑定订单与结束事件；重复结束返回原结算。

小时/无卡从开始时间起按价格段积分。令 `C(t)=Σ(各价格段每小时价 × 精确使用秒数 / 3600)`，单位为最小记账单位的精确十进制数。已确认周期结算额 `S(t)=floor(C(t))`；每次只把 `S(t)-已结算额` 从本订单冻结转平台收入，不逐周期四舍五入。终止时用 `round(C(T))` **对全订单只舍入一次**，扣补差并释放全部未用冻结。预留额始终至少为 `ceil(C(paid_through))-已结算额`，故终止舍入不会欠费；预留和周期结算均有各自流水。价格变更至少提前 24 小时通知在跑订单，届时切换价格段，不追改旧段。

预留目标 `H` 默认 60 秒，运营可配置为 60—300 秒并审计生效时刻；变更只影响下一次续保，已冻结覆盖不缩短。续保提前量 `A` 默认 30 秒，可配置为 15 秒至 `min(60 秒,H/2)`；Worker 在 `paid_through-A` 前后尝试，**新目标从原 `paid_through` 起连续延伸 H 秒**，不可从提前执行的当前时刻重算。API 读/写命令也可按同一事务规则补续。余额不够覆盖 H 时，从原截止二分求余额足以覆盖的最多整数秒并预留；连下一秒不可付时才以最后可付边界结束。Worker 失败要重试且告警，`paid_through` 过去但尚未确证余额不足时进入 `billing_pending`，不因定时器短暂停摆自动终止，容量继续占用。故障段是系统暂保的模拟权益，尚未冻结的秒数**不能先记收入**。所有减少钱包可用额的命令即使还未检测到 Worker 故障，也必须在支出前按锁矩阵优先处理同用户临近到期/逾期租借，防止新购或镜像费抢走续保资金。恢复时同一钱包事务按 `paid_through`、租借 ID 顺序处理全部受影响租借；只有历史应付及下一目标窗足额冻结后才确认故障段并连续覆盖至当前时刻，确实余额不足则仅结算到最后可付整数秒并结束，超出保障边界的秒数不追收。每笔结果可查。若账本本身不可核对，则按 AD-12 保留权益、暂停受影响新售并待人工对账。价格与资金预留上界均按已公布的生效价格段计算。

钱包有 `available` 与 `held`，`cash_balance = available + held` 且 `held` 等于活跃预留之和。预留只在用户可用与冻结账户间转移，结算才转平台收入；日租预扣先转递延收入，日块开始转收入，紧急当前块退款冲减收入、未来块退款冲减递延收入。日租预扣、小时结算、镜像费用、退款、余额发放均经 Wallet；订单专属预留不可被镜像账单占用。镜像按人汇总存储占用，按秒累计费用；费用任务依统一锁序锁镜像账户与钱包，余额无法支付下一秒时确定冻结起点，已有镜像只读保留、不再收费，补足余额时从恢复时刻重新计费，不追收冻结段。因多镜像共享余额，冻结状态按用户镜像账户统一决定。对账任务逐项比较账本净额、钱包快照、订单预扣/结算、预留和容量分配；差异留异常事件并暂停受影响新售，修复用冲正交易。

## 5. 配额、模拟监测和定时任务

配额申请独立 API，不选服务器、不占资源、不扣费。审批事务锁申请和配额账户；批准瞬间写新 `quota_grant` 并将旧授权标记被替代；到期用 Asia/Shanghai 日历月规则计算，例如 1 月 31 日 10:00 至 2 月末 10:00。审批重复返回原结果；降低额度不能触发终止任务。到期提醒和额度展示由同一授权区间推导。

模拟监测有确定性场景种子，定时生成 GPU 利用率、计算活动、显存占用及读写活动；允许注入缺测/冲突以验收。首个全指标有效且空闲的样本时刻成为候选 `idle_since`，相邻有效样本间隔至多 2 分钟且期间无活动/冲突才保持连续；任何活动或缺测超窗/冲突归零并告警。静态显存占用本身不视为活动。`idle_since + 5h` 有有效样本覆盖才发小时 GPU 结束命令；任务再读取锁定后的样本和订单状态。日租/无卡永不由此回收。

Worker 以 `clock_timestamp()` 扫描日租到期、预留续保、镜像费用、72/24 小时清理提醒和到期清理。扫描时刻只决定任务是否应执行；到期权益使用固有 `end_at`/`retain_until`，余额结算用上节规则。购买前若同服务器存在已到期但未处理的权益，按锁矩阵把到期核对与新购放进一个事务；锁集合无法稳定时返回暂时待核而不按过时占用直接拒绝。单 Worker 以 `FOR UPDATE SKIP LOCKED` 领取任务并提交领取事务，然后重新开启领域事务；任务租约过期可重领，唯一业务键和状态条件保证幂等。通知通过同库 outbox 提交后投递，站内通知先落库；可验证邮箱邮件为可选通道，失败记录但不延长权益。清理先无锁读固定服务器 ID，再按 Server→Instance 锁序重验；失败保留待处理状态与告警，重试不删除镜像。

## 6. API、认证与异常

| 范围 | 主要接口（均 `/api/v1`） |
| --- | --- |
| 认证/用户 | `POST /auth/login`, `POST /auth/logout`, `GET /me`, `GET /me/overview` |
| 目录与报价 | `GET /servers`, `GET /servers/{id}`, `GET /prices`, `POST /quotes`；结果含四维快照、价格版本、快照时间、额度和非承诺估算。 |
| 租借/实例 | `POST /rentals`, `GET /rentals`（本人历史订单）, `GET /rentals/{id}`, `POST /rentals/{id}/end`, `GET /operations/{key}`, `GET /instances`, `GET /instances/{id}`, `GET /instances/{id}/monitoring?range=`, `POST /instances/{id}/runtime`, `POST /instances/{id}/restore`, `DELETE /instances/{id}/retained-data`。 |
| 配额/镜像 | `GET /quota/current`, `GET/POST /quota/requests`, `GET /quota/requests/{id}`, `POST /quota/requests/{id}/withdraw`, `GET/POST /images`, `GET /images/{id}`, `DELETE /images/{id}`, `GET /templates`, `GET /templates/{id}/versions`。 |
| 余额/通知 | `GET /wallet`, `GET /ledger`, `GET /notifications`, `POST /notifications/{id}/read`。 |
| 管理资源/价格 | `GET/POST /admin/servers`, `GET/PATCH /admin/servers/{id}`, `GET/POST /admin/price-versions`, `PATCH /admin/policies/day-limit`, `GET/PATCH /admin/image-quotas/{userId}`。 |
| 管理审批/模板 | `GET /admin/quota/requests`, `GET /admin/quota/requests/{id}`, `POST /admin/quota/requests/{id}/decision`, `GET/POST /admin/templates`, `POST /admin/templates/{id}/versions`。 |
| 管理运营/账务 | `GET /admin/instances`, `GET /admin/rentals`, `POST /admin/rentals/{id}/emergency-end`, `POST /admin/wallet/grants`, `GET /admin/ledger`, `GET /admin/reconciliation`, `GET /admin/audit`, `GET /admin/alerts`, `GET /admin/reports`。 |

写命令带 `Idempotency-Key`、请求哈希和可选实体版本；确认价格变化返回 `PRICE_CHANGED` 和新报价，要求用户再次确认。`GET /operations/{key}` 供超时后查唯一结果。业务错误统一 `code/message/details/requestId`；400 参数、401 未登录、403 越权、404 隐藏无权对象、409 版本/价格冲突、422 容量/配额/余额不足、503 账务不可核对。错误不泄露他人实例。事务失败不提前向前端报成功。

实例列表/详情明确返回 `rental_entitlement`、`runtime_state`、`allocation`、`data_state/retain_until`、`billing_state`、`monitor_quality` 六组独立字段；监控接口返回样本时刻、有效性与空闲判定，不把缺测值变成零。`POST /instances/{id}/restore` 与 `POST /rentals` 调用同一个原子购买服务、同一幂等键规则，锁定原服务器并新建 Rental，旧 Rental 保持 `ended`；请求体包含模式、四维与来源，结果为实例 ID、新租借 ID、精确起点和费用。历史订单可分页筛选模式、状态、结束原因和时间，余额流水含对应订单与价格段。管理员实例接口只含元数据，不返回模拟代码/数据集内容。写命令的状态/价格冲突都返回当前实体版本及可重查入口。

### FR—模块—API—验收测试映射

| FR | 主责模块 | API / 后台入口 | 关键验收测试 |
| --- | --- | --- | --- |
| 1—2 | Catalog、Allocation | `GET /servers`, `POST /quotes`, `POST /rentals` | 快照时刻；100 请求争最后一张 GPU；四维任一不足零半单。 |
| 3—4 | Rental、Pricing | `POST /rentals`, `GET /rentals/{id}` | 小时按秒；13:07 日租到 13:07；首次确定天数；无延长或改规格接口；结束后新购无优先权。 |
| 5—6 | Quota | `GET /quota/current`, `GET/POST /quota/requests`, 管理决议 | 跨增额失效日块拒绝；低额批准保留旧单；1 月 31 日月末回退。 |
| 7—9 | Rental、Instance、Monitor | `GET /instances/{id}`, `POST /instances/{id}/runtime`, `POST /rentals/{id}/end`, Worker | 日租关机四维不释放；小时关机/空闲回收原子三态转换。 |
| 10 | Template、Image | `GET /templates/{id}/versions`, `GET /images`, `POST /rentals` | 版本冻结；私有镜像越权拒绝。 |
| 11—12 | Wallet、Pricing、Rental | `GET /wallet`, `GET /ledger`, 购买/当前订单滚动预留/结束/紧急结束 | 60 秒预留、Worker 故障恢复、一次最终舍入、日块边界/紧急退款。 |
| 13—14 | Rental、Wallet | `POST /rentals`, `GET /rentals`, `GET /ledger` | GPU 售罄仍可无卡；历史时间/费用可复算。 |
| 15—16 | Instance、Image、Allocation | `POST /instances/{id}/restore`, `DELETE /instances/{id}/retained-data`, `GET/POST /images`, Worker | 15 天最后一秒；失败不延时；镜像不级联；冻结期不追费。 |
| 17—18 | Auth、Audit、所有命令 | 管理接口、`GET /operations/{key}`, `GET /admin/audit` | 越权零成功；重复/超时唯一结果；账务异常保护。 |
| 19—20 | Catalog、Quota | `PATCH /admin/servers/{id}`, 管理审批接口 | 缩容低于占用拒绝；审批不查服务器余量。 |
| 21—22 | Monitor、Notice | `GET /instances/{id}/monitoring`, `GET /notifications`, Worker | 缺测归零不回收；72/24 小时提醒幂等。 |
| 23—24 | Wallet、Audit、Reporting | `GET /ledger`, `GET /admin/reconciliation`, `GET /admin/reports` | 双分录零和；报表与订单/流水/容量逐项核对。 |

认证用服务端会话与 HttpOnly、Secure、SameSite Cookie，密码采用成熟算法的有盐哈希；登录限流、CSRF 防护、会话轮换和到期失效。学生仅访问自己对象；普通管理员仅实例元数据；紧急权限另设 RBAC 权限并强制事由枚举、证据、通知与审计。审计只追加且限制读取权限，保留策略独立于实例数据清理。

## 7. 前端继承 V4

V4 的学生概览、市场、同页三模式选配、实例列表/详情、镜像、配额、账单、通知及管理员工作区拆成 React 页面与共用组件。将 `DESIGN.md` frontmatter 中浅/深主题颜色、字号、间距、圆角生成 CSS 变量；品牌蓝 `#4056D7`、辅助紫 `#6558A9`，GPU/CPU/内存/存储固定数据色，不从 V4 的硬编码示例价推导真实价格。保留三条线 Logo、“算力，尽在掌握。”、浅色默认、深色本地偏好、折叠导航和紧凑信息层级。

前端用服务端返回的 `entitlement/runtime/allocation/data/monitor` 分列渲染，不再使用原型的单一 `state` 作为业务真值。市场快照、报价、余额估算标时刻；提交期间禁重复点击，但网络超时只查询原幂等键。危险操作有结果清单与确认；日租关机提示继续占用，小时/无卡关机提示结束与 15 天保留。日租详情只展示已购日块及到期时刻，不提供延长或租期内改规格；结束后从市场新购，保留数据恢复须锁原服务器并新建订单。小屏菜单/摘要与管理员审批均可操作。按 EXPERIENCE 的 WCAG 2.2 AA、200% 缩放、焦点管理、键盘、文字状态和图表表格替代验收。

## 8. 测试、运行与部署

单元测试覆盖三状态机联合转换、日块退款、日历月、价格段、累计冻结/周期向下取整/最终一次舍入与监测窗；数据库集成测试覆盖真实 PostgreSQL 锁、CHECK/部分唯一索引/延迟触发器、事务回滚及 Worker 重跑。并发测试 100 请求争最后 1 GPU，并同时测试 CPU/内存/存储不足、用户多服务器抢配额、镜像/小时争余额、购买触发逾期结算与清理/缩容/审批交错；多行同级按 ID 顺序取锁并做死锁故障注入。日租验收检查首次天数/规格冻结、活跃订单无延长或改规格接口、结束后旧 GPU 立即进入可售容量且旧用户无优先权、继续使用建立新订单、保留实例只在原服务器新购恢复。时间测试让购买事务等待行锁数秒，确认 `effective_at` 不含等待；让事务跨日块、配额和保留截止，验证锁后重验。Worker 提前续保、短停摆后余额足额继续、多租借余额竞争、账本不可核对保护和确实余额不足回收分别测试；小时滚动预留保持原订单 ID。属性测试验证容量/分配一致、账本零和、余额非负、最多一活跃租借；端到端按 UJ-1—4 和 PRD §8，视觉回归对照 V4 的浅深主题和 655px 窄屏。NFR 压测按 100 并发、查询 p95 ≤2 秒、确认 p95 ≤5 秒记录；月度 99.9% 是运营目标而非单次测试断言。

开发/测试/预发布/生产使用独立 PostgreSQL 和密钥；首版每环境实际四组件：一个 Web 静态前端、一个 API 进程、一个 Worker 进程、一个 PostgreSQL 主库，不要求多副本或额外队列。迁移先在预发布演练，生产按备份→向后兼容迁移→部署 API/Worker→核对账本和容量顺序执行。Web 与 API 同源代理，可容器化但不绑定特定云；PostgreSQL 主库是写入和时间判定权威。监控至少覆盖 API 延迟/错误、事务重试与锁等待、任务滞后/心跳、监测缺测、容量/账务对账差异、备份与恢复成功率。模拟数据与真实用户认证数据隔离；备份加密并定期恢复演练。无状态 API、任务幂等键和外发箱只保留未来扩展能力，首版不实施多副本部署。

## 9. 决策状态

用户已确认六项技术选型与 Node.js 26 LTS，并正式取消所有用户主动续期与租期中改规格。停新售服务器的恢复新购按 PRD FR-16/19 复核新售状态；已购日块和日租内开关机不受影响。小时滚动预留仍属于当前订单。UX 与 V4 已同步新规则。
