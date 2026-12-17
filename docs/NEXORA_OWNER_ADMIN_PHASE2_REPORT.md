# Nexora — Owner/Admin Phase 2: Administrator Account Lifecycle Report

- **日期：** 2026-12-17
- **分支：** `feature/ux-completion`
- **HEAD：** `e5bd4fcb31cd4a99ad0e2347f1bde0c4da07ca7f`（未提交、未 push、未 merge、未 deploy）
- **范围：** 普通 Admin 账户生命周期管理（创建、列表/详情、密码重置、暂停/恢复、软删除、会话撤销）与首次登录强制改密。
- **未执行：** 未修改生产配置、未执行生产迁移、未创建/删除/提升真实账号、未发送真实邮件、未触碰 `.workbuddy/` 与无关审计报告。
- **基线：** 已读取 `docs/NEXORA_OWNER_ADMIN_PHASE1_REPORT.md`，并重新核对源码与 Phase 1 实际实现一致后开始改动。

---

## 1. 修改文件清单

### 1.1 后端源码（修改）

| 文件 | 变更 |
|---|---|
| `backend/src/database/index.js` | 注册 migration 008（`LATEST_VERSION` 7 → 8），未改动任何既有迁移文件 |
| `backend/src/repositories/admins.js` | 查询/写入新增 `must_change_password`、`password_updated_at`、`deleted_at`；`listAdmins` 支持 `includeDeleted`；`softDeleteAdmin`；`setAdminPassword` 支持强制改密标记与时间戳；`revokeSessionsForAdmin` 支持保留当前会话；`countActiveSessions`；`findValidSession` 排除已删除账号并返回 `must_change_password`；`countOwners` 排除已删除 |
| `backend/src/services/adminAuth.js` | 登录（密码、邮箱验证码、验证码发送）拒绝已删除账号；`createSession` 返回 `mustChangePassword`；`resetAdminPassword` 设置强制改密、支持 `actorId` 审计；新增 `changeAdminPassword` |
| `backend/src/services/adminManagement.js` | 所有管理操作增加服务层 Owner 守卫；`addAdmin` 强制角色 `admin`、校验并哈希初始密码、返回一次性 `initialPassword`；新增 `getAdminAccount`、`resetAdministratorPassword`、`revokeAdministratorSessions`；`setAdministratorDisabled` 补充已删除/Owner 保护；`removeAdmin` 改为事务内软删除并撤销全部会话；`publicAdmin` 增加生命周期字段，始终不含哈希 |
| `backend/src/middleware/adminSession.js` | `req.admin` 增加实时读取的 `mustChangePassword`；新增 `requirePasswordCurrent` 强制改密门禁 |
| `backend/src/routes/adminConsole.js` | 全路由接入强制改密门禁；新增/调整管理员生命周期端点；写操作保持 CSRF/Origin 与 Owner 校验；审计不含密码 |
| `backend/src/routes/adminAuth.js` | 新增 `POST /change-password`（session + CSRF/Origin）；`/me` 暴露 `mustChangePassword` |
| `backend/scripts/set-admin-password.js` | CLI 新建 Admin 同样设置 `must_change_password=1`，原有重置路径经 `resetAdminPassword` 撤销会话并强制改密 |

### 1.2 后端源码（新增）

- `backend/src/database/migrations/008_admin_lifecycle.sql`

### 1.3 前端源码（修改）

| 文件 | 变更 |
|---|---|
| `src/api/admin.ts` | 新增生命周期 API 客户端、错误码与文案；`AdminIdentity` 增加 `mustChangePassword`；`AdminAccount` 增加生命周期字段；`adminAddAdmin` 要求初始密码 |
| `src/pages/admin/AdminAdmins.tsx` | 创建表单仅创建普通 Admin 并输入初始密码；一次性展示初始/临时密码；列表显示状态/角色/强制改密标记；Owner 行保护；新增详情、重置密码、暂停/恢复、撤销会话、删除操作 |
| `src/pages/admin/AdminLogin.tsx` | 登录响应 `mustChangePassword=true` 时跳转 `/admin/change-password`（密码与验证码登录共用） |
| `src/components/admin/AdminLayout.tsx` | 控制台返回 `password_change_required` 时跳转强制改密页，不清除 CSRF 令牌 |
| `src/App.tsx` | 注册 `/admin/change-password` 路由 |

