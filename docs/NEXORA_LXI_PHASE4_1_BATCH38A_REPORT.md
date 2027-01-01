# NEXORA LXI 迁移 Phase 4.1 — BATCH38-A 报告
## 部署架构只读审计（前后端连接方案 A/B 对比）

- **批次**：BATCH38-A
- **执行时间**：2026-12-13 18:14–18:22 GMT+8
- **分支 / HEAD**：`feature/feedback-support-system` / `46fdc5bad7dc211d72d0396ea64bde4f52514d8d`
- **GitHub Draft PR**：https://github.com/wu-asia/nexora/pull/1（本批未改动）
- **性质**：**严格只读审计**。未修改任何代码/配置/文档/数据库；未 git 写（add/commit/push）；未创建/修改/合并 PR；未操作 Cloudflare/LXI 面板、DNS、生产 `.env`、生产数据库；未部署/重启服务；未创建保活任务；未发送真实邮件或执行任何 API 写操作；未输出任何密钥。唯一写入为本报告。
- **允许的动作清单（实际执行）**：
  - 本地只读读取：BATCH9/34/37 报告、今日工作记忆、`backend/src/app.js`、`config/index.js`（片段）、`middleware/cors.js`、`middleware/adminSession.js`、`src/api/{admin,auth,feedback}.ts`、`deploy/nexora-api.service`、`deploy/env.production.example`（值脱敏）；HEAD 树 `functions/`/`_routes.json` 存在性检查。
  - InstaBox **只读** RPC：`list_machines`、`exec` 运行只读命令（`ps`、`ss`、`systemctl is-active/is-enabled`、`journalctl`、`/proc/<pid>` 只读属性、`find` 路径）。
  - **公网只读 HTTP**：对 `https://alexmike.lxi.be` 的 `/health`、`/`（根）、`/api/feedback/types` 共 7 次 GET/HEAD/OPTIONS（含带 Origin 的 CORS 与预检探测、XFF 探测、3 次计时 GET）——**全部 GET/HEAD/OPTIONS，0 次 POST/PUT/PATCH/DELETE**，未携带任何 Cookie/凭据。
- **证据分级**：本报告严格区分 **[已验证]**（本地代码实测 / 公网响应头与响应体实测 / InstaBox 只读 RPC 实测）与 **[推断]**（基于架构常识与历史报告的推论，未经本批直接验证）。

---

## 0. 结论摘要

| 项 | 结论 |
|---|---|
| 真实请求链路 [已验证] | 浏览器 → Cloudflare Pages（静态站）→ **跨站** HTTPS 直连 `alexmike.lxi.be` → **Apache（PleskLin, `Server: Apache`）** → 反代到 `0.0.0.0:3001` 的 Node 进程。**当前是方案 A（跨站直连），不是同源代理。** |
| 生产代码版本 [已验证] | 生产进程 cmdline = `node server/server.js`（旧 C1 前入口），**与当前 HEAD 的 `backend/src/index.js` 不一致**；但 health 报 `schemaVersion=4 / version=4 / environment=production`，且 `/api/feedback/types` 返回新版结构 → 生产是「能工作但路径/入口命名与仓库 HEAD 不同」的运行态，需人工核实部署路径（见 U-A）。 |
| 客户端 IP / XFF [部分验证] | 公网回显中无法直接读取 `req.ip`；`trust proxy=1` 在「Apache 反代」链路下取 XFF 最后一跳为客户端，前提是 Apache **覆盖而非追加** XFF。[推断] 若 Apache 用 `mod_proxy_http` 默认追加，则 `req.ip` 可能为 Apache 的回环地址 → 限流键失真。**须读 Apache 配置确认（guest 无权，见 U-B）。** |
| Cookie 现状 [已验证-代码] | `HttpOnly; Path=/api/admin; SameSite=<env>; Max-Age=<ttl>; [Secure]`，host-only（无 Domain）；env 模板 = `Lax + Secure=true`，但代码生产默认 = `None`。实际生效值取决于生产 `api.env`（本批未读）。 |
| CORS/CSRF [已验证] | 白名单 Origin（`nexora.christina.dpdns.org` / `nexora-lfb.pages.dev`）返回 `ACAO` + `ACAC=true`；非白名单 Origin 不返回 ACAO（浏览器拦截）；`OPTIONS .../verify-code` = 204 + 完整 CORS 头。**跨站直连在受控 Origin 下当前可用。** |
| CF Functions [已验证] | HEAD 树与工作区均**无** `functions/`、无 `public/_routes.json` → 方案 B 未实现。PR #1 的 CF check 为 **preview 构建，非生产部署**。 |
| 冷启动/超时 [已验证+推断] | 本机观测热态 GET 0.95–2.5s；沙箱 `autoSuspendAfterSeconds=1800`(30min)、`free=true`、`maxRunMinutes=480`。[推断] 休眠后 45s 冷启动仍 > `admin.ts` 的 30s 超时；`auth/feedback.ts` 为 60s，勉强覆盖。 |
| **推荐方案** | **方案 B（Cloudflare Pages Functions 同源代理）**，与 BATCH9 结论一致；但必须先解决本批新增的 P1-0（生产版本口径）与既有 P1（Cookie 方案统一、trust proxy 信任链），并处理 Fail open→Fail closed 与 `_routes.json`。**方案 B 不解决休眠/冷启动，属独立事项。** |

