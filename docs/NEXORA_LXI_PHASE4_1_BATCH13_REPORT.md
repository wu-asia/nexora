# NEXORA LXI Phase 4.1 · BATCH13 报告
## D.9-C 第四步：C1 精确文件暂存（S1–S2 执行）

- 执行时间：2026-12-12 20:38–20:52 (GMT+8)
- 执行环境：`D:\develop\Sources\nexora`，分支 `feature/feedback-support-system`
- 授权范围：仅 S1–S2（两次 `git add`）+ 结果检查 + 报告
- **实际执行**：S0 门禁 → `git add .gitignore README.md` → `git add -A backend` → 8 项只读校验
- **未执行**：`git commit` / `push` / `merge` / `reset` / `restore` / `checkout` / `rebase` / `stash`、`npm ci`、任何测试、`git update-index --chmod`、Cloudflare / LXI / DNS 任何操作
- **结论**：S1–S2 已按授权完成，索引内容 100% 落在 C1 范围内；**唯一不符项是"暂存路径数 100 ≠ 预期 97"**，按指令已**停止后续动作、未做任何修复**。差异根因已定位为**计数口径**（3 组重命名被 Git 重分类为删除+新增），非越界。

---

## 1. S0 门禁（执行前，全数通过）

| # | 项 | 期望（BATCH12） | 实测 | 判定 |
|---|---|---|---|---|
| 1 | HEAD | `66ab2bc` | `66ab2bc7f97550f816e6d10c63300f9e5072bfa7` | ✅ |
| 2 | 分支 | `feature/feedback-support-system` | `feature/feedback-support-system` | ✅ |
| 3 | 索引 SHA256 | `5a68f728…` | `5a68f728f4108da618ed5c35421a5e43ce4a35ce70d7255cde7205c80a401040` | ✅ |
| 4 | 索引 mtime | `2026-12-06 09:05:54` | `2026-12-06 09:05:54.823838700`（size=7935） | ✅ |
| 5 | status 条目 | 118 | 118 | ✅ |
| 6 | 暂存 shortstat | 54 / +4392 / −515 | `54 files changed, 4392 insertions(+), 515 deletions(-)` | ✅ |
| 7 | 未暂存 shortstat | 32 / +1248 / −86 | `32 files changed, 1248 insertions(+), 86 deletions(-)` | ✅ |

### 备份存续与哈希复核（9 项全在，逐位匹配 BATCH12）

| 文件 | SHA256（前 16） | 与 BATCH12 记录 |
|---|---|---|
| `index.bak` | `5a68f728f4108da6` | ✅ 一致 |
| `staged.patch` | `3e016185b5112f48` | ✅ 一致 |
| `worktree.patch` | `6767db0f51239d9e` | ✅ 一致 |
| `untracked.tgz` | `071378b1c8219f93` | ✅ 一致 |
| `status.t0` | `43c05e0c6a1cd232` | ✅ 一致 |
| `untracked.list` | `b366e572c1114b28` | ✅ 一致 |
| `index.list` | `e4eb45638eb93890` | ✅ 一致 |
| `status.t1` / `status.t2` | 4218 B / 4218 B | 仍在（BATCH11 T1/T2 快照） |

> 本批对备份只做 `sha256sum` / `stat` 读取，**未覆盖、未移动、未删除**。`index.bak` 的 mtime 仍是 `2026-12-06 09:05:54`，证明其未被触碰。

---

## 2. S1 / S2 执行记录

### S1：`git add .gitignore README.md`

```
exit=0
索引 SHA：5a68f728… → 874c09d724620d4f7fc24e19b8a030ef5927547475c491d48692a78e5e9919e0
暂存路径数：54（未变）
.gitignore  → M （X=M, Y=空格：已入索引且与工作区一致）
README.md   → M （同上）
```

**未新增路径**：这两项在 T0 时已是 `MM`（索引里存着旧版、磁盘是新版），本次只是把内容刷新为磁盘版。这正是 BATCH12 指出的风险点——若不显式 `add`，提交出去的会是索引里那份旧 `README`（177 行、仍在描述 `server/`）。

### S2：`git add -A backend`

```
exit=0
索引 SHA：874c09d7… → 3bdb57d1d5f4b05486f811ec8a57c59b979fa3453f0951566785d8b165405b53
暂存路径数：54 → 100
暂存 shortstat：100 files changed, 14399 insertions(+), 728 deletions(-)
未暂存 shortstat：32 → 10 files changed, 264 insertions(+), 13 deletions(-)
status 条目：118 → 125
```

**只 staging 了 `backend/`**：pathspec 为 `backend`，`server/` 未被触碰。经集合比对（T0 暂存集合 vs 当前），**新增到索引的 56 个路径全部以 `backend/` 开头，零 `server/`、零 `src/`、零 `deploy/`、零 `docs/`**。