### 1.4 前端源码（新增）

- `src/pages/admin/AdminChangePassword.tsx`

### 1.5 测试（修改）

- `backend/test/user-migration-upgrade.test.js`
- `backend/test/user-accounts.test.js`
- `backend/test/email-domain-allowlist.test.js`
- `backend/test/schema-username-unique.test.js`
- `backend/test/driver-contract.test.js`
- `backend/test/admin-management.test.js`
- `backend/test/credentials.test.js`
- `src/pages/admin/AdminAdmins.test.tsx`
- `src/pages/admin/AdminLogin.test.tsx`

### 1.6 测试（新增）

- `backend/test/admin-lifecycle.test.js`
- `backend/test/admin-lifecycle-upgrade.test.js`
- `src/pages/admin/AdminChangePassword.test.tsx`

### 1.7 文档（修改/新增）

- 修改：`README.md`、`backend/README.md`（管理员生命周期与强制改密说明、API 表）
- 新增：`docs/NEXORA_OWNER_ADMIN_PHASE2_REPORT.md`（本报告）

---

## 2. 新增 / 调整 API 清单

### 2.1 新增 API

| 方法与路径 | 鉴权 | 行为 |
|---|---|---|
| `GET /api/admin/console/admins/:id` | Owner session | 查看账户详情（角色、状态、`mustChangePassword`、`deletedAt`、`passwordUpdatedAt`、`activeSessions`、最后登录等）；不含任何密码哈希 |
| `POST /api/admin/console/admins/:id/password` | Owner session + CSRF/Origin | 重置普通 Admin 密码：新临时密码经 `validatePassword` 校验并仅存 scrypt 哈希；设置 `must_change_password=1`；事务内撤销目标全部会话；响应一次性返回 `temporaryPassword`（`Cache-Control: no-store`），不写入审计 |
| `PATCH /api/admin/console/admins/:id/status` | Owner session + CSRF/Origin | `{ disabled: boolean }` 暂停/恢复普通 Admin；暂停事务内撤销全部会话并写 `revoked_at`；恢复不清除 `revoked_at`；Owner 目标返回 `409 owner_protected` |
| `POST /api/admin/console/admins/:id/sessions/revoke` | Owner session + CSRF/Origin | 撤销目标普通 Admin 的全部有效会话，返回 `{ sessionsRevoked }`，写审计 `admin_sessions_revoked` |
| `POST /api/admin/auth/change-password` | session + CSRF/Origin | 修改自身密码（含强制初始改密）：必须验证当前密码、校验新密码策略、拒绝复用当前密码；清除 `must_change_password`；撤销该账号其他会话但保留当前会话；写审计 `admin_password_changed` |

### 2.2 调整 API

| 方法与路径 | 调整 |
|---|---|
| `GET /api/admin/console/admins` | Owner-only 保留；默认排除软删除账号，支持 `?includeDeleted=1`；返回生命周期字段，不含哈希 |
| `POST /api/admin/console/admins` | Owner-only；请求必须包含 `password`（初始密码）；`role` 缺失时默认为 `admin`，显式传入非 `admin` 返回 `403 forbidden`（不会创建或提升 Owner）；新账号固定 `role="admin"`、`must_change_password=1`；响应一次性返回 `initialPassword`；写审计 `admin_created`（无密码） |
| `DELETE /api/admin/console/admins/:id` | Owner-only；由硬删除改为软删除（写入 `deleted_at`、`disabled=1`，事务内撤销全部会话）；返回 `{ removed, softDeleted: true, id, sessionsRevoked }`；审计 `admin_deleted` 记录 `{ softDeleted: true, sessionsRevoked }` |
| `PATCH /api/admin/console/admins/:id/role` | 保持 Owner-only；服务层补充 Owner 守卫与已删除账号 `404`；角色变更继续软撤销会话 |
| `GET /api/admin/auth/me` | 返回实时 `mustChangePassword` |
| `POST /api/admin/auth/password` / `verify-code` | 登录响应中的 `admin` 增加 `mustChangePassword`；被强制改密的账号仍可建立会话，但仅限完成改密所需接口 |
| `POST /api/admin/auth/change-password` 门禁 | 强制改密会话访问 `/api/admin/console/*` 一律返回 `403 password_change_required`（由服务端按数据库实时状态强制，不依赖前端隐藏） |

