# Nexora — LXI 测试环境恢复与阶段 3 部署准备（Phase 4.0）

> 性质：**只读审计 + 部署方案设计**。本阶段未修改 LXI 任何文件、未开/关服务、未执行 `npm install/ci`、
> 未迁移或写入数据库、未创建/删除 Website 任务、未登录面板、未改 DNS/Cloudflare/生产、未发邮件、
> 未添加保活、未 commit/push/merge。
>
> 执行时间：2026-12-12 11:17–11:30 (GMT+8)
> 本地：`D:\develop\Sources\nexora`，分支 `feature/feedback-support-system`，HEAD `66ab2bc`
> LXI：`alexmike@panel.lxi.be:2222`（OpenSSH 私钥 `lxi_workbuddy_ed25519`，`BatchMode=yes`）
> 结论：**更新路径清晰、风险可控，具备执行条件；但需 5 项决策/授权后才可动手（§10）。**

---

## 0. 摘要（先看这一节）

| 项 | 结论 |
|---|---|
| 本地代码是否就绪 | ✅ 就绪。驱动适配层 5 文件 + 5 测试文件齐全，`DB_DRIVER=node:sqlite` 本机实跑 **355/355** |
| LXI 副本是否旧版 | ⚠️ 是旧版，但**不是 1.0.0 而是"混版"**：`package.json` 已是 2.0.0，`package-lock.json` 仍是 1.0.0（详见 §2.2） |
| 需传输文件量 | **17 个**（10 新增 + 7 替换），共约 **110 KB**；其余 69 个文件字节级一致，无需传输 |
| 数据库风险 | ✅ 低。`user_version=4` 已等于最新迁移版本，新代码启动**不会执行任何迁移**，不会改表 |
| 最大隐患 | 🔴 LXI 现存 `node_modules/better-sqlite3` 是**阶段 L1 的 shim**（`lib/node-sqlite-shim.js`），不是真原生包；必须以 `npm ci` 彻底清掉，不能沿用 |
| 依赖安装 | 推荐 `npm ci --ignore-scripts`（跳过原生构建，消除 Node 24/ABI 137 与间歇网络两个变量） |
| 预期测试数 | LXI 上应为 **327（326 pass + 1 skip）**，不是 355 —— 差值 28 项为"仅原生可用才注册"的用例，属预期行为 |
| 阻塞 | 5 项（§10）：HTTPS 地址、`diagnostics.js` 去留、lockfile 是否入 Git、npm optional 容忍未实测、需逐项授权 |

---

## 1. 本地最新代码状态（任务 1）

### 1.1 Git

| 项 | 实测 |
|---|---|
| 分支 | `feature/feedback-support-system` |
| HEAD | `66ab2bc7f97550f816e6d10c63300f9e5072bfa7`（`feat(contact): add Express + SQLite contact form backend`） |
| 工作区条目 | **118**（`git status --porcelain` 计数） |
| 已跟踪文件改动 | **32**（`git diff --name-only`） |
| stash | 0 |
| 未提交/未推送 | 是（本阶段亦未提交） |

工作区条目分类：`??` 54、`A` 16、`AM` 14、`D` 9、`M` 10、`MM` 2、`R` 7、`RM` 6。
其中**本阶段（阶段 2/3）新增的只有 5 个源码 + 5 个测试**，其余为 P0–P4 前序遗留改动。

> 关键含义：`git archive 66ab2bc` 或从远端 clone **拿不到**适配层代码，部署必须以**当前工作区**为准。
> 这与你提示的约束一致，本报告的文件清单也全部按工作区实际内容生成（基于 sha256，而非 Git 树）。

### 1.2 驱动适配层（实际文件）

| 文件 | 大小 | 作用 |
|---|---|---|
| `src/database/driver/index.js` | 3 433 B | `resolveDriver` / `openDatabase` / 可用性探测；`auto` 可回退，显式值不回退 |
| `src/database/driver/native.js` | 2 273 B | 惰性加载 `better-sqlite3`，`:memory:` 探测 ABI，成功则返回原生对象（不包装） |
| `src/database/driver/builtin.js` | 8 042 B | 包装 `node:sqlite` 的 `DatabaseSync`，补齐 better-sqlite3 语义 |
| `src/database/driver/errors.js` | 4 119 B | `errcode` → `SqliteError` + `SQLITE_*` 归一化 |
| `src/database/driver/contract.js` | 3 835 B | 契约断言 + `verifyDatabaseContract()` + `attachDiagnostic()` |

业务侧改动仅 2 处：
- `src/database/index.js`：`import Database from "better-sqlite3"` → `import { openDatabase } from "./driver/index.js"`；`new Database(config.dbPath)` → `openDatabase(config.dbPath, config.dbDriver)`。
- `src/config/index.js`：新增 `DB_DRIVER` 白名单校验（`auto|better-sqlite3|node:sqlite`），非法值启动即失败。

测试侧：`test/driver-selection.test.js`、`driver-contract.test.js`、`driver-transaction.test.js`、`driver-errors.test.js`、`driver-hardening.test.js`。

### 1.3 package.json 与 lockfile 是否匹配

