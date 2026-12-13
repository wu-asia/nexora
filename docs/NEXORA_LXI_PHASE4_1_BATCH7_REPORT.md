# Nexora — LXI Phase 4.1 Batch 7（D.9-B 第一步）只读审计报告

**报告时间**：2026-12-12（UTC 11:46–11:55 / 本地 19:46–19:55）
**范围**：前后端连接配置只读审计（D.9-B 第一步）
**前提**：后端公网 `/health` 已 200（`db=up`、`schemaVersion=4`、`uptimeSeconds` 331→递增）

**本批实际执行（全部只读）**

| 动作 | 次数 | 是否触达业务逻辑 |
|---|---|---|
| 前端 `GET https://nexora.christina.dpdns.org/` 与静态资源 | 2 次成功（1 次因本地代理 502 重试） | 静态资源，无写 |
| 后端 `OPTIONS` 预检（3 种 Origin） | 3 | CORS 中间件短路，未进 handler，无 DB 写 |
| 后端 `GET /health`（带 Origin） | 1 | 只读 |

**未执行**：未登录任何账号、未调用登录/验证码/发信/注册/反馈提交/工单接口、未发邮件、未写数据库、未改源码/`.env`/Cloudflare/DNS/面板任务、未 commit。

---

## 1. 前端当前使用的 API Base URL

**结论：线上前端没有 API Base URL —— 它根本没有打包 API 层。**

线上 Cloudflare Pages 实际投放的 bundle 是 `index-DniHMy8A.js`（225 046 B）。对其全文检索：

| 检索项 | 命中数 |
|---|---|
| `api/feedback` | **0** |
| `api/auth` | **0** |
| `api/admin` | **0** |
| `send-code` / `verify-code` | **0** |
| `alexmike` / `lxi.be` / `:8000` | **0** |
| `https://nexora.example.com` | **1**（`url:"https://nexora.example.com"`，占位域名） |
| `localhost` / `127.0.0.1` | 0 |

即：**线上部署的是 P0–P3 之前的旧版前端**（只有营销页 + 表单降级为"请直接发邮件"），既不引用任何 API 主机，也还没有工单/邮箱验证/管理后台这些页面代码。所以问题不是"API 地址填错"，而是**新版前端从未被部署**。

对照本地 `dist/`（2026-12-11 21:45 构建，`index-BGQsT1gE.js`，306 309 B）：

| 检索项 | 本地 dist |
|---|---|
| `api/feedback` / `api/auth` / `api/admin` | 各 1（存在） |
| `send-code` / `verify-code` | 各 1（存在） |
| `nexora.example.com` | 0（已为 `https://nexora.christina.dpdns.org`） |
| `alexmike` / `lxi.be` / `:8000` | **0** ← 未注入 `VITE_API_BASE_URL` |
| `localhost` | 0 |

**结论二：本地新包同样没有 API 地址**，说明上一次 `npm run build` 没带 `VITE_API_BASE_URL`。直接把这个 `dist/` 发上去，前端仍会走"直接发邮件"降级。

---

## 2. 前端生产构建配置与环境变量

| 项 | 实际内容 |
|---|---|
| 构建命令 | `npm run build` → `vite build`（`package.json`） |
| `vite.config.ts` | 仅 `plugins:[react]`、`build:{outDir:"dist",sourcemap:false}`；**无 `envDir`、无 `define`、无 `base`、无 dev proxy** |
| API 地址来源 | `src/config/site.ts`：`(import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/+$/,"")`，运行时读 `getApiBaseUrl()` |
| 前端 `.env` 文件 | **仓库内不存在**（仅有 `backend/.env`、`backend/.env.example`）；即本地构建必然取空值 |
| 空值时的行为 | `Contact.tsx:37`、`Support.tsx:72`（`apiConfigured = Boolean(getApiBaseUrl())`）→ 表单降级为"直接发邮件"，不发起 API 请求 |
| 站点自有域名 | `SITE_CONFIG.url = "https://nexora.christina.dpdns.org"`（注释要求与后端 `PUBLIC_ORIGIN` 保持一致） |
| SPA 回退 | `public/_redirects`：`/*  /index.html  200`（已随 `dist/` 一起产出） |
| `public/_headers` | **不存在**（历史遗留项，未创建） |

