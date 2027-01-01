# BATCH40 — LXI 生产运行日志与 CORS 配置只读核验报告

- 执行时间：2026-12-13 19:57–20:10（+0800）
- 分支：`feature/feedback-support-system`，HEAD `46fdc5bad7dc211d72d0396ea64bde4f52514d8d`
- 性质：**全程只读**。未修改代码/配置/数据库，未访问 LXI 面板，未重启或唤醒服务，未发送邮件，未调用任何生产写接口
- 数据来源：用户提供的面板 `Recent output`（外部证据）+ 本地 feature 分支源码（HEAD）+ 既有批次已记录的公开 GET 结果
- **本批次新增生产请求：0 次**（未做任何探测，全部引用历史记录）

---

## 0. 结论摘要

| 问题 | 判定 |
|---|---|
| 面板 `cors allow-list: http://localhost:5173` 是否导致生产前端不可用 | **否**。`localhost:5173` 只是 env 解析结果，实际生效白名单 = 该值 **并集** 代码硬编码的两个生产域名 |
| 该日志值说明什么 | 说明生产 `ALLOWED_ORIGINS` **未按生产模板设置**（等于代码默认值）→ **配置漂移，P2** |
| `PUBLIC_ORIGIN` 是否参与 CORS | **不参与**；但**参与 admin CSRF 的 Origin 校验**（`adminSession.js:66`），`http://localhost` 因此被接受（不限端口）→ **P2** |
| LXI `sleeping` 是否等于服务不可用/崩溃 | **不等于**。日志为 systemd 正常停止（`Stopping` → `Deactivated successfully` → `Stopped`），**无失败迹象**；属空闲挂起，请求可唤醒 |
| Apache → Node 8000 是否有证据 | **有，且为高置信推断**：公网 `/health` 返回 Node 应用 JSON 且 `Server: Apache`，面板显示唯一监听 `0.0.0.0:8000`；但 `ProxyPass` 配置级证据仍缺失（MANUAL） |
| 是否需联系 LXI 官方 | **当前演示用途：不必**。若要求 7×24 常驻/明确 SLA/明确 XFF 保证 → **需要** |
| 新增 P0/P1 | **0 项**（P2 三项、INFO 两项） |

---

## 1. 已确认事实

### 1.1 代码级（本地 HEAD 实测，逐行引用）

| 编号 | 事实 | 位置 |
|---|---|---|
| F1 | CORS 白名单 = `config.allowedOrigins` **并集** `BUILTIN_ORIGINS` | `backend/src/middleware/cors.js:24` |
| F2 | `BUILTIN_ORIGINS` 硬编码两项：`https://nexora.christina.dpdns.org`、`https://nexora-lfb.pages.dev` | `cors.js:18-21` |
| F3 | `config.allowedOrigins` 来自 `ALLOWED_ORIGINS`，**默认 `http://localhost:5173`**（单值），逗号分隔、去尾斜杠，空值回落默认 | `config/index.js:105-108`、`optional()` 定义 `:38-41` |
| F4 | `config.publicOrigin` 来自 `PUBLIC_ORIGIN`，**默认 `https://nexora.christina.dpdns.org`** | `config/index.js:116-119` |
| F5 | 启动日志仅打印 `config.allowedOrigins`（不含 builtin、不含 publicOrigin） | `index.js:22` |
| F6 | `publicOrigin` **不在** CORS 白名单中；CORS 仅用 `allowedOrigins ∪ BUILTIN_ORIGINS` | `cors.js:24` |
| F7 | `publicOrigin` **参与** admin CSRF 的 Origin 允许集：`Set([...allowedOrigins, ...BUILTIN_ORIGINS, publicOrigin])` | `adminSession.js:62-67` |
| F8 | CORS 开启 `credentials:true`，仅白名单来源可用；无 Origin 的请求（curl/健康检查）直接放行 | `cors.js:28,43` |
| F9 | CORS 为**精确匹配**，无通配符/子域匹配（仅去尾斜杠 + 小写） | `cors.js:29-32` |
| F10 | `dotenv` 从**应用根**读取 `.env`，且不覆盖已存在的 `process.env`（面板注入优先） | `config/index.js:24`、`:26` |
| F11 | 端口取自 `PORT`，默认 `3000`；入口绑定 `0.0.0.0` | `config/index.js:87`、`index.js:18` |
| F12 | 启动日志格式：`listening on ...` / `env=... schema=v... db=...` / `cors allow-list: ...` / `legacy admin token: ...` | `index.js:20-23` |
| F13 | `/health` 返回 `ok/status/uptimeSeconds/db/schema/schemaVersion/version/environment`，**不含**路径、行数、环境变量、依赖版本 | `controllers/health.js:38-47` |
| F14 | 服务端保持：`keepAliveTimeout=65s`、`headersTimeout=70s`、`requestTimeout=120s`；代码注释明确「暂停的沙箱在首个请求时唤醒（约 45 s）」 | `index.js:28-31` |
| F15 | 前端超时：admin API **30 s**；auth / feedback **60 s** | `src/api/admin.ts:13`、`auth.ts:142`、`feedback.ts:153` |
| F16 | 前端**不使用** `site.publicOrigin` 生成链接（仅类型声明 + 测试桩） | `grep src/` 0 命中 |

