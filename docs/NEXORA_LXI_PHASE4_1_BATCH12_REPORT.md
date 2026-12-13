# NEXORA — LXI Phase 4.1 / BATCH 12

## D.9-C 第三步：Git 首批提交（C1 / backend）前最终审核

| 项目 | 值 |
|---|---|
| 生成时间 | 2026-12-12 20:32 (+08:00) |
| 仓库 / 分支 | `D:\develop\Sources\nexora` / `feature/feedback-support-system`（无上游） |
| HEAD | `66ab2bc7f97550f816e6d10c63300f9e5072bfa7` |
| 索引 SHA-256 | `5a68f728f4108da618ed5c35421a5e43ce4a35ce70d7255cde7205c80a401040`（mtime 仍 `2026-12-06 09:05:54`） |
| 本批 Git 写操作 | **0**（含 `update-index`；未 add/commit/push/merge/reset/checkout/restore/rebase/stash） |
| 本批执行过的"最接近写"的动作 | `git add -n -A backend`（dry-run，**只打印不写**；已校验索引 SHA 前后相同） |

**边界确认**：未改任何源码/配置/索引/工作区；未操作 Cloudflare/LXI/DNS；未调用任何业务接口；未运行 `npm ci`/`npm test`（会动 `node_modules`）；报告中的密钥相关值一律只给长度或"是否与某处相同"，不打印明文。

---

## 0. 结论速览

1. **四个语义敏感文件全部确认采用磁盘版**，且已经找到**硬性编译证据**（不是"看起来更全"）：索引版 `cors.js` 里 `BUILTIN_ORIGINS` 没有 `export`，而 `adminSession.js:14` 是 `import { BUILTIN_ORIGINS } from "./cors.js"` → 提交索引版**启动即 `SyntaxError`**。
2. **C1 实际应为 97 个路径**，比 BATCH11 写的 95 多两个根文件：**`.gitignore`** 与 **`README.md`**。BATCH11 的 C1（95）与 C2（39）清单**都没有覆盖这两个文件**，照原清单执行它们会永久滞留工作区。本批修正为 C1 = 95 + 2 = 97、C2 = 39。其中 `README.md` **已经在暂存区**（`MM`，索引版 177 行 ≠ 磁盘版 327 行），若不显式纳入 C1，提交出去的会是**索引里那份旧版**（仍在描述 `server/` 布局）—— 这比"晚一提交"更糟，因此一并纳入 C1 并刷新为磁盘版。
3. **`git add -A backend server` 会直接失败**（`fatal: pathspec 'server' did not match any files`），因为索引里已无 `server/` 条目（`git ls-files server` = 0）、9 个删除早已在暂存区。正确命令只有 **`git add -A backend`**。
4. **`git add -n -A backend` 预演 63 个路径**（43 新增 + 20 索引落后于磁盘），索引 SHA 未被触碰。
5. **六项备份全部健在，SHA-256 与 BATCH11 记录逐一相同**；两份 patch 的 `--reverse --check` 仍 **PASS**；tar 包仍含 102 文件。未覆盖、未移动、未删除。
6. **`.env.example` 的密钥位是 config 内置的同一个占位符字符串**（生产环境会因此**拒绝启动**），且与 `backend/.env` 的真实值均不相同 —— 不是"脱敏不彻底"。
7. **测试预期精确到个位**：27 个文件、**327 个用例**（`326 pass + 1 skip + 0 fail`），skip 来自 `driver-selection.test.js:54`「better-sqlite3 bindings are unavailable」。**必须带 `--test-concurrency=2`**，默认并发 8 在 3.5 GB 可用内存下会 OOM。

---

## 第一部分：四个语义敏感文件逐项复核

### 1.1 `backend/src/utils/token.js`（索引 96 行 → 磁盘 211 行）

**结构事实**：磁盘版**前 96 行与索引版逐字相同**，diff 是 `+115 / −0` 的**纯追加**（第 98–211 行）。也就是说这一项不是"改"，是"加了一个新能力"。

| 维度 | 索引版（96 行） | 磁盘版（211 行） |
|---|---|---|
| 导出面 | `issueFormToken` / `verifyFormToken` / `hashIp` / `safeTokenEquals` | 上述 4 个 + **`issueEmailProofToken` / `verifyEmailProofToken`** |
| 签名算法 | HMAC-SHA256（`config.formSecret`），base64url | **同一** `hmac()` 函数，无第二套密钥 |
| 载荷形状 | `issuedAt.purpose.signature`（3 段） | form: 3 段；proof: **`issuedAt.email-proof.base64url(email).signature`（4 段）** |
| 过期判定 | `minSubmitSeconds` / `maxFormAgeSeconds` | proof: `emailProofTtlSeconds`（默认 900s），并要求 `elapsed ≥ 0` |
| 比较方式 | `timingSafeEqual` + 长度预检 | **同**；两条路径都先比长度再比内容 |
| 地址绑定 | 无（不涉及） | **地址在签名载荷内** + 验签后 `trim().toLowerCase()` 再比对期望地址 |

