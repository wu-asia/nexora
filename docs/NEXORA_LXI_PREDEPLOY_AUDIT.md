# Nexora 阶段 2.5：SQLite 适配层实施审计与 LXI 部署准备

> 日期：2026-12-12（GMT+8）
> 依据：`docs/SQLITE_DRIVER_ADAPTER_IMPLEMENTATION_REPORT.md`、`docs/SQLITE_DRIVER_ADAPTER_DESIGN.md`、`docs/LXI_MANAGED_RUNTIME_STARTUP_FAILURE_DIAGNOSIS.md`、`docs/NEXORA_LXI_MIGRATION_TEST.md`
> 性质：**只读审计 + 计划**。本阶段未修改源码、未修改 lockfile、未安装依赖、未操作 LXI 面板、未启用 Managed Runtime、未修改测试副本、未改生产数据库/DNS/Cloudflare/邮件配置、未提交/推送/合并。唯一写入是本报告文档与工作日志。

---

## 0. 审计结论

| 维度 | 结论 |
|---|---|
| 适配层源码 | **可进入测试部署**。核心语义（约束错误码、事务/嵌套/回滚、绑定、pragma、返回值）覆盖完整，无静默降级、无异常吞噬。 |
| 发现的问题 | 3 项低危代码边界（见 §A.4）+ 1 项依赖同步问题（§B）+ 1 项外部阻塞（HTTPS 地址）。 |
| lockfile | **部署前必须处理或明确规避**：版本已漂移，better-sqlite3 仍为普通依赖，全部 107 个 URL 指向第三方镜像。 |
| Git 工作区 | 117 条状态中仅 10 条属于本阶段；无敏感文件进入待提交集合。 |
| 是否建议进入实际部署 | **有条件建议**：先完成 lockfile 同步（或明确采用 `npm ci --ignore-scripts`），并取得 HTTPS 地址；之后可在测试副本部署。生产部署仍需另行授权。 |

---

## A. 源码审计

### A.1 错误码归一化覆盖实际约束错误 —— ✅ 通过

- 应用中 4 处依赖 `error.code.startsWith("SQLITE_CONSTRAINT")`：
  `repositories/adminLoginCodes.js:21`、`repositories/verificationCodes.js:54`、`services/adminAuth.js:72`、`middleware/errorHandler.js:54`。
- migrations 中声明的约束类型：`PRIMARY KEY`（13）、`NOT NULL`（68）、`UNIQUE`（5）、`REFERENCES`（8）、`CHECK`（25）。
- `errors.js` 的 `CONSTRAINT_DETAILS` 覆盖：CHECK(1)、FUNCTION(2)、FOREIGNKEY(3)、NOTNULL(5)、PRIMARYKEY(6)、TRIGGER(7)、UNIQUE(8)、VTAB(9)、ROWID(10)、PINNED(11)、DATATYPE(12)。**实际使用的 5 类全部覆盖**。
- 未知 constraint detail 回退为 `SQLITE_CONSTRAINT`（仍满足 `startsWith`）；非约束错误按 base code 映射到 `SQLITE_*`，无法映射回退 `SQLITE_ERROR`。
- `toSqliteCode()` 对已带 `SQLITE_` 的错误（原生驱动或已归一化错误）原样返回，不会重复包装；对普通 JS 错误返回 `null`，`normalizeSqliteError()` 原样抛出。
- 已由 `driver-errors.test.js` 锁定：UNIQUE/NOT NULL/FK/CHECK + `insertCode()` 冲突分支在两驱动下均返回 `{ok:false, reason:"conflict"}`。

### A.2 事务、嵌套 SAVEPOINT、异常回滚 —— ✅ 通过

- `transaction(fn)` 返回包装函数，需再次调用才执行；与 better-sqlite3 的双调用语义一致。
- 顶层用 `BEGIN/COMMIT/ROLLBACK`；嵌套用计数器生成的唯一 `nexora_sp_N`，提交 `RELEASE SAVEPOINT`，失败 `ROLLBACK TO SAVEPOINT …; RELEASE SAVEPOINT …`（`node:sqlite` 的 `exec` 支持多语句，已实测）。
- `#transactionDepth` 在 `finally` 中递减，异常路径不会泄漏深度状态。
- 异常原样重抛；只有回滚自身失败时才把 `rollbackError` 附加到原错误上，不替换原错误。
- 全项目无 `transaction(async …)` 用法（已 grep 确认），不存在“事务提前提交”风险。
- 已由 `driver-transaction.test.js` 覆盖：提交、回滚、返回值、参数转发、重复调用、嵌套提交、内层回滚不影响外层、错误对象同一性。

