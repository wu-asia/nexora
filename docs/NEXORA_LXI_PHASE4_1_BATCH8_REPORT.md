# Nexora LXI · Phase 4.1 · BATCH 8 报告
## D.9-B 第二步：后端生产配置修复前置核查（只读）

- **执行时间**：2026-12-12 19:54 – 20:35 GMT+8
- **分支 / HEAD**：`feature/feedback-support-system` / `66ab2bc`（本批未提交、未推送）
- **性质**：**纯只读核查**。未修改 `.env`、源码、数据库、Cloudflare 配置；未重启/暂停 LXI 任务；未访问登录、验证码、注册、反馈提交等任何接口；未发送任何邮件。
- **实际动作清单**：
  - 本地源码读取 9 个文件（`config/index.js`、`middleware/adminSession.js`、`middleware/cors.js`、`app.js`、`index.js`、`database/index.js`、`routes/adminAuth.js`、`routes/adminConsole.js`、`repositories/admins.js`）+ 前端 2 个（`src/api/admin.ts`、`src/config/site.ts`）+ 部署模板 1 个（`deploy/env.production.example`）
  - 本地只读探针 3 次：仅 `import` config 与 `sessionCookie()`，打印 Header 文本，不启动服务、不开数据库、不发网络请求（`/tmp/cookie_probe.mjs`，用假 Token 字面量）
  - LXI SSH 只读 3 次：列 `.env` 键名、读 `.env` 非敏感项、采集 `.env`/DB 基线哈希
  - **0 次**公网 API 调用

---

## 0. 结论摘要

**一句话**：线上 `.env` 用两行显式配置把生产安全默认值「降级」成了开发档位，导致跨站管理后台**会话 Cookie 根本不会被浏览器回传**——表现为「验证码登录成功，随后所有后台接口 401」。修复只涉及 3 个键，但**必须成对修改**，且重启是必要条件（非充分条件，前端还需带 API 地址重建）。

| 编号 | 问题 | 级别 | 证据 |
|---|---|---|---|
| **C1** | `ADMIN_COOKIE_SAMESITE=Lax` 使跨站 `fetch` 不回传 Cookie → 管理后台 100% 401 | **P0** | `.env:11`；`adminSession.js:36`；`config/index.js:160` |
| **C2** | `ADMIN_COOKIE_SECURE=false` 与 C1 叠加；且若只把 SameSite 改成 `None` 而不同时设 `Secure`，浏览器会**直接丢弃**该 Cookie（更隐蔽的失败） | **P0** | `.env:10`；`adminSession.js:39`；本地探针 C 组 |
| **C3** | `PUBLIC_ORIGIN=http://localhost` → ①`GET /api/feedback/meta` 向访客泄露 localhost；②把 `http://localhost` 注入 CSRF Origin 白名单 | **P1** | `.env:5`；`config/index.js:116`；`adminSession.js:63-67` |
| **C4** | `ALLOWED_ORIGINS=http://localhost:5173` 与实际前端无交集（目前靠代码内 `BUILTIN_ORIGINS` 兜住，故未爆炸，但属配置债） | P2 | `.env:4`；`cors.js:18-21` |
| **C5** | 配置层**无任何校验**：`SameSite=None` 不强制 `Secure`；非法 SameSite 值静默降级为浏览器默认（Lax）；无「跨站但只配 Lax」的启动告警 | P2 | `config/index.js:158-163`（裸 `optional`） |
| **C6** | Cookie `Max-Age` 固定 12h 且不随活动刷新，服务端 `touchSession` 的滑动 TTL 对浏览器无效 → 活跃 12h 后被强制重登 | P3 | `adminAuth.js:101`；`adminSession.js:37`；`admins.js:179` |
| **C7** | 前端管理客户端对所有请求（含 GET）都带 `Content-Type: application/json` → **每个 GET 都触发 CORS 预检**；叠加免费档 10 分钟休眠 + 45s 唤醒，而客户端超时仅 30s | P3 | `src/api/admin.ts:146-162` |

> 结论：**C1 + C2 必须同批同向修复**，否则不修是 401，只修一半是「登录看似成功、Cookie 被丢弃、刷新即掉线」，更难排查。

---

## 1. 第 1 项：管理员 Cookie 完整设置逻辑

### 1.1 全链路（只有一条写 Cookie 的路径）

