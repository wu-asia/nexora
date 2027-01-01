# Nexora LXI Phase 4.1 — BATCH38-B1 生产配置问题修复方案审计（只读）

> 批次性质：**只读方案审计**。未改代码、配置、Git、PR、Cloudflare、LXI、DNS、数据库；未新增公网请求；未读取任何生产 `.env`、环境变量、密钥或 root-owned 文件。
> 生成时间：2026-12-13 18:31 (+0800)　查询起点 Git：`46fdc5b` / `feature/feedback-support-system` / master `37661e5`

---

## 0. 基准与证据等级约定

| 项 | 实测值 |
|---|---|
| 分支 | `feature/feedback-support-system` |
| HEAD | `46fdc5bad7dc211d72d0396ea64bde4f52514d8d` |
| 本地 master | `37661e55091ccf7d1a1edfa0e4aae6c1808b45e5` |
| 暂存 / 未暂存 | 0 / 0 |
| 未跟踪 | 8 个历史报告（BATCH32–37、38A、38B0） |

证据等级（全文统一）：

- **[V] 已验证**：本批直接读取源码/配置模板，或已有报告中对**生产实测**（Header、响应体、`.env` 内容）的记录。
- **[I] 推断**：基于已验证事实的合理推理，未直接观测。
- **[U] 无法确认**：本环境只读权限不足，或必须由用户/LXI 管理员确认。
- **[M] MANUAL REQUIRED**：只能由用户本人或 LXI 管理员在其面板/主机上完成，本代理禁止代做。

---

## 1. 三个问题的现状

### 1.1 P1-1 — 反向代理与客户端 IP 信任链

| 事实 | 位置 | 等级 |
|---|---|---|
| 后端固定 `app.set("trust proxy", 1)`，注释写明「InstaBox HTTPS proxy 下一跳」 | `backend/src/app.js:29-31` | [V] |
| 全项目**所有** IP 取值均走 `req.ip`，无任何位置直接解析 `X-Forwarded-For` | 见 §2.1 调用点清单 | [V] |
| `req.ip` 先经 `hashIp()` 加盐 SHA-256 再落库，**从不存明文 IP** | `backend/src/utils/token.js:81-86` | [V] |
| 限流计数落 SQLite（非内存），键含 IP 哈希 → 重启不丢、跨进程一致 | `backend/src/middleware/rateLimit.js:1-60` | [V] |
| 公网入口为 Apache（`Server: Apache` / `X-Powered-By: PleskLin`），反代到 Node | BATCH38-A §2（生产实测） | [V] |
| Apache 对客户端自带 `X-Forwarded-For` 是**覆盖 / 追加 / 透传**未确认 | BATCH38-A U-B | [U] |
| 后端监听 `0.0.0.0`（全部网卡） | `backend/src/index.js:19` | [V] |

**关键结论**：当前架构下 `req.ip` 的取值完全取决于 Apache 的 XFF 处理方式；`trust proxy=1` 本身不是缺陷，缺陷是「该取值的正确性从未被验证」，且后端在所有网卡上监听使绕过代理的直连成为可能。

### 1.2 P1-2 — Cookie 配置三方不一致

| 来源 | `ADMIN_COOKIE_SECURE` | `ADMIN_COOKIE_SAMESITE` | 等级 |
|---|---|---|---|
| 代码生产默认 | `isProduction` → **true** | `isProduction ? "None" : "Lax"` → **None** | [V] `config/index.js:158-163` |
| `backend/.env.example`（开发模板） | `false` | `Lax` | [V] |
| `deploy/env.production.example`（生产模板） | `true` | **`Lax`**（注释按方案 B 写） | [V] |
| **生产实际生效值** | **false**（Header 无 `Secure`） | **Lax** | [V] BATCH8 §3 探针实测 |

Cookie 实际构造（`backend/src/middleware/adminSession.js:31-41`）：

```
nexora_admin=<token>; HttpOnly; Path=/api/admin; SameSite=<cfg>; Max-Age=<ttl>[; Secure]
```