### A.3 原生与内置驱动 API 返回值一致性 —— ✅ 通过（1 项已知差异）

| 能力 | 一致性 | 证据 |
|---|---|---|
| `run()` → `lastInsertRowid`/`changes` | 一致（均为 number） | 契约测试断言类型与值 |
| `get()` 无行 | 一致，均 `undefined` | 契约测试 |
| `all()` 空结果 | 一致，均 `[]` | 契约测试 |
| `undefined` 绑定 | 内置驱动归一化为 `NULL`，与原生一致 | 回归 bug 专项测试 |
| 单数组绑定 | 内置展开为多个参数，与原生一致 | 契约测试 |
| `pragma(simple:true)` | 一致，标量 | 契约测试 |
| `pragma()` 读型 | 一致，行数组 | 契约测试 |
| **`pragma()` 写型** | **差异**：内置返回 `[]`，原生返回行 | 设计文档 R5 已记录；应用全部忽略写 pragma 返回值，非阻塞 |
| `exec()` / `close()` | 一致，均 `undefined` | 冒烟测试 |

### A.4 自动/显式选择的失败行为 —— ✅ 通过

- `auto`：先用 `:memory:` 探测原生（成功即关闭），失败再检查 `node:sqlite`；两者都失败抛含两条原因的错误。回退时 `console.log` 输出驱动名与原因。
- `better-sqlite3` 显式：不可用直接抛错，**不回退**。
- `node:sqlite` 显式：不可用直接抛错并附 `process.version` 与版本要求，**不回退**。
- 非法 `DB_DRIVER`：配置层与工厂层双重校验，启动期 fail-fast。

### A.5 异常吞噬 / 静默降级 / 连接泄漏

**未发现有害的静默降级或异常吞噬。** 刻意捕获的位置均有明确用途：

- `native.js` / `builtin.js` 的加载失败捕获 → 供 `auto` 决策，显式模式会抛出。
- `call()` → 只转换 SQLite 错误并重新抛出。
- `isDbUp()` 的 `catch { return false }`（`database/index.js`，前序代码）→ 健康检查契约，非适配层。

**发现 3 项低危边界（不阻塞测试部署，建议后续修复）：**

| 编号 | 问题 | 影响 | 建议 |
|---|---|---|---|
| A-1 | `new DatabaseSync(dbPath)`（`builtin.js:161`）未经过 `call()`，打开数据库失败时抛出的是原始 `ERR_SQLITE_ERROR` / `ERR_INVALID_ARG_VALUE`，与原生 `SqliteError(SQLITE_CANTOPEN)` 形态不同 | 启动期失败会被 `src/index.js` 的 try/catch 打印，功能不受影响；但错误码语义不完全一致 | 用 `call()` 包裹构造调用 |
| A-2 | `openNativeDatabase` / `openBuiltinDatabase` 中若 `assertDatabaseContract` 抛错，已创建的连接未关闭 | 仅在安装了不兼容驱动版本时触发；进程通常随即退出 | 断言失败前先 `db.close()` |
| A-3 | 回滚失败时 `error.rollbackError = …` 被内层 `try{}catch{}` 吞掉（冻结错误对象场景） | 仅丢失一条附加诊断信息，原错误仍抛出 | 改为 `Object.defineProperty` 或记录日志 |

> 补充限制：`pragma()` 写型返回值差异（R5）与“不支持 async 事务函数”应在 README 明示；当前应用均不依赖。

---

## B. 依赖与 lockfile 审计

### B.1 package.json vs package-lock.json 实际差异

| 项 | package.json | package-lock.json | 判定 |
|---|---|---|---|
| 包名 | `nexora-api` | `nexora-api` | 一致 |
| 版本 | `2.0.0` | `1.0.0`（lockfile 顶层与 `packages[""]` 均是） | **漂移** |
| better-sqlite3 位置 | `optionalDependencies` | `dependencies`（`packages[""]`） | **不同步** |
| better-sqlite3 optional 标记 | 是 | `optional: undefined`；整个 lockfile 无任何 `optional:true` 条目 | **不同步** |
| `hasInstallScript` | — | `true`（`prebuild-install || node-gyp rebuild`） | 关键风险 |
| 解析源 | — | 107 条 `https://registry.npmmirror.com/...` | 第三方镜像 |

### B.2 better-sqlite3 仍为普通依赖的影响