### 1.2 日志级（用户提供的外部证据）

| 编号 | 观察 | 含义 |
|---|---|---|
| L1 | `cd /workspace/apps/nexora-test && npm start` → `node src/index.js` | 启动方式与 BATCH39 的 `package.json` 一致 |
| L2 | `listening on 0.0.0.0:8000` | 有效 `PORT=8000`（面板注入，非代码默认 3000） |
| L3 | `env=production schema=v4` | 与 `/health` 字段格式一致 → 运行的是 C1 之后的新版 backend |
| L4 | `db=/workspace/apps/nexora-data/nexora.db` | 与 BATCH39 实测目录/文件一致（212,992 B） |
| L5 | `cors allow-list: http://localhost:5173` | **= `config.allowedOrigins` 解析结果**（F5 决定），且与代码默认值逐字符相同 |
| L6 | `legacy admin token: disabled` | `ADMIN_TOKEN` 为空 → `legacyAdminTokenEnabled=false`（`config/index.js:130`） |
| L7 | `Node.js website · sleeping` | 面板任务状态：已挂起 |
| L8 | `Stopping lxi-job…` / `Deactivated successfully.` / `Stopped lxi-job…` | systemd 单元 `lxi-job` **正常停止**（非 failed、非 OOM、非 exit-code） |
| L9 | `CPU time 1.393s`、`memory peak 66.6M` | 单次运行累计资源，量级符合 Node 启动 + 少量请求 |

### 1.3 由 L5 + F3 + 模板反推（强证据）

| 对照项 | 值 |
|---|---|
| 代码默认 | `http://localhost:5173`（**1 项**） |
| `backend/.env.example` | `http://localhost:5173,http://127.0.0.1:5173`（**2 项**） |
| `deploy/env.production.example` | `https://nexora.christina.dpdns.org,https://nexora-lfb.pages.dev`（**2 项**） |
| 生产实际日志 | `http://localhost:5173`（**1 项**） |

→ 生产值**既不等于开发模板（2 项），也不等于生产模板（2 项）**，而与代码默认**逐字符相同**。
**判定（高置信）**：生产 `ALLOWED_ORIGINS` **未设或为空**，代码回落到默认值。
（不可区分「显式写成该单值」，但两种情况效果完全一致，不影响结论。）

---

## 2. A. CORS 配置核验

### 2.1 实际生效白名单（关键澄清）

```
生效 CORS allowList = { http://localhost:5173 }              ← env/默认
                     ∪ { https://nexora.christina.dpdns.org,
                         https://nexora-lfb.pages.dev }        ← 硬编码 builtin
```

设计意图写在代码注释里：builtin 的存在正是为了让「`.env` 配错也不会把站点锁死」（`cors.js:9-10`）。
**故：生产前端（`https://nexora.christina.dpdns.org`）与 Pages 生产别名（`https://nexora-lfb.pages.dev`）均可正常调用 API，本次日志值不构成生产功能故障。**

