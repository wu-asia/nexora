# Nexora — Owner/Admin Phase 5: Secure Admin Impersonation Report

- **日期：** 2026-12-17
- **分支：** `feature/ux-completion`
- **HEAD：** `e5bd4fcb31cd4a99ad0e2347f1bde0c4da07ca7f`（未 commit、未 push、未 merge、未 deploy）
- **范围：** Owner 安全身份模拟，独立模拟 Session、二次密码验证、服务端权限降级、真实 actor 审计、Session 生命周期、前端交互与 migration 011。
- **前置阅读：** 已读取 `NEXORA_OWNER_ADMIN_ARCHITECTURE_AUDIT.md` 与 Phase 1–4 报告，并逐项对照当前源码重新核对权限、审计、登录与会话实现后才开始改动。
- **保护约束：** 未修改 `backend/data/dev.db`，未执行生产迁移，未操作真实管理员账户，未发送真实邮件，未改生产配置，未触碰 `.workbuddy/` 或无关报告。

---

## 0. 基线核对

| 项目 | 开工时 | 完成时 | 说明 |
|---|---|---|---|
| 分支 / HEAD | `feature/ux-completion` / `e5bd4fcb…` | 同左 | 与 Phase 4 结束状态一致 |
| `git status --short` | 156 项 | 165 项（+报告后 166） | 全部既有条目保留；未 reset / clean / checkout -- / 覆盖 |
| Schema 版本 | 10 | 11 | 本阶段新增 011，仅在隔离临时库中执行 |
| `dev.db` | `299008` 字节；mtime `2026-12-16 22:04:26.244315700 +0800`；SHA-256 `df71aa61…f99a33` | 完全一致 | 未打开、未查询、未迁移 |

---

## 1. 数据库模型

新增 **migration 011**：`backend/src/database/migrations/011_admin_impersonation.sql`，`LATEST_VERSION` 由 10 升为 11；`MIGRATIONS` 与 `inspectSchema().expected` 同步。既有 migration 001–010 未修改。

### 1.1 `admin_impersonations`（独立模拟 Session 表）

| 字段 | 用途 |
|---|---|
| `id` | Impersonation ID（审计外键） |
| `owner_admin_id` | 真实 actor（Owner）；FK `ON DELETE RESTRICT`，CHECK 与 target 不同 |
| `target_admin_id` | 被模拟的普通 Admin；FK `ON DELETE RESTRICT` |
| `owner_session_id` | 发起模拟的 Owner Session digest；绑定模拟不可跨会话/浏览器继承 |
| `token_hash` | 模拟 Cookie token 的 SHA-256，**唯一**；不存明文 |
| `csrf_hash` | CSRF digest（沿用 Owner 会话 digest，浏览器既有 token 继续有效） |
| `reason` | 启动原因（去控制字符，3–200 字符），不含秘密 |
| `read_only` | 只读模拟标记，服务端阻止全部写请求 |
| `started_at` / `expires_at` | 开始与短时到期时间（默认 15 分钟，上限 30 分钟） |
| `ended_at` / `end_reason` / `voluntary_end` / `ended_by_admin_id` | 结束时间与原因、是否主动撤销、结束操作者 |
| `ip_hash` / `user_agent` | 加盐 IP 哈希与截断 User-Agent |
| `owner_snapshot` / `target_snapshot` | 写入时身份快照，硬删除后仍可识别 |

索引：`idx_imp_one_active_per_owner`（`UNIQUE ... WHERE ended_at IS NULL`，**并发策略：每位 Owner 仅允许一个活动模拟**）、`idx_imp_token`、`idx_imp_owner_started`、`idx_imp_target_started`、`idx_imp_active_expiry`。

### 1.2 扩展 `admin_audit_log`

新增 `impersonation_id`、`effective_admin_id`、`effective_admin_snapshot`、`session_id`，并新增 `(impersonation_id, created_at DESC)` 与 `(effective_admin_id, created_at DESC)` 索引。`admin_id` / `actor_snapshot` 始终为真实 Owner，`effective_admin_*` 记录被模拟的 target。

