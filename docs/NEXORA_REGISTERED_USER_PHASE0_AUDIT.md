# Nexora — 注册用户账号体系
## Phase 0：只读架构审计与实施计划

> 审计时间：2026-12-14
> 审计方式：只读。未修改源码、未创建/执行迁移、未触碰生产库、未改生产环境变量、未发邮件、未 commit/push/merge/deploy。
> 唯一的文件产物是本报告。文中「已核实」= 读了源码/迁移/实测；「建议」= 尚未存在的设计。

---

## 1. 仓库与分支状态

### 1.1 已核实

| 项目 | 实际值 |
|---|---|
| 当前分支 | `feature/ux-completion` |
| HEAD | `4cbfea1 docs: align production deployment configuration` |
| `origin/master` | `bf2a2a3 Merge pull request #1 from wu-asia/feature/feedback-support-system` |
| 本地 `master` | `37661e5`（陈旧，未 ff） |
| 分支 vs master | 落后 1、领先 0；`origin/master` 的 tree 与 HEAD tree **完全相同** |
| 工作区 | **71 项未提交**：38 个修改 + 33 个新增；tracked 部分 `+1094 / −367` |
| 测试基线 | 后端 **398/398**、前端 **57/57**、`tsc` 0 错误；默认与 `VITE_API_BASE_URL=https://alexmike.lxi.be` 构建均成功（`dist/` 已复原默认） |
| 本地库 | `backend/data/dev.db`，`PRAGMA user_version = 5`，13 张业务表 |
| 依赖 | backend 仅 `cors` / `dotenv` / `express`（+ 可选 `better-sqlite3`）；无 `argon2`、无 `bcrypt`、无 ORM |

运行环境事实（来自既有部署审计，非本轮实测）：生产跑在 LXI 上，`better-sqlite3` 原生模块常不可用，因此存在 `driver/builtin.js`（`node:sqlite`）回退路径。

### 1.2 与本阶段的关系

- 工作区里那 71 项属于上一个批次（英文化、凭证规则、用户名唯一、管理员密码登录），**与用户账号体系无关**，Phase 0 没有改动它们。
- 本报告新增 1 个文件（本报告），不计入源码。

---

## 2. 现有账号与认证架构

### 2.1 已核实：管理员（独立、可复用为范式）

| 能力 | 实现位置 | 要点 |
|---|---|---|
| 身份表 | `administrators` | `username UNIQUE` + `idx_admin_username_nocase`、`password_hash NOT NULL`（scrypt 或 `random$` 占位）、`email UNIQUE NOCASE`、`role IN ('admin','owner')`、`disabled` |
| 登录方式 1 | `POST /api/admin/auth/send-code` + `/verify-code` | 6 位码，独立表 `admin_login_codes`，哈希域 `sha256(ipSalt:admin-login:email:code)` |
| 登录方式 2 | `POST /api/admin/auth/password` | 本轮新增；`loginWithPassword()`，未知地址走诱饵哈希；四种失败统一 `401 invalid_credentials` |
| 会话 | `admin_sessions` | 主键 = 会话 token 的 SHA-256；`expires_at`（闲置 12h）+ `max_expires_at`（绝对 7d）；`csrf_hash`；`revoked_at` |
| Cookie | `middleware/adminSession.js` | `HttpOnly; Path=/api/admin; SameSite=None(prod)/Lax(dev); Max-Age=43200`，生产加 `Secure`，host-only 无 Domain |
| CSRF | `requireAdminCsrf` | 校验 `X-CSRF-Token` 对 `csrf_hash` + `Origin` ∈ `allowedOrigins ∪ BUILTIN_ORIGINS ∪ publicOrigin` |
| 角色 | `middleware/adminRoles.js` / `requireAdmin` | `requireOwner` 保护管理员增删与邮件策略 |
| 审计 | `admin_audit_log` | `admin_id` FK → `administrators`、`action`、`target_type/id`、`detail` JSON（不含密钥） |
| 限流 | `middleware/rateLimit.js` | SQLite 固定窗口，表 `rate_limits(key, count, window_end)`，惰性清扫；管理员登录 8 次/15min/IP + 10 次/h/账号 |

**结论**：管理员链路健全，且已经是「session 表 + 哈希 token + CSRF + 审计」的完整范式。用户体系应**复制范式、隔离表与 Cookie 路径**，而不是复用 `administrators` / `admin_sessions`。

