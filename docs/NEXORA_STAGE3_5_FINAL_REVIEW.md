# Nexora 阶段 3.5：部署前最后一次依赖核查与报告修正

> 日期：2026-12-12（GMT+8）
> 依据：`docs/NEXORA_STAGE3_DEPENDENCY_VERIFICATION.md`、`docs/NEXORA_LXI_PREDEPLOY_AUDIT.md`
> 性质：**只读审查**。未修改 `package.json`、`package-lock.json`、业务源码或测试；未访问 LXI 面板/SSH/浏览器凭据；未部署、未启动服务、未发邮件；未改 Cloudflare/DNS/生产数据库/生产配置；未添加保活机制；未提交/推送/合并/清理任何文件。
> 唯一写入：本报告。

---

## 0. 结论摘要

| 关注点 | 结论 |
|---|---|
| 依赖结构 | ✅ 一致：package.json 与 lockfile 根节点均为 2.0.0，3 个必需依赖 + 1 个 optional（better-sqlite3） |
| 镜像 URL | 107/107 条 `resolved` 均指向 `registry.npmmirror.com`，**官方源 0 条** |
| 官方源可达性 | ✅ HTTP 200；四个直接依赖在官方源的最高满足版本与当前 lockfile **完全一致（0 漂移）** |
| 镜像 URL 推荐 | **方案 1：保留当前 lockfile**（理由见 §2.4）；方案 2 作为部署成功后的可选加固，需单独授权 |
| 测试统计 | ✅ 自洽：327 = 326 pass + 1 skip + 0 fail；减少的 28 项精确等于三个条件注册文件的 better-sqlite3 分支（14+9+5） |
| 是否存在未执行却算通过 | **不存在**。28 项未注册、1 项显式 SKIP、326 项真实执行并通过 |
| 代码/依赖一致性 | ✅ 无新增依赖、无遗漏测试；发现 1 项部署相关待决（lockfile 未纳入 Git） |
| Git | 分支 `feature/feedback-support-system`，HEAD `66ab2bc`，118（折叠）/154（展开）条，stash 0，未提交/推送/合并/清理 |
| 是否具备进入 LXI 测试部署 | ⚠️ **技术条件基本具备，但仍不建议立即执行**；4 项阻塞未决（§6） |

---

## 1. 依赖审查结果（A）

### 1.1 package.json

| 字段 | 值 |
|---|---|
| name / version | `nexora-api` / **2.0.0** |
| dependencies | `cors ^2.8.5`、`dotenv ^16.4.7`、`express ^4.21.2` |
| optionalDependencies | `better-sqlite3 ^11.10.0` |
| devDependencies | 无 |
| engines | `node >= 20` |
| scripts | `start`、`dev`、`test`（`node --test test/*.test.js`）、`test:drivers`（`test/driver-*.test.js`）、`db:init`、`db:check` |

### 1.2 package-lock.json

| 字段 | 值 |
|---|---|
| lockfileVersion | 3 |
| 顶层 / `packages[""]` 版本 | **2.0.0 / 2.0.0**（与 package.json 一致） |
| `packages[""].dependencies` | cors / dotenv / express（不含 better-sqlite3） |
| `packages[""].optionalDependencies` | better-sqlite3 ^11.10.0 |
| 包条目总数 | 108（含根条目） |
| `optional: true` 条目 | 36（全部属于 better-sqlite3 构建链） |
| Git 跟踪状态 | **untracked（`??`）** |

### 1.3 镜像 URL 统计（107 条，包 + 版本）

**107 条 `resolved` 全部为 `https://registry.npmmirror.com/...`，官方源 0 条，无缺省 resolved。**

关键包（顶层与传递依赖，版本为 lockfile 实际锁定值）：

| 包 | lockfile 版本 | 范围 | optional |
|---|---|---|---|
| express | 4.22.3 | ^4.21.2 | 否 |
| cors | 2.8.6 | ^2.8.5 | 否 |
| dotenv | 16.6.1 | ^16.4.7 | 否 |
| better-sqlite3 | 11.10.0 | ^11.10.0 | **是** |

