# BATCH41-A — Nexora 生产环境配置修复准备（只读分析）

- 执行时间：2026-12-13 20:05–20:40（+0800）
- 分支：`feature/feedback-support-system`，HEAD `46fdc5bad7dc211d72d0396ea64bde4f52514d8d`，master `37661e55091ccf7d1a1edfa0e4aae6c1808b45e5`
- 性质：**修改准备 + 影响分析**。未修改任何源码、模板、`.env`、数据库；未重启/唤醒 LXI；未 SSH 登录生产；未发送邮件；未调用生产写接口；**生产请求 0 次**
- 唯一的"执行"是两段**本地离线** Node 校验（临时 `DB_PATH` 指向系统临时目录，无网络、无生产 DB、无副作用），用于取得目标 Cookie 头与 CORS 判定结果
- 本批不合并 PR、不部署 Cloudflare Pages、不改 DNS

---

## 0. 结论摘要

| # | 问题 | 结论 | 级别 |
|---|---|---|---|
| 1 | 四个变量的读取链是否清楚 | **清楚**：`config/index.js:106-119,158-163`；优先级 **面板注入 env > `.env` > 代码默认**（`dotenv.config()` 默认不覆盖已存在变量，`:25`） | — |
| 2 | `ALLOWED_ORIGINS` 显式写两正式域后是否仍合并 `BUILTIN_ORIGINS` | **仍然合并**（`cors.js:24` 无条件 `Set` 并集）。净效果**不是"新增白名单"，而是"移除 `http://localhost:5173`"**——两个正式域本来就由 builtin 兜底 | — |
| 3 | 是否影响开发/测试 | **不影响**。6 个测试文件各自 `process.env.ALLOWED_ORIGINS=...` 钉死；`backend/.env.example` 保持 localhost。唯一受影响场景：用生产 env 文件在本地跑后端 | — |
| 4 | `PUBLIC_ORIGIN` 改动是否破坏正常管理员请求 | **不破坏**。它不进 CORS，只进 `requireAdminCsrf` 的 Origin 允许集；改后 `http://localhost` 被移出，两个正式域（含 custom + pages.dev）仍在集内 | — |
| 5 | `ADMIN_COOKIE_SAMESITE=None` 是否应设置 | **在当前"跨站直连"架构下必须设**，否则 Cookie 根本不随跨站 `fetch` 发送（现状即 401）。但它是**必要条件而非充分条件** | P1 闭合手段 |
| 6 | `ADMIN_COOKIE_SECURE=true` 是否应设置 | **必须**，且必须与 `None` 同时设：`SameSite=None` 缺 `Secure` 会被 Chrome/Edge 直接丢弃 | P1 闭合手段 |
| 7 | `None` 是否等于"登录一定可用" | **不等于**。Safari / iOS 全系（WebKit）默认拦截第三方 Cookie，`None` 无效；Chrome 无痕或用户关闭第三方 Cookie 亦丢弃。**登录可用性必须绑定浏览器矩阵验收** | P2 |
| 8 | LXI 现行配置管理方式 | 应用根 `/workspace/apps/nexora-test/.env`（600，639 B，存在）+ **面板注入 env**（`PORT=8000`、`NODE_ENV=production` 只能来自面板）。改 `.env` **不保证**生效 | — |
| 9 | 修改计划是否成型 | **已成型**：4 行 env + 1 次重启（单独授权）+ 5 项验证（含 1 项免登录判别法）+ 明确回滚 | — |
| 10 | `trust proxy=1` / XFF | **本批不动**，保留独立风险项 R-1；判据仍是 Apache access_log 中 `203.0.113.9` 的 XFF 形态 | P1（条件性） |

**本批新增 P0/P1：0 项。** 新增 P2 ×2、P3 ×2、INFO ×1，另确认 1 项**架构债**（模板 `Lax` 与生产拟设 `None` 冲突）。

---

## 1. 范围、方法与证据分级

### 1.1 读取（只读）

| 文件 | 关注点 |
|---|---|
| `backend/src/config/index.js` | `optional()/bool()/int()` 语义、四变量默认值、`isProduction` |
| `backend/src/middleware/cors.js` | `BUILTIN_ORIGINS`、并集、`credentials`、匹配算法 |
| `backend/src/middleware/adminSession.js` | `sessionCookie()/clearSessionCookie()`、CSRF Origin 集、`requireAdminCsrf` |
| `backend/src/app.js` / `src/index.js` | `trust proxy`、启动日志字段 |
| `backend/src/routes/adminAuth.js` | 唯一两处 `Set-Cookie`、logout 走 CSRF |
| `backend/src/routes/adminConsole.js` | 写请求统一过 `requireAdminCsrf` |
| `backend/src/controllers/feedback.js:146` | `publicOrigin` 对外回传点 |
| `deploy/env.production.example` / `backend/.env.example` | 模板口径（B 方案 → `Lax`） |
| `backend/test/*.test.js` | 是否依赖生产 env 值（结论：不依赖） |
| `.gitignore` / `backend/.gitignore` | `.env`、`.env.*` 均被忽略（备份文件不会被误提交） |