- 无 `Domain` → **host-only**，天然绑定 API 主机。
- `Path=/api/admin` → 不会随 `/api/feedback`、`/api/auth` 等请求发送。
- **无 `Partitioned`（CHIPS）**，无 `__Host-` 前缀（后者要求 `Path=/`，与现有 Path 互斥，不建议改）。

**关键结论（本批升级为功能性缺陷）**：生产当前是**跨站架构 A**（`nexora.christina.dpdns.org` → `alexmike.lxi.be`，不同 eTLD+1），而 Cookie 是 `SameSite=Lax; 无 Secure`。跨站 `fetch(credentials:"include")` 浏览器**不会附带** Lax Cookie → 管理员登录成功后所有 `/api/admin/console/*` 请求 401。即**管理后台当前不可用**，这不是理论风险，是 BATCH8 已在 Header 层复现的事实。

### 1.3 P1-3 — `PUBLIC_ORIGIN` 回传 `http://localhost`

| 事实 | 位置 | 等级 |
|---|---|---|
| 当前代码默认值是**真实域名** `https://nexora.christina.dpdns.org` | `backend/src/config/index.js:116-119` | [V] |
| `PUBLIC_ORIGIN` 仅用于两处：① `GET /api/feedback/types` 的 `site.publicOrigin`；② 并入 `requireAdminCsrf` 的 Origin 白名单 | `controllers/feedback.js:146`、`adminSession.js:63-67` | [V] |
| **不参与** Cookie 生成、不参与 CORS 白名单（CORS 用 `ALLOWED_ORIGINS` + `BUILTIN_ORIGINS`） | BATCH8 §3 更正 | [V] |
| 生产 `GET /api/feedback/types` 实测返回 `"publicOrigin":"http://localhost"` | BATCH38-A / 38B0 公网 GET | [V] |
| 生产 `.env` 该行原值为 `PUBLIC_ORIGIN=http://localhost` | BATCH8 §3 C3（读的是生产 `.env`） | [V] |
| 旧 `server/` 代码默认值是 `http://localhost:5173`（**带端口**） | `66ab2bc:server/src/config.js:63` | [V] |
| BATCH8 §7.2 曾给出改法（→ 真实域名），但**从未执行**（生产仍返回 localhost） | BATCH8 §7.2 + 本批实测 | [V] |

**关键结论**：`http://localhost`（无端口）与旧代码默认值（`:5173`）**不匹配**，与生产 `.env` 记录**逐字匹配** → 根因是生产 `.env` 显式配置，不是代码默认值回退，也不是新版代码缺陷。同时该值把 `http://localhost` 塞进了 CSRF Origin 白名单（安全面冗余，P2）。

---

## 2. P1-1 修复方案

### 2.1 `req.ip` 依赖面（全量清单）

| 用途 | 位置 | 限额（默认） | 被伪造后的后果 |
|---|---|---|---|
| 反馈提交 | `routes/feedback.js:20` | 5 次 / 10 min | 刷库、刷通知 |
| 工单查询 | `routes/feedback.js` lookup | 30 次 / 10 min | 暴力猜工单号 |
| 联系表单 | `routes/contact.js:38,119` | 3 次 / 10 min | 刷邮件 |
| 发验证码 | `routes/auth.js:28` | 10 次 / 1 h | **消耗 Resend 配额/费用** |
| 校验验证码 | `routes/auth.js` verify | 20 次 / 15 min | 6 位码爆破（10⁶） |
| 管理员登录 | `routes/adminAuth.js:24,72-128` | 8 次 / 15 min | 后台账号爆破 |
| 审计日志 | `services/audit.js:15` | — | 审计溯源失真 |
| 工单 `ipHash` | `controllers/feedback.js:57` | — | 滥用无法关联 |

结论：IP 是所有反滥用机制的唯一维度。IP 失真 = 全部限流失效，且**发信配额**是最直接的金钱与声誉风险。

### 2.2 三种 Apache 行为下的后果推演（不猜测，只列分支）

设客户端发送 `X-Forwarded-For: 203.0.113.9`（伪造），真实 IP = `R`，`trust proxy=1` 取 XFF **最右一段**：