### 2.2 已核实：访客（当前"无账号"模型）

| 能力 | 实现 | 要点 |
|---|---|---|
| 建单 | `POST /api/feedback` | 需 `formToken`（HMAC 签名、含 purpose、最短 3s、最长 6h）+ `emailProofToken`；返回 `reference`（`NX-XXXXXX`）与一次性 `accessToken` |
| 查单 | `POST /api/feedback/lookup` | 必须 `reference` + `accessToken` 同时命中；格式先校验再查库，失败统一同一个错误，**不可枚举** |
| 追评 | `POST /api/feedback/reply` | 同一凭据对；`waiting/resolved/closed` 会被访客消息拉回 `open` |
| 凭据存储 | `feedback.access_token_hash` | 只存 SHA-256；明文只在创建响应里出现一次；管理员可 re-issue 轮换 |
| 归属判定 | `feedbackRepo.findForVisitor(reference, tokenHash)` | **纯凭据**，无 `user_id`、无 email 匹配 |
| 管理端用户视图 | `GET /api/admin/users` | 按 `feedback.contact_email` 分组统计——这是**伪用户**，不是账号 |

**关键结论**：访客模型是「票据凭据」，不是「身份」。加入账号体系必须新增一层身份，同时保留这条路径原样可用。

### 2.3 已核实：`feedback` 表的归属字段现状

存在：`reference`、`type`、`title`、`description`、`status`、`submitter_name`、`contact_email`、`is_anonymous`、`access_token_hash`、`token_issued_at`、`admin_unread`、`visit_count`、`ip_hash`、`user_agent`、`created_at`、`updated_at`、`closed_at`。

**不存在**：`user_id`、`owner_id`、`claimed_at`、任何指向账号的外键。`contact_email` 有普通索引 `idx_feedback_email`，**无唯一约束**。

---

## 3. 现有邮箱验证能力（可直接复用，但有硬约束）

### 3.1 已核实

| 组件 | 位置 | 行为 |
|---|---|---|
| 发码 | `services/emailVerification.sendVerificationCode({email, ipHash})` | 6 位数字；`sha256(ipSalt:email:code)`；TTL `EMAIL_CODE_TTL_SECONDS=600`；单地址单活码（partial unique index）；5 次尝试；日配额 3；冷却 300s |
| 验码 | `verifyCode({email, code})` | 事务内消费；返回 `emailProofToken`（HMAC `FORM_SECRET`，绑定 email，TTL `EMAIL_PROOF_TTL_SECONDS=900`） |
| 证明校验 | `services/emailVerification.isVerifiedEmail(token, email)` → `utils/token.verifyEmailProofToken` | 校验签名 / purpose / 年龄 / **绑定地址**；caller 绝不信任客户端布尔值 |
| 发送台账 | `email_send_log` | 每次尝试落一行（含失败），日配额按 UTC 日统计，改 IP 无效 |
| 策略 | `email_policy`（单行）+ `email_policy_overrides` | 日配额 / 冷却 / IP 上限 / 全局上限 / 暂停开关；**可在后台改，无需重启** |
| 传输 | `services/mailer.sendEmail()` | Resend；未配置时返回 `not_configured`，不抛异常 |
| 限流 | `routes/auth.js` | 发码按 IP（动态取策略）；验码按 IP |

### 3.2 已核实的硬约束（会直接影响设计）

1. `email_verification_codes.purpose` 带 `CHECK (purpose IN ('verify'))`。**注册 / 重置密码不能复用这张表**，除非重建表（SQLite 不能 ALTER CHECK）——那会动到现有访客流程的活码。
2. 该表的**单地址单活码**唯一索引只按 `email` 过滤，不区分用途。注册码与访客验证码若共用一张表，会互相作废。
3. `emailProofToken` 的 purpose 是**写死的字面量** `email-proof`，目前只有"访客验证邮箱"一种语义；直接拿来当"注册已验邮箱证明"会让语义混淆，也难以为密码重置单独设定 TTL。
4. 日配额 3 条/地址是**共用预算**：注册、找回密码、访客建单三者若都用同一策略，会互相挤占。

---

## 4. 现有工单 Schema 与归属逻辑

### 4.1 已核实表结构（摘要）