### 1.2 本地离线执行（2 段，无生产影响）

- 段 1：以目标值/推断值分别导入 `adminSession.js`，打印 `sessionCookie()` 结果 → 得到精确 `Set-Cookie`
- 段 2：以目标 `ALLOWED_ORIGINS` 构造 `buildCorsOptions()`，对 5 个 Origin 逐个判定
- 两段均设 `DB_PATH=<系统临时目录>/x.db`，未触碰仓库 `backend/data`、未触碰生产 DB

### 1.3 证据分级

`[V]` 已验证（代码/实测/官方文档）｜`[I]` 强推断｜`[U]` 未验证（需人工/面板确认）

---

## 2. A. 四个变量的精确读取链

### 2.1 定义与默认值

| 变量 | 读取方式（行号） | 代码默认值 | 解析细节 | 生效位置 |
|---|---|---|---|---|
| `ALLOWED_ORIGINS` | `optional(..., "http://localhost:5173")` `:106-109` | `http://localhost:5173`（**单值**） | 逗号分隔 → `trim` → 去**尾随**斜杠 → 丢空项；**空字符串回落默认** | CORS 白名单（并集）；admin CSRF Origin 集 |
| `PUBLIC_ORIGIN` | `optional(..., "https://nexora.christina.dpdns.org")` `:116-119` | 该正式域 | 仅去尾随斜杠；**空字符串回落默认** | `GET /api/feedback/types` 的 `site.publicOrigin`；admin CSRF Origin 集 |
| `ADMIN_COOKIE_SAMESITE` | `optional(..., isProduction ? "None" : "Lax")` `:160-163` | 生产 `None` / 开发 `Lax` | **原样透传**：无枚举校验、无大小写规范化 | `Set-Cookie` 的 `SameSite=` |
| `ADMIN_COOKIE_SECURE` | `bool(..., isProduction)` `:159` | 生产 `true` / 开发 `false` | `1/true/yes/on` → true（不区分大小写）；其余字符串 → **false** | 决定是否追加 `Secure` |
| （关联）`ADMIN_COOKIE_NAME` | `optional(..., "nexora_admin")` `:158` | `nexora_admin` | — | Cookie 名 |

关键点：
- `optional()` 只做 `trim`。**值里带引号不会被剥离**（面板注入路径尤其要注意），带尾随空格会被 trim（安全）。
- `bool()` 对 `"false"`/`"0"`/`"no"` 一律返回 **false**，不报错；拼错成 `"ture"` 也会静默变 false → 生产会**静默丢 `Secure`**（P3）。
- `SameSite` 无校验：写成小写 `none` 会**原样**输出 `SameSite=none`（已实测，见 §7.4），浏览器按无效值处理 → 回退 `Lax`，跨站静默失效。**必须写 `None`（首字母大写）**。

### 2.2 优先级：三层，且第二层会被第一层"空值遮蔽"

```
① 面板/LXI 注入的 process.env   ← 最高（启动时已存在）
② /workspace/apps/nexora-test/.env ← dotenv.config() 读取，【不覆盖】①
③ 代码默认值                    ← ①② 都没有时
```

`[V]` `config/index.js:25` 为 `dotenv.config({ path })`，未传 `override: true` → dotenv 官方语义：**已存在的键不覆盖**。
`[I]` 由此可解释面板日志 `cors allow-list: http://localhost:5173`：`ALLOWED_ORIGINS` 在①和②中都不存在（或②为空），落到③。

⚠️ **空值遮蔽陷阱**：若面板里定义了 `ALLOWED_ORIGINS=`（空串），`process.env` 中该键**已存在**（值为空），dotenv 不会写入 `.env` 的值 → `optional()` 看到空串 → 回落代码默认。即"面板留空"≠"让 `.env` 接手"，而是"用代码默认"。`[V]`（依据 `optional()` 实现与 dotenv 语义）

### 2.3 相互影响

| 组合 | 结果 |
|---|---|
| `SameSite=None` + `Secure=false` | 浏览器**丢弃** Cookie（Chrome/Edge 明确拒绝）→ 登录后仍 401 |
| `SameSite=None` + `Secure=true` + 纯 HTTP 访问 | Cookie 不下发（`Secure` 只在 HTTPS 发送）→ 登录后仍 401 |
| `SameSite=Lax` + 跨站 `fetch(credentials:"include")` | Cookie **不随请求发送** → 当前生产的实际故障（BATCH38-B1 P1-2） |
| `ALLOWED_ORIGINS` 缺前端域 | CORS 预检不过 → 前端连 API 都调不到（builtin 已兜住两个正式域） |
| `PUBLIC_ORIGIN` 错但 `ALLOWED_ORIGINS` 对 | CORS 正常；仅 CSRF Origin 集多/少一项 + 邮件/元数据链接错 |
| `ALLOWED_ORIGINS` 对但 `PUBLIC_ORIGIN` 错 | CSRF 集仍含前端域（来自 ALLOWED/builtin）→ 管理员可用；仅元数据对外值错 |

---

## 3. B. `ALLOWED_ORIGINS` 并集与开发/测试影响