| 环节 | 代码位置 | 行为 |
|---|---|---|
| 读取配置 | `src/config/index.js:158-163` | `ADMIN_COOKIE_NAME` / `ADMIN_COOKIE_SECURE` / `ADMIN_COOKIE_SAMESITE` 三键，全部经 `optional()` 读入，**无校验、无互相约束** |
| 构造 Header | `src/middleware/adminSession.js:31-41` `sessionCookie()` | 固定顺序拼装：`name=token; HttpOnly; Path=/api/admin; SameSite=<cfg>; Max-Age=<ttl>; [Secure]` |
| 唯一签发点 | `src/routes/adminAuth.js:101` | **仅** `POST /api/admin/auth/verify-code` 成功后 `res.set("Set-Cookie", …)`；`send-code`、`/me`、任何其他路由都不签 Cookie、也不刷新 Cookie |
| 清除 Header | `adminSession.js:43-53` `clearSessionCookie()` | 同名 + 同 Path，`Max-Age=0`；`Secure` 跟随同一配置 |
| 唯一清除点 | `adminAuth.js:131` | `POST /api/admin/auth/logout`（需 session + CSRF） |
| 校验 | `adminSession.js:70-111` | `parseCookies()` 手工解析 `Cookie` 头 → `findSession()` → 命中则 `touchSession()` 续期 |
| 门禁 | `adminSession.js:114-135` | Cookie 通道的**非 GET** 请求额外要求 `Origin` 在白名单内 **且** `X-CSRF-Token` 匹配 |

### 1.2 三个变量各自影响什么（关键：`PUBLIC_ORIGIN` **不参与** Cookie 生成）

| 变量 | 影响 Cookie 创建 | 影响登录 | 影响跨站请求 | 影响退出登录 |
|---|---|---|---|---|
| `ADMIN_COOKIE_SAMESITE` | 写入 `SameSite=` 字面值 | 决定浏览器是否**接收**该 Cookie（`None` 无 `Secure` → 拒收） | **决定性**：`Lax` 下跨站子资源/`fetch` 一律不携带；`None` 才携带 | 不影响删除（删除只匹配 name+domain+path），但 `Lax` 下**根本走不到 logout**（session 校验先 401） |
| `ADMIN_COOKIE_SECURE` | 命中则追加 `Secure` | 无 `Secure` 时 Cookie 可被明文 HTTP 请求携带（降级面） | `None` 的**前置条件**，缺失即整条 Cookie 作废 | 需与签发时一致，否则部分浏览器不匹配清理（实际以 name+path 匹配，风险低） |
| `PUBLIC_ORIGIN` | **完全无关** | **完全无关** | 仅作为 `requireAdminCsrf` 允许集里的**一个额外 Origin** | 无关 |

补充：`ADMIN_SESSION_TTL_SECONDS`（默认 43200）决定 `Max-Age`；`ADMIN_COOKIE_NAME`（默认 `nexora_admin`）是唯一被解析的键名。

### 1.3 本地只读探针实测（假 Token，非真实凭据）

**A 组 — 复现线上现值**（`NODE_ENV=production` + `.env` 显式 `false`/`Lax`/`http://localhost`）：

```
isProduction      = true
cookieSecure      = false
cookieSameSite    = Lax
sessionTtlSeconds = 43200
publicOrigin      = http://localhost
SET-COOKIE        = nexora_admin=PROBE_DUMMY_TOKEN_VALUE; HttpOnly; Path=/api/admin; SameSite=Lax; Max-Age=43200
CLEAR-COOKIE      = nexora_admin=; HttpOnly; Path=/api/admin; SameSite=Lax; Max-Age=0
```

**B 组 — 建议值**（`Secure=true` + `SameSite=None` + 正确 `PUBLIC_ORIGIN`）：

```
SET-COOKIE        = nexora_admin=PROBE_DUMMY_TOKEN_VALUE; HttpOnly; Path=/api/admin; SameSite=None; Max-Age=43200; Secure
CLEAR-COOKIE      = nexora_admin=; HttpOnly; Path=/api/admin; SameSite=None; Max-Age=0; Secure
```

**C 组 — 危险半修**（只改 `SameSite=None`，`Secure` 仍 `false`）：

```
SET-COOKIE        = nexora_admin=PROBE_DUMMY_TOKEN_VALUE; HttpOnly; Path=/api/admin; SameSite=None; Max-Age=43200
```