| 检查项 | 结果 |
|---|---|
| `package.json` version | `2.0.0` |
| lockfile `name` / 顶层 `version` | `nexora-api` / `2.0.0` ✅ |
| lockfile root `packages[""].version` | `2.0.0` ✅ |
| root `dependencies` | `cors`, `dotenv`, `express` ✅ |
| root `optionalDependencies` | `better-sqlite3` ✅ |
| `node_modules/better-sqlite3` 条目 | `11.10.0`，**`optional: true`**，`dev: false` ✅ |
| 条目总数 / optional 条目 | 107 / **36**（36 全为 better-sqlite3 构建链） |
| `resolved` 指向 | **107/107 = `registry.npmmirror.com`**（阶段 3.5 已评估，见 §7.3） |

结论：**package.json 与 lockfile 语义一致**，`better-sqlite3` 确实在 `optionalDependencies`，lockfile 中已带 `optional: true`。

### 1.4 `DB_DRIVER=node:sqlite` 是否可用

本机（Node v22.23.4）实跑（本次新执行，非引用旧结论）：

```
$ DB_DRIVER=node:sqlite node --test test/*.test.js
1..307
# tests 355
# suites 6
# pass 355
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 11797.5
```

355/355 全通过、0 失败、0 跳过。说明在"只有内置驱动"的路径上功能完整。

补充：`test/*.test.js` 每个文件在 `import "../src/app.js"` **之前**就设置 `process.env.DB_PATH = <os.tmpdir()>/...`，
且 `dotenv` 不覆盖已存在的环境变量，因此**跑测试不会碰到真实数据库**（本机 355 项跑完后 LXI 侧 DB 与本地 `data/dev.db` 均未变）。

### 1.5 是否存在未完成的代码或依赖变更

| 项 | 状态 |
|---|---|
| 驱动层代码 | ✅ 完成，测试覆盖 |
| 依赖语义（optional） | ✅ 完成 |
| lockfile 内容 | ✅ 已同步（版本/optional 正确） |
| lockfile **版本管理状态** | ⚠️ **untracked**（历史提交 `58aee0d` 删除过），`.gitignore` 里有 `!backend/package-lock.json` 但文件从未 `git add` |
| 镜像 URL | ⚠️ 107 条仍指向 npmmirror（方案 1 保留，见 §7.3） |
| 与 LXI 的同步 | ⚠️ **未同步**（本阶段禁止） |

无"半成品"代码：不存在 `TODO`/`FIXME` 级别的未实现分支，驱动层行为由 355 项测试锁定。

---

## 2. LXI 测试副本状态（任务 2）

### 2.1 结构与体量

```
/workspace/apps/nexora-test
├── .env                617 B   mode 600
├── .env.example        5 911 B
├── .gitignore           94 B
├── README.md          15 569 B
├── package.json          586 B
├── package-lock.json  46 851 B
├── data/                    空目录
├── node_modules/      依赖已装（含 shim，见 §2.4）
├── scripts/           2 文件（backup.sh, db-init.js）
├── src/               48 文件
└── test/              22 文件（全部为阶段 P0–P3 原有测试，**无 driver-*.test.js**）
```

- 无 `.git`（`no .git`），故**无法在 LXI 上 `git pull`**，只能按文件传输。
- `du -sh /workspace/apps/nexora-test` = 17 MB；`/workspace` 剩余 **79 GB**（79% 已用）。
- `ps` 中**无任何 node/npm 进程** —— 与"Website 任务已被误删"一致，当前无服务在跑。

### 2.2 版本：实际是"混版"，与你描述略有出入（需更正记录）

| 项 | 你的描述 | **实测** |
|---|---|---|
| package version | 1.0.0 | `package.json` = **2.0.0**（已是 P0–P3 后的版本） |
| lockfile 版本 | — | `package-lock.json` 顶层 = **1.0.0**（未随 package.json 更新） |
| better-sqlite3 归属 | 普通 dependency | ✅ 正确，`dependencies` 中 |
| `src/database/driver/` | 不存在 | ✅ 正确，不存在 |
| 测试文件数 | — | 22（缺 5 个 driver 测试） |

即：**代码是 P0–P3 完成态，但未经过阶段 2/3 的双驱动改造**；lockfile 比 package.json 落后一个版本号。
这不影响部署方案（我们会整体替换这两份文件），但报告与后续沟通应以实测为准。

### 2.3 `.env`（仅确认 DB_PATH，未输出其他值）

```
DB_PATH=/workspace/apps/nexora-data/nexora.db
```

- 共 **15 行**，键名依次为：`NODE_ENV`、`PORT`、`DB_PATH`、`ALLOWED_ORIGINS`、`PUBLIC_ORIGIN`、`IP_SALT`、
  `FORM_SECRET`、`ADMIN_OWNER_EMAIL`、`ADMIN_TOKEN_ENABLED`、`ADMIN_COOKIE_SECURE`、`ADMIN_COOKIE_SAMESITE`、
  `DIAG_TOKEN`、`RESEND_API_KEY`、`RESEND_FROM_EMAIL`、`RESEND_API_BASE_URL`（值一律未读取输出）。
