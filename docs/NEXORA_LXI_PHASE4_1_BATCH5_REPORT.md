# Nexora — LXI Phase 4.1 Batch 5（D.8）受控启动验收报告

- 批次：Phase 4.1 / 第五批 / 仅 D.8（启动 + `/health` + 停止）
- 执行时间：2026-12-12 11:12Z — 11:13Z（远端 UTC）
- 目标机：`alexmike@panel.lxi.be:2222`
- 项目：`/workspace/apps/nexora-test`（`nexora-api 2.0.0`，Node **v24.22.3**，npm 11.19.1）
- 数据库：`/workspace/apps/nexora-data/nexora.db`
- 结论：**启动成功、驱动为 `node:sqlite` 且日志有显式证据、`GET /health` 两次均 200、数据库内容零变化、优雅关闭可验证、无真实邮件与 Resend 请求、无残留进程。**

> 两处必须如实披露：①本批我做了**两次**启动（原因见 §3.3，第一次停止命令打错层级，未能验证优雅关闭）；②`-wal/-shm` 在优雅关闭后**由 SQLite 自行 checkpoint 并删除**，不是人工删除，详见 §4.3。

---

## 1. 启动前源码与 migration 审查

### 1.1 启动入口

`package.json`：`"start": "node src/index.js"`。`src/index.js` 顺序为：

1. `getDb()`（打开库 + 执行待应用迁移），失败则 `process.exit(1)` —— 先于监听；
2. `createApp()`；注意其中调用了 `ensureOwnerSeed()`（见 §1.3）；
3. `app.listen(config.port, "0.0.0.0", ...)` —— **监听地址硬编码 `0.0.0.0`，端口取 `config.port`（来自 `process.env.PORT`，本副本为 `3000`）**；
4. `keepAliveTimeout 65s / headersTimeout 70s / requestTimeout 120s`；SIGINT/SIGTERM 走 `server.close()` → `closeDb()` → `exit(0)`，10 s 兜底强退。

### 1.2 `getDb()` 与 migration 链

`src/database/index.js`：

```js
db = openDatabase(config.dbPath, config.dbDriver);
db.pragma("journal_mode = WAL");
db.pragma("synchronous = NORMAL");
db.pragma("foreign_keys = ON");
db.pragma("busy_timeout = 5000");
applyMigrations(db);
```

`applyMigrations()` 的关键分支：

```js
const current = database.pragma("user_version", { simple: true });
if (current > LATEST_VERSION) throw ...;          // 本库 4，不触发
for (const migration of MIGRATIONS) {
  if (migration.version <= current) continue;      // 4 <= 4 → 全部跳过
  ...transaction(() => { exec(sql); pragma(user_version = n) })
}
```

| 结论项 | 判定 | 源码证据 |
|---|---|---|
| 本库是否执行迁移 | **否**。`user_version = 4 = LATEST_VERSION`，4 个迁移全部被 `continue` 跳过 | `database/index.js:30-45` |
| 是否创建表 | **否**（迁移未触发） | 同上 |
| 是否写 `user_version` | **否**（只在迁移体内写，未进入） | `database/index.js:53` |
| 004 中的 `INSERT OR IGNORE INTO email_policy (id) VALUES (1)` | **不会执行**（属迁移 4 的 SQL，仅在 `version 4 > current` 时运行；当前已是 4） | `migrations/004_admin_console.sql:82` |
| 其余 pragma 是否写文件 | `synchronous` / `foreign_keys` / `busy_timeout` 为**连接级**，不落盘；`journal_mode = WAL` 在已是 WAL 的库上是**幂等设置**。实测见 §4 | 同上 79-82 行 |

### 1.3 启动期唯一真实的写入候选：`ensureOwnerSeed()`

`src/app.js:25` 在 `createApp()` 内调用 `ensureOwnerSeed()`，其逻辑（`services/adminAuth.js:54-88`）为：

1. 按 `ADMIN_OWNER_EMAIL` 查管理员；**不存在则 INSERT**（`administrators`，role=`owner`）；
2. 若该邮箱**没有** `email_policy_overrides` 记录，则 `upsertOverride(...)`（**写库**）。

**逐项实测该函数在本库是否为 no-op（只读查询，输出布尔值）：**

| 判断 | 实测 |
|---|---|
| `administrators` 行数 | **1** |
| 该行 email 与 `.env ADMIN_OWNER_EMAIL` 完全相等 | **true** |
| role | `owner`，`disabled=0`，`email_verified_at` 非空 |
| `email_policy_overrides` 行数 | **1** |
| 该 override 的 email 与 owner 完全相等 | **true** |
| `daily_limit IS NULL` / `cooldown_seconds = 0` | **true / true**（与 seed 期望值一致） |
| `email_policy` 行数 | **1** |

