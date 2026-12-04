# Story 7.2 保存并使用个人镜像 — 技术验收记录

状态：用户人工审核通过。用户在本会话预授权验收 Agent 代为审核；实际测试和复核由独立验收 Agent 执行，并非用户现场逐项手测。`sprint-status.yaml` 中 Story 7.2 为 `done`。

## 实现范围

- `023_private_images.sql` 增加每人默认 500 GiB 的镜像账户、独立虚拟快照、保存幂等键与不可改写审计。保存锁个人镜像账户并以来源实例持有的存储规格计额度；不改服务器四维容量。快照保留模板版本、来源实例、服务器、创建时刻及虚拟磁盘环境元数据，不复制租借权益、钱包、配额、监测或真实文件。
- 镜像来源报价与首购复用租借原子函数中的容量、配额、余额、价格、到期订单及幂等校验。实例保留不可变的模板版本、镜像 ID 和创建时快照副本；恢复继续原来源。镜像未来删除不会因实例外键而级联或阻断。
- 学生 API 提供本人镜像及额度只读、内部保存；租借 API 的镜像来源购买要求 `ENABLE_INTERNAL_RENTAL=true` 且 `ENABLE_INTERNAL_IMAGES=true`。默认关闭。页面只读展示额度、来源和开放条件，不展示未实现的镜像费用或正式写按钮。

## 真实验证

环境：隔离 PostgreSQL 18 `*_test` 数据库，迁移由测试自动执行并清理；Chrome 1280×800。测试账户与数据库均为临时合成数据。

- `npm.cmd run build`：通过。
- `npm.cmd run lint`：通过。
- `node --env-file=<isolated runtime.env> --test --test-concurrency=1 tests/image.integration.test.mjs`：2/2 通过。覆盖同键重放与改变内容冲突、不同键争最后额度、缩额后拒绝、他人实例/镜像拒绝、清理后镜像保留、派生快照来源、三模式镜像新购、恢复沿原来源、镜像存储规格下限、价格/容量/配额/余额不足时整笔回滚、正式开关关闭后报价和写入拒绝。
- 同命令运行 `tests/template-versions.integration.test.mjs tests/restore.integration.test.mjs`：8/8 通过。
- 同命令运行 `tests/browser.image.test.mjs`：1/1 通过。普通学生只读额度/空态与已有镜像行可见，保存 POST 返回 403；保存了 React 与 V4 的同视口浅深色截图。

评审修复后主 Agent 重跑：镜像、模板、恢复、无卡和日租数据库组合 35/35；小时租用跳过两条已知 Windows Worker SIGTERM 用例后 25/25；浏览器镜像测试 1/1；构建和 lint 均通过。新浏览器测试已加入 `test:browser`，进入 CI 路径。

## V4 视觉对照

| 主题 | React | V4 |
| --- | --- | --- |
| 浅色 | [React 浅色](visual-evidence/story-7-2/react-images-light-1280x800.png) | [V4 浅色](visual-evidence/story-7-2/v4-images-light-1280x800.png) |
| 深色 | [React 深色](visual-evidence/story-7-2/react-images-dark-1280x800.png) | [V4 深色](visual-evidence/story-7-2/v4-images-dark-1280x800.png) |
| 浅色，32 GiB 镜像 | [React 浅色](visual-evidence/story-7-2/react-images-populated-light-1280x800.png) | [V4 浅色](visual-evidence/story-7-2/v4-images-populated-light-1280x800.png) |
| 深色，32 GiB 镜像 | [React 深色](visual-evidence/story-7-2/react-images-populated-dark-1280x800.png) | [V4 深色](visual-evidence/story-7-2/v4-images-populated-dark-1280x800.png) |

对照包含空态和同一个 32 GiB 镜像、32/500 GiB 占用状态；浏览器夹具只把 V4 原型的示例镜像从 82 GiB 调成 32 GiB。正式页沿用 V4 导航、标题、页签、三列摘要、五列镜像行、浅深设计令牌和空态层级；五列依次为名称、实例来源、大小、状态、操作位，来源模板版本保留在副文案。差异：V4 原型展示“从实例保存”、删除、镜像存储单价和可用状态；7.2 正式页改为只读、无费用和“计费、冻结、资金门禁通过验收后开放”的说明，操作位标记正式使用待开放。这是定稿范围要求，非视觉重设计。V4 的模拟余额及身份数据与测试账号不同。

## 产物与后续门槛

BMAD 独立实施规格与本验收记录已归档；作业 PPT 十项产物总体核对见 `story-7-1-acceptance.md`，本 Story 增补源码、测试和验收证据。独立验收 Agent 初次因 populated React/V4 截图状态不一致判 FAIL；修正为双方同一个 32 GiB 镜像及 32/500 GiB 占用、对齐五列布局后复验 PASS。Agent 独立执行构建、lint、真实 PostgreSQL 组合 35/35、小时租用 25/25（排除两条既有 Windows Worker SIGTERM 用例）、浏览器 1/1；按用户既有预授权登记「用户人工审核通过」。7.3 的镜像计费、余额冻结/恢复和资金门禁，以及 7.4 删除/管理员额度管理尚未实现；镜像正式保存/使用入口保持关闭。
