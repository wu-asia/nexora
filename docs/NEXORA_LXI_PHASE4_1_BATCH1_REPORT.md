# Phase 4.1 — LXI 测试环境恢复：第一批（D.1–D.3）执行报告

> 性质：**仅执行报告 D.1–D.3**。未覆盖项目源码、未改 `.env`、未执行 `npm ci/install`、
> 未动 `node_modules`、未迁移/写入数据库、未启停或重建 Website 任务、未改 DNS/Cloudflare/生产、
> 未发邮件、未加保活、未 commit/push/merge、未切换分支。
>
> 执行时间：2026-12-12 11:28:35Z – 11:33Z（UTC）= 19:28–19:33 (GMT+8)
> 目标主机：`alexmike@panel.lxi.be:2222`（私钥 `lxi_workbuddy_ed25519`，`BatchMode=yes`）
> 结论：**D.1–D.3 全部完成且校验通过；项目 77 个文件与数据库主文件均未改变；可进入 D.4 等待授权。**

---

## 0. 一句话结果

| 步骤 | 结果 |
|---|---|
| D.1 部署前快照 | ✅ 完成（无 node/npm 进程；库 `sha256=90122929…`、`user_version=4`、14 表；`.env` `sha256=67e74d4c…`、15 行） |
| D.2 备份 | ✅ 3 份新备份，全部校验通过（tar 可解压、库 `integrity=ok`、`.env` 副本哈希与原件一致） |
| D.3 上传 staging | ✅ 17 文件全部落地 `/workspace/staging/nexora-stage3/`，**17/17 sha256 与本地逐字节一致** |
| 项目是否被改 | ❌ 未改：77 个文件哈希与 Phase 4.0 完全一致（`diff` 为空） |
| 数据库是否被改 | ❌ 数据未改：主库 `sha256` 与 `size`、`mtime` 三项全同（有一处非数据变化，见 §4.2 如实披露） |
| `.env` 是否被改 | ❌ 未改：`sha256=67e74d4c…` 前后完全一致 |

---

## 1. D.1 部署前快照（只读）

### 1.1 结果

| 项 | 实测值 |
|---|---|
| 执行时刻 | `2026-12-12T03:28:35Z`（主机时钟为 UTC） |
| node/npm 进程 | **无**（`ps -eo pid,etime,cmd \| grep -E "node\|npm"` 无输出）→ 与"Website 任务已删除"一致 |
| 数据库路径 | `/workspace/apps/nexora-data/nexora.db` |
| 数据库 `size` | 212 992 B |
| 数据库 `mtime` | `2026-12-11 14:53:52.090616942 +0000` |
| 数据库 `mode` / owner | `644` / `alexmike:alexmike` |
| **数据库 `sha256`** | `90122929823407acac941578522283db27fa4f4aeea7a247609b50fed80e2e09` |
| `.env` `size` / `mode` | 617 B / `600`（21 行含空行，实际键 15 行） |
| **`.env` `sha256`** | `67e74d4c516ac6c9568773edc3cd0b50944af53a52d9cf7a9fffa1bafc41af74` |
| `src` 文件数 | 48 |
| `test` 文件数 | 22 |
| 磁盘 | `/workspace` 368G，已用 289G，可用 79G（79%） |
| 项目体积 | 17 MB |

### 1.2 行数基线（14 张表全量，供部署后比对）

| 表 | 行数 | 表 | 行数 |
|---|---|---|---|
| `contact_messages` | 0 | `email_verification_codes` | 0 |
| `feedback` | 0 | `email_policy` | **1** |
| `feedback_events` | 0 | `email_policy_overrides` | **1** |
| `feedback_replies` | 0 | `rate_limits` | 0 |
| `administrators` | **1** | `admin_audit_log` | 0 |
| `admin_sessions` | 0 | `_diag_probe` | 0 |
| `admin_login_codes` | 0 | `email_send_log` | 0 |

`user_version = 4`、`tables = 14`、`indexes = 27`。
即：库是**结构完整但业务数据近乎空白**的测试库（仅 1 个 owner、1 条 email policy、1 条 override），
部署后这些数字应保持一模一样。