---

## 3. 后端 `ALLOWED_ORIGINS` / `PUBLIC_ORIGIN` 实际值

LXI 侧 `/workspace/apps/nexora-test/.env`（只输出这 4 个非密钥项，未读取任何 secret）：

| 键 | 实际值 | 代码默认值 | 是否被 `.env` 显式覆盖 |
|---|---|---|---|
| `ALLOWED_ORIGINS` | **`http://localhost:5173`** | `http://localhost:5173` | 是（写死 1 行） |
| `PUBLIC_ORIGIN` | **`http://localhost`** | `https://nexora.christina.dpdns.org` | 是（**把生产默认值降级成 localhost**） |
| `ADMIN_COOKIE_SECURE` | **`false`** | `isProduction` → 生产为 `true` | 是（**把安全默认值关掉**） |
| `ADMIN_COOKIE_SAMESITE` | **`Lax`** | 生产为 `None` | 是（**把跨站默认值改成 Lax**） |

对照代码里的**硬编码白名单**（`src/middleware/cors.js`）：

```js
export const BUILTIN_ORIGINS = [
  "https://nexora.christina.dpdns.org",
  "https://nexora-lfb.pages.dev",
];
```

所以真实生效的允许源 = `BUILTIN_ORIGINS` ∪ `ALLOWED_ORIGINS` ∪ `PUBLIC_ORIGIN` = 三个真实域 + `localhost:5173` + `http://localhost`。

> **一个重要误读风险**：启动日志 `[nexora-api] cors allow-list: http://localhost:5173` 打印的是 `config.allowedOrigins`，**不含 `BUILTIN_ORIGINS`**。D.8 报告据此判断"CORS 只允许 localhost"是**不完整结论**，本批实测已推翻（见 §5）。

---

## 4. 前端请求路径 ↔ 后端路由匹配

前端调用面（`src/api/*.ts`）与后端挂载（`src/app.js` + `src/routes/*.js`）逐条对账：

| 前端路径 | 方法 | 后端定义位置 | 匹配 |
|---|---|---|---|
| `/api/feedback/types` | GET | `routes/feedback.js` `get "/types"` | ✅ |
| `/api/feedback/token` | GET | `get "/token"` | ✅ |
| `/api/feedback` | POST | `post "/"` | ✅ |
| `/api/feedback/lookup` | POST | `post "/lookup"` | ✅ |
| `/api/feedback/reply` | POST | `post "/reply"` | ✅ |
| `/api/contact/token` | GET | `routes/contact.js` `get "/token"` | ✅ |
| `/api/contact` | POST | `post "/"` | ✅ |
| `/api/auth/email/send-code` | POST | `routes/auth.js` `post "/email/send-code"` | ✅ |
| `/api/auth/email/verify-code` | POST | `post "/email/verify-code"` | ✅ |
| `/api/admin/auth/send-code` | POST | `routes/adminAuth.js` `post "/send-code"` | ✅ |
| `/api/admin/auth/verify-code` | POST | `post "/verify-code"` | ✅ |
| `/api/admin/auth/me` | GET | `get "/me"` | ✅ |
| `/api/admin/auth/logout` | POST | `post "/logout"` | ✅ |
| `/api/admin/console/dashboard` | GET | `routes/adminConsole.js` | ✅ |
| `/api/admin/console/tickets[/:reference]` | GET | 同名路由 | ✅ |
| `/api/admin/console/tickets/:reference/reply` | POST | 同名 | ✅ |
| `/api/admin/console/tickets/:reference/status` | PATCH | 同名 | ✅ |
| `/api/admin/console/tickets/:reference/reopen` | POST | 同名 | ✅ |
| `/api/admin/console/users[/:email/history]` | GET | 同名 | ✅ |
| `/api/admin/console/admins[/:id/role]` | GET/POST/PATCH/DELETE | 同名 | ✅ |
| `/api/admin/console/mail` + `/mail/policy` + `/mail/overrides[/:email]` | GET/PATCH/PUT/DELETE | 同名 | ✅ |
| `/api/admin/console/audit` | GET | `get "/audit"` | ✅ |