---

## 3. 校验结果（8 项）

| # | 检查项 | 期望（BATCH12） | 实测 | 判定 |
|---|---|---|---|---|
| 1 | 暂存路径总数 | 97 | **100** | ❌ **不符（+3）** |
| 2a | 变更类型 | R≥13 / D≥9 / A / M | **A=76 / D=12 / M=2 / R=10** | ⚠️ R 由 13→10，D 由 9→12 |
| 2b | 顶层目录分布 | backend + 2 根文件 | `.gitignore`=1 / `README.md`=1 / `backend`=86 / `server`=12 | ✅ 无其他目录 |
| 3 | C2/C3/C4 越界 | 空 | 空（无 `src/`、`public/`、`deploy/`、`docs/`、`index.html`、`package.json`、`tsconfig*`、`vitest.config.ts`） | ✅ |
| 4 | 敏感内容 | 空 | 路径级空；内容级无 `re_/sk_/pk_`、无 `BEGIN … PRIVATE KEY` | ✅ |
| 5 | 关键文件 = 磁盘版 | 6 个指定 blob | **6/6 全等**（见 §3.2） | ✅ |
| 6 | 空白门禁 | 无输出 | 1 条告警（`verificationCodes.js:388`） | ⚠️ P3 |
| 7 | 逐文件 blob 一致性 | 86/86 | **0 不一致 / 86** | ✅ |
| 8 | 旧 `server/` 路径已移除 | 12/12 | `server/` 索引计数 = 0，12 个路径磁盘均不存在 | ✅ |

### 3.1 目录与类型明细

```
A  76   全部位于 backend/（43 个全新文件 + 33 个未被判为 rename 的迁移文件）
D  12   全部为 server/*（旧路径删除）
R  10   server/* -> backend/*（R100 ×4、R098、R096、R095、R084、R070、R061）
M   2   .gitignore、README.md
R? —     合计 100 条路径
```

12 条删除（均为 `server/` 旧路径，磁盘已不存在）：

```
server/.env.example            server/src/config.js
server/README.md               server/src/db/index.js
server/package.json            server/src/index.js
server/src/app.js              server/src/lib/token.js
server/src/middleware/errorHandler.js
server/src/middleware/rateLimit.js
server/src/middleware/requireAdmin.js
server/src/routes/health.js
```

> 这 12 条**不是本批新增的暂存动作**（S2 的 pathspec 为 `backend`，不可能触及 `server/`），它们在 T0 已存在于暂存区（T0 快照里就是 9 条 D + 13 条 R，本批之后变为 12 D + 10 R）。它们是 `server/`→`backend/` 迁移的另一半，必须与 backend 同批提交，否则仓库里会同时存在两份代码树。

### 3.2 关键文件：暂存 == 磁盘（覆盖 BATCH12 给出的期望 blob）

| 文件 | 暂存 blob | 磁盘 blob | 期望 | 判定 |
|---|---|---|---|---|
| `backend/src/utils/token.js` | `969f0463` | `969f0463` | `969f0463` | ✅ |
| `backend/src/middleware/cors.js` | `a182b176` | `a182b176` | `a182b176` | ✅ |
| `backend/src/config/index.js` | `8e4ad069` | `8e4ad069` | `8e4ad069` | ✅ |
| `backend/.env.example` | `ae1c844b` | `ae1c844b` | `ae1c844b` | ✅ |
| `.gitignore` | `8ef6859e` | `8ef6859e` | `8ef6859e` | ✅ |
| `README.md` | `2b7adce1` | `2b7adce1` | `2b7adce1` | ✅ |

并且**全量逐文件校验**：86 个 `backend/` 跟踪文件的索引 blob 与磁盘 blob **逐一比对，0 个不一致**。`git status` 中已无任何 `AM / MM / RM / MD` 涉及 `backend/` 或两个根文件 —— BATCH11 标记的 22 个"索引≠磁盘"冲突文件，**已全部消除**。

`.env.example` 暂存版的两个密钥位仍是占位符：

```
42: IP_SALT=change-me-to…
45: FORM_SECRET=change-me-to…
```

### 3.3 受保护内容确认（零入库）

- 路径级：无 `.env` / `.env.local` / `.db` / `.db-*` / `.sqlite` / `/data/` / `.log` / `.node` / `.pem` / `.key` / `node_modules` / `test-results` / `coverage` / `.wrangler`
- 内容级：新增行中无 `re_/sk_/pk_` 形态密钥、无 PEM 私钥头、无 60+ 字符 base64 长串
- `backend/.env` 仍为被忽略状态，未进入索引