### 3.1 并集是无条件的 `[V]`

`cors.js:24`：`new Set([...config.allowedOrigins, ...BUILTIN_ORIGINS])`。`BUILTIN_ORIGINS` 硬编码两个正式域（`:18-21`），**不受 env 影响**。因此显式写两正式域后：

| 集合 | 变更前（生产实际） | 变更后（目标） |
|---|---|---|
| CORS 白名单 | `{localhost:5173}` ∪ `{custom, pages.dev}` = 3 项 | `{custom, pages.dev}` ∪ 同两项 = **2 项** |
| 净变化 | — | **删除 `http://localhost:5173`**；两个正式域无变化 |

`[V]` 本地离线实测（目标 env 下 5 个 Origin 的判定）：

```
ALLOW https://nexora.christina.dpdns.org
ALLOW https://nexora-lfb.pages.dev
DENY  http://localhost:5173
DENY  https://a3dbd118.nexora-lfb.pages.dev     ← 预览哈希子域，精确匹配不覆盖
DENY  https://evil.example
```

**结论**：写这两项属于"**负向清理 + 让启动日志说真话**"，不是"开通能力"。其价值有三：① 移除带 `credentials:true` 的本机来源（BATCH40 C-2）；② 启动日志 `cors allow-list:` 从此反映真实生产集（`index.js:22`，可作为验证锚点）；③ 即使将来 `BUILTIN_ORIGINS` 被改动，env 仍是显式声明。

### 3.2 对开发与测试的影响：无

- `backend/.env.example:41` 保持 `http://localhost:5173,http://127.0.0.1:5173`，本地开发走自己的 `.env`，与生产 env 无关。`[V]`
- 测试**自行钉死** env：`api.test.js:19`、`infra.test.js:18`、`contact-proof.test.js:19`、`feedback-api.test.js:22`、`rateLimit.test.js:20`、`adminDisabled.test.js:20` 均 `process.env.ALLOWED_ORIGINS = "http://localhost:5173"`。`infra.test.js:85`（断言 localhost 被回显）与 `:95`（断言两正式域免配置可用）都建立在这些钉死值上 → **不受生产 env 影响**。`[V]`
- 唯一风险场景：有人拿生产 env 文件在本地起后端 → 本地前端 5173 会被拒。属操作纪律问题，不是配置缺陷。
- 已知缺口不变：Pages **预览哈希域**依旧被拒（BATCH40 C-4，P3/INFO），本批不处理。

---

## 4. C. `PUBLIC_ORIGIN` 与 Admin CSRF 的影响面

### 4.1 消费点仅两处 `[V]`

| 位置 | 用途 | 是否鉴权相关 |
|---|---|---|
| `controllers/feedback.js:146` | `GET /api/feedback/types` 回传 `site.publicOrigin` | 否（信息/链接语义） |
| `middleware/adminSession.js:66` | 并入 `ALLOWED_ORIGINS` 集合（CSRF Origin 校验） | **是**（纵深防御） |

不参与：CORS 白名单（`cors.js:24` 不含 `publicOrigin`）、Cookie 生成、前端拼接（前端未消费该字段）。

### 4.2 CSRF Origin 校验的确切触发条件 `[V]`（`adminSession.js:114-134`）

```
if (req.admin?.auth !== "session") return next();      // Bearer 通道跳过
origin = req.get("origin")
if (origin && origin ∉ 允许集) → 403 csrf_failed
if (!csrfMatches(session, X-CSRF-Token)) → 403 csrf_failed
```

- 只作用于 **session 通道的写请求**（`adminConsole.js:25-28` 对非 GET/HEAD/OPTIONS 统一拦截；`adminAuth.js:119` logout 单独挂）
- **无 `Origin` 头时直接放行**（非浏览器客户端），安全性由 `X-CSRF-Token` 兜底 → 既有残余风险，本批未引入、未改变

### 4.3 改后是否破坏正常管理员 `[V]`

| 管理员入口 | 写请求携带的 `Origin` | 新允许集 `{custom, pages.dev, custom}` | 结果 |
|---|---|---|---|
| `https://nexora.christina.dpdns.org` | 同值 | 命中 | ✅ 通过 |
| `https://nexora-lfb.pages.dev` | 同值 | 命中（builtin） | ✅ 通过 |
| `https://<hash>.nexora-lfb.pages.dev`（预览） | 同值 | 不命中 | ❌ 403（**既有**，非本批新增） |
| 本机 `http://localhost:*` 页面 | 同值 | **不再命中**（改前因 `PUBLIC_ORIGIN=http://localhost` 而命中） | ❌ 403（**预期收紧**） |

结论：**正常管理员（从两个正式域之一进入）不受影响**；改动的实质是把"本机任意端口页面"从 CSRF Origin 允许集里剔除（闭合 BATCH40 C-3）。

---

## 5. D. 管理员 Cookie 属性与跨站行为

### 5.1 精确构造 `[V]`（本地离线实测，非生产）

目标值（`NODE_ENV=production`、`SAMESITE=None`、`SECURE=true`、TTL=43200）：

