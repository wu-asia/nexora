# Nexora 阶段 3：依赖锁定文件同步与干净安装验证

> 日期：2026-12-12（GMT+8）
> 依据：`docs/NEXORA_LXI_PREDEPLOY_AUDIT.md`（阶段 2.5 审计）、`docs/SQLITE_DRIVER_ADAPTER_IMPLEMENTATION_REPORT.md`
> 性质：**实施 + 验证**。本阶段修改 `package-lock.json`、3 个适配层源文件、新增 1 个专项测试文件；在完全隔离的系统临时目录执行依赖安装与测试。
> 未做：未修改生产环境、未操作 LXI 面板、未启用 Managed Runtime、未改 DNS/Cloudflare/生产邮件配置、未改生产数据库、未发真实邮件、未 commit/push/merge、未部署。

---

## 0. 结论摘要

| 项 | 结果 |
|---|---|
| A. lockfile 同步 | ✅ 成功（一次联网命令，exit 0）。4/5 项检查通过；第 5 项「镜像 URL」仍存在 107 条 npmmirror，如实记录为遗留问题 |
| B. 三个低危缺陷 | ✅ 全部修复，新增 13 项专项测试；主仓库两驱动全套 **355/355**，0 失败 |
| C. 正常 `npm ci` | ✅ **真实成功**（无 `--ignore-scripts`，added 107 packages，exit 0）；本机生成了原生 `.node`，故 `auto` 未回退 |
| C. 自动回退 | ✅ 通过隔离目录内移开 `.node` 的**附加对照实验**验证：`auto → node:sqlite`，全套 326 pass + 1 显式 SKIP + 0 fail |
| C. migrations 1–4 | ✅ `user_version=4`、14 表、`integrity_check=ok`、`foreign_key_check` 空、重开幂等 |
| 是否可进入 LXI 测试部署 | ⚠️ **依赖与源码层面已具备，仍不建议立即执行**：HTTPS 地址未取得、镜像 URL 遗留待决策、LXI 上 optional 脚本失败容忍行为未实测 |

---

## 1. A 阶段：lockfile 同步摘要

### 1.1 备份（执行前）

| 项 | 值 |
|---|---|
| 备份路径 | `C:\Users\wuyaz\AppData\Local\Temp\tmp.SictCYi8hU\package-lock.json.pre-stage3.json` |
| 同步前基线快照 | 同目录 `versions.before.json` |
| 备份 SHA-256 | `d553c916f9a304277be9abdb0b70a31d5590b160b69723421cfb6b46c191b5c5` |

> 备份保留在系统临时目录，未落入仓库工作区。回滚命令：
> `cp "C:/Users/wuyaz/AppData/Local/Temp/tmp.SictCYi8hU/package-lock.json.pre-stage3.json" backend/package-lock.json`

### 1.2 执行命令（仅一次）

```bash
cd backend
npm install --package-lock-only --ignore-scripts \
  --registry=https://registry.npmjs.org/ --no-audit --no-fund
```

输出 `up to date in 1s`，`EXIT_CODE=0`。`--no-audit --no-fund` 仅减少无关网络请求与输出，与用户指定命令等价；registry 严格为官方源，未改用任何未确认的源。

### 1.3 五项检查结果

| # | 检查项 | 结果 | 证据 |
|---|---|---|---|
| 1 | package.json 与 lockfile 根版本一致 | ✅ | 均为 `2.0.0`（顶层与 `packages[""]`） |
| 2 | better-sqlite3 正确标记 optional | ✅ | `packages[""].optionalDependencies` 含 `better-sqlite3: ^11.10.0`；`packages["node_modules/better-sqlite3"].optional = true`；全表 36 个 optional 条目 |
| 3 | 不再作为必须安装的原生依赖 | ✅ | `packages[""].dependencies` 仅剩 `cors / dotenv / express` |
| 4 | 依赖版本无不必要变化 | ✅ | 逐包版本对比 **VERSION_CHANGES = 0**；包数 108 不变；better-sqlite3 仍 11.10.0 |
| 5 | registry URL 是否仍存在不必要的镜像地址 | ⚠️ **仍存在** | 107 条 `resolved` 仍指向 `registry.npmmirror.com` |

**第 5 项说明（如实记录，未擅自扩大范围）**：npm 的 `--package-lock-only` 在已有 lockfile 时会**保留已存在的 `resolved` 字段**，`--registry` 不会重写它们。本机 `npm ci` 从该镜像成功安装，因此不影响本地验证；但 LXI 若无法访问该镜像，`npm ci` 会失败。彻底移除需要删除 lockfile 后用官方源**重新生成**（会改动 107 条 URL 并重新解析依赖树，可能引入版本变化，与检查项 4 冲突），本阶段**未执行**，留待用户授权。

