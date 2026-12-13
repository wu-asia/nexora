# Phase 4.1 — LXI 测试环境恢复：第三批（D.6 依赖重建）执行报告

> 性质：**仅执行 D.6**。未启动服务、未跑迁移/初始化/写入、未改 `.env`、未改源码、
> 未删改数据库/`-wal`/`-shm`、未创建/启用/删除 Website 任务、未发邮件、未改生产配置、未加保活、
> 未 `git add/commit/push/merge`。
>
> 结论：**`npm ci --ignore-scripts` 成功（exit 0，107 包，9s）。旧 shim 与其 2 个 `.orig` 残留全部消失，
> 无任何原生 `.node`，`node:sqlite` 由 Node 内置提供且实测可用。数据库与 `.env` 零变化。**

---

## 0. 摘要

| 项 | 结果 |
|---|---|
| 前置检查 7 项 | ✅ 全过（源码/配置/`DB_DRIVER`/lockfile 语义/库哈希/`.env` 16 键/无进程/备份可读） |
| `rm -rf node_modules` | ✅ exit 0，确认已删除 |
| `npm ci --ignore-scripts` | ✅ **exit 0**，`added 107 packages in 9s` |
| 依赖文件数 | 963 → **960**，**仅减少 3 个**，且全部是 shim 残留（见 §3.3） |
| 顶层包集合 | 106 → 106，**集合完全相同**（0 增 0 减） |
| 旧 shim | ✅ **已消失**（`node-sqlite-shim.js` 不存在，全树 grep 无命中） |
| 原生二进制 | ✅ **不存在**（无 `build/`、无 `*.node`）—— 符合 LXI 预期 |
| `node:sqlite` | ✅ Node **v24.22.3** 内置，`sqlite_version=3.54.1`，`isBuiltinAvailable()=true` |
| `better-sqlite3` 语义 | ✅ 仅 optional（`optionalDependencies`，安装条目 `optional:true`），但**模块可 import、不可构造**（见 §6.2） |
| 数据库 | ✅ `sha256=90122929…` 与第一批基线**完全一致** |
| `.env` | ✅ `sha256=0a06cfe8…`，16 键 / 639 B，`DB_PATH` 未变 |
| `package.json` / `package-lock.json` | ✅ 未被 npm 改写（哈希仍为部署值） |

---

## 1. 前置检查结果（7 项，全部通过）

| # | 检查项 | 结果 |
|---|---|---|
| 1 | 最新源码与配置仍存在 | ✅ `src/database/driver/` 5 文件在位；`src/database/index.js:1` `import { openDatabase } from "./driver/index.js"`、`:75` `openDatabase(config.dbPath, config.dbDriver)`；`src/config/index.js:95-97` 白名单校验在位 |
| 2 | `DB_DRIVER=node:sqlite` | ✅ 出现 1 次，值 `node:sqlite` |
| 3 | `package.json` 与 lockfile 语义一致 | ✅ pkg `2.0.0` / lock root `2.0.0` / `lockfileVersion 3`；两侧 `dependencies = cors,dotenv,express`、`optionalDependencies = better-sqlite3`；条目 107；`better-sqlite3@11.10.0 optional=true hasInstallScript=true` |
| 4 | 数据库存在且与基线一致 | ✅ `sha256=90122929823407acac941578522283db27fa4f4aeea7a247609b50fed80e2e09`（= 第一批基线），212 992 B，mtime `2026-12-11 14:53:52` |
| 5 | `.env` 16 项且 `DB_PATH` 未变 | ✅ `lines=16 keys=16 size=639`；`DB_PATH=/workspace/apps/nexora-data/nexora.db` |
| 6 | 无应用进程 / 无库连接 | ✅ `ps` 无 node/npm/nexora 进程；无 lsof 持有句柄 |
| 7 | 备份可读 | ✅ 4 件备份均在（`chmod 600`），`gzip -t` 通过，SHA-256 与既往记录一致 |

补充（只读）：`npm config get registry` = `https://registry.npmjs.org/`（**官方源，未修改**）。

---

## 2. `npm ci` 完整结果

