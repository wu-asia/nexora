# Nexora LXI · Phase 4.1 · BATCH 9 报告
## D.9-B 第三步：Cloudflare 同源 API 代理方案可行性审计（只读）

- **执行时间**：2026-12-12 20:03 – 21:05 GMT+8
- **分支 / HEAD**：`feature/feedback-support-system` / `66ab2bc`（`origin/master` 停在 `37661e5`）
- **性质**：**纯只读审计**。未修改源码、`.env`、Cloudflare、DNS、LXI 面板；未发布任何版本；未访问登录/验证码/反馈提交接口；未发邮件；未写数据库；未输出密钥或 Cookie。
- **实际动作清单**：
  - 本地读取 12 个文件（`package.json`、`vite.config.ts`、`vitest.config.ts`、`.gitignore`、`.nvmrc`、`public/_redirects`、`src/config/site.ts`、`src/api/{admin,feedback,auth}.ts`、`src/pages/{Support,Ticket,Contact}.tsx`）
  - Git 历史取证 4 个提交（`27d5c5d` / `2f06737` / `efb3042` / `58aee0d`）
  - 构建产物取证：`dist/assets/index-BGQsT1gE.js` 字符串扫描
  - Cloudflare 官方文档 4 篇（Routing / Redirects / Limits / Workers Pricing）
  - **本地代理原型 1 个**：15 条断言，上游为 `127.0.0.1` 假服务器，**未连接 LXI、未连接 Cloudflare**（`%TEMP%\nexora_proxy_probe.mjs`）
  - **0 次**公网 API 调用、0 次 Cloudflare 控制台操作

---

## 0. 结论摘要

**可行性：成立，但不是「改一个环境变量」就能落地。**

| 维度 | 判定 |
|---|---|
| Pages Functions 是否可用 | ✅ **可用**。项目是以 Git 集成方式构建的纯静态 Vite 站点，加 `functions/` 目录即可启用，不需要迁移到 Workers |
| 代理语义是否可实现 | ✅ **可完整实现**（GET/POST/OPTIONS、请求体、状态码、多条 `Set-Cookie`、Cookie 透传 15/15 断言通过） |
| 认证是否脱离第三方 Cookie | ✅ **是**。浏览器只见 `nexora.christina.dpdns.org/api/*`，Cookie 变第一方，`SameSite=Lax; Secure` 即可，Safari/Firefox 拦截问题一并消失 |
| 前端相对路径 | ❌ **现状不支持**，5 处 `if (!base)` 把空值当「未配置」直接短路，必须小改（约 6 个文件） |
| 后端是否要改 | ⚠️ **必须改一处代理信任链**：`trust proxy=1` 在多加一跳后会把 `req.ip` 算成 Cloudflare 出口 IP，全部访客共用一个限流桶 |
| 是否解决免费档休眠 | ❌ **不解决**。10 分钟休眠 + 45s 冷启动仍在，且客户端 30s 超时会先炸 |
| 主要新增风险 | `_routes.json` 缺失 → 全站请求都计入 Workers 配额；配额耗尽「fail open」→ `/api/*` 回落成 HTML 200 |

**推荐结论**：方案 B（同源代理）在**安全性与浏览器兼容性**上明显优于方案 A，代价是「前端小改 + 后端信任链一处 + 一个 Pages 配置项」，且能用「上一个部署」在 1 分钟内回滚。**但方案 B 不解决休眠与冷启动，仍属「可用但不好用」**——它与「换付费常驻」是两件独立的事。

---

## 1. 第 1 项：Pages 项目现状（框架 / 构建目录 / 部署方式 / Functions 支持）

### 1.1 已确证的事实（来自仓库与构建产物，非猜测）

| 项 | 事实 | 证据 |
|---|---|---|
| 框架 | **Vite + React 18**（无 SSR、无适配器） | `package.json`、`vite.config.ts` |
| 构建命令 | `vite build`（**曾为 `tsc -b && vite build`，因 CF 构建环境失败改为纯 `vite build`**） | 提交 `2f06737` 的 message 与 diff |
| 输出目录 | `dist` | `vite.config.ts` `build.outDir` |
| Node 版本 | 20 | `.nvmrc` → `20` |
| 部署方式 | **Git 集成**（CF 侧拉仓库 + 执行 `npm run build`） | ①提交 `27d5c5d` 曾加 `wrangler.toml` 并在 `efb3042` 删除；②`58aee0d`「remove package-lock.json to avoid npm version conflicts on Cloudflare」；③`2f06737` 明确写「was failing on Cloudflare's build environment」——只有 Git 集成才会碰到「构建环境」问题 |
| SPA 路由 | `public/_redirects`：`/*  /index.html  200` | 文件内容 |
| 安全头 | **无 `public/_headers`** | BATCH7 已记 |
| 生产分支 | **`master`**（`origin/HEAD -> origin/master`，tip `37661e5`） | `git symbolic-ref` |
| 线上产物 | 旧构建，**不含任何 api 层** | BATCH7：`index-DniHMy8A.js`，`api/*` 计数 0 |