36 个 optional 条目完整清单（按 lockfile 顺序）：`base64-js、better-sqlite3、bindings、bl、buffer、chownr、decompress-response、deep-extend、detect-libc、end-of-stream、expand-template、file-uri-to-path、fs-constants、github-from-package、ieee754、ini、mimic-response、minimist、mkdirp-classic、napi-build-utils、node-abi、once、prebuild-install、pump、rc、readable-stream、semver、simple-concat、simple-get、string_decoder、strip-json-comments、tar-fs、tar-stream、tunnel-agent、util-deprecate、wrappy`。

**未污染必需依赖**：`express / cors / dotenv / accepts / body-parser` 均 `optional: false`。

### 1.4 官方 registry 可达性（只读探测，未修改 lockfile）

- `curl https://registry.npmjs.org/express` → **HTTP 200**（5.2s）
- 官方源在各自 semver 范围内的最高稳定版本：

| 包 | 官方源最高满足版本 | lockfile 当前 | 差异 |
|---|---|---|---|
| express | 4.22.3 | 4.22.3 | **无** |
| cors | 2.8.6 | 2.8.6 | **无** |
| dotenv | 16.6.1 | 16.6.1 | **无** |
| better-sqlite3 | 11.10.0 | 11.10.0 | **无** |

> `dist-tags.latest` 分别为 express 5.3.0、dotenv 18.0.10、better-sqlite3 13.2.0，但均超出 `package.json` 的 semver 范围，重建时不会被采用。

---

## 2. 镜像 URL 处理建议（A.5 / A.6）

### 2.1 方案 1：保留当前 lockfile（107 条 npmmirror）

**优点**
- 版本与 integrity 已被 **355 项双驱动测试**验证，零变更风险
- LXI 上已有**实测证据**：阶段 2 在 LXI 执行 `npm ci --ignore-scripts` 成功安装 107 个包，说明 LXI → npmmirror 可达
- 立即可以进入部署，无需额外联网授权与重验证

**缺点**
- 依赖第三方镜像的可用性与供应链；镜像若限流/变更/下线，安装会失败
- 跨境访问（LXI 在欧洲）延迟可能高于官方源

**适用条件**：接受镜像依赖，且 LXI 安装阶段可复现既有成功结果。

### 2.2 方案 2：使用官方 npm registry 重建 lockfile

**执行方式（需授权，本阶段未执行）**
```bash
cd backend
cp package-lock.json <备份路径>.json
rm package-lock.json
npm install --package-lock-only --ignore-scripts \
  --registry=https://registry.npmjs.org/ --no-audit --no-fund
```

**风险分析**

| 风险项 | 评估 |
|---|---|
| **版本变化** | 四个**直接依赖 0 漂移**（已实测：官方源最高满足版本 = 当前锁定版本）。107 个间接依赖未逐一比对；镜像与官方通常同步，理论漂移风险低但非零 |
| **integrity 哈希** | 若官方 tarball 与镜像 tarball 字节一致，则 integrity 不变，仅 `resolved` URL 改变；若镜像曾重新打包，则 integrity 全变。重建后必须逐条核对 |
| **optionalDependencies** | `package.json` 已正确声明，重建会自动保留 `optional: true` 及 36 条 optional 条目，语义不丢 |
| **验证成本** | 必须重跑 355 项双驱动测试 + `npm ci --dry-run` 一致性检查 + 版本清单逐包对比 |
| **回滚** | 恢复备份即可；当前备份已在 `C:\Users\wuyaz\AppData\Local\Temp\tmp.SictCYi8hU\package-lock.json.pre-stage3.json` |

**优点**：脱离第三方镜像，供应链更标准；LXI 在欧洲，官方源网络路径更短。
**缺点**：引入一次未验证的依赖树重建，需额外授权、联网与全量回归。

### 2.3 两方案对比

