# Nexora 阶段 2：SQLite 数据库驱动适配层实施报告

> 日期：2026-12-12（GMT+8）
> 依据：`docs/SQLITE_DRIVER_ADAPTER_DESIGN.md`、`docs/LXI_MANAGED_RUNTIME_STARTUP_FAILURE_DIAGNOSIS.md`
> 分支：`feature/feedback-support-system`，HEAD `66ab2bc`（未改动）
> 性质：源码 + 测试实施。**未 commit / 未 push / 未部署 / 未访问 LXI 面板 / 未启动 Managed Runtime / 未发真实邮件 / 未改生产环境 / 未改 DNS / Cloudflare / Resend 配置。**

---

## 结论摘要

适配层已按设计落地并通过双驱动全量回归：

- **原有 22 个测试文件 / 267 项**：原生驱动 **267/267**，node:sqlite **267/267**，零改动、零跳过。
- **新增 4 个测试文件 / 75 项**：**75/75** 通过（两种驱动均可用时）。
- **合并运行**：`npm test` 两驱动各 **342/342**，0 失败、0 跳过。
- **干净安装验证**：隔离目录中 `npm install --ignore-scripts` 后 **无原生 `.node`、无 shim**，`auto` 正确回退到 node:sqlite，全套 313 通过 + 1 项明确跳过（原生驱动不可用）。
- **不再依赖临时 node_modules Shim**：主仓库 `node_modules/better-sqlite3/` 无任何 shim / `.orig` 文件；业务源码无一处直接 import 驱动。

---

## 1. 新增与修改的文件清单

### 新增（源码，5 个）
| 文件 | 职责 |
|---|---|
| `backend/src/database/driver/index.js` | 工厂与驱动选择（auto / 显式），不静默降级 |
| `backend/src/database/driver/native.js` | better-sqlite3 适配器：惰性加载 + `:memory:` 可用性探测 |
| `backend/src/database/driver/builtin.js` | node:sqlite 适配器：Statement/Database 包装、pragma、事务/嵌套、绑定归一化 |
| `backend/src/database/driver/errors.js` | 错误码归一化（`ERR_SQLITE_ERROR` + errcode → `SQLITE_*`） |
| `backend/src/database/driver/contract.js` | 接口契约断言与未实现能力的显式拒绝 |

### 新增（测试，4 个）
| 文件 | 覆盖 |
|---|---|
| `backend/test/driver-selection.test.js` | 驱动选择、非法值 fail-fast、配置校验（11 项） |
| `backend/test/driver-contract.test.js` | prepare/run/get/all、绑定、pragma、exec、迁移 1–4、关闭重开（按驱动参数化） |
| `backend/test/driver-transaction.test.js` | 提交、回滚、返回值、参数转发、嵌套 SAVEPOINT、错误保留（按驱动参数化） |
| `backend/test/driver-errors.test.js` | 错误码映射表、约束冲突、`insertCode` 冲突分支（按驱动参数化） |

### 修改（本阶段的具体改动）
| 文件 | 改动 |
|---|---|
| `backend/src/database/index.js` | 第 1 行 import 改为 `openDatabase`；`getDb()` 中 `new Database(...)` 改为 `openDatabase(config.dbPath, config.dbDriver)`。**仅 2 行。** |
| `backend/src/config/index.js` | 新增 `DB_DRIVER` 解析/校验与 `config.dbDriver` 字段 |
| `backend/package.json` | `better-sqlite3` 移入 `optionalDependencies`；新增 `test:drivers` 脚本 |
| `backend/.env.example` | 新增 `DB_DRIVER=auto` 及说明 |
| `backend/README.md` | 新增 “Database driver” 章节 |

### 明确未修改
migrations 1–4、repositories / services / routes / controllers / middleware、原有 22 个测试文件与断言、前端文件、node_modules、锁文件、生产环境配置。

> 工作区中另有大量**此前阶段遗留的未提交改动**（migrations 3/4、admin 相关代码等）。`git diff` 中看到的这些条目不属于本阶段；本阶段只做了上表所列改动。

---

## 2. 适配器实现说明

### native.js（better-sqlite3）
刻意保持“薄”：用 `createRequire` 惰性加载，构造并立即关闭一个 `:memory:` 数据库做可用性探测，从而在启动前捕获 ABI / bindings 缺失。打开真实库后直接返回**原生 Database 对象**，不包装任何方法——原生驱动已定义目标语义，包装只会引入偏差。

### builtin.js（node:sqlite）
用 `DatabaseSync` 包装出与原生一致的对象：