### 1.2 由此推出一条关键结论

**新代码全部不在 `master` 上**：`origin/master` = `37661e5`（只有社交链接改动），而所有反馈/后台/API 代码都在 `feature/feedback-support-system` 且**未推送**（26 个文件差异）。

→ 无论做 A 还是 B，**Pages 要构建到新代码，必须先让代码进入 `master`（或把 Pages 生产分支改成实际分支）**。这是比「加 Functions」更前置的阻塞项，且属于 Git 授权范围，本批未做。

### 1.3 Functions 支持情况

- **任何** Pages 项目都支持 Functions；启用方式就是项目根目录出现 `functions/`。无需改项目类型、无需付费。
- Git 集成项目：`functions/` 必须提交到**被构建的分支**（见 §1.2）。
- 若将来改回 `wrangler pages deploy dist`：`functions/` 需在**执行命令的 cwd**（仓库根），同样可行。
- 需要只读确认的 4 项（本批无凭据，未查）：Framework preset 是否为 Vite/None、Build output 是否 `dist`、Production branch 是否为 `master`、Runtime 的 **Fail open / closed** 设置（见 §6.2）。

---

## 2. 第 2 项：前端 API Base URL 逻辑能否用相对路径 `/api`

### 2.1 现状：**不能直接用**

`src/config/site.ts` 两处等价实现：

```ts
apiBaseUrl: (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/+$/, "")   // :21
export function getApiBaseUrl(): string {                                    // :36-38
  return (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/+$/, "");
}
```

调用方一律拼成 `${base}${path}`，而 `path` 自带 `/api/...` 前缀。问题出在**「空字符串」被赋予了语义**：

| 文件:行 | 代码 | 空 base 的后果 |
|---|---|---|
| `src/api/admin.ts:143-146` | `if (!base) return fail(0, { error: "not_configured" })` | 后台直接返回「尚未配置 API 地址」，**不发请求** |
| `src/api/feedback.ts:225-230` | 同上，`failure("not_configured")` | 工单/反馈全部不可用 |
| `src/api/auth.ts:150-156`、`:194-200` | `if (!API_BASE) return { code: "email_not_configured" }` | 验证码不可用 |
| `src/pages/Support.tsx:72`、`Ticket.tsx:51` | `const apiConfigured = Boolean(getApiBaseUrl())` | 页面显示「未配置」态 |
| `src/pages/Contact.tsx:37,77,152,169,317,349,459,683` | `if (!API_BASE) return` / 条件渲染 | 联系表单降级为「直接发邮件」 |

且 `.replace(/\/+$/, "")` 会把 `"/"` 也压成 `""` —— **没有任何非空写法能得到「空 base」**，所以「相对路径」在当前语义下不可达。

### 2.2 三种改法（按侵入度排序）

| 方案 | 改法 | 改动面 | 评价 |
|---|---|---|---|
| **B-1 零代码（绝对同源 URL）** | 构建时设 `VITE_API_BASE_URL=https://nexora.christina.dpdns.org` | **0 个文件** | 浏览器按**同源**处理（scheme+host+port 全等），不触发预检、Cookie 第一方、Safari 正常。缺点：域名硬编码进包；`*.pages.dev` 预览部署会变成跨站（预览环境后台不可用） |
| **B-2 语义扩展（推荐）** | 新增 `VITE_API_MODE=same-origin`；`getApiBaseUrl()` 仍返回 `""`，新增 `isApiConfigured()`：`mode==="same-origin" \|\| base!==""`；把 5 处 `if (!base)` 改成 `if (!isApiConfigured())`，把 3 处 `Boolean(getApiBaseUrl())` 改成 `isApiConfigured()` | 6 个文件 + 1 个测试 | 语义干净：`""` = 同源，`"https://…"` = 跨站，未设置 = 未配置。预览部署天然可用 |
| B-3 改成固定 `/api` 前缀常量 | 把 base 语义改成「前缀」，调用方去掉 `/api` | 全量改 20+ 处 `path` | 改动最大、回归最贵，不推荐 |

