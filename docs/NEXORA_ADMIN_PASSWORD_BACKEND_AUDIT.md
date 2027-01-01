# NEXORA — G1 管理员密码登录后端只读审计

- 审计时间：2026-12-15 11:10–11:20（UTC+8）
- 基线：分支 `feature/ux-completion`，HEAD `ba1da1e28cbfa408c43afac34cb5ca19b9d9c2cf`；Migration 005 = `c510800`，G3 = `ba1da1e`
- 依据：`docs/NEXORA_G3_PRECOMMIT_AUDIT.md`、`docs/NEXORA_POST_005_WORKTREE_AUDIT.md` 的 G1 段落
- 方式：**只读**。未修改任何项目源文件，未暂存/提交/推送，未执行迁移，未访问生产。
- 数据库：`backend/data/dev.db` 指纹在审计前后均为 `c718871d2305cc9acc34334f45860a7b1ec247c7e839ef63337f84c1433845a3`；测试全部使用各自 `mkdtemp` 创建的独立临时 SQLite 文件。隔离验证临时目录已清除。

## 0. 结论：**PARTIAL**

- **后端本身可独立提交**：8 个后端源文件/测试 + `docs/DEPLOYMENT_P4.md` 的 16 行密码登录文档构成干净边界；隔离基线（HEAD + 仅 G1 后端文件）下 39/39 测试通过，无新增迁移、无新增环境变量。
- **完整 G1（含前端）不可按整文件提交**：`src/api/admin.ts`、`src/pages/admin/AdminLogin.tsx`、`src/pages/admin/AdminLogin.test.tsx` 均为 G1/G2/G7（以及 G3 链接）混合文件；`README.md` 的测试计数 hunk 依赖其他分组。
- **一处中等安全偏差**：未知地址使用 decoy scrypt，但“白名单账号未设置密码（`random$...` 占位）”路径立即返回，响应时间明显更短，与代码注释声称的“cost indistinguishable”不符，构成可测量的时序侧信道（详见 R1）。
- 因此：后端独立提交 = READY；含前端的完整 G1 = PARTIAL。升级为 READY 的前置条件是处理 R1，并把前端 G1 hunk 与 G2/G7 拆开。

---

## 1. 后端文件清单

### 1.1 建议属于 G1 独立提交的文件

| # | 文件 | 状态 | 作用 |
|---|---|---|---|
| 1 | `backend/src/routes/adminAuth.js` | M | 新增 `POST /api/admin/auth/password`；复用 `loginIpLimit` / `loginUserLimit` / `requireEmail`；新增 `requirePassword`（仅非空与 ≤200 长度，不应用字符规则以免泄露策略）；成功后写 cookie、重置失败计数 |
| 2 | `backend/src/services/adminAuth.js` | M | 新增 `loginWithPassword()`、`decoyHash()`、`hashPassword`/`verifyPassword` 导入；失败统一 `401 invalid_credentials`；成功复用 `createSession()` 并写 `admin_password_login` 审计 |
| 3 | `backend/src/utils/password.js` | 新增 | scrypt 存储格式 `scrypt$N$r$p$salt$key`；默认 N=16384/r=8/p=1/16 B salt/64 B key；读取参数设上限（N≤2²⁰、r≤32、p≤16、salt≤64 B、key≤128 B）；`timingSafeEqual`；不 trim / 不改写 / 不回显 |
| 4 | `backend/scripts/set-admin-password.js` | 新增 | CLI `npm run admin:password -- <email>`；密码仅来自 `NEXORA_ADMIN_PASSWORD` 或隐藏交互输入，绝不从 argv 读取；校验字符/长度；已存在账号改哈希，不存在则创建白名单行；写审计 |
| 5 | `backend/package.json` | M | 仅新增 `"admin:password": "node scripts/set-admin-password.js"` 一行 |
| 6 | `backend/test/password-hash.test.js` | 新增 | 哈希格式、参数、唯一 salt、空白/大小写敏感、200 字符上限、畸形哈希 fail-closed |
| 7 | `backend/test/admin-password-login.test.js` | 新增 | 路由级：成功会话/CSRF/cookie、大小写不敏感、错误密码/未知地址/禁用/未设密码统一 401、重复密码不 trim、审计不含密码、不发邮件 |
| 8 | `backend/test/admin-password-throttle.test.js` | 新增 | 同 IP 连续密码失败触发 429；同一计数器也作用于验证码路由 |
| 9 | `docs/DEPLOYMENT_P4.md` | M | 剩余 16 行密码登录部署说明（005 已提交的 7 处版本口径不在此 hunk） |