### 1.3 权限目录

新增 owner-only 权限键 `admins.impersonate`（分组 `admins`）。Owner 天然拥有；普通 Admin 无法被授予（服务层拒绝 + 仓储层忽略 owner-only 行 + 手工插入无效）。权限目录由 16 增至 17 键，相关测试断言同步。

---

## 2. 身份验证流程

1. Owner 在管理员列表点击 **Impersonate**，表单要求输入**当前 Owner 密码**、原因（必填），可选只读模式，并弹出高风险确认。
2. `POST /api/admin/console/admins/:id/impersonate` 依次执行：有效 Owner Session → `requireOwner` → `requirePermission("admins.impersonate")` → CSRF/Origin → 服务层再次校验 Owner 身份、角色、Session digest、密码（scrypt 校验，错误统一 `invalid_reauth`）、目标有效性。
3. 密码验证**先于**任何目标查询或数据库写入；失败只记录错误码审计。
4. 成功后创建**独立**模拟 Session：新随机 token（仅存 SHA-256 Cookie digest）、短时到期、独立记录；Owner 真实 Session **不被替换、不被撤销**。
5. 响应只返回可读模拟元数据与 `expiresInSeconds`；**不含**目标密码、哈希、任何 Session token 或新 CSRF 秘密。Cookie 通过 HttpOnly `Set-Cookie` 单独下发。
6. 前端不切换 CSRF token：模拟 `csrf_hash` 沿用 Owner Session digest，同一浏览器/同一自然人的既有 token 继续通过校验；避免了令牌交换带来的重放窗口。

---

## 3. 模拟权限边界（全部服务端强制）

| 边界 | 实现 |
|---|---|
| 只展示目标 Admin 的权限与工作台 | `req.admin` 替换为目标身份；`/console/me` 的 `permissions` 由目标 id 实时计算 |
| 真实 actor 始终为 Owner | `req.actor` 保留 Owner；`audit()` 以 `req.actor.id` 写入 `admin_id` |
| 权限不超过目标实际权限 | `requirePermission` 使用目标 id；精确窄基线，测试逐键断言 |
| 不能执行 Owner-only 操作 | `requireOwner` 显式拒绝 `req.impersonation`；目标 role 恒为 `admin`；邮件策略、域名写、管理员管理、审计导出等全部 403 |
| 不能管理其他 Admin | 所有 `/admins*` 写路由 `requireOwner`；含嵌套模拟 403 |
| 不能更改 Owner 安全设置 | Owner 密码修改在活动模拟期间返回 `409 impersonation_active` |
| 不能启动另一个模拟 | 单活动模拟唯一索引 + 409 `impersonation_active` + 模拟期间 `requireOwner` 拒绝 |
| 不能访问目标无权访问的数据 | 审计/登录历史/Session 查询按 `req.admin.id`（目标）self-scope |
| 只读模拟不能写 | `requireImpersonationWritable` 对非 GET/HEAD/OPTIONS 返回 403 |
| 前端隐藏不是唯一防线 | 所有结论均由路由/服务层验证；测试用伪造请求验证 |

---

## 4. 审计实现

- 启动：`impersonation_started`，记录 `reauth: password_verified`、原因、只读标记、到期时间；actor 为 Owner、effective 为目标。
- 结束：`impersonation_ended`，记录 `endReason`、`voluntary`，主动结束为 `success`，自动失效为 `revoked`。
- 模拟期间每次控制台写操作（工单回复/状态、邮件策略、域名变更、授权变更等）经 `audit()` 写入真实 actor + 目标快照 + `impersonation_id`；失败写操作也改用 `audit()`，避免把失败归因到目标。
- 自动失效（过期 / Owner Session 撤销 / Owner 停用 / 目标禁用 / 删除 / 强制改密 / 角色变更）在结束记录中写明原因。
- Owner-only 历史接口：`GET /api/admin/console/impersonations?ownerAdminId=&targetAdminId=&limit=&offset=`，支持分页与筛选；普通 Admin 403。
- **不记录**明文密码、密码哈希、验证码、Cookie/Session token、CSRF token；测试对整库 JSON dump 做秘密字符串断言。