⇒ 两个写分支都不会进入，**`ensureOwnerSeed()` 在本库为纯读取**。

### 1.4 健康检查是否写入

`controllers/health.js`：`snapshot()` → `isDbUp()`（`SELECT 1 AS ok`）+ `pragma("user_version")` 读取，响应体只有 `ok/status/uptimeSeconds/db/schema/schemaVersion/version/environment`，**不写库、不暴露路径/环境值**；`HEAD /health` 同样只读。

限流中间件会写 `rate_limits` 表（`middleware/rateLimit.js:18-56`），但**只挂在 `/api/contact`、`/api/auth`、`/api/admin/auth`**；`app.js:46` 的 `app.use(healthController)` 在这些路由之前，且全局限流未启用 ⇒ **`/health` 不触达任何写路径**。

### 1.5 审查结论

> **启动不会造成数据库结构或数据变更**：迁移全跳过、owner seed 为 no-op、`/health` 只读。唯一可能触碰文件的是 `journal_mode = WAL` 的幂等重设与 WAL 关闭时的 checkpoint —— 已在下文用主库 SHA/大小/mtime/ctime 实测证明无变化。

---

## 2. 启动命令、PID、监听

| 项 | 实测 |
|---|---|
| 启动命令 | `cd /workspace/apps/nexora-test && npm start`（= `node src/index.js`） |
| 进程树（周期 1） | `npm start` pid **6** → `sh -c node src/index.js` pid **20** → `node src/index.js` pid **21** |
| 进程树（周期 2） | `npm start` pid **4** → `sh -c node src/index.js` pid **20** → `node src/index.js` pid **21** |
| 就绪耗时 | 周期 1：**3 s**；周期 2：**4 s** |
| 监听 | `LISTEN 0 511 0.0.0.0:3000`（`ss -ltnp`） |
| 环境 | `.env` 未改；`PORT=3000`、`NODE_ENV=production`、`DB_DRIVER=node:sqlite` |

启动日志原文（周期 2，346 B）：

```
> nexora-api@2.0.0 start
> node src/index.js

[db] driver=node:sqlite (explicit)
[nexora-api] listening on http://0.0.0.0:3000
[nexora-api] env=production schema=v4 db=/workspace/apps/nexora-data/nexora.db
[nexora-api] cors allow-list: http://localhost:5173
[nexora-api] legacy admin token: disabled
[nexora-api] SIGTERM received, shutting down
```

### 2.1 驱动证据（非推断）

`[db] driver=node:sqlite (explicit)` 由 `driver/index.js` 在**实际选定驱动时**打印；且本次为显式配置（非 `auto` 回退）。交叉验证：

- 日志中**无** `auto:` / `fell back` 字样；
- `node_modules` 中无 `better-sqlite3` 原生 `.node`、无 `build/`（D.6 已确认），故不可能是原生驱动；
- 环境里也没有旧 shim（D.6 已清除）。

⇒ **驱动确实使用 Node 内置 `node:sqlite`**。

---

## 3. `/health` 验收

| # | 请求 | 状态码 | 耗时 | 响应体 |
|---|---|---|---|---|
| 周期 1-① | `GET http://127.0.0.1:3000/health` | **200** | 0.0235 s | `{"ok":true,"status":"ok","uptimeSeconds":1,"db":"up","schema":"ok","schemaVersion":4,"version":4,"environment":"production"}` |
| 周期 1-② | 同上（间隔 2 s） | **200** | 0.0038 s | 同上，`uptimeSeconds:4` |
| 周期 2-① | 同上 | **200** | 0.0938 s | 同上，`uptimeSeconds:1` |

- `db:"up"` + `schema:"ok"` + `schemaVersion:4` 三者同时成立，说明连接可用且 schema 与构建一致。
- 周期 1 两次请求 `uptimeSeconds` 1 → 4，**同一进程连续服务，无重启**。
- 响应体不含数据库路径、环境变量、依赖版本；无密钥。
- 未请求任何其他端点；未访问管理员登录、验证码、注册、反馈、工单接口。日志中除健康检查外无其他请求记录（应用未启用访问日志，故也无 `[mail]` 行）。

### 3.1 运行环境的重要限定