**建议 B-2**。它同时解决 §7 里「预览环境」和「以后换域名」两个麻烦，且 `""` 作为相对基址在 `fetch("/api/...")` 下是合法的（浏览器按当前 origin 解析）。

### 2.3 本地构建产物佐证

`dist/assets/index-BGQsT1gE.js` 扫描结果：

- `alexmike` / `lxi.be`：**0 次**（当前包里根本没有后端地址）
- `/api/admin/auth/verify-code`、`/api/admin/console/mail/overrides` 等 20+ 条路径：**全部存在且带 `/api` 前缀**
- 出现的绝对域名只有 `https://nexora.christina.dpdns.org`（来自 `SITE_CONFIG.url`，用于 canonical/SEO）

→ 说明「路径前缀已经在调用方」，「只差一个能表达同源的基址」。也说明即使采用 B-1 把站点域名写进包，也**没有泄露任何新的内部信息**。

---

## 3. 第 3 项：能否原样转发 `/api/*`（含 GET/POST/OPTIONS/body/响应头/Cookie）

### 3.1 路由形态（官方文档确认）

`functions/api/[[path]].js` → 匹配 `/api` 之后**任意深度**的路径（单层 `[path]` 只匹配一段，双层 `[[path]]` 才是 catch-all）。当前后端共 25 条 `/api/*` 路径，全部落在 catch-all 内，**无需为每条路径建文件**。

### 3.2 本地原型验证（15/15 通过）

原型严格按 Pages Function 的 `onRequest(context)` 形态写，上游是 `127.0.0.1` 的假服务器，验证「语义是否保真」：

```
PASS  POST 状态透传 200                          [200]
PASS  POST body 完整到达上游                     [46 vs 46]
PASS  Cookie 请求头透传                          [nexora_admin=OLD]
PASS  Origin 请求头透传                          [https://nexora.christina.dpdns.org]
PASS  X-Forwarded-For 由 CF-Connecting-IP 注入   [203.0.113.9]
PASS  两条 Set-Cookie 未被合并为一条             [count=2]
PASS  Set-Cookie 属性保真（含 Secure）           [SameSite=Lax; Max-Age=43200; Secure]
PASS  ACAO 已从同源响应中移除                    [null]
PASS  Content-Length 已移除                      [null]
PASS  Cache-Control: no-store 保真                [no-store]
PASS  OPTIONS 204 透传且不因空 body 抛错          [204]
PASS  204 响应无 body
PASS  GET 保留 query string                      [/api/admin/auth/me?x=1]
PASS  GET 不发送请求体                            [0]
PASS  无 Cookie 时上游可达                        [200]
```

> **诚实标注**：这是在 Node 22（undici）上跑出来的，**不是 workerd 运行时**。二者都是 Web 标准 `Request/Response/fetch`，语义等价度很高，但「多条 `Set-Cookie` 是否被合并」在 workerd 上有历史坑，所以部署时必须用真实浏览器复核一次（见 §8 的验收清单）。

### 3.3 实施时必须处理的 5 个细节（原型已验证其必要性）

| # | 细节 | 不处理的后果 |
|---|---|---|
| D1 | **204/205/304 必须用 `new Response(null, …)`** | `new Response(stream, { status: 204 })` 会 **抛 TypeError**（实测：`Response constructor: Invalid response status code 204`）。而 `OPTIONS` 预检恰好是 204 → 整个预检 500 |
| D2 | **多条 `Set-Cookie` 用 `getSetCookie()` 逐条 `append`** | 用 `new Headers(upstream.headers)` 在部分实现里会合并成一条，第二个 Cookie（如未来的 `__Host-` 标记）直接丢失 |
| D3 | **删除 `content-length`、`transfer-encoding` 等逐跳头** | 与重算后的实际长度不一致 → 浏览器截断或挂起 |
| D4 | **出站删 `accept-encoding`，入站视情况删 `content-encoding`** | Apache 若对 JSON 做 gzip，Workers 侧可能出现「body 已解码但头仍声称 gzip」→ 浏览器解析失败。**当前 Express 未启用压缩中间件，但 Apache（`mod_deflate`）可能加**，属必须实测项 |
| D5 | **`Host`、`CF-Connecting-IP`、`CF-Ray` 不得原样转发** | `Host` 会被运行时拒绝或污染上游虚拟主机路由；`CF-*` 头透给源站属信息冗余 |

### 3.4 请求体与限额