`SameSite=None` 而无 `Secure` 的 Cookie 会被 Chrome/Firefox/Safari 判定为非法并**静默丢弃**：`POST /verify-code` 仍返回 `200 {ok:true, csrfToken}`，前端随后调 `/me` 立刻 401，且控制台不报任何错。**这就是为什么这两个键必须同批修改。**

> 注：A 组证明了一件事——`isProduction === true` 时，`config/index.js:159/160` 的生产默认值（`Secure=true`、`SameSite=None`）**已被 `.env` 的两行显式赋值覆盖**。默认值是对的，出事的是覆盖它的那两行。

---

## 2. 第 2 项：`nexora.christina.dpdns.org` → `alexmike.lxi.be` 是否为跨站

**是，属于跨站（cross-site），因此必须 `SameSite=None; Secure`。**

| 判定维度 | 值 | 说明 |
|---|---|---|
| 前端 origin | `https://nexora.christina.dpdns.org` | Cloudflare Pages |
| 后端 origin | `https://alexmike.lxi.be` | LXI / Apache 反代 → 本地 8000 |
| 可注册域（eTLD+1） | `dpdns.org` vs `lxi.be` | **不同** |
| SameSite 判定 | **cross-site** | SameSite 依据「site」而非「origin」；不同 eTLD+1 即跨站，即使同为 HTTPS、同一 IP、同一 TLD 层级也不行 |
| Cookie 需携带方式 | `fetch(..., {credentials:"include"})` | 前端已如此实现（`src/api/admin.ts:158`） |
| 结论 | **`SameSite=None` + `Secure` 是唯一可行组合** | `Lax` 仅在「顶级导航的 GET」携带，跨站 XHR/fetch 一律不携带 |

由此可精确推演目前的失败顺序：

1. `POST https://alexmike.lxi.be/api/admin/auth/verify-code` — 跨站 fetch，无 Cookie 需求 → **成功**，返回 `Set-Cookie: ... SameSite=Lax`。该响应头浏览器**可以**落下（`Lax` 不禁止第三方写入，只限制回传）。
2. `GET .../api/admin/auth/me` — 跨站 fetch → **`Lax` 不回传** → `findSession(undefined)` → 401。
3. 前端判 401 → 清 CSRF → 回登录页。用户看到「验证码发出、验证成功、又回到登录页」。

> 也就是说：现在这套配置在**任何**浏览器上都无法进入后台；问题不在前端、不在 CORS，只在 Cookie 属性。

---

## 3. 第 3 项：CORS / credentials / Domain / Path / HttpOnly 匹配核对

| 项 | 现状 | 判定 | 说明 |
|---|---|---|---|
| CORS 允许来源 | `cors.js:18-21` 硬编码 `BUILTIN_ORIGINS` = `nexora.christina.dpdns.org`、`nexora-lfb.pages.dev`，**并集** `.env` 的 `ALLOWED_ORIGINS` | ✅ 通过 | 真实前端能过 CORS 靠的是代码内白名单，不是 `.env`（BATCH7 已实测 OPTIONS 204 + `ACAO`） |
| `credentials: true` | `cors.js:43` | ✅ 通过 | 与 `credentials:"include"` 匹配；但**只有** `SameSite=None` 时 Cookie 才会真正随请求发出 |
| 预检 | `cors.js:35-45`：`OPTIONS` 允许；`allowedHeaders` 含 `X-CSRF-Token`；`maxAge: 86400` | ✅ 通过 | 前端自定义头 `X-CSRF-Token` 在白名单内 |
| `Vary: Origin` | `cors` 中间件在 origin 为函数时自动追加 | ✅ 通过 | 动态回显 Origin 不会污染 CDN 缓存；另有全局 `Cache-Control: no-store`（`cors.js:61`） |
| **Cookie `Domain`** | **未设置** → host-only，作用域 = `alexmike.lxi.be` | ✅ 正确 | 也不可能设成 `dpdns.org`（跨站无法共享 Cookie），这是本架构的固有边界 |
| **Cookie `Path`** | `/api/admin` | ✅ 正确 | 覆盖 `/api/admin/auth/*` 与 `/api/admin/console/*`；不泄露给 `/api/feedback`、`/api/auth`、`/health` |
| **`HttpOnly`** | 有 | ✅ 正确 | JS 不可读；CSRF Token 走响应体 + `sessionStorage`（`src/api/admin.ts:16-24`） |
| **`Secure`** | **缺失（`false`）** | ❌ **P0** | 与 `None` 是强绑定关系；且允许明文 HTTP 携带 |
| **`SameSite`** | `Lax` | ❌ **P0** | 跨站 fetch 不回传 |
| CSRF Origin 校验 | `adminSession.js:117-124`：`Origin` 存在且不在允许集 → 403；**无 Origin 则跳过** | ⚠️ 可用但有缝 | 允许集 = `.env ALLOWED_ORIGINS` ∪ `BUILTIN_ORIGINS` ∪ `PUBLIC_ORIGIN`（现为 `http://localhost`）；`Origin` 缺失即不校验，等价于把 CSRF 完全押在 `X-CSRF-Token` 上（可接受，因为跨站 `fetch` 一定带 Origin） |
| CSRF 覆盖范围 | `adminConsole.js:25-28`：GET/HEAD/OPTIONS 免 CSRF，其余必校验 | ✅ 正确 | `/auth/logout` 单独挂了 `requireAdminCsrf` |
| 前端凭据处理 | `credentials:"include"`、`cache:"no-store"`、`AbortSignal.timeout(30000)` | ✅ 正确 | 未把 Token 放进 URL（`admin.test.ts:36-44` 有断言） |

