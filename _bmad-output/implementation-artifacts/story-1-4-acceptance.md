# Story 1.4 验收记录

状态：`done`。2026-12-01 用户人工审核通过。独立复验：PostgreSQL 集成 7/7、Chrome 4/4，100 并发查询 p95 为 180.7 ms。

## 实现与数据契约

- `db/migrations/006_catalog.sql` 建立 `server_capacity`、`catalog_price_versions` 和 `student_gpu_usage`；受控目录种子沿 V4 的三台虚拟主机与四维数值。种子里的 `occupied` 只是**容量快照基线**，不宣称已有订单或学生租借；个人已占 GPU 初始为零。四维 `total/occupied` 均为非负整数，CHECK 阻止占用超过总量。价格精确 `numeric(12,4)`，非负，按版本追加。
- `server_capacity` 是后续管理、分配命令共用的**父行锁**：写入同一服务器容量、价格、新售状态前，应用服务先锁该服务器父行，遵循架构全局锁序。1.4 的目录仅提供读取接口；1.5 负责受限管理命令和审核链，不能通过市场 API 写入。
- `GET /api/v1/student/market/servers` 与 `.../servers/:id` 只允许学生。列表的**一条 PostgreSQL 语句**以 `snap` 为根，即使目录没有服务器，也返回快照元数据与本人钱包余额、基础 2 张和已占 GPU；有服务器时同语句读取四维容量和**截至 `snapshotAt` 已生效**的最新价格版本。`mine.snapshotAt` 与列表 `snapshotAt` 相同。未来生效版本不提前呈现。刷新重新请求后得到新的价格版本与快照，不保证旧价成交。
- `GET /api/v1/student/market/me` 返回本人余额、基础额度和占用；`.../users/:ownerId` 仅同一用户可读。管理员不能访问学生市场，其他学生不能读取目标钱包。`student_gpu_usage` 是后续 Allocation 接入个人占用的只读契约；当前没有订单写入来源。
- `/student/market` 为真实市场，搜索/筛选/排序/刷新/服务器详情接 API；购买、选配和无卡创建均未开放。售罄时仍显示三维余量与无卡示例价，列表和详情均明确“依实际配置重新报价”；暂停新售单独标识，不误称售罄或可售。示例价按 8 CPU、32 GiB 内存、120 GiB 存储的当前基础小时单价计算，不是成交报价。详情页头时间取详情请求的 `server.snapshotAt`；本人摘要明确标注来自列表快照 `mine.snapshotAt`，两次请求之间的数据变化不会混作同一快照。

## 验收条件和测试证据

| 条件 | 证据 | 结论 |
| --- | --- | --- |
| GPU 售罄但基础资源有余，四维总量/占用/可用且无卡参考价 | `tests/catalog.integration.test.mjs` 列表/详情断言；`tests/browser.catalog.test.mjs` 售罄行、详情“依实际配置重新报价”与无购买入口 | 通过 |
| 登录学生本人余额、基础 2 张、已占；不能读他人钱包 | 集成测试本人/跨人/管理员/匿名；浏览器本人显示 | 通过 |
| 目录、价格变更后刷新，未来版本不提前显示 | 集成测试当前价、新版本、未来版本、暂停新售；浏览器刷新/筛选/空态 | 通过 |
| 100 并发查询 p95 ≤ 2 秒 | 隔离 PostgreSQL 18.1 + HTTP，专项运行 p95 32.9 ms（测试库本机，Node 24.16） | 通过当前环境基线；Node 26 待复核 |
| V4 页面浅深与窄屏视觉证据 | `visual-evidence/story-1-4/visual-comparison.md` 和 PNG | 已记录，待独立评审与人工审核 |
| 空目录与跨请求变化 | 集成测试空目录仍有同快照的非零本人余额/占用；浏览器截取列表及详情响应并断言详情页头和列表摘要各自的快照时间 | 通过 |

007 迁移冻结和隔离库重建后，`gridline_test` 完整 PostgreSQL 回归 `npm test` **39/39**、1.4 专项 PostgreSQL **7/7**（100 并发 p95 32.9 ms）、完整 Chromium 回归 `npm run test:browser` **18/18**、1.4 专项浏览器 **4/4** 通过。完整浏览器首轮发现旧管理员导航测试仍断言 `/admin/preview/pool`；该测试现断言真实 `/admin/pool`，再显式打开隔离预览页。跨请求浏览器测试现只记录详情导航触发的列表响应，避免匹配前一轮列表请求。`npm run lint`、`npm run typecheck` 和 `git diff --check` 通过。所有数据库测试使用本机隔离测试库，未安装依赖；浏览器回归后恢复 1.1–1.3 既有追踪 PNG，仅保留 1.4 的新截图。

定稿前补充：Node.js 26.13.1 LTS 下的 lint、typecheck、build、完整 PostgreSQL 40/40 和浏览器 20/20 均通过；版本、校验和及运行条件见 [第三批次技术补充](batch-3-node26-final-check.md)。

## 未完成与风险

- 购买、租借和配额增额写入属后续 Story；本 Story 的容量基线不代表已确认权益。`student_gpu_usage` 的真实占用更新由后续 Allocation 在同一事务内接入。
- 读屏软件实际听读与操作沿 Story 1.2 人工延期决定，仍**未执行**，不得标记通过或正式开放签收。
- 独立集中 Code Review 提出详情快照、示例重新报价提示、空目录同快照三项；修复后由原独立评审代理聚焦复核，三项均关闭，无剩余阻断。人工批次审核尚未完成，保持 `review`，不标记 `done`。
