# NEXORA — 最终实现审查与 Git 交接

日期：2026-12-16
分支：`feature/ux-completion`（HEAD `e5bd4fcb31cd4a99ad0e2347f1bde0c4da07ca7f`）
范围：普通注册用户系统的最终代码审查、必要修复与提交清单整理。未提交、未推送、未部署。

## 结论

**READY TO COMMIT（可提交）** — 未发现遗留的安全或功能阻断问题。

- 审查覆盖：Migration 006、注册、邮箱验证码、登录、会话与 CSRF、密码重置、用户工单归属、管理员隔离、前后端接口契约。
- 本次仅修复 1 个真实功能缺陷（见下），并补充 1 个对应前端测试；其余未改动。
- 建议提交的注册用户系统源码/测试共 **39 个文件**（13 个既有文件修改 + 26 个新文件）。
- BATCH B 遗留的 2 个修改（`src/api/admin.ts`、`src/api/admin.test.ts`）保留未动，需你确认单独处理（建议单独提交或并入，见下）。
- 旧审计报告全部排除；`.workbuddy/`、`backend/data/dev.db`、`dist/` 未触碰。

## 审查发现与修复

### 已修复：新标签页 / 重启后已登录但写操作 403

`nexora_user` 会话 Cookie 带 `Max-Age`（12h），跨标签页与浏览器重启后仍有效；但 CSRF 令牌只存在 `sessionStorage`（标签页级）。新标签页打开站点时 `GET /api/auth/me` 会恢复登录态，却没有 CSRF 令牌，导致登出、改资料、提交/回复工单全部返回 403 `csrf_failed`，刷新也无法恢复。

最小修复（`src/api/account.ts`）：

- 令牌写入时同时镜像到 `sessionStorage` 与 `localStorage`，读取优先 `sessionStorage` 再回退 `localStorage`；
- 登出/清理时同时移除两处，不改变服务端 CSRF 校验强度与令牌命名空间（仍与 `nexora.admin.csrf` 隔离）。
- 新增测试：`src/api/account.test.ts`「recovers the CSRF token from localStorage in a new tab」。

### 逐项核对结论（未发现需修改的问题）

- **Migration 006**：仅新增表/列与索引，未改写 001–005；`users.email` 规范化为小写并加 `COLLATE NOCASE` 唯一索引；验证码表 `user_email_codes` 与访客 `email_verification_codes` 分离（purpose `register|reset`，每邮箱每用途仅一个活码）；`user_email_send_log` 独立配额台账；`feedback.user_id`/`claimed_at` 可空，历史访客工单保持 `NULL` 且凭据查询不变。
- **注册 / 验证**：scrypt 哈希；验证码仅存带域隔离的哈希；6 位码、TTL、5 次尝试后作废、重发冷却与每日配额（未知/不可投递地址同样占用额度并返回通用成功）；未验证账号登录被拒绝。
- **登录 / 会话**：失败统一 401 `invalid_credentials`，未知账号走 decoy scrypt；登录成功重新生成随机会话 ID（主键为令牌 SHA-256），设 `HttpOnly`、`Path=/api`、`SameSite` 与 `Secure` 随生产配置；空闲过期 + 绝对上限均在 SQL 校验；登出撤销当前会话并清 Cookie；重置密码在事务内消费重置码、更新哈希并撤销该用户全部会话。
- **CSRF / Origin**：用户写操作（`PATCH /api/user/profile`、`POST /api/user/*`、`POST /api/auth/logout`）均校验 `X-CSRF-Token` 对会话 `csrf_hash`，存在 `Origin` 时校验白名单；用户 Cookie（`nexora_user`，`Path=/api`）与管理员（`nexora_admin`，`Path=/api/admin`）互不读取。
- **工单归属 / IDOR**：列表与详情/回复查询均在 SQL 内写死 `f.user_id = ?`，非拥有者一律 404 `not_found`；登录态建单的联系邮箱由服务端取账号邮箱覆盖客户端值；访客建单/查询、管理员接口回归未受影响。
- **前后端契约**：`src/api/account.ts` 的路径、状态码、成功/失败结构与后端逐项一致；前端类型（`TicketDetail`、`TicketStatusEvent`、`AccountTicketDetail` 的 `history/thread`）与后端响应字段一致；写操作与读操作的 Content-Type、`credentials: "include"`、`X-CSRF-Token` 行为正确；`/api/auth` 访客邮件路由与新增用户认证路由无路径冲突。
- **非阻断观察**：`POST /api/auth/verify-email` 对已验证邮箱返回 400 `code_already_used`（提示已认证）；与 `POST /api/auth/register` 的 409 `email_taken` 属同等公开信息，不构成新增枚举面，本轮不改。

## 验证结果

