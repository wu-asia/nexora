# NEXORA LXI PHASE 4.1 — BATCH17 报告

**批次主题**：D.9-C 的 C2-1 —— 删除根 `package.json` 中的自引用依赖 `"nexora-website": "file:"`
**执行时间**：2026-12-13 10:55 ~ 10:57（GMT+8）
**执行性质**：**唯一允许的一行源码修改**；无 npm / 无构建 / 无测试 / 无 git 写操作 / 无 Cloudflare / 无 LXI
**结论**：✅ **执行成功**。目标依赖行已精确删除，`package.json` 合法，diff 仅含该一行删除，其余 25 项仓库状态与 6 个旁证文件全部未变。

---

## 0. 执行摘要（一页版）

| 项目 | 期望 | 实际 | 判定 |
|---|---|---|---|
| HEAD | `8a61f85` | `8a61f850cb05415e4dc77159dfc36d731b878012` | ✅ |
| 分支 | `feature/feedback-support-system` | 同名 | ✅ |
| 目标行存在 | 第 16 行 `"nexora-website": "file:"` | 存在，且位于 `dependencies` 内 | ✅ |
| 他人修改迹象 | 无 | mtime 停在 `2026-12-06 20:16:20`（早于今日 7 天） | ✅ |
| 索引干扰 | 无暂存 | `git diff --cached -- package.json` 空；index blob `2f8a025` = HEAD blob | ✅ |
| 修改范围 | 仅删 1 行 | `diff -u` 备份：仅 `-1` 行 | ✅ |
| JSON 合法 | 是 | `JSON.parse` 通过 | ✅ |
| 行数 | 36 → 35 | 35 | ✅ |
| SHA256 | 变化 | `99232120…` → `f6fa71aa…` | ✅ |
| 源码引用残留 | 0 | 除 `package.json` 自身 `name` 与已被 gitignore 的 `package-lock.json` 外为 0 | ✅ |
| `package-lock.json` | 未改 | sha `1127d4e1…`、mtime `12-06 20:16:20` 未变 | ✅ |
| `backend/package*.json` | 未改 | 两个 sha 与 12-12 记录一致 | ✅ |
| 仓库 status | 仍 25 项、集合不变 | 25 项、逐条相同 | ✅ |
| 暂存区 | 仍 0 | 0 | ✅ |

**唯一需要后续注意的遗留**：本地根 `package-lock.json`（**未跟踪、被 `.gitignore:7` 忽略**）内仍保留 `nexora-website` 的两处条目，`node_modules/nexora-website` 仍是一个指回仓库根的循环符号链接。二者均**未触碰**，且不影响 Cloudflare 构建（云端无 lock，见 §7）。清理动作需在后续单独授权的批次里执行。

---

## 1. 前置校验（第 1–2 项要求）

### 1.1 仓库身份

```
$ git rev-parse HEAD
8a61f850cb05415e4dc77159dfc36d731b878012
$ git rev-parse --abbrev-ref HEAD
feature/feedback-support-system
```

- HEAD 与 BATCH15 提交结果完全一致（短号 `8a61f85`），说明自 C1 提交后**没有新提交**。
- 分支未切换，仍为长期约定允许的唯一工作分支。
- 与用户确认的 Cloudflare `Production branch = master` **无冲突**：本批次不推送、不触发构建。

### 1.2 目标行存在性

读取磁盘版 `package.json`（36 行 / 926 字节），第 16 行原文：

```json
    "nexora-website": "file:",
```

上下文确认其位置正确 —— 位于 `"dependencies"` 对象内、`lucide-react` 与 `react` 之间：

```
14  "dependencies": {
15    "lucide-react": "^0.453.0",
16    "nexora-website": "file:",      ← 目标
17    "react": "^18.3.1",
```

### 1.3 无他人修改迹象（三重证据）

| 证据 | 值 | 说明 |
|---|---|---|
| 磁盘 mtime | `2026-12-06 20:16:20.459839300 +0800` | 与 BATCH16 记录的「自引用链接建于 12-06 20:16」同一秒，之后 7 天未被写入 |
| 磁盘 SHA256 | `992321205ad28e3d40788a083a26eb48a3ffae9c49f7f280f9060075d4242d20` | 与 BATCH16 报告记录值逐字符相同 |
| 索引 blob | `2f8a02566fbe275807893ae867b5a65f58488bdf` | 与 `git rev-parse HEAD:package.json` 相同 |

补充：BATCH16 已记录该文件的**唯一一次**变化来源是本地 `npm install`（12-06 20:16 建立自引用链接并同时新增 `test` 脚本与 3+1 条测试依赖）。此后无第二次写入。**目标行在修改前的状态 = BATCH16 审核时的状态**，未被第三方或后续操作改动。