本次启动发生在 SSH 会话的**隔离网络命名空间**内（沙箱 `bwrap --unshare-net`），服务只绑定该命名空间的 `0.0.0.0:3000`，**从未暴露到公网**，也**没有**经由 LXI 托管任务或端口发布。健康检查通过 `127.0.0.1` 完成。这一点对 D.9 很关键：**本批没有验证平台侧端口发布、HTTPS 代理与常驻能力**。

### 3.2 未发生的请求（明确记录）

- 未调用 `POST /api/admin/auth/*`（不会发登录验证码）；
- 未调用 `POST /api/auth/*`（不会发访客验证码）；
- 未调用 `POST /api/contact`、`POST /api/feedback`（不会写库、不触发限流写 `rate_limits`）。

### 3.3 为什么有两次启动（如实说明）

- **周期 1**：启动与健康检查均成功。停止时我把 `SIGTERM` 发给了 `sh -c node src/index.js`（pid 20），而真正的服务是它的子进程 pid 21；因此日志里**没有** `SIGTERM received`，node 进程随后被 SSH 会话结束时的沙箱销毁机制带走。数据无影响，但**优雅关闭未被验证**。
- **周期 2**：为补齐「正常停止」这一验收项，又做了一次启动 → `/health` → 定向 `SIGTERM` 到真实 node 进程（`pgrep -f src/index.js | tail -1`），成功看到 `[nexora-api] SIGTERM received, shutting down`，**2 s 内退出**。

两次周期均未修改任何文件，数据库指纹在两次周期中完全一致（见 §4）。

---

## 4. 数据库复核

### 4.1 主库指纹（启动前 / 运行中 / 停止后）

| 时点 | SHA-256 | 大小 | mtime | ctime |
|---|---|---|---|---|
| 启动前 | `90122929…e2e09` | 212 992 | `2026-12-11 14:53:52.09` | 同 mtime |
| 周期 1 运行中 | `90122929…e2e09` | 212 992 | 同 | 同 |
| 周期 2 停止后 | `90122929…e2e09` | 212 992 | 同 | **同**（连 ctime 都未变） |

⇒ **主库内容零变化**，且元数据也未被触碰（若 `journal_mode` 被重写，mtime/ctime 必然变）。

### 4.2 结构自检（`mode=ro&immutable=1`，不创建 `-wal/-shm`）

| 项 | 实测 | 期望 |
|---|---|---|
| `integrity_check` | `ok` | ok |
| `foreign_key_check` | **0 行** | 0 |
| `user_version` | **4** | 4 |
| 表数 / 索引数 | **14 / 27** | 14 / 27 |
| 行数 | `administrators=1`、`email_policy=1`、`email_policy_overrides=1`，其余 11 张 0 | 与 D.1 / D.7 完全一致 |

`journal_mode` 在 `immutable=1` 下报 `delete` 是**读取假象**：immutable 模式无法建立 WAL 索引。用文件头直接验证：

```
od -An -j18 -N2 -tu1 nexora.db  →  2  2
```

offset 18/19 均为 `2` = WAL 读写格式 ⇒ **WAL 仍持久在库头**，下次启动仍是 WAL，不会触发任何模式切换写入。

### 4.3 `-wal` / `-shm` 状态变化（非人工删除）

| 时点 | `-wal` | `-shm` |
|---|---|---|
| 启动前（D.7 遗留） | 0 B，`e3b0c442…`，mtime `12-12 03:19:23` | 32 768 B，`fd4c9fda…`，mtime `11:06:02` |
| 周期 1 运行中 | 0 B，同 hash，同 mtime | 32 768 B，**同 hash**，mtime 更新为 `11:12:52` |
| 周期 2 优雅关闭后 | **文件不存在** | **文件不存在** |

说明：

- 运行期 `-wal` 始终 **0 字节** ⇒ 没有任何事务落盘，`/health` 与启动流程确实零写入。
- `-shm` 仅 mtime 变化、**内容哈希不变**（只读/读写连接映射共享内存的固有行为）。
- 优雅关闭时 SQLite 执行 checkpoint（空 WAL）并**自行 unlink** `-wal`/`-shm` —— 这是 SQLite 的正常收尾，**不是我执行删除**；本批未运行任何 `rm`/`mv` 针对这两个文件。
- 停止后 `nexora-data/` 仅剩 `nexora.db` 一个文件。

### 4.4 真实邮件 / Resend 检查