### 2.2 `PUBLIC_ORIGIN` 的角色（与 CORS 无关，但与 CSRF 有关）

| 用途 | 是否生效 | 说明 |
|---|---|---|
| CORS 白名单 | **否** | `cors.js:24` 不含 `publicOrigin` |
| admin CSRF Origin 校验 | **是** | `adminSession.js:66` 将 `publicOrigin` 加入允许集 |
| `/api/feedback/types` 的 `site.publicOrigin` | 是 | `controllers/feedback.js:146`（仅展示/工单链接语义） |
| 前端拼接链接 | 否 | F16：前端未使用该字段 |

⚠️ 因此 `PUBLIC_ORIGIN=http://localhost`（BATCH38-A 实测 `/api/feedback/types` 回传值）的**真实影响是**：
CSRF 的 Origin 允许集新增 **`http://localhost`（不限端口）**。这比 CORS 那条（精确 `http://localhost:5173`）**更宽**。

### 2.3 生产前端域名对照与白名单缺口

| 来源域名 | 是否可调用 API（credentials） | 依据 |
|---|---|---|
| `https://nexora.christina.dpdns.org`（自定义域） | ✅ 可 | builtin |
| `https://nexora-lfb.pages.dev`（Pages 生产别名） | ✅ 可 | builtin |
| `https://<hash>.nexora-lfb.pages.dev`（**分支/预览部署**） | ❌ **被拒** | 精确匹配，`<hash>` 不可枚举（BATCH37 观察到 `a3dbd118.nexora-lfb.pages.dev`） |
| `http://localhost:5173`（本机开发） | ✅ 可 | env/默认 |
| `https://www.nexora.christina.dpdns.org` 等未来域 | ❌ 被拒 | 需新增 env 或 builtin |
| 任意其他互联网站点 | ❌ 被拒 | 精确匹配 |

> 结论：需纳入白名单的域名**目前只有两个已覆盖的生产域**；真正缺口是**每推送一次就变一次的 Pages 预览哈希子域**。若团队需要「在 PR 预览环境调试管理后台」，这是**功能缺口**；若预览只读静态页、不调 API，则仅为 INFO。

### 2.4 CORS 相关问题清单与严重程度

| 编号 | 问题 | 严重度 | 理由 |
|---|---|---|---|
| **C-1** | 生产 `ALLOWED_ORIGINS` 未按 `deploy/env.production.example` 设置，回落开发默认 | **P2** | 无功能故障（builtin 兜底），但属**配置漂移**；生产数据中仍留本机来源 |
| **C-2** | 生效白名单含 `http://localhost:5173` 且 `credentials:true` | **P2** | 攻击面：管理员浏览器若在本机 5173 端口打开恶意页面，可跨源读取 API 响应（需本机存在恶意服务/页面，非远程可利用） |
| **C-3** | `PUBLIC_ORIGIN=http://localhost` 使 CSRF Origin 校验接受 `http://localhost`（**任意端口**） | **P2** | 与 C-2 叠加后，本机任意端口页面也能通过 CSRF Origin 关卡（仍需有效 CSRF Token + 会话）；属纵深防御削弱 |
| **C-4** | Pages 预览哈希子域不在白名单 | **P3/INFO** | 仅影响预览环境调试管理后台 |
| C-5 | `publicOrigin` 错误使 `/api/feedback/types` 对外宣告 `http://localhost` | P3 | 仅信息暴露/误导，不参与鉴权（除 C-3 间接影响） |

> **无 P0/P1**：CORS 与 CSRF 的**主路径未被绕过**——真实互联网站点无法通过白名单；`BUILTIN_ORIGINS` 保证生产可用。

### 2.5 建议的最小修复（**本批次不实施**）

| 目标 | 操作 | 影响面 |
|---|---|---|
| 消除 C-1/C-2 | 生产 env 将 `ALLOWED_ORIGINS` 设为 `https://nexora.christina.dpdns.org,https://nexora-lfb.pages.dev`（与生产模板一致） | 仅 env，1 行；重启后生效 |
| 消除 C-3/C-5 | `PUBLIC_ORIGIN=https://nexora.christina.dpdns.org` | 仅 env，1 行；同一次重启可一并完成 |
| C-4 | 二选一：① 预览调试期间临时把该预览域加入 `ALLOWED_ORIGINS`；② 后续版本支持 `*.nexora-lfb.pages.dev` 通配（需代码改动 + 测试 + 授权） | ①零代码；②需单独批次 |

