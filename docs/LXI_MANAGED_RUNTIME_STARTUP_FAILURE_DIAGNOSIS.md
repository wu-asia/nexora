# Nexora LXI 测试副本 — Managed Runtime 启动失败只读诊断报告

> 日期：2026-12-11（GMT+8）
> 性质：**只读诊断**。未修改任何文件、未安装依赖、未启动/重新启用 Managed Runtime、未访问 LXI 面板、未读取浏览器凭据或 Cookie、未提交/推送、未发真实邮件。
> 访问方式：SSH 私钥（`BatchMode=yes`）到 `panel.lxi.be:2222`，仅执行 `ls/cat/sed/grep/diff/stat/find/node -e(只读解析)/node --input-type=module -e(只读解析)/git rev-parse`。
> 项目目录：`/workspace/apps/nexora-test`；数据库：`/workspace/apps/nexora-data/nexora.db`。
>
> 说明：本报告中的「已证实」均来自本次 SSH 只读命令的实际输出；「推测」明确标注，未证实前不作为结论。

---

## 0. 结论摘要（先给答案）

| 问题 | 结论 |
|---|---|
| **故障根因（已证实）** | Managed Runtime 输出的 `Could not locate the bindings file` 是 **better-sqlite3 原生驱动**的报错。但当前测试副本中 shim **存在且有效**：`require('better-sqlite3')` 与 ESM `import Database from 'better-sqlite3'` 均解析到 `lib/index.js`，且实测 `driver=node:sqlite (shim)`、`name=ShimDatabase`。因此 **Recent output 中的那条日志不是 shim 生效后产生的**。 |
| **Shim 当前状态** | ✅ 存在、完整、有效。11 个关键文件齐全；`index.js` 为分发入口，`index.js.orig` / `database.js.orig` 备份保留，原生实现与备份逐字节一致（`diff`: IDENTICAL）。 |
| **为什么 Managed Runtime 会加载原生 bindings** | **尚未证实的推测**：该 output record 是 shim 制作**之前**的历史记录（shim 文件 mtime 为 14:36/14:48），对应的是原始 `index.js`（`module.exports = require('./database')`）在启动时直接加载原生驱动并失败；或者 Managed Runtime 使用了与当前 SSH 可见文件系统不同的快照/工作目录。本次只读检查**无法读取 systemd 服务日志或面板 Recent output 的时间戳**，不能断言是哪一种。 |
| **267/267 测试是否依赖临时修改** | **是（已证实）**。测试通过依赖测试副本 `node_modules/better-sqlite3/` 内手工制作的 shim；主仓库源码只有 `import Database from "better-sqlite3"`，无任何 `node:sqlite` 或 shim 引用。shim 不进 Git（测试副本根本不是 Git 仓库）。 |

---

## A. Shim 是否仍然存在 —— ✅ 存在且完整（已证实）

`node_modules/better-sqlite3/` 目录列表（本次实读）：

| 文件 | 大小 | mtime (UTC) | 判定 |
|---|---|---|---|
| `lib/index.js` | 766 B | 2026-12-11 **14:36:40** | ✅ 分发入口（shim），22 行 |
| `lib/node-sqlite-shim.js` | 3537 B | 2026-12-11 **14:48:38** | ✅ node:sqlite 兼容实现，110 行 |
| `lib/index.js.orig` | 110 B | 2026-12-11 14:18 | ✅ 原始入口备份（3 行：`module.exports = require('./database')` + SqliteError） |
| `lib/database.js.orig` | 4116 B | 2026-12-11 14:18 | ✅ 原生实现备份，90 行 |
| `lib/database.js` | 4116 B | 2026-12-11 14:18 | 原生实现本体，`diff database.js database.js.orig` → **IDENTICAL**（未被改动） |
| `lib/sqlite-error.js` / `lib/util.js` / `lib/methods/` | — | 14:18 | 原生包文件，未改动 |

- `node_modules/better-sqlite3/package.json`：`"main": "lib/index.js"`，**无 `exports` 字段**（因此入口就是 `lib/index.js`）；脚本段含 better-sqlite3 自带的 `"install": "prebuild-install || node-gyp rebuild --release"`（这是包自身声明，**本次未执行**，Managed Runtime 是否执行过未知）。
- 当前 `lib/index.js` 内容要点（实读）：优先 `require("./database")` 并 `new NativeDatabase(":memory:")` 探测；探测失败则 `require("./node-sqlite-shim")`；导出 `SqliteError` 与 `__driver` 标记。
- **判断**：当前文件**仍然是 shim**，没有被 npm 安装恢复成原生版本。

## B. 模块解析路径 —— ✅ 指向 shim（已证实）

在 `/workspace/apps/nexora-test` 下用 Node v24.22.3 执行：