**安全边界（逐条给出结论）**

| 攻击面 | 防护 | 结论 |
|---|---|---|
| 伪造签名 | HMAC-SHA256 + `timingSafeEqual` | 无时序侧信道；密钥长度由 `secret()` 强制 ≥16 |
| 换用途重放（form token 冒充 proof token） | 3 段 vs 4 段 + `purpose !== "email-proof"` 显式拒绝 | 拒绝 |
| 同一 proof 换地址重放 | 地址在**被签名**的载荷内，验签后再做 `email_mismatch` 比对 | 拒绝 |
| 大小写绕过绑定 | 期望值与解出值**都** `toLowerCase()` 后再比 | 拒绝 |
| 未来时间戳伪造 | `elapsed < 0` → `not_yet_valid` | 拒绝（索引版 form 路径靠 `elapsed < minSubmitSeconds(3)` 间接拒绝，等效） |
| 超长 token 灌爆 | form 限 160 字符，proof 限 512 字符 | 拒绝 |
| 密钥轮换 | **无**（`FORM_SECRET` 单一，form 与 proof 共用） | 已知限制：换密钥会使所有在途 token 同时失效，属可接受权衡 |

**采用磁盘版的理由（决定性）**：`backend/src/routes/contact.js` 的磁盘版是
`import { verifyFormToken, verifyEmailProofToken, hashIp, issueFormToken } from "../utils/token.js"`
—— 索引版没有 `verifyEmailProofToken` 这个导出，**ESM 静态导入会直接抛 `SyntaxError: The requested module ... does not provide an export named 'verifyEmailProofToken'`**，进程启动失败。另有 `backend/test/contact-proof.test.js` 依赖它。

**遗留观察（不影响本次提交，记录待后续）**
- `Buffer.from(encodedEmail, "base64url")` 对非法输入在 Node 上**极少抛错**（宽松解码），因此那段 `try/catch` 基本不可达；实际防线是紧随其后的 `if (!email)` 与签名校验。不构成漏洞。
- 同一 `FORM_SECRET` 派生两类 token，靠 payload 里的字面 purpose 隔离。语义上安全，但如果未来要"只吊销 proof 不吊销 form"，需要拆密钥。

### 1.2 `backend/src/middleware/cors.js`（索引 81 行 → 磁盘 86 行）

磁盘版相对索引版只有 **4 处实质差异**：

| # | 索引版 | 磁盘版 | 性质 |
|---|---|---|---|
| 1 | `const BUILTIN_ORIGINS = [...]` | `export const BUILTIN_ORIGINS = [...]` | **必需**：`adminSession.js:14` 具名导入 |
| 2 | `allowedHeaders: ["Content-Type","Authorization","X-Requested-With"]` | 增加 `"X-CSRF-Token"` | **必需**：管理台 CSRF 头，缺它预检失败 |
| 3 | `credentials: false`（注释："never a cookie"） | `credentials: true` | **必需**：HttpOnly 会话 Cookie |
| 4 | 头注释"admin token 走 Authorization，avoid CSRF entirely" | 改为"仅对显式白名单开 credentials，另有 CSRF token + Origin 校验" | 文档同步 |

**生产 Origin 白名单（实测代码，非推测）**

```
allowList = new Set([...config.allowedOrigins, ...BUILTIN_ORIGINS])
BUILTIN_ORIGINS = [
  "https://nexora.christina.dpdns.org",   // 生产前端
  "https://nexora-lfb.pages.dev",         // Pages 主域
]
config.allowedOrigins 默认 ["http://localhost:5173"]，被 .env 覆盖为 localhost 两项
```

- 归一化：`origin.replace(/\/+$/,"").toLowerCase()`，**比较时双方都小写** → 大小写/尾斜杠不能绕过。
- **无 `Origin` 头的请求直接放行**（`if (!origin) return callback(null, true)`）→ `curl`、健康检查、服务间调用可用，这是有意的设计，不是漏洞。
- `credentials: true` **只对白名单生效**：`cors` 包的 `origin` 回调返回 `false` 时不发 `Access-Control-Allow-Origin`，浏览器自行拒绝，因此不存在"任意站点带凭据"。
- 预检：`optionsSuccessStatus: 204`、`maxAge: 86400`、方法含 `OPTIONS`、`X-CSRF-Token` 在允许头内 → 预检不再失败。
- `exposedHeaders: ["Retry-After"]` → 前端能读到 429 的退避建议。

**采用磁盘版的理由（决定性）**：`adminSession.js:14` 具名导入 `BUILTIN_ORIGINS`；索引版不是 export → **模块图直接断裂，服务起不来**。这不是"要不要选"，是"索引版根本跑不了"。附带地，`credentials:false` + Cookie 会话会让所有管理台请求在浏览器侧被拦（有 `Authorization` 也无法替代 Cookie）。