```
nexora_admin=<token>; HttpOnly; Path=/api/admin; SameSite=None; Max-Age=43200; Secure
清除：nexora_admin=; HttpOnly; Path=/api/admin; SameSite=None; Max-Age=0; Secure
```

当前生产推断值（`SAMESITE=Lax`、`SECURE=false`）：

```
nexora_admin=<token>; HttpOnly; Path=/api/admin; SameSite=Lax; Max-Age=43200
```

### 5.2 属性逐项判定

| 属性 | 目标值 | 判定 |
|---|---|---|
| `HttpOnly` | 有 | ✅ 前端 JS 不可读（`admin.ts` 全文件不触碰 Cookie） |
| `Path=/api/admin` | 固定 | ✅ 只随 `/api/admin/*` 发送，缩小暴露面；⚠️ 也导致**无法使用 `__Host-` 前缀**（该前缀要求 `Path=/`），故不采用 |
| `SameSite=None` | 需设 | ✅ 跨站发送的前提；⚠️ 无 `Secure` 时被浏览器丢弃 |
| `Secure` | 需设 | ✅ 公网入口为 HTTPS（已观测 HSTS）；⚠️ 若用 `http://alexmike.lxi.be` 访问则 Cookie 不发，表现为"登录无效" |
| `Domain` | **无**（host-only） | ✅ 绑定 `alexmike.lxi.be`，不下发子域，不与 `dpdns.org`/`pages.dev` 共享 |
| `Max-Age` | `ADMIN_SESSION_TTL_SECONDS`（43200） | 滑动续期由 DB 控制；绝对上限 7 天 |
| `Partitioned` | **无** | ⚠️ 见 5.4（可作为后续强化，需改代码） |
| 前缀 | 无 `__Host-`/`__Secure-` | 可接受；`__Host-` 与 `Path=/api/admin` 互斥 |

### 5.3 跨站定性：这是**第三方 Cookie**，不是"设了 None 就行"

- 前端 `https://nexora.christina.dpdns.org`（或 `*.pages.dev`）与 API `https://alexmike.lxi.be` 属**不同可注册域** → 请求为 cross-site
- `admin.ts` 全部请求 `credentials: "include"`（`:158`）→ 该 Cookie 在浏览器视角是**第三方 Cookie**
- `SameSite=None; Secure` 只解决"**允许**跨站携带"，不解决"**浏览器是否允许存储第三方 Cookie**"

### 5.4 浏览器矩阵（2026-12，含来源）

| 浏览器/模式 | 第三方 Cookie 策略 | 本方案结果 |
|---|---|---|
| Chrome / Edge 桌面**默认** | 仍允许第三方 Cookie（Google 2024-07 放弃强制淘汰，2025-04 确认不推独立授权弹窗；2025-10 起陆续退役 Privacy Sandbox API） | ✅ 预期可用（**主要验收目标**） |
| Chrome 无痕 / 用户手动"阻止第三方 Cookie" / 企业策略 | 拦截 | ❌ Cookie 被丢弃 → **登录页看似成功、随后全 401** |
| Firefox 默认（Total Cookie Protection，按顶级站点分区） | 第三方 Cookie 被**分区**而非全禁；ETP 严格模式可能拦 | ⚠️ 预期可用（同一顶级站点内），**需实测**；关闭标签后分区数据可能被清理 |
| Safari（macOS/iOS，ITP） | **默认拦截第三方 Cookie**；`SameSite=None` 无效 | ❌ **不可用**（Safari 26.2+ 才支持 CHIPS，且见下） |
| iOS 上所有浏览器（Chrome/Edge/Firefox iOS，均为 WebKit） | 同 Safari | ❌ 不可用 |
| Brave | 分区存储，离开站点/关闭标签后清理 | ⚠️ 可用但**会话短命** |

> 说明：上表"Chrome 默认允许"依据 2026 年多份第三方统计与 Google 官方调试文档；Safari/Firefox 默认拦截或分区依据 cookiestatus 汇总。**本节结论必须用真实浏览器验收确认，不得以文档代替实测。**

### 5.5 结论（本批最需要注意的一条）

> **`SameSite=None; Secure` 是跨站登录的"必要非充分条件"。**
> 在 Chrome/Edge 桌面默认配置下预期可用；在 Safari、iOS、Chrome 无痕、关闭第三方 Cookie 的用户上**仍会失败**，且失败形态是"登录接口 200、后续请求 401"，容易被误判为后端 bug。

因此本批的验收口径必须写成：**"Chrome/Edge 桌面（默认设置）管理后台可用"**；Safari/iOS 明确列为**已知不支持**，或作为选择长期方案 B 的理由。

### 5.6 三个可选强化（**仅报告，不实施**）

