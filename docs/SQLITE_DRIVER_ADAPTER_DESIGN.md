# Nexora SQLite 数据库驱动适配层设计文档

> 状态：**设计稿，等待确认后实施**。本阶段只做分析和设计，未修改任何源代码、未修改 node_modules、未执行 npm install、未启动/重新启用 Managed Runtime、未访问 LXI 面板或浏览器凭据、未改生产环境、未提交/推送/合并、未改 master。
> 日期：2026-12-11（GMT+8）
> 依据：`docs/LXI_MANAGED_RUNTIME_STARTUP_FAILURE_DIAGNOSIS.md`、`docs/NEXORA_LXI_MIGRATION_TEST.md`
> 分支：`feature/feedback-support-system`，HEAD `66ab2bc`（未改动）

---

## 0. 设计目标与约束

**目标**：把当前只存在于 LXI 测试副本 `node_modules` 里的临时 shim，升级为**主仓库中正式、可审查、可测试、双驱动共存**的数据库适配层，使同一份源码在两种环境都能运行：

| 环境 | 驱动 | 原因 |
|---|---|---|
| 本地开发 / 生产主机（有预编译二进制） | `better-sqlite3`（原生） | 保持现有基线行为与性能 |
| LXI Managed Runtime（Node 24.22.3 / ABI 137，无法编译原生扩展） | `node:sqlite`（内置） | 无需 `.node` 二进制，规避 `Could not locate the bindings file` |

**硬约束**：
- 业务代码（repositories / services / routes / controllers / middleware）**零改动**：继续用 `getDb()` 返回的对象调用 `.prepare/.get/.all/.run/.pragma/.exec/.transaction/.close`。
- 不改 Schema / 4 个 migration 文件 / SQL 文本；不改 API 路径与响应格式；不删功能；不降低 267 项测试的断言。
- 主仓库目前**只有一个数据库导入点**：`backend/src/database/index.js:1` `import Database from "better-sqlite3"` —— 适配层在此处收口，其余文件不动。
- 不提交、不推送、不合并、不直接改 master（实施阶段同样遵守）。

---

## 1. 现状审计结果（只读事实）

### 1.1 数据库入口与调用面
- 唯一导入：`src/database/index.js:1`。`getDb()` 在 15 个服务/仓库/中间件文件中使用，`transaction()` 在 4 个服务中使用，`isDbUp/inspectSchema/closeDb` 仅在入口、health 控制器与 db-init 脚本。
- **实际使用到的 DB API（全部，无遗漏）**：

| 对象 | 使用的方法/属性 | 出现位置举例 |
|---|---|---|
| Database | `new Database(path)`、`prepare(sql)`、`exec(sql)`、`pragma(...)`、`transaction(fn)`、`close()` | `database/index.js`、各 repository |
| Statement | `run(...params)`、`get(...params)`、`all(...params)` | 全项目 |
| run() 结果 | `.lastInsertRowid`（各处包 `Number(...)`）、`.changes` | feedback / admins / verificationCodes / replies 等 |

- **未使用**（因此适配层可不实现，但需显式拒绝以免误用）：`iterate`、`pluck`、`raw`、`columns`、`bind`、`reset`、`safeIntegers`、`db.function/aggregate/loadExtension`、命名参数 `@name/:name/$name`、`backup()` 实例方法、`transaction()` 的 `.deferred/.immediate/.exclusive` 变体。

### 1.2 pragma 使用清单（迁移与自检依赖，必须精确兼容）

| 调用 | 期望返回 | 用途 |
|---|---|---|
| `pragma("user_version", {simple:true})` | 数字（如 `4`） | 迁移版本判定 / health / inspectSchema |
| `pragma("integrity_check", {simple:true})` | 字符串 `"ok"` | schema 自检 |
| `pragma("foreign_key_check")` | 行数组（空数组=通过） | inspectSchema |
| `pragma("foreign_key_list(table)")` | 行数组 | schema 测试 |
| `pragma("journal_mode = WAL")`、`synchronous = NORMAL`、`foreign_keys = ON`、`busy_timeout = 5000` | 不关心返回 | 启动时设定 |
| `pragma(\`user_version = ${n}\`)` | 不关心返回 | 迁移提交版本 |

