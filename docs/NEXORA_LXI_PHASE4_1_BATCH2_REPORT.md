# Phase 4.1 — LXI 测试环境恢复：第二批（D.4–D.5）执行报告

> 性质：**仅执行 D.4（源码更新）与 D.5（`.env` 追加 `DB_DRIVER`）**。
> 未动 `node_modules`、未执行 `npm ci/install`、未写库/迁移、未删 `-wal`/`-shm`、未启停服务、
> 未重建 Website 任务、未改 DNS/Cloudflare/生产、未发邮件、未加保活、未 `git add/commit/push/merge`、未改 master。
>
> 执行时间：2026-12-12（主机时钟见 §8.3 的异常说明）
> 目标：`/workspace/apps/nexora-test`
> 结论：**D.4/D.5 全部完成；17/17 文件哈希一致；项目变化严格等于"10 新增 + 7 替换 + 70 未变 + 0 删除"；
> 数据库零变化；`.env` 仅多一行。当前处于"代码已新、依赖仍旧"的中间态，D.6 之前不可启动服务。**

---

## 0. 摘要

| 项 | 结果 |
|---|---|
| 前置校验 | ✅ staging `sha256sum -c` 17/17 OK；备份三件+diagnostics 备份均存在可读且哈希与第一批记录一致；无 node/npm 进程；staging 仅 18 文件无多余 |
| D.4 替换（7） | ✅ 全部落地，`sha256sum -c` 通过 |
| D.4 新增（10） | ✅ 全部落地，`sha256sum -c` 通过 |
| D.4 删除 | **0 个**（项目文件数 77 → 87，仅新增） |
| D.5 `.env` | ✅ 追加 1 行 `DB_DRIVER=node:sqlite`（15 → 16 键；前 15 行字节完全未变） |
| 数据库 | ✅ 零变化（`sha256` / `size` / `mtime` 全同） |
| 备份 | ✅ 三件 + diagnostics 备份哈希均未变 |
| `node_modules` | ✅ 未动（mtime 仍 `2026-12-11 14:18:33`，shim 仍在） |
| diagnostics.js | ✅ 已另存备份（哈希一致），文件原位保留、**不再被任何代码 import** |

---

## 1. D.4 实际执行结果

### 1.1 前置校验（6 项，全部通过）

| # | 校验 | 结果 |
|---|---|---|
| 1 | `cd /workspace/staging/nexora-stage3 && sha256sum -c MANIFEST.sha256` | **17/17 OK，exit 0** |
| 2 | staging 文件清单 | **18 个**（17 个部署文件 + `MANIFEST.sha256`），无未授权文件 |
| 3 | 备份存在且可读 | `nexora-test-full-20261212-032849.tar.gz`、`nexora-test.env.20261212-032849`、`nexora-data-20261212-032904.db` 均在，`chmod 600`，SHA-256 与第一批记录完全一致 |
| 4 | Nexora 进程 | `ps -eo pid,etime,cmd \| grep -E "node\|npm"` → **(none)** |
| 5 | 目标目录 | 顶层 11 项（`.env`、`.env.example`、`.gitignore`、`README.md`、`data/`、`node_modules/`、`package-lock.json`、`package.json`、`scripts/`、`src/`、`test/`）；`src=48 / test=22 / scripts=2` |
| 6 | 额外文件 | 无 `*.orig`/`*.bak`/`*.rej`/`*~` 等游离文件 |

### 1.2 执行顺序

1. **先备份** `src/routes/diagnostics.js` → `/workspace/backups/nexora-test-diagnostics-20261212-103514.js`（`chmod 600`），
   两侧哈希一致：`b40980196af81445ef8db49c0e302c97b5ebbe5a03cfee4c1ec009420fb37e70`。
2. **按 `MANIFEST.sha256` 逐文件复制**（`mkdir -p` 自动建 `src/database/driver/`），17 个文件逐个输出 `deployed …`。
3. **落地后校验**：在项目目录执行 `sha256sum -c /workspace/staging/nexora-stage3/MANIFEST.sha256` → 17/17 OK。

### 1.3 全量差异核对（部署前 77 → 部署后 87）

| 分类 | 数量 | 明细 |
|---|---|---|
| **新增** | **10** | `src/database/driver/{index,native,builtin,errors,contract}.js` + `test/driver-{selection,contract,transaction,errors,hardening}.test.js` |
| **替换** | **7** | `package.json`、`package-lock.json`、`src/app.js`、`src/config/index.js`、`src/database/index.js`、`README.md`、`.env.example` |
| **删除** | **0** | 无任何文件消失 |
| **未变** | **70** | 其余全部（含 22 个原测试、4 个迁移 SQL、全部业务 src、`scripts/*`、`.gitignore`） |

