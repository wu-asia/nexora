# NEXORA — LXI Phase 4.1 / BATCH 11

## D.9-C 第二步：Git 索引一致性修复准备（只读）

| 项目 | 值 |
|---|---|
| 生成时间 | 2026-12-12 20:23 (+08:00) |
| 仓库 | `D:\develop\Sources\nexora` |
| 分支 | `feature/feedback-support-system`（**无上游**） |
| HEAD | `66ab2bc7f97550f816e6d10c63300f9e5072bfa7` |
| 索引 SHA-256 | `5a68f728f4108da618ed5c35421a5e43ce4a35ce70d7255cde7205c80a401040` |
| 索引 mtime | `2026-12-06 09:05:54`（此后未再写过索引） |
| 工作区条目 | 118（暂存 54 / 未暂存 32 / 未跟踪 54 条目＝102 文件） |
| 本批 Git 写操作 | **0**（无 add / commit / push / merge / reset / checkout / restore / rebase / stash） |

**执行边界确认**：本批只在仓库**外**（`/tmp/nexora-batch11/`）生成备份副本；仓库内 `.git/index`、工作区文件、源码、配置、数据库一律未写、未删、未覆盖。未访问 Cloudflare / LXI / DNS，未调用任何业务接口，未输出任何密钥值。

---

## 0. 结论速览

1. **22 个冲突文件全部判定为「提交磁盘版（DISK）」**，无一个「无法判断」；证据是三重独立链条（索引一次性写入时间 + 磁盘 mtime 顺序 + 5 个最新改动文件与 LXI 生产副本 **sha256 逐一相同**）。
2. **不存在"索引里有、磁盘上丢了"的内容**。唯一看起来像丢失的 `admins.js` `listAudit` / `insertAudit` 段，实为磁盘版**超集**（新增 `action/from/to` 过滤与 `revokeSession`），已在 `services/adminManagement.js`、`routes/adminConsole.js` 中确认存在对应调用。
3. **备份方案已实际演练成功**：索引副本 + 暂存区/工作区 binary patch + 未跟踪文件 tar 包，共 6 件产物在 `/tmp/nexora-batch11/`；两份 patch 的**反向可还原性校验均 PASS**（`git apply --check --reverse`，只校验不写入）。
4. **备份窗口内 0 文件发生变化**：T0/T1 两次快照的 status 字节级相同（diff 行数 0）、index SHA 相同、两段 shortstat 相同、HEAD 相同。
5. **根 `package.json` 的自引用依赖是工作区新增的（HEAD 里没有）**，属误加，必须在 C2 提交前删除；它会让 npm 把项目自己装成依赖（`node_modules/nexora-website → 项目根` 符号链接已存在）。
6. **`backend/package-lock.json` 与 `package.json` 完全一致**（lockfileVersion 3，deps 3/3、optional 1/1、名称/版本/范围全同，108 个 package 条目），可直接入库。
7. **C1–C4 = 95 / 39 / 8 / 22 = 164 个文件**（BATCH10 的 "backend 43" 是**未跟踪文件数**，不是批次全量，本批已更正）。
8. **新发现：`deploy/*.sh` 会以 100644 入库**（`core.filemode=false`，索引内 0 个 100755），必须 `git update-index --chmod=+x`，否则部署脚本丢失可执行位。

---

## 第一部分：状态保护

### 1.1 状态复核（与 BATCH10 完全一致，无漂移）

```
HEAD                     66ab2bc7f97550f816e6d10c63300f9e5072bfa7
branch                   feature/feedback-support-system（无 upstream）
index sha256             5a68f728…a401040     size=7935  mtime=2026-12-06 09:05:54
status 条目              118
暂存区（HEAD→索引）       54 files changed, 4392 insertions(+), 515 deletions(-)
工作区（索引→磁盘）       32 files changed, 1248 insertions(+), 86 deletions(-)
索引条目总数              82
HEAD 树条目总数           61
```

> 82 − 61 = 21 的差额正是"删除 9 个 `server/` 旧文件 + 净增 30 个新文件"的结果，与暂存区改动自洽。

### 1.2 完整清单（按状态分组，合计 118 条目 / 164 文件）

| 状态码 | 含义 | 条目数 | 说明 |
|---|---|---|---|
| `MM` | 暂存有改动 + 工作区又改 | 2 | `.gitignore`、`README.md` |
| `AM` | 新增已暂存 + 工作区又改 | 14 | 后端主体（app/config/controllers/db/middleware/repos/services/utils/tests） |
| `RM` | 重命名已暂存 + 新路径又改 | 6 | 6 个 `server/* → backend/*` |
| `A ` | 新增已暂存，工作区一致 | 16 | 无需动作 |
| `R ` | 重命名已暂存，工作区一致 | 7 | 无需动作 |
| `D ` | 删除已暂存 | 9 | `server/` 旧文件，无需动作 |
| ` M` | 仅工作区改动 | 10 | 前端 `src/**`、`index.html`、`package.json`、`tsconfig.app.json`、`public/*` |
| `??` | 未跟踪 | 54 条目 / **102 文件** | 展开后：backend 43、src 29、docs 22、deploy 8 |