---

## 2. D.2 备份（新增文件，未覆盖任何原文件）

### 2.1 新建备份清单（准确路径 + SHA-256）

| # | 路径 | 大小 | 权限 | SHA-256 |
|---|---|---|---|---|
| 1 | `/workspace/backups/nexora-test-full-20261212-032849.tar.gz` | 3 669 003 B | `600` | `deacc36365d357a3d8ec7a2f9b6a7aec495209c6809782424a27175aba9ac963` |
| 2 | `/workspace/backups/nexora-test.env.20261212-032849` | 617 B | `600` | `67e74d4c516ac6c9568773edc3cd0b50944af53a52d9cf7a9fffa1bafc41af74` |
| 3 | `/workspace/backups/nexora-data-20261212-032904.db` | 212 992 B | `600` | `45cb399acfe3637d818e01b2ed6137e155a9a5c3f15f74ae46de5a7492393000` |

目录 `/workspace/backups` 权限 `700`（仅 owner 可进）。

### 2.2 校验结果

| 校验 | 方法 | 结果 |
|---|---|---|
| 归档未损坏 | `gzip -t <tar>` | **OK** |
| 归档条目数 | `tar -tzf \| wc -l` | **1 263** 条（其中 `node_modules/` 下 1 170 条） |
| 归档含关键文件 | `tar -tzf \| grep` | 含 `nexora-test/.env`、`package.json`、`package-lock.json`、`src/database/index.js`、4 个迁移 SQL |
| 归档确为旧版 | `tar -tzf \| grep driver` | 无 `src/database/driver/`（符合：旧副本无适配层） |
| 归档可实际解压 | 抽取 `.env` + `package.json` 到 `/tmp` | 成功；`.env` 哈希 `67e74d4c…`、`package.json` 哈希 `510089753b00a04447aa692da0872713ed88763f1252af43f9c408227a95a778`，与源文件一致 |
| 备份库完整性 | `PRAGMA integrity_check` | **ok** |
| 备份库外键 | `PRAGMA foreign_key_check` | **0 行** |
| 备份库版本/结构 | `PRAGMA user_version` / 表数 / 索引数 | **4 / 14 / 27**（与生产库一致） |
| 备份库行数 | 14 张表逐表 count | 与 §1.2 基线**逐表相同** |
| `.env` 副本 | `sha256sum` | 与原件**完全相同**（`67e74d4c…`） |

### 2.3 说明

- tar 内含 `.env`（为保证"离线可完整回滚"），因此该归档**含密钥**：已 `chmod 600`，目录 `700`，未下载到本地、未入 Git、未进任何日志。
- 备份库通过 `sqlite3.Connection.backup()`（源库以 `file:...?mode=ro` 只读打开）生成，**不读改写源库**。
- 三份备份均为**新建文件名**，无一份覆盖既有文件；`/workspace/apps/nexora-data/` 内**未新增任何文件**。

---

## 3. D.3 上传 staging（17 文件，不触碰项目目录）

### 3.1 落点

`/workspace/staging/nexora-stage3/`（全新目录，200 KB，18 个文件 = 17 个待部署文件 + 1 个 `MANIFEST.sha256`）

### 3.2 17/17 哈希逐字节一致