| 选项 | 内容 | 代价 | 评价 |
|---|---|---|---|
| D-1 `Partitioned`（CHIPS） | `Set-Cookie` 追加 `Partitioned`，使 Cookie 在"拦截未分区第三方 Cookie"的浏览器里仍可用（按顶级站点分区） | 改 `adminSession.js` + 测试；需 `SameSite=None; Secure` | 能救 Chrome（关 3PC 时）、Firefox 141+、Safari 26.2+；但 **WebKit 在 macOS Sequoia 的 Safari 26.2 有已知缺陷（bug 329780）**，不能作为保证。可作 B 之前的过渡强化 |
| D-2 同源代理（方案 B） | Pages Functions `/api/*` 反代到后端 → 第一方 Cookie，回 `Lax` 即可，无 CORS/预检，后端地址不下发 | 需 CF Functions 代码 + `_routes.json` + Fail-closed + 超时调整 | **长期正确解**；与 BATCH9/BATCH38-A 结论一致 |
| D-3 `__Host-` 前缀 | 强制 host-only + `Path=/` + `Secure` | 需改 `Path`，与现有 `/api/admin` 作用域冲突 | ❌ 不采用 |

> 本批不实施任何一项。**若终局选 B，则本批的 `SameSite=None` 只是过渡值**，届时需回改 `Lax`（见 §8 架构债）。

---

## 6. E. LXI 当前生产配置的实际管理方式

### 6.1 已确认事实

| 编号 | 事实 | 依据 | 级别 |
|---|---|---|---|
| E1 | 应用根存在 `.env`：`-rw------- 639 B 12-12 10:35`，属主为运行账户 | BATCH39 目录列表（未打开内容） | [V] |
| E2 | 该 `.env` 就是 dotenv 读取目标：`BACKEND_ROOT = src/config/../..` = 应用根 | `config/index.js:20-25` | [V] |
| E3 | 面板会注入 env：有效 `PORT=8000` 与 `NODE_ENV=production` 无法由 `.env.example` 默认值解释 | BATCH40 L2/L3 | [I→V] |
| E4 | 面板注入**优先于** `.env`（dotenv 不覆盖） | `config/index.js:25` + dotenv 语义 | [V] |
| E5 | 仓库模板**不会**自动同步生产：PR 唯一检查是 `Cloudflare Pages`，且仅产生 Preview URL，部署 API 0 条 | BATCH37 | [V] |
| E6 | 无独立配置管理/秘密管理服务接入的证据（无 Vault/SSM/CF Secrets 绑定到该 Node 进程的痕迹） | BATCH39/40 证据面 | [I] |
| E7 | 运行中的进程**不会**重载 env；LXI 空闲会 stop（systemd `lxi-job`），下次请求冷启动重新读取 | `index.js` 仅在启动时读 config；BATCH40 L8 | [V] |

### 6.2 因此"改哪里"必须先判定（三选一，按变量独立判定）

| 来源 | 判定方法（只读、不涉密钥） | 若命中 |
|---|---|---|
| ① 面板 env | 面板"环境变量"页查看四个键是否存在（这四项**均非密钥**，可安全查看） | 只能改面板；改 `.env` **无效** |
| ② `.env` | `grep -nE '^(ALLOWED_ORIGINS\|PUBLIC_ORIGIN\|ADMIN_COOKIE_SAMESITE\|ADMIN_COOKIE_SECURE)=' .env`（仅这四个非密钥键） | 改该文件 |
| ③ 代码默认 | 上述两处都没有 → 当前值即默认（与 BATCH40 对 `ALLOWED_ORIGINS` 的推断一致） | 需**新增**行到 ① 或 ② |

⚠️ 若同一文件存在**重复键**，dotenv 以**最后一条**为准（`PUBLIC_ORIGIN` 曾列为疑似重复，BATCH38-B1 M 项未闭合）→ 修改前必须 `grep -c` 计数。

### 6.3 本批的自我约束

- **未 SSH**、**未打开 `.env`**、**未访问面板**、**未唤醒服务**：本批生产侧动作 = 0
- 上表的检查动作全部留给"授权的执行批次"，且限定为**四个非密钥键**，禁止 `cat .env`

---

## 7. F. 正式修改计划（待授权执行）

### 7.0 前置门禁（不满足则不动手）

| 门禁 | 内容 | 现状 |
|---|---|---|
| G0 | 架构决策：**A 临时态**（本计划）还是**直接上 B** | ⏳ 待用户确认（建议：先 A 恢复 Chrome 可用，B 单独立项） |
| G1 | 四变量来源层已判定（面板 / `.env` / 默认） | ⏳ 需面板只读确认 |
| G2 | `.env` 无重复键（`grep -c` 每键 = 1 或 0） | ⏳ 待执行 |
| G3 | 维护窗口 + 重启授权（重启会使后台短暂不可用） | ⏳ 待授权 |
| G4 | 验收浏览器范围已确认（是否必须支持 Safari/iOS） | ⏳ 待用户确认 |

### 7.1 变更表（4 行，值精确）

| 变量 | 目标值 | 当前（推断） | 作用 |
|---|---|---|---|
| `ALLOWED_ORIGINS` | `https://nexora.christina.dpdns.org,https://nexora-lfb.pages.dev` | 未设/空 → 默认 `http://localhost:5173` | 移除 localhost；日志可核 |
| `PUBLIC_ORIGIN` | `https://nexora.christina.dpdns.org` | `http://localhost`（BATCH8 直读） | 修正元数据；收紧 CSRF 集 |
| `ADMIN_COOKIE_SAMESITE` | `None`（**首字母大写，无引号**） | `Lax`（线上实测） | 允许跨站携带 |
| `ADMIN_COOKIE_SECURE` | `true` | `false`（线上 Cookie 无 `Secure`） | `None` 的强制搭配 |