### 1.2 可从 G1 提交中排除的文件

| 文件 | 实际归属 | 原因 |
|---|---|---|
| `backend/src/utils/validation.js` | G2 | 仅把邮箱服务商不支持提示由中文改为英文 |
| `backend/test/email-verification.test.js` | G2 | 对应断言文案英文化 |
| `backend/src/database/**` | 无改动 | G1 不新增迁移；`password_hash`、`admin_sessions`、`csrf_hash`、`revoked_at` 均在 HEAD 的 002/004 迁移中已存在 |
| `README.md` | 混合 | 密码登录段落属 G1，但测试计数 hunk（267→398 / 33→57）依赖全部分组，需 hunk 级拆分或并入最终提交 |

---

## 2. 认证流程

1. **路由层**：`POST /api/admin/auth/password` 依次经过 `loginIpLimit`（默认 8 次/15 分钟/IP）、`loginUserLimit`（默认 10 次/小时/账号）、`requireEmail`（规范化大小写）、`requirePassword`（string、1–200 字符）。
2. **身份与密码校验**：`loginWithPassword()` 按邮箱查 `administrators`（`COLLATE NOCASE`）；未知地址对进程级 decoy scrypt 哈希计算；已知地址对 `password_hash` 计算。`verifyPassword()` 解析参数、拒绝非 scrypt 格式（`random$...` 占位必然失败），`timingSafeEqual` 比较。
3. **资格条件**：账号存在 + `disabled=0` + 哈希为可用 scrypt 且密码匹配。**不检查 `email_verified_at`**（见 §4）。
4. **失败**：一律 `AppError("invalid_credentials", 401)`，响应体 `error`/`message` 对未知地址、禁用、未设密码、错误密码完全相同，且不下发 cookie。
5. **成功**：复用 `createSession()`：32 B 随机 token（仅存 SHA-256）、24 B CSRF token（仅存 SHA-256）、12 h idle TTL / 7 d 绝对上限；`Set-Cookie` 为 `nexora_admin=<token>; HttpOnly; Path=/api/admin; SameSite=<config>; Max-Age=<ttl>[; Secure]`；响应返回 `admin`、`csrfToken`、`expiresInSeconds`。
6. **会话验证/注销**：`GET /me` 走 `requireAdminSession`（cookie 优先，遗留 `ADMIN_TOKEN` bearer 为应急通道）；`POST /logout` 需 `requireAdminCsrf` + Origin 检查，软撤销 session 并清 cookie。`findValidSession()` 在 SQL 中同时检查 `revoked_at`、`expires_at`、`max_expires_at` 和账号 `disabled`。
7. **邮箱验证码登录**：`/send-code`、`/verify-code` 的路由、限流键、验证码域 `admin-login`、代码消费逻辑均未改动；测试确认验证码登录、单次使用、CSRF、Origin、注销与风控仍通过。

---

## 3. 安全检查结果

