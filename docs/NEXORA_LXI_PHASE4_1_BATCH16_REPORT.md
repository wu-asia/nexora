# NEXORA LXI Phase 4.1 · BATCH16 报告
## D.9-C C2 前置审计（严格只读）

- 执行时间：2026-12-12 20:56–21:12 (GMT+8)
- 授权范围：只读审计（根 `package.json` 自引用、Cloudflare 构建配置、生产分支/环境变量、C2 文件边界）
- **写操作：0 次**（无 `git add/commit/push`、无 `reset/restore/checkout/rebase/stash`、无 `npm ci/install`、无构建、无格式化、无删除/覆盖备份、未操作 Cloudflare/LXI/DNS/数据库、未发邮件）
- 网络动作仅 2 项只读：`git ls-remote`（1 次）、`api.github.com` 仓库元数据（1 次）、`https://nexora-lfb.pages.dev/` 静态根页（1 次，仅取 bundle 名）、自定义域 `HEAD`（1 次，未取到响应）

### 终态（审计前后一致）

| 项 | 值 |
|---|---|
| HEAD | `8a61f850cb05415e4dc77159dfc36d731b878012`（`8a61f85`） |
| 分支 | `feature/feedback-support-system`（无上游跟踪） |
| 索引 SHA256 | `deea27a6116a1a5c` |
| status | 25 项 |
| tracked | 125 |

> `find -newermt "-25 minutes"` 命中 `backend/src/repositories/verificationCodes.js`，其 mtime 为 BATCH14 的 `20:48:31` 编辑时刻，磁盘 blob 与提交树 blob 均为 `eeab3eda…` —— **本批未改它**。

---

## 一、根 `package.json` 的自引用依赖

### 1.1 事实

磁盘版 `package.json:16`：

```json
"dependencies": {
  "lucide-react": "^0.453.0",
  "nexora-website": "file:",     ← 自引用
  "react": "^18.3.1",
  ...
}
```

| 证据 | 结果 |
|---|---|
| `git show HEAD:package.json \| grep nexora-website` | 只命中 `"name": "nexora-website"`（**第 2 行的包名**），**没有依赖项** |
| `git log -S'"file:"' -- package.json` | **空** —— 该写法**从未进入任何提交** |
| `git log -S'"nexora-website"' -- package.json` | 只命中 `db215b7`（2026-10-31 初始提交，内容为 `"name": "nexora-website"`） |
| `git diff HEAD -- package.json` | `+ "nexora-website": "file:",` 明确是**工作区新增行** |
| `node_modules/nexora-website` | 符号链接 → `/d/develop/Sources/nexora`（项目根自身），**创建时间 2026-12-06 20:16** |
| 根 `package-lock.json` | 存在（90 870 B），含 `"node_modules/nexora-website": {"link": true, "resolved": ""}` |
| 全仓源码引用 | **0 处**（`grep` 覆盖 `src/`、`backend/`、`vite.config.ts`、`tsconfig*`，仅 `package.json` 与未跟踪的 `package-lock.json` 命中） |
| npm workspace / 脚本 / 构建工具引用 | **无**（`package.json` 无 `workspaces` 字段；无脚本调用该名；Vite/TS 配置无 alias 指向它） |

**结论**：这是**只在本地工作区存在的、无任何消费者的自引用依赖**。最可能是 12-06 20:16 某次 `npm install` 时把项目自身当作包加入（`file:` 空路径解析为当前目录）留下的产物，不是刻意的设计。

### 1.2 删除的影响

| 维度 | 影响 |
|---|---|
| 源码 | 无（0 处 import） |
| 构建 | 无（Vite 只 bundle 被 import 的模块） |
| 测试 | 无（vitest 同样按 import 图工作） |
| 本地 `node_modules` | 删字段后 `node_modules/nexora-website` 变"孤儿"链接，**不影响运行**；如需干净可另行删除（不入库） |
| 根 `package-lock.json` | 该 lock 被 Git 忽略，删字段后本地 lock 与清单会短暂不一致；下次 `npm install` 自动修正（**本批禁止执行**） |

### 1.3 Cloudflare 构建时会发生什么（关键风险）

`.gitignore` 第 6–11 行是**刻意设计**，注释写明意图：

```
# Lock files - let Cloudflare resolve fresh (frontend only)
package-lock.json
yarn.lock
pnpm-lock.yaml
# The backend is deployed with npm ci and needs a reproducible lock file.
!backend/package-lock.json
```