---

## 1. 实际检查的文件、配置与服务

### 1.1 本地源码 / 配置（只读）
| 文件 | 关注点 | 关键事实 [已验证] |
|---|---|---|
| `backend/src/app.js` | 信任链 / 路由 | `:31 app.set("trust proxy", 1)`（注释：InstaBox HTTPS 代理下客户端 IP 在 XFF）；挂载 `/api/contact`、`/api/feedback`、`/api/auth`、`/api/admin/auth`、`/api/admin/console`、`/api/admin` |
| `backend/src/config/index.js` | Cookie / PUBLIC_ORIGIN | `adminCookieSecure=bool(ADMIN_COOKIE_SECURE, isProduction)`；`adminCookieSameSite=optional(ADMIN_COOKIE_SAMESITE, isProduction?"None":"Lax")`；`publicOrigin` 代码默认 `https://nexora.christina.dpdns.org`；`allowedOrigins` 默认 `http://localhost:5173` |
| `backend/src/middleware/cors.js` | CORS | `BUILTIN_ORIGINS=[nexora.christina.dpdns.org, nexora-lfb.pages.dev]`；`credentials=true`；`optionsSuccessStatus=204`；`exposedHeaders=[Retry-After]` |
| `backend/src/middleware/adminSession.js` | Cookie 构造 / CSRF | `sessionCookie()` = `HttpOnly; Path=/api/admin; SameSite=<env>; Max-Age=<ttl>; [Secure]`，无 `Domain`；`requireAdminCsrf` 校验 `Origin ∈ (config.allowedOrigins ∪ BUILTIN_ORIGINS)` + `X-CSRF-Token` |
| `src/api/admin.ts` | 超时 / credentials | `TIMEOUT_MS=30_000`；`credentials:"include"`；`AbortSignal.timeout` |
| `src/api/auth.ts` / `feedback.ts` | 超时 | `TIMEOUT_MS=60_000`；API base 读 `SITE_CONFIG.apiBaseUrl` / `getApiBaseUrl()`，空值守卫存在（同源相对路径需改，见 BATCH9 §2） |
| `deploy/nexora-api.service` | 部署 unit | user unit；`EnvironmentFile=/data/nexora/secrets/api.env`；3 条平台 CA 保留；`Restart=always`；`StartLimit*` 在 `[Unit]` |
| `deploy/env.production.example` | 模板 | `ADMIN_COOKIE_SECURE=true`、`ADMIN_COOKIE_SAMESITE=Lax`（方案 B 口径）；Resend key 方案 A/B 注释并存；真实值均占位符 |
| HEAD 树 / 工作区 | Functions | `public/_redirects` 存在；**无** `functions/`、**无** `public/_routes.json` |

### 1.2 InstaBox 沙箱（只读 RPC）
| 项 | 实测值 [已验证] |
|---|---|
| 沙箱 | `thevpcc`，`state=running`，`free=true`，`autoSuspendAfterSeconds=1800`，`maxRunMinutes=480`，`persistentDiskGiB=20`，guest `user(uid=1000)` |
| 生产进程 | `PID 254140`，`/usr/bin/dumb-init -- node server/server.js`，已运行约 3 天；**guest 无权**读其 `/proc/<pid>/cwd`、`exe`（Permission denied） |
| 端口 | `0.0.0.0:3001` 与 `[::]:3001` LISTEN |
| systemd unit | `nexora-api.service` = `inactive` / `not-found`（该 unit 在 guest 视角未注册；生产进程由平台/root 以其它方式托管） |
| 日志 | `journalctl --user -u nexora-api.service` = No entries；系统日志 guest 无匹配 → 进程级日志不可只读观测 |
| 部署路径 | guest 视角**找不到** `/data/nexora/app/{server,backend}` 与任何 `backend/src/app.js` → 生产代码位于 guest 不可见（root/平台）路径 |