| 项 | 值 | 结论 |
|---|---|---|
| 后端 `BODY_LIMIT` | 64kb | 远小于 CF 上限，**不是瓶颈** |
| Pages Functions 请求体上限 | 100 MB（官方 limits） | ✅ |
| 免费档配额 | **100,000 请求/天**，CPU **10ms/次**；**子请求（fetch 到源站）不计费** | 代理只做头部改写，CPU 安全；配额需 `_routes.json` 收窄（§6.2） |
| 子请求数 | 每次调用 1 个 | 远低于上限（50） |

---

## 4. 第 4 项：后端地址能否固定为 `https://alexmike.lxi.be`，前端不暴露

**可以，且这正是方案 B 相对 A 的实质收益之一。**

| 关注点 | 方案 A（现状） | 方案 B（同源代理） |
|---|---|---|
| 后端 URL 出现位置 | **构建进 JS 包**（`VITE_API_BASE_URL` 是编译期常量，任何人打开 DevTools 或下载 bundle 都看得见） | 只在 `functions/` 里，**Function 代码不下发浏览器** |
| 浏览器可见 | `https://alexmike.lxi.be` + 全部 25 条路径 | 只有 `/api/*` |
| 换后端地址的成本 | 重新构建 + 重新发布前端 | 改 Function 常量或 Pages 环境变量，**前端不用重发** |
| 建议写法 | — | `const UPSTREAM = context.env.NEXORA_API_BASE ?? "https://alexmike.lxi.be";`（Pages 环境变量优先，常量兜底） |

**仍会泄露的两个点**（与代理无关，需另行修正）：

1. `GET /api/feedback/meta` 会回传 `site.publicOrigin`（`controllers/feedback.js:146`）——线上现在是 `http://localhost`，BATCH8 已列为 P1。
2. 邮件里的工单链接基于 `PUBLIC_ORIGIN` —— 同样是 `http://localhost`。

→ 代理把「后端地址」藏起来了，但 `PUBLIC_ORIGIN` 这个**前端站点地址**必须同步改对，否则访客与邮件里会看到 `localhost`。

---

## 5. 第 5 项：同源后 Cookie 能否改回 `SameSite=Lax; Secure`，以及 PUBLIC_ORIGIN/CORS/CSRF 要不要动

### 5.1 Cookie：可以，且 `Lax` 是更优解

同源代理后，`Set-Cookie` 由**前端自己的 origin** 下发（浏览器看到的是 `nexora.christina.dpdns.org` 的响应），属**第一方 Cookie**：

| 属性 | 方案 A 需要 | 方案 B 可用 | 说明 |
|---|---|---|---|
| `SameSite` | `None`（唯一可行） | **`Lax`** | 第一方请求 Lax 足够，且**绕开所有第三方 Cookie 拦截**（Safari ITP / Firefox ETP / Edge 跟踪防护） |
| `Secure` | **必须**（None 的前置） | **保留**（HTTPS 站点，无副作用） | 建议保留，不要图省事去掉 |
| `HttpOnly` | 保留 | 保留 | — |
| `Path=/api/admin` | 保留 | **保留**（仍然正确，且继续避免泄露给 `/api/feedback`） | 不需要改成 `/` |
| `Domain` | 不设（host-only） | 不设 | 同源后依然 host-only，正确 |

**结论：`ADMIN_COOKIE_SAMESITE=Lax` + `ADMIN_COOKIE_SECURE=true`**，这是同源模式下最稳的一组。

### 5.2 三个变量各自要不要动

| 变量 | 方案 B 下是否需要改 | 理由 |
|---|---|---|
| `ADMIN_COOKIE_SAMESITE` | **改（`None`→`Lax`，或从 `Lax` 保持不动）** | 见上表。注意线上当前就是 `Lax`，**同源后它恰好变成正确答案**（这也解释了为什么这两个键当初被写成开发值：写配置的人大概率是按「同源」心智模型写的） |
| `ADMIN_COOKIE_SECURE` | **改（`false`→`true`）** | 与 SameSite 无关，纯粹是 HTTPS 站点不该允许明文携带 Cookie。此项与方案 A 完全一致 |
| `PUBLIC_ORIGIN` | **改（`http://localhost`→真实前端域）** | 与 Cookie 无关；影响 ①`/api/feedback/meta` 回传值 ②邮件工单链接 ③CSRF Origin 允许集。**方案 A/B 都必须改** |
| CORS（后端 `cors.js`） | **不用改，可保留** | 同源请求不经过 CORS 判定；保留白名单可作为「直连后端」的退路。建议**保留**而非删除（回滚成本为零） |
| CSRF Origin 校验（`adminSession.js:117-124`） | **不用改** | 同源 POST 的 `Origin` 就是 `https://nexora.christina.dpdns.org`，已在 `BUILTIN_ORIGINS`（`cors.js:18-21`）内 → 直接通过。已由 BATCH7 的 OPTIONS 实测（204 + ACAO）间接印证 |
| `ALLOWED_ORIGINS`（`.env`） | 建议改（补真实两个 origin） | 目前只有 `http://localhost:5173`，靠代码兜底；属配置债，不阻塞 |

