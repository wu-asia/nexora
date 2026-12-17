# Nexora — Owner/Admin Phase 3: Fine-Grained Permission System Report

- **日期：** 2026-12-17
- **分支：** `feature/ux-completion`
- **HEAD：** `e5bd4fcb31cd4a99ad0e2347f1bde0c4da07ca7f`（未提交、未 push、未 merge、未 deploy）
- **范围：** 细粒度权限模型、服务端统一鉴权、Owner 授权管理 UI、迁移 009。未实现 Impersonation、完整审计界面或控制台整体视觉优化。
- **前置阅读：** `docs/NEXORA_OWNER_ADMIN_ARCHITECTURE_AUDIT.md`、`docs/NEXORA_OWNER_ADMIN_PHASE1_REPORT.md`、`docs/NEXORA_OWNER_ADMIN_PHASE2_REPORT.md` 均已读取；所有目标实现均在改动前按当前源码重新核对，未假设报告结论仍然有效。
- **保护约束：** 未修改 `backend/data/dev.db`、未执行生产迁移、未创建/删除/提升真实账号、未发送真实邮件、未改生产配置、未触碰 `.workbuddy/` 或无关联审计报告。

---

## 0. 基线核对

| 项目 | 开工时 | 说明 |
|---|---|---|
| 分支 / HEAD | `feature/ux-completion` / `e5bd4fcb…` | 与 Phase 2 结束状态一致 |
| `git status --short` | 136 项 | 全部为前序轮次遗留，未 reset / clean / 覆盖 |
| `dev.db` | `299008` 字节，mtime `2026-12-16 22:04:26.244315700 +0800`，SHA-256 `df71aa61…f99a33` | 与 Phase 2 报告完全一致 |
| Schema 版本 | 8（`008_admin_lifecycle.sql`） | 本阶段新增 009，未在真实数据库执行 |

---

## 1. 权限模型设计

### 1.1 原则

1. **Owner 由角色天然拥有全部权限**：不读权限表、不依赖 grant 行；任何 grant 操作都不能提升或撤销 Owner 权限。
2. **普通 Admin 默认拒绝**：只有显式 grant 的权限可用；新建账号采用明确列举的最小可用基线（见 1.3），不是“全部权限”。
3. **统一服务端强制**：所有 `/api/admin/console/*` 业务路由均通过 `requirePermission(key)` 检查；key 由代码固定，绝不取自请求体/Cookie/前端。
4. **实时生效**：session 本身不缓存角色/权限；每次请求由 `req.admin.id` 实时查询数据库，授权或撤销后原 Cookie 立即改变可用范围，无需重新登录或撤销会话。
5. **Owner-only 权限键不可授予**：`mail.manage`、`email_domains.manage`、`admins.manage`、`admins.sessions.revoke`、`audit.export` 标为 `owner_only`；服务层拒绝授予，仓储层也会忽略误插入的 owner-only 键，即使有人手工写入 grant 行也不会产生权限。
6. **状态防御**：权限计算同时校验账号非 disabled、非软删除；Session 中间件额外拒绝 disabled/已删除账号，强制改密门禁先行拦截。

### 1.2 目录与关联

- `admin_permissions`：权限**定义**表（key、功能分组、说明、是否 Owner-only）。
- `admin_permission_grants`：Admin 与权限的**关联**表（admin_id、permission_key、授予者、时间；复合主键 + 双索引）。
- `tickets.manage` 为聚合权限：拥有它即自动拥有其余 `tickets.*` 普通权限；有效权限列表会展开这些隐含键，便于前端导航判断，显式 grant 列表仍只保存真实授予项。

### 1.3 默认策略

| 对象 | 默认权限 |
|---|---|
| Owner | 目录中全部 16 个键（含 owner-only），无 grant 行 |
| v8 → v9 升级时已存在的普通 Admin | 8 个基线键：`dashboard.view`、`tickets.view`、`tickets.reply`、`tickets.note`、`tickets.close`、`users.view`、`mail.view`、`email_domains.view` —— 精确等同升级前的控制台可访问范围，**不含**管理员管理、审计、任何 `*.manage` 或 `tickets.manage` |
| 新建普通 Admin（Owner UI / CLI / 服务直建） | 同样的 8 个基线键，由 `insertAdminByEmail` 幂等写入；Owner 可在创建后立即在权限面板增删 |
| 测试中的“零权限 Admin” | 手动清空 grant 行后所有受保护读取均返回 `403 forbidden`，验证默认拒绝 |

---

## 2. 新增数据库结构与迁移

