# Nexora 最终上线准备报告（FINAL RELEASE PREPARATION）

- 执行时间：2026-12-13 21:04 (UTC+8)
- 分支：`feature/feedback-support-system` ｜ HEAD：`46fdc5b` ｜ master：`37661e5`
- 本批性质：**只读核验 + 仓库内文档/模板修正**。未合并 PR、未 push、未部署 Cloudflare Pages、未改 DNS、未发邮件、未写生产数据库、未改生产 `.env` / Apache / LXI 面板。

---

## 1. 结论先行

**后端已具备上线条件；前端只差一次「带 `VITE_API_BASE_URL` 的生产构建 + 部署」。**
本轮把部署参数、Origin 一致性和文档口径全部固定下来，未发现必须修复的代码缺陷（前端零源码改动）。

| 项 | 状态 |
|---|---|
| 前端部署所需参数 | ✅ 已确定（见 §2） |
| `VITE_API_BASE_URL` 仅构建期、不泄密 | ✅ 已用真实构建产物验证（见 §3.3） |
| 部署后 Origin 与生产 CORS 一致 | ✅ 两个正式域均在白名单内（见 §3.4） |
| 模板/文档 A/B 口径冲突（原 R-2） | ✅ 已修正（见 §4） |
| Apache / XFF 只读核验 | ⚠️ **未验证**（沙箱不可达，见 §5），`trust proxy` 未改 |
| 前端生产可用 | ❌ 未上线（旧营销站仍在两个域名上，需授权部署） |
| 真实邮件 / 验证码 | ⛔ 未执行（未授权） |
| 生产写操作（工单/DB） | ⛔ 未执行（未授权） |

---

## 2. 前端部署所需的确切设置

Cloudflare Pages 采用**面板 Git 集成**，仓库内**没有** `wrangler.toml`、`wrangler.json*`，也**没有** `.github/workflows/`（GitHub 侧无 Actions 构建，唯一 check 由 Cloudflare 提供）。因此构建参数只能来自面板，下列值为**应然值**，需在面板逐项核对：

| 设置项 | 值 | 依据 |
|---|---|---|
| 项目 | `nexora-lfb`（默认域 `nexora-lfb.pages.dev`） | PR #1 的预览域为 `a3dbd118.nexora-lfb.pages.dev` |
| 生产分支 | `master`（或按团队约定改为 `feature/...`，但 PR #1 合并前不要指向未合并分支） | PR base = master |
| Root directory | 仓库根（`/`） | `package.json`、`vite.config.ts`、`index.html` 均在根 |
| Build command | `npm run build` | `scripts.build = vite build` |
| Build output directory | `dist` | `vite.config.ts: build.outDir = "dist"` |
| **环境变量（Production）** | **`VITE_API_BASE_URL=https://alexmike.lxi.be`** | 见 §3 |
| 环境变量（Preview，可选） | 同上；不设则会退回「直接发邮件」的静态行为 | 预览哈希域不在 CORS 白名单，设了也调不通（§7 R-3） |
| `NODE_VERSION` | `20`（建议显式设置） | `.nvmrc=20`、`vite ^5.4.8`；**Pages 不读 `.nvmrc`**，不设则用镜像默认值 |
| SPA 路由 | 已由 `public/_redirects`（`/* /index.html 200`）保证 | 仓库内已有，无需面板配置 |

> 无需任何构建期密钥：前端只用这一个 `VITE_*` 变量，全仓 `grep` 确认 `VITE_` 键仅 `VITE_API_BASE_URL` 一个。

---

## 3. 证据（本轮实测）

### 3.1 PR #1 与检查结果

| 项 | 值 |
|---|---|
| 状态 | `open` + `draft=true`（未转 Ready） |
| base / head | `master` / `feature/feedback-support-system` @ `46fdc5b` |
| 可合并性 | `mergeable=true`、`mergeable_state=clean`（无冲突） |
| 提交 / 文件 | 5 commits、178 files、+32 806 / −77 |
| 检查 | 仅 1 个：`Cloudflare Pages` = `success`（app: cloudflare-workers-and-pages） |

