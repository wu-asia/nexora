# Nexora — Owner/Admin Phase 6: Final Security Audit and Acceptance

- **审计对象**：`feature/ux-completion` 分支，HEAD `e5bd4fcb31cd4a99ad0e2347f1bde0c4da07ca7f`
- **审计范围**：Owner/Admin Phase 1–5 的全部实现（身份认证、账户生命周期、细粒度权限、审计/会话、安全模拟）及 migration 001–011
- **审计方式**：独立阅读源码与报告 + 隔离临时数据库黑盒/集成测试 + 全量回归测试、TypeScript 检查与生产构建；未对真实数据库执行迁移，未发送真实邮件，未创建/修改任何真实管理员账号，未 commit/push/merge/deploy
- **最终结论**：**READY WITH WARNINGS**（无未修复的高/中危安全缺陷；存在若干非阻塞限制与部署时验证项，见第 9、10 节）

---

## 1. Phase 1–5 功能总览

审计前通读了以下报告并逐项与当前源码核对：

- `docs/NEXORA_OWNER_ADMIN_ARCHITECTURE_AUDIT.md`
- `docs/NEXORA_OWNER_ADMIN_PHASE1_REPORT.md`（授权安全基础）
- `docs/NEXORA_OWNER_ADMIN_PHASE2_REPORT.md`（管理员账户生命周期）
- `docs/NEXORA_OWNER_ADMIN_PHASE3_REPORT.md`（细粒度权限系统）
- `docs/NEXORA_OWNER_ADMIN_PHASE4_REPORT.md`（审计、登录历史、会话管理）
- `docs/NEXORA_OWNER_ADMIN_PHASE5_REPORT.md`（安全模拟）

| Phase | 核心能力 | 数据/迁移 | 关键入口 |
|---|---|---|---|
| Phase 1 | 旧 `ADMIN_TOKEN` 从 console 会话中移除并默认关闭；移除启动时自动 Owner 种子；新增显式、可审计的 Owner Bootstrap/Recovery；邮箱域名白名单写操作收紧为 Owner-only；密码重置软撤销全部会话；禁用账号即时失效并撤销会话；角色变更改为软撤销会话 | 既有 schema 基础上加固 | `services/ownerBootstrap.js`、`scripts/bootstrap-owner.js`、`middleware/requireAdmin.js` |
| Phase 2 | Owner 创建普通 Admin（固定 `admin` 角色）、列表/详情、重置密码、暂停/恢复、软删除、撤销全部会话；初始/重置密码强制改密；Owner 账户受保护（不可暂停/重置/删除/改角色） | migration 008：`must_change_password`、`password_updated_at`、`deleted_at` | `/api/admin/console/admins*`、`services/adminManagement.js` |
| Phase 3 | 扁平权限键（最终 17 键，含 Owner-only 键），默认普通 Admin 8 项窄基线；权限存 DB、实时读取、Owner 天然全权限；Owner 授权 UI；普通 Admin 无法管理权限 | migration 009：`admin_permissions`、`admin_permission_grants` | `services/adminPermissions.js`、`middleware/adminRoles.js` |
| Phase 4 | 审计日志扩展（actor/target 快照、outcome、change_summary）；登录历史 `admin_login_history`；Admin 自助会话/登录历史（本人范围）与 Owner 全局范围；Owner 会话受保护；Owner 前端安全页面 | migration 010：审计列、登录历史表、索引 | `/api/admin/console/audit`、`/sessions`、`/login-history`、`/admins/:id/sessions/revoke` |
| Phase 5 | 双 Cookie 安全模拟：Owner 真实会话与独立短时模拟 Cookie；每 Owner 单一活动模拟（partial unique index）；仅存 token/CSRF 摘要；绑定 `owner_session_id`；绑定真实 Owner actor 审计；只读模拟；密码二次确认；Owner-only 路由在模拟中一律拒绝 | migration 011：`admin_impersonations`、审计模拟上下文列、`admins.impersonate` 键 | `/api/admin/console/admins/:id/impersonate`、`/impersonation/end`、`/impersonations` |

---

## 2. 完整 API 权限矩阵

### 2.1 统一服务端保护链

`/api/admin/console/*` 全部路由依次经过：

1. `requireAdminSession`（仅真实 Admin Cookie Session；旧 Bearer token 永不进入 console；解析有效且未撤销、未过期的 Session，并校验账号仍为 active 且未软删除）
2. `requirePasswordCurrent`（`must_change_password=1` 时仅允许访问 `/api/admin/auth/me`、`/change-password`、`/logout`）
3. `applyImpersonation`（可选模拟 Cookie；校验绑定、Owner Session、Owner/Target 状态与过期时间）
4. `requireImpersonationWritable`（只读模拟禁止一切写操作，唯一豁免 `POST /impersonation/end`）
5. 非 GET/HEAD/OPTIONS 请求统一 `requireAdminCsrf`（double-submit + Origin 校验；模拟期间使用模拟上下文的 CSRF 摘要）
6. 每路由显式 `requirePermission(key)` 和/或 `requireOwner`

`requireOwner` 在存在模拟上下文时直接 403，即使目标账号 `role` 字段异常为 `owner` 也不会放行；`requirePermission` 使用真实会话身份在实时 DB 中检查授权（模拟时为 Target 的权限）。

符号说明：`200` 表示通过服务端授权（业务层仍可能因资源不存在/参数非法返回 404/400）；`401` 未认证或会话已失效；`403` 已认证但无权限；`409` 状态冲突；“本人”表示强制收敛到当前登录 Admin 自身范围。

### 2.2 认证接口（`/api/admin/auth`）

| 接口 | 未登录 | 基线 Admin | 指定权限 Admin | Owner | Owner 模拟 Admin |
|---|---|---|---|---|---|
| `POST /send-code` | 受 IP/账号限速，恒返回通用结果；仅 active 且未删除账号会收到验证码 | 同左（仅自身） | 同左（仅自身） | 同左 | 不适用（路由不解析模拟身份） |
| `POST /verify-code` | 受 IP/账号限速；校验 active/未删除；写登录历史与会话 Cookie；`must_change_password` 返回受限 Session | 同左 | 同左 | 同左 | 不适用 |
| `POST /password` | 受 IP/账号限速；错误统一 401 `invalid_credentials`；校验 active/未删除；写登录历史与会话 Cookie；返回 `mustChangePassword` | 同左 | 同左 | 同左 | 不适用 |
| `GET /me` | 401 | 200（仅返回自身身份） | 200 | 200 | 不适用（模拟 Cookie 不被该路由采纳） |
| `POST /change-password` | 401 | 本人 + CSRF；Owner 存在未结束模拟时 409 `impersonation_active` | 同左 | 同左 | 不适用 |
| `POST /logout` | 401 | 本人 + CSRF；撤销当前会话并清 Cookie | 同左 | 同左 | 不适用 |