不改动：`ADMIN_COOKIE_NAME`、`ADMIN_SESSION_*`、`ADMIN_TOKEN*`、`PORT`、`DB_PATH`、`NODE_ENV`、任何密钥。**不新增变量**。

### 7.2 Step 1 — 备份（先于任何编辑）

```bash
cd /workspace/apps/nexora-test
TS=$(date +%Y%m%d-%H%M%S)
cp -p .env ".env.bak.$TS" && chmod 600 ".env.bak.$TS"
sha256sum .env ".env.bak.$TS"        # 只输出哈希，不输出内容
ls -l .env ".env.bak.$TS"
```

- 备份含密钥 → 权限 600、同目录、**不得**复制到仓库/网盘/聊天；验证通过后按策略删除（建议保留 7 天）
- `.gitignore` 已覆盖 `.env` 与 `.env.*`，但生产目录不在 Git 仓库内，仍按"含密钥文件"对待

### 7.3 Step 2 — 编辑（幂等，先计数后改）

```bash
cd /workspace/apps/nexora-test
# 2.1 只读现状（仅四个非密钥键）
grep -nE '^(ALLOWED_ORIGINS|PUBLIC_ORIGIN|ADMIN_COOKIE_SAMESITE|ADMIN_COOKIE_SECURE)=' .env
grep -cE '^PUBLIC_ORIGIN=' .env          # 期望 0 或 1；≥2 则先合并，禁止盲改

# 2.2 逐键替换（存在则替换，不存在则追加）——示例：PUBLIC_ORIGIN
if grep -qE '^PUBLIC_ORIGIN=' .env; then
  sed -i 's|^PUBLIC_ORIGIN=.*$|PUBLIC_ORIGIN=https://nexora.christina.dpdns.org|' .env
else
  printf 'PUBLIC_ORIGIN=https://nexora.christina.dpdns.org\n' >> .env
fi
```

其余三键同法（`ALLOWED_ORIGINS` 含逗号、`sed` 用 `|` 分隔符避免转义）。硬性要求：

- **不加引号**、**不留尾随空格**、`SameSite` 必须 `None`（大写 N）
- 改后 `grep -nE ...` 复核 4 行且每键恰好 1 行
- **若 G1 判定某键由面板提供 → 跳过该键的文件编辑，改在面板改**（否则改了也不生效）

### 7.4 Step 3 — 重启（单独授权，不在本批）

- 方式：LXI 面板对 `lxi-job` 执行 restart（或 stop 后由下一次请求冷启动）
- 影响：重启期间后台/公开 API 不可用；免费计划冷启动约 45 s；**无 DB 迁移、无数据变更**
- 本批**不执行**，且不得用"发一个请求把它唤醒"的方式代替重启确认

### 7.5 Step 4 — 验证（V1–V5，按顺序；V1–V3 全部只读）

| 编号 | 动作 | 期望 | 失败含义 |
|---|---|---|---|
| **V1** | 读面板 `Recent output` 的启动日志 `cors allow-list:` | `https://nexora.christina.dpdns.org, https://nexora-lfb.pages.dev` | env 未生效（来源层判错 / 未重启） |
| **V2** | `GET https://alexmike.lxi.be/api/feedback/types` | `site.publicOrigin = https://nexora.christina.dpdns.org` | `PUBLIC_ORIGIN` 未生效 |
| **V3** | `OPTIONS /api/feedback/types`，`Origin: http://localhost:5173`（判别法） | **无** `Access-Control-Allow-Origin` | 仍允许 → `ALLOWED_ORIGINS` 未生效 |
| **V3b** | 同上，`Origin: https://nexora.christina.dpdns.org` | 回显该 Origin + `Access-Control-Allow-Credentials: true` | 正式域被误拒（严重） |
| **V4** | 管理员登录后，用 `Origin: http://localhost:5173` 发一个写请求 | `403 csrf_failed`（Origin 关卡） | CSRF 集未收紧 |
| **V5** | 管理员在 Chrome 登录，DevTools 看 `Set-Cookie` | `HttpOnly; Path=/api/admin; SameSite=None; Max-Age=43200; Secure`，`Domain` 为空 | Cookie 属性不符（多半是 `None` 拼写/来源层问题） |

说明：
- V3 是**免登录、免写、免邮件**的关键判别：改前 localhost 会拿到 ACAO，改后不会。仅此一项即可证明 `ALLOWED_ORIGINS` 真的换了，**不依赖 builtin 的"永远放行"**。
- V4 需要真实会话（因此需要一次登录 → 发一封登录码邮件）；V5 与之合并完成，**必须在单独授权的窗口执行**。
- 若暂不授权登录：V5 可用**本地离线复算**替代（本批已实测头构造，见 §5.1），但只能证明"代码会这么发"，不能证明"生产进程确实用了新值"。

