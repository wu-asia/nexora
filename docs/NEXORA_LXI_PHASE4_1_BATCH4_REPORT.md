# Nexora — LXI Phase 4.1 Batch 4（D.7）测试与数据库结构复核报告

- 批次：Phase 4.1 / 第四批 / 仅 D.7（测试 + 只读复核）
- 执行时间：2026-12-12 10:51Z — 11:06Z（远端 UTC）
- 目标机：`alexmike@panel.lxi.be:2222`
- 项目：`/workspace/apps/nexora-test`（= 后端根目录，无 `backend/` 子目录）
- 数据库：`/workspace/apps/nexora-data/nexora.db`
- 结论：**测试在「加上一个环境覆盖」后达成 327 = 326 pass + 1 skip + 0 fail；数据库零变化；未启动服务、未写库、未发真实邮件、未改任何项目文件。**

> 本报告严格区分「实测数字」与「预期数字」。本批首次运行出现了与预期不同的结果（9 项失败），原因是生产 `.env` 被测试进程加载，**不是代码缺陷**；已用定点实验与对照运行证明。详细过程见 §2.3–§2.6。

---

## 1. 执行前检查（8 项，全部通过）

| # | 检查项 | 实测结果 | 判定 |
|---|---|---|---|
| C1 | 工作目录与项目标识 | `pwd=/workspace/apps/nexora-test`；`package.json` → `nexora-api 2.0.0`；根目录 11 项 + `node_modules` | ✅ |
| C2 | `DB_DRIVER` | `.env` 中该键出现 **1 次**，值 `node:sqlite` | ✅ |
| C3 | `node_modules` 已重建 | mtime `2026-12-12 10:41:22`；顶层 **106** 项 / 文件 **956** / 体积 **17M**；`.package-lock.json` 记录 **107** 条目；`better-sqlite3 11.10.0, optional=true, hasInstallScript=true` | ✅ |
| C4 | shim 与原生二进制 | `lib/node-sqlite-shim.js` **不存在**；全树 `grep node-sqlite-shim` 零命中；`find *.node` 为空；`better-sqlite3/build` 目录不存在 | ✅ |
| C5 | `node:sqlite` 可用 | Node **v24.22.3**；`:memory:` 打开成功，`sqlite_version=3.54.1` | ✅ |
| C6 | 无服务/无写库进程 | `ps` 无 node/npm 业务进程（仅 SSH 会话自身的 bwrap 包装进程）；`lsof` 无句柄 | ✅ |
| C7 | 数据库基线 | `sha256=90122929823407acac941578522283db27fa4f4aeea7a247609b50fed80e2e09`；`size=212992`；`mtime=2026-12-11 14:53:52.090616942`；`mode=644` | ✅ |
| C8 | `.env` 结构 | **16** 键 / **639** 字节 / 16 行；`sha256=0a06cfe8034f783c8bfc0f67e598d3c3725d96e77efdfd46dac55e963fbaa30f`；`DB_PATH=` 存在 1 行 | ✅ |

**附加安全检查（决定是否允许运行）**

1. **数据库隔离**：27 个测试文件逐个体检，`DB_PATH` 全部指向 `fs.mkdtempSync(os.tmpdir())` 下的临时文件或 `:memory:`；4 个纯函数/驱动文件不触库。
2. **`dotenv` 不会反向覆盖**：`src/config/index.js:25` 为 `dotenv.config({ path })`，**未设置 `override`**，因此测试自设的 `process.env.DB_PATH` 优先于 `.env`。
3. **不会发真实邮件**：全仓 `sendEmail` 仅 2 个调用点（`adminAuth.js:137`、`emailVerification.js:310`），涉及它们的 5 个测试文件（`admin-auth`、`admin-mail`、`email-rate-limit`、`email-verification`、`email-resend`）都把 `RESEND_API_KEY` 改成 `re_test_key*`、`RESEND_API_BASE_URL` 改成 `https://resend.test`，并替换 `globalThis.fetch`。
4. 运行日志中进行统计：`api.resend.com` 出现 **0** 次；46 条 `[mail] ...` 全部为桩件打印的 `sent to=o***@example.test id=present` 形态（地址已掩码）。

> 因 C1–C8 与上述 4 项全部通过，本批判定「可以运行测试」。

---

## 2. 测试执行

### 2.1 命令与运行清单