```
feedback(id, reference UNIQUE, type, title, description, status,
         submitter_name, contact_email, is_anonymous,
         access_token_hash NOT NULL, token_issued_at,
         admin_unread, visit_count, ip_hash, user_agent,
         created_at, updated_at, closed_at)

feedback_replies(id, feedback_id FK CASCADE, author_kind IN
                 ('visitor','admin','system'), admin_id FK SET NULL,
                 visibility IN ('public','internal'), body, created_at,
                 CHECK (visibility='public' OR (author_kind='admin' AND admin_id IS NOT NULL)))

feedback_events(id, feedback_id FK CASCADE, from_status, to_status,
                actor_kind, admin_id, note, created_at)
```

状态机：`new → open → waiting → resolved → closed`，`services/feedback.assertTransition()` 白名单校验；`closed` 需 `closed_at`。

### 4.2 已核实的归属判定链

- 访客：`reference + accessToken` → `findForVisitor()` → 只回 `public` 线程。
- 管理员：会话 + 角色 → `findByReference()` → 含 `internal` 备注与联系方式。
- **没有任何 SQL 以"当前用户"为条件**，因为不存在用户。

### 4.3 新增归属必须满足

- 归属列必须可空（历史工单全部为 NULL）。
- 授权判定必须落在 SQL 的 `WHERE` 里（`user_id = ?`），不能在服务层"查完再比"。
- 访客凭据路径**不得**因为存在 `user_id` 而失效；两条路径并存、互不降权。

---

## 5. 需要的数据库变更（建议，未执行）

新增迁移 `006_user_accounts.sql`，全部为**加表 + 加可空列 + 加索引**，不改既有列、不重建表、不回填数据。

### 5.1 新表

```sql
-- 用户账号
CREATE TABLE users (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  email             TEXT NOT NULL,              -- 存储原样，仅用于展示
  email_verified_at TEXT,
  password_hash     TEXT NOT NULL,              -- 复用 scrypt$N$r$p$salt$key
  display_name      TEXT,
  status            TEXT NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active', 'suspended')),
  failed_login_count INTEGER NOT NULL DEFAULT 0 CHECK (failed_login_count >= 0),
  locked_until      TEXT,                        -- 可选：撞库锁定
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at        TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at     TEXT
);
-- 唯一性由数据库保证，且大小写不敏感（与 admins 同一套做法）
CREATE UNIQUE INDEX idx_user_email_nocase ON users(email COLLATE NOCASE);
CREATE INDEX idx_user_status ON users(status);

-- 用户会话（与 admin_sessions 同构，主键是 token 的 SHA-256）
CREATE TABLE user_sessions (
  id             TEXT PRIMARY KEY,
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at     TEXT NOT NULL,
  max_expires_at TEXT NOT NULL,
  last_seen_at   TEXT NOT NULL DEFAULT (datetime('now')),
  csrf_hash      TEXT,
  revoked_at     TEXT,
  ip_hash        TEXT,
  user_agent     TEXT
);
CREATE INDEX idx_user_session_user    ON user_sessions(user_id);
CREATE INDEX idx_user_session_expires ON user_sessions(expires_at);

-- 用户邮箱码：独立于访客验证码，避免 purpose CHECK 与单活码索引互相干扰
CREATE TABLE user_email_codes (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  email          TEXT NOT NULL,
  purpose        TEXT NOT NULL CHECK (purpose IN ('register', 'reset')),
  code_hash      TEXT NOT NULL,             -- sha256(ipSalt:user-<purpose>:email:code)
  expires_at     TEXT NOT NULL,
  attempts       INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  consumed_at    TEXT,
  invalidated_at TEXT,
  ip_hash        TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
-- 同址同用途单活码；register 与 reset 互不作废
CREATE UNIQUE INDEX idx_user_code_live
  ON user_email_codes(email, purpose)
  WHERE consumed_at IS NULL AND invalidated_at IS NULL;

-- 账号安全事件（独立于 admin_audit_log，避免 admin_id 外键语义错配）
CREATE TABLE user_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  email       TEXT,
  action      TEXT NOT NULL,     -- register / login / login_failed / logout /
                                 -- password_reset / password_change / claim /
                                 -- suspend / session_revoked
  detail      TEXT,              -- 小 JSON，绝不含密码/验证码/会话 token
  ip_hash     TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_user_events_user ON user_events(user_id, id DESC);
```