### 7.6 Step 5 — 回滚

```bash
cd /workspace/apps/nexora-test
cp -p ".env.bak.$TS" .env && chmod 600 .env
sha256sum .env        # 应与备份哈希一致
# 然后同样需要一次重启才生效
```

- 回滚后预期：V1 日志恢复 `http://localhost:5173`；V3 重新放行 localhost；Cookie 回到 `Lax` 无 `Secure`（即回到"后台在 Chrome 也不可用"的旧状态）
- 回滚不涉及：DNS、CF Pages、DB、代码、证书
- 单次改动仅 4 行且互相独立 → 若只有 Cookie 两项出问题，可**只回滚这两行**再重启

### 7.7 执行顺序与影响面小结

```
备份 → 编辑(4行) → 重启 → V1/V2/V3/V3b（只读） → [授权窗口] 登录 → V4/V5 → 观察 24h → 清理备份
```

| 阶段 | 生产影响 | 可逆性 |
|---|---|---|
| 备份/编辑 | 无（进程未读） | 文件级，秒级 |
| 重启 | 10–60 s 不可用 | 重启即回 |
| 验证 | 只读为主 | — |
| 登录验证 | 1 封登录码邮件（真实发送） | 不影响数据 |

---

## 8. G. `trust proxy` 与 X-Forwarded-For（独立风险项 R-1，本批不动）

### 8.1 现状 `[V]`

- `app.js:31`：`app.set("trust proxy", 1)`；注释写的是"InstaBox HTTPS proxy"，而**实际链路是 Apache/Plesk → Node**（BATCH40），注释与现网不符（文档债）
- `index.js:18`：`listen(port, "0.0.0.0")` → 若 8000 端口可从容器网络外直达，可绕过 Apache 的任何 XFF 策略
- `req.ip` 的用途：限流键（`rateLimit` 的 `keyOf`）、审计 `ipHash`、登录限流 → **一旦可伪造，全局限流与防爆破失效**

### 8.2 正确性完全取决于 Apache 的 XFF 行为 `[V]`（沿用 BATCH38-B1）

| Apache 行为 | 到达 Express 的 XFF | `trust proxy=1` 下 `req.ip` | 判定 |
|---|---|---|---|
| **覆盖**（`RequestHeader set X-Forwarded-For %{REMOTE_ADDR}s`） | 仅真实 IP | 真实 IP | ✅ 正确 |
| **追加**（`ProxyAddHeaders` 默认，追加真实 IP 到末尾） | `伪造值, 真实IP` | 取**最右**= 真实 IP | ✅ 正确 |
| **透传**（不写/不清 XFF） | 攻击者自填值 | 攻击者值 | ❌ **可无限伪造**（P1） |
| **多层代理**（CDN 在 Apache 前） | 多层链表 | 中间层 IP | ⚠️ 需 `2` 或改用 `CF-Connecting-IP` |

### 8.3 本批处置

- **不修改** `trust proxy`、不改 `app.js`、不改 Apache、不加 `CF-Connecting-IP` 逻辑
- 判据不变（唯一可靠）：由 LXI 管理员查 access_log 中标记请求 `203.0.113.9` 的 `%{X-Forwarded-For}i` 形态
- 明确禁止：用"伪造不同 XFF 打限流接口看桶是否分裂"来验证（会写 `rate_limits`、消耗额度）
- 触发条件：仅当判定为"透传"才升为 P1 并单开批次；修复优先"Apache 侧覆盖"，其次才讨论信任层数

---

## 9. 风险登记（本批视角）

| 编号 | 风险/问题 | 级别 | 状态 |
|---|---|---|---|
| P1-2 | 生产 Cookie `Lax` 无 `Secure` → 跨站后台不可用 | P1 | 本计划可闭合（依赖 G0–G3） |
| P1-3 | `PUBLIC_ORIGIN=http://localhost` → CSRF 集放宽 + 元数据错 | P1/P2 | 本计划可闭合 |
| **R-1** | `trust proxy=1` + Apache XFF 行为未定 | P1（条件性） | **保持独立**，不随本批修 |
| **P2-4** | **架构债**：`deploy/env.production.example:38` 写 `ADMIN_COOKIE_SAMESITE=Lax`（按方案 B 定稿），而本计划给生产设 `None` → **模板与生产不一致**，后来者照模板改会把后台改坏 | P2 | 本批仅记录，**建议**在模板加注："A 临时态=None / B 终态=Lax"，待 G0 决策后定稿 |
| **P2-5** | Cookie 依赖第三方 Cookie：Safari/iOS 不可用；Chrome 无痕/关 3PC 不可用 | P2 | 需用户在 G4 明确验收范围，或推进 D-2（B） |
| **P3-1** | 无启动期校验：`SameSite=None` 不强制要求 `Secure`；非法 `SameSite` 值静默下发 | P3 | 建议后续加校验（代码改动，单独授权） |
| **P3-2** | `SameSite` 无大小写规范化：实测 `none` → 原样输出 `SameSite=none` → 浏览器回退 `Lax`，跨站静默失效 | P3 | 运维纪律 + 可后续加校验 |
| **P3-3** | `bool()` 对拼错值（如 `ture`）静默 false → 生产静默丢 `Secure` | P3 | 同上 |
| INFO-1 | `Partitioned`（CHIPS）可作过渡强化，但 WebKit 在 Safari 26.2/macOS Sequoia 有已知缺陷 | INFO | 备选，未实施 |
| INFO-2 | 预览哈希域不在白名单（BATCH40 C-4） | INFO | 本批不处理 |

