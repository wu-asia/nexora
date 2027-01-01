# Nexora 注册用户系统一次性实现报告（Registered User System — One-Shot Implementation）

- 日期：2026-12-16
- 分支：`feature/ux-completion`
- HEAD：`e5bd4fcb31cd4a99ad0e2347f1bde0c4da07ca7f`（实现前后未变，未提交）
- 范围：在既有 Express + SQLite + Vite/React 架构上新增完整的注册用户体系（注册、邮箱验证、登录/登出、会话持久化、找回/重置密码、个人账号页、个人工单历史、登录态提交工单、严格权限隔离），并与既有访客工单、管理员控制台共存。
- 结论：**功能已完整实现并通过自动化验证；无功能性阻塞；未进行任何生产部署、生产迁移或真实邮件发送。**

---

## 1. 已实现功能

### 1.1 后端（注册用户 API）

| 能力 | 接口 | 说明 |
| --- | --- | --- |
| 注册（含未验证重复注册重发） | `POST /api/auth/register` | 校验邮箱格式与域名白名单、用户名/密码强度；写入 `users`（仅 `scrypt` 哈希）；签发并邮件发送 6 位验证码。返回通用注册响应，不泄露额外账号信息。未验证邮箱再次注册会更新未验证记录的姓名/密码并重新发码；已验证邮箱返回 409 `email_taken`。 |
| 邮箱验证 | `POST /api/auth/verify-email` | 校验验证码哈希、过期、尝试次数、单次使用；成功后原子消费验证码并标记 `email_verified_at`。 |
| 重发验证码 | `POST /api/auth/resend-verification` | 受冷却（默认 60s）与按邮箱日配额（默认 6）约束；对不存在/已验证地址同样占用配额并写 `skipped` 台账、返回通用成功响应，不暴露账号是否存在。 |
| 登录 | `POST /api/auth/login` | 邮箱 + 密码；仅 `status='active'` 且 `email_verified_at` 非空可登录；未验证、封禁、未知邮箱、错误密码统一返回 401 `invalid_credentials`（未知邮箱仍执行 decoy scrypt 以降低时序差异）；成功后轮换会话令牌并 `Set-Cookie`，响应返回用户与 CSRF token。 |
| 当前用户 | `GET /api/auth/me` | 需要有效用户会话 Cookie；返回 `{ ok, user }`，无会话 401 `unauthorized`。刷新后借此恢复登录态。 |
| 登出 | `POST /api/auth/logout` | 需要用户会话 + `X-CSRF-Token`；撤销当前会话并清除 Cookie（Max-Age=0）。 |
| 忘记密码 | `POST /api/auth/forgot-password` | 仅对已验证且 active 的账号实际发信；其余情况占配额记 `skipped`、返回相同通用成功，防账号枚举。 |
| 重置密码 | `POST /api/auth/reset-password` | 校验 `purpose='reset'` 验证码（过期/尝试上限/单次使用）；事务内更新密码哈希并撤销该用户全部会话（含其他设备）。 |
| 个人资料 | `GET /api/user/profile`、`PATCH /api/user/profile` | 需用户会话；`PATCH` 仅允许修改 `displayName`（2–80 字符），忽略/拒绝其他字段提权；写操作需 CSRF。 |
| 个人工单列表 | `GET /api/user/tickets` | 仅返回 `feedback.user_id = 当前用户` 的工单，支持 `status` 过滤与分页（`limit`/`offset`），SQL WHERE 强制归属。 |
| 个人工单详情 | `GET /api/user/tickets/:id` | 支持数字 id 或工单 reference；归属条件写入 SQL；他人工单返回 404 `not_found`（不泄露存在性）。 |
| 登录态提交工单 | `POST /api/user/tickets` | 需用户会话 + CSRF + 按用户限流；服务端强制使用账号邮箱作为联系邮箱，客户端伪造 `email` 被覆盖；写入工单时写入 `user_id` / `claimed_at`，并创建首条回复与状态事件。 |
| 登录态回复工单 | `POST /api/user/tickets/:id/replies` | 归属校验后追加访客回复并按既有状态机推进（`waiting`/`resolved` 等 → `open`）；`closed` 不可回复。 |

### 1.2 前端（账号体系页面与导航）