与 Phase 4.0 差异清单**逐项吻合**，未出现计划外的第 18 个文件。

### 1.4 结构复核

- `src` 文件数 48 → **53**（+5 驱动），`test` 22 → **27**（+5 测试）。
- `src/database/driver/` 5 文件，mtime 显示本地当时时间（`cp -p` 保留源 mtime，属正常）。
- 8 个 JS 文件 `node --check` 语法自检全部 OK（不执行、不写盘）。

### 1.5 新 lockfile 语义（LXI 侧实测）

```
lockfileVersion 3
top version 2.0.0 | root 2.0.0 | pkg 2.0.0
deps     cors,dotenv,express
optional better-sqlite3
better-sqlite3 11.10.0  optional=true
entries  107
```
即：与本地工作区 lockfile 语义一致（版本对齐、`better-sqlite3` 归入 optional）。

---

## 2. 更新文件逐项清单 + SHA-256 校验

### 2.1 替换（7）

| 文件 | 部署后 SHA-256 | 校验 |
|---|---|---|
| `package.json` | `69603c6316c2ee1b5273db319f9a3eaaa89bffe4a3adad1ef95174e4175bdb6c` | OK |
| `package-lock.json` | `ea8a96084b4b324ef524591fa9d5ef480c819a56c2c1ee23eb5aa9b18fc9c224` | OK |
| `src/app.js` | `72c68aadadbe9ebfaeb8fa91b83dbeb463e5d9b28e45e526db27d2b14b25960e` | OK |
| `src/config/index.js` | `67e994340ec3b01d2663965f6f9dcc1614a8d70fd4f5aa7f5f7e804fb6753e2c` | OK |
| `src/database/index.js` | `988a05d883309de57fe71137bbf9fb6c8b02d3552083d4434c06385b6e88ae24` | OK |
| `README.md` | `ac345f53f8eced5f5c3750d3f3f931187486e17519ef2c591e6f718cd9125b79` | OK |
| `.env.example` | `ace8dffa3bf20359dfd58dc7e70335b9f2cb412d2a7b152b0fec5b6cb1898ac7` | OK |

### 2.2 新增（10）

| 文件 | 部署后 SHA-256 | 校验 |
|---|---|---|
| `src/database/driver/index.js` | `267978a97ba2c84d98062c02fc17d8dac9c62c41e76423c9c39834d5f30f7394` | OK |
| `src/database/driver/native.js` | `849e121ff3a036b7629219c12b9bea77a30baf4c7a3c0fc0d80031c5c4393cf4` | OK |
| `src/database/driver/builtin.js` | `ecb6e2b1c4081c00ff68073d00ba5aa8cdfb440d2d84a437d3f4714b98a64459` | OK |
| `src/database/driver/errors.js` | `553a6f68a2364de1d62a23373393531785c01583a0d175c6e364f7a61132f9a3` | OK |
| `src/database/driver/contract.js` | `a90aa30f391db28bd70f4360e1bfe6c858a9469a09310d70ae5cd8b6602a4ef0` | OK |
| `test/driver-selection.test.js` | `3aac56c2dc11abbc2ed72458b1958afa5b6dbcbda44067ea29dd0ef7c8593d97` | OK |
| `test/driver-contract.test.js` | `f352ad9b9816294c2706e75327a57f6d2e465ef4246fd3388e0465daf7883148` | OK |
| `test/driver-transaction.test.js` | `97f496f3b3db67fedb120c2bb9bcdb615d597fba6e44d704e63a4dc4850470fe` | OK |
| `test/driver-errors.test.js` | `f8ce06eb6a7e7a54786c15579fa59ea900a140fe01aab64cb8c479aa4c1a4142` | OK |
| `test/driver-hardening.test.js` | `c07ee00909d625549e9fada4f2214733f7740d2091f6049587e4267a33e063e6` | OK |

### 2.3 校验结论

- 部署前（staging）17/17 OK；部署后（项目目录）17/17 OK；两侧与本地工作区三方哈希一致。
- 未被覆盖的三类目标经复核：`.env` 未在清单内（未被 cp 触碰）、`node_modules` 未在清单内、`/workspace/apps/nexora-data/` 未在清单内。

---

## 3. `.env` 修改前后差异（不泄露任何值）

### 3.1 数值对比

| 项 | 修改前 | 修改后 |
|---|---|---|
| SHA-256 | `67e74d4c516ac6c9568773edc3cd0b50944af53a52d9cf7a9fffa1bafc41af74` | `0a06cfe8034f783c8bfc0f67e598d3c3725d96e77efdfd46dac55e963fbaa30f` |
| 字节数 | 617 | **639**（+22 = `DB_DRIVER=node:sqlite\n`） |
| 行数 | 15 | **16** |
| 键数 | 15 | **16** |
| 权限 / owner | `600` / `alexmike` | `600` / `alexmike`（未变） |