### 1.3 公网 HTTP（只读 GET/HEAD/OPTIONS，`https://alexmike.lxi.be`）
| 探测 | 结果 [已验证] |
|---|---|
| `GET /health` | **200**；body `{"ok":true,"status":"ok","uptimeSeconds":200,"db":"up","schema":"ok","schemaVersion":4,"version":4,"environment":"production"}` |
| `GET /` | 404（JSON，非 HTML → 已走后端 notFoundHandler，非 `_redirects` 假成功） |
| 响应头 | `Server: Apache`、`X-Powered-By: PleskLin`、`Strict-Transport-Security: max-age=31536000`、`Access-Control-Allow-Credentials: true`、`Access-Control-Expose-Headers: Retry-After`、`Vary: Origin`、`Cache-Control: no-store`、`Referrer-Policy: no-referrer`、`X-Frame-Options: DENY`、`X-Content-Type-Options: nosniff`；**未见** `Set-Cookie`（GET 不应有）、未见 `Content-Security-Policy` |
| `GET /api/feedback/types` | **200**；body 含 `site.publicOrigin = "http://localhost"`（P1 已验证） |
| CORS 白名单 Origin | 返回 `Access-Control-Allow-Origin: https://nexora.christina.dpdns.org` + `ACAC: true` |
| CORS 非白名单 Origin | **无** `Access-Control-Allow-Origin`（浏览器将拦截） |
| `OPTIONS /api/admin/auth/verify-code` | **204** + `Allow-Headers: Content-Type,Authorization,X-Requested-With,X-CSRF-Token` + `Allow-Methods: GET,POST,PATCH,DELETE,OPTIONS` + `ACAO` + `Max-Age: 86400` |
| 带伪造 `X-Forwarded-For: 203.0.113.9` GET | 仍 200，响应头无异常回显（无法从响应侧读取 `req.ip`，见 P1-1） |
| 3 次计时 GET /health | 0.95s / 2.49s / 1.75s（热态，无冷启动症状） |

---

## 2. 逐项审计结论（对应任务 §二 10 项）

1. **Cloudflare Pages ↔ LXI 真实链路** [已验证]：Pages 为纯静态站，浏览器跨站直连 `alexmike.lxi.be`；公网入口是 **Apache**，反代到本地 3001 的 Node。当前为方案 A。
2. **LXI 是否转发客户端 IP / XFF** [部分验证]：代码 `trust proxy=1` 假定一层可信代理；Apache 存在且必写 XFF，但是**覆盖还是追加**未知（guest 无法读 Apache 配置）。若追加则 `req.ip` 取到的是 Apache 写入值而非真实客户端，限流按连接聚合而非按访客。[推断，须 U-B 核实]
3. **`trust proxy=1` 是否正确** [已验证+推断]：单跳反代场景下 `trust proxy=1` 是常见取值；但存在两类风险：(a) 若 Apache 不覆盖 XFF，攻击者可直接伪造 `X-Forwarded-For` 绕过按 IP 限流；(b) 若改走方案 B 增加 CF 一跳，跳数需重算，否则限流退化为全局桶（BATCH9 §7.1）。当前值**可接受但须核实代理配置**。
4. **Cookie 配置与跨站行为** [已验证]：属性 `HttpOnly; Path=/api/admin; SameSite=<env>; Max-Age; [Secure]`，host-only。跨站方案 A 要求 `SameSite=None; Secure`；env 模板却写 `Lax`（方案 B 口径）；代码生产默认 `None`。**生产实际 env 未读 → 生效值未知（P1-2）**。Safari ITP/Firefox ETP 下 `None` 第三方 Cookie 存在被拦截风险。
5. **CORS / CSRF 与前端兼容** [已验证]：OPTIONS 预检 204、白名单 Origin 正确回显 ACAO、`credentials:true`；`requireAdminCsrf` 同时校验 Origin 白名单 + `X-CSRF-Token`。跨站直连在受控 Origin 下**当前兼容**；同源方案 B 下无需预检且更稳。
6. **CF Functions 能否做 `/api/*` 同源代理** [已验证-可行性 / 未实现]：BATCH9 已证明语义可行（15/15 断言），当前 HEAD 无 `functions/` → 未实施。实施需 5 类头部处理（BATCH9 §3.3 D1–D5）与信任链修正。
7. **`_redirects` / `_routes.json` / Functions 优先级** [已验证-文档 + 本地]：现仅 `public/_redirects`（`/* /index.html 200`）。Cloudflare 规则：**Functions 匹配的请求不套用 `_redirects`**（BATCH9 R1，利好 `/api/*`）；但**加 Functions 后默认所有请求都调用 Function**，须加 `public/_routes.json` 把静态资源排除（R2/R4）；免费档 Fail open 会使配额耗尽时 `/api/*` 回落 HTML 200（R3，当前 CF 配置为 Fail open）。
8. **LXI Free 休眠 / 冷启动 / 超时** [已验证配置 + 推断行为]：沙箱 `autoSuspendAfterSeconds=1800`、`maxRunMinutes=480`、`free=true`。本批热态 0.95–2.5s，未观测休眠唤醒。[推断] 30min 闲置后休眠、约 45s 冷启动仍存在；30s<45s 的超时风险（BATCH20 P2-1）未消除。项目硬约束禁止任何保活/探测。
9. **管理员 API 30s 超时是否足够** [已验证+推断]：`admin.ts` 30s、`auth/feedback.ts` 60s。冷启动 ~45s 时 admin 请求会先于后端就绪超时 → **30s 不足**；auth/feedback 60s 勉强覆盖但无余量。建议统一提到 ≥90s（实施项，非本批）。
10. **生产 env 与模板冲突** [已验证-模板/代码 + 未读生产]：代码生产默认 `None`，模板写 `Lax`；模板含 RESEND 方案 A/B 两套注释；生产 `api.env` 未读（禁止）。**生效值未知，冲突无法最终裁定（P1-2）**。另生产 `/api/feedback/types` 回传 `http://localhost`，与代码默认真实域名不一致 → 版本/配置口径问题（P1-0）。