### 1.3 事务使用
- `src/database/index.js`：每个迁移一个 `database.transaction(() => { exec(sql); pragma(user_version=n) })()`（**写 pragma 在事务内**）。
- 公共 `transaction(fn, ...args)` 包装 `getDb().transaction(fn)(...args)`，被 `adminAuth`、`emailVerification`、`support`、`adminTickets` 调用；存在**业务事务内调用 repository 写操作**（多层调用，但不是嵌套 `transaction()`）。当前 shim 实现了 SAVEPOINT 嵌套支持，正式适配层应保留该能力作为防御。

### 1.4 测试现状
- 22 个测试文件、267 项；`schema.test.js` 直接 `getDb()` 并调用 `db.pragma`/`db.prepare`，是驱动契约的核心覆盖；`feedback-api.test.js:403` 用 `.run().lastInsertRowid`；`email-verification.test.js:661` 注释明确依赖事务内重查的原子性。
- 测试**没有** mock `better-sqlite3`（无 `vi.mock` / `mock.module` 命中）——全部走真实 SQLite 文件。这意味着**换驱动等于跑同一套真实行为测试**，无需重写测试即可验证兼容性。

### 1.5 关键风险发现（本次只读新发现，既有 shim 的潜在缺陷）
- 应用有 4 处依赖 `error.code.startsWith("SQLITE_CONSTRAINT")`：`repositories/adminLoginCodes.js:21`、`repositories/verificationCodes.js:54`、`services/adminAuth.js:72`、`middleware/errorHandler.js:54`。
- 实测（本地 Node 22，`node:sqlite`）：
  - 原生 `better-sqlite3` 违反唯一约束 → `name=SqliteError`, `code=SQLITE_CONSTRAINT_UNIQUE`。
  - `node:sqlite` → `name=Error`, `code=ERR_SQLITE_ERROR`, `errcode=2067`（低 8 位 `19`=constraint，高 8 位 `8`=UNIQUE；NOT NULL=`1299`→`19/5`，FK=`787`→`19/3`）。
- **结论**：当前 LXI 临时 shim **没有做错误码归一化**，一旦触发约束冲突，`insertCode` 等函数的 `catch` 不会命中，会把 `ERR_SQLITE_ERROR` 原样抛出，可能导致注册/发码竞态路径出现 500 而非预期的 `{ok:false, reason:"conflict"}`。267 项测试在 LXI 通过只能证明**被测路径未触发这些分支**，不能证明错误语义等价。正式适配层必须补上错误码归一化，并新增针对性测试。

---

## 2. 架构设计

```
src/database/index.js          ← 唯一改动的应用入口（2 行）
  └─ import { openDatabase } from "./driver/index.js"
  └─ db = openDatabase(config.dbPath, config.dbDriver)

src/database/driver/
  ├─ index.js        工厂 + 驱动选择（auto / better-sqlite3 / node:sqlite）
  ├─ contract.js     统一接口文档 + 运行时断言（可选）
  ├─ native.js       better-sqlite3 适配器（薄包装，保持原生语义）
  ├─ builtin.js      node:sqlite 适配器（DatabaseSync 包装）
  └─ errors.js       错误码归一化（ERR_SQLITE_ERROR → SQLITE_*）
```

**核心原则**：适配层只负责「把两个驱动的差异抹平到 better-sqlite3 的语义」，**不承担迁移、不承担业务逻辑**。返回的 Database 对象对上层完全透明。

---

## 3. API 兼容性对照表