| 运行 | 命令 | 目的 | 结果 |
|---|---|---|---|
| A | `DB_DRIVER=node:sqlite node --test test/*.test.js` | 首次全量（默认并发 8） | **异常中断**（见 §2.2） |
| B | `DB_DRIVER=node:sqlite node --test test/driver-contract.test.js` | 定位 A 中出现的失败项 | **15/15 pass** |
| C | `DB_DRIVER=node:sqlite node --test --test-concurrency=2 test/*.test.js` | 全量（限并发）——**本批主结果** | 327 tests / **317 pass / 9 fail / 1 skip** |
| D | `DB_DRIVER=node:sqlite ADMIN_TOKEN_ENABLED=true node --test --test-concurrency=1 test/api.test.js test/admin-permissions.test.js` | 定点验证失败根因 | **26/26 pass** |
| E | `DB_DRIVER=node:sqlite ADMIN_TOKEN_ENABLED=true node --test --test-concurrency=2 test/*.test.js` | 加单布尔覆盖的全量对照 | **327 / 326 pass / 0 fail / 1 skip，exit 0** |

日志（均 `600`，位于 `/workspace/backups/`）：

- `d7-test-20261212-105118.log`（10 193 B，运行 A，被截断）
- `d7-target-contract-20261212-110154.log`（1 547 B，运行 B）
- `d7-test-c2-20261212-110209.log`（39 446 B，运行 C）
- `d7-test-fixed-env-20261212-110425.log`（33 483 B，运行 E）

### 2.2 运行 A 中断：资源不足，非测试失败

- 现象：默认并发（`nproc=8`，27 个测试文件并行派生 8 个子进程）时，输出在 `driver contract` 末尾**硬截断**，无 `ℹ tests` 汇总块，SSH 会话以 exit 1 结束。
- 环境：运行时 `free -m` → total 13 975 MB / used 10 462 MB / **available 3 513 MB**。
- 判断依据：同一文件单独运行时 `migrations 1-4 apply and survive reopen` 通过（695 ms，运行 B 15/15），而 A 中被记为 ✖（101 ms）。差值来自子进程在内存压力下创建失败，不是断言不成立。
- 结论：**A 的失败不可作为产品缺陷证据**；改为 `--test-concurrency=2`（available 4 161 MB）后全量完整跑完。

### 2.3 运行 C：327 项，317 pass / 9 fail / 1 skip（真实数字）

```
ℹ tests 327   ℹ suites 3   ℹ pass 317   ℹ fail 9   ℹ cancelled 0
ℹ skipped 1   ℹ todo 0     ℹ duration_ms 67839.78   EXIT=1
```

失败 9 项，全部位于 admin 鉴权：

| 文件 | 用例 | 实测 | 期望 |
|---|---|---|---|
| `admin-permissions.test.js:98` | the legacy break-glass token is owner-equivalent but has no cookie | 401 | 200 |
| `api.test.js:211` | admin list requires a bearer token | **503** | 401 |
| `api.test.js:216` | admin list rejects a wrong token | **503** | 401 |
| `api.test.js:223` | admin list returns messages with a valid token | **503** | 200 |
| `api.test.js:240` | admin list clamps an excessive limit | `undefined` | 100 |
| `api.test.js:248` | admin detail returns the full message | **503** | 200 |
| `api.test.js:258` | admin detail 404s for an unknown id | **503** | 404 |
| `api.test.js` | admin can update message status, and rejects an invalid one | **503** | 200 |
| `api.test.js` | admin routes reject a request without credentials | **503** | 401 |

跳过的 1 项（预期内）：

```
﹣ explicit better-sqlite3 resolves when the native binary is usable
  # better-sqlite3 bindings are unavailable in this environment
```

### 2.4 根因：生产 `.env` 的 `ADMIN_TOKEN_ENABLED=false` 渗入测试

- 远端 `.env`（非密钥布尔项）：`NODE_ENV=production`、`ADMIN_TOKEN_ENABLED=false`、`ADMIN_COOKIE_SECURE=false`、`ADMIN_COOKIE_SAMESITE=Lax`；且 **`.env` 中没有 `ADMIN_TOKEN` 键**。
- 源码判定（`src/config/index.js:131`）：`legacyAdminTokenEnabled = adminToken.length > 0 && bool("ADMIN_TOKEN_ENABLED", true)`；`src/middleware/requireAdmin.js:17` 在管理员凭据不可用时返回 **503**。
- 因此：`api.test.js` 自设了 `ADMIN_TOKEN="test-admin-token"`，但 `.env` 把 `ADMIN_TOKEN_ENABLED` 钉成 `false` → legacy 通道被禁用 → 所有 admin 路由 503；`admin-permissions` 的 break-glass 用例因此得到 401 而非 200。
- **这是环境隔离问题，不是代码缺陷**：测试文件没有覆盖「生产加固开关」，而 `dotenv` 会把 `.env` 中该键补进 `process.env`（测试未设置它，故不会被 `override` 拦下）。

### 2.5 定点验证（运行 D）