- **已暂存（54）** = 16 `A` + 14 `AM` + 7 `R` + 6 `RM` + 9 `D` + 2 `MM`
- **未暂存（32）** = 2 `MM` + 14 `AM` + 6 `RM` + 10 ` M`
- **未跟踪（54 条目 / 102 文件）**：其中 `backend/src/database/driver/`（5）、`deploy/`（8）、`docs/`（22）、`src/api/`（5）、`src/components/admin/`（1）、`src/components/support/`（3）、`src/lib/`（3）、`src/pages/admin/`（9）、`src/test/`（1）为目录条目，展开后共 102 个文件。

**重命名（13 项，全部已暂存）**

| 旧路径 | 新路径 | 状态 |
|---|---|---|
| `server/.gitignore` | `backend/.gitignore` | R（内容未变） |
| `server/README.md` | `backend/README.md` | RM |
| `server/package.json` | `backend/package.json` | RM |
| `server/scripts/backup.sh` | `backend/scripts/backup.sh` | R（内容未变） |
| `server/src/db/migrations/001_init.sql` | `backend/src/database/migrations/001_init.sql` | R（内容未变） |
| `server/src/routes/admin.js` | `backend/src/routes/admin.js` | R（内容未变） |
| `server/src/routes/contact.js` | `backend/src/routes/contact.js` | RM |
| `server/src/lib/token.js` | `backend/src/utils/token.js` | RM |
| `server/src/lib/validate.js` | `backend/src/utils/validate.js` | R（内容未变） |
| `server/test/api.test.js` | `backend/test/api.test.js` | RM |
| `server/test/rateLimit.test.js` | `backend/test/rateLimit.test.js` | RM |
| `server/test/token.test.js` | `backend/test/token.test.js` | R（内容未变） |
| `server/test/validate.test.js` | `backend/test/validate.test.js` | R（内容未变） |

**删除（9 项，全部已暂存）**：`server/.env.example`、`server/src/app.js`、`server/src/config.js`、`server/src/db/index.js`、`server/src/index.js`、`server/src/middleware/errorHandler.js`、`server/src/middleware/rateLimit.js`、`server/src/middleware/requireAdmin.js`、`server/src/routes/health.js`。

### 1.3 备份方案（已演练，产物在仓库外）

设计原则：**不把备份写进仓库**（否则会污染 status，且 `.git` 内写入属于改索引目录），全部落在 `/tmp/nexora-batch11/`；仓库侧只读。

| # | 产物 | 大小 | SHA-256 前 16 位 | 用途 |
|---|---|---|---|---|
| 1 | `index.bak`（`.git/index` 的 `cp -p` 副本） | 7.8 KB | `5a68f728f4108da6` | 索引二进制原样回灌 |
| 2 | `index.list`（`git ls-files -s`） | 6.2 KB / 82 行 | — | 索引的**文本**视图，可人工比对、可脚本重建 |
| 3 | `staged.patch`（`git diff --cached --binary`） | 184 297 B | `3e016185b5112f48` | 54 个暂存改动的**完整可逆**快照（含二进制） |
| 4 | `worktree.patch`（`git diff --binary`） | 91 868 B | `6767db0f51239d9e` | 32 个未暂存改动的完整可逆快照 |
| 5 | `untracked.list` + `untracked.tgz` | 3.5 KB / 285 784 B（102 文件） | `071378b1c8219f93` | 102 个未跟踪文件的 tar 包，避免"未跟踪即无版本"的裸奔 |
| 6 | `status.t0`（status 原文） | 4.2 KB | `43c05e0c6a1cd232` | 变化检测基线 |

**可还原性验证（只校验，不写入）**

```
git apply --check --reverse --cached /tmp/nexora-batch11/staged.patch   → PASS
git apply --check --reverse          /tmp/nexora-batch11/worktree.patch → PASS
tar tzf /tmp/nexora-batch11/untracked.tgz | wc -l                       → 102（与清单一致）
```

`--reverse` 能通过，说明「把当前状态按 patch 反向回退」在语义上可执行 —— 即这两份 patch 确实是当前索引/工作区的**完整**表达，不是残缺片段。

**三层还原路径（按故障粒度选择）**

| 故障 | 还原动作 | 影响面 |
|---|---|---|
| 只在索引上做错（如 `git add` 了不该加的） | `cp -p /tmp/nexora-batch11/index.bak .git/index` | 索引回到 12-06 09:05 状态；工作区不动 |
| 暂存区被 `git reset` 清空 | `git apply --cached /tmp/nexora-batch11/staged.patch` | 仅重建暂存区 |
| 工作区被 `git checkout` / 误删 | `git apply /tmp/nexora-batch11/worktree.patch` | 仅重建 32 个已改动文件 |
| 未跟踪文件被误删 | `tar xzf untracked.tgz -C <repo>` | 重建 102 个未跟踪文件 |
| 全面崩溃 | 1 → 2 → 4 → 5 顺序执行 | 完整回到 T0 |

> 注：`untracked.tgz` 生成于本报告之前，因此**不含 BATCH11 报告本身**（报告是本批的产出物，不是被保护对象）。

### 1.4 备份期间是否发生变化 —— 已检测，结果 0