**唯一不匹配的一处就是 Cookie 的两条属性**，其余 CORS/Path/HttpOnly/Domain 全部自洽。

---

## 4. 第 4 项：`.env` 的实际读取位置与优先级

### 4.1 读取机制

| 事实 | 证据 |
|---|---|
| `.env` 路径由**模块自身位置**推导，与进程 CWD 无关：`<backend>/.env` | `config/index.js:20-25` |
| `dotenv.config()` **未传 `override`** → 已存在的 `process.env` 优先，`.env` 只补齐缺失键 | `config/index.js:25` |
| 因此**平台注入值 > `.env` > 代码默认值** | 已由 `PORT` 实证：`.env` 写 3000，日志 `listening on 0.0.0.0:8000`（BATCH6） |
| 配置**只在启动时读一次**，运行期无热重载 | `config/index.js:121` 单次求值；`npm start` = `node src/index.js`（无 `--watch`） |
| 非法值处理：数字/枚举越界直接 throw 拒绝启动；`SameSite`/`Secure` **不校验** | `config/index.js:44-58` vs `158-163` |

### 4.2 线上生效值（LXI `/workspace/apps/nexora-test/.env`，仅非敏感项）

| 键 | 线上值 | 代码默认值（production） | 是否被覆盖 |
|---|---|---|---|
| `NODE_ENV` | `production` | — | 运行时 `/health` 已确认 `"environment":"production"` |
| `PORT` | `3000` | 3000 | 被平台注入 `8000` 覆盖 |
| `DB_PATH` | `/workspace/apps/nexora-data/nexora.db` | `./data/nexora.db` | 是 |
| `DB_DRIVER` | `node:sqlite` | `auto` | 是（BATCH6 日志 `driver=node:sqlite (explicit)`） |
| `ALLOWED_ORIGINS` | `http://localhost:5173` | 同 | 否（且与真实前端无交集） |
| `PUBLIC_ORIGIN` | **`http://localhost`** | `https://nexora.christina.dpdns.org` | **是（降级）** |
| `ADMIN_COOKIE_SECURE` | **`false`** | `true`（因 `isProduction`） | **是（降级）** |
| `ADMIN_COOKIE_SAMESITE` | **`Lax`** | `None`（因 `isProduction`） | **是（降级）** |
| `ADMIN_COOKIE_NAME` | 未设置 | `nexora_admin` | 否 |
| `ADMIN_SESSION_TTL_SECONDS` | 未设置 | `43200`（12h） | 否 |
| `ADMIN_TOKEN_ENABLED` | `false` | `true` | 是（应急通道关闭，符合预期） |
| `RESEND_API_BASE_URL` | `https://api.resend.com` | 同 | 否 |

> `ADMIN_OWNER_EMAIL` 已按掩码核对为 `ne***@gmail.com`，与 `ensureOwnerSeed()` 预期一致（不做明文记录）。