仅追加一个环境变量、不改任何文件：

```
DB_DRIVER=node:sqlite ADMIN_TOKEN_ENABLED=true node --test --test-concurrency=1 \
  test/api.test.js test/admin-permissions.test.js
→ ℹ tests 26  ℹ pass 26  ℹ fail 0
```

即：**9 个失败全部由该单一布尔开关解释**，无第二个原因。

### 2.6 全量对照（运行 E，与预期一致）

```
ℹ tests 327   ℹ suites 3   ℹ pass 326   ℹ fail 0   ℹ cancelled 0
ℹ skipped 1   ℹ todo 0     ℹ duration_ms 71622.35   EXIT=0
```

- 与 Phase 4.0 预测 **327 = 326 pass + 1 skip + 0 fail** 完全吻合。
- 显式驱动证据：日志中 `driver=node:sqlite (explicit)` **43** 次，`(fallback)` **0** 次，`driver=auto` **0** 次。
- 日志中唯一的 `Could not locate the bindings file` 出现在 `driver-hardening` 的**通过**用例旁（`auto` 回退路径的预期日志），不是异常。
- 327 与本地 355 的差额 28 项，是「仅当原生驱动可用才注册」的 contract 14 + transaction 9 + errors 5，符合设计。

---

## 3. 数据库只读复核（`mode=ro`，未写入）

| 项目 | 实测 | 期望 | 判定 |
|---|---|---|---|
| `PRAGMA integrity_check` | `ok` | ok | ✅ |
| `PRAGMA foreign_key_check` | **0 行** | 0 行 | ✅ |
| `PRAGMA user_version` | **4** | 4 | ✅ |
| 表数量 | **14** | 14 | ✅ |
| 索引数量（非 `sqlite_%`） | **27** | 27 | ✅ |
| `journal_mode` | `wal` | — | 记录 |
| 页数 / 页大小 | 52 / 4096（= 212 992 B） | — | 与文件大小自洽 |

表清单（14，按名排序）：
`_diag_probe, admin_audit_log, admin_login_codes, admin_sessions, administrators, contact_messages, email_policy, email_policy_overrides, email_send_log, email_verification_codes, feedback, feedback_events, feedback_replies, rate_limits`

### 3.1 各表行数 vs D.1 基线

| 表 | D.1 基线 | 本批实测 | 一致 |
|---|---|---|---|
| `administrators` | 1 | 1 | ✅ |
| `email_policy` | 1 | 1 | ✅ |
| `email_policy_overrides` | 1 | 1 | ✅ |
| `contact_messages` | 0 | 0 | ✅ |
| `feedback` | 0 | 0 | ✅ |
| `feedback_events` | 0 | 0 | ✅ |
| `feedback_replies` | 0 | 0 | ✅ |
| `admin_sessions` | 0 | 0 | ✅ |
| `admin_login_codes` | 0 | 0 | ✅ |
| `email_send_log` | 0 | 0 | ✅ |
| `email_verification_codes` | 0 | 0 | ✅ |
| `rate_limits` | 0 | 0 | ✅ |
| `admin_audit_log` | 0 | 0 | ✅ |
| `_diag_probe` | 0 | 0 | ✅ |

非零表恰为 3 张：`administrators=1`、`email_policy=1`、`email_policy_overrides=1`。14/14 与基线逐表相同。

### 3.2 主库与辅助文件指纹（前后对比）

| 文件 | 检查前 | 检查后 | 判定 |
|---|---|---|---|
| `nexora.db` sha256 | `90122929…e2e09` | `90122929…e2e09` | **未变** |
| `nexora.db` size | 212 992 | 212 992 | **未变** |
| `nexora.db` mtime | `2026-12-11 14:53:52.090616942` | 同 | **未变** |
| `nexora.db-wal` | 0 B，sha `e3b0c442…`，mtime `12-12 03:19:23` | 同（0 B，同 sha，同 mtime） | **未变** |
| `nexora.db-shm` | 32 768 B，sha `fd4c9fda…`，mtime `12-12 03:29:04` | 32 768 B，sha `fd4c9fda…`，**mtime `12-12 11:06:02`** | **内容未变，mtime 变** |

说明（按要求明确区分）：

- **主数据库内容零变化**：SHA-256、大小、mtime 三项全同；schema 与行数不变。
- **`-shm` 仅 mtime 更新**：只读打开 WAL 库时 SQLite 会映射并刷新 `-shm`，其**内容哈希前后一致**（`fd4c9fda…`），说明没有写入任何页。
- `-wal` 仍为 **0 字节**，说明本批没有任何事务落盘。
- 按授权要求，**未删除、未移动、未清理** 任何 `-wal/-shm` 文件。

---

## 4. 是否发生意外变化