| 检查项 | T0（20:17:53） | T1（20:23:25） | 结果 |
|---|---|---|---|
| `git status --porcelain=v1` 原文 | 43c05e0c… | 同文件 `diff` 行数 **0** | 无变化 |
| `.git/index` SHA-256 | `5a68f728f4108da6` | `5a68f728f4108da6` | 无变化 |
| HEAD | `66ab2bc` | `66ab2bc` | 无变化 |
| 暂存 shortstat | 54 / +4392 / −515 | 54 / +4392 / −515 | 无变化 |
| 工作区 shortstat | 32 / +1248 / −86 | 32 / +1248 / −86 | 无变化 |

**结论**：备份与审计窗口内（约 5.5 分钟）无任何文件被追加修改，备份产物与当前状态严格一致。这个方法（status 原文留档 + index 哈希 + shortstat 三元组）可直接复用为后续每批提交前的**漂移门禁**。

### 1.5 未覆盖、未清理

本批**未删除任何文件**，**未覆盖任何文件**，未执行 `git clean`、未清空 `node_modules`、未动 `dist/`、未动 `.workbuddy/`。仓库内唯一新增物是本报告（`docs/NEXORA_LXI_PHASE4_1_BATCH11_REPORT.md`），属 `?? docs/` 目录条目内的正常追加。

---

## 第二部分：22 个冲突文件三方比对

### 2.1 判据说明

| 判据 | 观测 | 强度 |
|---|---|---|
| 索引写入时间 | `.git/index` 的 mtime = `2026-12-06 09:05:54`，且此后 **6 天未再写**（118 项 status 全部自该时点累积） | 强：索引是"某一瞬间"的快照 |
| 磁盘 mtime 顺序 | 22 个文件磁盘 mtime 全部 **晚于** 09:05:54（最早 10:33，最晚 12-12 10:29） | 强：磁盘是索引之后的状态 |
| 与生产副本比对 | 12-12 10:24 被改的 5 个文件，与 LXI `/workspace/apps/nexora-test` 已部署副本 **sha256 全部相同（5/5）** | 最强：磁盘版已在生产运行并通过 D.7/D.8/D.9-A 验收 |
| 内容方向 | 22 个文件的索引→磁盘 diff 全部是"功能增补/注释修订"，无回退特征 | 中强 |
| 内容完整性 | 逐条检查 86 行被删内容，无"索引独有且无处安放"的逻辑 | 强 |

> 12-12 10:24 的 5 个文件：`backend/src/config/index.js`、`backend/src/database/index.js`、`backend/package.json`、`backend/.env.example`、`backend/README.md`。本地与 LXI 副本哈希逐一相同（`67e99434…`、`988a05d8…`、`69603c63…`、`ace8dffa…`、`ac345f53…`），说明这批改动**就是 D.4 部署批次的内容本身**，不是旁支误改。

### 2.2 逐文件三方比对表

`HEAD` / `IDX` / `DISK` 为各版本 blob 哈希前 8 位；`(absent)` 表示该版本不存在。`HEAD→IDX` / `IDX→DISK` 为 numstat（新增行/删除行）。重命名行在 HEAD 列给的是**旧路径**的 blob，便于直接对照"同一份内容搬了家又改了"。★ 见 2.4。

| # | 文件 | HEAD | IDX | DISK | HEAD→IDX | IDX→DISK | 判定 |
|---|---|---|---|---|---|---|---|
| 1 | `.gitignore` | `40fea0ff` | `4f429618` | `8ef6859e` | +4/−2 | +7/−1 | **DISK** |
| 2 | `README.md` | `06909e27` | `661bc789` | `2b7adce1` | +1/−1 | +175/−25 | **DISK** |
| 3 | `backend/.env.example` | absent | `a8ab607f` | `ae1c844b` | +88（新增） | +64/−3 | **DISK** |
| 4 | `backend/README.md` | absent（旧 `server/README.md` `d11831dd`→同值） | `d11831dd` | `0d36b394` | +46/−11 | +192/−8 | **DISK** |
| 5 | `backend/package.json` | absent（旧 `server/package.json` `4c60a38d`） | `4c60a38d` | `ab667868` | +5/−3 | +4/−1 | **DISK** |
| 6 | `backend/src/app.js` | absent | `0f8a3ec8` | `edb1a6e4` | +54 | +18/−1 | **DISK** |
| 7 | `backend/src/config/index.js` | absent | `876f7791` | `8e4ad069` | +173 | +82/−0 | **DISK** ★ |
| 8 | `backend/src/controllers/feedback.js` | absent | `dc13a265` | `1396fa92` | +148 | +1/−1 | **DISK** |
| 9 | `backend/src/database/index.js` | absent | `cb4d5776` | `1a53db88` | +159 | +9/−2 | **DISK** |
| 10 | `backend/src/middleware/cors.js` | absent | `5d8988db` | `a182b176` | +81 | +12/−7 | **DISK** ★ |
| 11 | `backend/src/middleware/errorHandler.js` | absent | `602e138b` | `2ae95b1c` | +103 | +4/−0 | **DISK** |
| 12 | `backend/src/repositories/admins.js` | absent | `20cca400` | `aab4afb4` | +183 | +104/−16 | **DISK** |
| 13 | `backend/src/repositories/feedback.js` | absent | `3367386d` | `2fe16c18` | +319 | +52/−0 | **DISK** |
| 14 | `backend/src/routes/contact.js` | absent（旧 `server/…` `d78f565e`） | `d78f565e` | `d502833b` | +6/−6 | +33/−3 | **DISK** |
| 15 | `backend/src/services/support.js` | absent | `08f0d82a` | `4ce97580` | +273 | +40/−0 | **DISK** |
| 16 | `backend/src/utils/token.js` | absent（旧 `server/…` `bb185e8d`） | `bb185e8d` | `969f0463` | +23/−9 | +115/−0 | **DISK** ★ |
| 17 | `backend/src/utils/validation.js` | absent | `302a9bb8` | `13331f02` | +139 | +15/−0 | **DISK** |
| 18 | `backend/test/api.test.js` | absent（旧 `server/…` `12f695cc`） | `12f695cc` | `ab452f2e` | +6/−5 | +2/−1 | **DISK** |
| 19 | `backend/test/feedback-api.test.js` | absent | `eec0dc90` | `4728c251` | +508 | +48/−1 | **DISK** |
| 20 | `backend/test/feedback-rate-limit.test.js` | absent | `1a500947` | `80c5539b` | +140 | +2/−1 | **DISK** |
| 21 | `backend/test/infra.test.js` | absent | `655f9801` | `582e8786` | +243 | +3/−1 | **DISK** |
| 22 | `backend/test/rateLimit.test.js` | absent（旧 `server/…` `c438e42a`） | `c438e42a` | `dcf44233` | +7/−5 | +2/−1 | **DISK** |