### 1.3 `backend/src/config/index.js`（索引 173 行 → 磁盘 255 行）

**读取优先级（代码事实，`config/index.js:20-25`）**

```
dotenv.config({ path: BACKEND_ROOT/.env })   // 注意：不传 override，默认 override=false
  ↓
优先级：真实进程环境变量（LXI 平台注入） > backend/.env > 代码 fallback
```

- 这是 BATCH8 已实证的行为：LXI 注入 `PORT=8000` 时 `.env` 的 `3000` 被覆盖（`listening 0.0.0.0:8000`）。
- **单次求值**：所有 `process.env` 读取都发生在模块导入时；`config` 是导出常量。→ **改 `.env` 必须重启**（`npm start` 无 `--watch`）。
- **失败即停**：`required()` 缺失即 throw；`int()` 越界即 throw；`secret()` 命中占位符在生产环境 throw、开发环境 `console.warn`；`DB_DRIVER` 非法即 throw。

**磁盘版相对索引版新增（逐项）**

| 类别 | 新增键 / 行为 | 默认值 | 若缺失的后果 |
|---|---|---|---|
| 驱动选择 | `DB_DRIVER` + 白名单校验（`auto` / `better-sqlite3` / `node:sqlite`） | `auto` | `database/driver/*` 全部读不到开关，LXI 上无原生二进制时的回退逻辑失效 |
| 管理员身份 | `adminOwnerEmail` | `nexoranta@gmail.com`（`.toLowerCase()`） | `ensureOwnerSeed()` 无 owner 邮箱可播 |
| 验证码策略 | `adminCodeTtlSeconds` / `adminCodeMaxAttempts` / `adminCodeResendCooldownSeconds` | 600 / 5 / 60 | 管理台登录接口读 `undefined` → 比较逻辑恒假 |
| **Cookie 三参** | `adminCookieName` / `adminCookieSecure` / `adminCookieSameSite` | `nexora_admin` / `isProduction` / 生产 `None` 否则 `Lax` | **索引版这 3 个键完全不存在（grep 计数 = 0）** → `adminSession.js` 拿 `undefined` 拼 Cookie，签发即坏 |
| 邮件（Resend） | `resendApiKey` / `resendFromEmail` / `resendApiBaseUrl` / `resendTimeoutMs` | `""` / `""` / `https://api.resend.com` / 8000ms | `mailer.js` 无密钥无超时 |
| 邮件验证策略 | `emailCodeLength` / `Ttl` / `MaxAttempts` / `ResendCooldown` / `DailyLimit` | 6 / 600 / 5 / 300 / 3 | 验证码接口全部失效 |
| 发送/校验限流 | `emailSendRateLimit*` / `emailVerifyRateLimit*` | 10/h / 20/15min | 限流中间件读不到阈值 |
| proof 有效期 | `emailProofTtlSeconds` | 900 | `verifyEmailProofToken` 里 `elapsed > undefined` 恒假 → **proof 永不过期**（安全降级） |
| 新导出 | `isEmailSendingConfigured(cfg)` | — | 路由无法判断是否 503 |

**采用磁盘版的理由**：管理台与邮件验证的全部路由（`routes/auth.js`、`routes/adminAuth.js`、`routes/adminConsole.js`、`services/mailer.js`、`middleware/adminSession.js`）都直接读这些键；索引版缺 `adminCookie*` 与 `emailProofTtlSeconds`，前者让 Cookie 签发坏掉、后者让 proof token **永不失效**。**索引版是一个"能启动但关键功能静默失效"的状态**——比崩溃更难排查。

### 1.4 `backend/.env.example`（索引 88 行 / 29 键 → 磁盘 149 行 / 51 键）

**键覆盖度（脚本化比对，非目测）**

| 检查 | 结果 |
|---|---|
| `config/index.js` 实际读取的 env 名 | 46 个（含 `NODE_ENV`、`PUBLIC_ORIGIN`、`ADMIN_COOKIE_SAMESITE` 等跨行写法，已人工复核读取点：`:60`、`:117`、`:161`、`:186`、`:240`） |
| `.env.example` 列出的键 | 51 个（多出 5 个是 `example` 侧的说明性/历史键，均属 config 读取范围的同集合） |
| **config 需要但 example 未列** | **0 个** ✅ |
| 磁盘版相对索引版新增 | **22 个键**（DB_DRIVER、ADMIN_OWNER_EMAIL、ADMIN_COOKIE_*、ADMIN_CODE_*、RESEND_*、EMAIL_*） |
| 磁盘版相对索引版删除 | **0 个** ✅ |

**密钥安全（不打印值，只给判定）**