| Apache 行为 | 到达 Express 的 XFF | `req.ip` | 安全性 |
|---|---|---|---|
| **覆盖**（`RequestHeader set` / `mod_remoteip`） | `R` | `R` | ✅ 安全，限流准确 |
| **追加**（`mod_proxy_http` 默认） | `203.0.113.9, R` | `R` | ✅ 安全（伪造值被挤到左侧），限流准确 |
| **透传**（不写 XFF） | `203.0.113.9` | `203.0.113.9` | ❌ **可无限伪造**，全局限流失效 |
| 前方还有一层（CF 代理 Apache） | `R, <CF边缘IP>` | `<CF边缘IP>` | ⚠️ 所有用户共享一个桶 → 5 次后全站 429（服务型故障） |

只有「透传」和「多层代理」两种是真问题；「覆盖/追加」下现有 `trust proxy=1` 是**正确的**。因此**不能凭推断改代码**，必须先定行为（§2.3 V1）。

### 2.3 生产验证方法（零新增公网请求）

**V1（首选，纯日志，管理员执行）**：BATCH38-A 已发出过 1 次带 `X-Forwarded-For: 203.0.113.9` 的 GET `/api/feedback/types`（约 2026-12-13 17:5x）。请 LXI 管理员在 Apache access_log 中按时间窗检索该标记：

```bash
grep -n "203.0.113.9" /var/www/vhosts/*/logs/access_log* | tail -5
```

- 日志同时含 `203.0.113.9` 与真实 IP 且真实 IP 在后 → **追加**（安全）
- 日志只有真实 IP → **覆盖**（安全）
- 日志只有 `203.0.113.9` → **透传**（需修，见 §2.4 方案 R2）
- 若日志格式未记录 XFF（`%{X-Forwarded-For}i` 缺失），改用 V2。

**V2（备选，无需改代码）**：在 Apache 侧临时把 `%{X-Forwarded-For}i` 加入日志格式（属配置改动，需授权），再发一次同类 GET 后读日志。**不建议**用「伪造不同 XFF 打限流接口看桶是否分裂」的方式验证——那需要真实写 `rate_limits` 并消耗生产配额，本批禁止。

**V3（应用侧，仅预发布环境）**：在非生产实例临时加 `X-Debug-Client-IP` 响应头或 `LOG_LEVEL=debug` 打印 `req.ip`。**禁止在生产加调试头**。

### 2.4 推荐的最小安全配置

**R1（默认，若 V1 判定为覆盖/追加）——不改后端代码**

```
后端：保持 app.set("trust proxy", 1)
边缘：Apache 显式覆盖（推荐，消除不确定）：
      RequestHeader set X-Forwarded-For "%{REMOTE_ADDR}s"
      或 mod_remoteip + RemoteIPHeader X-Forwarded-For（仅信任已知 CF 段）
网络：3001/8000 不对公网开放（防火墙或改 bind 127.0.0.1，若 Apache 同机）
```

理由：覆盖式边缘 + 一跳信任 = 全链路唯一可信来源，且不依赖 Apache 版本默认行为。

**R2（仅当 V1 判定为透传）——必须边缘修，不要只改后端**

单纯调 `trust proxy` 数值无法解决：XFF 本身就是攻击者可控输入。可选：① 边缘覆盖（首选）；② 后端改为**不读 XFF**（`trust proxy=false`），代价是所有用户共享 Apache 一个桶（5 次/10min 后全站 429），**不可接受**，仅作临时止血。

**R3（仅当生产确实存在 CF → Apache 两层）**

```
app.set("trust proxy", 2)   // 并在注释中写明链路：客户端 → CF → Apache → Express
```

必须同时确认 CF 已在边缘覆盖 `${X-Forwarded-For}`，否则跳数增加仍不安全。

**R4（推荐附带，防御纵深，与 R1/R2 独立）**

