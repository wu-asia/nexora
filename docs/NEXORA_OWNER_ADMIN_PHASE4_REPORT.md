# Nexora — Owner/Admin Phase 4: Audit, Login History and Session Management Report

- **日期：** 2026-12-17
- **分支：** `feature/ux-completion`
- **HEAD：** `e5bd4fcb31cd4a99ad0e2347f1bde0c4da07ca7f`（未 commit、未 push、未 merge、未 deploy）
- **范围：** 管理员登录历史、完整操作审计、Session 管理、前端安全控制台页面、migration 010 与安全测试。
- **前置阅读：** 已读取 Phase 1、Phase 2、Phase 3 报告，并逐项对照当前源码重新核对权限、审计、登录与会话实现。
- **保护约束：** 未修改 `backend/data/dev.db`，未执行生产迁移，未操作真实管理员账户，未发送真实邮件，未修改 `.workbuddy/` 或无关报告。

---

## 0. 基线核对

| 项目 | 开工时 | 说明 |
|---|---|---|
| 分支 / HEAD | `feature/ux-completion` / `e5bd4fcb…` | 与 Phase 3 结束状态一致 |
| `git status --short` | 142 项 | 全部为前序轮次遗留；未 reset、clean、checkout -- 或覆盖 |
| `dev.db` | `299008` 字节；mtime `2026-12-16 22:04:26.244315700 +0800`；SHA-256 `df71aa61…f99a33` | 与 Phase 3 报告完全一致 |
| Schema 版本 | 9 | 本阶段新增 010，仅在临时数据库验证 |

---

## 1. 新增数据库结构

新增 **migration 010**：`backend/src/database/migrations/010_admin_audit_sessions.sql`，`LATEST_VERSION` 由 9 升为 10；`MIGRATIONS` 与 `inspectSchema().expected` 同步。既有 migration 001–009 未修改。

### 1.1 `admin_login_history`

| 字段 | 用途 |
|---|---|
| `admin_id` | 管理员 ID；未知账号失败为 NULL；FK `ON DELETE SET NULL` |
| `admin_snapshot` | 写入时的身份快照（id、username、displayName、email、role），硬删除后仍可识别 |
| `event` | `login_success` / `login_failure` / `logout` / `session_revoked` / `password_changed` / `password_reset` / `account_suspended` / `account_restored` |
| `method` | `password` / `email_code` / `session` / `system` |
| `result` | `success` / `failure` / `revoked` |
| `reason` | 服务端错误码，例如 `invalid_credentials`；不接受自由文本秘密 |
| `email_attempt` | 未知账号失败时使用的规范化地址 |
| `session_id` | 仅存会话 ID（Cookie token 的 SHA-256 digest），不是可用 token |
| `ip_hash` | 加盐 IP 哈希，不存原始 IP |
| `user_agent` | 去除控制字符并截断到 300 字符 |
| `detail` | 小型 JSON，写入前递归剔除 password/code/token/secret/hash/csrf 等敏感键 |
| `created_at` | UTC `YYYY-MM-DD HH:MM:SS` |

索引：`(admin_id, created_at DESC)`、`(event, created_at DESC)`、`(created_at DESC)`。

### 1.2 扩展 `admin_audit_log`

新增列：

- `actor_snapshot`：操作者身份快照；
- `target_snapshot`：管理员目标账户身份快照；
- `outcome`：`success` / `failure` / `revoked`；
- `change_summary`：经敏感字段剔除的变更摘要。

迁移对既有 v9 行回填 `actor_snapshot` 与目标类型为 `admin` 的 `target_snapshot`；即使将来硬删除管理员，历史操作仍保留可识别身份。既有 `detail` 字段保持原样，避免破坏既有审计消费者。

### 1.3 索引

- `idx_admin_sessions_admin_created`、`idx_admin_sessions_last_seen`
- `idx_audit_action_created`、`idx_audit_outcome_created`

`admin_sessions` 结构未改：继续使用 `revoked_at` 做软撤销，撤销历史不会丢失。

---

## 2. 登录历史记录范围

| 事件 | 触发点 |
|---|---|
| `login_success` + `password` | `loginWithPassword()` 成功 |
| `login_success` + `email_code` | `POST /api/admin/auth/verify-code` 成功 |
| `login_failure` | 密码错误、验证码错误、验证码发送失败等；只记录错误码和来源 |
| `logout` | `POST /api/admin/auth/logout` |
| `session_revoked` | 单会话撤销、Owner 批量撤销、角色变更、Owner 恢复密码 |
| `password_changed` | 自助改密 / 强制首次改密成功 |
| `password_reset` | Owner 重置、CLI 重置、Owner Recovery |
| `account_suspended` / `account_restored` | Owner 暂停 / 恢复普通 Admin |