---

## 3. 新增数据库迁移说明

新增 **migration 008**：`backend/src/database/migrations/008_admin_lifecycle.sql`（`LATEST_VERSION` 由 7 升级为 8）。未修改任何既有迁移文件（001–007）。

```sql
ALTER TABLE administrators ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0, 1));
ALTER TABLE administrators ADD COLUMN password_updated_at TEXT;
ALTER TABLE administrators ADD COLUMN deleted_at TEXT;
UPDATE administrators
   SET password_updated_at = updated_at
 WHERE password_updated_at IS NULL AND password_hash LIKE 'scrypt$%';
CREATE INDEX IF NOT EXISTS idx_admin_deleted ON administrators(deleted_at);
```

兼容性说明：

- 现有 Owner/Admin 行 `must_change_password` 默认 0、`deleted_at` 为 NULL，升级不会强制现有账号改密或使其无法登录。
- 现有 scrypt 密码回填 `password_updated_at`；`random$` 占位哈希保持 NULL（不存在可用密码）。
- 会话结构无需变更：继续使用现有 `admin_sessions.revoked_at` 做软撤销，历史会话行保留。
- 审计与工单回复无需新增快照列：软删除保留 `administrators` 行，现有 JOIN 仍能解析操作者/回复者姓名，不破坏 `feedback_replies` 与 `admin_audit_log` 历史记录。
- 未对 `backend/data/dev.db` 执行迁移；测试均在 `fs.mkdtempSync` 临时数据库中运行，并新增 v7→v8 升级测试验证旧账号密码、旧会话和控制台访问均保持可用。

---

## 4. 账户生命周期实现情况

| 能力 | 后端 | 前端 | 说明/测试 |
|---|---|---|---|
| Owner 创建普通 Admin | ✅ `POST /admins` | ✅ | 固定 `admin`；拒绝 `role: owner`；初始密码至少 10 位、scrypt 哈希；审计不含密码 |
| Owner 查看列表 | ✅ `GET /admins` | ✅ | 排除已删除；可选 `includeDeleted=1`；无哈希 |
| Owner 查看账户详情 | ✅ `GET /admins/:id` | ✅ 详情展开 | 返回状态、强制改密、时间戳、活动会话数；Owner-only |
| Owner 重置 Admin 密码 | ✅ `POST /admins/:id/password` | ✅ | 新临时密码只显示一次；撤销全部旧会话；重新设置强制改密 |
| Owner 暂停 Admin | ✅ `PATCH /admins/:id/status` | ✅ | 事务内撤销全部会话；停用后密码/验证码登录被拒；旧会话 401 |
| Owner 恢复 Admin | ✅ `PATCH /admins/:id/status` | ✅ | 不清除 `revoked_at`；旧会话保持失效；新登录正常 |
| Owner 删除/停用 Admin 并保留历史 | ✅ 软删除 | ✅ | `deleted_at` 保留行；工单回复 `admin_id`、回复者姓名、审计操作者姓名均保留；软删除后无法登录/发码/用旧会话 |
| Owner 撤销全部有效会话 | ✅ `POST /admins/:id/sessions/revoke` | ✅ | 返回撤销数量并审计 |
| 普通 Admin 管理其他 Admin | ❌ 403 | 不展示管理入口 | 路由 `requireOwner` + 服务层 `requireActiveOwner` 双重校验 |
| 禁止创建/提升 Owner | ✅ | ✅ 创建表单仅 Admin | 创建接口拒绝非 `admin` 角色；请求体 `mustChangePassword` 等额外字段被忽略 |
| Owner 账户保护 | ✅ | ✅ 显示 `Owner protected` | 暂停、重置密码、撤销会话、删除 Owner 均返回 `409 owner_protected`；普通 Admin 操作一律 403 |