- **没有 `DB_DRIVER`** → 必须新增一行 `DB_DRIVER=node:sqlite`，否则新代码走 `auto`（在 LXI 上会先尝试原生、失败后回退并打日志，虽能跑但不符合"强制内置驱动"的要求）。
- `PORT` 存在：`dotenv` 不覆盖进程环境，平台注入的 `PORT` 优先，`src/index.js` 监听 `config.port`（默认 3000）在 `0.0.0.0`。

### 2.4 `node_modules`：**当前 better-sqlite3 是 shim，不是真原生包**（本阶段最重要发现）

```
node_modules/better-sqlite3/
├── lib/  ← 含 node-sqlite-shim.js
├── src/  deps/  binding.gyp  README.md  LICENSE  package.json
└── （无 build/ 目录）
$ grep -rl "node:sqlite" node_modules/better-sqlite3/lib
node_modules/better-sqlite3/lib/node-sqlite-shim.js
node_modules/better-sqlite3/lib/index.js
```

含义：
1. 该目录是阶段 L1「方案 A」用 shim 伪造的，`lib/index.js` 被改写为转发到 `node:sqlite`；
2. 它**没有** `build/Release/better_sqlite3.node`，所以任何"直接 import better-sqlite3"的旧代码依赖的是 shim 而非原生；
3. 新代码里 `native.js` 会 `:memory:` 真实探测——在 shim 存在时**可能被误判为"原生可用"**，从而绕开内置驱动路径。
4. 因此部署时**必须 `npm ci`（会先删 `node_modules`）**，不能只覆盖源码；且部署后要断言 shim 文件不存在。

### 2.5 文件内容分布（sha256 逐文件比对，共 77 vs 86）

| 分类 | 数量 | 说明 |
|---|---|---|
| 两侧字节级一致 | **69** | 无需传输 |
| 同名但内容不同 | **7** | 需替换（见 §4） |
| 仅本地有 | **10** | 需新增（5 驱动 + 5 测试） |
| 仅 LXI 有 | **1** | `src/routes/diagnostics.js`（"TEMP test-copy only"，见 §4.3） |

补充：LXI 侧那 7 个改动文件全部是 **CRLF** 换行（判断依据：其余 69 个文件与本地 LF 字节一致，只有这 7 个带 `\r\n`），
应为当时在面板/编辑器内就地编辑所致。换行差异只是表象，真正的语义差异见 §4。

---

## 3. 数据库结构与完整性检查结果（任务 2 续）

以**只读连接**打开（`new DatabaseSync(path, { readOnly: true })`），未执行任何写操作、未跑迁移：

| 检查项 | 结果 |
|---|---|
| 文件 | `/workspace/apps/nexora-data/nexora.db` |
| 大小 | 212 992 B = `page_count 52 × page_size 4096` ✅ 自洽 |
| `PRAGMA user_version` | **4** |
| 表数量（排除 `sqlite_*`） | **14** |
| 索引数量 | 27 |
| `PRAGMA integrity_check` | **ok** |
| `PRAGMA foreign_key_check` | **0 行**（无违规） |
| `PRAGMA journal_mode` | `wal` |
| 伴生文件 | 无 `-wal` / `-shm`（说明已 checkpoint 干净，**可直接冷拷贝备份**） |

14 张表：`_diag_probe`、`admin_audit_log`、`admin_login_codes`、`admin_sessions`、`administrators`、
`contact_messages`、`email_policy`、`email_policy_overrides`、`email_send_log`、`email_verification_codes`、
`feedback`、`feedback_events`、`feedback_replies`、`rate_limits`。

关键推论：
- `user_version = 4` **等于** `LATEST_VERSION`（迁移 001–004 全覆盖），新代码启动时 `applyMigrations` 的循环一次都不会进入 → **部署不会改写 schema**。
- 唯一可能的写入是 `PRAGMA journal_mode = WAL`（已是 WAL，实质 no-op）与 `ensureOwnerSeed()` 的幂等插入（owner 已存在则不动）。
- 因此"保留原库"是**天然成立**的，只要不删文件、不改 `DB_PATH`。
- `_diag_probe` 表是诊断路由留下的测试痕迹（见 §4.3），部署后可保留不动（不影响业务），是否清理另行决定。

---

## 4. 新旧版本差异（任务 3 前半）

### 4.1 需替换（7）

| 文件 | 本地大小 | 语义差异 |
|---|---|---|
| `package.json` | 675 B | `better-sqlite3` 从 `dependencies` 移入 `optionalDependencies`；新增 `test:drivers` 脚本 |
| `package-lock.json` | 47 755 B | 顶层 1.0.0 → **2.0.0**；root 增加 `optionalDependencies`；`better-sqlite3` 条目加 `optional: true`（36 条目）；**107 条 resolved 仍为 npmmirror，未变** |
| `src/database/index.js` | 4 903 B | 改用 `openDatabase(config.dbPath, config.dbDriver)` |
| `src/config/index.js` | 10 114 B | 新增 `DB_DRIVER` 白名单校验与导出 |
| `src/app.js` | 2 351 B | 去掉 `diagnosticsRoutes` 的 import 与 `app.use(diagnosticsRoutes)`（本地仓库版本无诊断路由） |
| `README.md` | 16 503 B | 新增 Database driver 章节（文档） |
| `.env.example` | 6 325 B | 新增 `DB_DRIVER=auto` 与说明注释（模板，非真实配置） |

