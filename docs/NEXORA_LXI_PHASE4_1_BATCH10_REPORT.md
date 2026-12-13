# Nexora LXI · Phase 4.1 · BATCH 10 报告
## D.9-C 第一步：生产部署前 Git 与发布路径审计（只读）

- **执行时间**：2026-12-12 20:09 – 21:05 GMT+8
- **分支 / HEAD**：`feature/feedback-support-system` / `66ab2bc7f97550f816e6d10c63300f9e5072bfa7`
- **性质**：**全程只读**。未执行 `git add / commit / push / merge / reset / checkout / rebase`；未修改任何源码、配置、环境变量、数据库；未操作 Cloudflare / LXI 面板 / DNS；未触发任何业务接口、验证码或邮件；未输出密钥、Token 或敏感配置值。
- **实际动作**：`git status` / `branch -vv` / `rev-parse` / `log` / `diff --name-status` / `check-ignore` / `ls-files` / **一次只读 `git ls-remote`**（用于验证远端真实状态，不写任何东西）；Cloudflare 官方文档 2 篇（Preview Deployments / Rollbacks）。
- **本批唯一产出**：本报告文件。

---

## 0. 结论摘要（先看这 6 条）

| # | 结论 | 依据 |
|---|---|---|
| **G1** | **远端只有 `master` 一个分支**，feature 分支**从未推送**。GitHub 上最新的代码是 2026-10-31 的 `37661e5` | `git ls-remote --heads origin` → 仅 `refs/heads/master 37661e5` |
| **G2** | 本地 HEAD `66ab2bc` **领先 `origin/master` 仅 1 个提交**（26 文件、+1950/-51），而这 1 个提交里放的是**旧目录结构 `server/`** | `git log origin/master..HEAD`、`git diff --name-status` |
| **G3** | 真正的当前代码**全部还躺在工作区**：118 项状态（54 暂存、32 未暂存、54 未跟踪 ≈ 101 个文件、20 025 行） | `git status --porcelain` 全量解析 |
| **G4** | **索引与工作区有 22 个文件不一致**（`AM`/`RM`/`MM`）。此刻直接 `git commit` 会提交出一个"磁盘上从未存在过"的树 | `git status \| grep -E "^(AM\|RM\|MM)"` = 22 |
| **G5** | PR → Preview 的路子**可行**：Pages 对「同仓库分支的 PR」自动生成预览地址，且官方明确「预览部署不影响自定义域与 `*.pages.dev` 生产站」 | Cloudflare Preview Deployments 文档原文 |
| **G6** | Preview 验证有个**必踩的坎**：预览域 `feature-feedback-support-system.nexora-lfb.pages.dev` **不在后端 CSRF Origin 白名单**内 → 预览环境的**写操作会 403**（但登录 + `/me` 读取可以验，恰好是最需要验的那一步） | `cors.js:18-21` + 预览别名规则 |

**一句话**：这不是"推一下就好"的状态——**远端几乎什么都没有，本地几乎什么都有，且索引是过期的**。发布前必须先做一次"重新落盘 + 分批提交"，绝不能在当前索引上直接 commit。

---

## 1. 第 1 项：Git 分支 / HEAD / 工作区 / 暂存区实测

### 1.1 分支与 HEAD

```
feat/contact-form-backend        66ab2bc
* feature/feedback-support-system 66ab2bc      ← 当前，无上游（no upstream configured）
master                           37661e5 [origin/master]
```

| 项 | 值 |
|---|---|
| HEAD | `66ab2bc7f97550f816e6d10c63300f9e5072bfa7` |
| 提交者 / 时间 | `AsiaWu_a <wuasia2007@hotmail.com>` / 2026-12-05 23:49:26 +0800 |
| 提交信息 | `feat(contact): add Express + SQLite contact form backend` |
| 上游 | **未配置**（`fatal: no upstream configured`） |
| 本地 `origin/*` 缓存 | 只有 `origin/master 37661e5`（2026-10-31） |

### 1.2 工作区 + 暂存区（118 项）

| 状态码 | 含义 | 数量 |
|---|---|---|
| `??` | 未跟踪 | **54** 项（展开为 101 个文件） |
| `A ` | 已暂存新增 | 16 |
| `AM` | 已暂存新增 + 工作区又改 | **14** |
| ` M` | 仅工作区修改（未暂存） | 10 |
| `D ` | 已暂存删除 | 9 |
| `R ` | 已暂存重命名 | 7 |
| `RM` | 已暂存重命名 + 工作区又改 | 6 |
| `MM` | 暂存区与工作区都改（且不同） | **2** |
| 合计 | | **118** |