| # | 文件（相对 `backend/`） | SHA-256（staging = 本地） |
|---|---|---|
| 1 | `.env.example` | `ace8dffa3bf20359dfd58dc7e70335b9f2cb412d2a7b152b0fec5b6cb1898ac7` |
| 2 | `README.md` | `ac345f53f8eced5f5c3750d3f3f931187486e17519ef2c591e6f718cd9125b79` |
| 3 | `package-lock.json` | `ea8a96084b4b324ef524591fa9d5ef480c819a56c2c1ee23eb5aa9b18fc9c224` |
| 4 | `package.json` | `69603c6316c2ee1b5273db319f9a3eaaa89bffe4a3adad1ef95174e4175bdb6c` |
| 5 | `src/app.js` | `72c68aadadbe9ebfaeb8fa91b83dbeb463e5d9b28e45e526db27d2b14b25960e` |
| 6 | `src/config/index.js` | `67e994340ec3b01d2663965f6f9dcc1614a8d70fd4f5aa7f5f7e804fb6753e2c` |
| 7 | `src/database/index.js` | `988a05d883309de57fe71137bbf9fb6c8b02d3552083d4434c06385b6e88ae24` |
| 8 | `src/database/driver/index.js` | `267978a97ba2c84d98062c02fc17d8dac9c62c41e76423c9c39834d5f30f7394` |
| 9 | `src/database/driver/native.js` | `849e121ff3a036b7629219c12b9bea77a30baf4c7a3c0fc0d80031c5c4393cf4` |
| 10 | `src/database/driver/builtin.js` | `ecb6e2b1c4081c00ff68073d00ba5aa8cdfb440d2d84a437d3f4714b98a64459` |
| 11 | `src/database/driver/errors.js` | `553a6f68a2364de1d62a23373393531785c01583a0d175c6e364f7a61132f9a3` |
| 12 | `src/database/driver/contract.js` | `a90aa30f391db28bd70f4360e1bfe6c858a9469a09310d70ae5cd8b6602a4ef0` |
| 13 | `test/driver-selection.test.js` | `3aac56c2dc11abbc2ed72458b1958afa5b6dbcbda44067ea29dd0ef7c8593d97` |
| 14 | `test/driver-contract.test.js` | `f352ad9b9816294c2706e75327a57f6d2e465ef4246fd3388e0465daf7883148` |
| 15 | `test/driver-transaction.test.js` | `97f496f3b3db67fedb120c2bb9bcdb615d597fba6e44d704e63a4dc4850470fe` |
| 16 | `test/driver-errors.test.js` | `f8ce06eb6a7e7a54786c15579fa59ea900a140fe01aab64cb8c479aa4c1a4142` |
| 17 | `test/driver-hardening.test.js` | `c07ee00909d625549e9fada4f2214733f7740d2091f6049587e4267a33e063e6` |

传输方式：本地 `tar -czf -`（指定 17 个路径）→ SSH 管道 → 远端 `tar -xzf -`，**字节级传输，无编码转换**。
因此 staging 上是 LF（本地 LF），与 LXI 旧文件的部分 CRLF 无关——D.4 覆盖后项目将统一为 LF。

`/workspace/staging/nexora-stage3/MANIFEST.sha256` 已就位，D.4 可直接用它做落地后校验：
`cd 目标目录 && sha256sum -c /workspace/staging/nexora-stage3/MANIFEST.sha256`

---

## 4. 原数据库与原 `.env` 是否完全未变

### 4.1 结论

| 对象 | 判定 | 证据 |
|---|---|---|
| `nexora.db` **数据内容** | ✅ **完全未变** | `sha256` 前后同为 `90122929823407acac941578522283db27fa4f4aeea7a247609b50fed80e2e09`；`size` 同 212 992 B；`mtime` 同 `2026-12-11 14:53:52` |
| 库结构 | ✅ 未变 | `user_version=4`、14 表、27 索引、`integrity=ok`、FK 0，行数逐表与基线一致 |
| `.env` | ✅ **完全未变** | `sha256` 前后同为 `67e74d4c…`；`size` 617 B；`mtime` 仍 `2026-12-11 13:42:40`；未写入、未输出任何值 |
| 项目源码 | ✅ 未变 | 77 个文件哈希与 Phase 4.0 清单 `diff` 为空；无 `src/database/driver/`；shim 仍在原处未被删改 |

### 4.2 一处必须如实披露的非数据变化

`/workspace/apps/nexora-data/` 目录内现在有：

```
nexora.db        212992  2026-12-11 14:53   ← 主库，字节未变
nexora.db-shm     32768  2026-12-12 03:29   ← SQLite 共享内存索引
nexora.db-wal         0  2026-12-12 03:19   ← 0 字节，无待提交事务
```