### 1.4 索引/暂存区隔离性

```
$ git ls-files -s package.json
100644 2f8a02566fbe275807893ae867b5a65f58488bdf 0	package.json
$ git diff --cached -- package.json
（空）
$ git status --porcelain -- package.json
 M package.json
```

索引 blob == HEAD blob ⇒ 暂存区**没有**该文件的任何预置改动，本次编辑只会追加到工作区差异中，不会污染暂存区，也不会与 C2 后续 `git add` 冲突。

**门禁判定：§1 四项前置条件全部满足，允许进入修改。**

---

## 2. 执行的修改（第 3 项要求）

### 2.1 修改方式

采用**单次精确文本替换**，`old_string` 取三行上下文以保证唯一性（`"lucide-react"` / 目标行 / `"react"`），替换为去掉中间行的两行。**未**使用脚本、sed、重排或格式化工具，避免触发 `npm`/`prettier` 类副作用。

### 2.2 修改前后对照（完整文件）

修改前（36 行）→ 修改后（35 行），差异只有一行：

```diff
@@ -13,7 +13,6 @@
   },
   "dependencies": {
     "lucide-react": "^0.453.0",
-    "nexora-website": "file:",
     "react": "^18.3.1",
     "react-dom": "^18.3.1",
     "react-router-dom": "^6.26.2"
```

### 2.3 保留项核对（要求 3：不得误删脚本与测试依赖）

| 类别 | 要求 | 修改后实际 | 判定 |
|---|---|---|---|
| `scripts` 5 条 | `dev` / `build` / `preview` / `test` / `lint` 全部保留 | `{"dev":"vite","build":"vite build","preview":"vite preview","test":"vitest run","lint":"eslint ."}` | ✅ 5/5 |
| `dependencies` | 4 条（去掉目标项） | `lucide-react`, `react`, `react-dom`, `react-router-dom` | ✅ 4/4 |
| `devDependencies` | 13 条全保留（含 4 条新增测试栈） | 计数 = 13 | ✅ |
| `name` / `private` / `version` / `type` / `description` | 不动 | `nexora-website` / `true` / `1.0.0` / `module` / `Nexora \| IT Consulting & Technology Solutions` | ✅ |

> 注：`"name": "nexora-website"` 是**包名**，与依赖名同名但语义完全不同，**必须保留**（Vite 项目名、Cloudflare 项目标识、lock 顶层 `name` 均引用它）。要求 3 的「保留其他依赖」与要求 8 的「引用检查」都不包含它。

---

## 3. 完整性校验（第 6–7 项要求）

### 3.1 JSON 合法性

```
$ node -e "JSON.parse(fs.readFileSync('package.json','utf8'))"
JSON.parse OK
name= nexora-website
scripts= {"dev":"vite","build":"vite build","preview":"vite preview","test":"vitest run","lint":"eslint ."}
dependencies= {"lucide-react":"^0.453.0","react":"^18.3.1","react-dom":"^18.3.1","react-router-dom":"^6.26.2"}
devDependencies keys= 13
残留自引用= false
```

一个逗号、一个括号都没有错位 —— 删除的是「中间行 + 其尾随逗号」，前一行 `lucide-react` 原有逗号仍然合法承接下一项 `react`。

### 3.2 空白与格式

```
$ git diff --check -- package.json
（无输出，exit=0）
```

无行尾空白、无空格/制表符混用、无文件末尾缺换行。

### 3.3 与备份的逐行比对（证明「只有目标行被删」）

```
$ diff -u /tmp/nexora-batch17-package.json.pre package.json
--- /tmp/nexora-batch17-package.json.pre
+++ package.json
@@ -13,7 +13,6 @@
   },
   "dependencies": {
     "lucide-react": "^0.453.0",
-    "nexora-website": "file:",
     "react": "^18.3.1",
```

- 唯一 `-` 行 = 目标行；`+` 行数 = 0；hunk 只有一个。
- 备份文件 `/tmp/nexora-batch17-package.json.pre`（926 字节，sha `99232120…`）**保留未删**，可用于随时反查或回滚（回滚需单独授权）。

### 3.4 与 HEAD 的差异（证明 C2 内容未被误伤）

修改后的 `git diff HEAD -- package.json` 只剩 **C2 应有的新增**，自引用行已彻底消失：