★ = 语义敏感，建议人工过目（理由见 2.4）。共 22 行，无遗漏。

### 2.3 关键判定证据（逐类）

**(a) `admins.js` 看起来最多 —— 实为超集，非丢失**

索引版删掉了 `listAudit({limit,offset})` 与一段 `INSERT INTO admin_audit_log`，初看像"磁盘把审计功能删了"。实际：

- 磁盘版 `admins.js` 共 **25 个 export**（索引版 15 个），新增 `findAdminByEmail`、`insertAdminByEmail`、`markEmailVerified`、`listAdmins`、`updateAdminRole`、`deleteAdmin`、`countOwners`、`revokeSession`、`insertAudit`、`listAudit`。
- 磁盘版 `listAudit` 签名扩为 `{limit, offset, action, from, to}`，而索引版只有 `{limit, offset}`。
- `listAudit` 的**调用方**在 `services/adminManagement.js:154/166`、`services/adminDashboard.js:34`、`routes/adminConsole.js:266`，全部存在于磁盘且依赖扩展后的签名。

→ 索引版是"旧的小签名版本"，磁盘版是"扩展后的正式版"。**提交索引版会编译不过**（调用方传 `action/from/to`）。

**(b) `cors.js` 的 `credentials: false → true`**

删除行 `credentials: false` + 注释"never a cookie"，新增 `credentials: true` 与 `X-CSRF-Token` 允许头。这与 BATCH7/BATCH8 确认的"管理台用 HttpOnly Cookie + CSRF"完全一致，是**必需**变更。`infra.test.js` 里删除的 `assert.equal(res.headers.get("access-control-allow-credentials"), null)` 正是这条变更的对应断言更新（同一提交必须成对）。

**(c) `.gitignore` 唯一被删行是注释的改写**

`-# Lock files - let Cloudflare resolve fresh` → `+# Lock files - let Cloudflare resolve fresh (frontend only)`，并新增 `!backend/package-lock.json`。**这条否定规则是 C1 能入库 lock 文件的前提**，必须用磁盘版。

**(d) `README.md` +175/−25 是文档重写**

删除的是"占位域名 `nexora.example.com` 配置表"和"旧 contact 表单说明"，新增的是管理后台/驱动适配/邮件验证的说明。属正常文档演进。

**(e) 4 个后端测试文件的 `-1` 行删的是同一句**

`const { issueFormToken } = await import("../src/utils/token.js");` —— token.js 的导出面变化导致测试内联导入调整，属配套修改。

**(f) 无"磁盘比索引旧"的文件**

22 个文件的磁盘 mtime 全部 ≥ `2026-12-06 10:33`，无一早于索引写入时刻（09:05:54）。因此不存在"磁盘是回退版"的可能。

### 2.4 需人工确认清单（4 项，非因证据不足，而因语义敏感）

| 文件 | 需确认什么 | 我的技术判断 |
|---|---|---|
| `backend/src/utils/token.js`（96→211 行） | 新增 `verifyEmailProofToken` 的签名/过期/绑定语义；确认 `FORM_SECRET` 派生方式未弱化 | 提交 DISK（与 `contact-proof.test.js` 配套） |
| `backend/src/middleware/cors.js` | `credentials: true` 的生效范围是否只限 `BUILTIN_ORIGINS` | 提交 DISK（BATCH7/8 已核） |
| `backend/src/config/index.js`（173→255 行） | Cookie 三参默认值与 `DB_DRIVER` 校验的失败即停行为 | 提交 DISK（BATCH8 已核） |
| `backend/.env.example`（88→149 行） | 模板是否只含占位符；是否新增了会被误填的键 | 提交 DISK（已扫：无 `re_`/`sk_` 真实密钥形态） |

> 除以上 4 项外，其余 18 项为纯机械一致性修复（索引落后于磁盘），无需人工介入。

---