- 这两个附着文件**由 SQLite 自身在打开 WAL 库时创建**：`-shm` 是不可省略的共享内存索引（即使只读连接也需要），`-wal` 为 0 字节。
- `-wal` 出现在 **03:19**，即 **Phase 4.0 我做只读结构检查的那一刻**；`-shm` 的 mtime 在 03:29 被本批的读取再次刷新。
- 也就是说：**Phase 4.0 的"只读打开"虽然没有写入任何数据页，但在目录层面留下了两个附着文件**。这属于我对 4.0 报告表述不够精确之处——"只读"应限定为"未写数据/未改 schema"，而非"目录零变化"。
- 影响评估：**无数据影响**。`-wal` 为 0 字节（无未 checkpoint 的事务），`-shm` 可由 SQLite 随时重建；主库 `sha256`/`size`/`mtime` 三项全同即为证据。
- 处置建议：**本批不动**（删除属写操作，未授权）。D.4 之后如需让目录"干净"，可在停服状态下删除这两个附着文件（SQLite 会自行重建），但**绝不能在服务运行时删**。

### 4.3 本次未触碰
`node_modules/`（shim 仍在）、`src/`、`test/`、`package*.json`、`data/` 空目录、面板、DNS、Cloudflare、邮件。

---

## 5. 专项：`package-lock.json` 历史删除原因核查（对应你的决策 6）

### 5.1 核查结论（并更正 Phase 4.0 报告的一处错误）

| 问题 | 事实 |
|---|---|
| `58aee0d` 删的是哪个 lockfile？ | **仓库根目录** `package-lock.json`（1 733 行），**不是** `backend/package-lock.json` |
| 提交信息 | `Fix: remove package-lock.json to avoid npm version conflicts on Cloudflare` |
| 提交正文 | "Cloudflare's build environment may use a different npm version that conflicts with lockfileVersion 3. Removing the lockfile lets Cloudflare do a fresh npm install with its own npm version." |
| 同提交的 `.gitignore` 变更 | 新增 `package-lock.json` / `yarn.lock` / `pnpm-lock.yaml` 三条忽略 |
| `backend/package-lock.json` 是否曾被跟踪 | **从未**（`git log --all -- backend/package-lock.json` = 0 条，`git ls-files` = 0 条） |
| `!backend/package-lock.json` 例外规则何时加入 | **尚未提交**（`git blame` 显示 `Not Committed Yet`），属前序阶段在工作区加的白名单行，注释为 "The backend is deployed with npm ci and needs a reproducible lock file." |

**更正**：Phase 4.0 报告 §1.5 与记忆日志中"历史提交 `58aee0d` 删除过 `backend/package-lock.json`"的表述**不准确**；
正确表述是"`58aee0d` 删除了**根目录** lockfile（原因：Cloudflare Pages 前端构建的 npm 版本与 lockfileVersion 3 冲突）"。

### 5.2 对"是否纳入版本管理"的判断依据

- 历史删除动因是**前端 Cloudflare Pages 构建**，与后端/LXI **无任何关系**；后端不在 Cloudflare 构建，不存在该冲突。
- 工作区 `.gitignore` 已经写好 `!backend/package-lock.json` 白名单（未提交），说明前序阶段已倾向"后端 lockfile 要跟踪"，只是从未 `git add`。
- 若长期不跟踪：从远端 clone 后 `npm ci` 会因缺 lockfile 失败（只能 `npm install`，失去可复现性）；当前部署靠 scp 显式传输才绕开。
- 结论建议：**纳入 Git 是合理的**（与前端"不跟踪"策略并存不冲突，因为规则按路径白名单隔离）。
  但本次**不执行**（禁止 commit/push）。待你单独授权时，动作仅为 `git add backend/package-lock.json` + 一次提交，不改内容。

---

## 6. 执行的命令（脱敏、可复现）

以下为实际执行的全部命令类别；密钥值一律未读取/未输出。

