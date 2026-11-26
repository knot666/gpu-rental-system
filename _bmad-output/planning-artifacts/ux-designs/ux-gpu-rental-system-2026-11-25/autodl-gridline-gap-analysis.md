# AutoDL 内容与操作流程对照：GRIDLINE v3 输入

状态：视觉审核材料；不修改已定稿 PRD，也不代表 UX 文档定稿。核对日期：2026-11-25。

## 依据与可见范围

- GRIDLINE 依据：定稿 [PRD](../../prds/prd-gpu-rental-system-2026-11-25/prd.md)、[Product Brief](../../briefs/brief-gpu-rental-system-2026-11-25/brief.md)、两阶段人工决策日志、现行 [EXPERIENCE.md](EXPERIENCE.md) 和 [v2 原型](mockups/console-visual-v2.html)。若参考平台与这些已确认规则冲突，以 GRIDLINE PRD 为准。
- AutoDL 一手资料：[文档目录](https://www.autodl.com/docs/)、[快速开始](https://www.autodl.com/docs/quick_start/)、[GPU 选型](https://www.autodl.com/docs/gpu/)、[省钱绝招](https://www.autodl.com/docs/save_money/)、[镜像](https://www.autodl.com/docs/image/)、[实例数据保留](https://www.autodl.com/docs/instance_data/)、[计费](https://www.autodl.com/docs/price/)、[性能指标监控](https://www.autodl.com/docs/metric_monitor/)、[实例 API](https://www.autodl.com/docs/instance_pro_api/)。文档截图与操作文字可见；未以其 API 行为推定所有控制台行为。
- 实际控制台公开检查：访问 `https://www.autodl.com/console/homepage` 被重定向到登录页 `/login?url=/console/homepage/personal`。因此登录后页面的实时结构、状态和字段**未得到直接观察**；下表 AutoDL 列来自官方文档的流程、菜单描述与截图说明，不伪称亲眼查验了认证页面。未使用用户账号，也未下载安装包。

## AutoDL 基础页面与操作主线

官方快速开始明确的主线是：**我的实例 → 租用新实例 → 计费方式、地区、GPU 型号/数量 → 空闲主机 → 基础/社区镜像 → 创建 → 我的实例/快捷工具与实例监控**。文档目录将容器实例、镜像与环境、实例数据、计费、监控列为相邻主题；“镜像”页说明从实例保存镜像、从镜像创建/更换，数据保留页说明实例释放周期。以上是功能组织参考，不将 AutoDL 特有的真实 SSH/JupyterLab、充值/发票或迁移能力纳入 GRIDLINE 首版。

## 逐项差异与 v3 处理

| 领域 | AutoDL 官方资料可确认的内容与流程 | GRIDLINE v2 当前呈现 | PRD 边界与 v3 处理 |
|---|---|---|---|
| 算力市场 | 创建时筛计费方式、地区、型号、卡数，比较空闲主机和硬盘扩容；GPU 选型提供型号/显存/性能解释。[快速开始](https://www.autodl.com/docs/quick_start/) · [GPU 选型](https://www.autodl.com/docs/gpu/) | 型号优先列表、可用卡数、CPU/内存/存储余量、GPU 起价；仅全部/有卡/售罄与搜索。 | 增加**型号、可用卡数、价格区间**的实用筛选和每台主机四维“已占/可用/总量”；服务器仍由用户手选。地区若非 PRD 资源属性，不加地区筛选。价格显示 GPU 与基础资源分别计价。 |
| 实例创建 | 选租借方式、GPU/主机、镜像后创建；基础镜像含环境。 | 同页三模式、四维输入、环境来源、费用确认，逻辑已有。 | 重排为“使用方式 → 指定主机与四维 → 环境 → 费用确认”的可扫描步骤；小时显示预计 1 小时与滚动预留，日租显示连续 24h 块和全额预扣，独立无卡不查 GPU 配额。确认时并发复核，失败整笔不成立。 |
| 实例管理 | “我的实例”是创建入口；官方文档提及开关机、实例监控与“更多操作”中的保存镜像、迁移/更换镜像。[快速开始](https://www.autodl.com/docs/quick_start/) · [镜像](https://www.autodl.com/docs/image/) | 表格有权益、状态、占用、费用/时限，但快捷操作只在详情。 | 增加有卡运行、无卡运行、已关机、数据保留的状态筛选与行内主要操作入口；仍把有后果的关机/退租放在详情确认。权益、运行态、占用分开显示。 |
| 有卡/无卡/关机/退租 | AutoDL 无卡模式文档描述关机后以固定 0.5 核/2GB/0 GPU 开机，并释放 GPU；正常再开机可能无空卡。[省钱绝招](https://www.autodl.com/docs/save_money/) | 日租可切无卡、关机、有卡；小时/独立无卡关机结束；数据保留恢复。 | **明确不可照搬：** GRIDLINE 日租切换/关机仍保留四维、配额与日费；小时关机即结束；独立无卡四维自选并按秒收费，不使用 AutoDL 固定无卡规格/价格。操作区显示资源、费用和数据后果。 |
| 实例监控 | 文档确认控制台可进入实例监控，并解释 GPU、CPU、内存使用；企业监控接口还有 GPU 利用率/显存数据。[Linux 基础](https://www.autodl.com/docs/linux/) · [性能指标监控](https://www.autodl.com/docs/metric_monitor/) | GPU 单图+三个观察值；CPU/内存/存储在规格文字里。 | GPU 主图加 CPU、内存、存储占用小图/数值及时间范围；清楚标“模拟”。空闲回收须同时满足计算利用率、活动、显存读写的有效观察，缺测归零并暂停，仅小时 GPU 可回收。无卡或关机显示合适空态。 |
| 镜像/环境 | 文档列基础/社区镜像、保存个人镜像、创建时选个人镜像、关机后更换/共享；AutoDL 镜像保存系统盘。[快速开始](https://www.autodl.com/docs/quick_start/) · [镜像](https://www.autodl.com/docs/image/) | 个人镜像与预设模板分页，能用于新实例；表格信息平坦。 | 提升镜像容量、版本、来源、状态与存储费层级；创建时清楚区分模板和本人镜像。**不引入**社区共享、导入镜像、更换镜像或系统/数据盘分离规则；GRIDLINE 仅按 PRD 的虚拟环境快照。 |
| 余额/账单/订单 | AutoDL 有余额、按量与包年包月计费、账单与发票。[计费](https://www.autodl.com/docs/price/) · [发票](https://www.autodl.com/docs/invoice/) | 余额、预留、支出指标与一张流水表，订单概念不够明显。 | 增加“订单/流水”切换、订单状态和每笔预扣/预留/实扣/退款摘要；全部标模拟币。**不引入**真实充值、发票、代金券、包周/月/年或 AutoDL 的转换计费退款算法。 |
| 数据保留/恢复 | AutoDL 文档称容器实例连续关机 15 天释放，另有主机下架规则。[实例数据保留](https://www.autodl.com/docs/instance_data/) | 保留实例有清理时刻与“原服务器选配恢复”。 | GRIDLINE 从**计算租借结束**起免费保留连续 15×24h，72/24h 提醒；原服务器重新购买后恢复，失败不延长截止。不能沿用“关机 15 天”计时或迁移替代恢复。 |

## 明确不迁入的差异

1. AutoDL 按 GPU 张数比例分配 CPU/内存；GRIDLINE 四维独立自主选配与逐维容量校验。[GPU 选型](https://www.autodl.com/docs/gpu/)
2. AutoDL 无卡模式的固定基础配置、释放 GPU 后再开机可能缺卡；GRIDLINE 有独立无卡实例和保留日租权益的无卡运行，两者语义必须分开。[省钱绝招](https://www.autodl.com/docs/save_money/)
3. AutoDL 的包周/月/年、真实货币、充值、优惠、发票及相关转计费退款；GRIDLINE 为小时按秒、连续 24h 日块与模拟余额，日租提前退租只退未开始的完整块。[计费](https://www.autodl.com/docs/price/)
4. AutoDL 的社区共享镜像、重置/更换镜像、跨主机迁移、SSH/JupyterLab 等真实云能力不在本轮 PRD 范围。[镜像](https://www.autodl.com/docs/image/) · [文档目录](https://www.autodl.com/docs/)
5. 未来提前预约、自动匹配、等待队列一律不显示；AutoDL 如有类似机制亦不影响 GRIDLINE 的即时手选规则。

## v3 验收主线

市场筛选与四维比较 → 指定主机 → 三模式/四维/镜像选配 → 费用确认 → 实例分类与详情 → 有卡/无卡/关机/退租 → 模拟监控/空闲回收 → 保留期原机恢复 → 余额、订单与流水。视觉继续使用 GRIDLINE、原 Logo/标语、浅深主题和 v2 数据可视化语言。
