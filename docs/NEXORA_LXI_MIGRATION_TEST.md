# Nexora 后端迁移 LXI Managed Node.js：阶段 3 实测报告

> 状态：**方案 A（node:sqlite 适配）已在测试副本完成并通过全量验证；Managed Runtime 实测仍待 HTTPS 地址**
> 更新日期：2026-12-11（GMT+8）
> 分支：`feature/feedback-support-system`，HEAD `66ab2bc`（未提交、未推送、未切 master、主仓库业务代码零改动）
>
> 本报告严格区分两个执行环境，结论不可互相推断：
> - **SSH Shell**：OpenSSH 私钥登录后进入的 bubblewrap 沙箱。
> - **Managed Runtime**：由 LXI 面板创建、HTTPS 请求触发启动的 Node.js Website 进程。

---

## 结论摘要（四类）

| 分类 | 内容 |
|---|---|
| **已通过** | ① 面板确认 Website `Ready`（用户提供的信息）；② SSH Shell Node `v24.22.3` / npm `11.19.1`；③ 测试副本文件完整性（7 路由、4 迁移、诊断路由、app.js 注入、.env 15 行）；④ SSH Shell 网络**首次探查**：DNS 解析、`npm ping` PONG 333ms、`curl registry` 200；⑤ `npm ci --ignore-scripts` 装好 107 个纯 JS 包；⑥ **node:sqlite 能力实测全通过**；⑦ 两个失败的根因已定位；⑧ 主仓库零改动 |
| **已验证但存在限制** | SSH Shell 网络是**间歇性**的（首次成功，其后连续 4 次 DNS 失败，`prebuild-install` 报 `EAI_AGAIN github.com`）；lockfile 的 `resolved` 指向第三方镜像 `registry.npmmirror.com` |
| **未通过** | ① `npm ci`（完整）失败；② `better-sqlite3` 运行时加载失败（无 `.node` 二进制）；③ `npm start` 失败（`bindings file` 缺失，fail-fast） |
| **尚未测试（阻塞）** | Managed Runtime 的 HTTPS 地址、Managed Runtime 内 `process.env.PORT` 注入值、跨唤醒的 SQLite 持久化与休眠恢复、Managed Runtime 内 Resend 连通性、真实发信 |
| **需人工授权/信息** | ① 面板分配的 **HTTPS 地址**；② 真实邮件发送授权（本轮明确不发）；③ 是否将适配层合并回主仓库（本轮明确未合并） |

> **方案 A 更新**：用户已授权在测试副本切到 node:sqlite。适配层完成，**267/267 测试通过、0 失败/跳过**，应用可启动、全部诊断端点在 SSH Shell 内验证通过。详见文末「方案 A」章节。Managed Runtime 侧仍因缺 HTTPS 地址未测。

---

## 阶段 3：LXI 实际环境测试（按顺序执行）

### 3.1 执行环境的关键变化（相对阶段 L1）

启用 Managed Website 后，SSH Shell 的 bubblewrap 参数**已移除 `--unshare-net`**，并加入代理挂载：
```
--ro-bind /run/lxi-hosting-fetch/https.sock /run/lxi-hosting-fetch.sock
--ro-bind /usr/local/libexec/lxi-fetch /run/lxi-tools/lxi-fetch
```
即 SSH Shell 网络改由 `lxi-fetch` 提供。**首次探查确认网络可用**：

| 检查 | 命令 | 结果 |
|---|---|---|
| DNS | `getent hosts registry.npmjs.org api.resend.com github.com` | 全部解析成功 |
| npm registry | `npm ping --registry=https://registry.npmjs.org/` | **PONG 333ms**，exit 0 |
| HTTPS | `curl https://registry.npmjs.org/express` | `http=200` |

但**复测时网络转为失败**（见 3.4），呈间歇性，不能视为稳定可用。

### 3.2 步骤 1：HTTPS 地址与应用启动状态

- **面板信息**（用户提供）：Name `nexora-test`、Type `Node.js website`、Status `Ready`、Startup command `cd /workspace/apps/nexora-test && npm start`。
- **HTTPS 地址：未获取到**。面板未随确认信息提供 URL；SSH 文件系统无任何 Website 域名配置；本地对 6 个候选域名（`nexora-test.alexmike.lxi.be` 等）探测全部 502/超时。**必须由你从面板复制实际 HTTPS 地址**。
- **应用实际启动状态：失败**（不因面板 `Ready` 而认定正常，详见 3.5）：
  ```
  npm start → [nexora-api] startup failed: Could not locate the bindings file
              (/workspace/apps/nexora-test/node_modules/better-sqlite3/build/better_sqlite3.node …)
  exit=1
  ```