| 能力 | better-sqlite3（基线） | node:sqlite 原生 | 适配层策略（统一到基线语义） |
|---|---|---|---|
| 构造 | `new Database(path)` | `new DatabaseSync(path)` | 工厂按驱动构造；对 `:memory:` 与文件路径均可用；目录不存在由 config 层 `mkdirSync` 保证 |
| `prepare(sql)` | 返回 Statement，同步 | 同（StatementSync） | `builtin.js` 用 `ShimStatement` 包装，暴露 `run/get/all` |
| `run(...args)` 返回 | `{ changes:number, lastInsertRowid:number\|bigint }` | `{ changes:number, lastInsertRowid:number\|bigint }` | 实测均为 `number`，直接透传；应用已 `Number(...)`，双保险 |
| `get(...args)` | 单行对象或 `undefined` | 同 | 透传；`undefined` 表示无行，调用方用 `?.`/`??` 已兼容 |
| `all(...args)` | 行数组（空=`[]`） | 同 | 透传 |
| **参数绑定 `undefined`** | 当作 SQL `NULL` | **抛 `ERR_INVALID_ARG_TYPE`** | `ShimStatement._normalize` 将 `undefined → null`（已验证的必要修复） |
| 参数绑定 `bigint` | 支持 | 支持 | 透传；当前代码无 bigint 绑定 |
| 命名参数 | 支持 | 需 `setAllowBareNamedParameters` | **当前未使用**，适配层不实现；如未来需要，在 `builtin.js` 显式开启并测试 |
| `pragma(sql, {simple:true})` | 返回单值（number/string） | 无 `pragma` 方法 | `builtin.js`：读型用 `prepare("PRAGMA …").all()` 取首行首列；写型用 `exec()`，返回 `[]` |
| `pragma(sql)` | 返回行数组 | 同上 | 用 `.all()` 返回全部行 |
| `exec(sql)` | 执行多语句，无返回 | 同 | 透传；迁移多行 SQL 文本已验证 |
| `transaction(fn)()` | 返回包装函数，调用才执行；提交/回滚 | 无该方法 | `BEGIN/COMMIT/ROLLBACK`；嵌套用 `SAVEPOINT`（保留当前 shim 语义）；异常回滚并**保留原错误**；返回 `fn` 的返回值与 `this` |
| `close()` | 关闭连接 | 同，重复关闭抛 `database is not open` | 保持相同语义；`closeDb()` 会置空 `db` 指针，正常路径不会重复关闭 |
| `lastInsertRowid` 类型 | number（安全范围内） | number（实测） | 一致，无需转换 |
| **错误码** | `SqliteError.code = SQLITE_CONSTRAINT_*` | `Error.code = ERR_SQLITE_ERROR`, `errcode=2067/1299/787` | **必须归一化**：见 §3.1 |
| `iterate/pluck/raw/columns/bind/reset/safeIntegers` | 可用 | 部分缺失/不同 | 当前未使用；适配层显式抛「未实现」错误，避免静默错误行为 |
| `backup()` | 实例方法 | 模块级 `backup()` | 当前应用不调用；backup.py 在文件层面工作，不受影响。适配层不暴露该能力 |

### 3.1 错误码归一化细则（`errors.js`）

将 `node:sqlite` 的 `errcode` 分解并映射为 `better-sqlite3` 风格：

```
base   = errcode & 0xFF      // 19 = SQLITE_CONSTRAINT
detail = errcode >> 8        // 8=UNIQUE, 5=NOTNULL, 3=FOREIGNKEY, 2=PRIMARYKEY, 6=CHECK, 1=TRIGGER, 10=ROWID, 12=DATATYPE
```

- `base === 19` → `code = "SQLITE_CONSTRAINT_" + NAME[detail]`（如 `SQLITE_CONSTRAINT_UNIQUE`）：这**直接决定** 4 处业务 catch 是否命中。
- 非约束错误（如 `errcode=1` 语法、`errcode=787` 之外的其他）→ 映射到 `SQLITE_ERROR` / `SQLITE_BUSY` / `SQLITE_READONLY` / `SQLITE_CORRUPT` 等常见 `SQLITE_*`；无法映射时保留 `SQLITE_ERROR`。
- 保留原始 `message` 与 `errcode`（附在 `cause` 或自定义属性上），设置 `name = "SqliteError"` 以与原生一致；`errorHandler.js` 的日志与 4 处 `startsWith("SQLITE_")` 判断因此继续有效。
- **必须新增测试**：唯一键冲突、NOT NULL 冲突、外键冲突三类，断言 `err.code === "SQLITE_CONSTRAINT_*"`，并覆盖 `insertCode` 返回 `{ok:false}` 的分支。