因此云端构建拿到的仓库**没有根 lock**，安装阶段只能**现场 resolve**（`npm install` 语义）。此时 `"nexora-website": "file:"` 会被重新解析一次，而本仓库里**没有任何 lock 记录可复用**：

- 本机之所以"没事"，是因为 lock 里已经固化成 `{"link": true, "resolved": ""}`；
- 云端无 lock 时，npm 对 `file:`（空路径）的处理**未经验证**（本批禁止 `npm install`，**无法实测**）。可能的行为是报 `Refusing to install package with name "nexora-website" under a package with the same name`，或生成指向构建根目录的自链接。

**风险等级 P1**：即使 npm 容忍，自链接会让 `node_modules/nexora-website` 指向构建根目录，Vite 依赖预扫描一旦把它当依赖就会把整个项目目录（含 `dist/`）纳入解析范围。属于"能在本地跑、云端可能直接构建失败"的典型陷阱。

### 1.4 建议（**本批未执行**）

1. 删除 `package.json` 第 16 行整行（**只删这一行**，不要动相邻依赖顺序）。
2. 同批不要动 `package-lock.json`（它被忽略，不入库）。
3. 可选本地清理：删除 `node_modules/nexora-website` 符号链接（不入库、不影响提交）。
4. 若要验证：在同一批里跑一次 `npm install --package-lock-only --dry-run`（**需单独授权**），确认 npm 不再产生自引用条目。

---

## 二、Cloudflare 构建配置核查

### 2.1 仓库内实际配置（全部为事实，非推断）

| 项 | 现状 | 证据 |
|---|---|---|
| 框架 | Vite 5 + React 18（TypeScript，esbuild 转译） | `package.json` deps、`vite.config.ts` |
| **构建命令** | **`vite build`**（**不含** `tsc -b`） | `package.json:9`；`2f06737`（2026-10-31）提交信息："`tsc -b && vite build` was failing on Cloudflare's build environment… Changed to `vite build`" |
| **输出目录** | **`dist`** | `vite.config.ts` `build.outDir: "dist"`；`sourcemap: false` |
| Node 版本 | **20** | `.nvmrc` = `20` |
| `wrangler.toml` / `.jsonc` / `.json` | **不存在** | 三者均无（`wrangler.toml` 曾出现于 `27d5c5d`，后被 `efb3042` 删除） |
| `functions/` | **不存在** | 无该目录 → **当前没有任何 Pages Functions** |
| `public/_routes.json` | **不存在** | → 一旦加 Functions，**默认全站请求都会进 Function**，必须补此文件 |
| `public/_headers` | **不存在** | → 无自定义安全响应头 |
| `public/_redirects` | **存在**：`/*    /index.html   200` | 单行 SPA fallback，自 `db215b7` 起未变 |
| `.github/workflows` | **不存在** | 无 CI；GitHub 侧无 Actions 痕迹 |

### 2.2 影响 `/api/*` 路由的配置

**只有一条**：`public/_redirects` 的 `/* /index.html 200`。

- 在当前**纯静态**状态下，`https://nexora-lfb.pages.dev/api/anything` 会命中该规则 → 返回 **`index.html` 且状态码 200**（HTML，不是 404、不是 JSON）。
- 后果：前端 `res.json()` 解析失败 → `catch` 分支统一归为 `network_error`，**真实原因（其实根本没打到后端）被完全掩盖**。
- Cloudflare 官方明确：`_redirects` **不适用于 Functions 路由**，所以未来加 `functions/api/[[path]].js` 后，`/api/*` 不会被这条规则吞掉（这点是好的）。

### 2.3 `VITE_API_BASE_URL` 的读取方式

唯一读取点：`src/config/site.ts`

```ts
apiBaseUrl: (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/+$/, ""),   // :21 模块加载时求值
export function getApiBaseUrl(): string {                                    // :36 调用时求值
  return (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/+$/, "");
}
```

- **构建期静态替换**：`import.meta.env.VITE_*` 在 `vite build` 时被字面量内联，运行时不可更改，换值必须重建。
- `?? ""` 只兜 `undefined`（变量不存在）；`replace(/\/+$/, "")` 去掉**尾部**斜杠。

### 2.4 三种取值的实际效果（含实测边界）