**结论**：默认值体系本身是对的（`isProduction` → `Secure`/`None`），是部署时写入的两行开发档位把它打回了 HTTP 同站假设。

---

## 5. 第 5 项：改 `.env` 后是否需要重启，重启会写库吗

### 5.1 是否必须重启：**是**

`config` 在进程启动时一次性求值并冻结，`npm start` 无 `--watch`、无配置热重载、无 `SIGHUP` 处理（`src/index.js:48-50` 只监听 `SIGINT`/`SIGTERM`）。**不重启则改动零生效**，且不会有任何提示——这是最容易被误判为「改了没用」的地方。

### 5.2 重启期间的写操作清单（逐项核查）

| 启动步骤 | 代码 | 是否写库 | 判定依据 |
|---|---|---|---|
| `dotenv` 读 `.env` | `config/index.js:25` | 否 | 纯读文件 |
| `fs.mkdirSync(dirname(DB_PATH))` | `config/index.js:104` | **文件系统 mkdir（已存在 → no-op）** | 不触库 |
| `openDatabase()` | `database/index.js:75` | 打开句柄，创建 `-wal`/`-shm` | 这是 WAL 模式的固有行为，非业务写 |
| `PRAGMA journal_mode=WAL` | `database/index.js:79` | **no-op** | 库头 offset 18/19 已为 `2 2`（WAL），设置同值不改文件 |
| `applyMigrations()` | `database/index.js:84` → `39-64` | **否** | `user_version=4` == `LATEST_VERSION=4` → 循环体全部 `continue` |
| `ensureOwnerSeed()` | `app.js:25` → `services/adminAuth.js:54-92` | **否（当前库）** | 先 `findAdminByEmail()` SELECT 命中即跳过 INSERT；`getOverride()` 命中即跳过 upsert。**前提是 `ADMIN_OWNER_EMAIL` 与库内既有 owner 邮箱一致**（已掩码核对一致） |
| `app.listen()` | `index.js:18` | 否 | — |

**逻辑写操作：0 行。** 仅在两种「配置被人为改坏」的情况下才会写：①把 `ADMIN_OWNER_EMAIL` 改成另一个地址 → 会 INSERT 一个新 owner；②把库换成低版本文件 → 会跑迁移。这两条是回滚方案里必须显式规避的。

### 5.3 物理层面的变化（预期内，不影响数据）

- 重启会重建 `-wal` / `-shm`；**优雅关闭**时 SQLite 自行 checkpoint 并 unlink 二者（D.8 已实证 `SIGTERM` → 2s 内退出）。
- 本次基线：`-wal` = **0 字节**、`-shm` = 32768 字节、mtime `12-12 11:39` → 说明上一轮关闭已完整 checkpoint，**当前没有未落盘的脏页**。因此重启的 checkpoint 是空操作，主库哈希不应变化。
- 若面板重启发的是 `SIGKILL`（未验证），则 `-wal`/`-shm` 会残留；但 0 字节 WAL 意味着残留也无数据可丢。

### 5.4 重启后第一个「真正的写」在哪里

**不在启动，而在第一条带 Cookie 的管理请求**：`requireAdminSession()` 命中后必然执行 `touchSession()`（`adminSession.js:84-91` → `admins.js:179`），一条 `UPDATE admin_sessions SET expires_at, last_seen_at`。这属于既有设计（滑动过期），不是本批引入，但意味着「重启零写」只在**无人访问**的前提下成立。

---

## 6. 第 6 项：三个配置项的建议值（**未修改任何值**）

| 键 | 现值 | 建议值 | 理由 |
|---|---|---|---|
| `ADMIN_COOKIE_SAMESITE` | `Lax` | **`None`** | 前端与 API 分属 `dpdns.org` / `lxi.be`，跨站；`Lax` 的语义是「顶级导航 GET 才带」，跨站 `fetch` 一律不带 → 会话不可用。`None` 是跨站第三方 Cookie 的唯一合法取值。**必须与下一行同批改。** |
| `ADMIN_COOKIE_SECURE` | `false` | **`true`** | ①`SameSite=None` 的强制前置条件，缺失则浏览器**整条丢弃**（本地探针 C 组已复现该 Header）；②两端均为 HTTPS，`Secure` 无副作用；③消除明文 HTTP 携带 Cookie 的降级面。 |
| `PUBLIC_ORIGIN` | `http://localhost` | **`https://nexora.christina.dpdns.org`** | ①该值会出现在 `GET /api/feedback/meta` 的 `site.publicOrigin`（`controllers/feedback.js:146`），访客可见，`http://localhost` 明显错误且易被当作钓鱼线索；②它被并入 `requireAdminCsrf` 的 Origin 允许集（`adminSession.js:66`），把 `http://localhost` 加进去等于给白名单塞了一个明文、任意本机进程都能占用的 Origin；③改成真实前端 origin 后，该允许集与 `BUILTIN_ORIGINS` 重合，不新增任何放宽。 |