---

## 5. API 清单

| 方法与路径 | 鉴权 / 范围 |
|---|---|
| `POST /api/admin/console/admins/:id/impersonate` | Owner Session + `admins.impersonate` + CSRF/Origin + 当前密码二次验证 |
| `POST /api/admin/console/impersonation/end` | 活动模拟 Session + CSRF/Origin；id 来自服务端上下文，不接受前端声明 |
| `GET /api/admin/console/impersonations` | Owner + `admins.impersonate`；owner/target 筛选、分页 |
| `GET /api/admin/console/me` | 返回 `admin`（目标）、`actor`（Owner）、`impersonation`（元数据）、有效权限 |
| `POST /api/admin/auth/change-password` | 有效 Session + CSRF/Origin；活动模拟期间 409 |
| 其余 `/api/admin/console/*` | 模拟期间按目标权限与 Owner-only 拒绝规则执行 |

---

## 6. 前端交互

| 页面 / 组件 | 完成情况 |
|---|---|
| `AdminAdmins` | Owner 且目标为活动普通 Admin 时显示 **Impersonate**；密码 + 原因 + 只读勾选项；`window.confirm` 高风险确认；成功后刷新以展示 Banner |
| `AdminLayout` | 全局醒目琥珀色 Banner：显示目标、真实 Owner、原因摘要、倒计时、一键结束；Header 同时标注“acting as / owner”；活动模拟期间隐藏 Owner-only 导航（Administrators、Impersonations） |
| `AdminImpersonations` | Owner-only 历史页：分页、owner/target 筛选、状态徽标（active/ended/expired）、只读标记、结束原因 |
| 过期处理 | 倒计时归零或 `/console/me` 返回 `impersonation_expired` 时自动回到 `/admin`，服务端同时清除 Cookie 并结束记录 |
| 身份防混淆 | Banner、Header、导航三处同时标识模拟状态；结束即整页刷新重新拉取 Owner 身份 |

---

## 7. Session 生命周期与异常处理

| 场景 | 行为 |
|---|---|
| Owner Session 被撤销 | 下次请求 401；模拟在启动新模拟时被清理为 `owner_session_revoked`，也可由 Cookie 请求即时结束 |
| Owner 被禁用 / 软删除 | `resolveImpersonation` 校验失败 → 结束并 401 |
| 目标被禁用 / 软删除 / 删除 | 每次请求实时校验 → 结束（原因分别记录）并 401 |
| 目标进入强制改密 / 被提升为 Owner | 模拟结束并 401 |
| 目标权限变更 | `/console/me` 与 `requirePermission` 每次按目标 id 实时计算，授权/撤销立即生效 |
| 模拟到期 | 到期记录 `expired`、`voluntary_end=0`，凭据失效并清 Cookie |
| 主动结束 | 目标 Session digest 立即失效；旧 Cookie 重放 401；Owner 自己的 Session 仍有效 |
| 跨浏览器 / 普通登录继承 | 模拟 Cookie 绑定 `owner_session_id` 与 Owner Admin id；无 Owner Session 或换 Session 均 401 |
| 并发 | 每位 Owner 一个活动模拟，数据库局部唯一索引防竞态 |
| 二次验证失败 | 不写入目标信息、不产生活动 Session，仅写错误码审计 |

---

## 8. 测试结果

| 命令 | 结果 |
|---|---|
| `cd backend && node --test test/*.test.js` | **518 通过 / 518 测试，0 失败** |
| `npx vitest run` | **122 通过 / 122 测试，19 个文件** |
| `npx tsc -b --noEmit` | 通过（无错误输出） |
| `npm run build` | 通过：Vite 5.4.21，1633 模块，产物写入 `dist/` |

新增 / 重点测试：

