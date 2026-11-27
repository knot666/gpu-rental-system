# Story 1.4 验收记录（待独立集中评审）

## 实现与数据契约

- `db/migrations/006_catalog.sql` 建立 `server_capacity`、`catalog_price_versions` 和 `student_gpu_usage`；受控目录种子沿 V4 的三台虚拟主机与四维数值。种子里的 `occupied` 只是**容量快照基线**，不宣称已有订单或学生租借；个人已占 GPU 初始为零。四维 `total/occupied` 均为非负整数，CHECK 阻止占用超过总量。价格精确 `numeric(12,4)`，非负，按版本追加。
- `server_capacity` 是后续管理、分配命令共用的**父行锁**：写入同一服务器容量、价格、新售状态前，应用服务先锁该服务器父行，遵循架构全局锁序。当前运行角色仅有这些表的 SELECT，没有直接 UPDATE/INSERT/DELETE 权限；Story 1.5 接续受限写函数和审核链，当前没有管理写入口。
- `GET /api/v1/student/market/servers` 与 `.../servers/:id` 只允许学生。列表的单条 PostgreSQL 语句快照同时读取四维容量、**截至 `snapshotAt` 已生效**的最新价格版本，以及本人钱包余额、基础 2 张和已占 GPU；返回 `mine.snapshotAt` 与列表 `snapshotAt` 相同。未来生效版本不提前呈现。刷新重新请求后得到新的价格版本与快照，不保证旧价成交。
- `GET /api/v1/student/market/me` 返回本人余额、基础额度和占用；`.../users/:ownerId` 仅同一用户可读。管理员不能访问学生市场，其他学生不能读取目标钱包。`student_gpu_usage` 是后续 Allocation 接入个人占用的只读契约；当前没有订单写入来源。
- `/student/market` 为真实市场，搜索/筛选/排序/刷新/服务器详情接 API；购买、选配和无卡创建均未开放。售罄时仍显示三维余量与无卡示例价；暂停新售单独标识，不误称售罄或可售。示例价按 8 CPU、32 GiB 内存、120 GiB 存储的当前基础小时单价计算，不是成交报价。

## 验收条件和测试证据

| 条件 | 证据 | 结论 |
| --- | --- | --- |
| GPU 售罄但基础资源有余，四维总量/占用/可用且无卡参考价 | `tests/catalog.integration.test.mjs` 列表/详情断言；`tests/browser.catalog.test.mjs` 售罄行与无购买入口 | 通过 |
| 登录学生本人余额、基础 2 张、已占；不能读他人钱包 | 集成测试本人/跨人/管理员/匿名；浏览器本人显示 | 通过 |
| 目录、价格变更后刷新，未来版本不提前显示 | 集成测试当前价、新版本、未来版本、暂停新售；浏览器刷新/筛选/空态 | 通过 |
| 100 并发查询 p95 ≤ 2 秒 | 隔离 PostgreSQL 18.1 + HTTP，最近专项运行 p95 34.3 ms，最大 34.8 ms（测试库本机，Node 24.16） | 通过当前环境基线；Node 26 待复核 |
| V4 页面浅深与窄屏视觉证据 | `visual-evidence/story-1-4/visual-comparison.md` 和 PNG | 已记录，待独立评审与人工审核 |

`npm run lint`、`npm run typecheck` 通过；`TEST_DATABASE_URL=postgresql://knot@127.0.0.1:55444/gridline_test npm test` 32/32；`TEST_DATABASE_URL=postgresql://knot@127.0.0.1:55444/gridline_test npm run test:browser` 17/17（更新既有导航回归断言）。专项浏览器 3/3，集成 5/5。全部测试仅使用本机隔离测试库；未安装依赖。

## 未完成与风险

- 购买、租借和配额增额写入属后续 Story；本 Story 的容量基线不代表已确认权益。`student_gpu_usage` 的真实占用更新由后续 Allocation 在同一事务内接入。
- 读屏软件实际听读与操作沿 Story 1.2 人工延期决定，仍**未执行**，不得标记通过或正式开放签收。
- 独立集中 Code Review、人工批次审核尚未完成，保持 `in-progress`，不标记 `done`。