- `app.listen(port, "127.0.0.1")`（仅当 Apache 与 Node 同机）或防火墙封 3001/8000。
- 理由：`0.0.0.0` + `trust proxy=1` 组合下，直连可自带 XFF 完全绕过 Apache 的任何策略。
- 代价：若 Apache 在另一台主机反代（跨机），改 bind 会断链 → **必须先确认拓扑** [U]。

### 2.5 回滚

| 变更 | 回滚动作 | 风险 |
|---|---|---|
| R1 边缘覆盖 | 删除该 `RequestHeader`/`RemoteIP*` 指令并 reload Apache | 低，无状态 |
| R3 `trust proxy=2` | 改回 `1` 并重启 Node | 低，无数据变更 |
| R4 bind/防火墙 | 改回 `0.0.0.0` / 放开端口并重启 | 低，但需同批恢复 |

无数据库写、无 schema 变更，回滚不影响数据。

### 2.6 必须由 LXI 管理员完成

1. 读 Apache vhost 配置，确认 `ProxyPass` 目标与 XFF 指令（[M]）。
2. 按 V1 检索 access_log 并回报 XFF 形态（[M]）。
3. 如实施 R1，修改 Apache 配置 + `apachectl configtest` + graceful reload（[M]）。
4. 确认 3001/8000 是否公网可达（[M]）。

---

## 3. P1-2 修复方案

### 3.1 冲突矩阵

| 架构 | 浏览器视角 | 必需 SameSite | 必需 Secure | 当前生产值 | 结果 |
|---|---|---|---|---|---|
| **A 跨站直连**（现状） | 第三方 Cookie | **None** | **true** | `Lax` / false | ❌ 跨站请求不带 Cookie → 管理端 401 |
| **B 同源代理**（目标） | 第一方 Cookie | **Lax**（`None` 亦可） | **true** | `Lax` / false | ⚠️ SameSite 正确，但缺 `Secure` |

补充硬约束（浏览器行为，非本项目代码）：

- `SameSite=None` **必须**配 `Secure`，否则 Chrome/Edge 静默丢弃 Cookie（BATCH8 C2 已本地复现）。
- 即便 `None; Secure` 正确，**Safari ITP** 与 **Firefox ETP** 默认阻断第三方 Cookie → 架构 A 下管理后台在 Safari/Firefox **不可用**，无代码解法。
- Chrome 第三方 Cookie 长期淘汰方向未变 → 架构 A 属**临时态**。

### 3.2 推荐配置

**架构 A（现在必须先恢复可用）**

```ini
ADMIN_COOKIE_SECURE=true
ADMIN_COOKIE_SAMESITE=None
```

- 覆盖范围：Chrome/Edge 可用；Safari/Firefox 仍不可用（记录为已知限制）。
- 两行**必须同批改**，单独改 `None` 会导致 Cookie 被丢弃，故障更隐蔽。

**架构 B（同源代理上线后）**

```ini
ADMIN_COOKIE_SECURE=true
ADMIN_COOKIE_SAMESITE=Lax
```

- 此时 `deploy/env.production.example` 现有值（`true`/`Lax`）**恰好正确**，无需再改模板。
- 切换动作 = 改一行 env + 重启，无代码改动、无 Cookie 名变更（用户无感，旧 Cookie 自然过期）。

### 3.3 涉及文件

| 文件 | 现状 | 建议 |
|---|---|---|
| `backend/src/config/index.js:158-163` | 生产默认 `None`+`true`；无任何校验（`None` 不强制 `Secure`、非法值静默落 `Lax`） | 增加启动期校验：`isProduction && sameSite==="None" && !secure` → **throw**；非法 SameSite 值 → throw |
| `deploy/env.production.example:34-38` | `Lax` / `true`，注释按方案 B 写 | 增加「架构 A 临时配置」注释块，避免照抄模板到 A 架构后管理端静默失效 |
| `backend/.env.example:78-83` | 开发值 `false`/`Lax` | 仅补注释说明 A/B 差异，值不变 |
| `backend/test/infra.test.js` 或新增 `cookie-config.test.js` | 无生产档位覆盖（BATCH8 C5） | 增加「生产 + None 无 Secure → 启动失败」断言 |
| `backend/src/middleware/adminSession.js` | 构造逻辑正确 | **无需改动** |