**关键洞察**：方案 B 把「必须 `None`」这个原本无法回避的硬约束**变回可选**，于是 BATCH8 里那个「只改一半就静默丢 Cookie」的地雷也随之消失——同源模式下哪怕误写成 `None; Secure` 也仍然能用（只是没必要）。

### 5.3 代理侧必须做的一件事：不要改写 Origin

代理**应当原样透传** `Origin` 与 `Cookie`，**不要**把 `Origin` 改成上游地址、也不要删。原因：

- 透传 `Origin`：后端 CSRF 校验直接命中 `BUILTIN_ORIGINS`，零改动；
- 若改成 `https://alexmike.lxi.be`，则命中 `PUBLIC_ORIGIN`（当前是 `http://localhost`）→ **CSRF 403**，反而把 BATCH8 的问题放大；
- 删 `Origin` 会让 `requireAdminCsrf` 走「无 Origin 跳过 Origin 校验」分支，安全性降一档。

---

## 6. 第 6 项：与现有构建流程的冲突风险

### 6.1 不会冲突的部分

| 项 | 判定 |
|---|---|
| `functions/` 是否会进 `dist` | ❌ 不会。Vite 只打包 `src/` + 拷贝 `public/`；`functions/` 在项目根，不被 `vite build` 触碰 |
| 构建命令是否需要改 | ❌ 不需要，仍为 `vite build` |
| `tsc` 是否会编译 `functions/` | ❌ 构建脚本已不含 `tsc -b`（`2f06737` 移除）；`tsconfig.app.json` 只 include `src` |
| 是否引入 npm 依赖 | ❌ 不需要（Function 只用 Web 标准 API）→ 与「CF 侧 `npm install` 无 lock」的现状零交互 |
| SPA 路由 | ✅ `/api/*` 无 React Router 路由，不冲突 |

### 6.2 会冲突/必须处理的 4 项

| # | 风险 | 机制（官方文档原文要点） | 处理 |
|---|---|---|---|
| **R1** | **`_redirects` 对 Functions 路由不生效** | 「Redirects defined in the `_redirects` file are **not applied** to requests served by Pages Functions, even if the Function route matches」 | 这是**好事**：`/api/*` 不会再被 `/* /index.html 200` 吞成 HTML。但也意味着**不能靠 `_redirects` 给 `/api/*` 加任何规则**，一律写在 Function 里 |
| **R2** | **不加 `_routes.json` → 全站请求都调用 Function** | 「once you add Functions on a Pages project, **all requests by default will invoke your Function**」 | 必须新增 `_routes.json`：`{"version":1,"include":["/api/*"],"exclude":[]}`，把静态资源排除在计费外（静态请求本身免费且不计配额） |
| **R3** | **配额耗尽「fail open」→ `/api/*` 回落成 HTML 200** | 免费档可配 Fail open / closed；fail open 时静态资源继续服务 | ①建议设为 **Fail closed**；②前端加「响应必须是 JSON」的防御（`readJson` 已 try/catch，但会退化成 `unknown` 错误，需给出可读文案）；③monitor 100k/day 用量 |
| **R4** | **`_routes.json` 必须落在构建目录（`dist`）** | 「It should be placed in the build directory」 | 放 `public/_routes.json`，由 Vite 拷贝到 `dist` 根（与现有 `_redirects`、`robots.txt` 同一机制） |

补充：`_routes.json` 限制「至少 1 条 include、include+exclude ≤ 100 条、每条 ≤ 100 字符」——本方案 1 条 include，完全在限内。

### 6.3 一个容易被忽略的前置阻塞

`origin/master` 停在 `37661e5`，**不含任何新代码**；Pages 生产分支为 `master`。

→ 若只在本地/feature 分支加 `functions/`，**线上永远不会生效**。必须先把代码合入 `master` 并推送（Git 授权事项，本批未做）。

---

## 7. 第 7 项：方案 A 与方案 B 逐项对比