| 取值 | 归一化后 | 实际请求 | 结果 |
|---|---|---|---|
| **空 / 未设置** | `""` | 不发请求 | 5 处守卫（`admin.ts:144`、`feedback.ts:227`、`auth.ts:150/194`、`Support.tsx:72`、`Ticket.tsx:51`、`Contact.tsx:169`）判定"未配置"→ `not_configured` / 前端降级为"直接发邮件" |
| **`/`（单个斜杠）** | `""` | 不发请求 | 被 `replace(/\/+$/,"")` 清空 → 与"空值"同义，**相对路径这条路在当前代码下走不通** |
| **`/api`** | `/api` | `/api/api/feedback/types` | **双前缀，全 404**（因为代码里已写死 `/api/...`） |
| **`https://alexmike.lxi.be`** | 同左 | 跨站绝对地址 | 需要 `SameSite=None;Secure` + CORS + credentials；**Safari/Firefox 第三方 Cookie 被拦**（BATCH8/9 结论） |
| **`https://nexora.christina.dpdns.org`**（站点自身 origin） | 同左 | 同源绝对地址 | 浏览器按同源处理：无预检、Cookie 第一方、Safari 正常。**零代码改动可用的唯一"立即生效"方案**（BATCH9 的 B-1）；缺点是域名硬编码进包、`*.pages.dev` 预览变跨站 |

### 2.5 本地构建产物 vs 线上投放（实证差异）

| | 本地 `dist/`（12-11 21:45） | 线上 Pages 根页 |
|---|---|---|
| JS | `index-BGQsT1gE.js`（306 309 B） | **`index-DniHMy8A.js`** |
| CSS | `index-CoLwqai9.css` | `index-BO_32Oa1.css` |
| 域名 | `nexora.christina.dpdns.org` ×1 | `nexora.example.com`（BATCH7） |
| `/api/*` 字符串 | **30 个** | **0 个** |
| API 基址 | 未注入（无 `alexmike`） | 未注入 |

**结论**：线上跑的是**远早于当前源码的旧构建**，前端 API 层在线上根本不存在。这与"GitHub 上只有 `master@37661e5`（2026-10-31）"相互印证。

---

## 三、生产分支与环境变量

GitHub 侧（公开可访问，已核实）：<https://github.com/wu-asia/nexora>

| 项 | 值 | 来源 |
|---|---|---|
| 仓库可见性 | **public**（`private: false`） | GitHub API |
| **default_branch** | **`master`** | GitHub API |
| 远端分支 | **只有 `refs/heads/master → 37661e5`** | `git ls-remote --heads origin`（实测，非缓存） |
| 最近推送 | `pushed_at: 2026-10-31T03:54:21Z` | GitHub API |
| 仓库大小 | 69 KB | GitHub API |
| PR 策略 | `pull_request_creation_policy: all` | GitHub API |
| 分支保护 | **UNKNOWN**（公开 API 不返回） | — |

### 3.1 逐项状态

| # | 项 | 状态 | 依据 |
|---|---|---|---|
| U1 | Pages **Production 环境是否设了 `VITE_API_BASE_URL`** | **UNKNOWN** | 需面板。间接证据：线上 bundle 内 0 个 `/api/*`、无任何绝对 API 域名 → 至少**没有生效的注入**；但旧源码本身无 api 层，故不足以反证变量不存在 |
| U2 | 构建命令 | **本地确证 `vite build`**；**面板设置 UNKNOWN**（可能被覆写为 `npm run build`，两者等价） | `package.json` + `2f06737` |
| U3 | **生产分支** | **UNKNOWN**（面板设置）；GitHub 侧 default=master，且远端只有 master | 线上投放包与 master 时代一致，**强烈指向 master** |
| U4 | 输出目录 | 本地确证 `dist`；面板 UNKNOWN | `vite.config.ts` |
| U5 | `NODE_VERSION` | 本地 `.nvmrc=20`；面板 UNKNOWN（Pages 默认读 `.nvmrc`） | `.nvmrc` |
| U6 | 配额耗尽时 **Fail open / closed** | **UNKNOWN** | 面板 |
| U7 | 自定义域 `nexora.christina.dpdns.org` 绑定到哪个项目/分支 | **UNKNOWN**（本次 HEAD 请求未取到响应头，可能被沙箱网络拦） | — |
| U8 | Pages 项目 `nexora-lfb` 是否仍走 Git 集成 | **UNKNOWN**（`58aee0d` 曾删根 lock 以避开 CF 的 npm 版本冲突，属间接线索） | 面板 |

### 3.2 需要你手动确认的面板位置（3 处，约 2 分钟）