| 路由 | 页面 / 行为 |
| --- | --- |
| `/register` | 两步注册：资料校验（姓名可选 2–80、邮箱格式、密码 ≥10、确认一致、密码可见切换）→ 6 位邮箱验证码验证 → 成功自动登录并进入 `/account`；失败回退 `/login?verified=1`；支持冷却内禁止重发、更换邮箱重新开始、各类错误/成功状态。 |
| `/login` | 邮箱 + 密码登录、字段级校验、统一通用错误并清空密码、密码可见切换、`?verified=1` / `?reset=1` 成功提示；登录后回跳 `location.state.from`（仅限 `/account` 开头）否则 `/account`；提供“Continue as a guest”继续访客流程。 |
| `/verify-email` | 独立邮箱验证页（`?email=` 预填），支持验证码输入、重发冷却、过期/作废码清空输入，成功后跳 `/login?verified=1`。 |
| `/forgot-password` | 输入邮箱请求重置码；无论账号是否存在都显示相同的“Check your inbox”通用结果，并引导到 `/reset-password?email=…`。 |
| `/reset-password` | 邮箱 + 重置码 + 新密码 + 确认；本地强度/一致性校验；`code_expired` / `code_invalidated` / `code_already_used` 清空验证码并提示；成功后显示“Password updated”并引导 `/login?reset=1`。 |
| `/account`（受保护） | 账号主页：欢迎语、个人工单计数卡片、新工单入口、资料展示（邮箱、Verified 徽章、注册时间）、显示名称修改（保存成功/失败提示）、登出按钮（调用 API 后清 CSRF 并回首页）。 |
| `/account/tickets`（受保护） | 个人工单列表：加载/错误 + Retry/空状态（区分筛选）、状态筛选下拉、卡片跳转详情、新工单入口；401 时跳 `/login` 并携带返回路径。 |
| `/account/tickets/new`（受保护） | 登录态提交工单表单（类别/称呼/主题/描述），与后端口径一致的本地校验，CSRF 写入；成功跳转 `/account/tickets/:reference` 并展示“Ticket submitted”提示；401 跳登录。 |
| `/account/tickets/:id`（受保护） | 工单详情：概览、状态徽章、状态历史、Conversation（仅公开回复）、回复表单（追加回复并更新状态，`closed` 时显示不可回复提示）、404 时显示“Ticket not found”与返回列表入口、加载/错误重试状态。 |
| 导航与 CTA | `Navbar` 增加 Sign in / Create account（已登录显示账号入口）；`Hero` 保留访客 Submit feedback / Track a ticket，同时新增 Create an account / Sign in；`SupportCTA` 改为三选一（Submit as a guest / Create an account / Sign in）并保留 Track a guest ticket；`Footer` 增加 Sign In / Create Account / My Account 与底栏 Account sign-in；`Support`、`Ticket` 页面补充账号提示链接，访客功能与文案保持不变。 |

- 桌面端与移动端均提供响应式布局与入口；沿用现有 Tailwind 视觉体系与既有组件（`CodeInput`、`StatusBadge`、`TicketThread`、`SEO`）。
- `AccountProvider` 在公开站点挂载时调用 `GET /api/auth/me` 恢复会话（HttpOnly Cookie），账号区域通过 `AccountGuard` 在检查期间显示 “Checking your session…”，未认证重定向 `/login` 并记录来源路径；管理员 `/admin*` 路由不包裹 `AccountProvider`，保持独立壳层。

---

## 2. 数据库 Schema 与迁移编号

- 新增迁移：**006** — `backend/src/database/migrations/006_user_accounts.sql`（迁移注册表 `backend/src/database/index.js` 的 `MIGRATIONS` 追加 version 6，`inspectSchema()` 补充预期表；`LATEST_VERSION` 自动为 6）。001–005 未改写。
- 迁移在既有迁移器的单事务中执行，失败回滚；`PRAGMA user_version` 由框架推进。
- 新增表：