| 键 | 判定 |
|---|---|
| `IP_SALT` | **等于 config 内置占位符字符串**（`config/index.js:64-68` 的 `PLACEHOLDERS` 集合）→ 生产环境 `secret()` 抛错拒启 ✅ |
| `FORM_SECRET` | 同上，占位符 ✅ |
| `IP_SALT` / `FORM_SECRET` 与 `backend/.env` 真实值 | **均不相同** ✅（不是"把真值贴进模板"） |
| `ADMIN_TOKEN` | 空值 → `legacyAdminTokenEnabled=false`，符合默认关闭 ✅ |
| `RESEND_API_KEY` | 空值 → `isEmailSendingConfigured()` 为 false，接口答 503 ✅ |
| `re_`/`sk_`/`pk_` 形态 API key | 全文 0 命中 ✅ |
| `RESEND_FROM_EMAIL` | 含一个形如 `<Name> <...@<domain>>` 的展示值，**与 `.env` 实际值不同**；属"示例发件人" ⚠ P3 |
| `ADMIN_OWNER_EMAIL` | `nexoranta@gmail.com`，**与 `.env` 不同**，且等于 `config/index.js:148` 的代码默认值（已在源码中公开）⚠ P3 |

**采用磁盘版的理由**：索引版只有 29 键，缺 `DB_DRIVER`、`ADMIN_COOKIE_*`、`RESEND_*`、`EMAIL_*` 等 22 个键 → **新部署的人照模板填完，服务能起但管理台 Cookie 走生产默认（None;Secure）+ 邮件全程 503**，且找不到任何提示"你漏了 22 个键"。磁盘版是唯一与代码要求对齐的版本。

> P3 建议（不在本批执行）：把 `RESEND_FROM_EMAIL` 改成 `Nexora <no-reply@example.com>`，避免公开仓库暴露真实发件域。

---

## 第二部分：C1 入库范围

### 2.1 范围修正（相对 BATCH11 的一处缺口）

BATCH11 的 C1（95）与 C2（39）**都没有覆盖根 `.gitignore` 与 `README.md`**，若照原清单执行，这两个文件会永久留在工作区。本批修正：

| 文件 | 归属 | 理由 |
|---|---|---|
| `.gitignore` | **C1** | 磁盘版新增 `!backend/package-lock.json` —— 这是 lock 文件能入库的**前提**，必须与 lock 同批 |
| `README.md` | **C1** | 它已在暂存区（`MM`），且索引版落后磁盘 150 行。若留到 C2，C1 提交的会是索引里的旧描述；若先 `git restore --staged` 又需额外一次索引写操作。直接纳入 C1 最省事、状态最一致 |

修正后：

| 批次 | 路径数 | 其中新增文件 | 说明 |
|---|---|---|---|
| **C1** | **97** | 43 | 95 个 `backend/`+`server/` 路径 + `.gitignore` + `README.md` |
| C2 | 39 | 29 | `src/**` + `index.html` + 根 `package.json` + `tsconfig.app.json` + `vitest.config.ts` + `public/*` |
| C3 | 8 | 8 | `deploy/**` |
| C4 | 22 | 22 | `docs/**`（本报告生成后 23） |
| 合计 | 166 | **102** | 与"82 已跟踪 + 102 未跟踪 = 184 终态"自洽 |

### 2.2 C1 的 97 个路径（按性质分组，全部逐一核对）

**(a) 目录迁移：13 个重命名 + 9 个删除 = 22 —— 已全部在暂存区，无需再操作**

| 旧 → 新 | 备注 |
|---|---|
| `server/.gitignore` → `backend/.gitignore` | 内容未变；**第 4 行 `!.env.example` 是模板可入库的唯一凭据** |
| `server/README.md` → `backend/README.md` | 又有 192 行改动 |
| `server/package.json` → `backend/package.json` | 又有 4 行改动 |
| `server/scripts/backup.sh` → `backend/scripts/backup.sh` | 内容未变 |
| `server/src/db/migrations/001_init.sql` → `backend/src/database/migrations/001_init.sql` | 内容未变 |
| `server/src/routes/admin.js` → `backend/src/routes/admin.js` | 内容未变 |
| `server/src/routes/contact.js` → `backend/src/routes/contact.js` | 又有 33 行改动 |
| `server/src/lib/token.js` → `backend/src/utils/token.js` | 又有 115 行追加 |
| `server/src/lib/validate.js` → `backend/src/utils/validate.js` | 内容未变 |
| `server/test/api.test.js` → `backend/test/api.test.js` | 又有 2 行 |
| `server/test/rateLimit.test.js` → `backend/test/rateLimit.test.js` | 又有 2 行 |
| `server/test/token.test.js` → `backend/test/token.test.js` | 内容未变 |
| `server/test/validate.test.js` → `backend/test/validate.test.js` | 内容未变 |

删除（9，已在暂存区）：`server/.env.example`、`server/src/app.js`、`server/src/config.js`、`server/src/db/index.js`、`server/src/index.js`、`server/src/middleware/{errorHandler,rateLimit,requireAdmin}.js`、`server/src/routes/health.js`。