- **结论**：**未通过**（应用未成功启动）+ **尚未测试**（Managed Runtime 网络入口）。

### 3.3 步骤 2/3/4：Node 24、PORT、/health、诊断端点（Managed Runtime）

依赖应用成功启动 + HTTPS 地址，两者当前均不具备：
- `process.env.PORT`：SSH Shell 内 `.env` 为 `PORT=3000`，`config/index.js` 用 `int("PORT", 3000)` 读取（第 87 行），逻辑正确；但 **Managed Runtime 面板实际注入的 PORT 值未验证**。
- `/health`、`/_diag/runtime`、`/_diag/dns`、`/_diag/https`、`/_diag/db`：**尚未测试**（应用未启动、无 HTTPS 地址）。
- 诊断 token 已生成并存于本地临时文件（不进 Git、不在本报告打印），应用内诊断路由受 `x-diag-token` 保护。

### 3.4 步骤 5：better-sqlite3 安装/加载 + node:sqlite fallback 评估

#### A. 完整 `npm ci` —— 未通过
```
prebuild-install → github.com 下载预编译包失败（EAI_AGAIN / 网络间歇性阻断）
→ 回退 node-gyp rebuild
→ make: cc: fatal error: cannot execute 'cc1': No such file or directory
→ gyp ERR! build error → npm error code 1
→ npm ci 原子回滚：node_modules ABSENT
```
根因链（均已实测）：
1. `better-sqlite3@11.10.0` 无 Node 24（ABI 137）对应预编译包可用下载（网络间歇性 + 预托管在 GitHub）。
2. 回退本地编译：`gcc-13` 存在但缺 `cc1` 后端，`g++`/`clang` 均 `MISSING`，`make` 无法产出目标文件。
3. `sudo` 不可用（`libsudo_util.so.0` 缺失），无法补装编译器。
4. 结论：**在当前 LXI 环境无法可靠安装 better-sqlite3**，非配置问题，属环境能力边界。

#### B. `npm ci --ignore-scripts` —— 已通过
```
added 107 packages, audited 108, 0 vulnerabilities
express / cors / dotenv / better-sqlite3(仅 JS 壳) 全部 RESOLVED
```
纯 JS 依赖在 Node 24 下安装与解析正常。

#### C. better-sqlite3 运行时加载 —— 未通过
```
LOAD_FAIL Error: Could not locate the bindings file
  → .../better-sqlite3/lib/binding/node-v137-linux-x64/better_sqlite3.node (不存在)
```
JS 壳在，原生二进制缺，无法 `new Database()`。

#### D. node:sqlite fallback 能力 —— 已通过（实测）
```
construct=true  exec=true  run=true  get=true  all=true
transaction(ROLLBACK)=true  user_version=0  backup(instance)=false
exports: DatabaseSync, Session, StatementSync, backup, constants, default
```
- 模块级 `backup()` 存在（实例方法无 `backup`，但导出的 `backup` 函数可用）。
- API 与 better-sqlite3 高度接近（同步 `prepare/run/get/all/exec`），适配工作量可控。
- 按此前约定，**切换到 node:sqlite 需你单独授权**，且只改 LXI 测试副本、不动主仓库、不改 Schema、不删功能。

### 3.5 步骤 6：Resend DNS 与 HTTPS 连通性

| 环境 | 检查 | 结果 |
|---|---|---|
| SSH Shell（首次） | `getent hosts api.resend.com` | 解析成功（`2606:4700:10::ac42:a584 …`） |
| SSH Shell（复测 3 次） | `curl https://api.resend.com` | 连续 `Could not resolve host` / `http=000` |
| Managed Runtime | DNS / HTTPS / API 入口 | **尚未测试**（无 HTTPS 地址、应用未启动） |

- 未发送任何真实邮件，未使用/泄露 Resend API Key，未调用 `/_diag/resend`。
- SSH Shell 的间歇性结果**不作为** Managed Runtime 兼容性判断依据（按用户补充要求）。

### 3.6 步骤 7：Free 计划休眠与请求唤醒 —— 尚未测试

需要真实 Managed Runtime + HTTPS 地址 + 可运行应用：记录冷启动耗时、10 分钟空闲后再次请求的唤醒延迟、数据库跨唤醒持久性。当前应用未启动，无法实测，**不推断**。

---

## 阶段 4：完整本地回归测试（已通过，与上轮一致）

| 测试 | 结果 |
|---|---|
| 后端 `node --test` | **267/267 通过**，0 失败 |
| 前端 Vitest | **7 文件 / 33 项通过** |
| 前端构建 | 成功 |
| 数据库自检 | `integrity_check: ok`，`user_version=4` |