---

## 3. 方案 A / 方案 B 对比

> 命名沿用本任务定义：**A = Cloudflare Pages → LXI 跨站直连**；**B = Cloudflare Pages Functions → LXI 同源代理**。
> （注：BATCH34 §6.2 曾把「同源代理」误标为「方案 A」，本批已按权威定义更正。）

| 维度 | **A. 跨站直连（当前态）** | **B. Pages Functions 同源代理（推荐）** |
|---|---|---|
| **安全性** | Cookie 需 `SameSite=None`，任何站点请求均携带，靠 CSRF Token+Origin 兜底；后端地址打包进 JS 可见 | Cookie 第一方 `Lax`，泄露面最小；后端地址仅存服务端 Function，不下发浏览器；CSRF 不降级 |
| **Cookie 兼容性** | ❌ Safari ITP / Firefox ETP 拦截第三方 Cookie，后台登录态易失效；Chrome 可用 | ✅ 各浏览器稳定，第一方 Cookie 无拦截；已实测 `Lax; Secure` 可达 |
| **IP 限流准确性** | 一跳（Apache），`trust proxy=1` 大体成立，但 XFF 覆盖/追加未核实，存在伪造或聚合风险 | 多一跳（CF Function），**须**修信任链：Function 用 `CF-Connecting-IP` 覆盖 XFF + 后端跳数调整，否则限流退化为全局桶（P1-1） |
| **性能与冷启动** | 少一跳，延迟最低；预检多一个 RTT（POST） | +1 跳（通常 <100ms），但同源无预检；**两者都不解决 30min 休眠 + 45s 冷启动** |
| **维护复杂度** | 最低：仅 2 行 env + CF Variables | 较高：新增 `functions/api/[[path]].js`、`public/_routes.json`、5 类头部处理、信任链、Fail closed |
| **免费计划适用性** | 适用；CF 免费 + LXI Free 闲置限制是主约束 | 适用但须控配额：Functions 免费 100k/天，须 `_routes.json` 收窄 + 监控；Fail open 须改 closed |
| **故障排查 / 回滚** | 简单：改 env 即可 | 排障多一层（Function 日志 + 上游）；回滚快（CF 回滚上一部署 ~1min，官方保留 100 部署/30 天），但须 L1/L3 成对回滚（BATCH9 §8.5） |