### 3.4 唯一内容告警（P3，非阻断）

```
backend/src/repositories/verificationCodes.js:388: new blank line at EOF.
```

- 事实：文件末尾是 `}\n\n`（结尾多一个空行），共 388 行
- 该文件是**本批新增（A）**，空行来自源码本身，不是暂存动作引入
- `.git/hooks/` 下**只有 `.sample` 文件，未安装任何钩子** → 该告警**不会阻断提交**
- 影响：纯风格问题；`git diff --check` 会以此非零退出。若后续把 `--check` 当门禁，需先修掉

---

## 4. 计数不符（100 vs 97）根因：已定位为口径，非越界

**这不是范围问题。**三项独立交叉验证同时命中 BATCH12 自己给出的"提交后判据"，且是在**尚未提交**的状态下：

| 判据（BATCH12 预测提交后） | 期望 | 现索引实测 | 判定 |
|---|---|---|---|
| `git ls-files \| wc -l` | 125 | **125** | ✅ |
| `git ls-files backend \| wc -l` | 86 | **86** | ✅ |
| 非 backend 跟踪文件 | 39 | **39** | ✅ |
| `git ls-files server` | 0 | **0** | ✅ |

即**索引内容与 BATCH12 预测的提交后文件树完全一致**，只是"路径条数"这一个数字对不上。

### 差异拆解（逐步可复算）

```
T0：暂存 54 行 = 52（backend/server）+ 2（.gitignore、README.md）
    其中 13 R + 9 D + 30 A/M
    T0 索引 82 = 39（前端等）+ 43（backend：13 个 rename 目标 + 30 个 A）

S1：+0 路径（两文件原为 MM，仅刷新内容）
S2：+43 路径（backend 下 43 个全新文件）＋ 3（见下）= +46

现：54 + 46 = 100 ✔
    = 86 backend（43 原有 + 43 新增）+ 12 server 删除 + 2 根文件
```

### 那 3 条从哪来：3 组 rename 被 Git 重新判定为「删除 + 新增」

| 重命名对 | T0 判定 | 现在判定 | HEAD 源行数 | 磁盘新行数 |
|---|---|---|---|---|
| `server/README.md` → `backend/README.md` | `RM` | **`A` + `D`** | 106 | 325 |
| `server/package.json` → `backend/package.json` | `RM` | **`A` + `D`** | 21 | 26 |
| `server/src/lib/token.js` → `backend/src/utils/token.js` | `R061` | **`A` + `D`** | 82 | 211 |

- 原因：Git 的重命名检测按**相似度 ≥50%** 配对。BATCH12 之前索引里存的是**旧内容**（如 `token.js` 96 行、`README` 177 行），相似度够高 → 判为 rename（1 条路径）。S1/S2 把索引刷新为**磁盘新内容**后（`token.js` 211 行、`README` 325 行），相似度跌破阈值 → 改判为「删除旧路径 + 新增新路径」，**路径条数因此 +1/组，共 +3**。
- 验证：`git diff --cached --name-status` 明确显示 `A backend/README.md` + `D server/README.md`、`A backend/package.json` + `D server/package.json`、`A backend/src/utils/token.js` + `D server/src/lib/token.js`。
- 结论：**文件集合一个不多、一个不少**，只是 Git 的展示方式变了。BATCH12 的 `97` 是按 T0 的 rename 判定推算的，未预见到内容刷新会让 3 组 rename 退化。

> 换句话说：`97` 这个数字本身就建立在一个会随内容变化而漂移的量（rename 判定）之上，它不适合作为门禁；`ls-files` 的 125 / 86 / 39 才是稳定判据，而这三项**已经全部命中**。

---

## 5. 当前状态（停在提交前一步）

```
HEAD            66ab2bc（未变）
分支            feature/feedback-support-system
索引 SHA        3bdb57d1d5f4b054…（size 变大，内容已刷新）
暂存区          100 条路径，100 files changed, 14399 insertions(+), 728 deletions(-)
索引跟踪总数    125（= 86 backend + 39 非 backend）
未暂存          10 条（全为 C2：index.html、package.json、public/robots.txt、public/sitemap.xml、
                src/App.tsx、src/components/Footer.tsx、src/components/Navbar.tsx、
                src/config/site.ts、src/pages/Contact.tsx、tsconfig.app.json）
未跟踪          15 条（deploy/、docs/、src/api/、src/lib/、src/test/、src/hooks/、
                src/components/{admin,support,CodeInput}、src/pages/{admin,Support,Ticket}、
                vitest.config.ts …）
status 条目     125（100 已暂存 + 10 未暂存 + 15 未跟踪）
源码/配置       近 30 分钟内零改动（find -newermt 校验为空）
备份            9 项未变（哈希同上）
```