---

## 4. 驱动选择策略

### 4.1 配置项
- 新增环境变量 `DB_DRIVER`，取值 `auto`（默认）| `better-sqlite3` | `node:sqlite`。
- 在 `src/config/index.js` 中解析为 `config.dbDriver`，非法值启动时抛错（fail-fast，符合现有配置风格）。
- `backend/.env.example` 补注释；**密钥不变**，不新增任何秘密。

### 4.2 auto 逻辑（`driver/index.js`）
1. 尝试加载 `better-sqlite3` 并做一次轻量探测（构造 `:memory:` 数据库并立即关闭；**不写业务库**）。
2. 成功 → 使用原生驱动，记录 `[db] driver=better-sqlite3`。
3. 失败（模块不存在 / bindings 缺失 / ABI 不匹配）→ 检查 `node:sqlite` 可用性（`DatabaseSync` 是否存在）；可用则使用内置驱动，记录 `[db] driver=node:sqlite (fallback, reason=...)`。
4. 两者都不可用 → 抛明确错误，列出两条失败原因，不静默降级。

**显式模式**：
- `DB_DRIVER=better-sqlite3`：不可用即失败，**不回退**（避免生产意外切换语义）。
- `DB_DRIVER=node:sqlite`：直接使用内置驱动；若 Node 版本过低不支持 `node:sqlite`，启动时明确报错。

### 4.3 为什么这样设计
- 把「探测 + 回退」从 `node_modules` 的隐藏补丁提升到源码可见、可测试、可审计的位置。
- 本地/生产默认走原生，行为与 267 项基线一致；LXI 因原生不可用自动走内置，避免手工改包。
- 显式模式给运维确定性：`npm ci` 意外装好原生二进制时，LXI 仍可强制 `node:sqlite`。

---

## 5. Node.js 版本与依赖安装

| 项 | 现状 | 设计处理 |
|---|---|---|
| `engines.node` | `>=20` | 保留 `>=20` 以兼容原生驱动；`node:sqlite` 在 Node 22.5+ 才稳定可用，工厂做能力探测而非硬编码版本判断 |
| 本地 Node | v22.23.4，实测 `node:sqlite` 可用（实验特性警告） | 本地即可跑双驱动测试矩阵，无需 LXI |
| LXI Node | v24.22.3 / ABI 137，`node:sqlite` 可用；原生 better-sqlite3 无法编译 | 走内置驱动；`npm ci --ignore-scripts`（既有做法）装纯 JS 依赖即可 |
| `better-sqlite3` 依赖 | `dependencies` 中含 `^11.10.0`，带 `install` 脚本 | 设计为 **optionalDependencies**：原生装不上时 `npm ci` 不阻断，且应用自动回退；需同步重生成 lockfile（官方 registry，见风险 R4） |
| lockfile 镜像 | 指向 `registry.npmmirror.com` | 长期部署前需在联网机器用官方 registry 重生成（**需单独授权**，本阶段不做） |

> 注意：`engines.node >=20` 与 `node:sqlite`（22.5+）的关系通过**能力探测**处理，而不是在 `package.json` 里抬高下限——避免破坏现存的 Node 20 原生部署。

---

## 6. 从临时 shim 迁移到正式适配层的路径

1. **新增** `src/database/driver/` 五个文件（`index.js` / `native.js` / `builtin.js` / `errors.js` / `contract.js`），把当前 LXI shim 的逻辑（`undefined→null`、`pragma`、`transaction`/SAVEPOINT）搬入 `builtin.js`，并补上错误码归一化。
2. **改** `src/database/index.js` 两处：第 1 行 import 换成工厂；`getDb()` 中 `new Database(config.dbPath)` 换成 `openDatabase(config.dbPath, config.dbDriver)`。其余导出函数签名不变。
3. **改** `src/config/index.js`：新增 `dbDriver` 解析与校验；`.env.example` 加说明。
4. **改** `package.json`：`better-sqlite3` 移入 `optionalDependencies`；新增 `test:drivers` 脚本（双驱动矩阵）。
5. **新增** 适配层契约测试（§7）；现有 267 项**不改断言、不改文件**。
6. **LXI 测试副本**：把正式适配层同步过去后，**恢复** `node_modules/better-sqlite3/lib/index.js` 为 `.orig` 内容（即让 node_modules 回归原样），再跑双驱动测试——这一步是「证明不再依赖 node_modules 补丁」的关键验收。`.orig` 备份保留直到验收完成。
7. **主仓库保持零业务逻辑改动**；是否提交/推送由用户逐项授权（遵循分支隔离）。

