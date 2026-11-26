# Epic 1 Context: 身份、资源发现与安全配置

<!-- Compiled from planning artifacts. Edit freely. Regenerate with compile-epic-context if planning docs change. -->

## Goal

为学生与管理员建立身份隔离的工作区，随后逐步提供可信的资源、余额和配置操作。当前 Story 1.1 只交付认证与授权基础。

## Stories

- Story 1.1: 登录、会话及对象权限
- Story 1.2: V4 工作区基础与无障碍规范
- Story 1.3: 管理员发放初始模拟余额
- Story 1.4: 指定服务器的即时资源市场
- Story 1.5: 管理员维护资源池与价格政策

## Requirements & Constraints

认证采用服务端会话、HttpOnly/Secure/SameSite Cookie、有盐密码哈希、登录限流、CSRF 防护、会话轮换和过期失效。未登录访问个人对象返回 401；跨用户对象隐藏为 404 或拒绝为 403。管理员默认不能读取学生私有内容；紧急权限须独立授予。所有查询和命令均在服务端授权，前端菜单只是呈现。

只建立本 Story 的用户、角色、会话及必要审计数据。未来资源、钱包、订单、配额和通知表留到其 Story。认证结果使用 `/api/v1` 和统一错误结构，时间存 UTC `timestamptz`，ID 用 UUID。

## Technical Decisions

前端 React/TypeScript/Vite，后端 NestJS/Node.js 26 LTS，PostgreSQL 18；模块化单体，Auth 独占身份、角色和会话。应用服务控制事务，显式 SQL 仓储；数据库是会话权威，令牌仅以哈希持久化。首版是 Web、API、Worker、PostgreSQL 四组件单实例边界，当前 Story 无业务 Worker 任务。

## UX & Interaction Patterns

已获人工审核的 `console-visual-v4.html` 是正式视觉与交互实现基准。Story 1.2 及后续前端 Story 直接迁移其布局、CSS、设计令牌、颜色、字体、间距、图表、导航、组件和交互为 React 组件；模拟数据和 JavaScript 业务逻辑可接入真实 API。不得擅自重新设计。每个前端 Story 完成时，实际渲染正式页面并提供相同视口、主题及代表性状态的 V4 对比截图，记录差异处理。学生、管理员入口隔离，深链必须复核授权。

## Cross-Story Dependencies

Story 1.2 建立完整 V4 工作区基础；1.3 才建立 Wallet；1.4 才建立资源目录；1.5 才建立资源管理与通知。当前 Story 不以未来对象表实现跨账户权限，可用受控对象归属接口或权限服务测试其边界。