**结论：25 条路径全部 1:1 匹配，无拼写/前缀/方法不一致。** 反向看，后端有 3 条前端未使用：`/api/admin/messages`、`/api/admin/messages/:id`（GET/PATCH，legacy 管理接口）——属预留，不构成缺陷。

---

## 5. CORS 中间件配置与实测预检行为

**配置**（`src/middleware/cors.js` → `buildCorsOptions()`）

- 允许源：`config.allowedOrigins` ∪ `BUILTIN_ORIGINS`，逐个精确比较（去尾斜杠、转小写）
- 无 `Origin` 头（curl / 健康检查 / 服务端互调）→ 直接放行，不受 CORS 约束
- `methods`: GET, POST, PATCH, DELETE, OPTIONS
- `allowedHeaders`: Content-Type, Authorization, X-Requested-With, **X-CSRF-Token**
- `exposedHeaders`: Retry-After ｜ `credentials: true` ｜ `maxAge: 86400` ｜ `optionsSuccessStatus: 204`
- 配套加固：`requireJsonBody`（POST/PATCH/PUT 非 JSON → 415）、`securityHeaders`（no-store / nosniff / DENY / no-referrer）
- 管理端另有两道：`requireAdminSession`（Cookie 会话）+ `requireAdminCsrf`（**Origin 必须在白名单** + `X-CSRF-Token` 校验）

**实测（针对线上 `https://alexmike.lxi.be`）**

| # | 请求 | 结果 |
|---|---|---|
| A | `OPTIONS /api/feedback`，`Origin: https://nexora.christina.dpdns.org` | **204**；`ACAO: https://nexora.christina.dpdns.org`；`ACAC: true`；`ACAH: Content-Type,Authorization,X-Requested-With,X-CSRF-Token`；`Max-Age: 86400`；`Vary: Origin` |
| B | 同上，`Origin: https://evil.example.com` | **200** 且**无任何 `Access-Control-*` 头**（浏览器侧会拒绝；服务端未放行） |
| C | `OPTIONS /api/feedback/types`，`Origin: https://nexora-lfb.pages.dev` | **204**；`ACAO: https://nexora-lfb.pages.dev` |
| D | `GET /health`，带 `Origin: https://nexora.christina.dpdns.org` | **200**；`ACAO: https://nexora.christina.dpdns.org`；`ACAC: true` |

**结论：CORS 这一层对当前前端域是通的**（靠 `BUILTIN_ORIGINS`，不靠 `.env`）。B 组还证明未授权源确实拿不到 CORS 头。

---

## 6. 当前域名

| 角色 | 域名 | 证据 |
|---|---|---|
| 前端（生产，Cloudflare Pages） | **`https://nexora.christina.dpdns.org`** | `GET /` → 200，`Server: cloudflare`，`CF-RAY` 存在；解析到 Cloudflare 段 `104.21.96.122 / 172.67.180.15` |
| 前端（Pages 默认域） | `https://nexora-lfb.pages.dev` | 代码 `BUILTIN_ORIGINS` 写死；DNS 解析到 `172.66.44.191 / 172.66.47.65`；预检返回 204 且 ACAO 命中 |
| 后端（LXI 托管） | **`https://alexmike.lxi.be`** | `/health` 200；`Server: Apache`（Plesk 反代）+ HSTS；服务监听 `0.0.0.0:8000`（平台注入 `PORT`） |

未访问 Cloudflare 后台、未读取任何 Pages 项目设置（禁止项），域名结论来自 HTTP 响应与代码白名单，**Pages 项目名未独立验证**。

---

## 7. localhost 与旧地址残留