### 4.2 需新增（10）

| 文件 | 大小 |
|---|---|
| `src/database/driver/index.js` | 3 433 B |
| `src/database/driver/builtin.js` | 8 042 B |
| `src/database/driver/errors.js` | 4 119 B |
| `src/database/driver/contract.js` | 3 835 B |
| `src/database/driver/native.js` | 2 273 B |
| `test/driver-selection.test.js` | 3 460 B |
| `test/driver-contract.test.js` | 8 086 B |
| `test/driver-transaction.test.js` | 4 402 B |
| `test/driver-errors.test.js` | 6 152 B |
| `test/driver-hardening.test.js` | 9 358 B |

### 4.3 仅 LXI 有（1）— 必须由你决策

`src/routes/diagnostics.js`（CRLF，头注释 `// TEMP test-copy only`），在 LXI 的 `app.js` 中被
`import diagnosticsRoutes from "./routes/diagnostics.js"; // TEMP test-copy only` 并 `app.use(diagnosticsRoutes)` 挂载；
它提供了 `/_diag/*` 端点，并**写 `_diag_probe` 表**（这就是库里那张表的来源）。

两个选项：

| 选项 | 做法 | 评价 |
|---|---|---|
| **A（推荐）不带诊断路由** | 替换 `app.js` 为本地版本；`diagnostics.js` 移到 `/workspace/backups/`（**不删除**），不挂载 | 与本地仓库一致、测试口径一致、少一个写库入口、少一个 `DIAG_TOKEN` 暴露面 |
| B 保留诊断路由 | 用 LXI 的 `app.js` 作基底，仅手工插入驱动相关改动 | 网页面板/SSH 调试方便，但造成"LXI 代码 ≠ 仓库代码"，后续每次同步都要再合并一次漂移 |

本报告默认按 **A** 编排；若你要保留 B，§5 清单需把 `src/app.js` 从"替换"移到"手工合并"。

### 4.4 无需变动

69 个字节一致文件（含全部 22 个原有测试、全部业务 src、4 个迁移 SQL、`scripts/db-init.js`、`scripts/backup.sh`、`.gitignore`）。
`data/` 空目录、`node_modules/`（将由 `npm ci` 重建）不参与比对。

---

## 5. 部署文件清单（任务 3）

### 5.1 传输清单（17 个文件，约 110 KB）

| # | 动作 | 路径（相对 `backend/`） |
|---|---|---|
| 1 | 新增 | `src/database/driver/index.js` |
| 2 | 新增 | `src/database/driver/native.js` |
| 3 | 新增 | `src/database/driver/builtin.js` |
| 4 | 新增 | `src/database/driver/errors.js` |
| 5 | 新增 | `src/database/driver/contract.js` |
| 6 | 新增 | `test/driver-selection.test.js` |
| 7 | 新增 | `test/driver-contract.test.js` |
| 8 | 新增 | `test/driver-transaction.test.js` |
| 9 | 新增 | `test/driver-errors.test.js` |
| 10 | 新增 | `test/driver-hardening.test.js` |
| 11 | 替换 | `package.json` |
| 12 | 替换 | `package-lock.json` |
| 13 | 替换 | `src/database/index.js` |
| 14 | 替换 | `src/config/index.js` |
| 15 | 替换 | `src/app.js`（选 A 时；选 B 则改为"手工合并，不传输"） |
| 16 | 替换 | `README.md`（文档，可选但建议一致） |
| 17 | 替换 | `.env.example`（模板，可选但建议一致） |

### 5.2 明确排除

| 排除项 | 理由 |
|---|---|
| `.env` | **禁止传输**。LXI 侧已有真实密钥；由就地追加 `DB_DRIVER` 处理 |
| `node_modules/**` | 由 `npm ci` 在 LXI 生成；不跨平台复制（本地是 Windows/Node22，LXI 是 Linux/Node24） |
| `data/dev.db`（208 896 B） | 本地开发库；且会被 `.gitignore` 排除 |
| 所有 `*.db` / `*.db-wal` / `*.db-shm` / `*.db-journal` | 生产数据在 `/workspace/apps/nexora-data/`，绝不覆盖 |
| `.wrangler/**` | Cloudflare 产物 |
| `logs/`、`*.log` | 日志 |
| 前端 `frontend/**`、`public/**` | 本阶段只更新后端；前端构建产物另行处理 |
| `docs/**`、`.workbuddy/**`、`.git/**` | 开发/审计资产，不属于运行时 |
| `backend/package-lock.json` 之外的备份文件 | 无 |

### 5.3 与 Git 的关系（重要）

**不要用 `git archive HEAD` 或 `git clone` 部署。** HEAD `66ab2bc` 里没有 `src/database/driver/`，
也没有 optionalDependencies 与 `DB_DRIVER` 校验；工作区中的 32 个已跟踪改动 + 10 个未跟踪新文件才是目标状态。
上表清单由 sha256 比对工作区实际内容生成，可直接作为传输白名单。