**(b) 已暂存、索引落后于磁盘：20 个（14 `AM` + 6 `RM` 中的 backend 部分）**

```
backend/.env.example                    ★ 见 1.4
backend/README.md
backend/package.json
backend/src/app.js
backend/src/config/index.js             ★ 见 1.3
backend/src/controllers/feedback.js
backend/src/database/index.js
backend/src/middleware/cors.js          ★ 见 1.2
backend/src/middleware/errorHandler.js
backend/src/repositories/admins.js
backend/src/repositories/feedback.js
backend/src/routes/contact.js
backend/src/services/support.js
backend/src/utils/token.js              ★ 见 1.1
backend/src/utils/validation.js
backend/test/api.test.js
backend/test/feedback-api.test.js
backend/test/feedback-rate-limit.test.js
backend/test/infra.test.js
backend/test/rateLimit.test.js
```

**(c) 已暂存且磁盘一致：16 `A` + 7 `R` + 9 `D` = 32 —— 无需操作**

`A`：`scripts/db-init.js`、`config/constants.js`、`controllers/health.js`、`database/migrations/002_feedback.sql`、`src/index.js`、`middleware/{rateLimit,requireAdmin}.js`、`repositories/replies.js`、`routes/feedback.js`、`services/feedback.js`、`utils/{errors,ticketRef}.js`、`test/{adminDisabled,feedback-domain,schema,ticketRef}.test.js`。

**(d) 未跟踪新增：43（39 条目，`driver/` 展开 5 个）**

```
backend/package-lock.json                          (47 755 B，最大文件)
backend/src/config/emailDomains.js
backend/src/controllers/auth.js
backend/src/database/driver/{builtin,contract,errors,index,native}.js
backend/src/database/migrations/003_email_verification.sql
backend/src/database/migrations/004_admin_console.sql
backend/src/middleware/adminRoles.js
backend/src/middleware/adminSession.js
backend/src/repositories/{adminLoginCodes,emailPolicy,verificationCodes}.js
backend/src/routes/{adminAuth,adminConsole,auth}.js
backend/src/services/{adminAuth,adminDashboard,adminMail,adminManagement,adminTickets,audit,emailVerification,mailer}.js
backend/src/utils/emailDomain.js
backend/test/{admin-auth,admin-dashboard,admin-mail,admin-management,admin-permissions,admin-tickets,
              contact-proof,driver-contract,driver-errors,driver-hardening,driver-selection,
              driver-transaction,email-domain,email-rate-limit,email-resend,email-verification}.test.js
```

**(e) 根文件：2 个（`.gitignore` 868 B、`README.md` 14 421 B）**

| 文件 | 当前状态 | 索引 blob | 磁盘 blob | 为何必须在 C1 |
|---|---|---|---|---|
| `.gitignore` | `MM` | `4f429618` | `8ef6859e` | 磁盘版第 11 行 `!backend/package-lock.json` 是 lock 入库的前提；用索引版会让 lock **在提交后被重新忽略** |
| `README.md` | `MM` | `661bc789` | `2b7adce1` | 已在暂存区；索引版 177 行仍描述 `server/` 旧布局，磁盘版 327 行才对 |

**规模合计**：磁盘上实际存在的 C1 文件 **88 个 / 535 791 B**（86 个 backend + 2 个根文件；最大 `backend/package-lock.json` 47 755 B，无一个 >100 KB）；另有 9 个删除路径在磁盘上不存在（正常）。

### 2.3 `backend/package.json` 与 `backend/package-lock.json`

| 检查项 | 结果 |
|---|---|
| `lockfileVersion` | `3` ✅ |
| `name` / `version` | 双方均 `nexora-api` / `2.0.0` ✅ |
| `dependencies` | 3（cors / dotenv / express）↔ 3，缺失 0、多余 0、范围不符 0 ✅ |
| `optionalDependencies` | 1（`better-sqlite3 ^11.10.0`）↔ 1 ✅ |
| `devDependencies` | 0 ↔ 0 ✅ |
| `packages[]` 条目 | 108 ✅ |
| `engines.node` | `>=20`（本地 v22.23.4，LXI v22.23.3，均满足）✅ |
| 脚本 | `start` / `dev` / `test` / `test:drivers` / `db:init` / `db:check` —— **全部指向 `backend/` 内部，无跨目录调用** ✅ |
| 是否被忽略 | `!backend/package-lock.json` 命中否定规则 → **必须入库**，且入库后 `npm ci` 可复现 ✅ |

> **本批未做安装级验证**（`npm ci --dry-run` 会动 `node_modules`）。一致性为**结构解析**结论；真正的安装级验证安排在 C1 提交后的验证环节（见 4.4）。

### 2.4 C1 是否依赖未入库的前端 / 部署文件