> 注：`ALLOWED_ORIGINS` 与 `PUBLIC_ORIGIN` 同属 env 改动，**一次重启即可同时闭合 C-1/C-2/C-3/C-5**。与 BATCH38-B1 的 Cookie 结论（`ADMIN_COOKIE_SAMESITE=Lax` 目前与 A 架构不符）属**同一 env 批次**，建议合并为一次授权变更（详见 §6）。

---

## 3. B. LXI 运行机制与生命周期判读

### 3.1 日志逐条语义

| 日志 | 系统含义 | 是否异常 |
|---|---|---|
| `Node.js website · sleeping` | 面板任务当前**非运行状态**（挂起） | 否（平台状态机） |
| `Stopping lxi-job…` | systemd 向单元发送停止流程 | 否 |
| `Deactivated successfully.` | 单元**被成功去激活**（systemd 标准成功语义） | 否 |
| `Stopped lxi-job…` | 单元已停止（正常路径） | 否 |
| `CPU time 1.393s` / `memory peak 66.6M` | 该次运行累计消耗 | 否（Node 冷启动量级） |

**关键：日志中不存在任何失败特征**——无 `Failed with result`、无 `exit-code`/`signal` 失败行、无 `Main process exited, code=exited, status=1`、无 `killed`/OOM、无重启风暴（无 `Scheduled restart job`）。

### 3.2 三种候选机制对照

| 候选 | 预期日志特征 | 本次日志是否吻合 | 判定 |
|---|---|---|---|
| **① 空闲休眠 / 平台挂起**（请求驱动） | `Stopping` → `Deactivated successfully` → `Stopped`，无失败 | **完全吻合** | **最可能（强）** |
| ② 一次性任务执行结束 | 同上，但通常伴随「任务完成/退出码 0」或面板任务类型为 task | 部分吻合 | 可能但次要（该单元为 website，不是 batch task） |
| ③ 异常退出 / 崩溃 | `Failed with result 'exit-code'`、非零退出、`uncaughtException`、OOM、重启循环 | **无任何一条** | **可基本排除（中强）** |

补充支持「①」的**独立证据**（历史记录，非本批次新增请求）：
- BATCH38-A 首次探测 `/health` 时 `uptimeSeconds≈200`，而此前数小时无任何访问 → 说明进程是在**请求到来前后才启动**的（**请求唤醒**）；
- 同一次运行内，`uptimeSeconds` 从 `200 → 772 → 841` 单调增长 → **同一进程持续存活**，不是「每请求重启」；
- 代码注释明确写「A paused sandbox wakes on the first request (~45 s)」并据此把 `keepAliveTimeout` 提到 65 s（F14）；
- 本次 `sleeping` 出现在最后一次访问（BATCH38-B0 末次 `/health`，约 13:2x）之后约 30 分钟 → 与「空闲约 30 分钟挂起」高度吻合。

### 3.3 明确不得断言的事项

- ❌ **不得**由 `sleeping` 断言「LXI 无法持续运行 Node 服务」——观测到的是**空闲挂起**，不是能力缺失；有流量时的持续存活已有 `uptimeSeconds` 递增实证。
- ❌ **不得**断言「挂起时长一定是 30 分钟」「唤醒一定是 45 s」——这两个数值分别来自对本项目此前 InstaBox 沙箱元数据的记忆与代码注释的经验值，**尚未在 LXI 侧逐项确认**。
- ❌ **不得**断言「无重启」——只能断言「本次日志中无失败性重启」。

### 3.4 LXI 休眠相关未知项