> 用户提到的"173 项"为早期数据；当前实际为后端 267 + 前端 33。未因部分通过宣布迁移成功。

---

## 两项硬阻塞与需要你的决策

### 阻塞 1：缺少 HTTPS 地址
请在 LXI 面板复制 `nexora-test` Website 的实际 HTTPS 地址给我。没有它无法触发 Managed Runtime，步骤 2/3/4/6/7 无法执行。

### 阻塞 2：应用无法启动（better-sqlite3）
即使拿到 HTTPS 地址，当前应用仍会因 `bindings file` 缺失而 fail-fast。可选路径：

| 方案 | 做法 | 影响 |
|---|---|---|
| **A. 切换 node:sqlite（推荐）** | 仅在 LXI 测试副本改数据层适配到 `node:sqlite`；不动主仓库、不改 Schema、不删功能 | 应用可启动，能跑完剩余全部实测；需你单独授权 |
| **B. 提供预编译二进制** | 你提供匹配 Node 24 / linux-x64 的 `better_sqlite3.node`，我放入测试副本 | 保留原驱动；需要可用二进制来源 |
| **C. 保持现状** | 不改驱动，阶段 3 剩余项维持"未测试" | 迁移测试无法继续 |

> 用户此前选择："先 better-sqlite3 后 fallback，仅当确实失败时才评估切换 node:sqlite（需单独授权，不改 Schema）"。现已实测确认失败，触发该决策点。

---

## 尚未解决的问题（截至方案 A 完成）
1. Managed Runtime 的 HTTPS 地址、网络能力、休眠唤醒 —— 仍未测试。
2. `better-sqlite3` 在 LXI 无法安装 —— **已通过方案 A（node:sqlite 适配层）在测试副本解决**，是否合并回主仓库待你决定。
3. lockfile 指向第三方镜像 —— 若长期部署，需在联网机器用官方 registry 重生成（需授权）。
4. Resend 真实发信与收件 —— 需单独授权，且需 Managed Runtime 可用。

## 下一阶段所需授权
- 提供 HTTPS 地址以完成 Managed Runtime 实测。
- 真实邮件发送授权（本轮未发）。
- 是否将 node:sqlite 适配层合并回 Nexora 主仓库（本轮明确未合并）。

## 回滚方案（草案）
- 停用 LXI Managed Website；保留 `/workspace/apps/nexora-data` 数据库快照；主仓库与生产网站不受影响。
- 测试副本回滚适配层：删除 `lib/node-sqlite-shim.js`、用 `lib/index.js.orig` 覆盖 `lib/index.js`（原生实现文件均保留为 `.orig`）。

---

## 方案 A：node:sqlite 独立适配层（用户授权后执行，已完成）

### A.0 授权范围与遵守情况
- 授权：仅在 LXI `/workspace/apps/nexora-test` 测试副本把驱动从 better-sqlite3 适配为 Node 24 内置 `node:sqlite`。
- 遵守：主仓库业务代码零改动（仍 48/64、HEAD `66ab2bc`）；未改 master；未提交/推送；未改 Schema/Migration/API 路径/响应格式/业务行为；未删任何功能；未跳过任何测试；DB 仍在 `/workspace/apps/nexora-data/nexora.db`（public_html 内 0 个 DB 文件）；未用真实生产库；未发真实邮件；未使用或输出 Resend 密钥。

### A.1 变更清单（全部在 LXI 测试副本，均不在 Git）
| 文件 | 变更 | 说明 |
|---|---|---|
| `node_modules/better-sqlite3/lib/index.js.orig` | 新增（备份） | 原入口 `module.exports = require('./database')`，3 行，原样保留 |
| `node_modules/better-sqlite3/lib/database.js.orig` | 新增（备份） | 原生实现，90 行，原样保留 |
| `node_modules/better-sqlite3/lib/node-sqlite-shim.js` | 新增（适配层） | 105 行，基于 `node:sqlite` 的 `DatabaseSync` 实现 Nexora 用到的 better-sqlite3 API 子集 |
| `node_modules/better-sqlite3/lib/index.js` | 改写（入口分发） | 优先构造原生驱动探测，成功用原生、失败回退 shim；导出 `SqliteError` 与 `__driver` 标记 |

- **业务源码零改动**：`src/` 下所有文件、4 个 migration、22 个测试文件均未修改。业务代码仍 `import Database from "better-sqlite3"`，由包入口透明分发。
- 驱动探测结果实测：`driver=node:sqlite (shim)`（原生 `.node` 确实不可用）。