规模：暂存区 `+4392 / -515`（54 文件），未暂存 `+1248 / -86`（32 文件），未跟踪 **20 025 行 / 101 文件**。

### 1.3 三态按目录分布

| 目录 | 暂存 | 未暂存 | 未跟踪（条目 / 实际文件） |
|---|---|---|---|
| `backend/` | 43 | 20 | 39 / 43 |
| `server/`（旧路径） | 9 | 0 | 0 |
| `src/` | 0 | 5 | 12 / 28 |
| `public/` | 0 | 2 | 0 |
| `deploy/` | 0 | 0 | 1 / 8 |
| `docs/` | 0 | 0 | 1 / 21 |
| 根目录 | 2（`.gitignore`、`README.md`） | 5（`index.html`、`package.json`、`robots.txt`、`sitemap.xml`、`tsconfig.app.json`） | 1 / 1（`vitest.config.ts`） |

### 1.4 关于 G4（最容易出事的一点）

`AM`/`RM`/`MM` 共 **22 个文件**表示：**暂存区里存的是旧版本，工作区是新版本，二者不同**。

例如 `backend/src/config/index.js`：索引里是"阶段 1 的 config"，磁盘上是"阶段 3 的 config（含管理员 Cookie 配置）"。此时 `git commit` 只会提交**索引里的旧版本**——而那个版本从未在磁盘上存在过，也无法通过任何测试。

→ **任何提交动作之前，必须先 `git add` 把当前磁盘内容刷进索引**，且要按批次指定路径，不能一把 `git add -A`。

---

## 2. 第 2 项：与 `origin/master`、`origin/feature/...` 的差异

### 2.1 远端实测（不假设本地缓存）

```
$ git ls-remote --heads origin
37661e55091ccf7d1a1edfa0e4aae6c1808b45e5   refs/heads/master
```

**只有一条。`refs/heads/feature/feedback-support-system` 不存在。**

→ 明确回答审计要求里的"不假设本地 feature 分支已推送"：**确实没有推送过，一次都没有**。本地 `origin/feature/...` 也不存在（从未 fetch 到过）。

### 2.2 `origin/master` 与 `HEAD` 的真实差异

- merge-base = `37661e5`（= `origin/master`，即完全线性、无分叉）
- 领先提交：**1 个**（`66ab2bc`）
- 树差异：**26 个文件，+1950 / -51**
- 提交内容：**`server/` 目录整体新增**（20 个文件）+ `.gitignore`、`README.md`、`src/config/site.ts`、`src/pages/Contact.tsx` 修改

```
A  server/.env.example      A  server/src/routes/admin.js
A  server/.gitignore        A  server/src/routes/contact.js
A  server/README.md         A  server/src/routes/health.js
A  server/package.json      A  server/test/api.test.js
A  server/scripts/backup.sh A  server/test/rateLimit.test.js
A  server/src/app.js        A  server/test/token.test.js
A  server/src/config.js     A  server/test/validate.test.js
A  server/src/db/index.js   M  .gitignore
A  server/src/db/migrations/001_init.sql  M  README.md
A  server/src/index.js      M  src/config/site.ts
A  server/src/lib/token.js  M  src/pages/Contact.tsx
A  server/src/lib/validate.js
A  server/src/middleware/errorHandler.js
A  server/src/middleware/rateLimit.js
A  server/src/middleware/requireAdmin.js
```

**要点**：这批代码用的是 **`server/` 旧目录**，而磁盘上已经整体迁移到 `backend/`（暂存区里那 7 个 `R` + 9 个 `D` 就是这个迁移）。所以推上去之后的历史会是：

```
37661e5 (master) → 66ab2bc 新增 server/ → [下一提交] server/ 重命名为 backend/ 并大改
```