1. `npm ci` 以 lockfile 为依赖树真源，会把 better-sqlite3 当作**必需**依赖安装。上一阶段隔离实测 `npm ci --dry-run --ignore-scripts --offline` 成功并列出 `add better-sqlite3`——说明同步检查未报错，但**并没有把它当可选包**。
2. 若 LXI 直接执行 `npm ci`（不带 `--ignore-scripts`），其 `install` 脚本会尝试 `prebuild-install || node-gyp rebuild`；LXI 缺 C++ 工具链且 ABI 137 无预编译包 → 安装失败会**中止整个安装**（因为 lockfile 认为它是必需的）。这正是 `docs/NEXORA_LXI_MIGRATION_TEST.md` 中“完整 npm ci 失败、原子回滚 node_modules ABSENT”的根因。
3. `package.json` 改成 optional 但 lockfile 未同步时，optional 的容错语义**不会生效**。必须在 lockfile 中同时体现 `optionalDependencies` 与 `optional: true`。

### B.3 三种安装方式差异

| 命令 | 行为 | LXI 上的结果 |
|---|---|---|
| `npm ci` | 严格按 lockfile 重装，执行生命周期脚本 | **失败**：原生编译中止安装 |
| `npm ci --ignore-scripts` | 同上但跳过脚本 | **成功**（既有实测：107 个纯 JS 包）；无 `.node`，由 `auto` 回退 node:sqlite |
| `npm install` | 按 package.json 安装并**重写 lockfile**；optional 依赖失败可容忍 | lockfile 同步后可用；同步前会重写 lockfile，且可能继续从 npmmirror 取包 |

### B.4 lockfile 同步方案（本次不执行）

在**联网且有授权的机器**上执行：

```bash
cd /path/to/nexora/backend
npm install --package-lock-only --ignore-scripts \
  --registry=https://registry.npmjs.org/ --no-audit --no-fund
```

随后核对（应看到版本 2.0.0、optionalDependencies 含 better-sqlite3、better-sqlite3 条目 `optional:true`、resolved 为官方 registry）：

```bash
node -e 'const l=require("./package-lock.json"); const r=l.packages[""]; const b=l.packages["node_modules/better-sqlite3"]; console.log(JSON.stringify({rootVersion:r.version, opt:r.optionalDependencies, betterOptional:b.optional, resolved:b.resolved},null,2))'
```

再用只读方式验证一致性：

```bash
npm ci --dry-run --ignore-scripts --registry=https://registry.npmjs.org/
```

**不推荐手工编辑 lockfile**：integrity 与依赖树元数据需要 npm 重新计算，手工改 `dependencies`→`optionalDependencies` 会遗漏包条目的 `optional` 标记。

> 若暂不授权联网重生成：LXI 部署必须固定使用 `npm ci --ignore-scripts`，并把 lockfile 漂移记为已知风险。

---

## C. Git 工作区审计（117 条视角）

> `git status --short` 为 **117** 条（目录折叠）；`--untracked-files=all` 展开后为 **151** 条。两者是同一工作区的不同展示粒度。分支 `feature/feedback-support-system`，HEAD `66ab2bc`，未提交/推送。

| 分类 | 条目数（117 视角） | 明细 |
|---|---|---|
| **本次新增适配层文件** | 5 条（展开为 10 文件） | `?? backend/src/database/driver/`（含 5 个 js）、`?? backend/test/driver-{contract,errors,selection,transaction}.test.js`；报告 `docs/SQLITE_DRIVER_ADAPTER_IMPLEMENTATION_REPORT.md` 折叠在 `?? docs/` 中 |
| **本次修改文件** | 5 条 | `AM backend/.env.example`、`RM server/README.md -> backend/README.md`、`RM server/package.json -> backend/package.json`、`AM backend/src/config/index.js`、`AM backend/src/database/index.js` |
| **前序阶段遗留** | 约 107 条 | P0–P3 业务源码/测试、migrations 003/004、admin 服务与页面、前端改动、`server/` 重命名与删除、`deploy/` 与 `docs/` 折叠目录（其中 7 份历史报告）、`backend/package-lock.json`、`vitest.config.ts` 等 |
| **临时文件 / 测试产物** | 0 条进入状态 | `backend/data/dev.db`、`backend/.env` 均被 `.gitignore` 忽略；上一阶段临时目录均在系统 temp，未落在仓库内 |
| **不应提交的敏感文件** | 0 条进入状态；1 个忽略文件需持续保护 | `backend/.env`（含真实配置，已被 `backend/.gitignore:2` 与根 `.gitignore:41` 忽略）。`backend/.env.example` 与 `deploy/env.production.example` 仅含占位符，扫描未发现真实密钥 |