1. **生产分支**：Cloudflare Dashboard → Workers & Pages → `nexora-lfb` → **Settings → Builds & deployments → Production branch**（应为 `master`）。
2. **环境变量**：同页 **Settings → Environment variables (Production)**，逐条看是否存在 `VITE_API_BASE_URL`；**同时看 Preview 环境**（预览会继承，BATCH10 已核实官方行为）。
3. **构建配置**：同页 **Build configuration** —— Build command（`npm run build` 或 `vite build`）、Build output directory（`dist`）、Root directory（应为空/`/`）、`NODE_VERSION`；以及 **Settings → Runtime → 失败时 Fail open / Fail closed**。

> 历史配置不作数：我**没有**把 BATCH9 关于 `_redirects`/Functions 的推断当作当前云上配置，上表 U1–U8 一律以"UNKNOWN"呈现。

---

## 四、C2 文件边界

### 4.1 计数复核

| 类别 | 条目 | 展开文件 |
|---|---|---|
| 已修改（未暂存） | 10 | 10 |
| 未跟踪 `src/` + `vitest.config.ts` | 13 | **29** |
| **C2 合计** | **23 条目** | **39 文件** |
| 排除：`deploy/`（C3） | 1 条目 | 8 文件 |
| 排除：`docs/`（C4） | 1 条目 | 27 文件（审计时；写入本报告后为 28） |

与 BATCH11 的 "C2 = 39" 完全吻合；`git status` 25 行 = 10 + 15（15 个条目 = C2 13 + C3 1 + C4 1）。

### 4.2 C2 的 10 个修改文件（逐项）

| # | 文件 | 变更实质 | 属前端？ |
|---|---|---|---|
| 1 | `index.html` | `og:url` → `https://nexora.christina.dpdns.org/` | ✅ |
| 2 | `package.json` | 新增 `test` 脚本 + 4 个测试依赖（`vitest`、`jsdom`、`@testing-library/*`）；**同时含待删的自引用（§1）** | ✅（**P0 前置**） |
| 3 | `public/robots.txt` | Sitemap 域名改真实域 | ✅ |
| 4 | `public/sitemap.xml` | 5 条 `<loc>` 域名改真实域 | ✅ |
| 5 | `src/App.tsx` | +43 行：新增 `/support`、`/ticket` 与 `/admin/*`（login、dashboard、tickets、users、mail、admins、audit）路由 + `AdminRoutes` 壳 | ✅ |
| 6 | `src/components/Footer.tsx` | 页脚新增 Support 链接 | ✅ |
| 7 | `src/components/Navbar.tsx` | 导航新增 Support Center / My Tickets | ✅ |
| 8 | `src/config/site.ts` | `url` 改真实域；**新增 `getApiBaseUrl()`** | ✅ |
| 9 | `src/pages/Contact.tsx` | 接入 token/proof 流程与 API 基址守卫 | ✅ |
| 10 | `tsconfig.app.json` | `exclude` 测试文件（`src/**/*.test.tsx`、`src/test/**`） | ✅ |

### 4.3 C2 的 29 个新增文件（分组）

| 分组 | 文件 | 数量 |
|---|---|---|
| API 客户端 | `src/api/admin.ts`、`admin.test.ts`、`auth.ts`、`feedback.ts`、`feedback.test.ts` | 5 |
| 通用组件 | `src/components/CodeInput.tsx`、`src/components/admin/AdminLayout.tsx`、`src/components/support/{EmailVerificationCard,StatusBadge,TicketThread}.tsx` | 5 |
| Hook | `src/hooks/useEmailVerification.ts` | 1 |
| 工具库 | `src/lib/{ticketCredentials.ts,ticketCredentials.test.ts,ticketFormat.ts}` | 3 |
| 访客页 | `src/pages/{Support.tsx,Support.test.tsx,Ticket.tsx,Ticket.test.tsx}` | 4 |
| 管理后台页 | `src/pages/admin/{AdminLayout 无→AdminDashboard,AdminLogin,AdminLogin.test,AdminTickets,AdminTickets.test,AdminUsers,AdminMail,AdminAdmins,AdminAudit}.tsx` | 9 |
| 测试基建 | `src/test/setup.ts`、`vitest.config.ts` | 2 |

### 4.4 边界校验

- ✅ **零跨层引用**：C2 全部文件中**没有**任何 `../backend`、`deploy/`、`require("nexora-website")` 的引用（已 grep，全部为空）。
- ✅ **不混入 C3/C4**：`deploy/**`（8）、`docs/**`（27）全部排除在 C2 之外。
- ⚠️ **`package.json` 必须留在 C2**：`vitest`、`jsdom`、`@testing-library/*` 是 29 个新文件中 7 个测试文件的唯一依赖来源，缺它则 `npm test` 直接失败。