该 check 是**预览构建**：它证明了「Pages 项目能成功构建本分支」，但**不产生生产部署**，也不代表生产内容已更新。

### 3.2 两个前端域名是同一项目、同一（旧）构建

| 域名 | index.html SHA-256 | 入口脚本 |
|---|---|---|
| `https://nexora.christina.dpdns.org` | `cff5a382…44fc5` | `assets/index-DniHMy8A.js` |
| `https://nexora-lfb.pages.dev` | `cff5a382…44fc5` | `assets/index-DniHMy8A.js` |

两者 `index.html` **逐字节相同**、响应体同为 2368 B → 自定义域是同一 Pages 项目的别名（最终以面板 Domains 页确认）。DNS 只读解析：`nexora.christina.dpdns.org` → `172.67.180.15` / `104.21.96.122`（Cloudflare 代理），`nexora-lfb.pages.dev` → `172.66.44.191` / `172.66.47.65`；API `alexmike.lxi.be` → `212.227.88.145`（独立主机，非 Cloudflare）。

**含义（重要）**：一次部署会同时更新自定义域与 `pages.dev`；反之，只要不部署，两个域名都还是旧营销站。

`index-DniHMy8A.js` 中 `feedback` / `admin` / `lxi.be` 出现次数均为 0 → 确认是**无反馈/无后台**的旧构建。

### 3.3 `VITE_API_BASE_URL` 只作用于构建期，且不携带任何秘密

- 消费点仅两处：`src/config/site.ts:21`（`apiBaseUrl`）与 `:37`（`getApiBaseUrl()`），均为 `import.meta.env.VITE_API_BASE_URL ?? ""` 后去尾斜杠。
- **注入方式可证**：以 `VITE_API_BASE_URL=https://alexmike.lxi.be` 构建 → 产物 `index-_AV4Q7z9.js`（301.46 kB），该 URL 在产物中出现 **2 次**（对应上述两处读取）。
- **反向可证**：不带变量构建 → 产物 `index-BGQsT1gE.js`，URL 出现 **0 次**；该哈希与 PR 预览所服务脚本**完全一致** → **PR 预览构建确实没读到这个变量**（Pages 项目未在生产/预览环境配置它）。
- **不泄密**：产物中 `RESEND_API_KEY`、`FORM_SECRET`、`IP_SALT`、`ADMIN_TOKEN`、`nexora_admin` 出现次数均为 **0**；`dist/` 不在 Git（`.gitignore:14`）。
- `tsc --noEmit -p tsconfig.app.json`：**0 错误**。构建后已恢复默认构建（仓库态为无变量产物），未部署。

> 结论：这个值就是一个公开的 API 基址，写进前端 bundle 是设计使然；它不参与任何鉴权，也不含后端环境变量。

### 3.4 部署后浏览器 Origin 与生产 CORS 一致

- 部署后页面 Origin 只会是 `https://nexora.christina.dpdns.org` 或 `https://nexora-lfb.pages.dev`（两者同项目）。
- 生产 `ALLOWED_ORIGINS` 现值 = 这两个域（本轮未改动生产，沿用本会话已实测结果）：预检返回 `204` + `Access-Control-Allow-Origin: <该域>` + `Access-Control-Allow-Credentials: true`；`localhost:5173`、PR 预览哈希域、`evil.example` 均**无** ACAO。
- 生产 `/health` 响应头实测：`Server: Apache`、`Strict-Transport-Security: max-age=31536000`、`Access-Control-Allow-Credentials: true`、`Cache-Control: no-store`。
- 站点自身一致性：`src/config/site.ts:12 url` = `https://nexora.christina.dpdns.org` = 生产 `PUBLIC_ORIGIN`。

**因此：部署后前端 Origin ⊆ 白名单，无需再动 CORS。**

---

## 4. 本轮修改的文件（2 个）

### 4.1 `deploy/env.production.example`