### 6.1 附带建议（不在「三项」之内，供后续决策）

| 键 | 现值 | 建议 | 说明 |
|---|---|---|---|
| `ALLOWED_ORIGINS` | `http://localhost:5173` | `https://nexora.christina.dpdns.org,https://nexora-lfb.pages.dev` | 目前可用**纯属**代码内 `BUILTIN_ORIGINS` 兜底；一旦前端换自定义域，`.env` 不改就会 403。建议与代码兜底对齐，而不是依赖兜底。 |
| `ADMIN_COOKIE_NAME` | 未设置 | 保持默认 `nexora_admin` | 无需动。 |

### 6.2 明确不建议的两个做法

1. **只改 `SameSite=None` 不改 `Secure`** —— 失败模式从「明显 401」变成「登录成功但立刻掉线」，且无任何控制台报错，排查成本最高。
2. **改成 `SameSite=Strict` 或把 Cookie 放宽松到 `Path=/`** —— 前者同样跨站不携带；后者把管理凭据暴露给 `/api/feedback`、`/api/auth` 等访客可达路径，纯属扩大攻击面。

---

## 7. 第 7 项：备份 / 修改 / 验证 / 回滚方案（草案，**本批均未执行**）

### 7.1 备份（先做，且必须可独立回滚）

```bash
# 在 LXI 沙箱内执行（.env 所在目录）
cd /workspace/apps/nexora-test
STAMP=$(date +%Y%m%d-%H%M%S)
cp -p .env .env.bak.$STAMP
chmod 600 .env.bak.$STAMP
sha256sum .env .env.bak.$STAMP          # 两者应一致：0a06cfe8…a30f
```

- 备份文件**不得**被 `npm start` 读取（dotenv 只认 `.env`），也不得进 Git。
- 同时记录重启前的窗口基线：`.env` 哈希、`nexora.db` 哈希、`-wal` 大小（本批已采集，见 §8）。
- 数据库**不需要**额外备份：本批改动不涉及 schema 与数据，且已证明启动零写；如仍要保险，用 `cp` 冷拷贝（服务已停时）而非热拷。

### 7.2 修改（三行，成对，顺序无关但必须同一次写入）

```bash
# 建议用编辑器逐行改，不要用 sed 批量替换（避免误伤同名子串）
# ADMIN_COOKIE_SECURE=false      -> ADMIN_COOKIE_SECURE=true
# ADMIN_COOKIE_SAMESITE=Lax      -> ADMIN_COOKIE_SAMESITE=None
# PUBLIC_ORIGIN=http://localhost -> PUBLIC_ORIGIN=https://nexora.christina.dpdns.org
```

硬约束：
- 只改这 3 行，**不新增、不删除**其他键；`DB_PATH`、`DB_DRIVER`、`ADMIN_OWNER_EMAIL`、`RESEND_*`、`PORT` 一律不动（动了就可能触发 §5.2 的两种写库条件）。
- 保持 `chmod 600` 与 owner 不变。
- 改完立刻 `sha256sum .env` 记录新哈希（应 ≠ `0a06cfe8…a30f`）。

### 7.3 验证（四层，全部只读；不登录、不注册、不提交反馈）