- `backend/test/admin-phase5-impersonation.test.js`（14 项）：Owner-only 启动、错误密码/缺原因、禁止模拟 Owner/禁用/软删除/强制改密账号、权限不越界、Owner-only API 全阻断、权限即时生效、审计 actor/effective 归因、主动结束与重放、单活动并发与跨会话/浏览器拒绝、Owner Session 撤销/目标状态变化/过期失效、CSRF/Origin/结束 CSRF、只读模拟、秘密不落库、历史筛选与 Admin 拒绝。
- `backend/test/admin-phase5-upgrade.test.js`（1 项）：v10 → v11、表/列/索引/权限键、旧审计与旧 Session 兼容。
- `src/pages/admin/AdminImpersonation.test.tsx`（4 项）：Owner-only 入口与二次验证表单、普通 Admin 隐藏入口、历史分页展示、结束调用。
- 既有 Phase 1–4、用户系统、工单、邮件域名等 503 项后端 / 118 项前端测试全部继续通过；版本断言与权限数量断言同步至 11 / 17。

---

## 9. Git 与 dev.db 保护验证

- 分支保持 `feature/ux-completion`，HEAD 保持 `e5bd4fcb31cd4a99ad0e2347f1bde0c4da07ca7f`。
- 开工时 156 项既有未提交修改/未跟踪文件全部保留；完成时为 165 项（+本阶段 8 个新文件与 1 个既有文件首次修改；本报告为第 166 项）。未执行 reset、clean、checkout -- 或任何覆盖。
- 本阶段新增文件：`011_admin_impersonation.sql`、`impersonation.js`（middleware）、`adminImpersonations.js`（repository）、`adminImpersonation.js`（service）、`admin-phase5-impersonation.test.js`、`admin-phase5-upgrade.test.js`、`AdminImpersonations.tsx`、`AdminImpersonation.test.tsx`、本报告。
- 本阶段首次修改的既有文件：`backend/src/middleware/errorHandler.js`；其余修改文件在前序阶段已处于未提交状态，未覆盖任何无关内容。
- 未修改 `.workbuddy/`、无关联审计报告、既有 migration 001–010 或生产配置。

| 指标 | 开工时 | 完成时 | 是否变化 |
|---|---|---|---|
| `dev.db` 大小 | `299008` 字节 | `299008` 字节 | 否 |
| `dev.db` mtime | `2026-12-16 22:04:26.244315700 +0800` | 同左 | 否 |
| `dev.db` SHA-256 | `df71aa615dc3da94f971940e0f8453c12c947c95dc133450daa863a343f99a33` | 同左 | 否 |
| `dev.db-wal` 大小 | `4124152` 字节 | `4124152` 字节 | 否 |

所有测试与 CLI 检查均使用 `fs.mkdtempSync` 隔离临时数据库和 stub 邮件端点；未对 `dev.db` 执行查询、迁移、`db:init` 或管理员 CLI。migration 011 仅在临时库中验证。未 commit、push、merge、deploy。

---

## 10. 剩余问题

1. 上线前仍需在目标环境执行 `npm run db:init` 应用 migration 011；本阶段未对任何真实数据库执行该操作。
2. Owner 主动结束模拟时，浏览器回到 Owner 控制台依赖整页刷新重新拉取 `/console/me`；前端未使用 WebSocket 推送模拟状态，跨标签页的不同步需下一次请求/刷新才体现。
3. `audit.export` 仍是预留 owner-only 键，没有导出端点；UI 未把它当作可用功能。
4. 旧版 `/api/admin/messages*` bearer 通道仍默认关闭且不在 console 权限体系内（Phase 1/3 遗留）。
5. 审计保留期限、归档与下载格式尚未定义；当前表为 append-only，无自动清理。
6. 软删除账号仍占用原邮箱唯一性，恢复/释放邮箱需独立审计化流程。
7. 多重 Owner 场景：每位 Owner 有独立的一个活动模拟配额；本阶段不允许 Owner 结束他人发起的模拟（按设计由发起者或 Session 失效自动结束）。

完成后已停止，等待进一步授权。