---

## 6. 备份与回滚方案（任务 4 之 1–3）

### 6.1 备份（在任何写入动作之前）

```bash
TS=$(date +%Y%m%d-%H%M%S)
mkdir -p /workspace/backups && chmod 700 /workspace/backups

# ① 完整源码 + .env + 现有 node_modules（含 shim），约 17 MB
#    含 node_modules 的目的：回滚时无需联网重装即可恢复旧版可运行状态
tar -czf /workspace/backups/nexora-test-full-$TS.tar.gz -C /workspace/apps nexora-test
chmod 600 /workspace/backups/nexora-test-full-$TS.tar.gz

# ② .env 单独再存一份（tar 内已有，双保险；文件名带 TS，绝不覆盖原文件）
cp -p /workspace/apps/nexora-test/.env /workspace/backups/nexora-test.env.$TS
chmod 600 /workspace/backups/nexora-test.env.$TS

# ③ 数据库一致性备份（只读打开源库，用 backup API 写副本；不触碰原文件）
python3 - <<'PY'
import sqlite3, os, time
ts = time.strftime('%Y%m%d-%H%M%S')
src = sqlite3.connect('file:/workspace/apps/nexora-data/nexora.db?mode=ro', uri=True)
dst = sqlite3.connect(f'/workspace/backups/nexora-data-{ts}.db')
src.backup(dst)
dst.close(); src.close()
print('backup done')
PY
chmod 600 /workspace/backups/nexora-data-*.db
```

备份校验（必须做，否则备份不算数）：

```bash
# ① tar 可读、条目数合理
tar -tzf /workspace/backups/nexora-test-full-$TS.tar.gz | wc -l
# ② 备份库完整性 + 版本一致
python3 - <<'PY'
import sqlite3, glob
f = sorted(glob.glob('/workspace/backups/nexora-data-*.db'))[-1]
c = sqlite3.connect(f)
print('file      =', f)
print('integrity =', c.execute('PRAGMA integrity_check').fetchone()[0])
print('user_ver  =', c.execute('PRAGMA user_version').fetchone()[0])
print('tables    =', c.execute("SELECT count(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").fetchone()[0])
c.close()
PY
# 期望：integrity=ok / user_ver=4 / tables=14
```

另记原库指纹，作为"未被改动"的证据：

```bash
sha256sum /workspace/apps/nexora-data/nexora.db   # 部署前后各记一次（注意 WAL 模式下 checkpoint 可能改变文件字节，属正常）
stat -c '%s %y' /workspace/apps/nexora-data/nexora.db
```

> 注意：WAL 模式下，只要新进程启动过，主库文件字节**可能**变化（checkpoint），但**表内容不变**。
> 因此判定"库被改坏"应以 `integrity_check` + `user_version` + 表数 + 关键表行数为准，而不是 sha256。

### 6.2 保留 `.env`

- 不做整体替换，只在文件**末尾追加一行**（先备份，见 6.1）：
  `printf '\nDB_DRIVER=node:sqlite\n' >> /workspace/apps/nexora-test/.env`
- 追加后校验键数由 15 → 16，且原有 15 行 `sha256` 不变（`head -15 .env | sha256sum` 与备份比对）。
- 若需彻底回滚：`cp -p /workspace/backups/nexora-test.env.$TS .env`。

### 6.3 保留数据库

- 部署全程**不 `rm`、不 `mv`、不 `cp` 覆盖** `/workspace/apps/nexora-data/nexora.db`。
- `.env` 的 `DB_PATH` 保持 `=/workspace/apps/nexora-data/nexora.db` 不动。
- 新代码 `user_version=4 == LATEST_VERSION` → 不执行迁移（§3 已证）。
- 唯一可选动作：部署前把库目录权限收紧（当前 `drwx------` 已是 700，足够）。

### 6.4 回滚方案（分级，均不覆盖原库）

| 级别 | 触发场景 | 动作 | 数据影响 |
|---|---|---|---|
| **R1 源码回滚** | 测试/启动失败，服务不可用 | `cd /workspace/apps && mv nexora-test nexora-test.failed-$TS && tar -xzf /workspace/backups/nexora-test-full-$TS.tar.gz -C /workspace/apps`，随后 `cp` 回原 `.env`（tar 内已含，可省略） | 库文件完全未触碰 |
| **R2 依赖回滚** | 仅 `npm ci` 结果异常 | `tar -xzf .../nexora-test-full-$TS.tar.gz -C /tmp && cp -a /tmp/nexora-test/node_modules /workspace/apps/nexora-test/`（恢复含 shim 的旧依赖） | 无 |
| **R3 数据库回滚** | 仅当出现真实写坏（正常流程不会发生） | 先 `cp` 现有库到 `nexora.db.broken-$TS` 留证，再 `cp /workspace/backups/nexora-data-$TS.db /workspace/apps/nexora-data/nexora.db`，并删除 `nexora.db-wal/-shm` | 回到 T0 快照 |
| **R4 任务回滚** | Website 任务配置错误 | 面板内停用/删除该任务后重建（配置见 §9） | 无 |