| 维度 | 方案 1 保留 | 方案 2 重建 |
|---|---|---|
| 变更范围 | 0 | 107 条 URL + 可能 integrity |
| LXI 可用性证据 | **已有实测成功** | 未实测 |
| 版本风险 | 0 | 直接依赖 0 漂移，间接依赖未全验 |
| 供应链独立性 | 依赖 npmmirror | 官方源 |
| 进入部署的时间成本 | 立即 | 需授权 + 联网 + 355 项回归 |

### 2.4 推荐：**方案 1（保留当前 lockfile）**

理由：

1. 本轮目标是「部署前最后一次核查」，**不应在部署前引入新的未验证变更**；方案 2 会把已验证的依赖树替换为未验证的新树。
2. LXI 上从该镜像安装**已有实测成功**记录，可用性不是假设。
3. 版本虽经实测 0 漂移，但 107 个间接依赖的 integrity/版本未逐条确认，重建的收益（供应链标准）不足以抵消重新验证的成本与风险。
4. 供应链加固可以在**测试部署成功之后**单独进行，不阻塞当前阶段。

**若你仍希望改用官方源**：请明确授权，我将按 §2.2 执行，并在重建后逐包对比版本、核对 integrity、重跑 355 项双驱动测试；任何一项不通过立即回滚备份。**本轮未执行任何重建。**

---

## 3. 测试统计核对（B）

### 3.1 三份真实日志（隔离目录 `tmp.IKBPmdvnsd`，未删除）

| 日志 | 场景 | `# tests` | `# pass` | `# fail` | `# skipped` | 退出码 |
|---|---|---|---|---|---|---|
| `t1.log` | `DB_DRIVER=node:sqlite` | 355 | 355 | 0 | 0 | 0 |
| `t2.log` | `DB_DRIVER=auto`（原生可用） | 355 | 355 | 0 | 0 | 0 |
| `t3.log` | `DB_DRIVER=auto`（原生已移开） | **327** | **326** | **0** | **1** | 0 |

`t3.log` 中 `not ok` 行数 = **0**。

### 3.2 为什么是 327 项，而报告写 326 pass + 1 skip

`node --test` 的 `# tests` 是**已注册测试总数**，`# pass + # skipped + # fail + # cancelled + # todo = # tests`。

- t3：**327 = 326 + 1 + 0 + 0 + 0** —— 完全自洽
- 那 1 项 skip 是 `driver-selection.test.js` 的 `explicit better-sqlite3 resolves when the native binary is usable`（用 `{ skip: ... }` **注册后跳过**），日志第 852 行明确带 `# SKIP better-sqlite3 bindings are unavailable in this environment`
- 阶段 3 报告写「326 pass + 1 显式 SKIP」，与日志一致；报告未写总数 327，**不是矛盾**，只是省略了总数。本报告补全。

### 3.3 减少的 28 项是否确属「仅原生可用时注册」

**是，精确可对账。** 三个测试文件都用同一模式：

```js
const drivers = [];
if (isNativeAvailable()) drivers.push("better-sqlite3");
if (isBuiltinAvailable()) drivers.push("node:sqlite");
for (const driver of drivers) { describe(...) }
```

原生不可用时，`better-sqlite3` 分支**根本不注册**（不产生 skip 记录，也不计入 `# tests`）：

| 文件 | better-sqlite3 分支内 `test()` 数 | 依据 |
|---|---|---|
| `driver-contract.test.js` | **14** | `run/UPDATE changes/get/all/undefined/array/pragma simple/pragma write/pragma rows/startup/exec/unsupported/close/migrations` |
| `driver-transaction.test.js` | **9** | `returns result/committed visible/thrown rethrown/rollback all/nested commit/nested rollback/extra args/wrapper reuse/rejects non-function` |
| `driver-errors.test.js` | **5** | `UNIQUE / NOT NULL / FOREIGN KEY / CHECK` 4 项 + `insertCode() ... (better-sqlite3)` 1 项 |
| **合计** | **28** | 355 − 28 = **327** ✅ |