---

## 5. 初始密码与强制改密流程

1. **创建**：Owner 在 `POST /admins` 提交初始密码；服务端 `validatePassword` 校验（10–200 位可打印 ASCII），仅保存 scrypt 哈希；响应 `initialPassword` 只返回这一次（`no-store`），不写入数据库明文、审计或日志；列表/详情/审计均无法再读取。
2. **首次登录（密码登录或邮箱验证码登录）**：两种登录都会成功创建会话，但响应与 `/api/admin/auth/me` 实时返回 `mustChangePassword: true`。
3. **强制改密门禁**：`requirePasswordCurrent` 读取数据库实时标记，所有 `/api/admin/console/*`（含 `/console/me`、工单、邮件、管理员、审计）返回 `403 password_change_required`，无论密码登录还是验证码登录都无法绕过。
4. **允许的最小接口集**：仅 `/api/admin/auth/me`、`/api/admin/auth/change-password`、`/api/admin/auth/logout` 可用；前端登录后跳转 `/admin/change-password`，直接访问控制台也会被引导到改密页。
5. **完成改密**：`POST /api/admin/auth/change-password` 验证当前（初始/临时）密码，要求新密码符合策略且不得与当前密码相同；设置 `must_change_password=0`、`password_updated_at=now()`，撤销该账号其他会话并保留当前会话；写审计 `admin_password_changed`（无密码）。
6. **Owner 重置**：重置后 `must_change_password=1`、全部旧会话软撤销；Admin 用临时密码登录后再次被强制改密门禁拦截，直到完成改密。
7. **CLI 新建/重置**：`npm run admin:password` 新建普通 Admin 也设置强制改密；重置现有账号经统一服务设置强制改密并撤销会话；不提供任何查看/还原旧密码的接口。
8. **CSRF/Origin**：修改密码写请求强制要求 `X-CSRF-Token` 与允许的 Origin；缺失或伪造 Origin 均返回 `403 csrf_failed`，且不改动账号状态（已有测试覆盖）。

---

## 6. 权限验证结果

已通过自动化测试验证以下边界：

- ✅ 未认证请求访问所有管理端点（列表/详情/创建/重置/状态/撤销会话/删除/角色）均 `401 unauthorized`。
- ✅ 普通 Admin 会话访问上述端点全部 `403 forbidden`；服务层直接调用同样拒绝。
- ✅ Owner 写请求缺少 CSRF 返回 `403 csrf_failed` 且不产生账号；错误 Origin 被拒绝。
- ✅ 新账号只能为 `admin`：传入 `role: "owner"` / `"superowner"` 返回 `403 forbidden` 且数据库无新增行；重复邮箱 `409 admin_exists`；缺密码 `400 validation_failed`。
- ✅ 新 Admin 用密码登录后，控制台接口（`/console/me`、`/console/tickets`、`/console/email-domains`、写请求）均 `403 password_change_required`。
- ✅ 新 Admin 用邮箱验证码登录后同样受 `password_change_required` 限制；完成改密前无法访问控制台。
- ✅ 修改密码必须验证当前密码；错误当前密码 `400 invalid_current_password`；复用旧密码 `400 password_reuse`；成功修改后旧密码登录失败、新密码登录成功且不再强制改密。
- ✅ Owner 重置密码后：旧会话 `401`、旧密码登录 `401`、临时密码登录成功但再次被强制改密；数据库仅存 `scrypt$` 哈希；审计无密码/哈希。
- ✅ 暂停 Admin 后：旧会话 `401`、旧密码登录 `401`、验证码发送 `404 invalid_admin`；恢复后旧会话仍 `401`（`revoked_at` 保留），新登录可用。
- ✅ 撤销会话端点可使目标全部在线会话立即 `401`，并返回撤销数量。
- ✅ 软删除 Admin 后：行保留且 `deleted_at` 非空；全部会话已撤销；旧会话/密码/验证码登录均被拒；工单回复 `admin_id` 与显示名（`History Admin`）保留；审计条目操作者仍能解析、不显示 `Unknown`；默认列表隐藏、`includeDeleted=1` 与详情可见。
- ✅ Owner 目标受保护：Owner 无法被重置密码、暂停、撤销会话或删除（`409 owner_protected`）；第二个 Owner 同样受保护；普通 Admin 对 Owner 的任何管理请求 `403 forbidden`。
- ✅ 现有 Owner/Admin 兼容：v7 → v8 升级后既有 scrypt 密码仍可登录，升级前创建的会话仍可通过 `/auth/me` 与 `/console/me` 使用，`mustChangePassword` 为 `false`。
- ✅ 既有邮箱验证码登录、密码登录、CSRF、Origin、审计、邮件域名白名单、工单与访客流程测试全部继续通过。