### 2.3 控制台接口（`/api/admin/console`）

| 接口 | 未登录 | 基线 Admin（默认 8 项） | 指定权限 Admin | Owner | Owner 模拟 Admin |
|---|---|---|---|---|---|
| `GET /me` | 401 | 200 | 200 | 200 | 200；`admin`=Target，`actor`=真实 Owner，`permissions`=Target 实时权限 |
| `GET /dashboard` | 401 | 200（`dashboard.view`） | 持 `dashboard.view` 200，否则 403 | 200 | 200 仅当 Target 有 `dashboard.view` |
| `GET /tickets` | 401 | 200（`tickets.view`） | 持 `tickets.view` 200，否则 403 | 200 | 同 Target 实时权限 |
| `GET /tickets/:reference` | 401 | 200（`tickets.view`） | 同上 | 200 | 同 Target 实时权限 |
| `POST /tickets/:reference/reply` | 401 | 200（public 需 `tickets.reply`，internal 需 `tickets.note`，基线两者皆有） | 对应键存在则 200，否则 403 | 200 | 同 Target；只读模拟 403 |
| `PATCH /tickets/:reference/status` | 401 | 200（`tickets.close`） | 持 `tickets.close` 200，否则 403 | 200 | 同 Target；只读模拟 403 |
| `POST /tickets/:reference/reopen` | 401 | 200（`tickets.close`） | 持 `tickets.close` 200，否则 403 | 200 | 同 Target；只读模拟 403 |
| `GET /mail` | 401 | 200（`mail.view`） | 持 `mail.view` 200，否则 403 | 200 | 同 Target 实时权限 |
| `PATCH /mail/policy` | 401 | 403 | 403（Owner-only，即使伪造 grants 仍 403） | 200（`requireOwner` + `mail.manage`） | 403（`requireOwner` 拒绝模拟） |
| `PUT /mail/overrides` | 401 | 403 | 403 | 200 | 403 |
| `DELETE /mail/overrides/:email` | 401 | 403 | 403 | 200 | 403 |
| `GET /email-domains` | 401 | 200（`email_domains.view`） | 持 `email_domains.view` 200，否则 403 | 200 | 同 Target 实时权限 |
| `POST /email-domains` | 401 | 403 | 403 | 200（`requireOwner` + `email_domains.manage`） | 403 |
| `DELETE /email-domains/:domain` | 401 | 403 | 403 | 200 | 403 |
| `GET /users` | 401 | 200（`users.view`） | 持 `users.view` 200，否则 403 | 200 | 同 Target 实时权限 |
| `GET /users/:email/history` | 401 | 200（`users.view`） | 同上 | 200 | 同 Target 实时权限 |
| `GET /admins` | 401 | 403 | 持 `admins.view` 200，否则 403 | 200 | 同 Target 实时权限 |
| `GET /admins/:id` | 401 | 403 | 持 `admins.view` 200，否则 403 | 200 | 同 Target 实时权限 |
| `GET /admins/:id/permissions` | 401 | 403 | 403 | 200（`requireOwner`） | 403 |
| `PUT /admins/:id/permissions` | 401 | 403（不能自提权/改他人） | 403 | 200（`requireOwner`；可授权键受白名单约束） | 403 |
| `POST /admins` | 401 | 403 | 403 | 200（`requireOwner` + `admins.manage`；拒绝 `role=owner`） | 403 |
| `POST /admins/:id/password` | 401 | 403 | 403 | 200（Owner 目标 409 `owner_protected`） | 403 |
| `PATCH /admins/:id/status` | 401 | 403 | 403 | 200（Owner 目标 409；停用事务内撤销会话） | 403 |
| `POST /admins/:id/sessions/revoke` | 401 | 403 | 403 | 200（Owner 目标受保护） | 403 |
| `PATCH /admins/:id/role` | 401 | 403 | 403 | 200（Owner 目标受保护；事务内改角色+撤销会话） | 403 |
| `DELETE /admins/:id` | 401 | 403 | 403 | 200（软删除；Owner 目标受保护） | 403 |
| `POST /admins/:id/impersonate` | 401 | 403 | 403 | 200（`requireOwner` + `admins.impersonate` + 重新校验 Owner 密码） | 403（不能嵌套/叠加模拟） |
| `POST /impersonation/end` | 401 / 无活动模拟 409 `impersonation_not_active` | 无模拟 409 | 无模拟 409 | 活动模拟时 200（含只读模拟） | 200；仅当前发起 Owner 可结束，清模拟 Cookie；随后旧模拟 Cookie 重放 401 |
| `GET /impersonations` | 401 | 403 | 403 | 200（`requireOwner` + `admins.impersonate`） | 403 |
| `GET /login-history` | 401 | 200（强制本人范围；伪造 `adminId` 403） | 200（本人范围） | 200（可查全部/筛选） | 200（强制 Target 本人范围） |
| `GET /sessions` | 401 | 200（本人范围；越权 `adminId` 403） | 200（本人范围） | 200（全部/筛选；Owner 会话仍受保护） | 200（Target 本人范围） |
| `POST /sessions/:id/revoke` | 401 | 仅能撤销本人会话；他人 403；Owner 目标会话 403 | 同左 | 可撤销任意普通 Admin 会话；Owner 会话受保护 | 仅能撤销 Target 本人会话；跨范围 403 |
| `GET /audit` | 401 | 403 | 持 `audit.view` 200（仅本人相关审计；伪造 `adminId`/`targetId` 403） | 200（全部） | 仅当 Target 有 `audit.view`，且仍仅限 Target 本人范围 |

### 2.4 旧 Bearer Token 通道（`/api/admin/messages*`）