| 表 | 关键字段与约束 |
| --- | --- |
| `users` | `id PK`、`email`、`email_verified_at`、`password_hash`（仅 scrypt 哈希）、`display_name`、`status CHECK('active','suspended')`、`failed_login_count`、`locked_until`、`created_at`、`updated_at`、`last_login_at`；唯一索引 `idx_users_email_nocase ON users(email COLLATE NOCASE)` 保证邮箱大小写不敏感唯一；`idx_users_status`。 |
| `user_sessions` | `id PK`（会话令牌的 SHA-256）、`user_id FK → users ON DELETE CASCADE`、`expires_at`、`max_expires_at`、`last_seen_at`、`csrf_hash`、`revoked_at`、`ip_hash`、`user_agent`；用户与过期索引。 |
| `user_email_codes` | `email`、`purpose CHECK('register','reset')`、`code_hash`（加盐 SHA-256）、`expires_at`、`attempts`、`consumed_at`、`invalidated_at`、`ip_hash`、`created_at`；部分唯一索引 `idx_user_code_live ON (email, purpose) WHERE consumed_at IS NULL AND invalidated_at IS NULL` 保证同一邮箱同一用途同时仅一个活码（独立于既有 `email_verification_codes`，因其 purpose CHECK 仅允许 `'verify'`）；辅助索引。 |
| `user_email_send_log` | 独立发送配额台账：`email`、`purpose`、`quota_day`、`outcome CHECK('sent','failed','skipped')`、`reason`、`ip_hash`、`created_at`；不与访客邮箱验证配额混用。 |
| `user_events` | 用户审计：`user_id FK → users ON DELETE SET NULL`、`email`、`action`、`detail`、`ip_hash`、`created_at`；记录注册、验证、登录成功/失败、重发、登出、密码重置、资料修改等。 |

- 对既有 `feedback` 表：`ALTER TABLE feedback ADD COLUMN user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;`、`ADD COLUMN claimed_at TEXT;`，并建 `idx_feedback_user ON feedback(user_id, created_at DESC)`。既有访客工单 `user_id` / `claimed_at` 为 NULL，保持向后兼容。
- **未回填历史访客工单归属**（不做 email→user 自动认领），避免把匿名工单错误暴露给新注册账号。
- 管理员表（`admins`、`admin_sessions` 等）与会话未做任何结构或数据改动。

---

## 3. 新增与修改的后端文件

**新增**
- `backend/src/database/migrations/006_user_accounts.sql`
- `backend/src/repositories/users.js`（用户查询/写入/审计事件/公开字段映射）
- `backend/src/repositories/userSessions.js`（会话创建、校验 JOIN 用户 active、滑动触达、撤销当前/全部/其他会话、清理过期）
- `backend/src/repositories/userEmailCodes.js`（活码唯一冲突处理、失效、查找、尝试计数、原子消费、发送台账与配额统计、冷却剩余时间）
- `backend/src/services/userAuth.js`（验证码签发/校验/注册/验证/重发/登录/登出/忘记与重置/资料；枚举防护与 decoy 哈希；事务）
- `backend/src/services/userTickets.js`（归属查询、登录态创建/列表/详情/回复；服务端强制账号邮箱）
- `backend/src/middleware/userSession.js`（`nexora_user` Cookie 解析与签发、`requireUserSession`、`requireUserCsrf`：Origin 白名单 + `X-CSRF-Token` 校验）
- `backend/src/routes/userAuth.js`（`/api/auth` 用户路由与限流）
- `backend/src/routes/user.js`（`/api/user` 全部路由；写操作统一 CSRF；按用户工单创建限流）
- `backend/test/user-accounts.test.js`（12 个端到端后端测试）
- `backend/test/user-migration-upgrade.test.js`（既有 schema 升级迁移测试）

**修改**
- `backend/src/app.js`：挂载 `userAuthRoutes` 到 `/api/auth`、`userRoutes` 到 `/api/user`（既有 `/api/auth` 访客邮箱验证路由保留在前，互不冲突）。
- `backend/src/config/index.js`：新增用户体系环境变量配置（验证码 TTL/尝试次数/重发冷却/日配额/发送与校验限流、登录 IP 与邮箱限流窗口、会话 TTL 与最大 TTL、Cookie 名 `nexora_user` / Secure / SameSite、按用户建单限流）。
- `backend/src/database/index.js`：迁移 006 注册与 schema 预期表检查。
- `backend/src/repositories/feedback.js`：`insertFeedback` 支持写入 `user_id` / `claimed_at`；新增按 `user_id` 强制过滤的 `listForUser`、`findForUserByReference`、`findForUserById`。
- `backend/test/driver-contract.test.js`、`backend/test/schema-username-unique.test.js`：仅把写死的“最新版本 5”断言同步为 6（迁移语义测试本身保留）。