**注意**：本阶段修改的 5 个已跟踪文件中，`git diff` 同时包含前序阶段的未提交改动（如 migrations 3/4 注册、admin 配置项）。提交时必须逐 hunk 确认，不可整文件 `git add` 当作“仅适配层提交”。

未删除、未覆盖、未暂存任何现有修改。

---

## D. LXI 测试部署计划（仅计划，不执行）

> 前提：用户逐项授权；测试范围仅 `/workspace/apps/nexora-test`，数据库 `/workspace/apps/nexora-data/nexora.db`。不触碰生产站点、DNS、Cloudflare、Resend 真实发信。

### D.1 同步正式适配层到 nexora-test

1. 用 `scp`/`sftp`（SSH 私钥 `lxi_workbuddy_ed25519`，端口 2222）把主仓库以下文件传到 `/workspace/apps/nexora-test`：
   - `backend/src/database/driver/` 全部 5 个 js；
   - `backend/src/database/index.js`、`backend/src/config/index.js`、`backend/package.json`、`backend/.env.example`；
   - 4 个 `backend/test/driver-*.test.js`（如需在 LXI 跑专项测试）。
2. 同步前先备份测试副本对应文件（`.bak` 后缀，留在测试副本内）。
3. 用 `sha256sum` 对比本地与远端，确认逐文件一致。

### D.2 确保不再依赖旧 node_modules Shim

1. 把 `/workspace/apps/nexora-test/node_modules/better-sqlite3/lib/index.js.orig` 复制回 `lib/index.js`（恢复原生分发入口）。`index.js.orig` / `database.js.orig` **保留不删除**。
2. 验证：
   ```bash
   cd /workspace/apps/nexora-test
   node -e 'const D=require("better-sqlite3"); console.log(D.name)'
   ```
   应得到原生 `Database`（而非 `ShimDatabase`）。
3. 因原生 `.node` 缺失，此时 `npm start` 应失败——这正是要证明的：应用不再靠改包运行，而靠源码适配层。设置 `DB_DRIVER=node:sqlite` 后应能启动。
4. 若旧 shim 文件仍在但入口已恢复，必须确认没有任何代码路径再引用 `node-sqlite-shim`。

### D.3 安全处理 better-sqlite3 可选依赖

- **lockfile 同步前**：固定使用 `npm ci --ignore-scripts`（既有实测通过），不要执行完整 `npm ci`。
- **lockfile 同步后**：可用 `npm install --omit=dev --ignore-scripts`，或仍用 `npm ci --ignore-scripts` 保持一致。
- 无论哪种，都显式设置 `DB_DRIVER=node:sqlite`，使原生包是否可加载不影响启动结果。
- 不删除 `node_modules/better-sqlite3` 包本身（删了会让 `auto` 探测路径变化，不利于对照）。

### D.4 指定 DB_DRIVER

在测试副本 `.env` 增加：

```
DB_DRIVER=node:sqlite
DB_PATH=/workspace/apps/nexora-data/nexora.db
```

注意：既有报告指出测试副本 `.env` 中的 `ADMIN_OWNER_EMAIL` / `ADMIN_TOKEN_ENABLED` 会干扰测试 mock；跑测试时需临时移开 `.env`，跑完恢复。**新增 DB_DRIVER 后也要确认该流程仍有效**（测试会以默认 `auto` 运行，LXI 上原生不可用仍会回退内置）。

### D.5 验证 migrations 1–4

1. 启动前记录 `DB_PATH` 指向的库文件校验和与 `PRAGMA user_version`。
2. 启动后调用 `/health` 或 `npm run db:check`，断言：
   - `user_version = 4`
   - `integrity_check = ok`
   - `foreign_key_check` 为空
   - 11 张预期表全部存在
3. 重启一次，确认 `user_version` 仍为 4 且迁移日志不再出现（幂等）。
4. 如使用已有数据库快照，不要删除或覆盖；先在独立副本上验证。

### D.6 验证持久化与休眠唤醒

1. 通过应用写入一条可识别的测试记录（仅测试库），记录时间。
2. 让 Managed Runtime 自然休眠（不使用任何人为保活/定时 ping）。
3. 用面板提供的 HTTPS 地址触发一次请求唤醒，再查该记录是否仍在。
4. 同时检查 WAL 文件（`-wal` / `-shm`）是否存在且未损坏。
5. **不得**为测试而重启任务、重装依赖或改 LXI 计划配置——这些需单独授权。