### 明确推荐
**推荐方案 B（同源代理）**，理由与 BATCH9 一致且被本批公网实测强化：
- 本批已验证跨站直连的 CORS/预检虽可用，但**生产 `/api/feedback/types` 回传 `http://localhost`** 与第三方 Cookie 拦截风险，使方案 A 在 Safari/Firefox 上不可靠；
- 同源代理把 Cookie 变为第一方、隐藏后端地址、消除预检，是长期正确架构；
- 代价可控（BATCH9 §8.1 的 8 步 + 回滚路径清晰），且本批已确认无 `functions/` 冲突、无产物耦合。

**但必须同时满足 4 个前置条件**（否则 B 会引入新故障）：① 解决 P1-0 生产版本口径；② 统一 Cookie 方案（生产 env 实际值确认后定 `Lax`/`None`）；③ 修正 trust proxy 信任链 + CF-Connecting-IP 覆盖 XFF（P1-1）；④ `_routes.json` + Fail closed + 超时提到 ≥90s。
**若目标只是「尽快在 Chrome 上验收后台」，可临时走方案 A**（`SameSite=None; Secure` + 改 PUBLIC_ORIGIN），30 分钟可验；但须记录为临时态，Safari 不可用。

---

## 4. 风险分级（P0 / P1 / P2）

### P0（阻断生产上线）
- **无明确 P0**（本地代码与 PR 状态健康）。但下列 P1-0 若在生产确认为「运行的是与 HEAD 完全不同的旧代码」，应升级为 P0——因功能与仓库不一致导致无法回滚到已知状态。

### P1（部署/连接前必须解决）
- **P1-0【本批新增】生产版本口径不一致** [已验证]：生产进程 `node server/server.js`，而 HEAD 入口为 `backend/src/index.js`；guest 视角无 `backend/` 路径；health `schemaVersion=4` 与新版反馈路由存在说明「功能可用但部署来源不明」。**须人工确认生产实际部署的代码来源与构建流程**，否则无法保证回滚一致性。
- **P1-1 trust proxy / XFF 信任链** [部分验证]：Apache 对 XFF 的覆盖/追加行为未核实；方案 B 增加一跳后跳数需重算。须读 Apache 配置（U-B）+ 实施 CF-Connecting-IP 覆盖 + 后端跳数调整。
- **P1-2 Cookie 方案冲突** [已验证]：代码生产默认 `None` vs env 模板 `Lax` vs 生产实际 env 未知。须按选定架构（A→None / B→Lax）统一并确认生产生效值（U-C）。
- **P1-3 `publicOrigin` 生产回传 `http://localhost`** [已验证]：`GET /api/feedback/types` 实测 `site.publicOrigin=http://localhost`，影响前端 meta 展示与邮件工单链接（BATCH8 C3 / BATCH9 §4 遗留）。须在生产 env 设 `PUBLIC_ORIGIN` 为真实前端域。

### P2（重要但非阻断）
- **P2-1 冷启动超时**：`admin.ts` 30s < 约 45s 冷启动；`auth/feedback.ts` 60s 无余量。建议统一 ≥90s + 前端友好提示。
- **P2-2 Fail open**：CF 当前 Fail open，配额耗尽时 `/api/*` 可能回落 HTML 200 → 建议 Fail closed + 前端 JSON 校验。
- **P2-3 `_routes.json` 缺失**（方案 B 实施时）：不加则全站请求调用 Function，浪费免费配额。
- **P2-4 证书/安全头**：公网未见 `Content-Security-Policy`（`public/_headers` 不存在，BATCH7 已记）；`X-Powered-By: PleskLin` 由 Apache 暴露，可考虑关闭（非阻断）。
- **P2-5 XFF 伪造绕过限流**：若 Apache 不覆盖 XFF，客户端可自带 `X-Forwarded-For` 影响 `req.ip`（与 P1-1 同源，实施时一并处理）。
- **P2-6 BATCH34 遗留 P2≈15**：30s 超时、`_redirects` 假成功、无 eslint、空 proof、smoke-test 防御纵深、`DB_PATH` 口径、schema 断言散落等（详见 BATCH34 §6.4 / BATCH20 / BATCH29）。

### INFO
- 生产响应 `Server: Apache` / `X-Powered-By: PleskLin` 为平台信息，非本应用代码；BATCH34 §6.2 的「同源代理=方案 A」措辞笔误已在本批更正；沙箱 `free=true` 与 30min 休眠为免费计划固有约束（不可通过保活规避，属项目硬约束）。

---

## 5. 推荐方案与决策建议