| 接口 | 未登录/无 token | 有合法静态 token | 说明 |
|---|---|---|---|
| `GET /api/admin/messages`、`GET /api/admin/messages/:id`、`PATCH /api/admin/messages/:id` | 默认 `ADMIN_TOKEN_ENABLED=false` → 503；启用后缺少/错误 token → 401 | 仅在 `ADMIN_TOKEN` 非空且 `ADMIN_TOKEN_ENABLED=true` 时 200 | 不读取 console Cookie，不映射任何管理员身份/角色/Owner 权限，不可能获得 Owner 身份；仅能访问旧 contact messages |

### 2.5 矩阵验证结论

- 所有 `/api/admin/console/*` 路由都有路由级 `requirePermission` 或 `requireOwner`，且 `GET /me`、`GET /login-history`、`GET /sessions`、`POST /sessions/:id/revoke`、`POST /impersonation/end` 这五个“仅需已认证”的接口均在服务层强制本人/模拟上下文收敛，不能通过伪造 `adminId`/`targetId` 越权。
- 前端隐藏不作为授权依据；上述结果均为服务端测试实测（见第 7 节 `admin-phase6-final-audit.test.js` 与既有权限/模拟测试套件）。
- 普通 Admin 默认基线恰好为 8 个非 Owner-only 的窄权限（`dashboard.view`、`tickets.view/reply/note/close`、`users.view`、`mail.view`、`email_domains.view`），不含任何管理、审计或写配置权限。
- 普通 Admin 的提权尝试（改自身/他人权限、改角色、创建/重置/停用/删除管理员、启动模拟）均在路由层 403；服务层另有 `requireActiveOwner`/Owner-only 键二次拒绝，即使数据库中被手工插入 owner-only grant，权限计算也会忽略。

---

## 3. 身份认证安全审计结果

| 审计项 | 结论 | 依据/验证 |
|---|---|---|
| 已删除（软删除）账号无法重新登录 | 通过 | `sendAdminCode` / `verifyAdminCode` / `loginWithPassword` 均经 `isActiveAdmin` 检查 `deleted_at`/`disabled`；旧会话由 `findValidSession` JOIN 校验失败返回 401；Phase 6 测试与既有生命周期测试通过 |
| 已禁用账号旧 Session 失效 | 通过 | `setAdminDisabled` 与事务内撤销会话；恢复账号不清除 `revoked_at`；旧 Cookie 请求返回 401 |
| 密码重置后旧 Session 失效 | 通过 | `resetAdminPassword` 在事务内更新 scrypt 哈希 + `revokeSessionsForAdmin`；强制改密同样撤销其他会话 |
| 强制改密期间不能访问受保护管理 API | 通过 | `requirePasswordCurrent` 对受限会话返回 403 `password_change_required`；仅 `/api/admin/auth/me`、`/change-password`、`/logout` 可达；console 中间件链首个即拦截 |
| 验证码登录不能绕过状态与强制改密检查 | 通过 | `verifyAdminCode` 与密码登录共用 active/未删除校验及 `mustChangePassword` 下发逻辑；受限于同一会话门禁 |
| Owner Bootstrap 不会重复创建 Owner | 通过 | 服务在事务外与写事务内双重检查 `countOwnerAccounts()`，并依赖邮箱唯一约束兜底；对已存在普通 Admin 邮箱拒绝提升；已存在 Owner 时普通 bootstrap 返回 409 `owner_exists` |
| 软删除 Owner 不可通过 Recovery 复活/重置 | 通过（本轮修复） | `bootstrapOwner` 新增 `existing.deleted_at` 检查，返回 409 `owner_deleted`；新增回归测试覆盖 |
| `ADMIN_TOKEN` 不会获得 Owner 身份或绕过新权限系统 | 通过 | console 会话中间件不读取/不承认 Bearer token；旧 token 路由仅挂载 `/api/admin/messages*`，默认 503；`requireOwner`/`requirePermission` 只依赖 DB 会话身份；`admin-token-default/enabled` 测试通过 |
| Owner/Admin 密码存储 | 通过 | 仅 scrypt 哈希落库；密码登录失败统一 401 `invalid_credentials`；改密要求当前密码并拒绝复用；密码不进入审计或日志 |
| Owner 改密与活动模拟的互斥 | 通过（本轮修复） | 仅未过期的活动模拟（`findLiveByOwner`）阻塞 Owner 改密返回 409 `impersonation_active`；过期未清理的模拟不再永久阻塞 |
| 角色变更的原子性 | 通过（本轮修复） | `changeAdminRole` 将 `updateAdminRole` 与 `revokeSessionsForAdmin` 包入同一事务，避免提升角色后中途失败留下未撤销的旧会话 |
| Cookie 解析健壮性 | 通过（本轮修复） | `parseCookies` 对非法 percent-encoding `decodeURIComponent` 加 try/catch，恶意 Cookie 返回 401 而不是 500；新增回归测试 |
| Session 写入的 User-Agent 卫生 | 通过（本轮修复） | `insertSession` 改用 `sourceUserAgent`（控制字符清洗 + 截断 300），与审计日志一致 |

---

## 4. Impersonation 专项审计结果