**未改动**：`backend/data/dev.db`、全部管理员路由/服务/迁移 001–005、`src/api/admin.ts` 与 `src/api/admin.test.ts`（BATCH B 既有修改原样保留）。

---

## 4. 新增与修改的前端文件

**新增**
- `src/api/account.ts`：账号 API 客户端（与 `src/api/admin.ts` 同构的判别联合结果、`credentials:"include"`、`cache:"no-store"`、独立 CSRF 存储键 `nexora.account.csrf`、结构化错误/字段错误/重试提示/非结构化 404 说明）。
- `src/context/AccountContext.tsx`：全局账号会话状态（挂载时 `/api/auth/me`、`setSession`/`updateUser`/`refresh`/`logout`）。
- `src/components/account/AccountGuard.tsx`、`src/components/account/AuthShell.tsx`。
- `src/pages/account/Login.tsx`、`Register.tsx`、`VerifyEmail.tsx`、`ForgotPassword.tsx`、`ResetPassword.tsx`、`AccountDashboard.tsx`、`AccountTickets.tsx`、`AccountNewTicket.tsx`、`AccountTicketDetail.tsx`。
- `src/api/account.test.ts`（10 个 API 客户端测试）。
- `src/pages/account/account-flow.test.tsx`（11 个真实 UI→API 客户端→路由的集成测试，仅替换 `fetch` 网络边界）。

**修改**
- `src/App.tsx`：公开站点包裹 `AccountProvider`；注册 `/register`、`/login`、`/verify-email`、`/forgot-password`、`/reset-password`、`/account`、`/account/tickets`、`/account/tickets/new`、`/account/tickets/:id`（账号区域经 `AccountGuard`）；`/admin*` 保持独立路由壳层。
- `src/components/Navbar.tsx`、`src/components/Footer.tsx`、`src/components/home/Hero.tsx`、`src/components/home/SupportCTA.tsx`：游客 / 注册 / 登录三入口；不移除任何访客入口。
- `src/pages/Support.tsx`、`src/pages/Ticket.tsx`：补充账号引导提示（无 Hook 依赖，既有页面测试不受影响）。

---

## 5. 安全控制

- **密码**：复用既有 `utils/password.js`（scrypt `N=16384,r=8,p=1`，64 字节）；数据库只存哈希；密码强度与字符集复用 `utils/credentials.js`（≥10 位可打印 ASCII）。
- **邮箱验证码 / 重置码**：加盐哈希存储（`sha256(IP_SALT:user-<purpose>:email:code)`）、6 位数字、TTL 默认 600s、最多 5 次尝试（超限作废活码）、单次消费（事务内条件 `UPDATE`）、重发冷却 60s、按邮箱日配额（与访客配额独立）、按 IP 发送与校验限流、失败尝试累加与幂等保护。
- **登录与会话**：未验证邮箱/封禁/未知/错密码统一 401 `invalid_credentials`；未知邮箱执行 decoy 哈希；会话令牌仅以 SHA-256 存库，Cookie 为 `HttpOnly`、`Path=/api`、`SameSite` 生产 `None`/开发 `Lax`、生产 `Secure`，支持滑动过期与最大绝对过期；登录成功重新签发会话（不复用旧令牌，防会话固定）；登出撤销当前会话；重置密码撤销该用户全部会话；封禁用户即时失效（会话校验 JOIN `users.status='active'`）。
- **CSRF**：用户写操作（登出、资料修改、建单、回复）需要 `X-CSRF-Token` 与 `Origin` 白名单双重校验；CSRF token 仅存内存 + `sessionStorage` 独立键；与管理员 CSRF 键及 Cookie 完全隔离。
- **授权与防 IDOR**：所有 `/api/user/*` 路由统一 `requireUserSession`；个人工单列表/详情/回复查询的 SQL `WHERE` 内强制 `f.user_id = ?`，非本人访问返回 404 `not_found`；个人资料 `PATCH` 仅接受 `displayName`，忽略客户端提交的 `email`/`role`/`status` 等字段；登录态建单强制服务端覆盖联系邮箱为账号邮箱。
- **枚举防护**：`resend-verification` 与 `forgot-password` 对任意邮箱返回一致通用成功；对不可投递地址同样记录发送台账但不发信；登录错误统一。
- **限流**：按 IP 的注册/验证/重发/登录/忘记/重置限流、按邮箱登录限流、按用户建单限流；复用既有 SQLite `rate_limits` 机制。
- **管理员隔离**：用户 Cookie 名 `nexora_user`（Path=/api）与管理员 `nexora_admin`（Path=/api/admin）分离；用户会话无法访问 `/api/admin/*`，管理员认证/控制台行为回归测试保持通过。
- **既有访客机制保留**：访客工单创建、凭据查询、回复 API 与页面逻辑未改变；用户所属工单仍可通过既有访客凭据查询，且响应不暴露内部 `userId`。