`t1` 与 `t3` 的子测试名差集共 31 行 = 28 个 `test()` + 3 个 `describe()` 名称（`driver contract: better-sqlite3`、`transactions: better-sqlite3`、`constraint errors through better-sqlite3`），与上表完全吻合。

### 3.4 是否存在「未执行却报告为通过」

**不存在。** 逐一核对：

- 28 项未注册 → 不出现在 `# tests` 中，未被计为通过
- 1 项 skip → 明确标记 `# SKIP` 与原因，未计为 pass
- 326 项 → 真实执行且 `ok`，`not ok` 计数为 0
- 无 `todo`、无 `cancelled`

---

## 4. 代码与依赖一致性（C）

### 4.1 适配层

`backend/src/database/driver/` 五个文件结构完整，`index.js` 为唯一选择入口：

| 文件 | 职责 | 外部依赖 |
|---|---|---|
| `index.js` | 驱动选择、`openDatabase`、单行日志 | 仅内部模块 |
| `native.js` | 惰性加载 + `:memory:` 探测 + 契约校验 | `better-sqlite3`（optional）、`node:module` |
| `builtin.js` | `node:sqlite` 包装（绑定归一化、pragma、事务 SAVEPOINT、错误归一化） | `node:sqlite`（内置）、`node:module` |
| `errors.js` | errcode → `SQLITE_*` 映射 | 无 |
| `contract.js` | 契约断言 + `attachDiagnostic` + `verifyDatabaseContract` | 无 |

- **无新增 npm 依赖**：仅使用 Node 内置模块与已声明的 better-sqlite3
- 业务代码唯一导入点仍为 `src/database/index.js`，无业务文件直接 import 驱动（已 grep 确认）

### 4.2 测试

- 测试文件 **27** 个：22 个原有 + 4 个 `driver-*` + 1 个 `driver-hardening`
- `npm test` 的 glob `test/*.test.js` **覆盖** `driver-hardening.test.js` ✅
- `npm run test:drivers` 的 `test/driver-*.test.js` 同样覆盖 ✅
- 阶段 3 新增 13 项，单独运行 13/13 通过（阶段 3 已验证）

### 4.3 文档与配置

| 项 | 状态 |
|---|---|
| `backend/.env.example` | ✅ 含 `DB_PATH`、`DB_DRIVER=auto` 与显式选择说明 |
| `backend/README.md` | ✅ 含「Database driver」章节：两驱动表、`auto` 回退、显式不回退、错误码归一化、Node 22.5+ |
| 阶段 3 报告 | ✅ 355/355、326+1、107 条、36 个 optional 均与实测一致 |

### 4.4 发现的问题

| 编号 | 问题 | 级别 | 说明 / 建议 |
|---|---|---|---|
| C-1 | **`backend/package-lock.json` 未纳入 Git** | **P1（部署相关）** | 历史提交 `58aee0d` 曾删除它以避免 Cloudflare npm 版本冲突。若从 Git 克隆后执行 `npm ci` 会因缺 lockfile 失败。当前部署计划用 scp 显式传输该文件可行，但**是否纳入版本管理需你决策**（本轮只读，未提交） |
| C-2 | 107 条镜像 URL | P2 | 见 §2，推荐保留 |
| C-3 | LXI 上 optional install 脚本失败是否被 npm 容忍 | P2 | 未实测（本轮禁止操作 LXI），需部署阶段首次 `npm ci` 验证 |
| C-4 | `engines.node >= 20` 但 `node:sqlite` 需 22.5+ | P3 | README 已注明；Node 20 上 `auto` 且无原生时会启动失败，属预期 fail-fast |
| 遗漏项 | 无遗漏的依赖、测试或文档 | — | 未发现其他缺口 |

---

## 5. Git 状态（D）

> 截至生成本报告前；本报告本身会使 `docs/` 未跟踪文件 +1（`git status` 折叠视图条数不变）。