| 维度 | **A. 跨站直连 + `SameSite=None; Secure`** | **B. Cloudflare 同源代理 + `SameSite=Lax; Secure`** |
|---|---|---|
| 改动量（前端） | 0 个文件（仅构建变量） | 6 个文件（`site.ts`、`admin.ts`、`feedback.ts`、`auth.ts`、`Support.tsx`、`Ticket.tsx`）+ 测试 |
| 改动量（后端） | 2 行 `.env` | 2 行 `.env` + **1 处信任链**（`app.js:31` `trust proxy`） |
| 改动量（Cloudflare） | 0 | 新增 `functions/api/[[path]].js` + `public/_routes.json` + 项目设置 |
| **Safari / iOS** | ❌ **完全不可用**（ITP 阻断第三方 Cookie） | ✅ 正常 |
| Firefox（ETP 严格） | ❌ 不可用 | ✅ 正常 |
| Edge / Brave | ⚠️ 视跟踪防护设置 | ✅ 正常 |
| Chrome | ✅ 可用（现状默认允许三方的策略多次回退） | ✅ 正常 |
| CSRF 防护强度 | 依赖 `X-CSRF-Token` + Origin（Origin 一定存在） | 同左，**不降级** |
| Cookie 泄露面 | `None` 意味着任何站点发起的请求都可携带（靠浏览器 + CSRF 兜底） | `Lax` 收窄到顶级导航，面更小 |
| 预检开销 | 每个 POST/PATCH 一次 OPTIONS（含跨站往返） | **同源无预检**，少一个 RTT |
| **后端地址暴露** | 打包进 JS | 只在服务端 Function 内 |
| 新增单点 | 无 | Cloudflare Function（配额、fail-open 行为） |
| 新增延迟 | 0 | +1 跳（CF edge → LXI），通常 <100ms |
| **休眠问题** | ❌ 仍 45s 冷启动 | ❌ **同样不解决** |
| 回滚成本 | 改回 2 行 `.env` + 重启 | 回滚到上一个 Pages 部署（1 分钟，官方保留 100 个部署/30 天） |
| 与 `PUBLIC_ORIGIN` 修正的关系 | 必须改 | 必须改 |
| 综合 | **能跑，但 Safari 必挂、地址暴露、预检多一跳** | **更正确，代价是 6 个文件 + 1 处信任链** |

### 7.1 一个被低估的差异：限流

后端 `app.js:31` 硬编码 `app.set("trust proxy", 1)`。

- **当前**：浏览器 → Apache → Express。Apache 在 `X-Forwarded-For` 里写入真实客户端 IP，`trust proxy=1` 跳过本机 Apache，`req.ip` = 真实 IP ✅
- **方案 B**：浏览器 → CF Function（`fetch` 到源站）→ Apache → Express。链变长，`req.ip` 会退化成 **Cloudflare 出口 IP**

后果（按现有默认值）：`feedbackRateLimitPerIp=5/10min`、`rateLimitPerIp=3/10min`、`emailSendRateLimitPerIp=10/h` —— 这些会变成**全站共享桶**，正常用户很快互相踩到 429。

**这是方案 B 唯一的后端硬改动**，两种解法：

| 解法 | 做法 | 代价 |
|---|---|---|
| B-1（推荐） | Function 用 `CF-Connecting-IP` 覆盖 `X-Forwarded-For`；后端把 `trust proxy` 改为 2 或改用显式「信任 CF 网段 + 取最左未信任地址」 | 后端 1 行 + 需验证 Apache 是否追加 |
| B-2 | 不改后端，接受共享限流 | 不可接受（限流实际失效） |

> 注：无论哪种解法都必须**实测** Apache 对 `X-Forwarded-For` 的追加行为（`mod_proxy_http` 默认会追加），否则「信任跳数」算不准。

---

## 8. 第 8 项：实施顺序、文件清单、部署风险、回滚

### 8.1 实施顺序（8 步，前 3 步与方案 A 共用）

| 步 | 内容 | 依赖 | 可回滚性 |
|---|---|---|---|
| **0** | **前置**：把 `master` 更新到含新代码的状态（或把 Pages 生产分支指向实际分支） | Git 授权 | 强（`git revert` / 分支保护） |
| **1** | 改后端 `.env` 三键（`SECURE=true`；`SAMESITE` 按 §5 定；`PUBLIC_ORIGIN` 真实域）→ 重启 → L1–L4 验证 | BATCH8 方案 | 强（`cp .env.bak` + 重启，<3min） |
| **2** | 后端修信任链（`trust proxy`）——**与步 1 分开做**，便于定位 | 需先实测 Apache XFF 行为 | 强（改回 1 行） |
| **3** | 前端 B-2：新增 `isApiConfigured()`、改 5+3 处守卫、`vite.config.ts` 加 `server.proxy`（本地开发用） | — | 强（分支回滚） |
| **4** | 新增 `functions/api/[[path]].js`（按 §3.3 的 D1–D5 实现） | 步 3 | 强（删除文件即停用） |
| **5** | 新增 `public/_routes.json`：`{"version":1,"include":["/api/*"],"exclude":[]}` | 步 4 | 强 |
| **6** | 本地验证：`vite build` 产物含 `_routes.json`；用 `wrangler pages dev dist` 本地起 Functions 跑 §8.3 清单（需装 wrangler，属新增依赖，需授权） | 步 4-5 | — |
| **7** | 发布 Pages（**需单独授权**）→ 线上验收 §8.3 → 观察 24h 配额与错误率 | 步 6 | 强（回滚到上一部署） |