### 3.4 兼容性风险

1. 生产环境改为 `None` 后，若前端仍未注入 `VITE_API_BASE_URL`，请求根本到不了后端 → 需与前端发布同批验收（BATCH7 R2）。
2. 改 `Secure` 要求浏览器侧为 HTTPS；Apache 终止 TLS 不影响（浏览器看到的是 HTTPS）。
3. 已有会话 Cookie 会在下次登录时按新属性重发；旧 Cookie 不满足新属性时浏览器可能并存两份同名不同 Path 的 Cookie → 建议改后让管理员**登出一次**再登录。
4. 方案 B 切换时，`Set-Cookie` 由 Pages Function 返回，Cookie 落在 `pages.dev` 域，`Path=/api/admin` 仍适用；**不要**给 Cookie 加 `Domain`。

### 3.5 回滚

纯 env 改动 → 还原两行 + 重启即可，无数据影响。若新增了启动校验且回滚到旧值会触发 throw，则需同批回滚校验代码（单个 commit）。

---

## 4. P1-3 修复方案

### 4.1 根因候选与证据等级

| # | 候选 | 证据 | 等级 | 判定 |
|---|---|---|---|---|
| 1 | 生产 `.env` 显式写 `PUBLIC_ORIGIN=http://localhost` | BATCH8 §3 直接读取生产 `.env`；值与线上回传**逐字一致**（无端口） | [V] | **成立（主因）** |
| 2 | 旧 `server/` 代码默认值回退 | 旧默认是 `http://localhost:5173`（带端口），且生产 health 为新版字段 | [V] | **排除** |
| 3 | 新版代码默认值错误 | 默认值为真实域名 | [V] | **排除** |
| 4 | dotenv 未加载/被覆盖 | `optional()` 取 `process.env` 优先；无论哪种路径，取值都必须来自某处显式配置 | [V] | 不成立（但意味着**平台 env 与文件可能各有一份**） |
| 5 | 同一文件存在重复 `PUBLIC_ORIGIN=` 行（后者覆盖前者） | 未读生产文件 | [U] | 需 M 项核实 |
| 6 | 平台注入的环境变量覆盖了文件值 | BATCH7 已证实平台会注入 `PORT` | [I] | 需 M 项核实 |

### 4.2 推荐值

```ini
PUBLIC_ORIGIN=https://nexora.christina.dpdns.org
```

- 必须是**前端站点**地址（用于邮件工单链接与 meta 展示），不是 API 地址。
- 无尾斜杠；`config` 会自动 strip 尾部 `/`。
- 若未来绑定自定义域，改此一处（同时需改 `src/config/site.ts:10` 的同步注释与 `BUILTIN_ORIGINS`，属代码改动，另批）。

### 4.3 修改位置

| 位置 | 说明 |
|---|---|
| `/workspace/apps/nexora-test/.env`（生产实际文件） | BATCH7 记录任务命令为 `cd /workspace/apps/nexora-test && npm start` [V]；该文件 guest 不可读，须用户本人编辑 |
| 平台面板环境变量（若存在） | 若面板注入了同名变量，会覆盖文件值 → 必须一并核对 [M] |
| `deploy/env.production.example` | 已正确（真实域名），**不需改** |

### 4.4 修改后只读验证

| 层 | 动作 | 通过标准 |
|---|---|---|
| L1 静态 | `grep -c '^PUBLIC_ORIGIN=' .env` | 输出 `1`（排除重复键） |
| L2 运行 | `GET /api/feedback/types` | `site.publicOrigin` == `https://nexora.christina.dpdns.org` |
| L3 副作用 | 同上响应 | 响应体不再出现 `localhost` |
| L4 CSRF | 用允许 Origin 发 1 次预检 `OPTIONS /api/admin/auth/verify-code` | 仍返回 `204` + `Access-Control-Allow-Origin`（不回归） |

L2/L4 均只需 GET/OPTIONS，不产生写操作。

### 4.5 回滚