### 4.5 前端 API 路径 ↔ 后端路由对应（逐条核对，0 差异）

| 前端调用 | 后端挂载 | 命中 |
|---|---|---|
| `POST /api/admin/auth/send-code`、`verify-code`；`GET /auth/me`；`POST /auth/logout` | `adminAuthRoutes` @ `/api/admin/auth`（`send-code`、`verify-code`、`me`、`logout`） | ✅ 4/4 |
| `GET /api/admin/console/dashboard` | `adminConsoleRoutes` @ `/dashboard` | ✅ |
| `GET /console/tickets`、`GET /tickets/:ref`、`POST /tickets/:ref/reply`、`PATCH …/status`、`POST …/reopen` | 同名 5 条 | ✅ 5/5 |
| `GET /console/users`、`GET /users/:email/history` | 同名 2 条 | ✅ 2/2 |
| `GET/POST /console/admins`、`PATCH /admins/:id/role`、`DELETE /admins/:id` | 同名 4 条 | ✅ 4/4 |
| `GET /console/mail`、`PATCH /mail/policy`、`PUT /mail/overrides`、`DELETE /mail/overrides/:email` | 同名 4 条 | ✅ 4/4 |
| `GET /console/audit` | `/audit` | ✅ |
| `GET /api/feedback/types`、`/token`、`POST /api/feedback`、`/lookup`、`/reply` | `feedbackRoutes` @ `/api/feedback`（`/types`、`/token`、`/`、`/lookup`、`/reply`） | ✅ 5/5 |
| `POST /api/auth/email/send-code`、`verify-code` | `authRoutes` @ `/api/auth`（`/email/send-code`、`/email/verify-code`） | ✅ 2/2 |
| `GET /api/contact/token`、`POST /api/contact` | `contactRoutes` @ `/api/contact` | ✅ 2/2 |

**未被前端使用的后端路由**：`/api/admin/console/me`、`/api/admin/messages*`（旧版）—— 属遗留，**不影响 C2**。

### 4.6 认证与安全相关配置（逐项核对）

| 项 | 现状 | 评级 |
|---|---|---|
| Cookie 凭据 | **仅 `src/api/admin.ts:158` 设 `credentials: "include"`**；`auth.ts`、`feedback.ts`、`Contact.tsx` 不设（它们用 proof/token，不需要 Cookie）——语义正确 | ✅ |
| 但 | `fetch` 默认 `credentials: "same-origin"`，所以**跨站部署下 `/api/admin/*` 能带 Cookie，前提是 `SameSite=None;Secure`** | 依赖 §三 的 U1 |
| 超时 | `admin.ts` **30 s**；`auth.ts` **60 s**；`feedback.ts` **60 s**；`Contact.tsx` **60 s** | ⚠️ P2 |
| 请求头 | `admin.ts` / `feedback.ts` 对**所有**请求（含 GET）设 `Content-Type: application/json` → **每个 GET 都触发预检**（OPTIONS） | ⚠️ P3（BATCH8 已记） |
| 错误映射 | `not_configured` / `network_error` / `unauthorized` / `csrf_failed` / `invalid_code` 等 18 个 code 均有中文文案；`network_error` 会把「超时」「DNS 失败」「HTML 200 解析失败」**合并成同一提示** | ⚠️ P2（掩盖真实原因） |
| CSRF | 写请求带 `X-CSRF-Token`（`getCsrfToken()`），Token 来自登录响应 | ✅ |
| 邮箱验证码 | `CodeInput` + `useEmailVerification`；`send-code`→`verify-code`→拿到 `emailProof` 再提交表单 | ✅ |
| 管理后台登录 | `AdminLogin` → `adminVerifyCode` → `AdminSession` + `csrfToken`；`adminMe()` 用于会话恢复 | ✅ |
| 工单凭据 | `src/lib/ticketCredentials.ts` 用 **sessionStorage** 存 `{reference, accessToken}`，**不进 URL** | ✅ |

**唯一与"同源代理"直接相关的隐患**（P1，未在本批验证）：若最终选择跨站方案，`admin.ts` 的 30 s 超时会在免费档 45 s 冷启动下先炸，表现为 `network_error` 而非「后端在唤醒」——BATCH9 已列为验收前必须调到 ≥90 s。