| 审计项 | 结论 | 实现/测试依据 |
|---|---|---|
| 双 Cookie 模型，Owner 原始 Session 不被覆盖 | 通过 | `nexora_admin` 保持 Owner 真实会话；模拟使用独立 `nexora_impersonation` Cookie（HttpOnly、`Path=/api/admin`、独立短 TTL）；`applyImpersonation` 保留 `req.actor`/`req.ownerAdmin`，仅替换 `req.admin` 为目标 |
| 模拟 Cookie 无法单独获得 Owner 权限 | 通过 | 模拟解析依赖已通过 `requireAdminSession` 的 Owner 会话；无 Owner 会话时 `resolveImpersonation` 失败并清 Cookie |
| 模拟绑定创建它的 Owner Session | 通过 | `admin_impersonations.owner_session_id` 存 Owner Session 摘要；`resolveImpersonation` 校验请求 Session ID 与绑定一致 |
| Owner Session 失效后模拟立即失效 | 通过 | 每次请求先验证 Owner Session 存活，再解析模拟；Owner logout/撤销/改密/禁用后模拟解析失败返回 401 并由错误处理清 Cookie |
| Target 状态改变后模拟立即失效 | 通过 | `resolveImpersonation` 实时检查 Target admin 仍 active、未禁用、未软删除且角色为 `admin`；否则终结/拒绝 |
| Target 权限变更即时生效 | 通过 | 权限不做会话缓存，每次请求从 `admin_permission_grants` 实时计算；Target 被撤权后下一次请求即 403 |
| 到期/结束/撤销后不能重放 | 通过 | 结束写 `ended_at`/`end_reason`/`voluntary_end` 并清 Cookie；过期按 `expires_at` 校验；旧 token 重放 401；Phase 6 测试 2 实测旧 Cookie 重放失败且 Owner 原会话仍 200 |
| 所有操作保留真实 Owner actor | 通过 | 审计服务写 `admin_id` / `actor_snapshot` 为真实 Owner，同时写 `impersonation_id`、`effective_admin_id`、`effective_admin_snapshot` 记录目标；`/me` 同时返回 `admin`(target) 与 `actor`(Owner) |
| 模拟不能执行 Owner-only 操作 | 通过 | `requireOwner` 对 `req.impersonation` 或 `auth==="impersonation"` 一律 403；矩阵测试覆盖 Owner-only GET/POST 与权限/模拟入口 |
| 并发/Cookie 混淆/CSRF/Origin 绕过 | 通过 | 每 Owner 一个活动模拟由 partial unique index 强制；写请求统一校验 CSRF 摘要与 Origin；模拟 CSRF 摘要与模拟上下文绑定；两个 Cookie 同时存在时仍由 Owner Session 先认证再受限于目标权限与 Owner-only 拒绝 |
| 只读模拟的写保护与可退出性 | 通过（本轮修复） | 只读模拟下所有非 GET 请求 403 `impersonation_read_only`，但 `POST /impersonation/end` 豁免，可立即退出，不再依赖等待过期 |
| 错误处理/响应不泄漏目标账号秘密 | 通过 | 模拟错误清 Cookie 并返回通用错误；`/me`、审计、历史、会话、管理员列表响应经 Phase 6 测试 5 扫描不含密码、scrypt/random 哈希、Session/CSRF/模拟 token；密码验证先于目标查询避免探测 |
| 启动前二次验证 Owner 密码 | 通过 | `startImpersonation` 先 `requireLiveOwner` 并 `verifyOwnerPassword`，密码错误不创建记录、不泄露目标存在性 |
| 结束权限边界 | 通过（本轮修复补充验证） | 仅发起 Owner 可结束；客户端不能提供 `impersonationId`（服务端使用 `req.impersonation.id`）；过期记录不再阻塞 Owner 改密 |

---

## 5. 数据库迁移审计

- **版本链**：`001_init` → `011_admin_impersonation` 连续无缺口；`MIGRATIONS` 显式列表最后一项为 version `11`，`LATEST_VERSION = 11`（`backend/src/database/index.js`）。
- **既有迁移完整性**：`001`–`005` 为 Git 已跟踪文件，本阶段 `git diff` 为空，未被修改；`006`–`011` 为本项目 Phase 2–5 新增文件（当前工作区为未跟踪状态），内容完整可读。
- **v5/v7–v10 升级路径**：全部通过升级回归测试（使用独立临时数据库，未触碰 `dev.db`）：
  - `user-migration-upgrade.test.js`：v5 → 最新（保留既有工单数据）
  - `admin-lifecycle-upgrade.test.js`：v7 → 最新（保留凭据，不强制改密）
  - `admin-permissions-upgrade.test.js`：v8 → v9（窄基线，保留旧会话）
  - `admin-phase4-upgrade.test.js`：v9 → v10（回填审计身份快照，保留旧会话）
  - `admin-phase5-upgrade.test.js`：v10 → v11（模拟结构，保留旧会话）
- **迁移内容审查**：
  - `008`：仅增量加列/索引；`must_change_password` 默认 0，既有账号升级后不被锁定；`deleted_at` 默认 NULL；仅 scrypt 哈希回填 `password_updated_at`，`random$` 占位保持 NULL。
  - `009`：权限目录与授权表均带外键/主键约束；Owner 不依赖授权行；owner-only 键即使被手工插入也会在权限计算时忽略；默认基线不包含管理、审计或配置写权限，升级不会意外提权；新账号插入路径同步授予同一基线。
  - `010`：审计扩展列均为增量且 `outcome` 有 CHECK 约束；登录历史表带时间/账号索引；身份快照回填不改变既有 `admin_id` 语义；软删除保留 `administrators` 行，工单回复与审计历史身份不丢失。
  - `011`：`admin_impersonations` 对 owner/target 使用 `ON DELETE RESTRICT`、`ended_by_admin_id` 使用 `SET NULL`，保存 owner/target 可读快照以便硬删除后仍可审计；token 唯一约束与 partial unique index（每 Owner 一个未结束模拟）；token/CSRF 仅存 SHA-256 摘要；审计表新增 `impersonation_id`/`effective_admin_id` 等可空列，不破坏既有行。
- **重复初始化**：`IF NOT EXISTS`/`ALTER` 版本门控由 `PRAGMA user_version` 控制；重复执行 `runMigrations` 在版本已是最新时为 no-op；外键与事务封装（`transaction()`）用于跨表写入（创建 Admin + 授予默认权限、密码重置 + 撤销会话、角色变更 + 撤销会话、停用 + 撤销会话）。
- 既有管理员被软删除后：`feedback_replies`、`admin_audit_log` 及新增 `actor_snapshot`/`target_snapshot` 保留历史身份，不因删除回退为 Unknown。

---

## 6. 敏感信息与审计数据审计