- `ADMIN_COOKIE_SAMESITE`: `Lax` → **`None`**（与线上架构 A 实际配置对齐，消除"照模板改会把后台改坏"的隐患）。
- 注释重写为 A/B 双口径：**A（当前）= `None` + `Secure`**，含三条硬性提醒（必须大写、不加引号、小写 `none` 会静默回退 `Lax`）与第三方 Cookie 现实限制；**B（终态，Pages Functions 同源代理）= `Lax` + `Secure=true`**；并标注"改后须冷启动才生效"。

### 4.2 `docs/DEPLOYMENT_P4.md`

- §1.1 表格「管理会话」行：补注"架构 A：跨站直连；架构 B 同源代理则改 `Lax`"。
- §2.2 模板后新增「关于 `ADMIN_COOKIE_SAMESITE` 的 A/B 口径（2026-12 更新）」段落，明确 A/B 不可混用、Safari/iOS 不可用、改后需重启。

两处合计 `+29 / −4`，**无代码改动、无 `.env` 改动、无模板值以外的行为变化**。

> `README.md:248` 原文已是条件式表述（"when the SPA and API are on different sites"），准确，未改。`backend/.env.example` 面向本地同源开发（`Lax`），未改。

---

## 5. Apache 反向代理 / X-Forwarded-For：**未验证**（保持原状）

| 检查 | 结果 |
|---|---|
| Apache 配置目录 | `/etc/apache2`、`/etc/httpd`、`sites-enabled`、`conf.d` **均不存在** —— SSH 会话在 `bwrap` 命名空间内，`/etc` 被 `--ro-bind /etc/lxi-hosting-access/identities/7826` 替换为精简目录，不含 Web 服务器配置 |
| Apache 进程 | 不可见（`--unshare-pid`，`pgrep` 只见 bwrap 与自身 shell） |
| 访问/错误日志 | `/workspace/logs/*_log` 是指向 `/var/log/virtualmin/alexmike.lxi.be_*` 的符号链接，但目标目录未挂载 → `No such file or directory`，无法读取日志格式与客户端 IP |
| 命名空间内监听 | 仅 `0.0.0.0:8000`（本应用），与"Apache 对外 443 → 反代 8000"一致，但**不能据此推断 XFF 处理方式** |

**结论：本轮没有取得任何可直接证明 `X-Forwarded-For` 传递方式的证据。**
`backend/src/app.js:31` 的 `trust proxy = 1` **未改动**，也不会在没有证据的情况下改动（错配会让限流键 `req.ip` 全部塌陷为一个 IP，或让 IP 可被伪造）。

关闭该项需要**人工**（任选其一，均只读）：
1. LXI/Plesk 面板 → 该域 Apache 配置，查看 `ProxyPass`/`RequestHeader set X-Forwarded-For` 或 `RemoteIPHeader`；
2. 面板日志查看器打开 `alexmike.lxi.be_access_log`，看一条真实请求记录的客户端 IP 是公网 IP（说明有传递/重写）还是 `127.0.0.1`；
3. 面板日志查看器确认日志格式是否包含 `%{X-Forwarded-For}i`。

---

## 6. 部署后验收步骤（按序，需授权）

| # | 动作 | 判定标准 |
|---|---|---|
| 1 | 在 Pages 项目为 **Production** 增加 `VITE_API_BASE_URL=https://alexmike.lxi.be`（建议同时设 `NODE_VERSION=20`） | 面板中变量出现在 Production 环境 |
| 2 | 合并 PR #1（**当前未授权**）或对已合并提交触发生产部署 | 部署日志出现本次 commit；check `Cloudflare Pages` 成功 |
| 3 | 校验产物已注入 | `curl -s https://nexora.christina.dpdns.org/` 取入口脚本（哈希应≠`DniHMy8A`）；`grep -c alexmike.lxi.be` 该脚本 ≥1 |
| 4 | 浏览器打开 `/support`，DevTools → Network | 请求发往 `https://alexmike.lxi.be/api/...`；预检 `OPTIONS` 为 `204` 且带 ACAO；**首次请求可能 6–10 s**（休眠唤醒） |
| 5 | 反馈提交流程（需先授权发 1 封真实验证码邮件） | `send-code` 200 → 收信 → `verify-code` 200 → `POST /api/feedback` 返回 `reference` |
| 6 | 管理员登录（Chrome/Edge 桌面） | 登录 200；DevTools → Application → Cookies 中 `nexora_admin` 为 `SameSite=None; Secure; HttpOnly; Path=/api/admin`；随后一次写操作 200（CSRF 正常） |
| 7 | 反例 | Safari / iOS 登录预期失败（第三方 Cookie 拦截）——**已知不支持，不算缺陷** |
| 8 | 回滚 | 若第 3–6 项不达标：Pages → Deployments → 对上一版 `Rollback`（秒级，不改 DNS、不动后端） |