---

## 五、风险汇总

| 编号 | 风险 | 等级 | 依据 | 处置 |
|---|---|---|---|---|
| **R2** | 根 `package.json` 自引用 `"nexora-website": "file:"` | **P1** | 从未提交；无消费者；根 lock 被忽略 → 云端现算 | **C2 提交前删除** |
| **R15** | 根 `package-lock.json` 被忽略 → 前端构建**不可复现**（每次现解析依赖） | P2 | `.gitignore:6-11` 注释自述 | 保留现状（CF 侧有意为之），但需知晓"同一提交两次构建可能产出不同包" |
| **R16** | 静态状态下 `/api/*` 命中 `_redirects` → 返回 **HTML + 200** | P2 | `public/_redirects` 单行规则 | 加 Functions 后自动消失；在此之前任何"API 401/404"排查都可能被这条规则误导 |
| **R6** | Pages 环境变量/生产分支未知（U1–U8） | **P1** | 无法从公开信息确认 | 面板核对 3 处 |
| **R3** | 线上跑的是旧构建（无 api 层） | **P0**（对功能而言） | bundle 名与 `/api` 计数实测 | C2 提交并推送后才能重建 |
| **R11** | `lint` 脚本指向 `eslint .`，但**无配置无依赖** | P3 | `node_modules/.bin/eslint` 不存在，无 `.eslintrc*` | 不要把它当发布门禁 |
| **R12** | `deploy/*.sh` 将以 100644 入库（`core.filemode=false`） | P1（C3） | BATCH11 | C3 时 `update-index --chmod=+x` |
| **R17** | 构建命令**不含 `tsc`** → 类型错误不会阻断构建（esbuild 只剥类型） | P2 | `package.json:9` + `2f06737` | 用 `vitest` / 本地 `tsc --noEmit` 兜底，别指望 CI |

---

## 六、推荐 C2 实施顺序（每步都需单独授权）

| 步 | 动作 | 为什么这个顺序 |
|---|---|---|
| **C2-0** | 面板核对 **U1/U3/U6**（生产分支、`VITE_API_BASE_URL`、fail open/closed） | 若生产环境已设绝对 API 地址，同源方案被绕过；若生产分支不是 master，推了也白推 |
| **C2-1** | 删 `package.json` 第 16 行（自引用） | 唯一 P0 前置；**必须在 `git add` 之前**，否则会把 `file:` 送进历史 |
| **C2-2** | 本地 `npm install`（或 `npm ci`）+ `npm run build` + `npm test` | 证明 39 文件自洽：产出 `dist/`、vitest 全绿；**构建会写 `dist/`，需授权** |
| **C2-3** | `git add` **精确 39 项**（10 改 + 29 新增），**排除** `deploy/`、`docs/` | 用白名单而非 `git add -A .`，防止把 C3/C4 卷进来 |
| **C2-4** | 提交前闸门：`--name-only` 39、无 `deploy/`｜`docs/`、`package.json` 无 `file:`、`--check` 通过 | 与 C1 同一套方法 |
| **C2-5** | `git commit`（**不推送**） | 与 C1 一致：本地提交与推送解耦 |
| **C2-6** | 之后才是推送 / PR / Preview（**三件事都要单独授权**） | Preview 域不在 `BUILTIN_ORIGINS`，写操作会 403（BATCH10 G6） |

> 顺序理由：`package.json` 同时承载"要删的自引用"和"必须入库的测试依赖"，这两件事必须**同一批**完成、且删除动作必须在 `git add` 前 —— 否则要么漏依赖，要么把回环风险写进历史。

---

## 七、遗留未知项（需你确认后才可推进）

| # | 未知 | 影响 |
|---|---|---|
| U1 | Production 是否设 `VITE_API_BASE_URL` | 决定同源代理方案是否被构建期绕过 |
| U3 | Pages 生产分支 | 决定推送 master 是否即上线 |
| U6 | 配额耗尽 fail open/closed | fail open 会把 `/api/*` 变成 HTML 200 |
| U7 | 自定义域绑定到哪个项目/分支 | 决定 `nexora.christina.dpdns.org` 的实际来源 |
| U8 | Pages 是否仍走 Git 集成（而非 Direct Upload） | 若不是，推送不会触发构建 |
| — | 分支保护规则 | 决定能否直接 push 到 master |
| — | 本地 `npm install` 在删除自引用后的实际行为 | 本批禁止，未验证 |

**本批到此停止：零写入，等审核与下一步授权。**