## 第三部分：依赖与发布检查

### 3.1 根 `package.json` 的 `"nexora-website": "file:"`

**结论：这是工作区新增的误加项，HEAD 里没有，必须在 C2 提交前删除。**

证据链：

1. `git diff package.json` 显示该行是 `+ "nexora-website": "file:",` —— **新增行**，不是既有行。
2. `git show HEAD:package.json` 中不存在该 key（只有 `name: "nexora-website"`，那是项目名，不是依赖）。
3. `node_modules/nexora-website` 已存在，为**符号链接**：`→ /d/develop/Sources/nexora`，创建于 `2026-12-06 20:16`。
4. 根 `package-lock.json`（**被 gitignore**）与 `node_modules/.package-lock.json` 中均为 `{"resolved":"","link":true}`。
5. 源码中**零引用**：`grep -rn "nexora-website" src/ backend/ vite.config.ts tsconfig*.json` → 无命中。

**影响**

| 面 | 影响 | 严重度 |
|---|---|---|
| npm 依赖图 | 项目依赖自身 → `node_modules/nexora-website` 是指回项目根的符号链接，形成自引用环 | P1 |
| Cloudflare 构建 | 根 lock 被忽略 → 构建时 `npm install` 现算；`file:` 指向**构建目录自身**，会生成回环符号链接。部分 npm 版本报 `ENOENT`/`ELOOP`，部分静默成功但增加扫描面 | P1 |
| Vite 解析 | 若有人误 `import "nexora-website"`，会解析到项目根并可能递归扫描 `dist/` | P2 |
| 当前本地 | 已装成功、`npm run build` 曾可用，故属"潜伏"而非"当前炸" | — |

**删除方案（未来批次执行，本批不改）**

```bash
# 1) 删除 package.json 中的这一行（"- \"nexora-website\": \"file:\","）
# 2) 清除已生成的符号链接
rm node_modules/nexora-website            # 仅删该符号链接，非递归、非项目目录
# 3) 一致性回归
node -e "const p=require('./package.json');if('nexora-website' in p.dependencies)process.exit(1)"
npm run build                             # 期望 dist/ 正常产出
```

> 第 2 步若担心风险，可只做第 1 步：该依赖不在源码中被引用，残留的符号链接不影响构建；但保留它会让 `npm ls` 长期报 `invalid`。

### 3.2 `backend/package-lock.json` 与 `backend/package.json`

**结论：完全一致，可直接随 C1 入库。**

| 检查项 | 结果 |
|---|---|
| `lockfileVersion` | `3`（npm ≥7 现代格式，`npm ci` 支持） |
| `lock.name` / `pkg.name` | `nexora-api` / `nexora-api` ✅ |
| `lock.version` / `pkg.version` | `2.0.0` / `2.0.0` ✅ |
| `dependencies` | 锁内 3 个（cors / dotenv / express）= 清单 3 个，缺失 0、多余 0、范围不符 0 ✅ |
| `optionalDependencies` | 锁内 1 个（better-sqlite3 ^11.10.0）= 清单 1 个 ✅ |
| `devDependencies` | 双方均为 0 ✅ |
| `packages[]` 条目 | 108 个（含传递依赖与平台二进制包） |
| 与 `.gitignore` 关系 | 被 `!backend/package-lock.json` 反忽略，`git check-ignore` 命中否定规则 → **可入库** |

**未做的事（诚实标注）**：未运行 `npm ci --dry-run` / `npm ls`，因其会触碰 `node_modules`。一致性是通过**结构解析**（比对 root 条目的三个 dependencies 映射）验证的，未做安装级验证。真正的安装级验证应放在 C1 提交后的验证环节。

### 3.3 C1–C4 文件范围复核

| 批次 | 条目数 | 展开文件数 | 与 BATCH10 的差异说明 |
|---|---|---|---|
| C1 backend | 91 | **95** | BATCH10 的 "backend 43" 仅指**未跟踪**文件；本批口径为含重命名/删除的**批次全量** 95 |
| C2 frontend | 23 | **39** | 含 `src/api`(5)、`components/admin`(1)、`components/support`(3)、`src/lib`(3)、`pages/admin`(9)、`src/test`(1) 展开 |
| C3 deploy | 1（目录条目） | **8** | 与 BATCH10 一致 |
| C4 docs | 1（目录条目） | **22** | 含 BATCH1–BATCH10 与 11 篇设计文档；本报告生成后为 23 |
| 合计 | — | **164** | 提交完成后仓库跟踪文件数：82（现有索引）+ 102（现有未跟踪）= **184** |

### 3.4 敏感文件与忽略规则（逐项实测）

| 路径 | `git check-ignore -v` 结果 | 判定 |
|---|---|---|
| `backend/.env` | `backend/.gitignore:2:.env` | 忽略 ✅ |
| `backend/.env.local` | `backend/.gitignore:3:.env.*` | 忽略 ✅ |
| `backend/.env.example` | **未被忽略**（`backend/.gitignore:4:!.env.example` 反否定） | **必须入库** ✅ |
| `deploy/env.production.example` | 未被忽略 | 必须入库 ✅ |
| `backend/package-lock.json` | `.gitignore:11:!backend/package-lock.json` | 必须入库 ✅ |
| `package-lock.json`（根） | `.gitignore:7:package-lock.json` | 忽略（设计如此，P2 见 6.3） |
| `dist` | `.gitignore:14:dist/` | 忽略 ✅ |
| `backend/data` | `backend/.gitignore:5:data/` | 忽略 ✅ |
| `.workbuddy` / `.workbuddy-ai` | `.gitignore:60` / `:59` | 忽略 ✅ |
| `.wrangler` | 目录不存在，`git check-ignore` 对目录型模式（尾斜杠）不匹配 | 建目录后生效，需在 C5 复验 |