### 3.2 存在性检查（按你的规则）

```
grep -q "^DB_DRIVER=" .env   →  EXISTING=none   →  ACTION=appended
```
未出现"已存在其他值"的情形，因此**没有触发停止条件**，也未覆盖任何既有键。

### 3.3 键级差异（值一律 `<masked>`）

```
15a16
> DB_DRIVER=<masked>
```
即：**唯一差异是新增第 16 行**。

### 3.4 原有内容未被触碰（强证据）

```
head -15 现 .env                              → 67e74d4c516ac6c9568773edc3cd0b50944af53a52d9cf7a9fffa1bafc41af74
备份 nexora-test.env.20261212-032849（整文件）  → 67e74d4c516ac6c9568773edc3cd0b50944af53a52d9cf7a9fffa1bafc41af74
备份 nexora-test.env.20261212-032849（前 15 行）→ 67e74d4c516ac6c9568773edc3cd0b50944af53a52d9cf7a9fffa1bafc41af74
```
三者相同 ⇒ 前 15 行**字节级未变**，`DB_PATH` 与其余 14 个变量一字未动。

### 3.5 配置确认（仅输出非敏感项）

- `DB_DRIVER=node:sqlite`（新增，出现 1 次，无重复）
- `DB_PATH=/workspace/apps/nexora-data/nexora.db`（与第一批一致，未变）
- 其余 13 个键名顺序不变；**任何密钥值均未读取到报告、未输出到终端**。

---

## 4. 原数据库与备份是否保持不变

### 4.1 数据库

| 项 | 第一批 | 本批结束 | 判定 |
|---|---|---|---|
| `sha256` | `90122929823407acac941578522283db27fa4f4aeea7a247609b50fed80e2e09` | **同** | ✅ 未变 |
| `size` | 212 992 | **同** | ✅ |
| `mtime` | `2026-12-11 14:53:52.090616942` | **同** | ✅ |
| 目录内容 | `nexora.db` / `-shm` 32 768 / `-wal` 0 | **同**（`-shm` mtime 仍 03:29、`-wal` 仍 03:19） | ✅ 未新增、未删除 |

- 本批**未打开数据库**（无 `DatabaseSync`、无 `sqlite3.connect`），因此 `-shm`/`-wal` 也未被刷新。
- `-wal` 仍为 **0 字节** ⇒ 无待 checkpoint 事务；`-shm` 亦未变动。
- 未执行迁移/初始化/写入/清理，符合禁止项。

### 4.2 备份

| 备份 | SHA-256 | 判定 |
|---|---|---|
| `nexora-test-full-20261212-032849.tar.gz` | `deacc36365d357a3d8ec7a2f9b6a7aec495209c6809782424a27175aba9ac963` | ✅ 未变 |
| `nexora-data-20261212-032904.db` | `45cb399acfe3637d818e01b2ed6137e155a9a5c3f15f74ae46de5a7492393000` | ✅ 未变 |
| `nexora-test.env.20261212-032849` | `67e74d4c516ac6c9568773edc3cd0b50944af53a52d9cf7a9fffa1bafc41af74` | ✅ 未变 |
| `nexora-test-diagnostics-20261212-103514.js`（本批新增） | `b40980196af81445ef8db49c0e302c97b5ebbe5a03cfee4c1ec009420fb37e70` | 新建，与源文件一致 |

`/workspace/backups` 仍为 `700`，所有文件 `600`。

### 4.3 `node_modules`

`mtime=2026-12-11 14:18:33.704240059`（与第一批完全相同）、顶层条目 106、`lib/node-sqlite-shim.js` **仍在**。
⇒ 未删除、未重建、未安装。

---

## 5. `diagnostics.js` 处理情况

| 项 | 状态 |
|---|---|
| 原文件 | **仍在原位**：`/workspace/apps/nexora-test/src/routes/diagnostics.js`，4 744 B，mtime `2026-12-11 13:43`（未被改动） |
| 独立备份 | `/workspace/backups/nexora-test-diagnostics-20261212-103514.js`，`600`，哈希 `b4098019…37e70` 与原件**完全相同** |
| 是否仍被 import | **否**。`src/app.js` 已替换为仓库版本，`grep -n "diagnostics" src/app.js` → 无匹配 |
| 是否仍挂载 | **否**。旧的 `app.use(diagnosticsRoutes)` 随 `app.js` 替换一并消失，`/_diag/*` 端点在代码层面不再存在 |
| 全项目引用扫描 | `src/` + `test/` 内除文件自身外，仅剩 1 处命中：`test/driver-hardening.test.js:178` 的注释 `// A-3: rollback diagnostics are never silently lost` —— 这里的 "diagnostics" 指**错误诊断信息**，与路由无关，属**误命中**，非残留引用 |
| 是否删除 | **未删除**（按你的要求保留原件） |