| 检查 | 命令 | 结果 |
|---|---|---|
| 跨目录相对引用（`../../src`、`../../deploy`） | `grep -rnE '\.\./\.\./(src\|deploy)'` | 0 命中 ✅ |
| 前端专属 npm 包（react / vite / vitest / lucide） | `grep -oE 'from "(react\|vite\|...)'` | 0 命中 ✅ |
| `process.cwd()` 依赖 | grep | 0 命中 ✅ |
| 根 `package.json` 脚本 | 逐条读 | `start/dev/test/test:drivers/db:init/db:check` 全在 backend 内 ✅ |
| 测试是否引用前端文件 | 0 命中 ✅ | |

**结论：C1 可在 C2 之前独立提交、独立安装、独立跑测试。** 这是 C1 先行的合法性依据。

### 2.5 测试命令、预期结果与资源限制

| 项 | 值 |
|---|---|
| 命令 | `cd backend && npm ci --ignore-scripts && node --test --test-concurrency=2 test/*.test.js` |
| 测试文件 | **27** 个 |
| 用例总数 | **327** |
| 预期结果 | `tests 327 / pass 326 / fail 0 / skipped 1` |
| 唯一 skip | `test/driver-selection.test.js:54` —— `"better-sqlite3 bindings are unavailable in this environment"`（本机与 LXI 均无原生二进制，属**预期**而非失败） |
| **必须**带并发上限 | 默认 `--test-concurrency` = CPU 数（本机 12）→ BATCH4 实测 OOM（当时可用 3.5 GB）；`--test-concurrency=2` 稳定。当前 12 核 / 内存 21.8 GB、空闲 5.0 GB |
| 驱动专项 | `npm run test:drivers` → `node --test test/driver-*.test.js`（5 个文件） |
| DB 隔离 | 23/27 个文件显式设 `DB_PATH`，22 个用 `mkdtemp`；**0 个**指向 `/workspace/apps` 或 `nexora-data` ✅ |
| 邮件隔离 | `email-*.test.js` 与 `admin-mail.test.js` 把 `RESEND_API_BASE_URL` 指到 `https://resend.test` 并替换 `fetch` → **0 封真实邮件** ✅ |
| 副作用面 | 仅 OS 临时目录 + `backend/node_modules`（`--ignore-scripts` 跳过原生编译） |

> `npm ci` 会**删除并重建 `backend/node_modules`**。这是本地依赖目录、被 gitignore 覆盖、不影响工作区状态，但仍属写操作，需在执行批次里单独授权。

### 2.6 C1 是否含不应提交的内容

| 类别 | 检查 | 结果 |
|---|---|---|
| `.env` / 真实密钥 | 按扩展名+路径扫描 86 个文件 | 仅 `backend/.env.example`（占位符）✅ |
| 数据库 | `.db` / `.db-wal` / `.db-shm` / `data/` | 0 ✅ |
| 运行日志 | `.log` | 0 ✅ |
| 原生二进制 | `.node` | 0 ✅ |
| 证书 | `.pem` / `.key` | 0 ✅ |
| `node_modules` | `git ls-files backend \| grep node_modules` | 0 ✅ |
| 覆盖率/报告产物 | `coverage/`、`test-results/` | 0 ✅ |
| 空白错误 | （提交后跑）`git diff --cached --check` | 预检两段均无输出 ✅ |

---

## 第三部分：备份复核

### 3.1 存续与哈希（全部通过）

| 产物 | 存在 | 大小 | SHA-256（与 BATCH11 记录比对） |
|---|---|---|---|
| `index.bak` | ✅ | 7 935 B | `5a68f728f4108da6…a401040` ✅ 一致 |
| `staged.patch` | ✅ | 184 297 B | `3e016185b5112f48…404764` ✅ 一致 |
| `worktree.patch` | ✅ | 91 868 B | `6767db0f51239d9e…990589` ✅ 一致 |
| `untracked.tgz` | ✅ | 285 784 B | `071378b1c8219f93…feaca3` ✅ 一致 |
| `untracked.list` | ✅ | 3 522 B | `b366e572c1114b28…3485a`（BATCH11 未记录，本批补录） |
| `status.t0` | ✅ | 4 218 B | `43c05e0c6a1cd232…d3e7c` ✅ 一致 |
| `index.list` | ✅ | 6 258 B | `e4eb45638eb93890…1f6d02`（BATCH11 未记录，本批补录） |
| `status.t1` / `status.t2` | ✅ | 4 218 B ×2 | BATCH11 过程留档，本批保留未动 |

目录共 **9 个文件**，无缺失、无覆盖、无移动、无删除。

### 3.2 可逆性再验证（只校验，不写入）

```
git apply --check --reverse --cached /tmp/nexora-batch11/staged.patch   → PASS
git apply --check --reverse          /tmp/nexora-batch11/worktree.patch → PASS
tar tzf /tmp/nexora-batch11/untracked.tgz | wc -l                        → 102
```

### 3.3 缺失即停的约定