| 检查项 | 结果 | 说明 |
|---|---|---|
| 管理员身份验证不可绕过 | ✅ | 密码仅能来自管理员白名单 `administrators`；无普通用户账户表参与；`emailProofToken` 不能开启 admin session（`admin-auth.test.js` 显式断言） |
| 不影响邮箱验证码登录 | ✅ | 两条路由共享限流实例但代码路径独立；密码路由不发邮件；验证码路由原有 11 项测试全通过 |
| 不复用普通用户认证 | ✅ | 未引用 `services/emailVerification.js` / visitor proof；未新增 `users` / `user_sessions` 代码；G1 无迁移 |
| 错误响应不泄露账户存在 | ✅（响应体层面） | 四类失败同为 `401 invalid_credentials`，无 cookie、无字段差异；审计仅记 `method=password` 与 `role`，无密码/长度/前缀 |
| 错误响应时序不泄露 | ⚠️ | 见 R1：`random$...` 占位账号路径无 scrypt 计算，耗时显著低于未知地址/错误密码路径 |
| 限流 | ✅ | IP 与账号两个计数器与验证码流程共用，切换登录方式不能叠加配额；成功登录后 `reset()` 清零；失败 429 带 `Retry-After` 与 `retryAfterSeconds` |
| 密码哈希强度 | ✅ | scrypt N=16384/r=8/p=1、16 B 随机 salt；参数随哈希存储便于升级；读取参数设硬上限防止恶意记录造成资源耗尽；比较使用 `timingSafeEqual` |
| 密码传入处理 | ✅ | 不 trim、不转小写、不记录；CLI 与路由均限制 200 字符上限；CLI 校验 10–200 可打印 ASCII |
| CSRF / Cookie | ✅ | 写操作需 `X-CSRF-Token` + 允许 Origin；cookie `HttpOnly`、`Path=/api/admin`、`SameSite`（生产 None + Secure）；`requireJsonBody` 拒绝表单 POST |
| CORS | ✅ | 仅白名单 Origin 允许携带凭据；无 Origin 的非浏览器请求按原设计放行；`X-CSRF-Token` 在 allowedHeaders |
| 权限中间件 | ✅ | `/api/admin/console/*` 仍由 `requireAdminSession` + `requireAdminCsrf` + 角色检查保护；密码登录并未授予更广权限 |
| 数据库变更/迁移依赖 | ✅ | 无新增迁移、无 schema 变更；依赖的 `credentials.js` / `LIMITS.password` 已在 HEAD 提交 |
| 敏感信息落库 | ✅（审计字段） | 密码明文不落库/不打印；CLI 审计 `detail` 含完整 email（未 mask），见 R4 |

---

## 4. 管理员邮箱验证状态与密码登录资格

- 资格条件明确为：**白名单行存在 + `disabled=0` + `password_hash` 是可验证的 scrypt 哈希 + 密码正确**；与 `email_verified_at` 无关。
- 播种 owner 时写入 `email_verified_at = datetime('now')` 与 `random$...` 占位；CLI 新建账号走 `insertAdminByEmail()`，**不写** `email_verified_at`，因此可能存在“可用密码登录但邮箱未验证”的账号。
- 这是设计选择：设置密码需要已在目标机器上执行 CLI（带外操作），不依赖邮件证明。但它与“验证码登录会 markEmailVerified”语义不同，应在文档/UI 中明示，不能描述为普通用户注册登录。

---

## 5. 测试结果

| 场景 | 命令/环境 | 结果 |
|---|---|---|
| 主工作区（全改动共存） | `cd backend && node --test test/password-hash.test.js test/admin-password-login.test.js test/admin-password-throttle.test.js test/admin-auth.test.js` | **39 / 39 通过**，每个文件使用独立 `mkdtemp` 数据库 |
| 隔离基线（HEAD + 仅 8 个 G1 后端文件） | 临时目录导出 HEAD，仅复制 G1 后端文件；用临时解析器将包请求指向原 `backend/node_modules`；同样 4 个测试文件 | **39 / 39 通过**；隔离目录已删除 |
| TypeScript | `npx tsc -b --noEmit`（主工作区） | 0 错误 |
| 数据库 | 审计前后 `sha256sum backend/data/dev.db` | `c718871d…3845a3` 不变；测试未使用该文件 |
| 迁移 | 未执行任何迁移 | 隔离测试仅在临时库上应用 HEAD 已有的 001–005 |
| 邮件 | 密码路由测试断言 `sent.length === 0` | 通过；验证码测试使用 stub Resend，无真实邮件 |

> 隔离验证使用临时模块解析器纯属测试环境依赖解析需要（依赖安装在主仓库 `backend/node_modules`），未修改任何项目配置或源文件。

---

## 6. 已知风险