---

## 6. 测试与构建结果

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 后端完整测试 | `cd backend && node --test test/*.test.js` | **416 tests / 416 pass / 0 fail**（含新增 `user-accounts.test.js` 12 项、`user-migration-upgrade.test.js` 1 项；全部使用隔离临时 SQLite 库与 stub 邮件，不触碰 `backend/data/dev.db`，不发真实邮件） |
| 前端完整测试 | `npx vitest run` | **13 test files / 82 tests / 82 pass**（既有 61 项全部保留通过；新增 `account.test.ts` 10 项 + `account-flow.test.tsx` 11 项） |
| TypeScript 检查 | `npx tsc -b --noEmit` | 通过（无错误输出） |
| 生产构建 | `npm run build` | 通过（Vite 5.4.21，1628 modules，dist 产物：`index.html` 2.38 kB、CSS 42.23 kB、JS 380.78 kB） |

**新增测试覆盖要点**
- 后端：迁移 006 表/列/索引存在；注册校验、未验证存库与登录拒绝；验证码成功/过期/错误/尝试上限/单次使用/重发冷却与日配额/未知地址通用响应；登录成功与统一失败（未知/错密码/封禁）；会话 Cookie 属性、`/me` 恢复、登出缺 CSRF 403 与带 CSRF 撤销；忘记密码通用响应；重置密码成功、旧会话失效、旧密码失效、新密码生效、重放拒绝、弱密码 400；个人资料读写与 Origin/CSRF 拒绝；登录态建单（邮箱被覆盖、写入 `user_id`/`claimed_at`）、列表/详情/回复、跨用户读与回复全部 404、封禁后旧会话 401；访客工单与管理员控制台回归；全新安装与从既有 schema（v5）升级到 v6、历史访客工单保留且归属为 NULL、大小写不敏感唯一由 SQLite 强制。
- 前端：首页三入口与路由导航；注册→验证→自动登录→账号页→卸载重挂载（模拟刷新）恢复会话；本地校验与重复邮箱提示；受保护路由拦截、错误密码清空密码、密码可见切换、登录回跳原目标；独立验证页过期码清空/重发冷却/成功跳登录提示；忘记密码通用结果与跳转；重置密码校验、过期码清空、成功页与链接；资料更新（客户端校验、CSRF 头、成功提示）与登出（CSRF 头、清 token、回首页）；工单列表错误重试/状态筛选/空状态；建单→详情→状态历史→回复；他人工单 404 展示与关闭工单不可回复；会话失效 401 跳登录。

---

## 7. 剩余阻塞与风险说明

- **功能性阻塞：无。** 完成定义中的 10 项用户流程（注册、收码验证、邮箱密码登录、刷新保持登录、打开账号页、登录态提交工单、查看自己的工单与回复、无法访问他人工单、登出、找回密码后用新密码登录）及访客/管理员回归均由自动化测试覆盖。
- **未执行项（按要求）**：未对任何真实数据库（含 `backend/data/dev.db`）运行迁移；未部署、未推送、未提交；未发送真实邮件；未修改 Cloudflare / Resend / LXI 等生产设置。
- **上线前人工前置条件**（非本轮阻塞）：
  1. 部署时由既有发布流程执行迁移 006（`LATEST_VERSION=6`；若线上库版本高于 6 将拒绝启动，属既有保护）。
  2. 生产环境需配置 Resend（`RESEND_API_KEY`、`RESEND_FROM_EMAIL`，可选 `RESEND_API_BASE_URL`）及 `IP_SALT`、`FORM_SECRET`；未配置时注册/找回接口返回明确 503 `email_not_configured`/`not_configured` 相关错误。
  3. 若前端与 API 跨站部署，需保持 `USER_COOKIE_SECURE=true`、`USER_COOKIE_SAMESITE=None` 并确保 HTTPS；同时注意 Safari ITP 等第三方 Cookie 限制，建议生产以同站反向代理暴露 `/api`（既管理员 Cookie 同样适用）。
  4. 用户体系限流默认值可通过 `USER_*` 环境变量按生产流量调整；多实例部署时 SQLite 限流/配额为共享文件级，需沿用现有单写库部署模型。
  5. 既有管理员 `/api/admin/users` 语义未做扩展（保持原管理员功能不变）；若后续需要管理员查看注册用户，应作为独立的、经授权的新需求实现。