若任一产物缺失或哈希不符：**停止，不重建、不覆盖**，转入"从工作区重新取基线"的人工决策。本批 9/9 全部符合，未触发该分支。

---

## 第四部分：C1 精确操作清单（供单独授权）

### 4.1 操作顺序（6 步）

| 步 | 动作 | 性质 | 预计影响 |
|---|---|---|---|
| **S0** | 三道门禁（只读） | 只读 | — |
| **S1** | `git add .gitignore README.md` | **写索引** | 2 个路径（`README.md` 原本已暂存，此处是刷新为磁盘版） |
| **S2** | `git add -A backend` | **写索引** | 63 个路径（预演值） |
| **S3** | 暂存区 8 项检查（只读） | 只读 | — |
| **S4** | `npm ci --ignore-scripts` + 测试 | 写 `node_modules` + 临时目录 | 不入库 |
| **S5** | `git commit` | **写仓库** | 1 个提交 |

> **S1/S2 必须是两条**：两个根文件在仓库根，`git add -A backend` 不会带它们。合并写成 `git add -A backend .gitignore README.md` 也可以，但分开更易核对。

### 4.2 S0 门禁（只读，任一不符即停）

```bash
cd /d/develop/Sources/nexora
git rev-parse HEAD                          # 期望 66ab2bc7f97550f816e6d10c63300f9e5072bfa7
git status --porcelain=v1 | wc -l            # 期望 118
sha256sum .git/index                         # 期望 5a68f728f4108da6…
```

### 4.3 S1–S2 精确命令

```bash
git add .gitignore README.md
git add -A backend
```

**三条红线**

1. **绝对不要写 `git add -A backend server`** —— 实测 `fatal: pathspec 'server' did not match any files`（索引中已无 `server/` 条目，`git ls-files server` = 0；9 个删除早已在暂存区）。加上 `server` 会让整条命令**整体失败**，`.gitignore` 与 backend 也一起没加进去。
2. **不要用 `git add -A .`（全仓）** —— 会把 C2/C3/C4 全部拖进暂存区。
3. **不要在 S0 与 S2 之间保存文件** —— 索引会落后，回到 BATCH11 的 `AM/MM` 状态。

### 4.4 S3 暂存区检查（8 项，只读）

```bash
# 1) 只有 backend/ 与两个根文件被暂存
git diff --cached --name-only | grep -vE '^(backend/|\.gitignore$|README\.md$)'   # 期望：空
# 2) backend 索引 == 磁盘（无 AM/MM 残留）
git status --porcelain=v1 | grep -E '^(AM|MM|RM).*backend/'                  # 期望：空
# 3) 根 .gitignore 的磁盘版已进索引（否定规则在位）
git show :.gitignore | grep -c '^!backend/package-lock.json'                 # 期望：1
# 4) 敏感文件零入库
git diff --cached --name-only | grep -Ei '\.env$|\.db|/data/|\.log$|\.node$|node_modules'  # 期望：空
# 5) 空白门禁
git diff --cached --check                                                    # 期望：无输出
# 6) 规模（54 个既有暂存项 + 43 个新增 = 97；根两个文件本来就在暂存区，不增加条目）
git diff --cached --name-only | wc -l                                        # 期望 97
git diff --cached --name-only | grep -c '^backend/'                          # 期望 95
# 7) 删除与重命名都在
git diff --cached --name-status | grep -c '^D'                               # 期望 9
git diff --cached --name-status | grep -c '^R'                               # 期望 13
# 8) 关键 6 文件确实是磁盘版（比对 blob 哈希）
for f in backend/src/utils/token.js backend/src/middleware/cors.js backend/src/config/index.js backend/.env.example .gitignore README.md; do
  printf '%-42s idx=%s disk=%s\n' "$f" "$(git cat-file -p :$f | git hash-object --stdin | cut -c1-8)" "$(git hash-object -- $f | cut -c1-8)"
done
```

第 8 项期望值（与 BATCH11 表格一致，index 与 disk 两列**必须不同**，且 disk 列为：）

| 文件 | 期望 disk blob | 期望 index blob（仍为旧版） |
|---|---|---|
| `token.js` | `969f0463` | `bb185e8d` |
| `cors.js` | `a182b176` | `5d8988db` |
| `config/index.js` | `8e4ad069` | `876f7791` |
| `.env.example` | `ae1c844b` | `a8ab607f` |
| `.gitignore` | `8ef6859e` | `4f429618` |
| `README.md` | `2b7adce1` | `661bc789` |

### 4.5 S4 测试验证

```bash
cd backend
npm ci --ignore-scripts                      # 可复现安装（会重建 node_modules）
node --test --test-concurrency=2 test/*.test.js
cd ..
```

**通过判据（三项全中才算过）**

```
# tests 327
# pass 326
# fail 0
# skipped 1
```

外加 `cd backend && npm run test:drivers` 全通过。

### 4.6 S5 提交