| 检查面 | 结果 | 说明 |
|---|---|---|
| `admin_audit_log` | 通过 | 无明文密码、验证码、Session/CSRF/模拟 token 或其哈希；`redactSecrets` 对含 password/passcode/code/token/secret/hash/csrf/authorization/cookie 的键脱敏；`detail` 仅记录安全错误码与计数 |
| `admin_login_history` | 通过 | 记录 salted IP 哈希、截断/清洗的 User-Agent（最长 300）和白名单 reason code；不记录密码/验证码/Cookie/CSRF |
| `admin_impersonations` | 通过 | 仅存模拟 token 与 CSRF 的 SHA-256 摘要、`ip_hash`、截断 UA、owner/target 快照；不存任何密码材料 |
| `admin_sessions` | 通过 | 仅存 Session/CSRF 摘要；`insertSession` 写入前清洗截断 User-Agent；无明文 Cookie token |
| 相关 API 响应 | 通过 | `/admins*` 不返回 `password_hash`；审计/登录历史/会话/模拟历史响应不包含 `token_hash`/`csrf_hash`/密码/Cookie；`/me` 返回身份与权限而非秘密 |
| 前端错误与日志 | 通过 | 后台错误仅展示服务端安全错误消息；登录错误统一为通用凭据错误，避免账号枚举；模拟/会话失效由统一错误处理清 Cookie |
| 模拟身份混淆 | 通过 | 服务端审计强制真实 Owner actor + 目标 effective identity；`/me` 同时给出 actor/impersonation；前端 `AdminAdmins` 修复为按 `adminMe()` + `!impersonation` 判定 Owner，避免模拟期间显示 Owner-only 控件 |
| 删除账号后历史身份 | 通过 | 软删除保留管理员行；审计 actor/target 快照与模拟 owner/target 快照提供双重保障 |
| IP 盐值管理 | 通过（需部署配置） | `hashIp` 使用 `SHA-256(IP_SALT:ip)`；`IP_SALT` 为必填 secret，生产必须使用独立随机 32 字节十六进制值，不可复用 `FORM_SECRET`/旧 token；`deploy/env.production.example` 已要求三者互不相同 |
| 审计保留策略 | 部分/限制 | 当前表为 append-only，无自动清理/归档/导出任务（`audit.export` 为预留键，无端点）；见第 9 节 |

---

## 7. 完整测试与构建结果

所有命令均在本轮审计最终代码上重新执行，结果如下（非仅新增测试）：

| 检查 | 命令 | 结果 |
|---|---|---|
| 后端全部测试 | `cd backend && node --test test/*.test.js` | **50 个测试文件，525 项测试全部通过，0 失败、0 跳过**（TAP：tests 525 / pass 525 / fail 0，退出码 0） |
| 前端全部测试 | `npx vitest run` | **19 个测试文件，123 项测试全部通过**（退出码 0） |
| TypeScript 检查 | `npx tsc --noEmit -p .` | **通过，0 错误**（退出码 0） |
| 生产构建 | `npm run build` | **成功**：1633 modules transformed；`dist/index.html` 2.38 kB (gzip 0.79 kB)、CSS 44.60 kB (gzip 7.90 kB)、JS 427.29 kB (gzip 108.26 kB)；退出码 0 |

专项覆盖说明：

- **Phase 6 新增回归套件** `backend/test/admin-phase6-final-audit.test.js`：7 项测试全部通过，覆盖权限矩阵（未登录/基线 Admin/扩展权限 Admin/零权限 Admin/Owner/模拟）、只读模拟结束与旧 Cookie 不可重放、过期模拟不阻塞 Owner 改密、失败审计目标类型正确、存储与 API 响应秘密扫描、非法 Cookie 编码返回 401、软删除 Owner 不可被 Recovery 复活。
- **迁移升级测试**：v5/v7/v8/v9/v10 → 最新版本全部包含在 525 项后端测试中并通过。
- **权限矩阵测试**：`admin-permissions.test.js`、`admin-fine-permissions.test.js`、`admin-permissions-upgrade.test.js`、Phase 6 矩阵测试全部通过。
- **Impersonation 安全测试**：`admin-phase5-impersonation.test.js`、`admin-phase5-upgrade.test.js`、Phase 6 测试 2/3/5 全部通过。
- **前端回归**：`AdminAdmins.test.tsx`、`AdminImpersonation.test.tsx`（含模拟期间隐藏 Owner-only 控件的新测试）及其他 17 个测试文件全部通过。
- 测试均使用 `fs.mkdtempSync` 隔离临时数据库与 `https://resend.test` 邮件 stub；未发送真实邮件。

---

## 8. 发现的问题及修复记录

本轮共发现并修复 8 项问题（6 项后端安全/健壮性缺陷 + 1 项后端审计/数据生命周期缺陷 + 1 项前端身份混淆缺陷；其中“Owner 软删除”与“角色变更事务”归入后端项）。全部已修复并补充/更新回归测试，最终全量测试通过。