| 编号 | 未知 | 影响 |
|---|---|---|
| U-B1 | 空闲挂起阈值（是否 30 min）与是否可配置 | 决定首个访客是否总遇冷启动 |
| U-B2 | 唤醒是否**总是**由入站请求触发、唤醒耗时分布 | 决定首屏体验；30 s 超时风险 |
| U-B3 | 单次运行上限（是否有 8 h 强制回收） | 长会话/长任务是否会被截断 |
| U-B4 | 平台是否发送 `SIGTERM` 并等待应用优雅退出 | 可用日志中是否出现 `[nexora-api] SIGTERM received, shutting down`（`index.js:37`）来确认 |

> **U-B4 是一个零成本、可立即判定的检查**：请在该次 `Recent output` 中查找 `[nexora-api] SIGTERM received, shutting down`。
> - **有** → 平台走优雅停止（`server.close()` + `closeDb()`），数据一致性无风险；
> - **无** → 可能是超时后 `SIGKILL`，存在 `-wal` 未 checkpoint 的风险（当前 `nexora.db-wal` 为 0 B，暂未见异常）。

---

## 4. C. Apache → Node 8000 转发证据

### 4.1 既有公开 GET 结果汇总（历史记录，本批次未新增请求）

| 时间（批次） | 请求 | 结果 |
|---|---|---|
| BATCH38-A（13:0x） | `GET https://alexmike.lxi.be/health` | 200，`Server: Apache`、`X-Powered-By: PleskLin`，含 `schemaVersion/version/environment/uptimeSeconds` |
| 同上 | 同上（重复 3 次） | 200，`0.95–2.5 s` |
| 同上 | `GET /api/feedback/types` | 200，`site.publicOrigin = http://localhost` |
| 同上 | `GET /api/feedback/meta` | 404（该端点本不存在，非版本问题） |
| 同上 | 白名单 Origin 预检 `OPTIONS /api/admin/auth/verify-code` | 204 + `X-CSRF-Token` |
| BATCH38-B0（13:2x） | `GET /health` | 200，`uptimeSeconds=841` |

### 4.2 证据链与强度

```
面板：node src/index.js 监听 0.0.0.0:8000（唯一 Node 监听）
        │
        ▼
公网 https://alexmike.lxi.be/health  ← 返回 Node 应用专有 JSON 字段
        │                                （version/schemaVersion/environment/uptimeSeconds）
        ▼
响应头 Server: Apache、X-Powered-By: PleskLin  → 前置为 Apache
```

| 结论 | 强度 | 依据 |
|---|---|---|
| 公网流量确实到达 Node 应用 | **已确认** | 响应体字段是 Node 代码独有（`health.js:38-47`），非 Apache 可生成 |
| 前置为 Apache（非 Node 直连公网） | **已确认** | 响应头 `Server: Apache`；面板未暴露 8000 公网 |
| 转发目标端口 = **8000** | **高置信推断** | 面板显示唯一监听为 8000；BATCH39 确认无第二个 Nexora 应用；若指向其他端口则无应用可答 |
| `ProxyPass` 具体指令与路径分流 | **未确认（MANUAL）** | 需管理员读 vhost |

### 4.3 Apache 相关未知项

| 编号 | 未知 | 关联既有风险 |
|---|---|---|
| U-C1 | `ProxyPass`/`ProxyPassReverse` 目标与是否含 `/api` 以外的路径 | 影响静态站与 API 的分流边界 |
| U-C2 | Apache 对 `X-Forwarded-For` 是**覆盖/追加/透传** | **BATCH38-B1 的 P1-1 仍未闭合**（`trust proxy=1`） |
| U-C3 | Apache 与 Node 是否同机（影响能否 bind `127.0.0.1` 收口） | 端口暴露面 |
| U-C4 | `X-Powered-By: PleskLin` 与 `/workspace` 的 Virtualmin 风格家目录（`public_html`/`.usermin`/`Maildir`）并存的原因 | 不影响功能，但影响运维判断（存疑，勿据此推断面板类型） |

---

## 5. 是否需要人工联系 LXI 官方