| 命令（只读） | 结果 |
|---|---|
| `node -e 'console.log(require.resolve("better-sqlite3"))'` | `/workspace/apps/nexora-test/node_modules/better-sqlite3/lib/index.js` |
| `node -e 'console.log(require.resolve("better-sqlite3/package.json"))'` | `.../node_modules/better-sqlite3/package.json` |
| **CJS 实际加载探针** `node -e 'const D=require("better-sqlite3"); console.log(D.__driver, D.name)'` | **`driver=node:sqlite (shim)` / `name=ShimDatabase`** |
| **ESM 实际加载探针（与应用 import 路径一致）** `node --input-type=module -e 'import D from "better-sqlite3"; …'` | **`driver=node:sqlite (shim)` / `name=ShimDatabase`** |

- 探针只触发模块的 `require`/`import` 与 `__driver` 读取，**未构造数据库对象、未连接 `nexora.db`、未产生任何写入**（原生探测使用 `:memory:`，且已被 catch 捕获）。
- 结论：入口**不会**继续加载原生 bindings —— 它会尝试原生（失败被捕获），随后落到 shim。**在当前 SSH 可见文件系统里，加载原生 bindings 的路径已被有效拦截。**

## C. 启动流程（已证实）

- `package.json`：`"type": "module"`；`"start": "node src/index.js"`。无 `prestart`/`postinstall`/`prepare` 等生命周期脚本（应用侧）。
- `src/index.js`：`import { getDb } from "./database/index.js"`，在 `try { getDb() } catch { console.error('[nexora-api] startup failed: …'); process.exit(1) }` 中**先开库再监听**——这正是 Recent output 里 `[nexora-api] startup failed:` 前缀的来源，行为与代码一致。
- `src/database/index.js`：`import Database from "better-sqlite3"`（唯一入口，第 1 行），第 75 行 `db = new Database(config.dbPath)`。全项目 `src/` + `scripts/` 内：
  - **只有这一处**引用 `better-sqlite3`；
  - **没有任何** `node:sqlite` / `node-sqlite-shim` 的直接引用；
  - **没有任何**绕过 shim 直接 `require('better-sqlite3/lib/database')` 的调用。
- 全 `/workspace` 下 `better-sqlite3/package.json` 只有测试副本这一份，不存在第二份被优先解析的副本。
- 应用根目录下无 `.npmrc` / `Procfile` / `*.service` / `*.toml` / `*.yaml` 等启动前配置；`npm config get registry` = `https://registry.npmjs.org/`。
- `.env` 中 `DB_PATH=/workspace/apps/nexora-data/nexora.db`（持久路径，未在 public_html 内）。

## D. 与既有测试报告对比（已证实）

- `docs/NEXORA_LXI_MIGRATION_TEST.md` §A.1–A.4：方案 A 的所有改动都在测试副本 `node_modules/better-sqlite3/`；业务源码、4 个迁移、22 个测试文件零改动；267/267 通过；`npm start` 在 **SSH Shell 手工启动**下成功，`driver=node:sqlite (shim)`。
- 本次实测与报告一致：shim 文件齐全、驱动探针为 shim、`index.js.orig`/`database.js.orig` 保留、测试副本**不是 Git 仓库**（`git rev-parse` → `fatal: not a git repository`）。
- 主仓库 `backend/` 中 `better-sqlite3` 仅出现于 `package.json`、`package-lock.json`、`src/database/index.js`，**无任何 shim/node:sqlite 代码**。
- 因此：**此前 267 项测试通过确实依赖测试副本 `node_modules` 内的临时 shim**；一旦 `node_modules` 被重装/覆盖，测试与应用都会退回原生驱动并失败。

---

## 1. 故障根因

### 已证实的事实
1. Recent output 的报错文本 `Could not locate the bindings file` + 一长串 `better_sqlite3.node` 候选路径，是 **better-sqlite3 原生驱动 `bindings` 模块**的典型错误，不是 shim 的错误（shim 基于 `node:sqlite`，不查找 `.node` 文件）。
2. 当前测试副本的 shim **存在且有效**，CJS 与 ESM 两条加载路径实测均为 `driver=node:sqlite (shim)`。
3. 应用启动链是 `src/index.js` → `getDb()` → `new Database(config.dbPath)` → `import Database from "better-sqlite3"`，报错前缀 `[nexora-api] startup failed:` 与该 try/catch 完全吻合。
4. shim 文件 mtime（14:36:40 / 14:48:38）晚于原生包文件（14:18），且当前 shim 仍在。
5. 全项目只有 `src/database/index.js` 一处导入 better-sqlite3，无旁路调用。

### 尚未证实的推测（明确标注）
- **推测 1（最可能）**：你提供的 output record 是 **shim 制作之前**产生的历史日志。当时 `lib/index.js` 仍为 `index.js.orig`（`module.exports = require('./database')`），`new Database()` 直接走原生驱动 → 找不到 `.node` → `getDb()` 抛错 → `process.exit(1)` → systemd `status=1/FAILURE`。shim 在 14:36/14:48 才写入，那条日志未随之刷新。
- **推测 2**：Managed Runtime 在**不同的文件系统视图/工作目录/快照**中运行，看到的 `node_modules` 仍是原生版本，与 SSH Shell 所见不同。本次 SSH 无法读取面板 Recent output 的时间戳或 systemd 单元定义（`systemctl --user` 无可见单元），不能证实或排除。
- **推测 3**：Managed Runtime 启动前执行了 `npm install`/`npm ci`（better-sqlite3 的 `install` 脚本 = `prebuild-install || node-gyp rebuild`），覆盖了 shim。但当前 `index.js` 仍是 shim（mtime 14:36），且应用 `start` 脚本不含安装步骤，**本次没有发现任何自动安装配置**，故此推测证据较弱。