---

## 10. 未决问题（需用户/管理员确认）

| 编号 | 问题 | 影响 |
|---|---|---|
| U1 | 面板 env 中是否已定义这四个键（**只读查看，均非密钥**） | 决定"改面板"还是"改 `.env`"；判错则改了不生效 |
| U2 | `.env` 中是否存在重复键（尤其 `PUBLIC_ORIGIN`） | 重复时最后一行生效，盲改可能改错行 |
| U3 | 管理后台的实际入口域：custom domain 还是 `nexora-lfb.pages.dev` | 影响验收路径；两者都在白名单，均可用 |
| U4 | 验收浏览器范围：是否必须支持 Safari / iOS | 若是 → `None` 方案不达标，需 D-1 或 D-2 |
| U5 | 架构终局：A（临时）→ B（同源代理）的时间表 | 决定 `SameSite` 最终值（`None` vs `Lax`）与模板口径 |
| U6 | 维护窗口与重启授权 | 无重启则配置不生效 |
| U7 | Apache XFF 行为（BATCH38-B1 M4 遗留） | R-1 的唯一判据 |

---

## 11. 边界声明与下一步授权点

**本批实际改动：0 个文件（除本报告）。** 未触碰源码、模板、`.env`、数据库、DNS、Cloudflare、PR。生产请求 0 次，SSH 0 次。

下一步需要**逐项**授权（互不隐含）：

1. **BATCH41-B（执行）**：备份 + 改 4 行 env + 重启 + V1/V2/V3/V3b（只读验证）
2. **BATCH41-C（可选）**：授权窗口内做一次管理员登录，完成 V4/V5（含 1 封真实登录码邮件）
3. **模板口径**：是否在 `deploy/env.production.example` 增注"A 临时态 / B 终态"（P2-4）
4. **架构**：是否推进 D-2（Cloudflare Pages Functions 同源代理）
5. **XFF**：是否启动 Apache access_log 只读核验（R-1）
6. 其余（合并 PR、CF 生产切换、LXI 常驻方案、联系 LXI 官方）**均未授权、未执行**

---

## 附录 A — 本地离线实测记录（可复现）

```bash
cd backend
# 目标态
NODE_ENV=production \
ALLOWED_ORIGINS="https://nexora.christina.dpdns.org,https://nexora-lfb.pages.dev" \
PUBLIC_ORIGIN="https://nexora.christina.dpdns.org" \
ADMIN_COOKIE_SAMESITE=None ADMIN_COOKIE_SECURE=true \
IP_SALT=0123456789abcdef0123456789abcdef FORM_SECRET=fedcba9876543210fedcba9876543210 \
DB_PATH="$(mktemp -d)/a.db" \
node -e "import('./src/middleware/adminSession.js').then(m=>{console.log(m.sessionCookie('TOK...',43200));console.log(m.clearSessionCookie())})"
```

输出：

```
nexora_admin=TOK...; HttpOnly; Path=/api/admin; SameSite=None; Max-Age=43200; Secure
nexora_admin=; HttpOnly; Path=/api/admin; SameSite=None; Max-Age=0; Secure
```

CORS 判定（目标 env）：custom=ALLOW、pages.dev=ALLOW、localhost:5173=DENY、预览哈希=DENY、evil=DENY。
小写拼写测试：`ADMIN_COOKIE_SAMESITE=none` → `SameSite=none`（**原样透传，未规范化**）。

> 上述执行仅使用占位密钥与临时 DB 路径，不读写任何生产资源。

## 附录 B — 关键代码位置索引

| 主题 | 位置 |
|---|---|
| env 读取与默认值 | `backend/src/config/index.js:38-58, 60, 106-119, 158-163` |
| dotenv 加载（不覆盖） | `backend/src/config/index.js:20-25` |
| CORS 并集与匹配 | `backend/src/middleware/cors.js:18-21, 23-47` |
| Cookie 构造/清除 | `backend/src/middleware/adminSession.js:31-53` |
| CSRF Origin 允许集 | `backend/src/middleware/adminSession.js:63-67, 114-134` |
| `Set-Cookie` 两处 | `backend/src/routes/adminAuth.js:101, 131` |
| 写请求统一 CSRF | `backend/src/routes/adminConsole.js:25-28` |
| `publicOrigin` 回传 | `backend/src/controllers/feedback.js:146` |
| `trust proxy` / 监听 | `backend/src/app.js:31`、`backend/src/index.js:18` |
| 启动日志 | `backend/src/index.js:20-24` |
| 前端跨域凭据 | `src/api/admin.ts:142-174`（`credentials:"include"` 于 `:158`） |