### 5.2 既有表增量

```sql
ALTER TABLE feedback ADD COLUMN user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE feedback ADD COLUMN claimed_at TEXT;
CREATE INDEX idx_feedback_user ON feedback(user_id, created_at DESC);
```

- `ON DELETE SET NULL`：删账号不删工单（历史证据保留，回落到访客凭据路径）。
- 不回填：**不做** "email 相同就关联"。
- 迁移可恢复性：只加表/加列/加索引，SQLite 支持；回滚路径是 `DROP TABLE users/user_sessions/user_email_codes/user_events` + 忽略两个新列（SQLite 3.35+ 支持 `DROP COLUMN`，但本方案不强制回滚，只需"旧代码忽略新列即可继续运行"——已满足，因为旧代码全部是显式列名查询，没有 `SELECT *`）。

### 5.3 版本与顺序

- 下一个版本号 `006`；`database/index.js` 的 `MIGRATIONS` 是显式数组，需新增一项，`LATEST_VERSION` 随之变 6。
- 迁移前 precheck 建议：检查是否已存在同名表/列（幂等重跑安全），以及 `users` 表若已存在则拒绝继续，避免与手工建表冲突。
- **注意**：工作区尚未提交的 `005_username_unique.sql` 会使版本号从 4 跳到 5；`006` 必须在 `005` 之后合入，否则生产库 `user_version=4` 时两条迁移都会跑。

---

## 6. 需要的后端 API 变更（建议）

命名空间隔离：`/api/account/*`（用户）与 `/api/admin/*`（管理员）互不复用中间件。

### 6.1 注册与登录

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/account/auth/register/send-code` | body `{email}`；`purpose='register'`；**无论地址是否已注册都返回同一响应**（防枚举），已注册则后台静默不发信 |
| POST | `/api/account/auth/register` | `{email, code, password, displayName?}`；验码 → 事务内建 `users` + 消费码；邮箱唯一冲突 → `409 email_taken`；成功后**不自动登录**（或直接发会话，二选一，建议自动登录并同时下发 CSRF） |
| POST | `/api/account/auth/login` | `{email, password}`；失败统一 `401 invalid_credentials`；成功下发 Cookie + `csrfToken` |
| POST | `/api/account/auth/logout` | 需会话 + CSRF |
| GET | `/api/account/me` | 会话恢复；返回 `{id, email, displayName, emailVerifiedAt, createdAt}` |
| GET | `/api/account/sessions` | 列出本账号活跃会话（IP 哈希前缀、UA、最后活跃） |
| DELETE | `/api/account/sessions/:id` | 撤销指定会话；`DELETE /api/account/sessions` 撤销全部（保留当前） |

### 6.2 密码

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/account/auth/password/forgot` | `{email}`；**恒返回通用成功**，内部只对存在的账号发码（`purpose='reset'`），受同一日配额/冷却约束 |
| POST | `/api/account/auth/password/reset` | `{email, code, newPassword}`；消费码 → 更新 `password_hash` → **撤销该用户全部会话**（事务内）→ 写 `user_events` |
| POST | `/api/account/auth/password/change` | 需会话 + CSRF + `{currentPassword, newPassword}`；成功后撤销**其他**会话 |

### 6.3 工单（账号视角）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/account/tickets` | 仅 `WHERE user_id = ?`；分页；可按 status 过滤 |
| GET | `/api/account/tickets/:reference` | `WHERE user_id = ? AND reference = ?`；不存在 → `404`（不用 `403`，避免暴露存在性） |
| POST | `/api/account/tickets/:reference/replies` | 同上归属校验；复用现有状态机 |
| POST | `/api/account/tickets` | 已登录用户建单：会话即等价于"邮箱已验证"，可不再要求 `emailProofToken`；写入 `user_id`；仍返回 `accessToken`（保留访客后续访问能力） |
| POST | `/api/account/tickets/claim` | `{reference, accessToken}`；会话 + **凭据对**双减；成功后置 `user_id`/`claimed_at`；已被他人认领 → `409 ticket_already_claimed`（不透露归属者） |