```diff
@@ -8,6 +8,7 @@
     "preview": "vite preview",
+    "test": "vitest run",
     "lint": "eslint ."
@@ -17,13 +18,18 @@
   "devDependencies": {
+    "@testing-library/jest-dom": "^6.6.3",
+    "@testing-library/react": "^16.1.0",
+    "@testing-library/user-event": "^14.5.2",
     "@types/react": "^18.3.10",
     ...
+    "jsdom": "^25.0.1",
     ...
-    "vite": "^5.4.8"
+    "vite": "^5.4.8",
+    "vitest": "^2.1.8"
```

即：**HEAD → worktree 的差异 = 纯 C2 内容**（`test` 脚本 + 测试依赖 + `vite` 行尾逗号），无任何自引用痕迹。这正是 C2 提交时应有的形态。

---

## 4. 引用检索（第 8 项要求）

### 4.1 依赖名使用面检索

```
$ grep -rn -E "nexora-website" . --exclude-dir={node_modules,dist,.git}
./package-lock.json:2:   "name": "nexora-website",          ← lock 顶层包名，非依赖引用
./package-lock.json:8:       "name": "nexora-website",      ← lock packages[""] 包名
./package-lock.json:12:        "nexora-website": "file:",    ← 待清理的 lock 依赖条目（见 §7）
./package-lock.json:2019: "node_modules/nexora-website": {   ← 同上
./package.json:2:  "name": "nexora-website",                 ← 包名，保留
./docs/...BATCH16_REPORT.md:233: ...（报告文本，非代码）
```

### 4.2 模块解析层面（真正会导致构建/运行失败的那一类）

```
$ grep -rnE "from ['\"]nexora-website|require\(['\"]nexora-website" . --exclude-dir={node_modules,dist,.git}
（除 BATCH16 报告中的一句引用说明外，无任何命中）
```

| 检索面 | 命中 | 结论 |
|---|---|---|
| `*.ts` / `*.tsx` / `*.js` / `*.jsx` / `*.mjs` / `*.cjs` 中的具名导入 | 0 | 无代码 import |
| `vite.config.*` / `tsconfig*.json` / `index.html` 中的字符串 | 0 | 无别名/无 CDN 映射依赖 |
| `^/` 绝对路径或 `file:` 解析器引用 | 0 | 无 |
| `backend/` 全量 | 0 | 前后端无交叉 |

**结论：删除该项对源码零影响。** 它只是一个 `npm install` 在仓库根目录产生的「自我 link」产物 —— package name 恰为 `nexora-website`，于是 npm 把自己作为依赖写进了自己（`file:` 空路径解析为当前目录），形成 `node_modules/nexora-website → repo root` 的循环符号链接。**它从来不是真实依赖，删除即恢复正常。** 该形态对 `npm install` 在云端的行为不可控（见 §7 风险说明），故 BATCH16 将其定为 P1。

---

## 5. 旁证文件未变（要求 4、5 与严格禁止项）

| 文件 | 修改前记录 | 修改后实测 | mtime | 判定 |
|---|---|---|---|---|
| 根 `package-lock.json` | 90870 B / 未跟踪 / gitignored | sha `1127d4e177e543aa57c9e627f2c095025a28d8750f268fc6a3871786553171bd` / 90870 B | `2026-12-06 20:16:20.617464900` 未变 | ✅ 未修改 |
| `backend/package.json` | sha `69603c6316c2…` | 同 | `2026-12-12 10:24:37` 未变 | ✅ 未修改 |
| `backend/package-lock.json` | sha `ea8a96084b4b…` | 同 | `2026-12-12 10:40:43` 未变 | ✅ 未修改 |
| `node_modules/nexora-website` | 循环符号链接 | 仍为 `→ /d/develop/Sources/nexora` | `Dec 6 20:16` | ✅ 未触碰（保持原样，未 `rm`） |
| `/tmp/nexora-batch11/` 9 项备份 | 存在 | 未读未写未动 | — | ✅ |
| `/tmp/nexora-batch17-package.json.pre` | 本批新建 | 926 B，sha `99232120…` | `12-13 10:56` | ✅ 新增备份，保留 |

**严格禁止项逐条自检**：

- ❌ 未执行 `npm install` / `npm ci` / `npx` / 任何包管理器命令
- ❌ 未构建（无 `vite build` / `tsc`）、未测试（无 `vitest`）、未格式化（无 `prettier` / `eslint --fix`）
- ❌ 未执行 `git add` / `commit` / `push` / `stash` / `restore` / `checkout` / `reset`（本批 git 命令全部为只读：`rev-parse` / `status` / `diff` / `ls-files` / `show` / `hash-object` / `write-tree`）
- ❌ 未修改其他源码、配置、文档（本批唯一写操作 = `package.json` 一次 Edit + 本报告新建）
- ❌ 未触碰 `VITE_API_BASE_URL`、`src/config/site.ts`、`src/api/*`、任何 API 逻辑
- ❌ 未操作 Cloudflare / LXI / DNS / 生产数据库
- ❌ 未删除、覆盖、移动任何备份