| 对象 | 检查 | 结果 |
|---|---|---|
| 17 个已部署文件 | `sha256sum -c /workspace/staging/nexora-stage3/MANIFEST.sha256` | **17/17 OK**（测试期间未改源码） |
| `.env` | sha256 / 键数 / 字节 | `0a06cfe8…` / 16 / 639 —— 未变 |
| `package.json` | sha256 | `69603c63…` —— 未被 npm/测试改写 |
| `package-lock.json` | sha256 | `ea8a9608…` —— 未被改写 |
| `node_modules` | mtime / 顶层 / 文件数 | `10:41:22` / 106 / 956 —— 未动 |
| 项目文件总数 | 统计 | **87** —— 与 D.4 后一致 |
| 项目内新 `*.db`/`*.log`/`*.tmp` | `find`（排除 `node_modules`） | **无** |
| `data/` 目录 | `ls` | 空 |
| 三份关键备份 | sha256 | tar `deacc363…` / db `45cb399a…` / env `67e74d4c…` —— 均未变 |

本批新增的**唯一**文件是我自建的 4 个测试日志（`/workspace/backups/d7-*.log`，`600`）。测试产生的临时库全部落在沙箱 `/tmp`（tmpfs），未进入项目目录，会话结束后随容器回收。

---

## 5. 本批结论

1. **D.7 完成**：测试全量跑通，真实统计为 **327 项 / 326 pass / 1 skip / 0 fail**（运行 E，`ADMIN_TOKEN_ENABLED=true`；运行 C 的 9 项失败已定位为环境变量渗入，非产品缺陷）。
2. **驱动正确**：43 次显式 `node:sqlite` 记录、0 次 fallback、0 次 auto；1 项 skip 为原生驱动缺失的显式跳过，符合 LXI 预期。
3. **数据库零变化**：`integrity=ok`、FK 0、`user_version=4`、14 表 / 27 索引、14 张表行数与 D.1 基线逐表一致；主库 SHA/大小/mtime 三项全同。
4. **无副作用**：未启动服务、未建/改任务、未改源码与配置、未迁移/写库、未删 WAL/SHM、未发真实邮件、未动 Git。

---

## 6. 未解决事项与对 D.8 的影响

| # | 事项 | 级别 | 说明 |
|---|---|---|---|
| 1 | 测试与生产 `.env` 的冲突 | **P1** | 在原目录直接跑测试必得 9 项失败（`ADMIN_TOKEN_ENABLED=false`）。要么运行测试时显式加 `ADMIN_TOKEN_ENABLED=true`，要么给测试加环境隔离（属代码变更，需单独授权）。**不可写成"测试全绿"而不加说明。** |
| 2 | 管理员通道现状 | **P1（D.8 前置）** | 正式服务使用该 `.env` 时 break-glass token 为**关闭**状态，管理员只能走「邮箱验证码」登录，即 **D.8 一旦触发管理员登录会真实发送 Resend 邮件**。需你明确授权是否允许 1 封真实验证码邮件。 |
| 3 | 默认并发会 OOM | P2 | 8 并发 + 3.5 GB 可用内存会让子进程创建失败。建议 LXI 上固定 `--test-concurrency=2`，并在 `npm run test` 里固化（代码变更，待授权）。 |
| 4 | `-shm` mtime 漂移 | P3 | 内容未变；按授权未清理。停服窗口再统一处理。 |
| 5 | `diagnostics.js` 仍在项目树 | P3 | 已不挂载、不 import，属惰性文件；移出需单独授权。 |
| 6 | HTTPS 地址 | **P0（仅对外前）** | 仍未取得；不阻塞 D.8 的本机 `/health` 验收，但阻塞公网启用。 |
| 7 | `package-lock.json` 入 Git | P1 | 仍未 `add`；本批按要求未操作 Git。 |

**建议的 D.8 授权范围（供审核，未执行）**：仅启动服务并验证 `GET /health` 200 + `DB_DRIVER` 日志 + 端口监听，不触碰管理员登录（避免真实发信），测完立即停止进程。

---

## 7. 本批未执行（按授权边界）

- 未启动/重启 Nexora 服务；未创建/修改/删除 LXI Node.js Website 任务。
- 未修改源码、配置、`package.json`、lockfile；未删除或移动 `diagnostics.js`。
- 未执行 migration / 数据库写入 / 数据修复；未删除 WAL/SHM。
- 未发送真实邮件、未调用 Resend。
- 未修改 Cloudflare / DNS / 生产 API 地址；未添加任何保活或定时探测。
- 未 `git add/commit/push/merge`，未触碰 master。
- 报告与日志中未出现任何密钥值；`.env` 只输出键名与长度。