### 6.4 管理员侧

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/admin/users` | **扩展**现有实现：从"按 contact_email 分组"改为"账号列表 + 访客邮箱合并视图"，需保持既有响应字段兼容或升版本 |
| GET | `/api/admin/users/:id` | 账号详情 + 其工单 |
| POST | `/api/admin/users/:id/suspend` | 需 `owner`；`status='suspended'` + 事务内撤销全部会话 |
| POST | `/api/admin/users/:id/unsuspend` | 需 `owner` |
| GET | `/api/admin/tickets/:reference` | 已存在，增加 `userId` 字段展示归属 |

### 6.5 复用而非新造

- 限流：直接复用 `middleware/rateLimit.js` + `rate_limits` 表，新增 key 前缀 `account:login:*`、`account:register:*`、`account:reset:*`。
- 邮件：复用 `mailer.sendEmail()` 与 `email_policy`（但需要**独立配额桶**，见 §11 风险 R3）。
- 静态文件 / CORS / body 限制 / 错误处理：全部沿用现有中间件。

---

## 7. 前端需要的页面与路由（建议）

### 7.1 新增路由（公开区，沿用 `Navbar + Footer` 外壳）

| 路径 | 页面 | 要点 |
|---|---|---|
| `/register` | 注册 | 邮箱 + 验证码 + 密码 + 可选显示名；分两步（先发码再填）；全英文 |
| `/login` | 用户登录 | 邮箱 + 密码；"Forgot password?" 链接；与 `/admin/login` **视觉区分** |
| `/forgot-password` | 找回 | 只填邮箱；恒展示通用提示 |
| `/reset-password` | 重置 | 邮箱 + 验证码 + 新密码；token 不进 URL |
| `/account` | 个人主页 | 概览：账号信息、工单统计、快捷入口 |
| `/account/tickets` | 我的工单 | 列表 + 状态筛选 + 空状态引导 |
| `/account/tickets/:reference` | 工单详情 | 复用 `components/support/TicketThread.tsx`；回复框 |
| `/account/settings` | 账号设置 | 改密码、会话列表、退出全部设备 |

### 7.2 现有页面改动

- `Navbar`：右侧加 `Sign in`；已登录显示 `Account`（下拉或直达 `/account`）。
- `Home` / `components/home/Hero.tsx`：双入口——「Create an account」+「Continue as guest → /support」。
- `Support`：顶部说明「Sign in to track all your tickets」；访客表单**保持默认可见可用**。
- `Ticket`：保持 `reference + access code` 查单不变；增加"认领到我的账号"提示（需登录）。
- `Footer`：加 `Account` 入口（与 `Admin` 并列，弱化）。
- `NotFound`、`App.tsx` 的 `*` 路由不变。

### 7.3 认证状态管理

- 新增 `src/api/account.ts`（与 `api/admin.ts` 同构：`credentials: "include"`、`X-CSRF-Token`、统一 `MESSAGES` 映射、非结构化 404 守卫）。
- 新增 `src/context/AccountContext.tsx`（或在 `App` 内做轻量 provider）：挂载时 `GET /api/account/me`，失败即视为未登录；**不做**长时间缓存，`401` 立即清空。
- CSRF token 仅存内存 + `sessionStorage`（复用 `admin.ts` 的既有做法，换独立 key `nexora.account.csrf`，避免与管理员互相清空）。

---

## 8. 安全架构（建议）

### 8.1 密码哈希：scrypt（首选）vs Argon2id

| 维度 | 现状 | 结论 |
|---|---|---|
| 已有实现 | `backend/src/utils/password.js`：scrypt N=16384, r=8, p=1, 64-byte, 16-byte salt，参数随串保存，读入有上下界，`timingSafeEqual` | **直接复用** |
| Argon2id | 需要通过原生模块（`argon2` npm 是 native addon） | 与 LXI 上 `better-sqlite3` 都可能不可用的现实冲突：多一个原生依赖 = 多一个部署阻塞点 |
| bcrypt | 同样原生依赖；且 72 字节截断 | 不选 |

**建议**：用户密码复用 scrypt，参数保持与管理员一致（便于统一审计）；在 `password.js` 预留 `needsRehash()`，将来若 LXI 支持原生模块，可在登录成功时透明升级到 Argon2id。不引入新依赖。

### 8.2 会话

- token：`crypto.randomBytes(32)` → base64url；**库中只存 SHA-256**。
- 双期限：闲置 `USER_SESSION_TTL_SECONDS`（建议 12h）+ 绝对 `USER_SESSION_MAX_TTL_SECONDS`（建议 30d，比管理员宽松）。
- 撤销：`revoked_at` 软撤销；改密 / 重置 / 封禁时**事务内**批量撤销。
- Cookie：`nexora_user`，`HttpOnly; Path=/api/account; SameSite=None(prod)/Lax(dev); Secure(prod)`。**与 `nexora_admin` 完全分离**，互不影响。

### 8.3 CSRF

- 双提交：会话创建时生成 `csrfToken`，库中存 `sha256`；写请求校验 `X-CSRF-Token` + `Origin` ∈ 允许集合。
- 中间件**独立实现**（`requireUserSession` / `requireUserCsrf`），不 import `adminSession.js`，避免管理员规则（如 Bearer 通道）泄漏到用户侧。

### 8.4 限流与枚举

| 动作 | 限制（建议值） |
|---|---|
| 注册发码 | 3 次/地址/UTC 日、60s 冷却；10 次/IP/小时 |
| 注册提交 | 5 次/IP/10min；按邮箱 3 次/小时 |
| 登录 | 8 次/IP/15min + 10 次/账号/小时（与管理员同口径） |
| 找回发码 | 3 次/地址/日（**独立桶**，不与注册共用） |
| 重置提交 | 5 次/IP/10min；单码 5 次尝试 |
| 工单读取/回复 | 沿用访客口径（30 次/10min、5×4 次/10min） |

枚举防护：
- 注册发码、找回发码 → **恒定成功响应 + 恒定耗时**（对不存在的账号也走一次等成本哈希/写码路径，或至少延迟到同一量级）。
- 登录 → 单一 `invalid_credentials`。
- 工单详情 → 归属不匹配返回 `404`，不返回 `403`。

### 8.5 工单归属与认领

- 服务端强制：`WHERE user_id = ? AND reference = ?`；未登录一律 `401`，不做"按 email 兜底"。
- 认领必须 `reference + accessToken` 双证；**禁止**按 email 自动关联历史工单。
- 认领成功后**保留** `access_token_hash`（访客链接继续可用）——这是产品要求"访客访问不受影响"的直接推论。
- 匿名工单（`is_anonymous=1`）能否认领：**待决策**（见 §11 R5）。

### 8.6 封禁与失效

- `status='suspended'` → 登录拒绝（统一 `invalid_credentials`，不暴露封禁状态）+ 事务内 `revoked_at` 全量撤销。
- 会话校验 SQL 里同时判 `status='active'`，避免"封禁后旧会话仍可用"。

---

## 9. 迁移与向后兼容策略

1. **只加不删**：4 张新表 + 2 个可空列 + 索引；既有 13 张表零改动。
2. **旧代码可继续运行**：所有查询均为显式列名，无 `SELECT *`，新列不会破坏旧读路径。
3. **访客路径不动**：`access_token_hash`、`findForVisitor()`、`/api/feedback/*` 完全不改；回归测试必须覆盖"账号体系上线后，访客建单/查单/追评仍全通"。
4. **不回填、不猜测**：不做 email → user 的批量关联；历史工单 `user_id` 一律 NULL，直到用户主动认领。
5. **迁移可重入**：全部 `IF NOT EXISTS`；`ALTER TABLE ADD COLUMN` 在 SQLite 中不可重入，需靠 `user_version` 保证只执行一次（现有 runner 已如此）。
6. **生产执行前置检查**（只读）：确认 `users`/`user_sessions`/`user_email_codes`/`user_events` 不存在、`feedback` 无 `user_id` 列；确认 `user_version=5`（即 005 已先行合入）。
7. **备份**：迁移前按既有 `sqlite3.Connection.backup()` 方案做一次一致性备份（本阶段未执行）。

---

## 10. 开发阶段与测试计划

| 阶段 | 内容 | 出口条件 |
|---|---|---|
| P1 | 迁移 006 + `users` 仓储 + 唯一性/并发测试 | 后端测试全绿；迁移在 v5 库与空库均可应用；`db:check` 通过 |
| P2 | 注册（发码/提交）、登录、会话中间件、CSRF、`/me`、登出 | 新增路由测试覆盖 200/400/401/409/429；Cookie 属性断言 |
| P3 | 找回与改密、全会话撤销 | 单次消费、过期、并发重放全部有测试 |
| P4 | 账号工单 API + 认领 + 前端 `/account/*` | 归属越权测试（A 用户读 B 工单 → 404）；访客路径回归全绿 |
| P5 | 管理端用户管理（列表/详情/封禁） | 权限测试（非 owner 403）；封禁即时失效会话 |
| P6 | 前端入口与文案、移动端、404、E2E | `tsc` 0、build 成功、手测主链路 |

测试落点（建议新增文件）：
- `backend/test/user-schema.test.js`（表/索引/约束）
- `backend/test/user-register.test.js`、`user-login.test.js`、`user-session.test.js`
- `backend/test/user-password-reset.test.js`
- `backend/test/user-ticket-ownership.test.js`（含跨账号越权）
- `backend/test/user-claim.test.js`（双证、已认领、匿名）
- `backend/test/user-admin-management.test.js`
- `backend/test/guest-regression.test.js`（账号体系上线后访客链路不变）
- 前端：`src/api/account.test.ts`、`src/pages/Register.test.tsx`、`Login.test.tsx`、`Account.test.tsx`、`AccountTicket.test.tsx`

现有测试基建可直接复用：每个后端测试文件用 `mkdtemp` + `process.env.DB_PATH` 独立库、`createApp()` 挂临时端口、Resend 端点 stub。**加入用户体系不需要新的测试框架。**

---

## 11. 风险与待决策

| 编号 | 风险 / 决策 | 影响 | 建议 |
|---|---|---|---|
| R1 | **生产 Cookie 仍 `SameSite=None` + 跨站 Pages** | 用户登录在 Safari/iOS 同样不可用（与管理员同一根因） | 与管理员一并接受或改架构 B（Pages Functions 同源代理）；**不要在用户侧单独改**，否则两套语义 |
| R2 | `email_verification_codes.purpose` CHECK 只允许 `verify` | 复用该表需重建表，会动到访客活码 | 采用独立 `user_email_codes`（本方案） |
| R3 | 邮件日配额 3 条/地址为**共享预算** | 用户注册 + 找回 + 访客建单会互相挤占 | 决策：把用户码并入同一策略（简单、可预测）还是给账号类单独配额桶（需扩 `email_policy`） |
| R4 | 注册时"邮箱已存在"的提示 | 直接提示 = 可枚举；不提示 = 用户体验差 | 建议：发码阶段恒通用；提交阶段返回"该地址已注册，请直接登录"（注册场景的枚举风险低于登录，且用户必须持有邮箱才能走到这一步） |
| R5 | 匿名工单能否认领 | 认领后是否解除匿名、是否显示提交者 | 建议：可认领，但**保持 `is_anonymous=1`**，仅建立归属，不改可见性 |
| R6 | 邮箱变更流程 | 未在需求内 | 建议 P7 单独做：新邮箱验码 → 双确认 → 事务内更新并撤销其他会话 |
| R7 | 账号删除 / 数据保留 | 涉及工单证据 | 建议：先做"停用"，删除延后；工单 `ON DELETE SET NULL` 已保证不丢数据 |
| R8 | `GET /api/admin/users` 语义变更 | 现有 AdminUsers 页面与测试依赖"按 email 分组" | 建议新增 `/api/admin/accounts` 而**不动**旧端点，前端分两个页签 |
| R9 | 迁移版本顺序 | `005` 尚未提交/合入，`006` 依赖它 | Phase 1 开始前必须先把 005 落定（当前工作区状态） |
| R10 | 无用户侧 2FA / 无登录历史邮件通知 | 账号被盗时无感知 | 建议 P6 后补"新设备登录通知"（复用 mailer） |
| R11 | 认领接口的暴力尝试 | `NX-XXXXXX` + 长 token 空间充足，但仍需限流 | 认领按 IP 与账号双限流（10 次/小时/账号） |
| R12 | scrypt 单次 ~50–100ms | 登录/注册并发下 CPU 成为瓶颈 | 建议：登录与注册各自独立限流（已列），必要时把 scrypt 参数下调一档并记录 `needsRehash` |

---

## 12. 预计新增 / 修改文件

### 后端（新增 ≈ 14，修改 ≈ 6）

新增：
- `backend/src/database/migrations/006_user_accounts.sql`
- `backend/src/repositories/users.js`、`userSessions.js`、`userEmailCodes.js`、`userEvents.js`
- `backend/src/services/userAuth.js`（注册/登录/会话/改密）、`userTickets.js`（归属查询/认领）
- `backend/src/middleware/userSession.js`（`requireUserSession` / `requireUserCsrf`）
- `backend/src/routes/accountAuth.js`、`accountTickets.js`
- `backend/src/utils/userGrant.js`（如采用签名 grant 而非 DB 行；若全用 `user_email_codes` 可省）
- `backend/test/*`（§10 所列 ≈ 8 个文件）

修改：
- `backend/src/database/index.js`（MIGRATIONS + `LATEST_VERSION`）
- `backend/src/app.js`（挂载 `/api/account`）
- `backend/src/config/index.js`（用户会话 TTL、账号限流、开关）
- `backend/src/routes/adminConsole.js`（账号管理端点，或新增独立路由文件）
- `backend/src/repositories/feedback.js`（列表/详情加 `user_id`、按用户查询）
- `backend/package.json`（如新增 `test:users` 分组脚本，非必需）

### 前端（新增 ≈ 12，修改 ≈ 7）

新增：
- `src/api/account.ts`
- `src/context/AccountContext.tsx`
- `src/pages/Register.tsx`、`Login.tsx`、`ForgotPassword.tsx`、`ResetPassword.tsx`
- `src/pages/account/Dashboard.tsx`、`Tickets.tsx`、`TicketDetail.tsx`、`Settings.tsx`
- `src/components/account/AccountGuard.tsx`、`AccountNav.tsx`
- 测试：`src/api/account.test.ts`、`src/pages/Login.test.tsx`、`Register.test.tsx`、`Account.test.tsx`

修改：
- `src/App.tsx`（新路由 + provider）
- `src/components/Navbar.tsx`、`Footer.tsx`、`home/Hero.tsx`、`home/SupportCTA.tsx`
- `src/pages/Support.tsx`、`Ticket.tsx`（认领提示）
- `src/pages/admin/AdminUsers.tsx`（如走新端点）

### 文档

- `README.md`（账号体系章节）、`docs/DEPLOYMENT_P4.md`（新环境变量表）
- Phase 1–6 各阶段报告

---

## 13. 已核实 vs 建议（一页对照）

| 项 | 状态 |
|---|---|
| 访客工单凭据模型、状态机、限流、审计 | ✅ 已存在且可用 |
| 管理员邮箱码 / 密码登录 / 会话 / CSRF | ✅ 已存在且可用 |
| 邮箱验证码基础设施（发码、验码、proof token、配额台账） | ✅ 已存在，**但 purpose 与配额为访客专用** |
| scrypt 密码哈希工具 | ✅ 本轮刚加入（`utils/password.js`） |
| `users` / `user_sessions` / 用户邮箱码 / 用户事件表 | ❌ 全部不存在（建议 §5） |
| `feedback.user_id` 归属列 | ❌ 不存在（建议 §5.2） |
| `/api/account/*` 全部端点 | ❌ 不存在（建议 §6） |
| `/register`、`/login`、`/account/*` 页面 | ❌ 不存在（建议 §7） |
| 用户邮箱码制度（register/reset 双用途） | ❌ 不存在（建议独立表） |
| 管理员账号管理（列表/封禁/强制下线） | ⚠️ 仅有"按邮箱分组的伪用户"视图 |

---

## 14. 结论与下一步

1. 现有系统把"身份"只做在管理员一侧；访客侧是**凭据**而非账号。用户体系是**纯新增层**，不需要重构既有 13 张表，也不需要改访客 API。
2. 最大的技术约束不是 `users` 表，而是**邮箱验证码表的 purpose 硬编码与共享配额**——本方案用一张独立 `user_email_codes` 绕开，代价是第二套发码/限流代码（可复用 mailer 与 rateLimit，不复制逻辑）。
3. 密码哈希沿用已落地的 scrypt，不引入原生依赖，避免在 LXI 上再造一个部署阻塞点。
4. 归属授权必须写进 SQL，且必须与"访客凭据"双轨并存；历史工单不按 email 回填。
5. 本轮**未执行任何实现动作**。Phase 1（迁移 006 + users 仓储 + 测试）等待明确授权后开始。