| 项 | 值 |
|---|---|
| 工作目录 | `/workspace/apps/nexora-test` |
| Node / npm | `v24.22.3` / `11.19.1` |
| 删除旧依赖 | `rm -rf node_modules` → `rm_exit=0`，随后 `test -e node_modules` → *gone* |
| 命令 | `npm ci --ignore-scripts --no-audit --no-fund` |
| **退出码** | **0** |
| 输出（全文 2 行） | `added 107 packages in 9s` |
| 日志文件 | `/tmp/npm-ci-20261212-104113.log` |
| 起止 | `10:41:13Z` → `10:41:23Z`（约 10 秒） |
| 失败重试 | **无**（一次成功，未改 registry、未换命令） |

说明：`--ignore-scripts` 的效果正是"只解包、不跑 `prebuild-install`/`node-gyp`"，
因此 `better-sqlite3` 的安装脚本未执行，也就不存在下载预编译包或编译失败的问题——这是本方案的核心目的。

---

## 3. 安装前后依赖差异

### 3.1 体量与集合

| 指标 | 安装前（旧） | 安装后（新） |
|---|---|---|
| 顶层条目 | 106 | **106**（集合完全相同：0 增 0 减） |
| 依赖文件数 | 963 | **960** |
| 占用 | 17 MB | 17 MB |
| `node_modules` mtime | `2026-12-11 14:18:33` | `2026-12-12 10:41:22` |

### 3.2 关键版本（与 lockfile 对齐）

`express 4.22.3`、`cors 2.8.6`、`dotenv 16.6.1`、`better-sqlite3 11.10.0`（optional）。

### 3.3 文件级差异：**只少 3 个，全是 shim 残留**

以 D.2 的完整备份归档（`nexora-test-full-20261212-032849.tar.gz`）为基准，与安装后逐文件比对：

```
old_files=963  new_files=960
ONLY_IN_OLD (3):
  - better-sqlite3/lib/node-sqlite-shim.js      ← 阶段 L1 的 shim 本体
  - better-sqlite3/lib/index.js.orig            ← 改写 index.js 前留下的原件备份
  - better-sqlite3/lib/database.js.orig         ← 改写 database.js 前留下的原件备份
ONLY_IN_NEW (0):
SAME = 960
```

**没有任何新增文件**（`ONLY_IN_NEW = 0`），也就是说：安装后的 960 个文件与备份归档中的同名文件**一一对应**，
唯一消失的 3 个恰好是 shim 机制留下的痕迹。这也反向印证了第二批报告中的判断——
旧副本的"原生驱动"是靠改写 `lib/index.js` + `lib/database.js` 并保留 `.orig` 来实现的伪造链路。

> 说明：此比对按**文件名集合**进行（960 个同名文件），内容一致性由 `npm ci` 语义保证
> （它严格按 lockfile 重建、并在 exit 0 时校验树与 lockfile 一致），未逐文件重算哈希。

### 3.4 安装前的旧依赖清单已存档

`/workspace/backups/node-modules-inventory-before-20261212-104056.txt`（`chmod 600`，
SHA-256 `f55d41057a492e2a5c9cc77fe9f1b42497ac9099ccb0b26305a63432938210a5`），内容含：
106 个顶层条目全名、文件数 959（清单用 `find -type f` 统计；与 §3.3 归档口径的 963 相差 4，
该差额成因**未确认**，可能是符号链接或 tar 记录口径差异，两种口径并列保留、不作推测）、`du` 体积、以及关键文件旧哈希：
`.package-lock.json 3cb03c5c…`、`better-sqlite3/package.json 58e81504…`、
**`lib/index.js d76613cb…`（被改写过）**、**`lib/node-sqlite-shim.js 80e9c4d5…`**。

---

## 4. 旧 shim 是否消失

| 检查 | 结果 |
|---|---|
| `test -e node_modules/better-sqlite3/lib/node-sqlite-shim.js` | **不存在** ✅ |
| `grep -rl "node-sqlite-shim" node_modules` | **无任何命中** ✅ |
| `node_modules/better-sqlite3/lib/index.js` 哈希 | 旧 `d76613cb…`（改写版） → 新 **`82db11c4ee43a41d859988c5db42c3771dff565371f94bacbd1e4d8d6ceb47cd`**（上游原版） |
| `lib/*.orig` 残留 | **0 个**（两个 `.orig` 均已消失） |
| 是否由我人为创建/复制 shim | **没有**。安装后未对 `node_modules` 做过任何写操作，其 mtime 停在 `10:41:22`（即 `npm ci` 结束时刻） |