| 编号 | 严重度 | 问题 | 位置 | 修复 | 回归验证 |
|---|---|---|---|---|---|
| F-01 | 中 | 只读模拟期间 `requireImpersonationWritable` 对 `POST /impersonation/end` 也返回 403，Owner 无法主动结束只读模拟，只能等待 TTL 过期，遗留更长模拟窗口 | `backend/src/middleware/impersonation.js` | 豁免 `POST /impersonation/end`（含尾斜杠），其余写请求仍 403 `impersonation_read_only` | Phase 6 测试 2：只读模拟写请求 403，end 200，旧 Cookie 重放 401，Owner 原会话仍可访问 |
| F-02 | 中 | Owner 改密时用 `findActiveByOwner` 判断活动模拟，未检查 `expires_at`；过期但未懒惰清理的模拟行会永久阻塞 Owner 改密返回 409 | `backend/src/repositories/adminImpersonations.js`、`backend/src/routes/adminAuth.js` | 新增 `findLiveByOwner`（`ended_at IS NULL AND expires_at > datetime('now')`），改密门禁改用它；过期清理仍由解析/启动路径负责 | Phase 6 测试 3：过期模拟存在时改密不再返回 409，进入正常当前密码校验（400） |
| F-03 | 低–中（审计完整性） | 失败写审计中间件使用 `req.path.match(/\d+/)` 且硬编码 `targetType: "admin"`，会把工单 reference 或 session 标识中的数字误记为管理员 ID，且错误标记目标类型 | `backend/src/routes/adminConsole.js` | 新增 `failureTarget(req)` 按路径族精确映射：`/admins/:id`→admin、`/tickets/:ref`→ticket、`/sessions/:digest/revoke`→session、`/mail/policy`→email_policy、`/email-domains*`→email_domain、`/impersonation/end`→当前模拟目标等 | Phase 6 测试 4：工单失败审计为 `targetType=ticket`、`targetId=NOPE6`；会话撤销失败为 `targetType=session`、`targetId=not-a-session` |
| F-04 | 中（可用性/健壮性） | `parseCookies` 对非法 percent-encoding 直接 `decodeURIComponent`，恶意 Cookie 可触发未捕获异常导致 500/请求崩溃 | `backend/src/middleware/adminSession.js` | 加 try/catch，解析失败时保留原始值；后续会话摘要匹配失败按 401 处理 | Phase 6 测试 6：非法 Cookie 请求 `/console/me` 与 `/auth/me` 均返回 401 而非 500 |
| F-05 | 低（隐私/审计卫生） | `insertSession` 直接保存原始 `userAgent`，未清洗控制字符也未截断，可能膨胀存储或污染管理界面 | `backend/src/repositories/admins.js` | 统一调用 `sourceUserAgent`（清洗 + 截断 300） | 全量后端测试通过；Phase 6 会话表秘密/卫生扫描通过 |
| F-06 | 中（权限变更原子性） | `changeAdminRole` 中 `updateAdminRole` 与 `revokeSessionsForAdmin` 分两次写，提升为 Owner 时若撤销会话失败，可能留下旧 Session 可用的 Owner 账号 | `backend/src/services/adminManagement.js` | 将两次写入包入同一 `transaction()`，保持软撤销语义与原有返回值 | 现有角色/生命周期测试全部通过；Phase 6 权限矩阵 Owner 路径通过 |
| F-07 | 中（账户生命周期） | `bootstrapOwner` 恢复路径未检查 `existing.deleted_at`，可对软删除 Owner 执行 Recovery 重置密码（虽仍不可登录，但产生无效恢复与审计误导） | `backend/src/services/ownerBootstrap.js` | 在现有账号分支新增 `existing.deleted_at` 检查，返回 409 `owner_deleted`，要求先显式恢复/释放账号 | Phase 6 测试 7：软删除 Owner 的 recovery 被 `owner_deleted` 拒绝 |
| F-08 | 低–中（前端身份混淆） | `AdminAdmins` 用 `adminAuthMe()`（`/api/admin/auth/me`）的 Owner 真实角色判断 `isOwner`，模拟期间接口返回真实 Owner 角色导致页面错误渲染 Permissions/Impersonate 等 Owner-only 控件 | `src/pages/admin/AdminAdmins.tsx`；测试 mock：`AdminAdmins.test.tsx`、`AdminImpersonation.test.tsx` | 改用 `adminMe()`（`/api/admin/console/me`），仅在 `admin.role === "owner" && !result.impersonation` 时置 `isOwner`；同步更新测试 mock | 前端测试新增“模拟期间即使返回 owner 角色与 admins.view 也不渲染 Owner-only 控件”回归用例，19 文件 123 项全部通过 |

> 说明：后端路由/服务层本身在模拟中已通过 `requireOwner` 拒绝 Owner-only 操作，F-08 属于前端显示层身份混淆（不构成服务端授权绕过），修复后 UI 与后端语义一致。

---

## 9. 未解决风险和限制

以下均为**非阻塞**限制或需在正式环境完成的运维事项，不构成未修复的高危安全缺陷：

1. **生产环境安全性未在本机完全验证**：HTTPS、`Secure`/`SameSite=None` 第三方 Cookie 在真实浏览器（尤其 Safari/iOS）、Cloudflare Pages 跨站拓扑下的实际行为只能部署后验证；需按第 10 节验收。
2. **旧 Bearer 通道仍存在但默认关闭**：`/api/admin/messages*` 仅在显式设置 `ADMIN_TOKEN` 且 `ADMIN_TOKEN_ENABLED=true` 时可用，不参与 Owner/Admin 权限系统。生产应保持 `ADMIN_TOKEN` 为空且 `ADMIN_TOKEN_ENABLED=false`；如需彻底下线，需另行授权修改。
3. **`audit.export` 为预留 Owner-only 键**：当前无导出端点，UI 不展示为可用功能；`tickets.manage` 亦为目录中的预留能力键（当前路由使用细分的 view/reply/note/close，未见独立 `tickets.manage` 路由判断）——不影响现网授权，后续如启用需补端点与测试。
4. **审计保留期限/归档未定义**：审计、登录历史与模拟表为 append-only，无自动清理、归档或导出格式；长期运行需制定保留策略与容量监控。
5. **限速中间件拦截的登录尝试不写入登录历史**：被 `loginIpLimit`/`loginUserLimit` 直接拦截的请求在进入路由前响应 429，不产生 `login_failure` 行；登录历史记录的是路由层失败错误码。
6. **模拟状态跨标签页/前端刷新**：结束模拟依赖刷新/下一次请求重新拉取 `/console/me`，无实时推送；Owner 主动结束只读模拟的可用性已修复，但多标签页仍可能短暂显示旧状态。
7. **软删除账号仍占用原邮箱唯一性**：被删除管理员邮箱不能直接重新注册/创建；恢复或释放邮箱需后续审计化流程。
8. **多重 Owner 场景**：每位 Owner 可各自拥有一个活动模拟，不允许 Owner 结束他人发起的模拟（设计上由发起者显式结束、TTL 到期或 Owner Session 失效自动终结）；当前未提供多 Owner 管理界面。
9. **部署配置强依赖**：`IP_SALT`、`FORM_SECRET` 必须为高强度独立秘密；生产 Cookie 取值取决于前后端是否同源（架构 A 跨站 `SameSite=None; Secure`，架构 B 同源 `Lax`），配置错误会导致跨站登录失效或写操作被 Origin 校验拒绝；修改配置需冷启动进程生效。
10. **`dev.db` 尚未应用 migration 011 及以上**：按要求本阶段未对任何真实数据库执行迁移；上线必须先在目标环境备份后执行 `npm run db:init`。

---

## 10. 生产上线准备清单（只生成，不执行）

> 状态标签：**已验证** / **尚未验证** / **需要用户手动执行** / **需要正式部署后验证**

### 10.1 数据库迁移