安全要求落实：

- 不记录明文密码、验证码、Cookie token、CSRF token 或它们的明文值；
- `session_id` 仅是已有的会话 digest，不可用于认证；
- IP 使用现有 `hashIp()` 加盐哈希；User-Agent 去控制字符并截断；
- `reason` 只接受 `^[a-z][a-z0-9_]{0,49}$` 形式的服务器错误码；
- 普通 Admin 仅能读取自己的登录历史。

---

## 3. 操作审计范围

扩展现有 `admin_audit_log`，覆盖：

- Admin 创建、角色变更、重置密码、暂停、恢复、软删除；
- 权限授予与撤销（记录 granted/revoked 键名，不含秘密）；
- Session 撤销（单会话、批量、因角色/密码/状态变更触发）；
- 邮件策略与地址级覆盖变更；
- 注册邮箱域名白名单新增 / 移除；
- Ticket 回复、内部备注、状态变更、重新打开；
- Owner Bootstrap 与 Recovery；
- 高风险写操作失败时写入 `*_failed` 动作，`outcome = failure`，只保存错误码。

`outcome = revoked` 用于明确的 Session 撤销操作；成功操作保持 `success`。软删除保留管理员行，新增的身份快照进一步保证即使将来硬删除，历史操作者与管理员目标仍可识别。

---

## 4. Session 管理能力

| 能力 | 普通 Admin | Owner |
|---|---|---|
| 查看自己的有效 Session | ✅ | ✅ |
| 查看其他 Admin 的 Session | ❌ 查询其他 `adminId` 返回 403 | ✅ |
| 查看 `active` / `revoked` / `expired` / `all` | 仅自己 | 所有管理员 |
| 撤销指定 Session | 仅自己的非 Owner Session | 任意普通 Admin Session |
| 撤销指定 Admin 全部 Session | ❌ 现有 owner-only 路由 | ✅ |
| 撤销 Owner Session | ❌ 403 | ❌ `409 owner_protected` |
| 查看创建时间、最后活动、来源 IP 哈希、User-Agent | 仅自己 | 所有可见 Session |

撤销使用软撤销：写入 `revoked_at`，`findValidSession()` 立即拒绝，原 Cookie 下一次请求即返回 401。恢复账号、恢复权限或更改角色都不会复活已撤销 Session。

### 权限执行范围

- `audit.view`：普通 Admin 可以被授予，但 `listAudit()` 在查询前强制 `admin_id = actor.id`；`targetId` 指向他人时返回 403。Dashboard 的最近活动同样按角色收窄。
- `admins.sessions.revoke`：仍为 owner-only，用于 `POST /admins/:id/sessions/revoke`。单会话撤销路由不依赖该键，而是按真实身份做 self/owner 范围判断，因此普通 Admin 永远无法借此管理他人 Session。
- 身份、角色、禁用、软删除、强制改密状态每次请求实时从数据库读取，不信任 Cookie 或请求体中的权限字段。

---

## 5. API 与权限对应关系

| 方法与路径 | 鉴权 / 范围 |
|---|---|
| `GET /api/admin/console/login-history` | 有效 session；普通 Admin 强制 self，Owner 可按 `adminId` 查询 |
| `GET /api/admin/console/audit` | `audit.view`；普通 Admin 仅自己的审计，Owner 可按 `adminId` / `targetId` 查询 |
| `GET /api/admin/console/sessions` | 有效 session；普通 Admin 仅自己，Owner 全部 |
| `POST /api/admin/console/sessions/:id/revoke` | 有效 session + CSRF/Origin；普通 Admin 仅自己，Owner 仅普通 Admin；Owner Session 受保护 |
| `POST /api/admin/console/admins/:id/sessions/revoke` | `requireOwner` + `admins.sessions.revoke` + 服务层 Owner 复核 |
| `GET /api/admin/console/admins[/:id]` | `admins.view`；写操作仍 Owner-only |
| `PUT /api/admin/console/admins/:id/permissions` | Owner + 服务层校验；未知/owner-only 键拒绝 |
| `POST /api/admin/auth/change-password` | 有效 session + CSRF/Origin；强制改密期可用 |
| `POST /api/admin/auth/logout` | 有效 session + CSRF/Origin |

查询参数统一经过 clamp / 白名单校验：`limit 1–100`、`offset 0–1000000`；非法 `event`、`result`、`status`、`outcome` 被忽略而不是扩大结果集。

---

## 6. 前端页面完成情况