| 位置 | 残留 | 影响 |
|---|---|---|
| 后端 `.env` `ALLOWED_ORIGINS` | `http://localhost:5173` | 无害（多允许一个开发源），但属死配置 |
| 后端 `.env` `PUBLIC_ORIGIN` | `http://localhost` | **有害**：经 `/api/feedback/types` 的 `site.publicOrigin` 下发到前端（Support 页消费），会产出 `http://localhost` 链接；也污染管理端 Origin 白名单 |
| 后端 `.env` `ADMIN_COOKIE_SECURE` / `SAMESITE` | `false` / `Lax` | **有害**（见 §8 R3） |
| 前端源码 `src/` | 无 `localhost` / `127.0.0.1` / `:5173` | 干净 |
| 前端线上包 | 无 `localhost`；有 `https://nexora.example.com` 占位域 | 旧版遗留，说明线上包比本地源码更旧 |
| 前端本地 `dist/` | 无 `localhost`；无 `example.com` | 干净 |
| 源码 `src/`（前后端） | 无 `instabox` / `:3001` 旧地址 | 干净（仅历史文档提及） |

---

## 8. 风险与阻塞（按优先级）

**R1（P0）线上前端是旧版，缺整个 API 层**
线上 bundle 无一个 `/api/*` 字符串 → 即使后端完全就绪，线上站点仍处"直接发邮件"降级态，工单/验证/管理后台在线上不存在。必须先构建**带 `VITE_API_BASE_URL`** 的新包再发布。

**R2（P0）`VITE_API_BASE_URL` 从未注入**
本地新 `dist/`（12-11 21:45）同样没有 API 地址，与 `docs/DEPLOYMENT_P4.md` 记录一致。发布前必须
`VITE_API_BASE_URL=https://alexmike.lxi.be npm run build`，并在产物中确认该字符串存在。

**R3（P0）管理端会话 Cookie 被 `.env` 降级为不可跨站**
代码默认是生产安全值（`Secure=isProduction`、`SameSite=None`），但 `.env` 显式写成 `false` / `Lax`。
跨站（`nexora.christina.dpdns.org` → `alexmike.lxi.be`）时，`SameSite=Lax` 的 Cookie **不会随 fetch 发送** → 管理后台登录后每次请求都 401。
这一条比 CORS 更隐蔽：CORS 已通、预检 204，但会话拿不到。修复需改 `.env`（本批禁止）。

**R4（P1）`PUBLIC_ORIGIN=http://localhost` 会外泄到前端**
`/api/feedback/types` 把它下发给浏览器；前端 Support 页用它构造站点链接。对外可见"http://localhost"。

**R5（P1）CORS 依赖硬编码白名单**
实际通不靠 `.env`，靠 `BUILTIN_ORIGINS` 两行常量。好处是"配置错了也不锁站"，坏处是**换域名必须改代码**，且启动日志只打印 env 列表，极易误判（D.8 就误判了）。

**R6（P2）`public/_headers` 缺失**
Cloudflare Pages 缺少安全响应头声明（HSTS/CSP 等由平台默认提供，与后端 `securityHeaders` 重复度低，非阻塞）。

**R7（P3）本地网络观察（非站点问题）**
本机代理对 `nexora.christina.dpdns.org` 出现 1 次 `502 CONNECT tunnel failed`，直连出现 1 次 443 连接超时；重试即 200。属本地出口网络不稳，**站点本身正常**。

---

## 9. 本批结论

1. **连接配置的"代码侧"是全对的**：CORS 白名单、预检、CSRF Origin 守卫、路径映射（25/25）都正确，无需改代码。
2. **断点在"部署与配置"两处**：线上跑的是旧前端（无 API 层）；本地新包又没注入 API 地址。两者叠加 → 线上从未真正连过后端。
3. **一处真实生产配置缺陷**：`.env` 把 `ADMIN_COOKIE_SECURE/SAMESITE` 从安全默认降级，会直接导致管理后台跨站会话失效；`PUBLIC_ORIGIN=http://localhost` 同类。
4. 因此 D.9-B 的下一步顺序应为：**① 改 `.env` 三个值 → ② 带 `VITE_API_BASE_URL` 重建前端 → ③ 发布到 Cloudflare Pages → ④ 公网端到端验收**。三、四两步涉及 Cloudflare，需单独授权。
5. 本批未修改任何文件、配置或云端资源；数据库未被访问（本批未连库）。

**已停止，等待审核与下一步授权。**