结论：满足"不得成为新版活动路由"且"先保留备份、不删除"。该文件现为**惰性死代码**（无 import、无挂载），
若后续要彻底移出项目树，需在 D.6 之后单独授权（届时可 `mv` 到 `backups` 而非 `rm`）。

---

## 6. 执行的命令（脱敏、可复现）

```bash
# —— 前置校验（只读）——
cd /workspace/staging/nexora-stage3 && sha256sum -c MANIFEST.sha256
find /workspace/staging/nexora-stage3 -type f | sort            # 18 个
ls -la /workspace/backups && sha256sum /workspace/backups/*
ps -eo pid,etime,cmd | grep -E "node|npm" | grep -v grep
find /workspace/apps/nexora-test -maxdepth 1 -mindepth 1 | sort
grep -rn "diagnostics" /workspace/apps/nexora-test/src /workspace/apps/nexora-test/test

# —— D.4 ——
cp -p "$APP/src/routes/diagnostics.js" "/workspace/backups/nexora-test-diagnostics-$TS.js"
chmod 600 "/workspace/backups/nexora-test-diagnostics-$TS.js"
cd /workspace/staging/nexora-stage3
for f in $(awk '{print $2}' MANIFEST.sha256); do
  mkdir -p "$APP/$(dirname "$f")"; cp -p "/workspace/staging/nexora-stage3/$f" "$APP/$f"; done
cd "$APP" && sha256sum -c "/workspace/staging/nexora-stage3/MANIFEST.sha256"

# —— D.5 ——
grep -q "^DB_DRIVER=" .env || printf "DB_DRIVER=node:sqlite\n" >> .env
sha256sum .env; wc -l < .env
head -15 .env | sha256sum                      # 与备份前 15 行一致
sed 's/=.*/=<masked>/' .env                    # 键级比对，不输出值

# —— 复核（只读）——
for f in src/app.js src/config/index.js src/database/index.js src/database/driver/*.js; do node --check "$f"; done
node -e "…lockfile 语义…"                       # 107 条目、optional=true
sha256sum /workspace/apps/nexora-data/nexora.db
stat -c "%y" node_modules
```

---

## 7. 未解决的问题

### 7.1 当前状态是"中间态"，**D.6 之前严禁启动服务**

代码已按阶段 3 更新（`package.json`/lockfile 声明 `better-sqlite3` 为 optional），但 `node_modules` **仍是旧的一批**
（含 shim、`.package-lock.json` 记录的是旧依赖树）。此时若启动：
`DB_DRIVER=node:sqlite` 虽能绕开原生模块，但依赖树与 lockfile 不一致的状态不可作为验收依据。
⇒ 必须先完成 D.6 的 `npm ci` 重建，再做 D.7 测试。

### 7.2 遗留项（非本批范围）

| # | 项 | 等级 | 说明 |
|---|---|---|---|
| 1 | 依赖重建（D.6）未做 | P0（下一步） | 必须先 `rm -rf node_modules` + `npm ci --ignore-scripts`，并断言 shim 消失 |
| 2 | `diagnostics.js` 仍留在项目树（惰性） | P3 | 无引用、无挂载；如需移出另行授权 |
| 3 | `-wal`/`-shm` 附着文件仍在库目录 | P3 | 0 字节 WAL，无害；需停服状态下才可清理，本批明确禁止删除 |
| 4 | HTTPS 地址仍未取得 | P0（对外前） | 不影响 D.6–D.7，但 D.9 必须 |
| 5 | `backend/package-lock.json` 仍未入 Git | P1 | 本批按要求**保留为部署文件**，未 `git add`；工作区 `.gitignore` 已有白名单（未提交） |
| 6 | 远端主机时钟异常 | P3 | 见 §8.3 |

### 7.3 主机时钟异常（如实记录）

- 第一批（约 6 分钟前）`date -u` 返回 `2026-12-12T03:28:35Z`；
- 本批 `date -u` 返回 `2026-12-12T10:36:29Z`，`stat` 显示的 mtime 也随之为 `10:35`。

同一主机在数分钟内 UTC 时间前移约 7 小时，属**主机 NTP 校时/时钟跳变**，与本次操作无关。
影响：备份/日志文件名中的时间戳（`…032849` vs `…103514`）**不具可比性**，内容校验一律以 **SHA-256 为准**。
建议后续在 D.8/D.9 观察启动日志时间戳是否可信（若平台侧依赖时间戳做日志排序，可能需要平台修复）。

---

**本批结束。未执行 D.6 及之后任何动作，等待下一批授权。**