| 检查 | 结果 |
| --- | --- |
| 后端完整套件（此前运行，`node --test test/*.test.js`，含 13 项新增） | 416 / 416 通过（本轮无后端改动，未重复执行全量） |
| 前端定向测试（修复后） | 22 / 22 通过（`src/api/account.test.ts` 11 + `src/pages/account/account-flow.test.tsx` 11） |
| 前端完整套件 | 修复前 82 / 82 通过；新增 1 项后当前预期为 83 项，仅定向运行 |
| `npx tsc -b --noEmit` | 通过 |
| `npm run build` | 通过（Vite 1628 modules，构建产物输出至已忽略的 `dist/`） |

## 提交文件清单

当前状态：staged=0，modified=15，untracked=53 个条目（展开为 63 个文件，其中 3 个新建目录此前被折叠）。

### A. 建议提交 — 注册用户系统源码与测试（39 个）

**修改（13）**

- 后端：`backend/src/app.js`、`backend/src/config/index.js`、`backend/src/database/index.js`、`backend/src/repositories/feedback.js`
- 后端测试（迁移版本号 5→6 同步）：`backend/test/driver-contract.test.js`、`backend/test/schema-username-unique.test.js`
- 前端：`src/App.tsx`、`src/components/Navbar.tsx`、`src/components/Footer.tsx`、`src/components/home/Hero.tsx`、`src/components/home/SupportCTA.tsx`、`src/pages/Support.tsx`、`src/pages/Ticket.tsx`

**新增后端（11）**

- `backend/src/database/migrations/006_user_accounts.sql`
- `backend/src/middleware/userSession.js`
- `backend/src/repositories/users.js`、`userSessions.js`、`userEmailCodes.js`
- `backend/src/services/userAuth.js`、`userTickets.js`
- `backend/src/routes/userAuth.js`、`user.js`
- `backend/test/user-accounts.test.js`、`user-migration-upgrade.test.js`

**新增前端（15）**

- `src/api/account.ts`、`src/api/account.test.ts`
- `src/context/AccountContext.tsx`
- `src/components/account/AccountGuard.tsx`、`AuthShell.tsx`
- `src/pages/account/Login.tsx`、`Register.tsx`、`VerifyEmail.tsx`、`ForgotPassword.tsx`、`ResetPassword.tsx`、`AccountDashboard.tsx`、`AccountTickets.tsx`、`AccountNewTicket.tsx`、`AccountTicketDetail.tsx`、`account-flow.test.tsx`

### B. BATCH B 遗留修改（2 个，需你确认提交方式）

- `src/api/admin.ts`（`adminMe` 改为 `/api/admin/console/me`）
- `src/api/admin.test.ts`（对应测试）

这两处不属于本轮注册用户系统，属此前 BATCH B 遗留、已随完整套件验证通过。建议：**单独一个提交**（保持注册用户功能提交干净），或经你确认后与本轮一起提交；不要丢弃。

### C. 建议排除（不进入本次提交）

- **文档/报告（37 个未跟踪 + 本文档）**：`docs/` 下 35 个既有审计与阶段报告、`docs/NEXORA_REGISTERED_USER_PHASE0_AUDIT.md`、`docs/NEXORA_REGISTERED_USER_IMPLEMENTATION_REPORT.md`，以及本文件 `docs/NEXORA_FINAL_IMPLEMENTATION_HANDOFF.md`。均为审计/交付记录，建议保留本地归档，不混入功能提交（如团队需要文档入库，请单独提交）。
- `.workbuddy/`：未修改，禁止提交。
- `backend/data/dev.db`：未修改，禁止提交。
- `dist/`：构建产物，已被忽略，禁止提交。

## 保护项确认

- 分支保持 `feature/ux-completion`，未改 `master`；未 commit、merge、push。
- `backend/data/dev.db` 未变化：SHA-256 `c718871d2305cc9acc34334f45860a7b1ec247c7e839ef63337f84c1433845a3`，212992 字节，mtime `2026-12-14 09:23:22 +0800`。
- `.workbuddy/` 未修改；未读取或输出密钥；未访问生产环境；未执行生产迁移、未发送真实邮件、未部署。

## 生产交付仍需人工完成

1. 部署前备份数据库，再执行迁移 006（首次启动自动迁移，或按既有发布流程预迁移）；确认旧访客工单与管理员会话不受影响。
2. 生产环境变量核对：`ALLOWED_ORIGINS`/`PUBLIC_ORIGIN`（含用户 Cookie 与 CSRF Origin 校验）、`USER_COOKIE_SECURE=true`、`USER_COOKIE_SAMESITE=None`（跨站部署时）、`USER_SESSION_TTL_SECONDS`/`USER_SESSION_MAX_TTL_SECONDS`、验证码 TTL/尝试次数/冷却/日配额/IP 限流、`IP_SALT`/`FORM_SECRET`、Resend 配置。
3. 上线后冒烟：注册→收码验证→登录→刷新保持登录→新标签页仍可写操作→提交/查看/回复工单→跨账号访问他人工单应为 404→登出→忘记/重置密码后旧会话失效、旧密码不可用；同时确认访客工单与管理员控制台正常。