---

## 8. 最终 Git 状态与变更文件清单

- 分支 / HEAD：`feature/ux-completion` / `e5bd4fcb31cd4a99ad0e2347f1bde0c4da07ca7f`（未 commit、未 push）。
- **staged：0**；**modified：15**；**untracked：53**（其中既有未跟踪 36 项 + 本轮新增 17 项含本报告）。
- 既有 BATCH B 修改保留：`src/api/admin.ts`、`src/api/admin.test.ts`（及既有 `backend/src/routes/*` 等历史修改均未回退）。
- 既有审计报告（`docs/NEXORA_*.md`）与 `.workbuddy/` 未修改、未删除。
- `dist/` 与 `backend/data/` 属 `.gitignore` 忽略，未进入版本状态。

**修改文件（15）**
1. `backend/src/app.js`
2. `backend/src/config/index.js`
3. `backend/src/database/index.js`
4. `backend/src/repositories/feedback.js`
5. `backend/test/driver-contract.test.js`
6. `backend/test/schema-username-unique.test.js`
7. `src/App.tsx`
8. `src/api/admin.ts`（既有 BATCH B）
9. `src/api/admin.test.ts`（既有 BATCH B）
10. `src/components/Footer.tsx`
11. `src/components/Navbar.tsx`
12. `src/components/home/Hero.tsx`
13. `src/components/home/SupportCTA.tsx`
14. `src/pages/Support.tsx`
15. `src/pages/Ticket.tsx`

**本轮新增文件（17）**
1. `backend/src/database/migrations/006_user_accounts.sql`
2. `backend/src/middleware/userSession.js`
3. `backend/src/repositories/userEmailCodes.js`
4. `backend/src/repositories/userSessions.js`
5. `backend/src/repositories/users.js`
6. `backend/src/routes/user.js`
7. `backend/src/routes/userAuth.js`
8. `backend/src/services/userAuth.js`
9. `backend/src/services/userTickets.js`
10. `backend/test/user-accounts.test.js`
11. `backend/test/user-migration-upgrade.test.js`
12. `src/api/account.ts`
13. `src/api/account.test.ts`
14. `src/context/AccountContext.tsx`
15. `src/components/account/AccountGuard.tsx`
16. `src/components/account/AuthShell.tsx`
17. `src/pages/account/`（`Login.tsx`、`Register.tsx`、`VerifyEmail.tsx`、`ForgotPassword.tsx`、`ResetPassword.tsx`、`AccountDashboard.tsx`、`AccountTickets.tsx`、`AccountNewTicket.tsx`、`AccountTicketDetail.tsx`、`account-flow.test.tsx`）
   注：以上 17 项对应 `git status` 中的 16 条未跟踪实现条目（目录按条目计）+ 本报告 `docs/NEXORA_REGISTERED_USER_IMPLEMENTATION_REPORT.md`；因此最终未跟踪条目数为 36 + 17 = 53。

---

## 9. 受保护数据与生产环境确认

- **`backend/data/dev.db` 未被修改**：
  - SHA-256：`c718871d2305cc9acc34334f45860a7b1ec247c7e839ef63337f84c1433845a3`（与实现前一致）
  - 大小：212992 字节
  - mtime：`2026-12-14 09:23:22 +0800`（未变化）
- **`.workbuddy/` 未被修改**：目录内无本次时间窗口内的文件变更。
- **未发生生产部署、生产迁移、生产邮件发送、远程推送或提交**；所有测试仅使用隔离临时数据库与本地 stub 邮件/网络。
- 未修改 Cloudflare、Resend、LXI 或任何生产环境配置。