> 第 5 项是唯一需要"真实发信"的环节；第 6 项若不愿发信，可先在预览/本地验证逻辑，但**生产 Cookie 头仍只能靠一次真实登录观测**。

---

## 7. 尚存风险

| 编号 | 风险 | 级别 | 处置 |
|---|---|---|---|
| R-1 | `trust proxy=1` 与真实代理跳数未证实；XFF 若被覆盖/追加方式不符，限流与审计 IP 可能失真（不会导致对外泄露，但影响风控有效性） | P1（未验证） | 见 §5 人工项；证据到位前不改代码 |
| R-2 | 架构 A 下管理后台是**第三方 Cookie**：Safari/iOS 必然失败，Chrome 无痕或用户关闭 3PC 会表现为"登录成功、随后 401" | P2（产品约束） | 已写入模板与部署文档；若要全平台，需转架构 B（同源代理） |
| R-3 | PR 预览哈希域（`a3dbd118.nexora-lfb.pages.dev`）**不在** CORS 白名单 | P2（流程） | 预览只能验 UI；要验接口须部署到正式域，或加通配（代码改动，未授权） |
| R-4 | 无启动期校验：`SameSite=None` 不强制 `Secure`；`SameSite` 无大小写规范化；`bool()` 拼错静默 false | P3（代码债） | 建议下批加校验 + 启动日志打印 `SameSite/Secure/publicOrigin` |
| R-5 | 后端为单实例 Free 计划，空闲挂起；首包 6–10 s，且**不可用保活规避**（既定约束） | P2（体验） | 前端已设 60 s 超时；页面文案可提示冷启动 |
| R-6 | PR #1 未合并即部署分支，会让生产跑未合并代码 | P2（流程） | 先合并再部署（需授权） |
| R-7 | 生产前端今日仍是旧营销站，反馈/后台 UI 尚未对外 | —（现状） | 由第 6 节步骤关闭 |

---

## 8. 是否具备上线条件

**具备。** 判定依据：后端功能/安全已验证（后端 355/355、前端 33/33、`tsc` 0 错误、本地同配置复刻 20/20，本会话已完成且本轮源码未变，故未重复执行）；生产四项配置已生效并经冷启动实测；部署参数与 Origin 一致性本轮已闭环。

**阻塞项只有一个是"动作"而非"缺陷"**：前端尚未带变量构建部署（本轮明令禁止）。需要三项授权后即可上线：
1. Pages 生产环境变量 `VITE_API_BASE_URL` + `NODE_VERSION=20`；
2. 合并 PR #1；
3. 触发一次生产部署（+ 若需完整验收，授权 1 封真实验证码邮件）。

---

## 9. Git 状态

```
BRANCH : feature/feedback-support-system
HEAD   : 46fdc5bad7dc211d72d0396ea64bde4f52514d8d
MASTER : 37661e55091ccf7d1a1edfa0e4aae6c1808b45e5
tracked 变更 : 2   (deploy/env.production.example, docs/DEPLOYMENT_P4.md)
staged       : 0
untracked    : 15  (14 份既有报告 + 本报告)
```

- 未 commit、未 push、未合并 PR、未部署、未改 DNS / Apache / 生产 `.env` / 数据库结构。
- `dist/` 为默认构建（无 `VITE_API_BASE_URL`），且已被 `.gitignore` 忽略，不构成部署动作。