**三个必须记住的规则脆弱点**

1. **`backend/.env.example` 可入库，靠的是 `backend/.gitignore` 第 4 行 `!.env.example`**。而根 `.gitignore` 第 42 行是 `backend/.env.*`（会命中 `.env.example`）。目前靠"更深层 .gitignore 优先"救回来 —— 一旦 `backend/.gitignore` 被删/被改，模板文件会被静默忽略。建议后续把根规则改为 `backend/.env` + `backend/.env.local`，去掉 `backend/.env.*`。
2. **`core.filemode = false`（Windows 默认）**，索引内 **0 个 100755 文件**；`deploy/restore.sh`、`deploy/smoke-test.sh`、`backend/scripts/backup.sh` 在磁盘上是 `-rwxr-xr-x`，但入库会变 `100644`。必须在 C3 显式 `git update-index --chmod=+x`。
3. **空白错误预检 = 干净**：`git diff --cached --check` 与 `git diff --check` 均无输出，不会因 whitespace 被 hook 拦。

**密钥扫描（本批复核）**

- `backend/.env.example`：无 `re_`/`sk_` 形态真实值（仅占位符）✅
- `backend/src/utils/token.js`：无硬编码 secret/salt 字面量 ✅
- 164 个待入库文件中：无 `.db` / `.log` / `.node` / `.pem` / 真实 `.env` ✅

### 3.5 Cloudflare Pages 尚未确认项（本批无法读取，需控制台或授权后确认）

| # | 未知项 | 为何关键 | 若不确认的后果 |
|---|---|---|---|
| U1 | **`VITE_API_BASE_URL` 在 Production 环境是否已设置** | 若已设为 `https://alexmike.lxi.be`，同源代理方案会被构建期变量**直接绕过**（包内写死绝对地址） | 白做一轮 Functions |
| U2 | 同一变量在 **Preview** 环境的值 | 预览部署必须为空或指向预览域，否则预览也跨站 | 预览验证结论失真 |
| U3 | **生产分支**是否为 `master` | `origin/master` 仍是 `37661e5`（旧代码、无 api 层） | 合并后线上仍是旧前端 |
| U4 | 构建命令 / 输出目录 / 根目录 | 历史提交显示是 `vite build` + `dist`，但无控制台实证 | 加 `functions/` 后可能不生效 |
| U5 | `NODE_VERSION` 是否由 `.nvmrc` 生效 | 影响 `node:sqlite` 之外的构建兼容性 | 构建随机失败 |
| U6 | Functions 配额用尽策略（fail open / closed） | 默认 fail open → `/api/*` 回落 HTML 200 | 前端 "Unexpected token '<'" |
| U7 | 自定义域 `nexora.christina.dpdns.org` 绑定的分支 | 决定 PR 合并是否立即影响生产 | 意外提前上线 |

---

## 第四部分：提交计划

### 4.0 批次顺序与前置

```
[前置 P0] ① 删除根 package.json 自引用行（3.1）  ② 决定 U1/U3（否则整条链路白做）
   ↓
C1  backend  ──▶ 验证（164→…）──▶ commit
C2  frontend ──▶ 验证 ──▶ commit
C3  deploy   ──▶ 验证（含 chmod）──▶ commit
C4  docs     ──▶ 验证 ──▶ commit
   ↓
[后续] C5 functions/ + public/_routes.json（需先解决 U3）
```

**每批统一的前置门禁（4 条，全部只读）**

```bash
git rev-parse --short HEAD                       # 记录基线
git status --porcelain=v1 | wc -l                # 记录条目数
sha256sum .git/index                             # 记录索引指纹
cp -p .git/index /tmp/nexora-batch11/index.pre-<batch>   # 批次级索引快照
```

### 4.1 C1 — backend（95 文件）

**动作**：`git add -A backend server`（`-A` 是为了把 9 个 `server/` 删除、13 个重命名一并纳入）。

**C1-A 目录迁移（22 项）** —— 13 个重命名 + 9 个删除，见 1.2 两张表，全部 `git add -A` 覆盖，无需单独操作。

**C1-B 已暂存但需刷新索引（30 项，14 `AM` + 16 `A `）**