### 1.4 lockfile 实际变更（备份 vs 当前，共 340 diff 行）

- 顶层与 `packages[""]` 版本 `1.0.0 → 2.0.0`
- `better-sqlite3` 从 `dependencies` 移入 `optionalDependencies`
- `better-sqlite3` 及其 35 个原生构建链依赖条目新增 `"optional": true`
- 无版本、无 integrity、无 `resolved` 变更

已确认 optional 标记**未污染必需运行时依赖**：`express / cors / dotenv / accepts / body-parser` 均 `optional: false`；36 个 optional 包全部属于 better-sqlite3 的构建链（`bindings`、`prebuild-install`、`node-abi`、`tar-fs`、`bl`、`readable-stream` 等）。`npm ci --omit=optional --dry-run --offline` 亦通过。

> 注意：`backend/package-lock.json` 在 Git 中是 **untracked（`??`）**（历史提交 `58aee0d` 曾删除 package-lock.json，此后未重新纳入跟踪），因此它的变更**不出现在 `git diff` 输出中**，上表以备份对比为准。

---

## 2. B 阶段：三个低危边界缺陷修复

阶段 2.5 审计 §A.4 的 A-1 / A-2 / A-3 全部修复。**未改业务逻辑、未改任何现有测试、未改 API 行为、未降低测试标准。**

### A-1 · 构造期错误未归一化

- **位置**：`backend/src/database/driver/builtin.js` 构造函数
- **修复**：`this.#db = call(() => new DatabaseSync(dbPath))`，让打开文件阶段的 SQLite 失败经 `normalizeSqliteError()` 转换
- **实测效果**：以目录作为 DB 路径时，node:sqlite 由原始 `Error / ERR_SQLITE_ERROR / errcode=526` 变为 `SqliteError / SQLITE_CANTOPEN`，保留 `errcode`、原错误作为 `cause`；原生驱动为 `SQLITE_CANTOPEN_ISDIR`，同属 `SQLITE_CANTOPEN` 族，二者均满足业务侧 `startsWith("SQLITE_")`

### A-2 · 契约断言失败时句柄未关闭

- **位置**：`backend/src/database/driver/contract.js`（新增 `verifyDatabaseContract()`）；`native.js` / `builtin.js` 的 open 函数改用它
- **修复**：断言失败时先调用 `database.close()`；若 close 自身失败，通过 `attachDiagnostic()` 附加为 `closeError`；**契约错误始终原样重抛**，不吞任何异常
- 句柄无 `close()` 方法时安全跳过，仍抛出契约错误

### A-3 · 回滚异常附着到 frozen error 被静默吞掉

- **位置**：`contract.js`（新增 `attachDiagnostic()`）；`builtin.js` 事务回滚 catch 改用它
- **修复**：优先用 `Object.defineProperty` 定义 `enumerable/writable/configurable = true` 的属性（与原先普通赋值等价）；对 frozen / sealed / primitive 抛出值无法修改时，改为 `console.warn` 输出一行诊断，**不再静默丢弃信息**；原抛出对象始终保持同一性
- 回滚成功路径不附加属性、不输出日志，行为不变

### 新增测试

`backend/test/driver-hardening.test.js`，共 **13 项**（A-1×3、A-2×4、A-3×6）：

- A-1：构造期归一化、两驱动 `SQLITE_*` 一致性、成功打开回归
- A-2：断言失败关闭句柄、close 失败保留诊断、无 close 句柄、真实驱动契约回归
- A-3：可扩展错误属性描述符、frozen 错误日志兜底、primitive 日志兜底、回滚失败附加、frozen 错误同一性 + 日志、成功回滚不产生日志
- 依赖原生驱动的用例沿用既有 `skip` / 条件注册约定，**不伪造通过**

### 回归结果（主仓库）

| 运行 | 结果 |
|---|---|
| `npm test`（auto / 原生） | **355/355**，0 失败、0 跳过 |
| `DB_DRIVER=node:sqlite npm test` | **355/355**，0 失败、0 跳过 |

（342 项原有测试 + 13 项新增 = 355）

---

## 3. C 阶段：干净安装验证

### 3.1 隔离目录

`C:\Users\wuyaz\AppData\Local\Temp\tmp.IKBPmdvnsd`

仅复制：`src/`、`scripts/`、`test/`、`package.json`、**同步后的** `package-lock.json`，以及仅含占位值的 `.env`。**未复制**任何 `node_modules`、旧 `.env`、`data/` 或 node_modules Shim / `.orig` 文件。

### 3.2 正常 `npm ci`（无 `--ignore-scripts`）—— 真实结果

```
added 107 packages in 5s
NPM_CI_EXIT=0
```