新增 **migration 009**：`backend/src/database/migrations/009_admin_permissions.sql`，`LATEST_VERSION` 由 8 升为 9；`MIGRATIONS` 登记，`inspectSchema().expected` 增加两张表。既有 001–008 未改动。

```sql
CREATE TABLE admin_permissions (
  key TEXT PRIMARY KEY, group_name TEXT NOT NULL, description TEXT NOT NULL,
  owner_only INTEGER NOT NULL DEFAULT 0 CHECK (owner_only IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE admin_permission_grants (
  admin_id INTEGER NOT NULL REFERENCES administrators(id) ON DELETE CASCADE,
  permission_key TEXT NOT NULL REFERENCES admin_permissions(key) ON DELETE CASCADE,
  granted_by_admin_id INTEGER REFERENCES administrators(id) ON DELETE SET NULL,
  granted_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (admin_id, permission_key)
);
CREATE INDEX idx_admin_permission_grants_key
  ON admin_permission_grants(permission_key, admin_id);
```

- 目录用 `INSERT OR IGNORE` 写入 16 个权限；基线也是显式列举的 `INSERT OR IGNORE ... SELECT`，重复升级不会产生重复授权。
- 权限键在服务端由 `admin_permissions` 表校验；未知键返回 `permission_unknown`，owner-only 键返回 `permission_not_grantable`。
- 软删除 Admin 保留账号行，grant 行随之保留但权限计算直接拒绝；账号行真被删除时 grant 行级联清除。
- `backend/data/dev.db` 未打开、未迁移；v8 → v9 升级仅在 `fs.mkdtempSync` 临时库中验证。

---

## 3. 权限键清单

| 分组 | 权限键 | 可授予普通 Admin | 说明 |
|---|---|---|---|
| Overview | `dashboard.view` | ✅ | 控制台概览与聚合计数 |
| Tickets | `tickets.view` | ✅ | 工单列表、会话与历史 |
| Tickets | `tickets.reply` | ✅ | 公开发送工单回复 |
| Tickets | `tickets.note` | ✅ | 添加内部备注 |
| Tickets | `tickets.close` | ✅ | 修改状态、重新打开工单 |
| Tickets | `tickets.manage` | ✅ | 完整工单管理，隐含其余 tickets 键 |
| Users | `users.view` | ✅ | 客户邮箱列表与工单历史 |
| Mail | `mail.view` | ✅ | 邮件策略、覆盖项、发送统计与日志 |
| Mail | `mail.manage` | ❌ Owner only | 全局邮件策略和地址级覆盖 |
| Email domains | `email_domains.view` | ✅ | 查看注册邮箱域名白名单 |
| Email domains | `email_domains.manage` | ❌ Owner only | 增加/移除白名单域名 |
| Admins | `admins.view` | ✅ | 查看管理员列表与账户详情 |
| Admins | `admins.manage` | ❌ Owner only | 创建、角色变更、密码重置、暂停/恢复、软删除 |
| Admins | `admins.sessions.revoke` | ❌ Owner only | 撤销管理员会话 |
| Audit | `audit.view` | ✅ | 读取管理员审计日志 |
| Audit | `audit.export` | ❌ Owner only | 预留；当前没有导出端点 |

---

## 4. API 与权限对应关系

### 4.1 新增 API

| 方法与路径 | 鉴权 | 行为 |
|---|---|---|
| `GET /api/admin/console/admins/:id/permissions` | Owner session | 读取普通 Admin 的显式授权、有效权限、完整权限目录（含说明） |
| `PUT /api/admin/console/admins/:id/permissions` | Owner session + CSRF/Origin | 原子替换普通 Admin 的显式授权；支持一次性授予与撤销；返回 `before/after/granted/revoked/effective`；审计 `admin_permissions_changed`（只含键名，无敏感信息） |

### 4.2 既有 API 的权限映射