---

## 7. 测试结果

| 命令 | 结果 |
|---|---|
| `cd backend && node --test test/*.test.js` | **477 通过 / 477 测试，0 失败**（6 个套件分组，所有测试使用隔离临时数据库，邮件全部 stub，无真实外发） |
| `npx vitest run`（前端） | **112 通过 / 112 测试，17 个测试文件通过** |
| `npx tsc -b --noEmit` | 通过（无错误输出） |
| `npm run build` | 通过：Vite 5.4.21，1630 个模块，产物写入 `dist/` |

重点新增/更新用例：

- `backend/test/admin-lifecycle.test.js`（12 个测试）：权限边界、创建与一次性初始密码、角色伪造拒绝、密码登录强制改密、验证码登录强制改密、强制改密 CSRF/Origin、Owner 重置密码、Owner 保护、暂停/恢复、撤销会话、软删除历史保留、普通 Admin 兼容。
- `backend/test/admin-lifecycle-upgrade.test.js`（1 个测试）：v7 → v8 升级、旧密码/旧会话兼容、不强制现有账号改密、不自动创建账号。
- `backend/test/admin-management.test.js`、`credentials.test.js`：创建请求补充初始密码并断言返回结构与强制改密标记；版本断言更新到 8。
- 前端 `AdminAdmins.test.tsx`（7 个测试）、`AdminChangePassword.test.tsx`（4 个测试）、`AdminLogin.test.tsx`（7 个测试）覆盖创建初始密码、一次性展示、重置、暂停/恢复、撤销会话、删除、详情、Owner 保护、强制改密跳转与改密表单。

---

## 8. Git 工作区保护情况

- 分支保持 `feature/ux-completion`，HEAD 保持 `e5bd4fcb31cd4a99ad0e2347f1bde0c4da07ca7f`。
- 开工时工作区已有 **125** 项未提交修改/未跟踪文件；全部保留，未执行 `reset`、`clean`、`checkout --`、覆盖或丢弃任何既有变更。
- 本阶段仅新增/修改第 1 节所列文件以及本报告；未修改 `.workbuddy/`、无关既有审计报告、既有迁移文件 001–007。
- 完成后 `git status --short` 共 **136** 项（既有 125 项 + 本阶段 10 项源码/迁移/测试新增或首次修改 + 本报告）；其中本阶段新增未跟踪文件：
  - `backend/src/database/migrations/008_admin_lifecycle.sql`
  - `backend/test/admin-lifecycle.test.js`
  - `backend/test/admin-lifecycle-upgrade.test.js`
  - `src/pages/admin/AdminChangePassword.tsx`
  - `src/pages/admin/AdminChangePassword.test.tsx`
  - `docs/NEXORA_OWNER_ADMIN_PHASE2_REPORT.md`