```
backend/.env.example                     ★AM
backend/scripts/db-init.js                A
backend/src/app.js                       AM
backend/src/config/constants.js           A
backend/src/config/index.js              ★AM
backend/src/controllers/feedback.js        AM
backend/src/controllers/health.js          A
backend/src/database/index.js             AM
backend/src/database/migrations/002_feedback.sql   A
backend/src/index.js                      A
backend/src/middleware/cors.js           ★AM
backend/src/middleware/errorHandler.js     AM
backend/src/middleware/rateLimit.js        A
backend/src/middleware/requireAdmin.js     A
backend/src/repositories/admins.js        AM
backend/src/repositories/feedback.js       AM
backend/src/repositories/replies.js        A
backend/src/routes/feedback.js             A
backend/src/services/feedback.js           A
backend/src/services/support.js           AM
backend/src/utils/errors.js                A
backend/src/utils/ticketRef.js             A
backend/src/utils/validation.js           AM
backend/test/adminDisabled.test.js         A
backend/test/feedback-api.test.js         AM
backend/test/feedback-domain.test.js       A
backend/test/feedback-rate-limit.test.js  AM
backend/test/infra.test.js                AM
backend/test/schema.test.js                A
backend/test/ticketRef.test.js             A
```

**C1-C 未跟踪新增（43 文件，39 条目）**

```
backend/package-lock.json
backend/src/config/emailDomains.js
backend/src/controllers/auth.js
backend/src/database/driver/builtin.js
backend/src/database/driver/contract.js
backend/src/database/driver/errors.js
backend/src/database/driver/index.js
backend/src/database/driver/native.js
backend/src/database/migrations/003_email_verification.sql
backend/src/database/migrations/004_admin_console.sql
backend/src/middleware/adminRoles.js
backend/src/middleware/adminSession.js
backend/src/repositories/adminLoginCodes.js
backend/src/repositories/emailPolicy.js
backend/src/repositories/verificationCodes.js
backend/src/routes/adminAuth.js
backend/src/routes/adminConsole.js
backend/src/routes/auth.js
backend/src/services/adminAuth.js
backend/src/services/adminDashboard.js
backend/src/services/adminMail.js
backend/src/services/adminManagement.js
backend/src/services/adminTickets.js
backend/src/services/audit.js
backend/src/services/emailVerification.js
backend/src/services/mailer.js
backend/src/utils/emailDomain.js
backend/test/admin-auth.test.js
backend/test/admin-dashboard.test.js
backend/test/admin-mail.test.js
backend/test/admin-management.test.js
backend/test/admin-permissions.test.js
backend/test/admin-tickets.test.js
backend/test/contact-proof.test.js
backend/test/driver-contract.test.js
backend/test/driver-errors.test.js
backend/test/driver-hardening.test.js
backend/test/driver-selection.test.js
backend/test/driver-transaction.test.js
backend/test/email-domain.test.js
backend/test/email-rate-limit.test.js
backend/test/email-resend.test.js
backend/test/email-verification.test.js
```

**C1 提交后验证（7 条，逐条有明确期望值）**

```bash
# 1) 索引 == 磁盘（backend 无未暂存改动）
git diff --stat -- backend server            # 期望：空
# 2) 暂存 == 磁盘（无 AM/MM 残留）
git status --porcelain=v1 | grep -E "^(AM|MM|RM)"   # 期望：空
# 3) 敏感文件零入库
git diff --cached --name-only | grep -E "(^|/)\.env$|\.db$|\.log$|/data/"  # 期望：空
# 4) 文件数与预期一致
git diff --cached --name-only | wc -l        # 期望 95（若 git 将重命名拆算则为 95±0，重命名计 1）
# 5) 空白门禁
git diff --cached --check                    # 期望：无输出
# 6) 安装与测试（可复现依赖 → 327 = 326 pass + 1 skip + 0 fail）
cd backend && npm ci --ignore-scripts && npm test
# 7) 驱动专项
cd backend && npm run test:drivers           # 期望：全通过
```

### 4.2 C2 — frontend（39 文件）

**前置（P0）**：删除根 `package.json` 的 `"nexora-website": "file:"` 行。

**动作**：`git add -A src index.html package.json tsconfig.app.json vitest.config.ts public`

```
index.html                               M
package.json                             M  ★（先删自引用）
public/robots.txt                        M
public/sitemap.xml                       M
tsconfig.app.json                        M
vitest.config.ts                        ??
src/App.tsx                              M
src/components/Footer.tsx                M
src/components/Navbar.tsx                M
src/config/site.ts                       M
src/pages/Contact.tsx                    M
src/api/admin.ts / admin.test.ts / auth.ts / feedback.ts / feedback.test.ts   ??×5
src/components/CodeInput.tsx             ??
src/components/admin/AdminLayout.tsx     ??
src/components/support/EmailVerificationCard.tsx / StatusBadge.tsx / TicketThread.tsx  ??×3
src/hooks/useEmailVerification.ts        ??
src/lib/ticketCredentials.ts / ticketCredentials.test.ts / ticketFormat.ts     ??×3
src/pages/Support.tsx / Support.test.tsx / Ticket.tsx / Ticket.test.tsx       ??×4
src/pages/admin/AdminAdmins / AdminAudit / AdminDashboard / AdminLogin / AdminLogin.test
              / AdminMail / AdminTickets / AdminTickets.test / AdminUsers          ??×9
src/test/setup.ts                        ??
```

**C2 提交后验证**

```bash
node -e "const p=require('./package.json');if('nexora-website' in p.dependencies){console.error('自引用仍在');process.exit(1)}"
grep -c '"nexora-website"' package.json       # 期望 0（name 字段不含引号+冒号，不误伤）
npm run build                                 # 期望：dist/ 产出，无 TS 报错
npx tsc -p tsconfig.app.json --noEmit         # 期望：0 error（test 已被 exclude）
npx vitest run                                # 期望：前端 7 个测试文件全通过
git diff --cached --name-only | grep -E "\.env|\.db$|dist/"   # 期望：空
```