| 项 | 值 |
|---|---|
| 分支 | `feature/feedback-support-system` |
| HEAD | `66ab2bc7f97550f816e6d10c63300f9e5072bfa7`（短 `66ab2bc`，`feat(contact): add Express + SQLite contact form backend`） |
| `git status --short`（折叠） | **118** 条 |
| `git status --short --untracked-files=all`（展开） | **154** 条 |
| stash | 0 |
| 已跟踪文件修改 | **32** 个（**全部为前序阶段遗留**，本阶段未改任何已跟踪文件） |
| 未跟踪 `docs/` 文件 | 10 个（含阶段 2、2.5、3 报告） |

### 5.1 阶段 3 相关文件（8 条）

```
?? backend/package-lock.json
?? backend/src/database/driver/builtin.js
?? backend/src/database/driver/contract.js
?? backend/src/database/driver/errors.js
?? backend/src/database/driver/index.js
?? backend/src/database/driver/native.js
?? backend/test/driver-hardening.test.js
?? docs/NEXORA_STAGE3_DEPENDENCY_VERIFICATION.md
```

### 5.2 前序阶段遗留

- 32 个已跟踪文件改动（前端页面/配置、`backend/src` 业务代码、migrations 3/4、admin 服务等）
- 其余未跟踪文件：前端新增组件、`deploy/`、`docs/` 历史报告、`server/` → `backend/` 重命名残留等

### 5.3 约束遵守

未提交、未推送、未合并、未清理、未 stash、未删除任何文件；未触碰 `backend/.env`（仍被忽略）；未修改生产配置。

---

## 6. 是否具备进入 LXI 测试部署的条件

**技术条件基本具备，但仍有 4 项阻塞未决，不建议立即执行。**

已具备：

1. ✅ 适配层源码完整、错误码/事务/嵌套/回滚/绑定行为经 355 项双驱动测试验证
2. ✅ lockfile 与 package.json 一致，better-sqlite3 正确为 optional，版本零漂移
3. ✅ 正常 `npm ci` 本机真实成功；隔离干净安装不依赖任何 node_modules Shim
4. ✅ migrations 1–4、完整性、重开幂等验证通过
5. ✅ 文档与配置齐备

## 7. 仍然存在的阻塞问题

| # | 阻塞 | 影响 | 解除条件 |
|---|---|---|---|
| 1 | **Managed Runtime HTTPS 地址未取得** | 启动、DNS、HTTPS、休眠唤醒、Resend 连通性测试全部无法执行 | 向 LXI Support 索取 Website URL / 运行时域名 / 日志时间戳（不猜域名） |
| 2 | **镜像 URL 方案未决** | 决定 LXI 安装走 npmmirror 还是官方源 | 你确认采用方案 1（推荐）或授权方案 2 |
| 3 | **lockfile 是否纳入 Git 未决（C-1）** | 影响从 Git 部署时 `npm ci` 是否可用 | 你决定纳入版本管理，或确认部署时显式 scp 传输 |
| 4 | **LXI 上 `npm ci` 的 optional 脚本容忍行为未实测** | 决定首次安装是否成功 | 部署阶段实测；失败则改用 `npm ci --ignore-scripts` 并回报 |

另需你逐项授权阶段 2.5 §D.1–D.8 的操作范围，并确认：不触生产站点与数据库、不发真实邮件、不启用任何保活机制。

---

## 8. 本轮未执行的操作（明确声明）

- 未修改 `package.json`、`package-lock.json`、任何源码或测试
- 未重建 lockfile、未删除任何文件、未安装依赖
- 未访问 LXI 面板、SSH、浏览器凭据或 Cookie
- 未部署、未启动/重启任何服务、未启用 Managed Runtime
- 未发送真实邮件、未改 Resend/Cloudflare/DNS/生产数据库/生产配置
- 未添加任何保活机制
- 未 commit / push / merge / stash / 清理

等待你的确认与对 §7 四项阻塞的决策。