| 检查 | 结果 |
|---|---|
| 两次启动日志中 `[mail]` 行 | **0** |
| 两次启动日志中 `api.resend.com` | **0** |
| `email_send_log` 行数 | **0**（启动前后一致） |
| `email_verification_codes` / `admin_login_codes` 行数 | **0 / 0** |
| 出网能力 | 会话处于 `--unshare-net` 隔离命名空间，无外网直连 |

⇒ **没有真实 Resend 请求，也没有任何邮件发送记录。**

---

## 5. 停止后状态

| 检查 | 结果 |
|---|---|
| `ps` 中 `node src/index.js` / `npm start` | **无**（`pgrep` 计数 0） |
| `:3000` 监听 | **无** |
| 优雅关闭日志 | `[nexora-api] SIGTERM received, shutting down`（周期 2） |
| 退出耗时 | **2 s**（远小于 10 s 兜底） |
| `-wal/-shm` | 已由 SQLite checkpoint 后移除（见 §4.3） |
| 备份 | 3 份 `sha256` 与 D.1 完全一致，未清理、未改动 |
| LXI 面板 / Node.js Website 任务 | **未创建、未恢复、未修改** |

---

## 6. 意外变化审查

| 对象 | 结果 |
|---|---|
| 17 个部署文件 vs `MANIFEST.sha256` | **17/17 OK** |
| `.env` | `0a06cfe8…`，16 键 / 639 B —— 未变 |
| `package.json` / `package-lock.json` | `69603c63…` / `ea8a9608…` —— 未变 |
| `node_modules` | mtime 仍 `10:41:22`，106 顶层 / 956 文件 —— 未动 |
| 项目文件数 | **87** —— 与 D.4 后一致 |
| 项目内新增 `*.db/*.log/*.tmp` | **0** |
| `data/` 目录 | 仍为空 |
| 本批新增文件 | 仅 2 个自建启动日志：`/workspace/backups/d8-start-20261212-111250.log`（301 B）、`d8-start2-20261212-111333.log`（346 B），均 `600` |

---

## 7. 未解决事项

| # | 事项 | 级别 | 说明 |
|---|---|---|---|
| 1 | **未验证平台托管运行** | **P0（D.9）** | 本批是在 SSH 会话的隔离 netns 里前台跑的临时进程，随会话结束而终止。LXI Node.js Website 任务的端口发布、HTTPS 代理、进程常驻**全部未验证**。 |
| 2 | HTTPS 地址仍缺 | **P0（D.9）** | 启动日志显示 `cors allow-list: http://localhost:5173`，`PUBLIC_ORIGIN` 也是 `http://` 且非正式域名 —— 对外启用前必须取得真实 HTTPS 源并同步 `ALLOWED_ORIGINS` / `PUBLIC_ORIGIN`（改配置需单独授权）。 |
| 3 | 管理员登录链路未验证 | P1 | `legacy admin token: disabled`，管理员只能走邮箱验证码 ⇒ 验证该链路会**真实发送 Resend 邮件**，本批按授权未触碰。 |
| 4 | 就地跑测试仍需环境覆盖 | P1 | `ADMIN_TOKEN_ENABLED=false` 会让 9 个 admin 用例失败（D.7 已定位），与本次启动无关，但仍是测试基线的一部分。 |
| 5 | 停止脚本的正确 PID 层级 | P2（已修正） | `npm start` 会多两层（`sh -c` → `node`），停服必须定向到 `node src/index.js`，否则只会杀掉包装层。周期 2 已用正确方式验证。 |
| 6 | `-wal/-shm` 的「清理」诉求 | 已闭环 | 优雅关闭后 SQLite 自动移除，无需人工删除；今后只需保证正常 SIGTERM 收尾即可。 |
| 7 | `diagnostics.js` 仍在项目树 | P3 | 已不挂载、不 import，惰性文件；移出需单独授权。 |
| 8 | `package-lock.json` 入 Git | P1 | 仍未 `add`；本批未操作 Git。 |

---

## 8. 本批未执行（按授权边界）

- 未创建 / 恢复 / 修改 LXI Node.js Website 任务；未发布端口；未配置 HTTPS 或 DNS。
- 未修改 `.env`、源码、`package.json`、lockfile；未设置临时 `ADMIN_TOKEN`。
- 未执行 migration / 数据库写入 / 数据修复；未人工删除或移动 `-wal/-shm`（其消失是 SQLite 收尾行为）。
- 未发送真实邮件或调用 Resend；未访问任何写接口。
- 未添加保活、定时探测或防休眠机制。
- 未 `git add/commit/push/merge`，未触碰 master。
- 报告与日志未输出任何密钥值；`.env` 仅输出键名与长度，邮箱地址已掩码。
