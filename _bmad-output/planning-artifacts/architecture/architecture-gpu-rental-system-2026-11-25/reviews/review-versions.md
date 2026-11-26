# 版本与技术适配审查

结论：**需修订 1 项高优先级版本冲突**，其余技术均存在并可用于方案；另有 2 项版本基线说明需要更新。

## 高优先级

1. **NestJS 12 的官方 CLI/schematics 要求 TypeScript 6，脊柱却写 TypeScript 5.x。** [NestJS 12 迁移指南](https://docs.nestjs.com/migration-guide)明确说明 `@nestjs/schematics` v12 对 TypeScript 6 有 peer dependency，无法与 TypeScript 5 一起安装。建议栈种子改为 TypeScript 6.x，并在实施时核对 lint/test 工具链的 TS 6 支持；若坚持 TS 5，应选择 NestJS 11 而非 12。

## 中优先级

2. **Vite 8.1 当前只收安全修复。** [Vite 官方版本支持页](https://vite.dev/releases)显示 8.3 收常规修复，8.1 只收安全修复。新项目建议选 8.3.x，并在初始化时锁定具体补丁。
3. **PostgreSQL 18 仍受支持，但已非最新大版本。** [官方支持表](https://www.postgresql.org/support/versioning/)显示 19 已于 2026-11-19 发布，18 支持至 2030-11-14。对新上线系统选 18 是合理的成熟线选择，但文档应说清“选择成熟且受支持的 18”而非暗示其最新。

## 已核实

- [React 官方版本页](https://react.dev/versions)：19.3 于 2026-09-09 发布，版本存在。
- [NestJS 版本兼容表](https://docs.nestjs.com/faq/versions)：12.x 于 2026 年 8 月发布，运行时 Node 26 满足最低要求。
- [Node.js 官方发布表](https://nodejs.org/en/about/previous-releases)：26 于 2026-11-10 进入 LTS。
- [PostgreSQL 18 行锁文档](https://www.postgresql.org/docs/18/explicit-locking.html)：`SELECT FOR UPDATE` 在事务结束前锁行，适合容量计数与钱包串行化；死锁需要固定锁序和重试。
- React/Vite SPA、NestJS API、PostgreSQL 单库与独立 worker 的技术适配未发现版本层面的阻断。