- **R1（中）时序侧信道**：`admin-password-login.test.js` 实测“未设密码账号”响应约 5.5 ms，错误密码约 79 ms，未知地址约 170 ms。`loginWithPassword()` 中 `admin?.password_hash || (await decoyHash())` 对 `random$...` 占位直接走 `verifyPassword()` 的 fail-fast 分支，未与 decoy 计算。代码注释声称三路径成本一致，实际不一致。建议改为 `const stored = admin && hasUsablePasswordHash(admin.password_hash) ? admin.password_hash : await decoyHash();`，并增加时序/行为断言。
- **R2（设计取舍）**：密码为单一较弱因子，无 MFA、无过期与轮换策略；部署文档已说明可把哈希改回 `random$<64 hex>` 关闭该通道，但这是手工 DB 操作，需运维规范。
- **R3（文档措辞）**：`DEPLOYMENT_P4.md` 示例 `NEXORA_ADMIN_PASSWORD='<强密码>' npm run admin:password ...` 会把密码写入 shell 历史；“密码不要写进 shell 历史以外的任何文件”表述易被误读。建议优先交互输入，或明确 shell 历史清理要求。
- **R4（低）**：CLI 审计 `admin_password_created/reset` 的 `detail.email` 是完整地址，而验证码流程用 `maskEmail()`。若审计日志可被广泛读取，建议统一掩码。
- **R5（提交边界）**：三个前端文件与 G2/G7/G3 混合，按整文件提交会带入未授权改动；`README.md` 测试计数 hunk 同样跨域。
- **R6（既有，非 G1 引入）**：生产 cookie `SameSite=None; Secure` 在 Safari/iOS 存在第三方 cookie 限制，本审计未改变该架构。

---

## 7. 与前端共享文件的依赖

| 文件 | G1 hunk | 混入的其他分组 | 整文件提交判定 |
|---|---|---|---|
| `src/api/admin.ts` | `invalid_credentials` 错误码与文案、`adminPasswordLogin()` | G2：全部中文文案英文化；G7：`username_taken`/`username_invalid`、`AdminAccount.username`、`adminAddAdmin` 的 username 字段；另有 404 守卫改动 | ❌ 需 hunk 拆分 |
| `src/pages/admin/AdminLogin.tsx` | 页签、密码表单、显隐、失败处理、`finish()` 复用 | G2：标题/按钮/提示英文化；G3：`Back to the website` / Support Center 链接 | ❌ 需 hunk 拆分 |
| `src/pages/admin/AdminLogin.test.tsx` | 3 个密码登录用例与 mock | G2：标签/按钮文案由中文改英文 | ❌ 需 hunk 拆分 |
| `src/api/admin.test.ts` | 无 | 仅 404 守卫用例 | ❌ 不属 G1 |
| `README.md` | “Password sign-in (optional, per account)”段落 | 测试计数 267→398 / 33→57 依赖 G1–G7 全部测试 | ⚠️ 仅 hunk 可选 |
| `backend/src/utils/validation.js`、`backend/test/email-verification.test.js` | 无 | 纯 G2 英文化 | ❌ 明确排除 |

后端不依赖上述任何前端文件；前端 `adminPasswordLogin()` 只是对 `/api/admin/auth/password` 的薄封装，后端可先行独立提交。

---

## 8. 推荐提交边界

**方案 A（推荐）：后端独立提交**
- 纳入：§1.1 的 9 项（8 个后端源文件/测试 + `docs/DEPLOYMENT_P4.md` 16 行文档）。
- 可选：`README.md` 仅暂存密码登录段落 hunk；排除测试计数 hunk。
- 排除：§1.2 全部文件、三个前端共享文件、其余报告文档。
- 不涉及迁移、环境变量、生产配置；前端 G1 hunk 留待 G2/G7 提交时按 hunk 拆分处理。

**方案 B（不推荐）：G1 端到端一次提交**
- 必须对三个前端文件做 hunk 级精确暂存，并明确其 G2/G3 文案归属；否则会越界提交。

---

## 9. 最终判定

- **后端独立提交边界：READY**（在 R1 被接受为已知风险或先行修复的前提下）。
- **完整 G1 功能提交：PARTIAL**（前端共享文件未拆分；R1 时序偏差尚存）。
- 未发现功能缺失导致密码登录不可用，未发现普通用户认证复用，未发现邮箱验证码登录被破坏。

检查结束。未修改项目文件、未暂存/提交/推送、未推送/合并/部署、未执行迁移、未访问生产环境。等待下一步授权。