---

## 6. 仓库状态不变证明

### 6.1 status 前后对比

| 时点 | 条数 | 内容 |
|---|---|---|
| 修改前 | 25 | 10 × ` M`（index.html, package.json, public/robots.txt, public/sitemap.xml, src/App.tsx, src/components/Footer.tsx, src/components/Navbar.tsx, src/config/site.ts, src/pages/Contact.tsx, tsconfig.app.json）+ 15 × `??`（deploy/, docs/, src/api/, src/components/CodeInput.tsx, src/components/admin/, src/components/support/, src/hooks/useEmailVerification.ts, src/lib/, src/pages/Support.test.tsx, src/pages/Support.tsx, src/pages/Ticket.test.tsx, src/pages/Ticket.tsx, src/pages/admin/, src/test/, vitest.config.ts） |
| 修改后 | 25 | **逐条相同，顺序相同** |

` M package.json` 仍在列表内（改之前就已修改、改之后仍修改），**未新增任何条目、未删除任何条目**。

### 6.2 关键指针

| 指针 | 值 | 说明 |
|---|---|---|
| HEAD | `8a61f850cb05415e4dc77159dfc36d731b878012` | 未变 |
| 分支 | `feature/feedback-support-system` | 未变 |
| 索引 tree | `f73a83291abc23343ed17a81ddfb8d4fc7dbeffe` | 未变（暂存 0） |
| 工作区 blob（package.json） | `15ab46c2e68610cf6f77de52cbb89cd19851b01b` | 新值，取代原 `cdf599b`（含自引用版） |
| tracked 文件数 | 125 | 未变（仍为 backend 86 + 非 backend 39） |

---

## 7. 遗留风险与后续注意事项

### 7.1 P2（本批无法消除，需知悉）：本地根 `package-lock.json` 已与 `package.json` 不一致

lock 中仍存在两处 `nexora-website` 记录：

```json
"packages": { "": { "dependencies": { ..., "nexora-website": "file:", ... } } }
"node_modules/nexora-website": { "resolved": "file:", "link": true }
```

*用户要求「不修改 package-lock.json」，本批严格遵守，因此保留。* 影响面评估：

| 场景 | 是否受影响 | 原因 |
|---|---|---|
| Cloudflare 构建 | **不受影响** | 根 `package-lock.json` 被 `.gitignore:7` 忽略、不在仓库、不在构建产物；CF 走 `npm run build`，其安装阶段在无 lock 时按 `package.json` 现算 ⇒ 现在拿到的 `package.json` 已无自引用 |
| 本地 `npm ci` | **会失败** | `npm ci` 校验 lock 与 `package.json` 严格一致，现必然报 `EUSAGE`。C2 门禁若需安装依赖，必须用 `npm install`（会重写 lock），**不能用 `npm ci`** |
| 本地 `npm install` | 正常工作，并自动收敛 | 会重写 lock 删掉两处条目、并清理 `node_modules/nexora-website` 符号链接。**这正是期望的修复路径**，但需单独授权（会写 `node_modules` + `dist`） |
| 本地 `npm run build` / `test` | 不受影响 | 现有 `node_modules` 完整，Vite 不读 lock |

### 7.2 P3（视觉噪声，无功能影响）：循环符号链接仍在

`node_modules/nexora-website → /d/develop/Sources/nexora` 未删。它可能使某些递归扫描工具（`find node_modules`、部分打包器遍历）出现重复/自引用遍历。**本批不触碰**，随 §7.1 的 `npm install` 一并自然消失。

### 7.3 关于 `"name": "nexora-website"` 的保留决定

保留理由三条：
1. 它是 npm 包标识，被根 `package-lock.json` 顶层与 `packages[""]` 引用，改动会造成第二处不一致；
2. Cloudflare Pages 项目/构建日志可能以它为标识，改名有额外不确定性；
3. 与本批目标（删除**依赖**条目）无关，改它属超范围。

**风险：保留包名本身不构成回环** —— 回环的成因是「依赖表里出现与自身同名的项」，而非「包名存在」。删除依赖项后，包名不产生任何解析动作。

### 7.4 仍处于 UNKNOWN 的 Cloudflare 侧事实（沿用 BATCH16 编号）