铁律：**`nexora-data/` 目录只允许"新增备份副本"，不允许删除或原地覆盖**；R3 也先把坏库改名留证再放回备份。

---

## 7. 依赖安装方案（任务 4 之 6、7）

### 7.1 推荐命令

```bash
cd /workspace/apps/nexora-test
rm -rf node_modules            # 显式清除含 shim 的旧依赖（npm ci 也会清，显式更稳）
npm ci --ignore-scripts --no-audit --no-fund
```

**为什么加 `--ignore-scripts`**（阶段 3 报告已论证，此处结合 LXI 实况再确认）：

| 因素 | 现状 | 影响 |
|---|---|---|
| Node 版本 | LXI = **v24.22.3**，ABI 137 | `better-sqlite3@11.10.0`（2025-04 发布）无 Node 24 预编译包 → `prebuild-install` 大概率 404 |
| 编译器 | 无 node-gyp 工具链保证 | 预编译失败后回退源码编译 → 大概率失败 |
| 网络 | 阶段 L1 记录为**间歇性**（`EAI_AGAIN github.com`） | 每次下载都是失败点 |
| 语义 | `better-sqlite3` 已是 optional | 脚本失败**理论上**被 npm 容忍（`npm ci` 仍 exit 0），但会留下半成品目录 |

`--ignore-scripts` 让安装变成**纯解包 107 个包**：不下载二进制、不编译、不写 `build/`，从而一次性消除 ABI、编译器、GitHub 可达性三个变量。
代价：`better-sqlite3` 目录存在但无 `.node`（等价于"永远不可用"）——这正好是我们想要的（强制内置驱动）。

> 若你希望保留"未来原生可用"的可能性，可先试一次**不带** `--ignore-scripts` 的 `npm ci`；
> 成功 → 后续测试预期 355；失败 → npm 若 exit 0 则继续（并检查是否残留半成品），若 exit≠0 则退回 `--ignore-scripts`。
> 两者都必须在报告中如实记录实际走了哪条。

### 7.2 安装后断言（不通过则停止，不进入下一步）

```bash
node -e 'console.log("node", process.version)'
ls node_modules | wc -l                                   # 期望 107 左右
test -f node_modules/better-sqlite3/lib/node-sqlite-shim.js && echo "SHIM STILL PRESENT" || echo "shim gone ✅"
node -e 'try{require.resolve("better-sqlite3")}catch(e){console.log("better-sqlite3 not resolvable ✅")}'
node --input-type=module -e 'import {DatabaseSync} from "node:sqlite"; const d=new DatabaseSync(":memory:"); console.log("node:sqlite ok", d.prepare("select sqlite_version() v").get().v); d.close()'
```

第 3 条是**本次部署的关键断言**：必须确认 shim 已消失，否则 `native.js` 的探测可能被 shim 欺骗。

### 7.3 镜像 URL（承接阶段 3.5 结论，未变更）

- lockfile 107/107 条 `resolved` 指向 `registry.npmmirror.com`，`integrity` 齐全。
- LXI 上 `npm ci --ignore-scripts` 曾有**实测成功**记录（装好 107 包），说明该镜像在 LXI 可达。
- 方案 1（保留现状）仍是推荐：零变更、零重新验证成本；方案 2（官方源重建）需改 107 条 URL + integrity，收益不足。
- `~/.npm` 缓存仅 **6.2 MB**，不足以支撑离线安装；仍依赖网络，故保留重试策略（§7.4）。

### 7.4 网络失败的重试策略

`npm ci` 若因网络失败（`EAI_AGAIN` / `ETIMEDOUT` / `ECONNRESET`）：

1. 立即重试一次（阶段 L1 观察到"首次成功、其后连续失败"的间歇性，重试有实际意义）；
2. 仍失败则 `npm cache clean --force` 后重试一次；
3. 三次失败则**停止并回报**，不改 registry、不引入第三方源、不用 `--prefer-offline` 硬凑；
4. 每次尝试都记录退出码与 stderr 首行，写入报告。

---

## 8. 测试验证方案（任务 4 之 8）

### 8.1 预期结果（必须先约定，避免"数字不对就以为坏了"）

| 场景 | 期望 `# tests` | 组成 |
|---|---|---|
| LXI 上 `better-sqlite3` **不可用**（`--ignore-scripts` 的必然结果） | **327** | 326 pass + **1 skip**（`driver-selection` 的显式 better-sqlite3 用例注册后 SKIP）+ 0 fail |
| LXI 上原生**意外可用** | 355 | 355 pass + 0 skip |
| 任何出现 `fail > 0` | ❌ | 立即停止，走 R1 回滚 |

327 与 355 的差额 **28 项**已对账清楚（阶段 3.5）：`driver-contract` 14 + `driver-transaction` 9 + `driver-errors` 5，
这些用例在 `better-sqlite3` 不可解析时**不注册**（不是静默通过）。**不得**把 327 当成失败。

### 8.2 执行序列