- **绑定归一化**：`undefined → SQL NULL`；单个数组参数展开为多个绑定（原生支持、node:sqlite 不支持）。
- **pragma**：node:sqlite 无 `pragma()`。写型（含 `=`）走 `exec`；读型补上 `PRAGMA ` 前缀后用 `prepare().all()`，`{simple:true}` 取首行首列。已修复一个实施期发现的差异：better-sqlite3 调用方传的是 `"journal_mode = WAL"`（无 `PRAGMA` 关键字）。
- **事务**：`BEGIN/COMMIT/ROLLBACK`；嵌套用带计数器的唯一 `SAVEPOINT`；异常时回滚并**原样重抛原错误**；仅当回滚自身失败时把 `rollbackError` 附加到原错误上，不替换。
- **错误**：所有驱动调用经统一 `call()` 包装，只转换 SQLite 错误，普通 JS 错误原样抛出。
- **未实现能力**（`iterate/pluck/raw/columns/bind/safeIntegers/backup` 等）显式抛错，避免静默行为差异。
- **node:sqlite 惰性加载**：在 Node 20 上导入本模块不会因缺少 `node:sqlite` 而直接崩溃，而是由可用性探测给出明确错误。

### errors.js（错误码归一化）
从 `errcode` 分解：`base = errcode & 0xFF`，`detail = errcode >>> 8`。保留原始 message，标记 `name = "SqliteError"`，附加 `errcode` / `errstr` / `cause`，让 `errorHandler.js` 的 `startsWith("SQLITE_")` 日志和 4 处业务 catch 继续有效。非 SQLite 错误不被伪造成数据库错误。

---

## 3. 驱动选择机制

`DB_DRIVER` 三值，配置层与工厂层双重校验：

| 值 | 行为 |
|---|---|
| `auto`（默认） | 先探测 better-sqlite3（仅 `:memory:`），可用则用它；否则回退 node:sqlite。启动日志记录驱动与原因。 |
| `better-sqlite3` | 只用它，不可用即启动失败，**不回退**。 |
| `node:sqlite` | 只用内置驱动，Node < 22.5 时明确报错并给出 `process.version`。 |

任一驱动都不可用时抛出包含两条失败原因的错误，绝不静默降级。生产建议显式指定，避免 `npm ci` 意外装出原生二进制后语义无声变化。

实测回退日志（干净安装、无原生二进制）：
`driver=node:sqlite (auto: native unavailable (Could not locate the bindings file. Tried: …), fell back to built-in driver)`

---

## 4. 错误码映射表

| 场景 | better-sqlite3（基线） | node:sqlite 原始 | 归一化后 code |
|---|---|---|---|
| UNIQUE | `SQLITE_CONSTRAINT_UNIQUE` | `ERR_SQLITE_ERROR`, errcode `2067` | `SQLITE_CONSTRAINT_UNIQUE` |
| NOT NULL | `SQLITE_CONSTRAINT_NOTNULL` | errcode `1299` | `SQLITE_CONSTRAINT_NOTNULL` |
| FOREIGN KEY | `SQLITE_CONSTRAINT_FOREIGNKEY` | errcode `787` | `SQLITE_CONSTRAINT_FOREIGNKEY` |
| CHECK | `SQLITE_CONSTRAINT_CHECK` | errcode `275` | `SQLITE_CONSTRAINT_CHECK` |
| PRIMARY KEY | `SQLITE_CONSTRAINT_PRIMARYKEY` | errcode `1555` | `SQLITE_CONSTRAINT_PRIMARYKEY` |
| 语法错误 / 无表 | `SQLITE_ERROR` | errcode `1` | `SQLITE_ERROR` |
| BUSY / READONLY | `SQLITE_BUSY` / `SQLITE_READONLY` | errcode `5` / `8` | 同名映射 |

> **对设计文档的一处更正**：设计稿 §3.1 写的 `6=CHECK` 有误。实测 `errcode >> 8`：`1=CHECK`、`6=PRIMARYKEY`。实施按实测值，并用测试锁定。

---

## 5. 测试结果

| 运行 | 结果 |
|---|---|
| 原有 22 文件 / 267 项，原生驱动 | **267 pass / 0 fail / 0 skip** |
| 原有 22 文件 / 267 项，node:sqlite | **267 pass / 0 fail / 0 skip** |
| 新增 4 文件 / 75 项，双驱动均可用 | **75 pass / 0 fail / 0 skip** |
| `npm test`（auto → 原生） | **342 pass / 0 fail / 0 skip** |
| `DB_DRIVER=node:sqlite npm test` | **342 pass / 0 fail / 0 skip** |
| 隔离目录干净安装（无 `.node`、无 shim），node:sqlite | **313 pass / 0 fail / 1 skip** |