### D.7 验证 HTTPS 与 health API

1. 从用户/LXI Support 取得面板分配的 HTTPS 地址（当前唯一外部阻塞）。
2. `curl -i <HTTPS>/health`：期望 200 且 JSON 内含 DB 正常状态；DB 故障时 503。
3. 验证 TLS 证书链与域名匹配，不使用 `NODE_TLS_REJECT_UNAUTHORIZED=0`。
4. 验证诊断端点（`/_diag/runtime|dns|https|db`）在无 token 时 404、有 token 时按既有契约返回；token 不打印、不进 Git。
5. 若面板未分配地址：整理证据（Name/Type/Status/Startup command/Recent output 的时间戳）向 LXI Support 索取 Website URL、运行时域名与日志时间戳，不猜域名。

### D.8 验证 Resend 连接但不发真实邮件

1. **只做只读网络层检查**：从 Managed Runtime 内解析并连接 `api.resend.com:443`，完成 TLS 握手。
2. 使用受限 key 访问只读端点 `GET /domains`：既有实测返回 401，这是**受限 key 的权限限制，不是连接失败**；据此判断网络/TLS 可达即可。
3. **严禁**：`POST /emails`、调用任何会触发 `mailer.js` 的 API、使用测试邮箱收信、打印或记录 API key。
4. 记录“连接可达 / 未发送邮件”两项结论，避免把 401 误判为配置错误。

---

## E. 风险与回滚方案

| 风险 | 等级 | 缓解 / 回滚 |
|---|---|---|
| lockfile 未同步导致 LXI 完整 `npm ci` 失败 | 高 | 部署前同步（§B.4），或固定 `npm ci --ignore-scripts`；回滚=恢复原 lockfile 副本 |
| 恢复 node_modules 入口后误以原生驱动启动 | 中 | 显式 `DB_DRIVER=node:sqlite`；启动日志核对 `driver=node:sqlite` |
| 迁移在共享 DB 快照上产生写入 | 中 | 仅用测试库；操作前复制 `/workspace/apps/nexora-data/nexora.db` 作回滚点 |
| HTTPS 地址未分配 | 高（阻塞） | 向 LXI Support 索取；不猜域名，不做生产切换 |
| 休眠唤醒期间请求失败 | 中 | 记录失败时间窗，不启用任何保活机制；等待自然唤醒 |
| Resend 验证误发真实邮件 | 高 | 只做 GET/握手；禁止 POST /emails 与触发 mailer 的端点 |
| 适配层在 LXI Node 24 上出现 Node 22 未覆盖的行为差异 | 中 | 先跑 267+75 测试（逐文件顺序）；失败则保留源码回退到旧 shim 入口，并报告差异 |

**回滚顺序**：先停止测试过程（不改面板配置）→ 恢复测试副本文件从 `.bak` → 恢复 `node_modules/better-sqlite3/lib/index.js` 从 `.orig` → 恢复 `.env` → 如需恢复数据库，用操作前复制的快照覆盖测试库 → 确认主仓库未受影响。

---

## F. 必须修复 / 必须明确的项目

1. **lockfile 漂移（部署前）**：同步 lockfile，或书面确认 LXI 全程使用 `npm ci --ignore-scripts`。这是唯一影响安装成败的源码外问题。
2. **取得 HTTPS 地址（部署前）**：Managed Runtime 的启动、DNS、HTTPS、休眠唤醒测试都依赖它。
3. **确认测试副本 `.env` 处理流程**：新增 `DB_DRIVER` 后，临时移开 `.env` 跑测试的既有做法仍需有效。
4. 低危代码边界 A-1/A-2/A-3 可排在测试部署之后修复，不阻塞。

---

## G. 是否建议进入实际部署阶段

**有条件建议：可以进入 LXI 测试副本部署准备，但不建议立即执行部署。**

放行条件（全部满足后再动手）：

1. 用户明确授权“开始 LXI 测试部署”，并逐项确认 D.1–D.8 的操作范围；
2. lockfile 已同步，或明确采用 `npm ci --ignore-scripts` 作为部署方式；
3. 已取得 LXI 面板分配的 HTTPS 地址（或已向 Support 提出索取并接受等待）；
4. 确认不会触发真实邮件发送、不会触碰生产站点与数据库、不启用任何保活机制。

主仓库仍保持 HEAD `66ab2bc`、未提交/推送；本阶段审计未修改任何源码或依赖文件。等待确认。