这不是错误，只是**读历史的人会先看到 server/**。若在意整洁，可在推送前用 `git commit --amend` 把这 1 个提交改成 `backend/` 结构——但那属于**改写未推送历史**，需要单独授权（本批未做，仅提示）。

---

## 3. 第 3 项：已提交 / 未提交清单

### 3.1 已提交（仅 `66ab2bc`，26 文件）

| 类别 | 文件 |
|---|---|
| 后端（旧路径 `server/`） | `app.js`、`config.js`、`db/index.js`、`index.js`、`lib/{token,validate}.js`、`middleware/{errorHandler,rateLimit,requireAdmin}.js`、`routes/{admin,contact,health}.js`、`db/migrations/001_init.sql`、`scripts/backup.sh` |
| 后端配置/文档 | `server/.env.example`、`server/.gitignore`、`server/README.md`、`server/package.json` |
| 后端测试 | `test/{api,rateLimit,token,validate}.test.js` |
| 前端 | `src/config/site.ts`（M）、`src/pages/Contact.tsx`（M） |
| 仓库级 | `.gitignore`（M）、`README.md`（M） |

### 3.2 已暂存但未提交（54 文件）

- `backend/` 43 项：目录迁移主体 + 阶段 1 的反馈域代码（`repositories/{feedback,replies}`、`services/{feedback,support}`、`routes/feedback`、`controllers/feedback`、`utils/{errors,ticketRef,validation}`、`config/constants`、迁移 `002_feedback.sql`、测试 6 个）
- `server/` 9 项：**删除**（旧文件，被 rename 覆盖）
- 根目录 2 项：`.gitignore`、`README.md`

> 注意：这 54 项里 **22 项的内容是旧的**（见 §1.4）。

### 3.3 未暂存（32 文件）

`backend/` 20 项（其中 14 个是 `AM`：索引旧、磁盘新）、`src/` 5 项、`public/` 2 项、根目录 5 项。

### 3.4 未跟踪（54 条目 / 101 文件 / 20 025 行）

| 区块 | 文件数 | 内容 |
|---|---|---|
| `backend/src/**` | 43 | 阶段 2–3 全部：`database/driver/*`（5）、迁移 `003`/`004`、`services/{adminAuth,adminDashboard,adminMail,adminManagement,adminTickets,audit,emailVerification,mailer}`、`repositories/{adminLoginCodes,emailPolicy,verificationCodes}`、`routes/{adminAuth,adminConsole,auth}`、`middleware/{adminSession,adminRoles}`、`controllers/auth`、`utils/emailDomain`、`config/emailDomains` |
| `backend/test/**` | 16 | 管理端 6、驱动 5、邮件 4、contact-proof 1 |
| `backend/package-lock.json` | 1 | 依赖锁定 |
| `src/**` | 28 | `api/{admin,feedback,auth}.ts`（+ 2 测试）、`pages/{Support,Ticket,admin/*}`、`components/{admin/*,support/*,CodeInput}`、`hooks/useEmailVerification`、`lib/ticketCredentials,ticketFormat`、`test/setup.ts` |
| `deploy/` | 8 | `nexora-api.service`、`nexora-backup.{service,timer}`、`backup.py`、`restore.sh`、`smoke-test.sh`、`env.production.example`、`README.md` |
| `docs/` | 21 | 阶段报告（含本报告） |
| `vitest.config.ts` | 1 | 测试配置 |

---

## 4. 第 4 项：未提交但部署必需的功能

**判断标准**：LXI 上跑的那份代码是谁？（`/workspace/apps/nexora-test`，87 文件、schema v4、`node:sqlite` 显式驱动、含管理后台路由）。它必然来自阶段 3 的完整代码，而这份代码**在 Git 里一份都没有**。

| 功能 | 位置 | Git 状态 | 缺失后果 |
|---|---|---|---|
| 管理后台认证（Cookie + CSRF + 登录码） | `adminAuth` / `adminSession` / `adminRoles` / `routes/{adminAuth,adminConsole}` | **未跟踪** | 后台整块消失，`app.js` 直接 import 失败 → 进程起不来 |
| 邮件验证 + Resend | `emailVerification`、`mailer`、`verificationCodes`、`emailPolicy`、迁移 `003` | **未跟踪** | `/api/auth/*` 404，发信不可用 |
| SQLite 驱动层（`node:sqlite` 回退） | `database/driver/*`（5 文件） | **未跟踪** | LXI 上 better-sqlite3 无 binding，**无法启动** |
| schema v4 迁移 | `004_admin_console.sql` | **未跟踪** | 库版本对不上（现网 v4 → 代码 v3 会拒绝启动：`Database schema version 4 is newer than this build (3)`） |
| 前端的支持中心/工单/后台页面 | `src/pages/{Support,Ticket,admin/*}`、`src/api/*` | **未跟踪** | 前台只剩旧联系表单 |
| 依赖锁定 | `backend/package-lock.json` | **未跟踪** | `npm ci` 无法执行（LXI 部署脚本依赖它） |
| 测试基线（327 用例） | `backend/test/*`（16 个未跟踪）+ `vitest.config.ts` | **未跟踪** | 无法在 CI/本地复跑 BATCH4 的 326 pass + 1 skip |

**结论：当前"部署必需"的代码 ≈ 全部未提交内容。** 唯一可以说"不是部署必需"的是 `docs/`（21 份报告）与 `deploy/`（8 个 VPS/systemd 资产，因为 LXI 走面板而非 systemd）。

---

## 5. 第 5 项：生产分支 = master 时，PR 是否可行

### 5.1 前提事实

| 项 | 状态 | 证据 / 说明 |
|---|---|---|
| GitHub 远端分支 | **只有 `master`** | `ls-remote` |
| Pages 生产分支 | 推断为 `master`（**需控制台只读确认**） | README 与 Git 历史（CF 构建环境报错、删 wrangler.toml、删 lock）表明是 Git 集成；默认分支即 `master` |
| Pages 项目名 | `nexora-lfb`（`nexora-lfb.pages.dev`） | BATCH7 DNS 实测 |
| 分支保护 | **未知**（未查 GitHub 设置） | 需只读确认是否禁止直推 master |
| `gh` CLI 可用性 | 未知 | 创建 PR 需 `gh` 已登录或走网页 |

### 5.2 可行性结论：**可行，且是推荐路径**

理由（全部来自官方文档原文要点）：

1. 「Every time you open a new pull request on your GitHub repository, Cloudflare Pages will create a unique preview URL… This is only true when pull requests originate from the repository itself.」→ 同仓库分支的 PR **自动**获得预览地址，不需要额外配置。
2. 「Any custom domains, as well as your `user-example.pages.dev` site, **will not be affected by preview deployments**.」→ PR 期间**生产站完全不受影响**。
3. 分支别名：`feature-feedback-support-system.nexora-lfb.pages.dev`（小写 + 非字母数字转连字符），每次 push 自动指向最新提交。

### 5.3 三个必须先确认的点

| # | 待确认 | 若为否则 |
|---|---|---|
| P1 | Pages 生产分支确为 `master`（Settings → Build → Production branch） | 若指向别的分支，PR 合并到 master 不会触发生产部署 |
| P2 | `master` 是否开分支保护 / 是否要求 review | 开保护则不能直推，必须走 PR（正好符合本方案）；未开保护则"能直推"反而是风险，建议主动开 |
| P3 | Pages 项目是否配置了 `VITE_API_BASE_URL` 环境变量 | 同源方案要求它**为空/不存在**；若被设成 `https://alexmike.lxi.be`，构建出来的包会绕过代理直连 |

---

## 6. 第 6 项：从 feature 到 master 的安全发布方案（7 段）

```
S0 本地整理（不改代码语义）→ S1 分批提交 → S2 推送 feature → S3 开 PR
   → S4 Preview 验收 → S5 合并 master（生产部署）→ S6 生产验收 → S7 回滚预案
```

| 段 | 内容 | 是否需新授权 |
|---|---|---|
| **S0** | ①重新 `git add` 刷新 22 个过期索引项；②剔除 `package.json` 里的自引用依赖 `"nexora-website": "file:"`（见 §11 R2）；③跑 `git diff --cached --check` 查空白错误；④`git status` 复核无 `.env`/`*.db`/`dist/` | 否（`add` 属本地索引操作，但仍建议在本批之后单独授权执行） |
| **S1** | 分 4 批提交（§7） | **是**（commit） |
| **S2** | `git push -u origin feature/feedback-support-system` | **是**（push，虽长期授权覆盖本分支，但建议显式确认一次） |
| **S3** | 开 PR，**不合并** | **是**（需 `gh` 登录或网页） |
| **S4** | 预览验收（§9 清单） | 否（只读浏览 + 登录一次） |
| **S5** | 合并 PR → master → Pages 自动生产部署 | **是**（长期授权明确排除 merge） |
| **S6** | 生产验收 + 24h 观察 | 否 |
| **S7** | 回滚（§10 矩阵） | 视触发条件 |

---

## 7. 第 7 项：每个阶段的提交范围

### 7.1 为什么只能"按域"而不能"按历史阶段"分提交

`backend/src/app.js` 一次性 import 了**全部**路由（`contact`、`feedback`、`auth`、`adminAuth`、`adminConsole`、`admin`）与 `ensureOwnerSeed()`。想把"阶段 1 的 app.js"单独提交，就必须**手工编造一个历史上从未存在的 app.js**——这既不可审计，也会让该提交无法启动。

→ **按"能独立启动的最小域"切分**：

| 批次 | 提交信息（建议） | 文件范围 | 树是否可启动 |
|---|---|---|---|
| **C1** | `feat(backend): 反馈/邮件/管理后台 API（schema v4）` | `backend/**` 全量（src + test + package.json + .env.example + package-lock.json + .gitignore）；含 `server/`→`backend/` 重命名与删除 | ✅ 可 `npm start`、可 `npm test` |
| **C2** | `feat(frontend): 支持中心、工单与后台控制台` | `src/**`（api / pages / components / hooks / lib / test）、`App.tsx`、`Navbar.tsx`、`Footer.tsx`、`index.html`、`public/{robots.txt,sitemap.xml}`、`package.json`、`tsconfig.app.json`、`vitest.config.ts` | ✅ 可 `npm run build`、`npm test` |
| **C3** | `chore(deploy): LXI 部署与运维资产` | `deploy/**` | ✅ 纯资产 |
| **C4** | `docs: 阶段报告与部署文档` | `docs/**` | ✅ 纯文档 |

> 若必须更细（便于 review），可在 C1 内部再拆 `C1a backend 基础+反馈` / `C1b 邮件` / `C1c 后台` / `C1d 驱动`——代价是 C1a 必须**临时保留一份 import 不全的 app.js**，不推荐。
>
> `.gitignore` 与 `README.md` 的当前版本随 **C1** 一起提交（它们描述 backend 结构与忽略规则）。

### 7.2 明确禁止入库清单（已逐条验证忽略生效）

| 路径 | 忽略规则 | 验证结果 |
|---|---|---|
| `backend/.env` | `backend/.gitignore:2` `.env` | ✅ 被忽略 |
| `.env` / `.env.local` / `.env.*.local` | 根 `.gitignore` §Environment | ✅ |
| `data/dev.db`、`*.db`、`*.db-wal`、`*.db-shm` | 根 `.gitignore:49` `*.db` | ✅ |
| `backend/data/` | `backend/.gitignore` `data/` | ✅ |
| `dist/` | 根 `.gitignore:14` | ✅（且 `dist` 从未被跟踪，`git ls-files dist` 为空） |
| `node_modules/`、`backend/node_modules/` | 两处 | ✅ |
| `*.log`、`logs/` | 两处 | ✅ |
| `.workbuddy/`、`.workbuddy-ai/` | 根 `.gitignore:60` | ✅（含记忆文件，绝不能进 Git） |
| `.wrangler/` | 根 | ✅ |
| `*.tsbuildinfo` | 根 | ✅ |

**已扫描确认**：101 个未跟踪文件中**没有任何** `.db` / `.log` / `.node` / `.pem` / `.key` / 真实 `.env`；`deploy/env.production.example` 与 `backend/.env.example` 的密钥位**全部是占位符**（`change-me-…` / `<32-byte-hex-1>` / 空值），已逐一核对。

**仍需注意 2 点**：
1. `backend/.env.example:60` 的 `ADMIN_OWNER_EMAIL` 是**真实邮箱**（不是占位符）。它同时出现在 `docs/` 与 README 中，属"已知公开"，但若想收敛暴露面，可改成 `owner@example.com`（需代码侧默认值同步考虑，属小改动）。
2. `docs/LXI_NODE_PROBE_REPORT.md` 等报告中含**路径、哈希、备份文件名**（无密钥）。这些是运维证据，入库有利于追溯；若不愿公开，可只提交 `NEXORA_LXI_PHASE4*` 系列。

---

## 8. 第 8 项：`package-lock.json` / `functions/` / `public/_routes.json` 的入库方式

| 文件 | 现状 | 建议 | 理由 |
|---|---|---|---|
| `backend/package-lock.json` | **未跟踪**（`.gitignore` 里 `package-lock.json` 后跟 `!backend/package-lock.json`，否定规则生效，`git status` 显示 `??`） | **必须入库**，随 C1 | LXI 部署用 `npm ci --ignore-scripts`，无 lock 则不可复现；BATCH3 已验证 lock 由本地 npm 生成 |
| 根 `package-lock.json` | **被忽略**（历史决定：`58aee0d` "avoid npm version conflicts on Cloudflare"） | **暂不动**，记为 P2 | 改它会改变 CF 构建行为（从 `npm install` 变 `npm ci`），属独立变更，不该混进本次发布；且本次 `functions/` 不引入任何前端依赖 |
| `functions/api/[[path]].js` | 不存在 | **新增并入库**，随 C2（或独立 C5 `feat(proxy)`） | 纯 ESM、**零依赖**、无构建步骤；`[[path]]` 文件名在 Windows/macOS 均合法；不含密钥（上游地址用 `context.env` + 常量兜底） |
| `public/_routes.json` | 不存在 | **新增并入库**，与 `functions/` 同批 | Vite 会把 `public/*` 拷到 `dist`，正好满足 CF「必须放在构建目录」的要求；内容 `{"version":1,"include":["/api/*"],"exclude":[]}` |
| `public/_headers` | 不存在 | 本批**不做** | 与代理无关（BATCH9 §8.2 已注明避免混批） |

**两个技术注意点**：

1. `functions/` **不要**加 `package.json`（Pages 自带打包；加了反而可能触发额外安装）。
2. `_routes.json` 若 JSON 语法错误会导致**部署失败**或 **Functions 全站命中**（烧 100k/天配额）——建议在 CI/本地加一条 `node -e "JSON.parse(require('fs').readFileSync('dist/_routes.json'))"` 断言。

---

## 9. 第 9 项：能否先用 Preview 验证而不影响生产

### 9.1 结论：**能，而且这是唯一安全的方式**

| 事实 | 来源 |
|---|---|
| PR 自动生成唯一预览 URL，持续随 push 更新 | Preview Deployments 文档 |
| 分支别名 `<branch>.<project>.pages.dev` 始终指向该分支最新部署 | 同上 |
| **「Any custom domains, as well as your `user-example.pages.dev` site, will not be affected by preview deployments」** | 同上（这句话就是"不影响生产"的官方保证） |
| 预览默认 `X-Robots-Tag: noindex` | 同上（不会被搜索引擎收录，避免重复内容） |
| 预览 URL **默认可公开访问** | 同上（可在 Settings → General 开 Access 策略） |
| 预览部署**不是**回滚目标 | Rollbacks 文档（"preview deployments are not valid rollback targets"） |

### 9.2 但 Preview 有 4 个坑（必须提前知道）

| # | 坑 | 影响 | 应对 |
|---|---|---|---|
| **V1** | 预览 origin（`feature-feedback-support-system.nexora-lfb.pages.dev`）**不在** `BUILTIN_ORIGINS`，也不在 `.env ALLOWED_ORIGINS` | **写操作 403**（`requireAdminCsrf` 的 Origin 校验，`adminSession.js:117-124`） | ①只验"登录 + `/me` + 读接口"（GET 不过 CSRF，登录接口不过 CSRF）→ **足够验证 Cookie 与同源代理**；②要做写操作验证，才需临时把预览域加进后端白名单（属配置改动，需另行授权） |
| **V2** | 预览前端**指向同一个生产后端与生产库** | 预览里的登录会在**生产库**写入 `admin_sessions` / `admin_login_codes` / 审计行；验证码会**真实发信** | 验收全程**不允许点"发送验证码"**（与本次约束一致）；登录如需验证，只能由账号主人在自己的邮件里取码——本批不做 |
| **V3** | 预览 URL 默认公开 | 任何人都能打开预览站（含 `/admin` 登录页） | 短窗口验收；或开 Access 策略；不要长期保留预览别名 |
| **V4** | 预览部署**继承生产环境变量** | 若 Pages 里设了 `VITE_API_BASE_URL`，预览构建也会带上 → 同源方案失效 | 先做 §5.3 的 P3 检查；同源模式下该变量应为空/不存在 |

### 9.3 特别说明：预览能不能验"同源"

**能，而且是干净的同源**。预览站自己的 origin 就是 Function 所在的 origin，`fetch("/api/...")` → 同源 → 无预检、Cookie 第一方、`SameSite=Lax` 生效。唯一差别只是 origin 换成了 `*.pages.dev`，而 Cookie 是按 host 存的（不含 Domain），所以预览里的登录态与生产完全隔离——**这恰好让预览成为零污染的验证环境**（除了 V2 所述的生产库写入）。

---

## 10. 第 10 项：提交 / PR / Preview / 生产 / 回滚 完整顺序

### 10.1 顺序表

| 步 | 命令 / 动作（**本批均未执行**） | 通过判据 | 失败即停 |
|---|---|---|---|
| 0 | `git status` 快照存档（当前 118 项） | 与 §1.2 一致 | — |
| 1 | `git add` 刷新 22 个过期项 → `git diff --cached --check` | 无 whitespace 错误 | 有错则逐个修 |
| 2 | 提交 **C1 backend**：`git add backend .gitignore README.md && git commit` | `git show --stat` 文件数 ≈ 90+ | 出现 `.env`/`*.db` 立即 `git restore --staged` |
| 3 | 提交 **C2 frontend** | `npm run build` 成功 | 构建失败即停 |
| 4 | 提交 **C3 deploy**、**C4 docs** | 无二进制/无密钥 | — |
| 5 | `git push -u origin feature/feedback-support-system` | 远端出现该分支（`ls-remote` 复核） | 推送被拒 → 查分支保护，不 force |
| 6 | 开 PR（base `master` ← head `feature/...`），**不合并** | PR 页面出现 Pages 预览评论 | — |
| 7 | 等预览构建完成，打开 `feature-feedback-support-system.nexora-lfb.pages.dev` | 页面正常；`/admin` 可打开登录页 | 构建失败 → 看 CF 构建日志 |
| 8 | 预览验收（§10.2） | 全绿 | 任一失败 → 修代码再 push（预览自动更新） |
| 9 | 合并 PR（merge commit，**保留 C1–C4**） | master 出现合并提交 | — |
| 10 | 观察 Pages 生产部署 + 生产站 | 与预览一致；`nexora.christina.dpdns.org` 正常 | 异常 → 步 12 |
| 11 | 24h 观察：Functions 请求数、5xx、`/health` | 配额远低于 100k/天 | 异常 → 步 12 |
| 12 | **回滚**（§10.3 矩阵） | 站点恢复 | — |

### 10.2 预览验收清单（全部只读，不点"发送验证码"）

| # | 检查 | 判据 |
|---|---|---|
| A1 | 静态资源不经过 Function | 首页/`/assets/*` 正常，Cloudflare 面板 Functions 计数只随 `/api/*` 增长 |
| A2 | 同源 | DevTools 中 `POST /api/admin/auth/send-code` 的 Request URL 是**相对同源**地址，无 `Access-Control-*` 预检 |
| A3 | 代理可达 | `GET /api/feedback/meta` 返回 200 JSON（含 `site.publicOrigin`） |
| A4 | 预检不 500 | `OPTIONS /api/admin/auth/verify-code`（带 `Origin`）返回 204，**不是** 500（验证 BATCH9 的 D1 特判） |
| A5 | 404 语义 | `GET /api/__nope` 返回后端 JSON 404，**不是** `index.html`（验证 `_routes.json` 生效、`_redirects` 未吞掉 `/api/*`） |
| A6 | 静态页 SPA | 直接访问 `/support`、`/admin` 返回 200 HTML（`_redirects` 仍对非 `/api` 生效） |
| A7 | 登录态（可选，需账号主人在场） | 登录后刷新页面，`GET /api/admin/auth/me` 200 —— **这是方案 A 永远过不了的一步** |
| A8 | Cookie 属性 | DevTools → Application：`SameSite=Lax`、`Secure` ✓、`Path=/api/admin`、`Domain` 空 |

### 10.3 回滚矩阵

| 场景 | 动作 | 时间 | 注意 |
|---|---|---|---|
| **生产构建是坏的** | Dashboard → Deployments → 上一个生产部署 → **Rollback to this deployment** | ~1 min | 官方：**预览部署不可作为回滚目标**，只能回滚到生产部署 |
| **合并提交本身有问题** | `git revert -m 1 <merge>` → push（产生新提交，**不改写历史**） | ~5 min | 不要 `reset --hard` + force push |
| **只想关掉代理、保留前端** | 把 `_routes.json` 改成 `include:["/__off/*"]` 重发；或删 `functions/` 重发 | ~3 min | 前端若已是相对路径 → `/api/*` 会 404，**必须与前端包一起回滚**（BATCH9 §8.5 已记） |
| **后端 `.env` 改坏了** | `cp -p .env.bak.<stamp> .env` + 重启（BATCH8 §7.4） | ~3 min | 与 Pages 回滚相互独立 |
| **库出问题** | 本次发布**不含 schema 变更**（v4 早已上线），理论上无需动库 | — | 若真需要，用 BATCH1 的冷备份 |

---

## 11. 额外核查：风险清单

| # | 风险 | 级别 | 说明与建议 |
|---|---|---|---|
| **R1** | **在过期索引上直接 commit** | **P0** | 22 个文件索引≠磁盘，会提交出无法运行的树。必须先重新 `add` |
| **R2** | `package.json` 里有自引用依赖 `"nexora-website": "file:"` | **P1** | `npm install` 时把项目自己装成依赖（本地路径 symlink）。会污染 `node_modules` 并可能影响 CF 构建。**提交前删除**并重新 `npm install` 验证 |
| **R3** | 远端只有 `master`，feature 从未推送 | P1 | 一旦本地磁盘损坏，**全部新代码没有任何异地副本**。建议尽早完成一次 push（哪怕先不合并） |
| **R4** | 预览环境写操作 403（V1） | P1 | 预览验收只做 GET/登录，不做回复/改状态 |
| **R5** | 预览指向生产后端与生产库（V2） | P1 | 验收期间禁止触发发信；登录会产生真实 `admin_sessions` 行 |
| **R6** | Pages 环境变量未知（P3） | P1 | 若已设 `VITE_API_BASE_URL`，同源方案会被绕过 |
| **R7** | 分支保护未知 | P2 | 未保护时可直推 master，误操作风险高，建议合并前开启保护 |
| **R8** | 根 `package-lock.json` 被忽略 | P2 | CF 每次构建 `npm install` 解析浮动版本，构建不可复现（既有决策，别混批改） |
| **R9** | `66ab2bc` 用旧目录 `server/` | P3 | 只影响历史可读性，可用 `amend` 修正（需授权改写未推送历史） |
| **R10** | `docs/` 中 `ADMIN_OWNER_EMAIL` 明文出现 | P3 | 已知公开信息；若在意可替换为 `owner@example.com` |
| **R11** | `lint` 脚本指向 `eslint .` 但仓库无 eslint 配置/依赖 | P3 | `npm run lint` 必然失败，别在发布流程里当作门禁 |

---

## 12. 额外核查：`trust proxy` 待验证事项（**只列不改**）

`backend/src/app.js:31` 现为 `app.set("trust proxy", 1)`。同源代理会**多加一跳**（浏览器 → CF Page Function → Apache → Express），因此在动手改之前必须先确认以下 6 项：

| # | 待验证 | 验证方式（全部只读） | 影响 |
|---|---|---|---|
| T1 | Apache 是否在 `X-Forwarded-For` **追加**而非覆盖 | 读 Apache 站点配置（`ProxyPass` / `RemoteIPHeader` / `mod_proxy_http` 默认行为） | 决定跳数算法 |
| T2 | 从 CF 到源站时，`X-Forwarded-For` 的**实际形态**（几段） | 在 Apache access_log 里加/读 `%{X-Forwarded-For}i`（读日志即可，若字段未记录需改日志格式 → 属配置改动，需授权） | 决定 `trust proxy` 设 1 还是 2 |
| T3 | Pages Function 里 `CF-Connecting-IP` 是否一定存在 | 在预览 Function 里临时打印（或读 CF 文档） | 决定能否用它覆盖 XFF |
| T4 | 现状 `req.ip` 是否真的是客户端 IP | 观察限流是否按 IP 隔离（BATCH7/8 未直接测） | 作为改前基线 |
| T5 | 代理后限流桶是否退化为全局 | 两个不同网络各发一次反馈（**会写库，属生产写操作，需授权**） | 决定是否必须改 |
| T6 | Express 多跳下的取值语义 | 本地用 3 层假代理复现（纯本地，无需授权） | 避免拍脑袋设跳数 |

**结论**：T1/T2/T3 属"配置与日志只读"，可在下一步授权后做；T5 涉及生产写，能不做就不做（可用 T6 的本地复现替代）。**本批未做任何修改。**

---

## 13. 待授权事项（按依赖排序）

| # | 事项 | 依赖 | 风险 |
|---|---|---|---|
| 1 | 剔除 `package.json` 自引用依赖 + 刷新 22 个过期索引项 + 4 批提交 | — | 低（本地操作） |
| 2 | 推送 feature 分支到 GitHub（首次异地备份） | 1 | 低 |
| 3 | 只读确认 Pages 三个设置（生产分支 / `VITE_API_BASE_URL` / Fail open-closed） | — | 无 |
| 4 | 开 PR（不合并）+ Preview 验收 A1–A6 | 2、3 | 低 |
| 5 | 合并 PR 到 master（触发生产部署） | 4 全绿 | 中（可回滚） |
| 6 | `trust proxy` 的 T1–T3 只读验证 | — | 无 |
| 7 | 是否 `amend` 66ab2bc 改成 `backend/` 结构 | 需明确同意改写未推送历史 | 低（未推送） |
| 8 | `functions/` + `_routes.json` + 前端 `isApiConfigured()` 的实现（BATCH9 方案 B） | 需先决定走 A 还是 B | 中 |

---

**本批到此结束。未执行任何 Git 写操作，未做任何变更，等待审核。**