1. **架构方向**：选 **B（同源代理）** 作为目标；A 仅作临时/回退态。
2. **与方案选择无关、可先做的事**（A/B 下都正确）：设生产 `PUBLIC_ORIGIN` 为真实前端域（P1-3）；确认生产代码来源（P1-0）；核实 Apache XFF 行为（U-B）。
3. **实施 B 的顺序**（本批不实施）：修信任链 → 前端同源 base 语义（BATCH9 B-2）→ 新增 `functions/api/[[path]].js` → 新增 `public/_routes.json` → Fail closed → 超时 ≥90s → 本地 wrangler 验证 → 发布 + 线上验收（BATCH9 §8.3 的 V1–V8）→ 24h 配额观察。
4. **休眠/冷启动**：与 A/B 独立。若要根治必须换常驻付费方案（需用户授权，且违反当前 free 计划硬约束的「不保活」原则须一并重新评估）；本批不建议。

---

## 6. 后续 BATCH38-B 具体任务（本批不执行，待授权）

1. **人工核实项落地**（U-A/U-B/U-C/U-D，见 §7）：确认生产部署路径与构建流程、Apache XFF 覆盖/追加行为、生产 `api.env` 中 Cookie 三个变量的生效值、CF Variables（U2）与 Fail open 设置。
2. **据核实结果定稿方案**：若走 B，产出 `functions/api/[[path]].js` 与 `public/_routes.json` 的**设计稿/补丁草案**（含 D1–D5 头部处理与 CF-Connecting-IP 覆盖 XFF），仍不部署。
3. **信任链设计**：按 Apache 实测行为确定后端 `trust proxy` 取值（1 / 2 / 显式 CF 网段），给出可回滚的改动方案。
4. **超时与 Fail closed**：给出 `admin.ts` 超时提升与 CF Fail closed 的具体配置变更清单。
5. **验收清单**：复用 BATCH9 §8.3 V1–V8，补充本批 P1-0/P1-3 的回归断言。
6. **回滚预案**：复用 BATCH9 §8.5，明确 L1（CF 回滚）与 L3（后端 env）成对回滚顺序。
7. 全程保持只读/草案，直到用户逐项授权实施、部署、生产切换。

---

## 7. 尚需用户手动确认的事项

| 编号 | 事项 | 原因 | 影响 |
|---|---|---|---|
| **U-A** | 生产实际部署的代码来源 / 构建流程（为何进程是 `node server/server.js`，与 HEAD `backend/src/index.js` 不符） | guest 无权读 root 进程 cwd/env 与部署路径 | 决定回滚一致性与 P1-0 定级 |
| **U-B** | Apache 反代对 `X-Forwarded-For` 是**覆盖**还是**追加**；是否设置 `RemoteIPHeader` / `ProxyPreserveHost` | guest 无权读 Apache 配置 | 决定 `trust proxy` 跳数与限流准确性（P1-1/P2-5） |
| **U-C** | 生产 `api.env` 中 `ADMIN_COOKIE_SAMESITE` / `ADMIN_COOKIE_SECURE` / `PUBLIC_ORIGIN` 的生效值 | 禁止读取生产密钥/env | 决定 Cookie 方案定稿（P1-2/P1-3） |
| **U-D** | CF Pages Variables 表内容（U2）、自定义域绑定（U7）、Fail open/closed 设置、Functions 是否可用 | 禁止操作 CF 面板 | 决定方案 B 的环境变量与配额策略 |
| **U-E** | `nexora.christina.dpdns.org` 是 CF Pages 自定义域还是 Worker 路由 | 无面板访问 | 若是 Worker 路由，`functions/` 方案需改造 |
| **U-F** | 是否接受冷启动 45s（30min 休眠）；是否考虑付费常驻 | 涉及成本/计划，且项目硬约束禁止保活 | 决定超时策略与是否根治 |

---

## 8. 终态与禁止项核对

- Git：HEAD `46fdc5b`、分支 `feature/feedback-support-system`、暂存区、工作区 —— **均未变化**（报告生成为唯一新增未跟踪文件）。
- 生产环境：未修改 `.env`、数据库、配置；未重启/部署服务；未触发任何写 API；未发邮件；未创建保活/定时探测。
- 外部服务：未操作 Cloudflare/LXI 面板、DNS、GitHub PR；公网仅 GET/HEAD/OPTIONS 只读请求。
- 密钥：全程未读取/输出任何真实凭据（生产 env 未读；本地配置片段中密钥值已脱敏）。

**本批为只读架构审计，结论 CONDITIONAL（方案 B 推荐但须先解决 P1-0/P1-1/P1-2/P1-3 与人工核实项）。已停止，等待审核，不自行进入 BATCH38-B。**