| 页面 | 路径 | 功能 |
|---|---|---|
| Login history | `/admin/login-history` | 分页；按管理员（Owner）、事件、结果、日期范围筛选；成功/失败/已撤销徽标；来源摘要 |
| Operation audit | `/admin/audit` | 分页；按操作者、目标（Owner）、操作类型、结果、日期筛选；身份快照与变更摘要 |
| Sessions | `/admin/sessions` | 分页；按状态筛选；Owner 可按管理员筛选；创建/最后活动/来源信息；撤销前确认；区分 active/revoked/expired |
| Admin detail | `/admin/admins` 详情面板 | Owner 可直达该 Admin 的 Login history 与 Session management |
| Navigation | `AdminLayout` | Login history / Sessions 对所有已登录 Admin 可见但服务端 self-scoped；Operation audit 仅在 `audit.view` 时显示 |

高风险操作（暂停、重置密码、批量撤销、删除、单会话撤销）均显示浏览器确认提示。前端只负责展示与导航，所有范围判断均在服务端执行。

---

## 7. 测试结果

| 命令 | 结果 |
|---|---|
| `cd backend && node --test test/*.test.js` | **503 通过 / 503 测试，0 失败** |
| `npx vitest run` | **118 通过 / 118 测试，18 个文件** |
| `npx tsc -b --noEmit` | 通过（无错误输出） |
| `npm run build` | 通过：Vite 5.4.21，1632 模块，产物写入 `dist/` |

新增 / 重点测试：

- `backend/test/admin-phase4-security.test.js`（10 项）：self-scope、伪造 `adminId`/`targetId`、分页不越权、普通 Admin 不能撤销他人或 Owner Session、自己撤销后立即 401、Owner 完整历史与指定撤销、Owner Session 保护、强制改密/暂停/恢复、软删除历史保留、失败审计与无秘密泄露。
- `backend/test/admin-phase4-upgrade.test.js`（1 项）：v9 → v10、既有审计身份回填、索引存在、升级前 Session 继续可用。
- `src/pages/admin/AdminSecurityPages.test.tsx`（3 项）：登录历史 self-scope 展示、撤销确认、Owner 审计筛选与快照。
- 既有 Phase 1–3、用户系统、工单、邮件域名等全部继续通过；版本断言同步至 10。

---

## 8. Git 与 dev.db 保护验证

- 分支保持 `feature/ux-completion`，HEAD 保持 `e5bd4fcb31cd4a99ad0e2347f1bde0c4da07ca7f`。
- 开工时 142 项既有未提交修改/未跟踪文件全部保留；未执行 reset、clean、checkout -- 或任何覆盖操作。
- 本阶段新增 10 个源文件/测试文件、3 个既有文件首次修改（后端 `adminDashboard.js`、`audit.js`，前端 `AdminAudit.tsx`）及本报告；未修改 `.workbuddy/`、无关联报告、既有 migration 001–009 或生产配置。
- 完成时 `git status --short` 为 **156 项**（既有 142 + 本阶段 10 个新增 + 3 个首次修改 + 本报告）。
- 未 commit、未 push、未 merge、未 deploy。

| 指标 | 开工时 | 完成时 | 是否变化 |
|---|---|---|---|
| `dev.db` 大小 | `299008` 字节 | `299008` 字节 | 否 |
| `dev.db` mtime | `2026-12-16 22:04:26.244315700 +0800` | 同左 | 否 |
| `dev.db` SHA-256 | `df71aa615dc3da94f971940e0f8453c12c947c95dc133450daa863a343f99a33` | 同左 | 否 |
| `dev.db-wal` 大小 | `4124152` 字节 | `4124152` 字节 | 否 |

所有测试与 CLI 检查均使用 `fs.mkdtempSync` 临时数据库和 stub 邮件端点；未对 `dev.db` 执行查询、迁移、`db:init` 或管理员 CLI。migration 010 仅在隔离临时库中验证。

---

## 9. 剩余问题

1. `audit.export` 仍是预留 owner-only 键，没有导出端点；UI 未把它当作可用功能。
2. 登录历史记录的是错误码；被 `loginIpLimit` / `loginUserLimit` 中间件直接拦截的请求不会进入路由 catch，因此不产生 `login_failure` 行。如需完整限速审计，应在中间件层补记录。
3. 审计保留期限、归档与下载格式尚未定义；当前表为 append-only，无自动清理。
4. 旧版 `/api/admin/messages*` bearer 通道仍默认关闭且不在 console 权限体系内（Phase 1/3 遗留）。
5. Owner Session 不能在 console 中管理；这是刻意保护，Owner 只能通过自身 logout 或显式 Recovery CLI 终止会话。
6. 软删除账号仍占用原邮箱唯一性，恢复/释放邮箱需独立审计化流程。
7. 上线前仍需在目标环境执行 `npm run db:init` 应用 migration 010；本阶段未对任何真实数据库执行该操作。
8. Impersonation 与完整审计导出界面仍按要求未实现。