| 项目 | 状态 | 说明 |
|---|---|---|
| 目标迁移版本 | 已验证 | 目标为 `PRAGMA user_version = 11`（migration 001–011 全部应用；最新迁移为 `011_admin_impersonation.sql`） |
| 既有迁移完整性 | 已验证 | 001–005 未被修改；006–011 为本项目新增，需随代码一起发布 |
| 生产执行 `npm run db:init` | 需要用户手动执行 | 在备份后、启动新版本 API 前，于 `backend/` 目录、使用生产 `DB_PATH` 与配置环境执行；执行后校验 `PRAGMA user_version` 为 11 |
| 重复初始化安全 | 已验证 | 版本已为最新时 no-op；但生产仍禁止并发多实例同时初始化 |
| 迁移前数据库备份 | 需要用户手动执行 | 对生产 SQLite 文件执行一致性备份（停写或 `VACUUM INTO`/SQLite backup），记录校验和与恢复步骤；备份文件权限 600 |
| 回滚方案 | 需要用户手动执行 | 优先保留升级前 DB 快照 + 旧版本代码/配置，按“停新进程 → 还原 DB 文件 → 启动旧版本 → 验证 Owner/Admin 登录”执行；因迁移为增量加表/列，旧版本可在保留新列的情况下读取原表，但若旧代码无法容忍新表则由 DB 快照回滚兜底 |

### 10.2 Owner 首次 Bootstrap 与账号

| 项目 | 状态 | 说明 |
|---|---|---|
| 启动不自动创建/提升 Owner | 已验证 | 服务启动不再种子 Owner，不按邮箱提升；首次必须用 CLI |
| 首次 Owner Bootstrap | 需要用户手动执行 | 部署新版本后执行：`cd backend && npm run admin:bootstrap-owner -- <owner-email>`，按提示输入强密码（不写入命令行历史/日志）；确认仅创建一个 Owner |
| Owner Recovery | 需要用户手动执行 | 仅在需要时使用 `--recovery` 与显式确认短语 `BOOTSTRAP-OWNER-RECOVERY`；会重置密码并撤销该 Owner 全部会话；软删除 Owner 会被 409 `owner_deleted` 拒绝，需先处理账号状态 |
| 生产管理员账号操作 | 需要用户手动执行 | 不得在测试/演练中创建、删除、提升真实管理员；上线验收后由 Owner 在后台按最小权限创建普通 Admin |
| 旧 `ADMIN_TOKEN` 配置 | 需要用户手动执行 | 生产环境设置 `ADMIN_TOKEN=`（空）且 `ADMIN_TOKEN_ENABLED=false`；不复用任何其他 secret；确认 `/api/admin/messages*` 返回 503 |

### 10.3 会话 / CSRF / Origin / HTTPS

| 项目 | 状态 | 说明 |
|---|---|---|
| `IP_SALT`、`FORM_SECRET` | 需要用户手动执行 | 两个独立 32 字节随机十六进制秘密，权限 600，永不进 Git/日志/前端；缺失将导致配置校验失败 |
| Cookie 属性 | 需要正式部署后验证 | 生产默认 `ADMIN_COOKIE_SECURE=true`；同源架构用 `ADMIN_COOKIE_SAMESITE=Lax`，跨站 Pages 架构用 `ADMIN_COOKIE_SAMESITE=None`（大写 None）+ `Secure=true`；确认 `nexora_admin` 与 `nexora_impersonation` 均为 HttpOnly、`Path=/api/admin`，HTTPS 下带 Secure |
| Origin 校验 | 需要用户手动执行 + 部署后验证 | `ALLOWED_ORIGINS` 精确包含正式前端 origin（逗号分隔、无尾斜杠）；否则所有后台写请求会被 CSRF/Origin 拒绝；上线后实测写操作（如更新邮件策略/创建 Admin）成功 |
| CSRF | 已验证（测试） + 需要正式部署后验证 | 所有后台写请求要求 `X-CSRF-Token` 且与 Cookie Session 摘要匹配，Origin 白名单生效；部署后用真实浏览器执行一次写操作并验证缺失/错误 CSRF 被拒绝 |
| HTTPS | 需要正式部署后验证 | 确认前端与 API 全链路 HTTPS、无混合内容、跨站 Cookie 在目标浏览器可用；Safari/iOS 第三方 Cookie 限制需业务接受或切换同源架构 |
| 登录限速 | 已验证（测试） + 需要正式部署后验证 | 确认 `LOGIN_MAX_ATTEMPTS_PER_IP` / `LOGIN_MAX_ATTEMPTS_PER_USER` 使用生产值，不做无限放宽 |
| `ADMIN_SESSION_TTL_SECONDS` / `MAX_TTL` / 模拟 TTL | 需要用户手动执行 | 生产按安全策略设置 Session 生命周期；`ADMIN_IMPERSONATION_TTL_SECONDS` 默认 900 秒（允许范围 60–1800），未显式配置时使用默认值 |

### 10.4 Resend 邮件配置

| 项目 | 状态 | 说明 |
|---|---|---|
| Resend 真实配置 | 需要用户手动执行 | 配置受限发送型 `RESEND_API_KEY`、已验证域名的 `RESEND_FROM_EMAIL`、`RESEND_API_BASE_URL=https://api.resend.com`，文件权限 600；本阶段未发送真实邮件，也未使用真实 key |
| 验证码发送链路 | 需要正式部署后验证 | 部署后仅对测试 Admin 执行一次验证码登录，确认送达、限速、冷却与验证码哈希/日志无泄漏；验证后删除/停用测试账号 |
| 邮件策略默认值 | 需要用户手动执行 | 保持 `EMAIL_CODE_DAILY_LIMIT=3` 等既有产品限制，不随意放宽 |

### 10.5 上线后 Owner/Admin 验收步骤