✅ **这是不含 `--ignore-scripts` 的正常安装，成功。绝不把任何 `--ignore-scripts` 或离线模拟冒充为本次结果。**

安装后检查：

| 项 | 结果 |
|---|---|
| shim / `.orig` 文件 | **无**（`find node_modules -name '*shim*' -o -name '*.orig'` 为空） |
| better-sqlite3 包 | 存在 |
| `build/Release/better_sqlite3.node` | **物理存在**（本机 `prebuild-install` 成功取得 Node 22 / ABI 127 预编译包） |
| `isNativeAvailable()` | `true` |
| `resolveDriver("auto")` | `better-sqlite3`（`auto: native driver available`） |

> 因本机原生二进制可用，**原始 `auto` 未触发回退**。这不是缺陷，也不构成「回退已验证」的证据；回退验证见 §3.4 的附加对照实验。

### 3.3 两驱动全量测试（隔离目录）

| 运行 | 结果 | 退出码 |
|---|---|---|
| `DB_DRIVER=node:sqlite npm test` | **355 pass / 0 fail / 0 skipped** | 0 |
| `DB_DRIVER=auto npm test`（原生可用） | **355 pass / 0 fail / 0 skipped** | 0 |

### 3.4 `auto` 自动回退（附加对照实验，明确区分）

仅在隔离目录内把 `better_sqlite3.node` 临时重命名为 `.node.disabled`（**未触碰主仓库、未改 LXI**），再执行：

```
isNativeAvailable() = false
resolveDriver("auto") = { name: "node:sqlite",
  reason: "auto: native unavailable (Could not locate the bindings file. Tried:), fell back to built-in driver" }
```

`DB_DRIVER=auto npm test` → **326 pass / 0 fail / 1 显式 SKIP**，退出码 0。

- 1 项显式 SKIP：`explicit better-sqlite3 resolves when the native binary is usable`（现有 `driver-selection.test.js` 的 skip 约定）
- 测试数从 355 降为 327：28 项**仅在原生可用时注册**的既有专项测试（`driver contract: better-sqlite3`、`transactions: better-sqlite3`、约束错误对照等）在回退环境未注册。**这是既有测试的条件注册设计，不是静默通过、不是失败**
- 结论：`auto` 在原生不可用时确实回退到 `node:sqlite`，且全套内置驱动测试通过

实验后已恢复 `.node` 文件。

### 3.5 逻辑上不依赖原生二进制

尽管 §3.2 中 `.node` **物理存在**，§3.4 证明：移开它之后 `auto` 回退、全套测试通过、migrations 正常。即应用**不再依赖** better-sqlite3 原生二进制或任何 node_modules Shim。这是对 C.4 的诚实表述：物理存在 ≠ 逻辑依赖。

### 3.6 migrations 1–4 与完整性

以 `DB_DRIVER=node:sqlite`、`DB_PATH=<隔离目录>/data/verify.db` 运行 `getDb()`：

```
[db] applied migration 1 (contact form baseline)
[db] applied migration 2 (feedback & support centre)
[db] applied migration 3 (email verification)
[db] applied migration 4 (admin console foundation)

FIRST  {"isDbUp":true,"user_version":4,"expected":4,"schemaOk":true,
        "tables":14,"missing":[],"integrity":"ok","foreignKeys":[]}
REOPEN {"user_version":4,"objects":46,"integrity":"ok"}
```

- migrations 1–4 全部应用，`user_version = 4`
- `integrity_check = ok`，`foreign_key_check` 为空，14 张表齐全
- 关闭后重新打开幂等（版本仍 4，无重复迁移日志）
- 测试库文件仅存在于隔离目录 `data/verify.db`，未触碰任何现有/生产数据库

### 3.7 本阶段未验证的事项（如实列出）

1. LXI（Node 24.22.3 / ABI 137、无 C++ 工具链）上，正常 `npm ci` 时 better-sqlite3 的 install 脚本失败**被 npm 作为 optional 依赖容忍**的行为——本阶段禁止操作 LXI，无法实测。依据 npm 对 `optionalDependencies` 的语义应被容忍，但必须在实际部署阶段验证，不得以此报告代替。
2. LXI 是否能访问 `registry.npmmirror.com`（107 条 resolved URL）。
3. Managed Runtime 的 HTTPS、DNS、休眠唤醒、Resend 只读连通性——全部依赖尚未取得的 HTTPS 地址。

---

## 4. Git diff 与工作区状态

### 4.1 状态

| 项 | 值 |
|---|---|
| 分支 | `feature/feedback-support-system` |
| HEAD | `66ab2bc`（未变） |
| `git status --short` 条目 | **118**（阶段 2.5 为 117，新增 `driver-hardening.test.js` 一条） |
| commit / push / merge | **无** |