```bash
cd /workspace/apps/nexora-test

# ① 强制内置驱动跑全套（最重要）
DB_DRIVER=node:sqlite node --test test/*.test.js 2>&1 | tail -12
# 记录：# tests / # pass / # fail / # skipped

# ② 驱动专项
DB_DRIVER=node:sqlite node --test test/driver-*.test.js 2>&1 | tail -8

# ③ 数据库自检：--check 只做校验，不写业务行
#    注意：它仍以读写连接打开库并执行 PRAGMA journal_mode=WAL（当前已是 WAL，实质 no-op），
#    因此它不属于严格的只读操作；若要求绝对只读，跳过本步、只做 ④。
node scripts/db-init.js --check

# ④ 版本与结构复核（必须仍是 4 / 14 / ok / FK 0）——严格只读
python3 - <<'PY'
import sqlite3
c = sqlite3.connect('file:/workspace/apps/nexora-data/nexora.db?mode=ro', uri=True)
print('user_version =', c.execute('PRAGMA user_version').fetchone()[0])
print('tables       =', c.execute("SELECT count(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").fetchone()[0])
print('integrity    =', c.execute('PRAGMA integrity_check').fetchone()[0])
print('fk_violations=', len(c.execute('PRAGMA foreign_key_check').fetchall()))
c.close()
PY
```

### 8.3 运行时验证（需授权"启动服务"后才执行）

```bash
cd /workspace/apps/nexora-test
DB_DRIVER=node:sqlite PORT=3001 node src/index.js   # 前台上限 60s，或由 Website 任务托管
curl -s localhost:3001/health                        # 期望 200 + {"ok":true,...,"schemaVersion":4}
```

`/health` 返回体含 `healthy/dbUp/schemaOk/schemaVersion`，`schemaOk` 要求 `user_version === LATEST_VERSION(4)` —— 一条请求同时验证"驱动可用 + 库可读 + 版本匹配"。

### 8.4 严禁项（测试期）

- 不 `POST /api/contact`、`POST /api/feedback`、`POST /api/auth/*` 等会触发 Resend 的写接口（避免真实发信）；
  只读端点（`/health`、`GET` 类）与本地测试套件（用 `os.tmpdir()` 假库）不受限。
- 不清空 `rate_limits` 表、不手动改 `nexora.db`。
- 不并发跑两套测试（同一 `test/*.test.js` 会各自建临时库，但 355 项 × 并发会拖慢并放大网络超时类抖动）。

---

## 9. 重新创建 Node.js Website 任务：配置建议（任务 4 之 9）

| 字段 | 建议值 | 依据 |
|---|---|---|
| Type | **Node.js website** | 与旧任务一致 |
| Name | `nexora-test` | 沿用旧名（面板内旧任务已删，名称应可复用） |
| Root / 工作目录 | `/workspace/apps/nexora-test` | 现有目录 |
| Startup command | `cd /workspace/apps/nexora-test && npm start` | 与旧任务一致；`npm start` → `node src/index.js` |
| 入口 | `src/index.js` | 监听 `0.0.0.0:${PORT}` |
| 端口 | **由平台注入**（不手填） | `config.port` 读 `PORT`，`dotenv` 不覆盖进程环境 → 平台值优先；`.env` 里的 `PORT` 只在无注入时生效 |
| 环境变量 | 沿用现有 15 项 + 新增 `DB_DRIVER=node:sqlite` | 敏感值不进报告、不进 Git |
| 健康检查路径 | `/health` | 200=健康，503=库/schema 异常 |
| 自动重启 | 平台默认（不额外加保活/定时探测） | 遵守"不使用任何人为保活机制"约束 |
| 休眠 | 接受平台默认休眠策略 | 免费计划下按需唤醒；`keepAliveTimeout=65s`、`requestTimeout=120s` 已为冷启留余量 |

创建后**第一件事**：从面板复制实际 **HTTPS 地址**（这是 4 个阶段以来唯一的硬阻塞），再按下表验收：

| 验收项 | 方法 | 期望 |
|---|---|---|
| 可访问 | `curl -sS -o /dev/null -w '%{http_code}' https://<实际地址>/health` | 200 |
| schema | 响应 JSON | `schemaVersion=4`, `schemaOk=true` |
| 驱动 | 启动日志 | `schema=v4`，且**无** `falling back to node:sqlite` 告警（显式值不回退） |
| 冷启 | 静置至休眠后首请求 | ≤ ~45 s 内 200（`src/index.js` 已按此调超时） |
| 数据仍在 | 只读查 `contact_messages` / `feedback` 行数 | 与部署前一致（部署前先记基线） |
| 无 shim | `ls node_modules/better-sqlite3/lib` | 无 `node-sqlite-shim.js` |

---

## 10. 未解决的风险与阻塞项

### 10.1 阻塞（需你决策/授权）