---

## 7. 回归测试计划

### 7.1 现有测试（不改动内容）
- **基线**：本地原生驱动 `npm test` → 期望 **267/267**。
- **双驱动矩阵**：`DB_DRIVER=node:sqlite npm test` → 期望同样 **267/267**（在同一台机器的 Node 22 上即可完成，不必等 LXI HTTPS 地址）。
  - 这是最强的兼容性证据：同一套 267 项真实 SQLite 行为测试在两个驱动上都过。
  - 注意 LXI 上测试需逐文件顺序执行（并发会资源争抢），且临时移开测试副本 `.env`（其 `ADMIN_OWNER_EMAIL`/`ADMIN_TOKEN_ENABLED` 会干扰测试 mock）——这些是**测试运行方式**，不是测试改动。

### 7.2 新增适配层测试（建议文件）

| 文件 | 覆盖点 |
|---|---|
| `test/driver-selection.test.js` | `auto` 探测回退、显式 `better-sqlite3`/`node:sqlite`、非法 `DB_DRIVER` 抛错、不静默降级 |
| `test/driver-contract.test.js`（参数化：两驱动各跑一遍） | `prepare/run/get/all`、`undefined→null`（回归 bug）、`lastInsertRowid`/`changes` 类型、`pragma` 读/写/simple、`exec` 多语句、迁移幂等、WAL/foreign_keys/busy_timeout 生效 |
| `test/driver-transaction.test.js` | 提交/回滚/返回值/嵌套 SAVEPOINT/异常保留原错误；用一个「事务内重查 + 抛错回滚」的原子性断言（对齐 `email-verification.test.js:661` 的语义） |
| `test/driver-errors.test.js` | UNIQUE / NOT NULL / FK 三类约束错误码归一化；`insertCode` 冲突分支返回 `{ok:false}` 而非 500 |

- 新增测试数量建议 ≥ 20 项，与 267 项合并后报告「267 + N」总数，**不把新增项算进 267**。
- 每条测试对两个驱动分别跑（能用哪个跑哪个），不可用的驱动跳过时明确打印原因，不静默跳过。

### 7.3 验收顺序
1. 原生 267 全绿 → 2. `node:sqlite` 267 全绿 → 3. 新增适配层测试全绿 → 4. 前端 7 文件 / 33 项 Vitest 与 build → 5. `db:check`（`integrity_check=ok`, `user_version=4`）→ 6. LXI 测试副本恢复 node_modules 后重跑 2/3 → 7. （另行授权后）Managed Runtime HTTPS 实测。

---

## 8. 潜在风险与回滚方案

| 编号 | 风险 | 等级 | 缓解 |
|---|---|---|---|
| R1 | 错误码未归一化导致约束冲突路径从 4xx/业务返回变成 500（**已发现的真实差距**） | 高 | §3.1 归一化 + `driver-errors.test.js` 强制断言 |
| R2 | `node:sqlite` 为实验特性，Node 小版本间 API 可能变化 | 中 | 能力探测而非版本硬编码；只用 `DatabaseSync` 稳定子集；锁定并记录已验证的 Node 版本（22.23.4 / 24.22.3） |
| R3 | `auto` 在生产意外从原生切到内置，语义/性能无声变化 | 中 | 启动日志输出 driver 与原因；生产建议显式 `DB_DRIVER=better-sqlite3`；health 不改响应结构 |
| R4 | `better-sqlite3` 改成 optionalDependencies 需重生成 lockfile，而当前 lockfile 指向第三方镜像 | 中 | 在联网机器用官方 registry 重生成（**单独授权**）；本阶段不改 lockfile |
| R5 | `pragma` 写型在 node:sqlite 用 `exec` 后返回 `[]`，与原生返回行不同 | 低 | 当前调用方均忽略写 pragma 返回值；契约测试显式记录该差异，禁止新代码依赖其返回 |
| R6 | 迁移事务内写 pragma 的兼容性 | 中 | 契约测试用真实 4 个 migration 在两驱动上跑，断言 `user_version=4` 且幂等重开不重复执行 |
| R7 | 嵌套事务 SAVEPOINT 命名冲突 | 低 | 计数器生成唯一名；异常时 ROLLBACK TO + RELEASE；测试覆盖 |