| 步骤 | 状态 | 验收点 |
|---|---|---|
| 1. 健康检查与版本确认 | 需要正式部署后验证 | API 启动正常，`PRAGMA user_version=11`，`/api/admin/messages*` 默认 503（若未启用 token） |
| 2. Owner 密码登录 | 需要正式部署后验证 | Owner 登录成功，进入强制改密（若初始密码）/正常 console；`/console/me` 返回 `role=owner` 与全量权限；无 `admin_impersonation` 泄漏 |
| 3. 创建普通 Admin 并首次改密 | 需要正式部署后验证 | Owner 创建 Admin（仅 admin 角色），临时密码只显示一次；该 Admin 强制改密前访问 console API 均 403 `password_change_required`，改密后恢复基线 8 项权限 |
| 4. 验证码登录与限速 | 需要正式部署后验证 | 测试 Admin 验证码登录成功；错误验证码/超限返回通用错误与 429；登录历史出现记录且不含秘密 |
| 5. 权限与越权验收 | 需要正式部署后验证 | 普通 Admin 访问 `/admins`（无 `admins.view`）403、Owner-only 改配置 403、无法自提权；Owner 授权 `admins.view` 后立即可读，撤权后立即 403 |
| 6. 禁用/删除/重置会话 | 需要正式部署后验证 | 禁用 Admin 后其旧 Cookie 立即 401；恢复后旧 Cookie 仍 401、新登录成功；重置密码后旧会话失效；软删除后无法登录但历史工单回复/审计仍显示身份 |
| 7. Impersonation 验收 | 需要正式部署后验证 | Owner 模拟普通 Admin：页面显示模拟 Banner 且不显示 Owner-only 控件；目标权限生效、Owner-only 请求 403；只读模拟可立即 End；End 后旧模拟 Cookie 重放 401 且 Owner 原会话仍有效；审计记录真实 Owner actor 与目标身份；Owner Session 撤销/退出后模拟失效 |
| 8. 审计与秘密抽查 | 需要正式部署后验证 | 抽查审计/登录历史/会话/管理员列表响应与数据库字段，确认无明文密码、scrypt 哈希、验证码、Cookie token、CSRF token、模拟 token |
| 9. 备份与回滚演练记录 | 需要用户手动执行 | 记录上线前备份路径、校验和、迁移耗时、回滚步骤负责人；如任一验收项失败，按 10.1 回滚方案处置 |

---

## 11. Git 工作区保护情况

- **分支与 HEAD**：仍为 `feature/ux-completion`，HEAD 保持 `e5bd4fcb31cd4a99ad0e2347f1bde0c4da07ca7f`；未 commit、未 push、未 merge、未 deploy。
- **基线保存**：审计开始时记录了 `git status --short` 的 166 项基线（含既有未提交修改与未跟踪文件），全部保留，未 reset/clean/checkout/覆盖任何既有工作区内容。
- **最终状态对比**：`git status --short` 共 168 项，与基线路径集合相比**仅新增 2 项**：`backend/test/admin-phase6-final-audit.test.js`（新增回归测试）与 `docs/NEXORA_OWNER_ADMIN_FINAL_AUDIT.md`（本报告），未修改任何既有报告或无关文件。
- **本阶段修改/新增文件**（均在既有工作区基础上增量修改，未改动无关文件）：
  - 后端：`backend/src/routes/adminConsole.js`、`backend/src/routes/adminAuth.js`、`backend/src/middleware/impersonation.js`、`backend/src/middleware/adminSession.js`、`backend/src/repositories/admins.js`、`backend/src/repositories/adminImpersonations.js`、`backend/src/services/adminManagement.js`、`backend/src/services/ownerBootstrap.js`
  - 后端测试：`backend/test/admin-phase6-final-audit.test.js`（新增）
  - 前端：`src/pages/admin/AdminAdmins.tsx`、`src/pages/admin/AdminAdmins.test.tsx`、`src/pages/admin/AdminImpersonation.test.tsx`
  - 报告：`docs/NEXORA_OWNER_ADMIN_FINAL_AUDIT.md`（新增）
- **保护确认**：未修改 `backend/data/dev.db`；未修改 `backend/src/database/migrations/001`–`005`（`git diff` 为空）；未修改 `.workbuddy/`（`git status --short .workbuddy` 为空）；未修改任何无关既有报告；未执行生产迁移；未创建/删除/提升/修改真实管理员账号；未发送真实邮件；未修改生产配置或正式部署环境。`npm run build` 产物 `dist/` 被 Git 忽略，未进入工作区状态清单。

---

## 12. `dev.db` 前后指纹对比

| 指标 | 审计前（基线） | 审计后（最终） | 是否一致 |
|---|---|---|---|
| 路径 | `backend/data/dev.db` | `backend/data/dev.db` | — |
| 大小 | `299008` 字节 | `299008` 字节 | ✅ 一致 |
| mtime | `2026-12-16 22:04:26.244315700 +0800` | `2026-12-16 22:04:26.244315700 +0800` | ✅ 一致 |
| SHA-256 | `df71aa615dc3da94f971940e0f8453c12c947c95dc133450daa863a343f99a33` | `df71aa615dc3da94f971940e0f8453c12c947c95dc133450daa863a343f99a33` | ✅ 一致 |

附：`dev.db-wal` 大小 `4124152` 字节、mtime `2026-12-17 11:11:38` 保持不变；`dev.db-shm` 为 SQLite 共享内存辅助文件，大小 `32768` 字节。所有测试与审计查询均使用 `fs.mkdtempSync` 临时数据库，未对 `dev.db` 执行迁移、写入或 `VACUUM`。

---

## 13. 最终验收结论

**结论：READY WITH WARNINGS**

- Phase 1–5 的身份认证、账户生命周期、细粒度权限、审计/会话和安全模拟实现均以服务端为准，未发现未修复的高危或阻断性安全缺陷；本轮发现的中/低危问题已全部修复并纳入回归测试。
- 全量验证通过：后端 50 个测试文件 / 525 项测试全部通过；前端 19 个测试文件 / 123 项测试全部通过；TypeScript 检查 0 错误；生产构建成功；迁移 v5/v7–v10 升级路径测试通过；`dev.db` 指纹前后完全一致；Git 工作区按基线保留且无 commit/push/merge/deploy。
- **WARNINGS 含义**：均为第 9 节列出的非阻塞限制与第 10 节要求在生产部署阶段由人工执行/验证的事项（生产迁移与备份、Owner 首次 Bootstrap、HTTPS/Cookie/Origin/Resend 正式配置、上线后验收等），不代表存在未解决的代码级高危漏洞。
- 上线前置条件：完成第 10 节标注为“需要用户手动执行”的项目，并在正式部署后逐项完成“需要正式部署后验证”的验收；若任一验收出现与预期不符（尤其 Cookie/Origin、迁移版本、Owner 登录或权限越权），应暂停上线并按备份/回滚方案处置。

本阶段审计与修复工作到此结束，已停止，等待进一步授权。