单行 env → 还原 + 重启。**注意**：回滚会把 `http://localhost` 重新注入 CSRF 白名单，故回滚应视为临时措施并记录原因。

### 4.6 附带安全项（P2）

`adminSession.js:66` 把 `config.publicOrigin` 并入 CSRF Origin 允许集。`PUBLIC_ORIGIN=http://localhost` 期间，任何 `Origin: http://localhost` 的写请求可通过 Origin 检查（仍需 CSRF Token，实际可利用性低）。修正 P1-3 即自动消除该白名单冗余，**无需单独改代码**。

---

## 5. 修改顺序与依赖

```
Step 0（只读，管理员）  V1 日志核对 Apache XFF 形态  ──┐
                                                      ├→ 决定 P1-1 是否需边缘改动
Step 1（用户，env）     备份 .env + 记录 sha256          │
                                                      │
Step 2（用户，一次写入 3~4 行 env）                      │
   PUBLIC_ORIGIN=https://nexora.christina.dpdns.org      │  ← 无依赖，可先做
   ADMIN_COOKIE_SECURE=true                             │
   ADMIN_COOKIE_SAMESITE=None   （架构 A 临时值）         │
   [可选] ALLOWED_ORIGINS 补真实两个 origin               │
                                                      │
Step 3（用户，一次重启） 重启 Nexora 应用 ────────────────┘
Step 4（只读验收）      L1–L4（§3.5 / §4.4）
Step 5（管理员，条件）  仅当 V1 判定透传/双层 → 改 Apache 或 trust proxy
Step 6（代码，另批）    增加 Cookie 配置启动校验 + 测试
Step 7（方案 B 上线时） 仅把 SAMESITE 改回 Lax + 重启
```

依赖关系要点：

- **P1-3 与 P1-2 可同批**（都是 env，同一次重启生效），无相互依赖。
- **P1-1 必须先验证后改**，且验证结果决定是否动代码；不得与 env 批次混在一起（否则无法归因）。
- 代码侧的 Cookie 校验（Step 6）必须在 Step 2 之后，否则生产旧值会直接触发启动失败（这是特性，但会造成非计划停机）。
- 方案 B 切换（Step 7）必须在 `functions/` 与 `_routes.json` 就绪之后，否则 Cookie 变 Lax 而架构仍是 A → 管理端再次 401。

---

## 6. 需要用户 / LXI 管理员手动确认（MANUAL REQUIRED）

| # | 事项 | 执行人 | 影响 |
|---|---|---|---|
| M1 | 生产 `.env` 路径与 `PUBLIC_ORIGIN`、`ADMIN_COOKIE_*` 当前生效值（只读 `grep -nE '^(PUBLIC_ORIGIN\|ADMIN_COOKIE_SECURE\|ADMIN_COOKIE_SAMESITE)='`） | 用户本人 | 决定 P1-2/P1-3 改法 |
| M2 | 该文件是否存在重复键；平台面板是否注入同名变量 | 用户本人 | 排除 §4.1 候选 5/6 |
| M3 | Apache vhost 的 `ProxyPass` 目标、`RequestHeader`/`mod_remoteip` 配置 | LXI 管理员 | 决定 P1-1 方案 R1/R3 |
| M4 | access_log 中 `203.0.113.9` 标记的 XFF 形态 | LXI 管理员 | P1-1 唯一判据 |
| M5 | 3001（或 8000）是否公网可达、Apache 与 Node 是否同机 | LXI 管理员 | 决定 R4 是否可行 |
| M6 | 管理员登出/重登一次（Cookie 属性变更后） | 用户本人 | 清除旧属性 Cookie |
| M7 | `.env` 修改前备份与 sha256 记录 | 用户本人 | 回滚依据 |
| M8 | 前端是否已带 `VITE_API_BASE_URL` 构建并发布 | 用户本人 | 决定验收是否可达 |

---

## 7. 需要后续单独授权的操作