| 场景 | 是否需要联系 | 说明 |
|---|---|---|
| 作为**演示 / 预发布**环境，接受空闲挂起 + 首访冷启动 | **不需要** | 现有证据已足够自证可用（`/health` 200、请求唤醒、优雅停止） |
| 要求 **7×24 常驻**、明确 SLA、明确冷启动上限 | **需要** | 免费/受限计划按空闲挂起是设计行为，需官方确认能否关闭或升级 |
| 需要**官方保证** Apache 侧 XFF 行为 | **建议联系** | 这是 P1-1 的闭环关键，官方一句话可替代我们去猜 vhost |

若联系，建议一次问清 5 个问题（**无需提供任何密钥**）：

1. `Node.js website` 类型的任务，空闲多久进入 `sleeping`？是否可配置为不挂起？
2. `sleeping` 状态下，入站 HTTP 请求是否**必然**唤醒？典型唤醒耗时与最坏耗时？
3. 单次运行是否有最长时限（如 8 小时）强制回收？回收前是否发送 `SIGTERM` 并给予宽限期？
4. 前置 Apache 反代到应用端口时，`X-Forwarded-For` 的注入策略是覆盖、追加还是透传？是否提供可信客户端 IP 头（如 `CF-Connecting-IP`/`X-Real-IP`）？
5. 免费/受限计划对「常驻 Node 服务」的官方立场与升级路径？

---

## 6. 建议的下一批工作（均需单独授权）

| 批次建议 | 内容 | 为什么现在做 |
|---|---|---|
| **BATCH41（推荐，最高优先）** | **一次性生产 env 修正批次**：`ALLOWED_ORIGINS` → 两个生产域；`PUBLIC_ORIGIN` → `https://nexora.christina.dpdns.org`；并按架构 A 决定 `ADMIN_COOKIE_SAMESITE=None` + `ADMIN_COOKIE_SECURE=true` | 四行 env、一次重启即可闭合 C-1/C-2/C-3/C-5 与 BATCH38-B1 的 P1-2；**改前备份 + SHA 记录 + 改后 L1–L4 只读验收** |
| BATCH42 | 日志补证：读取 `Recent output` 中是否存在 `[nexora-api] SIGTERM received, shutting down`（U-B4） | 零成本判定优雅停止 vs `SIGKILL` |
| BATCH43 | Apache vhost 只读核验（管理员侧）：`ProxyPass` 目标、`LogFormat` 是否含 `%{X-Forwarded-For}i`、端口暴露面 | 闭合 P1-1（U-C1/U-C2/U-C3） |
| BATCH44 | 代码侧：生产档位校验（`SameSite=None` 必须配 `Secure`）、CORS/trust proxy 测试覆盖 | P2 防回归；需单独代码授权 |
| BATCH45 | 部署产物可复现（`git archive` + `MANIFEST`）、清理 `diagnostics.js` | BATCH39 的 P2-1/P2-2 |

> ⚠️ **不建议**把「Pages Functions 同源代理（架构 B）」放进上述序列：它需要新增 `functions/`、`_routes.json`、重新设计信任链与 Cookie，属**架构变更**，应在 env 批次与 Apache 核验完成、有稳定基线后再单独评估。

---

## 7. 尚未解决的问题总表

### 7.1 P0 / P1（无新增，全部沿用）

| 级别 | 问题 | 状态 | 归属 |
|---|---|---|---|
| **P1-1** | `trust proxy=1` 的安全性取决于 Apache XFF 行为（可能被伪造 → 限流/发信配额/验证码爆破防线失效） | **未闭合** | 需管理员（§5 Q4 / BATCH43） |
| **P1-2** | Cookie `SameSite=Lax` 无 `Secure` vs 跨站架构 A → 管理后台 Cookie 不回传（401） | **未闭合** | BATCH41 env |
| **P1-3** | `PUBLIC_ORIGIN=http://localhost` → CSRF 白名单含 `http://localhost`、`/types` 对外错值 | **未闭合** | BATCH41 env |

### 7.2 P2 / P3 / INFO