| 层 | 动作 | 通过标准 |
|---|---|---|
| L1 静态 | `grep -nE "^(ADMIN_COOKIE_SECURE|ADMIN_COOKIE_SAMESITE|PUBLIC_ORIGIN)=" .env` | 三行分别为 `true` / `None` / `https://nexora.christina.dpdns.org` |
| L2 配置求值 | 在**独立 node 进程**中 `import` config 并打印三个布尔/字符串（不启动服务、不连库、不发请求） | `cookieSecure=true`、`cookieSameSite=None`、`publicOrigin` 为真实前端 origin |
| L3 启动 | 面板 Restart（或 stop→start），读启动日志 | 出现 `listening on 0.0.0.0:8000`、`schema=v4`、`driver=node:sqlite (explicit)`；**无迁移日志**（不应出现 `[db] applied migration`）；无 `startup failed` |
| L4 冒烟 | ①`GET /health` 200 且 `schemaVersion=4`；②`OPTIONS /api/admin/auth/verify-code`（带 Origin）返回 204 + `ACAO` + `ACAC:true`；③**不执行** `POST send-code`（会真实发信） | ①②符合预期即可；Cookie 属性只能靠 L2 的 Header 文本预演，**真正落地必须等前端发布后在浏览器 DevTools 确认**（本批不能做） |

补充（更省事且更硬的 L2 替代）：在沙箱内用一次性脚本渲染 `sessionCookie("dummy", 43200)` 并断言输出串**同时**包含 `SameSite=None` 与 `Secure`——这正是本地探针 B 组的做法，可原样在服务端执行，零副作用。

### 7.4 回滚（目标 < 3 分钟）

| 触发条件（任一） | 动作 |
|---|---|
| 启动日志出现 `startup failed` / 进程起不来 | `cp -p .env.bak.$STAMP .env` → Restart |
| 启动后 `/health` ≠ 200 | 同上 |
| `schemaVersion` 从 4 变低（说明库被换/迁移异常） | 立即回滚 `.env`；库未发生迁移（基线哈希不变即可证明） |
| 前端接入后出现「登录成功但 `/me` 401」 | 先查 DevTools 里 `Set-Cookie` 是否被丢弃；若是 `SameSite=None` 而 `Secure` 丢失，说明只改了半行 → 回滚或补齐 `Secure` |

回滚不加验：`cp -p` 恢复原字节（哈希回到 `0a06cfe8…a30f`），重启读取即完全恢复旧行为。**无需**回滚数据库（本方案不触发任何 schema/数据变更）。

停止条件：任一验证层失败即停手，不叠加第二处改动，先恢复再定位。

---

## 8. 基线快照（回滚判据）

| 对象 | 值 |
|---|---|
| `/workspace/apps/nexora-test/.env` | sha256 `0a06cfe8034f783c8bfc0f67e598d3c3725d96e77efdfd46dac55e963fbaa30f`，size 639B，mtime `2026-12-12 10:35:32 UTC` |
| `/workspace/apps/nexora-data/nexora.db` | sha256 `90122929823407acac941578522283db27fa4f4aeea7a247609b50fed80e2e09`，212992B，mtime `2026-12-11 14:53:52 UTC`（与 BATCH4/5/7 完全一致 → 至今零变化） |
| `-wal` / `-shm` | `0` B / `32768` B，mtime `2026-12-12 11:39 UTC`（已 checkpoint，无脏页） |
| 磁盘 | `/workspace` 77G 可用（80% 已用） |
| 端口 | `0.0.0.0:8000` LISTEN |

---

## 9. 仍然存在的架构风险（本批不能消除，需产品决策）

### 9.1 第三方 Cookie 拦截 —— 比 C1/C2 更根本

即便配好 `None; Secure`，它仍是**第三方 Cookie**（跨 eTLD+1）。各浏览器现状：

| 浏览器 | 行为 | 后果 |
|---|---|---|
| Safari（含 iOS 全系） | ITP 默认**阻断所有第三方 Cookie** | 管理后台在 Safari/iOS 上**必然无法登录**，无解于后端配置 |
| Firefox | ETP「严格」模式阻断；默认模式对「已知跟踪器」阻断 | 部分用户无法登录 |
| Edge / Brave | 跟随 Chromium 的跟踪保护策略 | 部分场景失败 |
| Chrome | 现状仍默认允许第三方 Cookie（近年策略多次回退），但用户侧开关存在 | 大概率可用，但不保证 |

**建议的长期方案（不在本批执行）**：让请求变成**同站**（first-party），即
- 方案 A：Cloudflare Pages 增加 `/api/*` 反代（Pages Functions / Worker）→ 浏览器只看到 `nexora.christina.dpdns.org`，Cookie 变 first-party，`SameSite=Lax` 即可，且顺带消除预检与冷启动跨域开销；
- 方案 B：把前端也放到 `lxi.be` 子域（如 `nexora.alexmike.lxi.be`）→ 同 eTLD+1；
- 方案 C：彻底不用 Cookie，改 Bearer + 内存 Token（但会牺牲「刷新后免登录」）。