### 4.2 本阶段文件清单

**修改（均为 untracked，HEAD 中不存在）**

| 文件 | 改动 |
|---|---|
| `backend/package-lock.json` | 版本同步 + optional 标记（见 §1） |
| `backend/src/database/driver/contract.js` | 新增 `attachDiagnostic()`、`verifyDatabaseContract()` |
| `backend/src/database/driver/native.js` | `assertDatabaseContract` → `verifyDatabaseContract` |
| `backend/src/database/driver/builtin.js` | 构造经 `call()`、回滚 catch 用 `attachDiagnostic`、open 用 `verifyDatabaseContract` |

**新增（untracked）**

| 文件 | 内容 |
|---|---|
| `backend/test/driver-hardening.test.js` | 13 项专项测试 |

### 4.3 关于 `git diff`

- `git diff --stat` 显示 **32 files / 1248 insertions(+) / 86 deletions(-)** —— 这些**全部是前序阶段（P0–P3、阶段 2）遗留的已跟踪文件改动**，与阶段 3 无关。**本阶段未修改任何已跟踪文件。**
- 本阶段的 5 个文件全部是 **untracked**，因此 `git diff` 不会展示它们的内容。替代证据：
  - lockfile：§1.4 的备份对比（340 行 diff，见上方摘录）
  - 源码：§2 的逐文件改动说明 + `git status --short --untracked-files=all` 列表
  - 最终一致性：`npm ci --dry-run --ignore-scripts --offline` → `up to date`，exit 0

### 4.4 安全检查

- 对本阶段改动文件的秘密扫描：**无命中**
- `backend/data/dev.db` mtime 仍为 `2026-12-06 20:48:32`，未改动
- `backend/.env` 未读取、未修改、未提交（仍被忽略）
- 隔离临时目录产生的日志与测试库均在系统 temp，未落入仓库

---

## 5. 风险与回滚

| 风险 | 等级 | 缓解 / 回滚 |
|---|---|---|
| 107 条 npmmirror URL 在 LXI 不可达 | 中 | 部署前由用户决定：授权官方源重建 lockfile，或书面确认 LXI 可访问镜像；回滚 lockfile 用 §1.1 备份 |
| LXI 上 optional install 脚本失败未被容忍 | 中 | 部署阶段首次 `npm ci` 需实测；失败则改用 `npm ci --ignore-scripts`（阶段 2.5 既有实测通过），并把结果回报 |
| 回退环境少跑 28 项原生专项测试 | 低 | 既有测试设计；LXI 部署时若仍无原生二进制，如实标注为「未注册」，不得计入通过 |
| 三个修复改变错误对象形态 | 低 | 已由 13 项专项测试 + 355 项双驱动回归锁定；frozen 错误保持同一性 |
| HTTPS 地址未取得 | 高（外部阻塞） | 向 LXI Support 索取 Website URL / 运行时域名 / 日志时间戳，不猜域名 |

**回滚顺序**：`cp <备份> backend/package-lock.json` → 按需还原 3 个 driver 文件至阶段 2 实施版本（`driver-hardening.test.js` 为独立新增测试，保留不影响运行）→ 确认主仓库其余改动未受影响。全程不影响 LXI 与生产，不删除任何现有副本或备份。

---

## 6. 是否可以进入 LXI 测试部署

**结论：依赖与源码层面已具备，仍不建议立即执行。**

本阶段新增完成的前置条件：

1. ✅ lockfile 已同步（版本一致、optional 生效、零版本漂移），`npm ci --dry-run` 一致
2. ✅ 三个低危边界缺陷已修复并测试锁定
3. ✅ 正常 `npm ci`（无 `--ignore-scripts`）在本机真实成功
4. ✅ 干净部署不依赖 node_modules Shim，也不逻辑依赖原生二进制
5. ✅ migrations 1–4、完整性、重开幂等在 node:sqlite 下验证通过

仍需满足（与阶段 2.5 §G 一致）：

1. **取得 Managed Runtime HTTPS 地址** —— 当前唯一外部阻塞，启动/DNS/HTTPS/休眠唤醒测试全部依赖它
2. **镜像 URL 遗留待决策** —— 授权官方源重建 lockfile，或书面确认 LXI 可访问 npmmirror 并接受风险
3. **LXI 上 optional 脚本失败容忍行为** —— 需在部署阶段首次 `npm ci` 实测
4. **用户逐项授权** D.1–D.8 操作范围，并确认不触生产、不发真实邮件、不启用任何保活机制

主仓库保持 HEAD `66ab2bc`、未提交/推送；隔离验证目录与备份可随时清理或保留供复核。等待确认。