| 编号 | 项 | 级别 |
|---|---|---|
| C-1 | 生产 `ALLOWED_ORIGINS` 未按生产模板设置（回落开发默认） | P2 |
| C-2 | 白名单含 `http://localhost:5173` 且 `credentials:true` | P2 |
| C-3 | `PUBLIC_ORIGIN` 使 CSRF 接受 `http://localhost`（任意端口） | P2 |
| C-4 | Pages 预览哈希子域不在白名单（管理后台预览调试不可用） | P3/INFO |
| C-5 | `/api/feedback/types` 对外宣告 `publicOrigin=http://localhost` | P3 |
| — | admin API 前端超时 **30 s** < 冷启动约 **45 s** → 冷启动期间管理员登录可能超时 | P2（既有） |
| — | `ALLOWED_ORIGINS` / `PUBLIC_ORIGIN` / Cookie 组合**无测试覆盖** | P2（既有，BATCH38-B1） |
| — | `diagnostics.js` 孤立文件、部署目录无 `.git`、行尾漂移 | P2（BATCH39） |
| — | `data/` 空目录与 `nexora-data/` 并存，易误判 DB 路径 | INFO（BATCH39） |

### 7.3 MANUAL REQUIRED（人工确认清单）

| 编号 | 待确认 | 方式 |
|---|---|---|
| M1 | `ALLOWED_ORIGINS` / `PUBLIC_ORIGIN` / `ADMIN_COOKIE_*` 的**实际生效值** | 面板 env 页（不粘贴密钥） |
| M2 | 面板是否注入同名变量覆盖 `.env`（`dotenv` 不覆盖 `process.env`） | 面板 env 页 + 启动日志对照 |
| M3 | 挂起阈值、唤醒耗时、单次运行上限、是否可配置 | LXI 官方（§5 五问） |
| M4 | 停止时是否收到 `SIGTERM`（日志中有无 `[nexora-api] SIGTERM received`） | `Recent output` 检索 |
| M5 | Apache `ProxyPass` 目标端口、XFF 策略、是否同机 | 管理员 vhost |
| M6 | 是否接受「空闲挂起 + 冷启动」作为生产形态 | 产品决策 |

---

## 8. 终态核对

| 项 | 值 |
|---|---|
| 分支 | `feature/feedback-support-system` |
| HEAD | `46fdc5bad7dc211d72d0396ea64bde4f52514d8d` |
| 本地 master | `37661e55091ccf7d1a1edfa0e4aae6c1808b45e5` |
| 暂存区 | 0 |
| 未暂存（tracked） | 0 |
| Index tree | `4697b891aa807e60ad023b9c2e6610706d2071ee`（未变） |
| 应用代码 / 生产配置 / 数据库 | **未修改**（本批次仅读取本地源码与日志文本） |
| 新增文件 | 仅本报告 `docs/NEXORA_LXI_PHASE4_1_BATCH40_REPORT.md` |

> 本批次**未**执行：代码/配置修改、`git add`/`commit`/`push`、面板访问、服务重启或唤醒、DNS/Cloudflare 操作、邮件发送、任何生产写接口。

---

## 9. 结论

**判定：PASS（只读核验完成；无新增 P0/P1；三项 P2 需一次 env 批次处置）**

1. **CORS 不是生产故障**：`localhost:5173` 只是 env 解析结果，`BUILTIN_ORIGINS` 保证两个生产域可用——但这恰好**证实了生产 env 存在配置漂移**（P2）。
2. **`PUBLIC_ORIGIN` 不参与 CORS，却参与 CSRF Origin 校验**，`http://localhost` 因此被接受（任意端口）——与 CORS 的 `localhost:5173` 叠加构成纵深防御削弱（P2，非远程可利用）。
3. **LXI `sleeping` 是空闲挂起，不是崩溃**：`Deactivated successfully` + `Stopped` 且无任何失败特征；`uptimeSeconds` 曾从 200 递增到 841，证明有流量时进程持续存活。**不得**据此断言平台不支持常驻。
4. **Apache → 8000 为高置信推断**（面板唯一监听 + 公网返回 Node 专有 JSON + `Server: Apache`），但 `ProxyPass` 与 XFF 仍需管理员确认（P1-1 未闭合）。
5. **建议**：先做一次 env 批次（4 行 + 一次重启）同时闭合 C-1/C-2/C-3/C-5 与 P1-2/P1-3，再补 Apache 与官方问询；**不**在此时引入架构 B。

**已停止，等待审核。**