> 关键判别点：**只要能拿到那条 output 的时间戳，或确认 shim 写入后 Managed Runtime 是否再次启动过**，即可在「历史日志」与「运行时快照/覆盖」之间定性。本次任务不访问面板，故未取。

## 2. Shim 当前是否存在、是否有效

- **存在**：是（`lib/index.js` + `lib/node-sqlite-shim.js` + 两个 `.orig` 备份齐全）。
- **有效**：是。CJS `require` 与 ESM `import` 均解析到 `lib/index.js` 并实测 `driver=node:sqlite (shim)`；原生探测的异常被 `try/catch` 捕获，不会向上传播。
- **范围**：仅存在于 LXI 测试副本 `node_modules/`，不进 Git、不在主仓库。

## 3. Managed Runtime 为什么会加载原生 bindings

- **不是当前 shim 的行为**：当前 shim 会捕获原生失败并回退，不会把 `Could not locate the bindings file` 抛到 `[nexora-api] startup failed:`。
- **合理解释**：那条日志对应的运行时刻，加载的是**原生入口**（`index.js.orig` 的内容）或**另一份未打 shim 的 `node_modules`**。也就是说，日志与当前文件系统状态**不同步**。
- 已排除：应用源码旁路调用、重复安装的第二份 better-sqlite3、应用侧自动安装脚本（本次检查范围内均未发现）。

## 4. 推荐的长期修复方向（本次不执行）

按可持续程度排序：

1. **把驱动选择上移到业务源码（推荐）**：在 `src/database/index.js` 用统一的工厂函数按环境选择驱动——生产/本地用 `better-sqlite3`，检测到原生不可用（或显式 `DB_DRIVER=node:sqlite`）时用 `node:sqlite`。这样 shim 不再是 `node_modules` 里的手工补丁，而是可审查、可测试、可提交的代码。
2. **提供受支持的原生二进制**：为 Node 24 / linux-x64 / ABI 137 提供可信来源的 `better_sqlite3.node`（需官方或可信构建产物），保留原驱动；但这依赖 LXI 是否允许放置原生模块，且仍需处理 lockfile 镜像来源问题。
3. **脱离 LXI Managed Runtime**：改用可控制依赖与进程的部署形态（如已有 P4/InstaBox 方案），避免面板 `npm install` 覆盖与休眠/快照不确定性。
4. **短期验证手段（不属本次修复）**：在拿到 HTTPS 地址后，先确认 shim 写入后 Managed Runtime 是否真的重启过；但注意——**不得为了"修"而重启任务或重装依赖**，需单独授权。

## 5. 如果要修复：需改哪些源文件、如何避免影响主仓库

- **需修改的源文件（仅建议，本次未改）**：
  - `backend/src/database/index.js`：把 `import Database from "better-sqlite3"` 改为驱动工厂入口；新增一个驱动模块（例如 `backend/src/database/driver.js`）封装 `better-sqlite3` 与 `node:sqlite` 的 API 差异（`undefined→null`、`pragma`、`transaction` 等，方案 A 的 shim 逻辑可复用为参考）。
  - `backend/package.json` / `package-lock.json`：如采用双驱动，把 `node:sqlite` 作为内置能力（无需新增依赖）；若继续用 better-sqlite3，需在联网机器用官方 registry 重生成 lockfile（当前 `resolved` 指向第三方镜像）。
  - 相应新增/调整 `backend/test/` 中的驱动相关测试（现有 267 项不降低标准）。
- **避免影响主仓库的做法**：
  - 遵循现有硬约束：仅在分支 `feature/feedback-support-system` 上操作；不切 master/main、不新建/删除/合并分支、不改写已推送历史。
  - 任何真实部署动作（重启/重新启用 Managed Runtime、写 VPS、切换 Cloudflare、覆盖生产库）与 commit/push 解耦，逐项单独授权。
  - 先把改动放在独立提交或补丁中，确认测试全绿后再决定是否合并；本轮**不提交、不推送**。
  - 密钥（Resend key / `IP_SALT` / `FORM_SECRET`）不进 Git、不进日志。

---

## 完成标准自检

- [x] A：Shim 存在性、`.orig` 备份、入口文件解析全部只读检查完毕
- [x] B：`require.resolve` 与 CJS/ESM 实际驱动探针完成（无 DB 写入）
- [x] C：start 脚本、import 链、旁路调用、自动安装配置检查完毕
- [x] D：与 `docs/NEXORA_LXI_MIGRATION_TEST.md` 对比完成
- [x] 根因区分「已证实」与「未证实推测」
- [x] 未修改文件、未安装依赖、未启动/启用任务、未访问面板、未读取浏览器凭据/Cookie、未发真实邮件、未提交/推送