**回滚方案**：
- **代码**：本阶段不改源码，无需回滚。实施阶段所有改动只在 `feature/feedback-support-system` 分支；回滚 = 删除 `driver/` 并还原 `src/database/index.js` 两行、`config/index.js`、`package.json`、`.env.example`，不触碰 Schema 与业务数据。
- **node_modules**：LXI 测试副本恢复 `lib/index.js.orig` / `lib/database.js.orig` 即回到原生状态（两份 `.orig` 一直在，已验证逐字节一致）；验收前不删除。
- **数据**：适配层不改 DB 路径与 Schema；回滚不需要动 `/workspace/apps/nexora-data/nexora.db`（已有独立备份路径）。
- **生产**：本阶段与后续实施均不涉及生产切换；Managed Runtime 的重启/启用、HTTPS、DNS、邮件配置一律需单独授权。

---

## 9. 需要新增 / 修改的文件清单

### 新增（源码）
- `backend/src/database/driver/index.js` — 工厂与驱动选择
- `backend/src/database/driver/native.js` — better-sqlite3 适配器
- `backend/src/database/driver/builtin.js` — node:sqlite 适配器（含 ShimStatement）
- `backend/src/database/driver/errors.js` — 错误码归一化
- `backend/src/database/driver/contract.js` — 接口契约与未实现能力守卫

### 新增（测试）
- `backend/test/driver-selection.test.js`
- `backend/test/driver-contract.test.js`
- `backend/test/driver-transaction.test.js`
- `backend/test/driver-errors.test.js`

### 修改
- `backend/src/database/index.js` — 仅第 1 行 import 与 `getDb()` 中构造调用（2 处）
- `backend/src/config/index.js` — 新增 `dbDriver` 解析与校验
- `backend/package.json` — `better-sqlite3` → `optionalDependencies`；新增 `test:drivers` 脚本
- `backend/package-lock.json` — 随 optionalDependencies 重生成（**需联网与授权**）
- `backend/.env.example` — 新增 `DB_DRIVER` 注释
- `backend/README.md` — 驱动选择与双环境运行说明
- `docs/NEXORA_LXI_MIGRATION_TEST.md` / 诊断报告 — 追加交叉引用（可选）

### 明确不修改
- `backend/src/database/migrations/*.sql`（4 个）
- 所有 repositories / services / routes / controllers / middleware
- `backend/test/` 下现有 22 个测试文件与 267 项断言
- 前端任何文件
- node_modules（主仓库无 node_modules 提交；LXI 测试副本的恢复属于迁移验收步骤，需单独授权）

---

## 10. 结论

1. 主仓库**只有一个数据库导入点**，把驱动适配层放在 `src/database/driver/` 并在 `src/database/index.js` 收口，可以做到**业务代码零改动**完成双驱动支持。
2. 当前 LXI 临时 shim 覆盖了 `undefined→null`、`pragma`、`transaction`/SAVEPOINT，但**遗漏了错误码归一化**——这是本次新发现的真实兼容性缺口，正式设计已列为 R1 并强制测试。
3. 驱动选择用 `DB_DRIVER` 显式配置 + `auto`（先原生、失败回退内置），兼顾本地/生产稳定性与 LXI 可运行性；不静默降级。
4. 验收以「同一套 267 项测试在两驱动上都全绿」为核心证据，再加适配层专项目标测试；LXI 测试副本恢复 node_modules 后重跑是「脱离临时补丁」的关键一步。
5. 本阶段产出仅为本文档；**未改任何源代码或依赖，等待确认后进入实施阶段**。