`lib/index.js` 新内容（前 3 行，取自上游）：
```js
'use strict';
module.exports = require('./database');
module.exports.SqliteError = require('./sqlite-error');
```
—— 不再有任何指向 `node:sqlite` 的转发代码。

---

## 5. 原生二进制是否存在

| 检查 | 结果 |
|---|---|
| `node_modules/better-sqlite3/build/` | **目录不存在** ✅ |
| `node_modules/better-sqlite3/build/Release/better_sqlite3.node` | **不存在** ✅ |
| `find node_modules/better-sqlite3 -name "*.node"` | **空** ✅ |

即：`better-sqlite3` 只有**纯 JS 源码 + binding.gyp + deps/**，没有任何编译产物。

**这正是本次期望的 LXI 安装状态**：包目录存在 ≠ 驱动可用；无 `.node` ⇒ 原生驱动不可用 ⇒ 必须走 `node:sqlite`。

---

## 6. `node:sqlite` 可用性检查

### 6.1 内置模块可用性（`DB_DRIVER=auto` 环境，内存库，不接触真实数据库）

```
exports: VALID_DRIVERS, isBuiltinAvailable, isNativeAvailable, normalizeDriver, openDatabase, resolveDriver
builtin available: true | native available: false
resolve(auto)        = { name: 'node:sqlite', reason: 'auto: native unavailable (Could not locate the bindings file. Tried:), fell back to built-in driver' }
resolve(node:sqlite) = { name: 'node:sqlite', reason: 'explicit' }

[db] driver=node:sqlite (explicit)
pragma user_version = 0
select 1 = 1

[db] driver=node:sqlite (auto: native unavailable (...), fell back to built-in driver)
auto worked, select 2 = 2
```

- `node --input-type=module` 直接 `import { DatabaseSync } from "node:sqlite"` → **成功**，
  `sqlite_version = 3.54.1`，Node `v24.22.3`。
- 驱动层的 `isNativeAvailable()` 正确地返回 **false**，`auto` 走了**显式记录原因**的回退路径；
  显式 `node:sqlite` 则直接可用且不打印回退告警。
- 全程只使用 `:memory:`，**未打开 `/workspace/apps/nexora-data/nexora.db`**，故 `-wal`/`-shm` 未被刷新。

### 6.2 关键区分：`better-sqlite3` **模块可 import，但不可构造**

```
import('better-sqlite3')  → 成功，typeof default === 'function'，resolve 到 …/lib/index.js
new Database(':memory:')  → 抛错：Could not locate the bindings file. Tried:
```

原因：better-sqlite3 v11 的 `lib/index.js` 只是 `require('./database')`，
真正的 binding 在**构造时**才解析。因此：

- **"能 import" ≠ "驱动可用"** —— 这正是你要求严格区分的点，实测两者结论相反：import 成功、构造失败。
- 我们的 `native.js` 探测用的是 `:memory:` 构造并捕获异常，因此**判断正确**（`native available: false`），
  不会被"模块存在"误导。
- 若用 `require.resolve('better-sqlite3')` 之类的方式做可用性判断，就会误判为"原生可用"——本次也实测确认了这个陷阱。

---

## 7. 原数据库 SHA-256 是否不变

| 项 | 第一批基线 | D.6 结束后 | 判定 |
|---|---|---|---|
| `sha256` | `90122929823407acac941578522283db27fa4f4aeea7a247609b50fed80e2e09` | **同** | ✅ 未变 |
| `size` | 212 992 | **同** | ✅ |
| `mtime` | `2026-12-11 14:53:52.090616942` | **同** | ✅ |
| 目录内容 | `nexora.db` / `-shm` 32 768（mtime 03:29）/ `-wal` 0（mtime 03:19） | **同**（三项均未变） | ✅ 未删、未改 |

本批**未打开、未迁移、未写入、未清理**数据库；`-wal` 仍为 0 字节（无待 checkpoint 事务）。

---

## 8. `.env` 是否不变

| 项 | D.5 结束时 | D.6 结束后 | 判定 |
|---|---|---|---|
| `sha256` | `0a06cfe8034f783c8bfc0f67e598d3c3725d96e77efdfd46dac55e963fbaa30f` | **同** | ✅ 未变 |
| 键数 / 行数 / 字节 | 16 / 16 / 639 | **同** | ✅ |
| `DB_PATH` | `/workspace/apps/nexora-data/nexora.db` | **同** | ✅ |

`package.json` 与 `package-lock.json` 亦未被 `npm ci` 改写（哈希仍为 `69603c63…` / `ea8a9608…`）。
项目源码 87 个文件清单与第二批结束时一致（无第 18 个文件、无 `*.orig` 出现在源码树）。

---

## 9. 未解决的问题

| # | 项 | 等级 | 说明 |
|---|---|---|---|
| 1 | **D.7 测试尚未执行** | P0（下一步） | 当前代码+依赖已就绪，可跑 `DB_DRIVER=node:sqlite node --test test/*.test.js`；预期 **327（326 pass + 1 skip）**，差额 28 项为"仅原生可用才注册"的用例 |
| 2 | 未验证完整业务启动 | P0（D.8） | 本批禁止启动服务，`/health` 与真实库读取均未测 |
| 3 | `better-sqlite3` 模块存在但不可构造 | P2（已知设计） | 不可用时 `auto` 会回退；本测试环境已显式 `DB_DRIVER=node:sqlite`，永不尝试原生，行为确定 |
| 4 | `diagnostics.js` 仍是项目树内惰性文件 | P3 | 无 import、无挂载；如需移出另行授权 |
| 5 | `-wal`(0B) / `-shm`(32KB) 仍在库目录 | P3 | 无害；须停服状态下才清理 |
| 6 | HTTPS 地址未取得 | P0（对外前） | 不阻塞 D.7–D.8，阻塞 D.9 验收 |
| 7 | `backend/package-lock.json` 未入 Git | P1 | 本批按要求未 `git add`；LXI 侧已用它完成 `npm ci`，可复现性得到实证 |
| 8 | 主机时钟曾跳变（第二批 +7h） | P3 | 本轮远端时间 `10:41Z` 与真实 UTC 基本一致，偏差未复现；仍建议一切以 SHA-256 为准 |
| 9 | npm 日志留在 `/tmp/npm-ci-20261212-104113.log` | P4 | 如需长期留存可另存到 `/workspace/backups/`，本批未动 |

---

## 10. 执行的命令（完整、可复现）

```bash
# —— 前置检查（只读）——
ls -la $APP/src/database/driver/ ; grep -n "openDatabase" $APP/src/database/index.js
grep "^DB_DRIVER=" $APP/.env
node -e "…package.json / package-lock.json 语义…"
sha256sum /workspace/apps/nexora-data/nexora.db ; stat -c "%s %y" …
ps -eo pid,etime,cmd | grep -E "node|npm|nexora" | grep -v grep
gzip -t /workspace/backups/nexora-test-full-20261212-032849.tar.gz ; sha256sum /workspace/backups/*
npm config get registry

# —— STEP 1 记录旧依赖 ——
{ ls -1 node_modules; find node_modules -type f | wc -l; du -sh node_modules;
  sha256sum node_modules/.package-lock.json node_modules/better-sqlite3/{package.json,lib/index.js,lib/node-sqlite-shim.js};
  find node_modules/better-sqlite3 -name "*.node"; } > /workspace/backups/node-modules-inventory-before-$TS.txt

# —— STEP 2 删除 ——
cd /workspace/apps/nexora-test && rm -rf node_modules

# —— STEP 3 安装 ——
npm ci --ignore-scripts --no-audit --no-fund > /tmp/npm-ci-$TS.log 2>&1 ; echo "exit=$?"

# —— 核验（只读）——
ls -la node_modules/better-sqlite3 ; test -e …/lib/node-sqlite-shim.js
grep -rl "node-sqlite-shim" node_modules
sha256sum node_modules/better-sqlite3/lib/index.js
find node_modules/better-sqlite3 -name "*.node" ; ls -d …/build
node --input-type=module -e '…node:sqlite + import(better-sqlite3) 探测…'
node --input-type=module -e '…new Database(":memory:") 构造测试…'
tar -tzf 备份归档 | 与 find 结果做集合比对（Python）
```

**未执行**：任何服务启动、数据库打开/迁移/写入、`.env` 或源码修改、Website 任务操作、
DNS/Cloudflare/生产变更、邮件发送、保活脚本、`git add/commit/push/merge`。

---

**本批结束。未执行 D.7 及之后任何动作，等待下一批授权。**