| 路由 | 服务端守卫 |
|---|---|
| `GET /console/me` | 有效 session（返回实时有效权限数组） |
| `GET /console/dashboard` | `dashboard.view` |
| `GET /console/tickets`、`GET /console/tickets/:reference` | `tickets.view` |
| `POST /console/tickets/:reference/reply` | `tickets.reply`（公开）或 `tickets.note`（`visibility=internal`） |
| `PATCH /console/tickets/:reference/status`、`POST /…/reopen` | `tickets.close` |
| `GET /console/users`、`GET /console/users/:email/history` | `users.view` |
| `GET /console/mail` | `mail.view` |
| `PATCH /console/mail/policy`、`PUT/DELETE /console/mail/overrides` | `requireOwner` + `mail.manage`（owner-only） |
| `GET /console/email-domains` | `email_domains.view` |
| `POST/DELETE /console/email-domains` | `requireOwner` + `email_domains.manage`（owner-only） |
| `GET /console/admins[/:id]` | `admins.view`（服务层同样复核） |
| `POST /console/admins`、`POST /…/password`、`PATCH /…/status`、`PATCH /…/role`、`DELETE /…` | `requireOwner` + `admins.manage` + 服务层 `requireActiveOwner` |
| `POST /console/admins/:id/sessions/revoke` | `requireOwner` + `admins.sessions.revoke` |
| `GET /console/audit` | `audit.view` |
| `/api/admin/auth/*`（登录、改密、登出） | 公开登录端点或有效 session；强制改密期仅 `me`/`change-password`/`logout` 可用 |
| `/api/admin/messages*`（旧版联系人消息） | 旧版 `ADMIN_TOKEN` bearer 通道，默认关闭；不属于 session/权限体系（保留 Phase 1 的隔离策略） |

**注意**：`GET /console/admins[/:id]` 由 Owner-only 调整为“Owner 或显式 `admins.view` 可查看”；所有**写**操作仍严格 Owner-only。普通 Admin 即使被授予 `admins.view`，也无法看到权限管理入口或调用任何账户/授权写接口。

---

## 5. Owner 授权 UI 实现情况

- `src/api/admin.ts`：`AdminPermissions` 改为扁平 `string[]`；新增 `AdminPermissionDefinition`、`adminAdminPermissions()`、`adminSetAdminPermissions()`；新增错误码 `permission_unknown`、`permission_not_grantable` 及文案。
- `src/pages/admin/AdminAdmins.tsx`：
  - 通过 `/api/admin/auth/me` 获取真实角色，**只有 Owner** 才显示每个普通 Admin 行的 `Permissions` 按钮和授权面板。
  - 面板通过 `GET /admins/:id/permissions` 读取显式授权、目录说明与分组；按 Overview / Tickets / Customers / Email / Registration domains / Administrators / Audit 七个功能组展示勾选框和说明，owner-only 项显示为禁用并标注 `Owner only`。
  - 勾选后 `PUT /admins/:id/permissions` 一次性保存；页面显示“Granted x; revoked y. Changes apply immediately.”或服务器错误；保存后刷新列表，原 Cookie 立即获得/失去权限。
  - Owner 行不显示授权与生命周期操作，标注 `Owner protected`。
- `src/components/admin/AdminLayout.tsx`：导航按新的扁平权限键过滤（例如 Administrators 需 `admins.view`、Audit log 需 `audit.view`）；导航只是辅助，服务端仍逐路由校验。
- `src/api/admin.test.ts`：更新 `/console/me` 扁平权限形状断言。

---

## 6. 安全测试结果

`backend/test/admin-fine-permissions.test.js`（14 项，独立临时库、邮件全 stub）与 `backend/test/admin-permissions-upgrade.test.js`（1 项）覆盖：

- ✅ Owner 拥有目录内所有 16 个权限且没有任何 grant 行；普通 Admin 只有窄基线。
- ✅ Owner 授予 `audit.view` 后，**同一 Cookie 无需重新登录**即可访问审计；撤销后立即再次 403。
- ✅ `tickets.manage` 隐含 `tickets.view/reply/note/close`。
- ✅ 普通 Admin 给自己、其他 Admin 或 Owner 调用授权 API 均 `403 forbidden`，数据库 grant 无变化；Owner 账户自身的授权读/写也返回 `409 owner_protected`，其 16 项权限不受影响。
- ✅ 伪造权限字段（query/请求体中的 `permissions`）不会改变 `/console/me` 结果；普通 Admin 提交带 `role:"owner"` 的创建请求仍 403。
- ✅ 未知权限键 `400 permission_unknown`；owner-only 键 `400 permission_not_grantable`；手工插入 owner-only grant 行仍被权限计算忽略。
- ✅ 强制改密期间所有受保护控制台接口 403 `password_change_required`，仅改密流程可用；改密完成后同样 Cookie 恢复访问。
- ✅ 禁用账号旧 Session 401；恢复后旧 Session 仍 401；软删除账号无法登录/使用权限，账号行保留。
- ✅ 会话撤销后 Cookie 401。
- ✅ 零权限 Admin 的所有 7 个受保护读取路由均 `403 forbidden`，`/console/me` 权限数组为空。
- ✅ Phase 1/2 边界继续通过：`ADMIN_TOKEN` 不能取得控制台身份或 Owner 权限；普通 Admin 不能修改域名白名单；Owner 能修改；Owner 账户受生命周期保护；工单、访客注册与用户系统回归无失败。
- ✅ v8 → v9 升级：16 个权限定义、8 个窄基线 grant、Owner 零 grant；升级前创建的普通 Admin 会话继续可用，审计读取仍 403。