三者都属架构变更，需单独授权与回归。**短期先按 §6 修 3 个键**，保证 Chrome/Edge 可用；同时把 §9.1 列为已知限制。

### 9.2 免费档休眠叠加前端 30s 超时（C7）

免费计划「空闲 10 分钟休眠、按请求唤醒（约 45s）」，而 `src/api/admin.ts:161` 硬编码 `AbortSignal.timeout(30000)`，且**所有**请求都带 `Content-Type: application/json`，使每个 GET 都先发一次预检。冷启动时「预检 45s 唤醒 + 业务请求」极易撞 30s 超时 → 前端显示 `network_error`，用户误判为后端挂了。这与 Cookie 配置无关，但会在验收时混淆判断，故列出。

---

## 10. 本批未能验证 / 无法验证的事项

| 事项 | 原因 | 影响 |
|---|---|---|
| 面板 Restart 发出的具体信号（SIGTERM 还是 SIGKILL） | 平台无审计视图，systemd unit 文件不可读 | 只影响 `-wal/-shm` 是否残留，不影响数据 |
| 平台是否注入 `NODE_ENV` | 无 `/proc` 可见性 | 不影响结论：两行显式赋值已盖过 `NODE_ENV` 推导 |
| 浏览器端 `Set-Cookie` 实际落地情况 | 需在已部署前端登录后台，属被禁止的操作 | 只能由 L2/L3 静态+日志间接证明；真正确认需等前端发布后的 DevTools 检查 |
| Pages 侧是否存在 `_headers` 限制 | 仓库 `public/` 无 `_headers`（BATCH7 已记） | 不影响 Cookie（Cookie 由 API 域下发） |

---

## 11. 依赖关系：为什么「只修 .env」还不够

当前管理后台**根本无法工作**，且原因叠加了三层：

1. 线上前端是旧构建（`index-DniHMy8A.js`），**不含任何 api 层**（BATCH7 已证）→ 打不开 `/admin`；
2. 本地 `dist/` 有新前端，但构建时**无 `VITE_API_BASE_URL`** → `getApiBaseUrl()` 返回 `""` → `admin.ts:144` 直接返回 `not_configured`；
3. 即使前两层解决，`.env` 的 Cookie 两行仍会让所有请求 401。

→ 正确顺序（与 BATCH7 建议一致，本批进一步确认第 3 层是硬阻塞）：

```
① 修 .env 三键（本报告 §6）→ ② 重启（§7.3）→ ③ 带 VITE_API_BASE_URL=https://alexmike.lxi.be 重建前端
→ ④ 发布 Pages（需单独授权）→ ⑤ 浏览器端到端验收（DevTools 看 Set-Cookie / status 200）
```

第 ③④ 步涉及 Cloudflare 与生产发布，**均需单独授权**，本批未触碰。

---

## 12. 下一步待授权事项（按依赖排序）

| # | 事项 | 是否需要额外授权 | 风险 |
|---|---|---|---|
| 1 | 按 §7 备份并修改 `.env` 三个键（`SAMESITE=None`、`SECURE=true`、`PUBLIC_ORIGIN` 真实域） | **是**（本批明确禁止修改） | 低；可 3 分钟内回滚 |
| 2 | 面板 Restart 并跑 §7.3 的 L1–L4 验证 | **是**（本批禁止重启） | 低；启动零写已论证 |
| 3 | 加配置校验（`SameSite=None` 强制 `Secure`、非法 SameSite 拒绝启动、跨站+`Lax` 启动告警） | **是**（涉及源码） | 低；需补测试用例（当前 27 个测试文件无生产档位覆盖） |
| 4 | 前端带 `VITE_API_BASE_URL` 重建 + 发布 Pages | **是**（Cloudflare） | 中；会替换线上构建 |
| 5 | 决策 §9.1 长期方案（同站反代 / 子域 / Bearer） | **是**（架构变更） | 中高 |
| 6 | 是否顺手把 `ALLOWED_ORIGINS` 补齐为真实两个 origin | 建议与 #1 同批 | 极低 |

---

**本批到此结束，未做任何变更，等待审核与下一步授权。**