用户本批已确认：Production branch = `master`、Automatic deployments = Enabled、Build command = `npm run build`、Build output = `dist`、Root = 仓库根、Build system = V3、Fail = **open**、无 Functions 资源绑定。

仍有 3 项未确认，且**本批不涉及**，列出以免遗漏：

| 编号 | 未知项 | 为何仍重要 | 建议核查点 |
|---|---|---|---|
| U2 | Variables 表为空（Production / Preview 是否均空） | 若生产设了 `VITE_API_BASE_URL`，前端会打到旧后端而非同源 `/api`；反之则走相对路径。这直接决定 D.9-B/D.9-C 后续是否还要改构建变量 | CF 面板 Settings → Variables and Secrets，逐 Environment 展开；注意 Secret 显示为 `***` 并不代表未设置 |
| U6 | 配额耗尽行为 = Fail open | **已由用户确认为 Fail open** → 意味着 Functions（若后续启用）在超限时会**回退到静态资源 404**而非直通后端；这对 BATCH9 方案 A 的容错设计有约束 | 已在设计侧记录，实施阶段体现 |
| U7 | 自定义域 `nexora.christina.dpdns.org` 是否绑定到本项目 | 决定 Cookie 的 `Domain` 是否可省略、以及同源代理后 `SameSite` 能否回 `Lax` | CF 面板 Custom domains |
| U9 | `master` 是否存在分支保护 / 是否要求 PR | 决定推送策略（直推 vs PR）；同时本仓库当前**无 upstream** | GitHub Settings → Branches |

> 特别提醒：**Production branch = `master`，但本地工作分支是 `feature/feedback-support-system` 且未推送、无 upstream。** 这意味着即使后续 `git push` 本分支，也**不会**触发 Cloudflare 生产构建（生产只跟 `master`）。要上线必须先合并进 `master`，该动作需单独授权（涉及 PR 合并或 Fast-forward 推送）。

---

## 8. 变更清单（本批全部写操作）

| # | 路径 | 类型 | 说明 |
|---|---|---|---|
| 1 | `package.json` | 修改（1 行删除） | 删 `"nexora-website": "file:",`；36→35 行；sha `99232120…` → `f6fa71aa…` |
| 2 | `docs/NEXORA_LXI_PHASE4_1_BATCH17_REPORT.md` | 新建 | 本报告 |
| 3 | `/tmp/nexora-batch17-package.json.pre` | 新建（临时备份） | 926 B，修改前原文，保留可回溯 |

除此之外**无任何写操作**。

---

## 9. C2 后续状态与待授权项

### 9.1 C2 当前进度

| 步骤 | 内容 | 状态 |
|---|---|---|
| C2-1 | 删除根 `package.json` 自引用依赖 | ✅ **本批完成** |
| C2-2 | `npm install` + `vite build` + `npm test` 本地三道门禁 | ⏸ 待授权（会写入 `node_modules` / `dist`，且会重写 lock） |
| C2-3 | 39 文件 `git add`（10 修改 + 29 新增） | ⏸ 待授权，需在 C2-2 通过后 |
| C2-4 | 暂存复核（预期 39 条、`git diff --cached --check` 通过） | ⏸ 待授权 |
| C2-5 | 本地 commit（不推送） | ⏸ 待授权 |

C2 边界复核（沿用 BATCH16 结论，未变）：**39 文件 = 10 修改 + 29 新增**；API 路径 ↔ 后端路由 29 条 0 差异；零跨层引用。

### 9.2 建议的下一步（需用户逐项授权）

1. **推荐先做 C2-2 前的一道轻量只读核查**：确认 `npm install` 会引入/变更哪些 lock 条目（`--dry-run` 只读预览），避免它顺手改动别的依赖版本。
2. **C2-2 执行口径建议**：用 `npm install`（**不可用 `npm ci`**，理由见 §7.1）；随后 `npm run build`、`npm test`；三者任一失败即停、保留现场。
3. **C2-3 的 add 清单**必须**排除**本轮之外的项目：`deploy/`（C3）、`docs/`（C4）、以及已被 gitignore 的 `package-lock.json`。

---

## 10. 判定

**BATCH17 通过。** 根 `package.json` 已从「含自引用依赖」变为「纯 C2 内容」，且：

- 唯一改动 = 目标 1 行删除，有 `diff -u` 备份级证据；
- JSON 合法、空白干净、脚本与 13 条 devDependencies 全保留；
- 源码零 `nexora-website` 引用，删除无功能影响；
- lock / backend 包文件 / node_modules / 备份 全部未触碰；
- HEAD、分支、status 25 项、暂存 0 全部未变。

**本批到此停止，等待审核与下一步授权。**