- 未 commit、未 push、未 merge、未 deploy。

---

## 9. `backend/data/dev.db` 前后对比

| 指标 | 基线（Phase 2 开工时） | 结束（Phase 2 完成后） | 是否变化 |
|---|---|---|---|
| `dev.db` 大小 | `299008` 字节 | `299008` 字节 | 否 |
| `dev.db` mtime | `2026-12-16 22:04:26.244315700 +0800` | `2026-12-16 22:04:26.244315700 +0800` | 否 |
| `dev.db` SHA-256 | `df71aa615dc3da94f971940e0f8453c12c947c95dc133450daa863a343f99a33` | `df71aa615dc3da94f971940e0f8453c12c947c95dc133450daa863a343f99a33` | 否 |
| `dev.db-wal` 大小 | `4124152` 字节 | `4124152` 字节 | 否 |
| `dev.db-wal` mtime | `2026-12-17 10:10:28.153224200 +0800` | `2026-12-17 10:49:29.226876100 +0800` | 观察窗口内被外部进程刷新（非本阶段命令） |
| `dev.db-shm` 大小 | `32768` 字节 | `32768` 字节 | 否 |

说明：本阶段所有测试均在 `fs.mkdtempSync` 临时数据库运行，脚本/测试均显式设置 `DB_PATH`；配置默认数据库路径是 `backend/data/nexora.db`，不指向 `dev.db`。本阶段未对 `dev.db` 执行任何查询、迁移、`db:init` 或管理员 CLI；`dev.db` 文件内容、大小、mtime、SHA-256 均与基线完全一致。`dev.db-wal`/`dev.db-shm` 的 mtime 变化来自环境中既有/外部进程对数据库的打开，WAL 大小未变；未观察到 `dev.db` 主文件或 WAL 大小变化。未执行生产迁移，migration 008 仅在测试临时库中验证。

---

## 10. 尚未解决的问题 / 后续阶段

1. **细粒度权限表与分配 UI**：仍为固定角色能力模型（`owner` / `admin`），未建立 `admin_permissions` 表与按账号授权；普通 Admin 仍拥有工单/用户/邮件读取等固定能力（符合本阶段范围）。
2. **Owner/Admin 完整控制台优化**：`/admin/admins` 仅实现可用的基础管理面板（创建、列表、详情、重置、暂停/恢复、撤销会话、删除），尚未做完整交互与视觉优化。
3. **登录历史与完整操作审计界面**：后端继续复用现有 `admin_audit_log` 与 `/console/audit` 筛选接口；未新增按管理员/会话维度的登录历史查询或专门 UI。
4. **Impersonation（Owner 冒充 Admin）**：仍按要求未实现；需要独立的 impersonation 会话、actor/effective 审计字段与短 TTL 设计。
5. **软删除账号的邮箱与恢复策略**：软删除行保留邮箱唯一性，同一邮箱再次创建会返回 `409 admin_exists`；本阶段不提供“恢复已删除账号”接口（保留历史完整优先）。若未来需要释放或恢复邮箱，需要单独定义审计化恢复/迁移策略。
6. **Owner 生命周期边界**：本阶段所有生命周期操作均拒绝以 Owner 为目标（`owner_protected`，含第二个 Owner 的暂停/重置/撤销/删除）；如需多 Owner 管理/移除，应走独立、显式确认的 Owner 管理流程。
7. **CLI 重置后的首次改密体验**：`npm run admin:password` 对现有账号重置会设置 `must_change_password=1`，运营方需要知道该账号下次登录会被强制改密（已更新 README 说明，但 CLI 输出未新增该提示文案）。
8. **部署前置（未执行）**：上线前需在目标环境运行 `npm run db:init` 应用 migration 008，并确认现有 Owner 账号存在；本阶段未对任何真实数据库或生产环境执行迁移/账号操作。