### A.2 better-sqlite3 vs node:sqlite 差异与适配
| 差异项 | better-sqlite3 | node:sqlite (Node 24) | 适配处理 |
|---|---|---|---|
| 构造 | `new Database(path)` | `new DatabaseSync(path)` | shim 内映射 |
| `prepare/run/get/all` | 同步 | 同步，签名一致 | 直接透传，实测 `lastInsertRowid`/`changes` 均为 number、一致 |
| 参数绑定 `undefined` | 当作 SQL `NULL` | **拒绝**（`ERR_INVALID_ARG_TYPE`） | shim 归一化 `undefined → null`（修复后相关测试全绿） |
| `db.pragma(sql, {simple})` | 返回单值 | 无 pragma 方法 | shim 用 `PRAGMA` 语句查询并取首值；写型 pragma 用 `exec` |
| `db.pragma(sql)` | 返回行数组 | 同上 | shim 返回 `.all()` |
| `db.transaction(fn)` | 返回包装函数、支持嵌套 | 无该方法 | shim 实现 BEGIN/COMMIT/ROLLBACK，嵌套用 SAVEPOINT，异常回滚并保留原错误 |
| `iterate/pluck/raw/columns/bind/reset` | 有 | 部分无 | 代码库实测使用数均为 0，无需适配 |
| `backup()` | 实例方法 | 模块级导出 | 本轮未用到；备份脚本层面待单独验证 |

### A.3 测试结果（权威）
- 命令：`node --test` 逐文件运行 22 个测试文件（顺序执行以规避 LXI 并发资源争抢），运行期临时移开测试副本 `.env`（其 `ADMIN_OWNER_EMAIL` / `ADMIN_TOKEN_ENABLED` 会干扰测试自身 mock 的环境变量），结束后恢复 `.env`（15 行）。**测试文件本身零修改、零跳过**。
- 结果：**tests=267, pass=267, fail=0, skipped=0, todo=0, cancelled=0**；22 个测试文件全部 rc=0。与本地原生 better-sqlite3 基线（267/267）完全一致。
- 过程中发现并修复 1 处真实适配缺陷（`undefined` 绑定），修复后全部通过；另有 3 个 401/503 失败经定位为测试副本 `.env` 干扰（非 shim 问题），移开 `.env` 后通过。

### A.4 应用重启与端点验证（SSH Shell 内）
| 项 | 结果 |
|---|---|
| `npm start` / `node src/index.js` | ✅ 启动成功，监听 `0.0.0.0`，迁移 1–4 执行 |
| `/health` | ✅ 200，`db=up`、`schema=ok`、`schemaVersion=4`、`environment=production` |
| `process.env.PORT` | ✅ 诊断端点回显 `port=38767`（按启动注入值），监听地址正确 |
| `/_diag/runtime` | ✅ 返回 node `v24.22.3` / linux x64 / ABI 137 / Resend 配置存在性（不返回值） |
| `/_diag/dns` `/_diag/https` | ✅ 端点正常响应；当前 SSH 会话网络被隔离，返回 `EAI_AGAIN`（**仅代表 SSH Shell**） |
| `/_diag/db` | ✅ `up=true`、`schemaVersion=4`、`integrity=ok`、`roundtrip=true` |
| `/api/feedback/types` | ✅ 200（核心业务 API 正常） |
| token 保护 | ✅ 无 `x-diag-token` 访问诊断端点返回 404 |
| 优雅关闭 | ✅ SIGTERM 后端口释放 |

### A.5 仍未验证（不受理推断）
- **Managed Runtime**（面板 Website）内运行适配层应用：需 HTTPS 地址。当前所有端点验证均在 SSH Shell 内手工启动的应用上完成。
- 跨休眠/重启的数据库持久化、`process.env.PORT` 面板注入值、Managed Runtime 出站网络与 Resend 入口、真实发信与收件。

### A.6 结论
- **方案 A 在测试副本内成功**：node:sqlite 独立适配层完整覆盖 Nexora 所用 API，267/267 测试通过、0 跳过，应用可启动且端点全部正常，未触碰主仓库、Schema、API、业务行为与任何密钥。
- 这证明 **Nexora 后端在 Node 24 + node:sqlite 上具备运行能力**；是否能作为 LXI Managed Website 正式承载，仍取决于 Managed Runtime 的 HTTPS 入口、休眠/持久化与网络能力实测——需你提供 HTTPS 地址后继续。

---

**本阶段到此暂停。未提交 Git、未推送、未切生产、未创建/修改 Managed Website 配置、未发送真实邮件、未泄露密钥或诊断 token、主仓库业务代码零改动、适配层未合并回主仓库。等待你提供 HTTPS 地址及后续授权。**