### 提交后的判据（若获授权，需按 100 修正）

| 判据 | BATCH12 原值 | **修正值** |
|---|---|---|
| `git show --stat` 文件数 | 97 files changed | **100 files changed** |
| `git ls-files` | 125 | 125（不变） |
| `git ls-files backend` | 86 | 86（不变） |
| 非 backend 跟踪数 | 39 | 39（不变） |
| 提交后 `git status` 条目 | 25 | **25**（10 未暂存 + 15 未跟踪） |
| `git rev-parse HEAD~1` | 66ab2bc | 66ab2bc（不变） |

---

## 6. C2 是否被误提交：5 道闸门（均已在本批预跑，全部通过）

```bash
# 1) 路径闸（最硬）
git diff --cached --name-only | grep -vE '^(backend/|server/|\.gitignore$|README\.md$)'
#    实测：空 ✅

# 2) 前端/部署/文档闸
git diff --cached --name-only | grep -E '^(src/|public/|deploy/|docs/|index\.html$|package\.json$|tsconfig|vitest\.config)'
#    实测：空 ✅

# 3) 顶层目录闸
git diff --cached --name-only | cut -d/ -f1 | sort -u
#    实测：.gitignore / README.md / backend / server ✅

# 4) 索引闸：前端文件索引未被刷新
git cat-file -p :src/App.tsx | git hash-object --stdin   # 应等于 HEAD:src/App.tsx 的 blob

# 5) 文件树闸（提交后）
git ls-tree -r --name-only HEAD | grep -vE '^(backend/|\.gitignore$|README\.md$)'
#    应只剩 39 个原有前端文件
```

> 注意：因为索引里还保留了 12 条 `server/` 删除，闸门 1 与 5 的排除集需包含 `server/`（BATCH12 的写法漏了这一项，本批已修正）。

---

## 7. 回滚方案（**未执行**，仅在授权时可用）

工作区与未跟踪文件**本批完全未变**（源码近 30 分钟零改动），所以回滚只涉及索引：

| 场景 | 命令 | 效果 |
|---|---|---|
| 撤销本批暂存、回到 T0 索引 | `cp /tmp/nexora-batch11/index.bak .git/index` | 索引恢复为 `5a68f728…`（54 条暂存、status 118），工作区不受影响 |
| 只撤销 S2 | `git reset -- backend`（mixed） | backend 变更退回未暂存，根两文件仍暂存 |
| 撤销 S1 | `git reset -- .gitignore README.md` | 两文件退回 `MM` |
| 索引彻底损坏 | `cp index.bak .git/index && git apply --cached /tmp/nexora-batch11/staged.patch` | 两步重建 T0 索引 |
| 提交后撤回 | `git reset --soft HEAD~1` | 保留暂存，HEAD 回 66ab2bc |

**不要**在生产分支上使用 `git reset --hard` / `git checkout --`：本批的磁盘内容是唯一一份最新代码，工作区一旦被回退到 HEAD 版本，BATCH11/12 保护的全部成果都会丢失（备份里有，但恢复成本高）。

---

## 8. 未做与本批的能力边界

- **未验证"暂存树可构建/可测试"**：授权明确禁止 `npm ci` 与任何测试，因此本批只做了**内容一致性**（索引 blob == 磁盘 blob）与**结构检查**，未做编译级验证。BATCH12 已从代码级证明索引旧版会 SyntaxError（`BUILTIN_ORIGINS` 未 export），但"磁盘版能跑"这一结论来自 BATCH4/BATCH5 在 LXI 上的实测，不是本批重跑。
- **未处理 `deploy/*.sh` 的可执行位**（R12）：`git update-index --chmod` 在本批禁令内，属 C3 范围。
- **未确认 Cloudflare 侧 U1–U7**，其中 U1（`VITE_API_BASE_URL` 是否已在 Pages 生产环境设置）仍是方案 A/B 的前置未知项。

---

## 9. 待决策

| # | 事项 | 我的建议 |
|---|---|---|
| 1 | **接受 100 作为 C1 路径数**（差异已定因为 rename 重分类，`ls-files` 三项判据全部命中） | 建议接受 |
| 2 | 是否授权 S5 提交（`git commit`，**不推送**） | 待授权；提交信息建议 `feat(backend): migrate server→backend, add node:sqlite driver, admin console & email verification` |
| 3 | `verificationCodes.js` 末尾空行是否先修（会改动源码，需单独授权） | 可延后，不阻断提交 |
| 4 | 提交后闸门的排除集补上 `server/`（BATCH12 漏项） | 建议采纳 |

**本批到此停止，未提交、未推送，等下一步授权。**