| # | 操作 | 批次建议 |
|---|---|---|
| A1 | 编辑生产 `.env`（3–4 行） | BATCH38-B2（需明示授权 + 备份） |
| A2 | 重启 Nexora 应用进程 | BATCH38-B2（同批，重启前记录 sha/uptime） |
| A3 | 改 Apache 配置 / reload | 独立批次（LXI 管理员执行） |
| A4 | 修改 `backend/src/config/index.js` 增加 Cookie 校验 + 测试 | 代码批（走 Git 提交流程） |
| A5 | 修改 `deploy/env.production.example` 注释块 | 同 A4 |
| A6 | 实现 `functions/api/[[path]].js` + `_routes.json`（方案 B） | 独立设计批，仍不部署 |
| A7 | 改 `trust proxy` 数值或 bind 地址 | 视 M4 结果，单列 |

---

## 8. 风险分级汇总

| 级别 | 项 | 说明 |
|---|---|---|
| **P1** | P1-2 生产 Cookie 跨站失效 | 管理后台当前 401，**功能性缺陷**（非仅风险） |
| **P1** | P1-2 `Secure=false` | 会话 Cookie 缺 Secure 标志，HTTPS 降级/混合环境下可被明文回传 |
| **P1** | P1-1 XFF 若为「透传」 | 全部 IP 限流可绕过，直接冲击 Resend 配额与验证码爆破防护 |
| **P1** | P1-3 `publicOrigin=localhost` | 访客可见错误站点地址；工单链接错误；CSRF 白名单污染 |
| **P2** | `trust proxy` 无测试覆盖 | 回归时无人拦截 |
| **P2** | Cookie 配置无启动校验 | `None` 缺 `Secure`、非法值静默降级（BATCH8 C5） |
| **P2** | `env.production.example` 按 B 写、当前跑 A | 照抄模板即复现 P1-2 |
| **P2** | `localhost` 进入 CSRF 白名单 | 修正 P1-3 后自动消除 |
| **P2** | 后端 `0.0.0.0` 监听 | 直连可绕过边缘策略 |
| **INFO** | 无 `Partitioned`/`__Host-` | 当前 Path 与 `__Host-` 互斥，不建议 |
| **INFO** | `ALLOWED_ORIGINS` 仅 localhost（生产模板已正确） | 实际 CORS 通靠 `BUILTIN_ORIGINS`，配置债 |

**P0：无。** 三项均可在一次 env 批次 + 一次边缘确认内解决，不需要改架构。

---

## 9. 结论

**判定：CONDITIONAL**

- 三个问题的**根因已全部定位到配置层**，不是代码设计缺陷：
  - P1-1：`trust proxy=1` 本身正确，缺的是 Apache XFF 行为的确认（M4）；确认前不得改代码。
  - P1-2：生产 `.env` 把安全默认值降级为 `Lax`/`false`，在架构 A 下导致管理端不可用；应改 `None`+`true`（何时切回 `Lax` 取决于方案 B 上线时点）。
  - P1-3：生产 `.env` 显式 `PUBLIC_ORIGIN=http://localhost`，改为真实域名即可；旧代码默认值带 `:5173` 已被排除。
- 修复方案均为**最小改动**：P1-2/P1-3 纯 env（一次写入 + 一次重启）；P1-1 首选边缘覆盖（零代码），仅在 V1 判定异常时才动代码或 bind。
- 全部实施动作需按 §7 逐项授权，本批未执行任何修改。

**本批未做**：未改代码/配置/Git/PR/Cloudflare/LXI/DNS/数据库，未新增公网请求，未读取生产 `.env` 或任何密钥。**未进入 BATCH38-B2。**

---

## 10. 终态核对

| 项 | 值 |
|---|---|
| HEAD | `46fdc5bad7dc211d72d0396ea64bde4f52514d8d`（未变） |
| 分支 | `feature/feedback-support-system`（未变） |
| 本地 master | `37661e5…`（未变） |
| 暂存区 | 0 |
| 未暂存 | 0 |
| 新增文件 | 仅本报告 `docs/NEXORA_LXI_PHASE4_1_BATCH38B1_REPORT.md`（未跟踪） |
| 生产环境 | 未触碰（本批 0 次公网请求） |