### 8.2 修改文件清单（**本批未创建任何文件**）

| 文件 | 类型 | 内容 |
|---|---|---|
| `functions/api/[[path]].js` | 新增 | catch-all 代理：URL 拼接、头清理、`getSetCookie` 逐条透传、null-body 状态特判、`CF-Connecting-IP` → `X-Forwarded-For` |
| `public/_routes.json` | 新增 | `{"version":1,"include":["/api/*"],"exclude":[]}` |
| `src/config/site.ts` | 改 | 新增 `isApiConfigured()`；`getApiBaseUrl()` 语义不变（`""` = 同源） |
| `src/api/admin.ts` | 改 | `if (!base)` → `if (!isApiConfigured())` |
| `src/api/feedback.ts` | 改 | 同上 |
| `src/api/auth.ts` | 改 | `if (!API_BASE)` → 同上（2 处） |
| `src/pages/Support.tsx` | 改 | `Boolean(getApiBaseUrl())` → `isApiConfigured()` |
| `src/pages/Ticket.tsx` | 改 | 同上 |
| `vite.config.ts` | 改（可选） | `server.proxy['/api'] → http://localhost:3000`，仅本地开发 |
| `backend/src/app.js` | 改（步骤 2） | `trust proxy` 跳数 |
| `.env`（LXI） | 改（步骤 1） | 三键 |
| 测试 | 新增/改 | `isApiConfigured()` 两态；Function 的 D1/D2 特判可用纯函数单测 |

> **未列入**：`public/_headers`（BATCH7 提到过，与本方案无关，避免混批）、`_redirects`（R1 已说明 Functions 路由不受其影响，**不要动它**）。

### 8.3 验收清单（发布后逐项过，全部只读）

| # | 检查 | 通过标准 |
|---|---|---|
| V1 | 浏览器 DevTools → Network，登录请求 | `POST /api/admin/auth/verify-code` 为 **same-origin**（无 `Access-Control-*` 相关 preflight），响应头含两条 `Set-Cookie` |
| V2 | Application → Cookies | `nexora_admin` 的 `SameSite=Lax`、`Secure` 勾选、`Path=/api/admin`、`Domain` 为空 |
| V3 | 刷新后台页面 | `GET /api/admin/auth/me` 200（**这一步是方案 A 永远过不了的**） |
| V4 | `OPTIONS /api/admin/auth/verify-code` | 204，且**不是** 500（验证 D1 特判生效） |
| V5 | 响应头 gzip 检查 | `curl --compressed` 与浏览器均能正常解析 JSON（验证 D4） |
| V6 | 静态资源 | 首页/`/assets/*` 不经过 Function（Cloudflare 面板看 Functions 请求数只随 API 增长，验证 R2） |
| V7 | 后端 `req.ip` | 后端日志/限流键显示真实客户端 IP，而非 Cloudflare 出口 IP（验证 §7.1） |
| V8 | 配额 | 当日 Functions 请求数远低于 100k（预期：只有 API 流量） |

### 8.4 部署风险与对策

| 风险 | 概率 | 影响 | 对策 |
|---|---|---|---|
| `_routes.json` 漏加 → 全站计费 | 中 | 配额耗尽 → fail open → `/api/*` 返回 HTML 200 | 构建后 `ls dist/_routes.json` 断言；CI 加一条检查 |
| 204 特判遗漏 | 高（若不看本报告） | 预检 500，所有 POST 失败 | 原型已证明必须特判；加单测 |
| `Set-Cookie` 被合并 | 中 | 只保留一个 Cookie，登录态异常 | 显式 `append` 每条；V1/V2 验收 |
| Apache gzip + `content-encoding` 冲突 | 中 | JSON 解析失败 | V5；必要时删 `content-encoding` |
| 限流退化为全局桶 | **高** | 正常用户 429 | 步 2 信任链修正 + V7 |
| Pages 构建分支不含新代码 | **高**（现状即如此） | 部署成功但线上没变化 | 步 0 前置 |
| LXI 免费档休眠 | 确定 | 冷启动 45s > 客户端 30s | 提高 `AbortSignal.timeout`（如 90s）+ 前端友好提示；根治需付费常驻 |