---

## 7. 完整测试与构建结果

| 命令 | 结果 |
|---|---|
| `cd backend && node --test test/*.test.js` | **492 通过 / 492 测试，0 失败** |
| `npx vitest run` | **115 通过 / 115 测试，17 个文件** |
| `npx tsc -b --noEmit` | 通过（无错误输出） |
| `npm run build` | 通过（Vite 5.4.21，1630 模块，产物写入 `dist/`） |

新增/更新的重点文件：

- 后端新增：`009_admin_permissions.sql`、`repositories/adminPermissions.js`、`services/adminPermissions.js`、`test/admin-fine-permissions.test.js`、`test/admin-permissions-upgrade.test.js`
- 后端修改：`database/index.js`、`middleware/adminRoles.js`、`repositories/admins.js`、`routes/adminConsole.js`、`services/adminManagement.js`、`test/admin-permissions.test.js`、`test/admin-lifecycle-upgrade.test.js`、`test/user-accounts.test.js`、`test/user-migration-upgrade.test.js`、`test/email-domain-allowlist.test.js`、`test/schema-username-unique.test.js`、`test/driver-contract.test.js`、`backend/README.md`
- 前端修改：`src/api/admin.ts`、`src/api/admin.test.ts`、`src/components/admin/AdminLayout.tsx`、`src/pages/admin/AdminAdmins.tsx`、`src/pages/admin/AdminAdmins.test.tsx`

---

## 8. Git 工作区保护情况

- 分支保持 `feature/ux-completion`，HEAD 保持 `e5bd4fcb31cd4a99ad0e2347f1bde0c4da07ca7f`。
- 开工时 136 项既有未提交修改/未跟踪文件全部保留；未执行 `reset`、`clean`、`checkout --` 或任何覆盖操作。
- 本阶段仅新增/修改第 7 节列出的文件与本报告；未修改 `.workbuddy/`、无关联审计报告、既有迁移 001–008 或生产配置。
- `git status --short` 完成时为 **141 项**（既有 136 + 本阶段 5 个新增未跟踪源文件/测试；其余为本阶段首次修改的既有文件与本报告）。
- 未 commit、未 push、未 merge、未 deploy。

---

## 9. `backend/data/dev.db` 前后对比

| 指标 | 开工时 | 完成时 | 是否变化 |
|---|---|---|---|
| 大小 | `299008` 字节 | `299008` 字节 | 否 |
| mtime | `2026-12-16 22:04:26.244315700 +0800` | `2026-12-16 22:04:26.244315700 +0800` | 否 |
| SHA-256 | `df71aa615dc3da94f971940e0f8453c12c947c95dc133450daa863a343f99a33` | 同左 | 否 |
| WAL 大小 | `4124152` 字节 | `4124152` 字节 | 否 |

说明：所有测试使用 `fs.mkdtempSync` 临时 DB，邮件请求由 `https://resend.test/` 桩拦截；本阶段未对 `dev.db` 执行查询、迁移或 CLI。`dev.db-wal` / `dev.db-shm` 的 mtime 在观察窗口内被环境中既有外部进程刷新，WAL 大小未变，主数据库文件的大小、mtime、SHA-256 与基线完全一致。迁移 009 仅在上述隔离临时库中执行与验证。

---

## 10. 尚未解决的问题 / 后续阶段

1. `audit.export` 是预留 owner-only 键，目前没有导出端点；不应在 UI 中显示为可用功能。
2. 旧版 `/api/admin/messages*` 仍为 bearer-only 通道（默认关闭），不在细粒度权限体系内；建议后续迁移到 console API 并补审计。
3. 本阶段未实现 Owner → Admin 审计化冒充（Impersonation），相关 actor/target 分离与短 TTL 设计仍属后续阶段。
4. 软删除账号仍占用原邮箱唯一性；同邮箱重建返回 `admin_exists`，恢复账号需单独设计审计化流程（Phase 2 遗留）。
5. 被授予 `admins.view` 的普通 Admin 可以查看账户列表/详情（不含密码材料），但不能看到授权面板；如不希望此类委派，Owner 可撤销该键。
6. 上线前需在目标环境执行 `npm run db:init` 应用 migration 009，并确认已有普通 Admin 获得预期窄基线；本阶段未对任何真实数据库执行该操作。