**D.1（只读）**
```bash
date -u +"%Y-%m-%dT%H:%M:%SZ"; date
ps -eo pid,etime,cmd | grep -E "node|npm" | grep -v grep
stat -c "size=%s mtime=%y mode=%a owner=%U:%G" /workspace/apps/nexora-data/nexora.db
sha256sum /workspace/apps/nexora-data/nexora.db
ls -la /workspace/apps/nexora-data
sha256sum /workspace/apps/nexora-test/.env ; stat -c "..." /workspace/apps/nexora-test/.env ; wc -l < .../.env
find /workspace/apps/nexora-test/src -type f | wc -l ; find .../test -type f | wc -l
df -h /workspace ; du -sh /workspace/apps/nexora-test
python3  # 只读连接：PRAGMA user_version / 逐表 count（mode=ro）
```

**D.2（新建文件）**
```bash
mkdir -p /workspace/backups && chmod 700 /workspace/backups
tar -czf /workspace/backups/nexora-test-full-$TS.tar.gz -C /workspace/apps nexora-test
chmod 600 /workspace/backups/nexora-test-full-$TS.tar.gz
cp -p /workspace/apps/nexora-test/.env /workspace/backups/nexora-test.env.$TS
chmod 600 /workspace/backups/nexora-test.env.$TS
python3  # sqlite3.connect('file:...nexora.db?mode=ro'); src.backup(dst) -> /workspace/backups/nexora-data-$TS.db
chmod 600 /workspace/backups/nexora-data-*.db*
gzip -t <tar> ; tar -tzf <tar> | wc -l ; sha256sum /workspace/backups/*
```

**D.3（新建目录 + 上传）**
```bash
# 本地
tar -czf - src/database/driver test/driver-{contract,errors,hardening,selection,transaction}.test.js \
    package.json package-lock.json src/database/index.js src/config/index.js src/app.js README.md .env.example \
  | ssh -i ~/.ssh/lxi_workbuddy_ed25519 -p 2222 alexmike@panel.lxi.be \
      'mkdir -p /workspace/staging/nexora-stage3 && tar -xzf - -C /workspace/staging/nexora-stage3'
# 远端校验
cd /workspace/staging/nexora-stage3 && find . -type f | sed 's|^\./||' | sort | xargs sha256sum
```

**复核（只读）**
```bash
# 远端：重算项目 77 文件哈希，与 Phase 4.0 清单 diff -> 空
# 本地：git log --all -- backend/package-lock.json ; git show 58aee0d --stat ; git blame -L 10,11 .gitignore
```

---

## 7. 是否存在未完成事项

### 7.1 本批（D.1–D.3）范围内：**无**

三项均完成且校验通过，无跳过项、无部分执行。

### 7.2 本批之外（按授权边界未做，属"待授权"而非"未完成"）

| 项 | 状态 | 说明 |
|---|---|---|
| D.4 覆盖 7 个文件 + 新增 10 个 + `diagnostics.js` 移入备份 | ⏸ 待授权 | staging 已就绪，`MANIFEST.sha256` 可直接 `sha256sum -c` |
| D.5 `.env` 追加 `DB_DRIVER=node:sqlite` | ⏸ 待授权 | 仅追加 1 行；前 15 行哈希已在 §1.1 留证 |
| D.6 `rm -rf node_modules && npm ci --ignore-scripts` | ⏸ 待授权 | 必须先断言 shim 消失 |
| D.7 测试与库自检 | ⏸ 待授权 | 预期 327（326 pass + 1 skip） |
| D.8 前台限时启动 + `/health` | ⏸ 待授权 | — |
| D.9 重建 Website 任务 + 取 HTTPS 地址 | ⏸ 待授权 | HTTPS 地址仍是公网启用前的硬条件 |
| `backend/package-lock.json` 入 Git | ⏸ 待单独授权 | 核查结论见 §5，本次未 commit |
| `-wal`/`-shm` 附着文件清理 | ⏸ 建议延后 | 需停服状态下删；运行中禁删 |

### 7.3 建议的下一批授权粒度

建议 D.4–D.5 合并为一批（只改项目文件与 `.env` 一行，可 R1 回滚、可立即用 `MANIFEST.sha256` + `.env` 哈希验证），
D.6 单独一批（唯一需要网络与依赖重建的步骤），D.7–D.9 再分批。

---

**本批结束。未执行任何 D.4 及之后动作，等待下一批授权。**