| # | 项 | 等级 | 说明 | 解除方式 |
|---|---|---|---|---|
| 1 | **HTTPS 地址仍未取得** | P0 | 自阶段 L1 起一直缺失；无它无法验证 Managed Runtime 侧一切 | 面板复制实际 URL 给我（不猜域名） |
| 2 | `src/routes/diagnostics.js` 去留 | P1 | 选 A（推荐，与仓库一致）还是 B（保留 `/_diag`） | 一句话确认，默认 A |
| 3 | `package-lock.json` 是否纳入 Git | P1 | 当前 untracked（`58aee0d` 删过）；从 clone 部署会缺 lockfile | 决定"入 Git"或"仅 scp 传输"；本阶段不动 |
| 4 | LXI 上 `npm ci` optional 脚本容忍**未实测** | P2 | 理论上被容忍，但未在 Node 24/ABI 137 实测 | 用 `--ignore-scripts` 规避；若你要求实测，则单独授权一次 `npm ci` |
| 5 | 逐项授权部署动作 | P0 | §6/§7/§8/§9 的写操作全部未执行 | 明确"D.1–D.9 全部授权"或逐条指定 |

### 10.2 风险（已知、可控）

| # | 风险 | 影响 | 缓解 |
|---|---|---|---|
| R-1 | 旧 `node_modules` 里是 **shim**，若被新代码探测为"原生可用" | 走错驱动、掩盖问题 | §7.2 断言 shim 不存在 + 显式 `DB_DRIVER=node:sqlite`（显式值不回退） |
| R-2 | LXI 网络间歇性失败 | `npm ci` 中断 | §7.4 三次重试策略；失败即停，不换源 |
| R-3 | WAL 使主库文件 sha256 变化 | 误判"库被改" | 以 integrity/version/表数/行数为准（§6.1 注） |
| R-4 | `engines.node >= 20` 与 `node:sqlite` 需 **22.5+** 不一致 | 理论上 Node 20 上 `auto` 会失败 | LXI 是 24.22.3，无实际影响；README 已注明，后续可考虑把 engines 提到 `>=22.5` |
| R-5 | `PORT` 注入值未知 | 若平台不注入则用 `.env` 的 3000 | 启动日志会打印实际端口；面板验收时以日志为准 |
| R-6 | 测试数与阶段 3 的 355 不同（LXI 应为 327） | 误判为回归 | §8.1 已预先约定差额 28 项的来源 |
| R-7 | 备份 tar 含 `.env` 密钥 | 泄露风险 | `chmod 700` 目录 + `chmod 600` 文件；不下载到本地、不进 Git |
| R-8 | `_diag_probe` 表残留 | 无害 | 保留；如需清理，单独授权（会写库） |

### 10.3 本阶段实际执行的动作（可核查）

只读、可复现：
`git rev-parse` / `git status` / `git diff --name-only` / `git stash list`、
`find` / `sha256sum` / `stat` / `wc`（本地与 LXI 双侧）、
`ssh ... cat` / `head` / `grep` / `ls` / `ps` / `df` / `du` / `node -e`（只读解析）、
`node --input-type=module -e`（以 `readOnly: true` 打开数据库）、
`DB_DRIVER=node:sqlite node --test test/*.test.js`（本地，355/355）。

**未执行**：任何 `npm install/ci`、任何写入 LXI 的命令、任何服务启停、任何面板/浏览器操作、
数据库写入或迁移、DNS/Cloudflare 变更、邮件发送、保活脚本、`git commit/push/merge`。

---

## 11. 待授权的执行序列（D.1–D.9，供逐条勾选）

| 步骤 | 动作 | 写操作 | 回滚 |
|---|---|---|---|
| D.1 | 部署前快照：`ps`、库 `stat`、`user_version`、关键表行数基线 | 只读 | — |
| D.2 | 备份：`/workspace/backups/` 下 tar + `.env` + 库副本，并校验 | 新增文件 | 删除新备份即可 |
| D.3 | 上传 17 个文件到 `/workspace/staging/nexora-stage3/`（不直接覆盖） | 新增目录 | 删 staging |
| D.4 | 逐文件 `cp` 覆盖 7 个 + 新增 10 个；`diagnostics.js` 移入 `/workspace/backups/`（选 A） | 覆盖 + 移动 | R1 / R2 |
| D.5 | `.env` 末尾追加 `DB_DRIVER=node:sqlite`，校验前 15 行未变 | 追加 | `cp` 回 `.env` 备份 |
| D.6 | `rm -rf node_modules && npm ci --ignore-scripts`（含 §7.2 断言、§7.4 重试） | 重建依赖 | R2 |
| D.7 | 跑 §8.2 全部测试与数据库自检（无写入） | 只读 | 无需 |
| D.8 | 前台限时启动 + `curl /health`（≤60s 后 `Ctrl-C`） | 临时进程 | 进程退出即恢复 |
| D.9 | 面板创建 `nexora-test` 任务（§9 配置），取 HTTPS 地址，`curl /health` 验收 | 平台侧变更 | R4 |

> 建议拆分授权：先批 **D.1–D.3（零风险）**，看完 staging 与备份的实测回报，再批 **D.4–D.7**（本地目录变更，可 R1 回滚），
> 最后单独批 **D.8–D.9**（首次对外可达）。任一环节失败即停在该步，不继续后续。

---

**报告结束。本阶段到此停止，等待你的审核与授权，不自行开始实际部署。**