### 4.3 C3 — deploy（8 文件）

**动作**：`git add -A deploy` 后**必须**补执行：

```bash
git update-index --chmod=+x deploy/restore.sh deploy/smoke-test.sh
git ls-files -s deploy | awk '$1=="100755"{print $4}'   # 期望：列出上述 2 个
```

```
deploy/README.md
deploy/backup.py
deploy/env.production.example     （占位符已核，无真实密钥）
deploy/nexora-api.service
deploy/nexora-backup.service
deploy/nexora-backup.timer
deploy/restore.sh                 ← 需 +x
deploy/smoke-test.sh              ← 需 +x
```

**C3 验证**

```bash
bash -n deploy/restore.sh deploy/smoke-test.sh      # 语法检查
python -m py_compile deploy/backup.py 2>/dev/null || python3 -m py_compile deploy/backup.py
git ls-files -s deploy | awk '{print $1, $4}'       # 期望 2×100755 + 6×100644
```

### 4.4 C4 — docs（22 → 23 文件）

**动作**：`git add -A docs`

**C4 验证**

```bash
git diff --cached --name-only | grep -Ei "\.env$|\.db$|token=|secret=|password=" # 期望：空
git diff --cached --numstat | awk '{a+=$1;d+=$2} END{print "+"a"/-"d}'
```

> 已知 P3：`docs/` 中含 `ADMIN_OWNER_EMAIL` 明文（历史上已属公开信息），本批不处理。

### 4.5 明确「不提交」清单

| 项 | 原因 |
|---|---|
| `backend/.env` | 真实生产密钥（含 `IP_SALT`/`FORM_SECRET`/`RESEND_API_KEY`） |
| `backend/data/`、`*.db`、`*.db-wal`、`*.db-shm` | 数据库与运行态 |
| `dist/`、`node_modules/`（根与 backend） | 构建产物与依赖 |
| 根 `package-lock.json` | `.gitignore` 显式忽略（设计：让 Cloudflare 现算） |
| `.workbuddy/`、`.workbuddy-ai/` | 本地代理工作区数据 |
| `.wrangler/` | 本地 CF 缓存（当前不存在） |
| `*.log`、`*.tsbuildinfo` | 运行/编译中间物 |
| `functions/`、`public/_routes.json` | **尚不存在**，属 C5（需先解决 U3） |

### 4.6 批次回滚矩阵

| 阶段 | 回滚动作 | 代价 |
|---|---|---|
| `git add` 后、commit 前 | `git reset`（mixed，仅重建索引，工作区保留） | 秒级，零丢失 |
| commit 后、push 前 | `git reset --soft HEAD~1` | 秒级，改动留在暂存区 |
| push 后、合并前 | 新提交反向修正（不改写已推送历史） | 一次额外提交 |
| 索引彻底坏掉 | `cp -p /tmp/nexora-batch11/index.bak .git/index` | 回到 12-06 09:05 索引 + 87 patch 重建 |

---

## 5. 风险登记（本批新增）

| # | 风险 | 级别 | 处置 |
|---|---|---|---|
| R12 | `deploy/*.sh` 以 100644 入库，部署脚本在 Linux 上不可执行 | P1 | C3 阶段 `git update-index --chmod=+x` |
| R13 | 根 `.gitignore` 的 `backend/.env.*` 会命中 `.env.example`，目前靠 `backend/.gitignore:4:!.env.example` 兜住 | P2 | 后续把根规则收窄为 `backend/.env` + `backend/.env.local` |
| R14 | 根 `package.json` 自引用依赖（工作区新增，HEAD 无） | P1 | C2 前删除（3.1） |
| R15 | 22 个文件"索引≠磁盘"，直接 commit 会提交出不可运行的树 | **P0** | C1–C4 全部先 `git add -A` 刷新 |
| R16 | `.wrangler` 忽略规则对目录型模式有效，但当前无目录、`check-ignore` 无法证伪 | P3 | C5 建目录后复验 |
| R17 | `lint` 脚本指向不存在的 eslint（无配置无依赖） | P3 | 不作发布门禁 |

---

## 6. 本批未做 / 待人工决策

1. **未执行任何 Git 写操作** —— 无 `add`/`commit`/`push`/`merge`/`reset`/`checkout`/`restore`/`rebase`/`stash`。
2. **未修改** 根 `package.json` 自引用行（方案已给，等授权）。
3. **未删除** `node_modules/nexora-website` 符号链接。
4. **未运行** `npm ci` / `npm test` / `npm run build`（均会触碰 `node_modules` 或产出 `dist/`）。
5. **未访问** Cloudflare / LXI / DNS，U1–U7 仍未确认。
6. **未清理** 备份产物（`/tmp/nexora-batch11/` 保留，供下一批直接复用）。

**待批决策**：① 是否执行 P0 前置（删自引用行 + 确认 U1/U3）；② 是否按 C1→C2→C3→C4 顺序授权提交；③ 是否接受 `deploy/*.sh` 的 chmod 处理方式；④ 是否允许后续把 `functions/` + `_routes.json` 作为 C5。