### 8.5 回滚方案

| 层级 | 动作 | 时间 |
|---|---|---|
| L1 Cloudflare | Dashboard → Deployments → 选上一个生产部署 → **Rollback**（官方保留最近 100 个 / 30 天） | ~1 min |
| L2 Cloudflare（更彻底） | 删除 `functions/` 与 `_routes.json` 后重发；或把 `_routes.json` 改成 `include: ["/__disabled/*"]` 让 Function 永不命中 | ~3 min |
| L3 后端 | `cp -p .env.bak.<stamp> .env` + 重启（BATCH8 §7.4） | ~3 min |
| L4 前端 | 回滚到上一个 Pages 部署即可，**本地代码无需 revert**（旧包不依赖新逻辑） | 同 L1 |
| 组合回滚顺序 | **先 L1（让浏览器恢复直连）→ 再 L3（恢复 Cookie 属性为跨站可用 `None; Secure`）** | ~5 min 全恢复 |

注意：若只回滚 L1 而不回滚 L3，前端包内若已是「相对路径」会打到同源 `/api/*` 而 Function 已下线 → 404。所以 **L1 与 L3 必须成对回滚**，或先把前端包回滚（旧包是绝对地址/未配置态，最安全）。

---

## 9. 本批未能验证的事项（需授权或需控制台）

| 事项 | 原因 | 影响 |
|---|---|---|
| Pages 项目设置（preset / 生产分支 / Fail open 设置 / compatibility date） | 无 Cloudflare 凭据，且禁止操作 | 影响 R3 与步 0 的具体做法 |
| `nexora.christina.dpdns.org` 是「Pages 自定义域」还是「Worker 路由」 | 同上 | 若是 Worker 路由，`functions/` 方案不适用，需改 Workers 实现 |
| workerd 下多条 `Set-Cookie` 的实际行为 | 需真实部署 | 已用 `getSetCookie()` 显式 append 规避 |
| Apache 对 `X-Forwarded-For` 的追加行为 | 需读 Apache 配置（`mod_proxy_http` 默认追加，但需确认 `ProxyPreserveHost`/`RemoteIPHeader`） | 决定 `trust proxy` 的具体跳数 |
| LXI 休眠期间的连接行为（45s 内是否返回 5xx） | 需真实冷启动观测 | 影响超时与重试策略 |

---

## 10. 与 BATCH8 的关系（避免重复劳动）

| BATCH8 结论 | 在方案 B 下的变化 |
|---|---|
| C1 `SameSite=Lax` → 跨站 401（P0） | 若走方案 B，`Lax` **从缺陷变成正确值**；但 `SECURE` 仍须改 `true` |
| C2 只改一半会静默丢 Cookie（P0） | 同源模式下此雷自然消失（仍建议成对配，防以后回退到方案 A） |
| C3 `PUBLIC_ORIGIN=http://localhost`（P1） | **两方案都必须改**，与代理无关 |
| C4 `ALLOWED_ORIGINS` 只有 localhost（P2） | 方案 B 下 CORS 不再参与，但建议仍补齐（保留直连退路） |
| C5 无配置校验（P2） | 方案 B 降低了误配后果，校验仍值得加 |
| C7 每个 GET 触发预检 + 30s 超时（P3） | **预检消失**（同源）；**超时问题加剧**（多一跳 + 冷启动），必须调大 |

---

## 11. 建议的决策顺序

1. **先做与方案无关的两件事**：`PUBLIC_ORIGIN` 修正（C3）+ `ADMIN_COOKIE_SECURE=true`（C2 的一半）。这两项在 A/B 下都正确，且是 BATCH8 已论证的低风险改动。
2. **再选路线**：
   - 若「马上要在 Chrome 上验收后台」→ 走 A，`SAMESITE=None`，30 分钟内可验完；
   - 若「要 Safari 可用 / 不想把后端地址写进包 / 接受 6 个文件改动」→ 走 B。
3. **无论选哪条，休眠问题都独立存在**：验收时必须把前端超时调到 ≥90s，否则冷启动会伪装成「代理失败」。
4. **方案 B 的步 0（master 更新）不能跳过**，否则部署成功但线上无变化，是最容易浪费一整轮排查的坑。

---

**本批到此结束，未做任何变更，等待审核与下一步授权。**