干净安装中的 1 项跳过是 `driver-selection.test.js` 的“显式 better-sqlite3 可用”用例，跳过原因明确写为 “better-sqlite3 bindings are unavailable in this environment”，**不是**把失败伪装成通过。

覆盖点全部满足：嵌套事务、事务异常回滚、`undefined/null` 绑定、`lastInsertRowid`/`changes`、UNIQUE/NOT NULL/FK/CHECK 错误、migrations 1–4、数据库关闭与重新打开。

**失败项目：无。**

---

## 6. 是否仍依赖临时 Shim

**否。**

- 主仓库 `backend/node_modules/better-sqlite3/` 中未发现任何 `*shim*` 或 `*.orig` 文件；本阶段从未修改 node_modules。
- `grep` 确认业务源码中不存在 `import Database from "better-sqlite3"`；仅 `driver/native.js` 通过 `createRequire` 加载它。
- 隔离干净安装（无原生二进制）下全套测试通过，直接证明脱离临时补丁仍可运行。

LXI 测试副本里的 shim 是**另一套文件系统**（`/workspace/apps/nexora-test`），本阶段未连接、未修改、未删除。把它替换成正式适配层并恢复 node_modules，属于后续 LXI 验证步骤，需单独授权。

---

## 7. 正常 npm install 后能否运行

**能。** 已在临时隔离目录实测：

1. 只复制 `src/`、`scripts/`、`test/`、`package.json` 和最小 `.env`；
2. `npm install --ignore-scripts --offline` → 107 个包安装成功；
3. 确认 `better_sqlite3.node` **不存在**、无 shim 文件；
4. `resolveDriver("auto")` → 回退 `node:sqlite`；
5. 全套测试 313 通过 / 1 明确跳过。

补充：`npm ci --dry-run --ignore-scripts --offline` 在当前 lockfile 下也成功。**但** lockfile 根节点仍把 `better-sqlite3` 记为普通 `dependencies`（package.json 已改为 `optionalDependencies`）。按设计文档 R4，lockfile 重生成需在联网机器用官方 registry 执行并**单独授权**；本阶段未改 lockfile。在锁文件重生成前，LXI 若使用不带 `--ignore-scripts` 的 `npm ci`，原生安装脚本失败仍可能导致安装中止——部署前需确认使用 `--ignore-scripts` 或先完成锁文件更新。

---

## 8. 是否具备进入 LXI 部署验证阶段的条件

**源码层面：具备。** 双驱动测试、错误码语义、迁移、干净安装均已验证。

**实际部署：仍需等待，且需逐项授权。** 未完成的前置条件：

1. Managed Runtime 的 HTTPS 地址仍未取得（此前面板调查因用户中断而停止，本阶段未再访问面板）。
2. 需把正式 `src/database/driver/` 同步到 LXI 测试副本 `/workspace/apps/nexora-test`，并恢复其 `node_modules/better-sqlite3/lib/index.js` 为 `.orig` 内容——这是“脱离临时补丁”的 LXI 侧验收步骤。
3. 拿到地址后按顺序实测：Managed Runtime 实际启动 → DNS → HTTPS → 数据库 → 休眠唤醒；全程不发真实邮件。
4. 任何任务重启/重新启用、锁文件重生成、生产切换均需单独授权。

---

## 9. Git diff 与工作区状态

- 分支：`feature/feedback-support-system`（未切 master/main）
- HEAD：`66ab2bc`（未 commit、未 push、未合并、未改写历史）
- **未提交**：本阶段所有改动均为工作区修改，含新增文件。
- 本阶段对已跟踪文件的精确改动：
  - `backend/src/database/index.js`：import 与构造各 1 行（工作区 diff 中另有此前阶段的 migration 3/4 条目）。
  - `backend/src/config/index.js`：新增 `DB_DRIVER` 解析块 + `dbDriver` 字段（其余为此前阶段 admin 配置）。
  - `backend/package.json`：`test:drivers` 脚本 + `optionalDependencies` 段。
  - `backend/.env.example`、`backend/README.md`：新增说明段落。
- 安全检查：新增/修改文件中未发现 Resend key、`IP_SALT`、`FORM_SECRET` 等秘密；`backend/data/dev.db` mtime 仍为 2026-12-06 20:48，未被本阶段访问或修改。

---

## 待用户确认

本阶段到此为止，未自行部署。请确认是否进入下一步：同步适配层到 LXI 测试副本、恢复其 node_modules，并在取得 HTTPS 地址后进行 Managed Runtime 实测（需单独授权）。