```bash
git commit -m "feat(backend): migrate server/ to backend/ with sqlite driver adapter, admin console and email verification"
```

（提交信息可调整；**不推送**——按既定约束，commit 与 push 分开授权。）

### 4.7 C1 提交后验证（6 项）

```bash
# 1) 提交内容只含 backend/ 与两个根文件
git show --name-only --format="" HEAD | grep -vE '^(backend/|\.gitignore$|README\.md$)'   # 期望：空
# 2) 跟踪文件总数（82 + 43 = 125）
git ls-files | wc -l                                                          # 期望 125
# 3) 后端跟踪文件数（43 + 43 = 86）
git ls-files backend | wc -l                                                  # 期望 86
# 4) 前端未被触碰（39）
git ls-files | grep -vc '^backend/'                                           # 期望 39
# 5) 剩余待提交条目（C2 23 + deploy 1 + docs 1 = 25）
git status --porcelain=v1 | wc -l                                             # 期望 25
# 6) 父提交即原 HEAD
git rev-parse HEAD~1                                                          # 期望 66ab2bc…
```

### 4.8 **如何确认 C2 尚未被误提交**（这是本批的重点交付之一，5 道独立闸门）

| # | 闸门 | 命令 | 期望 |
|---|---|---|---|
| 1 | **路径闸**（最硬） | `git show --name-only --format="" HEAD \| grep -vE '^(backend/\|\.gitignore$\|README\.md$)'` | **空** |
| 2 | **前端文件闸** | `git show --name-only --format="" HEAD \| grep -E '^(src/\|index\.html$\|package\.json$\|tsconfig\.app\.json$\|vitest\.config\.ts$\|public/)'` | **空**（根 `package.json` 属 C2，此处必须不出现） |
| 3 | **索引闸** | `git show :src/App.tsx \| git hash-object --stdin \| cut -c1-8` vs HEAD 的 `src/App.tsx` blob | 应等于 HEAD 值（未被刷新） |
| 4 | **计数闸** | `git show --stat --format="" HEAD \| tail -1` | 应显示 `97 files changed`（重命名计 1） |
| 5 | **文件树闸** | `git ls-tree -r --name-only HEAD \| grep -vE '^(backend/\|\.gitignore$\|README\.md$)'` | 只有 **39 个前端旧文件**，一个不多 |

> 第 5 项最直观：HEAD 树里除 `backend/` 与 `.gitignore` 之外，**只应存在原有的 39 个前端/根文件**（`index.html`、`package.json`、`tsconfig*.json`、`vite.config.ts`、`public/*`、`src/**` 等），不应出现 `src/api/`、`src/pages/admin/`、`vitest.config.ts`、`deploy/`、`docs/` 任何一个。若出现 → **立即 `git reset --soft HEAD~1` 回到暂存区**，不要推送。

### 4.9 回滚步骤（四档，按时间点选）

| 时间点 | 动作 | 结果 | 风险 |
|---|---|---|---|
| S1/S2 之后、S5 之前 | `git reset`（mixed，默认） | 索引回到 `66ab2bc` 的树；工作区文件**原样保留**；`.gitignore`/backend 改动重新变回未跟踪/未暂存 | 无丢失；索引可用 `index.bak` 二次确认 |
| S5 之后、push 之前 | `git reset --soft HEAD~1` | 提交被撤，**改动留在暂存区**，可重新检查再提交 | 无丢失 |
| S5 之后已 push、未合并 | 新提交反向修正 | 不改写已推送历史（约束要求） | 多一个提交 |
| 索引彻底损坏 | `cp -p /tmp/nexora-batch11/index.bak .git/index` + `git apply --cached staged.patch` | 回到 12-06 09:05 索引态再重建 | 需两步，均可验证 |

**回滚后必查**：`git status --porcelain=v1 | wc -l` 应回到 **118**（若回滚到 S0 状态）。

---

## 5. 授权边界：本批做了什么 / 没做什么

**做了**：读 4 个敏感文件的两个版本全文、`git add -n -A backend` 预演（只打印）、`git add -n -A backend server` 反例验证（只打印报错）、9 项备份哈希与 2 次反向校验、46 键 vs 51 键脚本化比对、测试规模与隔离性统计、`git ls-files`/`check-ignore`/`shortstat` 复核。

**没做**：任何 `git add`（真写）、`commit`、`push`、`reset`、`update-index`、`npm ci`、`npm test`、`npm run build`；未改源码/配置/索引/工作区；未操作 Cloudflare/LXI/DNS；未调用业务接口；未输出任何密钥明文。

**待批**：
1. 是否执行 S1–S2（两条 `git add`）并跑 S3 检查；
2. 是否允许 S4 的 `npm ci --ignore-scripts`（写 `node_modules`）；
3. 是否执行 S5 提交（**不推送**）；
4. `.gitignore` 与 `README.md` 一并纳入 C1（而非 BATCH11 未覆盖的状态）这一口径修正是否认可。
