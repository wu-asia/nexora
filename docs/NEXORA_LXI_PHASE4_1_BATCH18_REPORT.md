# NEXORA LXI PHASE 4.1 — BATCH18 报告

**批次主题**：D.9-C 的 C2-2 —— 根项目依赖安装、正式构建与测试验证
**执行时间**：2026-12-13 11:00 ~ 11:03（GMT+8）
**执行性质**：**只验证，不暂存、不提交、不推送、不部署**
**结论**：✅ **三道门禁全部通过** —— `npm install` / `npm run build` / `npm test` 均退出码 0；33 项测试全通过；自引用符号链接已清除；无任何 C2 以外的源码变化。

---

## 0. 执行摘要（一页版）

| 项目 | 结果 | 判定 |
|---|---|---|
| 前置状态复核 | HEAD `8a61f85`、分支 `feature/feedback-support-system`、status 25、暂存 0、tracked 125 | ✅ |
| 根 `package.json` 自引用 | 已删除（BATCH17 成果），sha `f6fa71aa…` 始终未变 | ✅ |
| `npm install`（禁用 `npm ci`） | exit **0**，`removed 1 package in 15s`，无错误/无漏洞告警 | ✅ |
| 根 `package-lock.json` | sha `1127d4e1…` → `8c3cac38…`；自引用两处记录**已清除** | ✅ |
| `node_modules/nexora-website` 循环链接 | **已消失**（安装自动清理，未手工 `rm`） | ✅ |
| `npm run build`（=`vite build`） | exit **0**，1613 模块，22.82s，**零警告** | ✅ |
| `dist` 产物 | 8 个文件 / 363 KB；主 JS 306309 B、CSS 38505 B；含 21 个 `/api/*` 路径字符串 | ✅ |
| `npm test`（vitest，并发限制 2） | exit **0**，7 文件 / **33 passed / 0 failed / 0 skipped**，43.45s | ✅ |
| 测试告警 | React Router v7 future-flag 提示 ×6 处（非失败，未修改代码） | ⚠️ 记录 |
| `backend/package*.json` | sha 与本批开始前完全一致 | ✅ 未修改 |
| `git status --short` | 25 条，**集合与顺序逐条不变** | ✅ |
| `git diff --check` | exit 0，无空白错误 | ✅ |
| 暂存区 / HEAD / 分支 | 0 / `8a61f85…` / `feature/feedback-support-system` | ✅ 未变 |

---

## 1. 前置状态复核（严格重新读取，不沿用旧假设）

### 1.1 仓库身份

```
$ git rev-parse HEAD
8a61f850cb05415e4dc77159dfc36d731b878012
$ git rev-parse --abbrev-ref HEAD
feature/feedback-support-system
$ git status --short | wc -l
25
$ git diff --cached --name-only | wc -l
0
$ git ls-files | wc -l
125
```

与 BATCH17 结束后状态完全一致。**未推送、无 upstream、无新提交。**

### 1.2 根 `package.json`（BATCH17 成果确认）

```
$ sha256sum package.json
f6fa71aa63eb6ebad5715080ef64f8337e6320ea6b8121149153aaa8109bbf76  package.json
```

`"nexora-website": "file:"` **不在** `dependencies` 中（只剩第 2 行的包名 `"name": "nexora-website"`，属正常标识）。

### 1.3 安装前哈希基线

| 文件 | SHA256 |
|---|---|
| `package.json` | `f6fa71aa63eb6ebad5715080ef64f8337e6320ea6b8121149153aaa8109bbf76` |
| `package-lock.json` | `1127d4e177e543aa57c9e627f2c095025a28d8750f268fc6a3871786553171bd` |
| `backend/package.json` | `69603c6316c2ee1b5273db319f9a3eaaa89bffe4a3adad1ef95174e4175bdb6c` |
| `backend/package-lock.json` | `ea8a96084b4b324ef524591fa9d5ef480c819a56c2c1ee23eb5aa9b18fc9c224` |

安装前 `package-lock.json` 中确有 2 处自引用残留（`:12` 的 `"nexora-website": "file:"` 与 `:2019` 的 `"node_modules/nexora-website"`），`node_modules/nexora-website -> /d/develop/Sources/nexora` 循环符号链接仍存在 —— 与 BATCH17 §7 预判一致。

### 1.4 scripts / 依赖分析（第 1 项要求）

| 段 | 实际内容 | 由此确认的命令 |
|---|---|---|
| `scripts.build` | `vite build` | 正式 build 命令 = **`npm run build`** |
| `scripts.test` | `vitest run` | 正式 test 命令 = **`npm test`** |
| `scripts.lint` | `eslint .` | 本批不执行（R11：无 eslint 依赖，属已知遗留） |
| `dependencies` | 4 条：`lucide-react`, `react`, `react-dom`, `react-router-dom` | 运行时依赖齐备 |
| `devDependencies` | 13 条：3 条 testing-library + `jsdom` + `@types/*` + `@vitejs/plugin-react` + `autoprefixer` + `postcss` + `tailwindcss` + `typescript` + `vite` + `vitest` | 测试栈齐备 |

**门禁判定：前置条件全部满足，进入安装。**

---

## 2. `npm install`（第 2–4 项要求）

### 2.1 命令与结果

```
$ cd D:/develop/Sources/nexora
$ npm install                       # 明确未使用 npm ci
node v22.23.4 / npm v10.9.9
exit code: 0
```

完整日志（5 行，无删减）：

```

removed 1 package in 15s

46 packages are looking for funding
  run `npm fund` for details

```

**实际变更**：仅 `removed 1 package` —— 正是那个自引用符号链接包；**无 added、无 changed、无 removed 其他包**，说明现有 `node_modules` 与 `package.json` 声明一致，BATCH17 删除依赖行后只需要一次收敛。

### 2.2 安装后的 lock 与符号链接

| 检查项 | 安装前 | 安装后 | 判定 |
|---|---|---|---|
| `package-lock.json` SHA256 | `1127d4e177e543aa…` | **`8c3cac38e41027e5779b214b7c5912fb16dcf67a9bf21071009ccd25a60be9ce`** | 已收敛 |
| lock 字节 / 行数 | 90870 B（安装前未单独记录行数） | **90750 B / 3142 行** | 净减 120 B |
| `"nexora-website": "file:"` 记录 | 存在（`:12`） | **0 命中** | ✅ 清除 |
| `node_modules/nexora-website` 条目 | 存在（`:2019`） | **0 命中** | ✅ 清除 |
| `node_modules/nexora-website` 符号链接 | `→ /d/develop/Sources/nexora` | **`No such file or directory`** | ✅ 消失 |
| `package.json` SHA256 | `f6fa71aa…` | `f6fa71aa…`（未变） | ✅ npm 未回写 package.json |

lock 顶层 `packages[""]` 现在的依赖块与 `package.json` 完全对齐：

```json
"dependencies": {
  "lucide-react": "^0.453.0",
  "react": "^18.3.1",
  "react-dom": "^18.3.1",
  "react-router-dom": "^6.26.2"
},
"devDependencies": {
  "@testing-library/jest-dom": "^6.6.3",
  "@testing-library/react": "^16.1.0",
  "@testing-library/user-event": "^14.5.2",
  "@types/react": "^18.3.10",
  "@types/react-dom": "^18.3.0",
  "@vitejs/plugin-react": "^4.3.2",
  "autoprefixer": "^10.4.20",
  "jsdom": "^25.0.1",
  "postcss": "^8.4.47",
  "tailwindcss": "^3.4.13",
  "typescript": "^5.6.2",
  "vite": "^5.4.8",
  "vitest": "^2.1.8"
}
```

**BATCH17 §7.1 标记的 P2 遗留已闭环**（本地 lock 与 package.json 恢复一致；本地 `npm ci` 今后不再会因自引用而失败）。注意根 lock 仍被 `.gitignore:7` 忽略，**不在 C2 的 39 文件提交范围内，也不会进入 Git**。

### 2.3 版本观察（第 9 项要求的「版本异常」）

`npm ls --depth=0` 实际解析版本：

| 声明 | 实际安装 | 说明 |
|---|---|---|
| `vite ^5.4.8` | `5.4.21` | 同一 minor 内的补丁更新，符合 semver |
| `vitest ^2.1.8` | `2.1.9` | 同上 |
| `typescript ^5.6.2` | `5.9.3` | 同一 major 内的 minor 更新，符合 semver |
| `react-router-dom ^6.26.2` | `6.30.6` | 同上 |
| `tailwindcss ^3.4.13` | `3.4.19` | 同上 |
| `@testing-library/react ^16.1.0` | `16.3.3` | 同上 |
| `lucide-react ^0.453.0` / `react 18.3.1` / `react-dom 18.3.1` / `jsdom 25.0.1` | 精确一致 | — |

**判定：无版本异常。** 全部落在其声明的 semver 区间内；本批**未主动升级任何依赖**，也未修改任何版本范围。这些解析结果来自此前已有的 `node_modules`（`npm install` 仅删除 1 包），不是本批引入的新变化。

### 2.4 依赖漏洞 / 安装告警

- `npm install` 日志中**没有** `vulnerabilities`、`EBADENGINE`、`ERESOLVE`、`peer dep missing` 或任何 `WARN` 行 —— 无依赖漏洞告警、无引擎不兼容。
- 唯一信息性输出是 `46 packages are looking for funding`，非告警。
- 本批未单独执行 `npm audit`（严格限定在授权命令集合内）；故「漏洞」结论口径为：**安装过程未报告任何漏洞**，而非一次独立审计扫描的结果。

---

## 3. Build 验证（第 5、8、9 项要求）

### 3.1 命令与结果

```
$ npm run build            # 实际执行 vite build
vite v5.4.21 building for production...
✓ 1613 modules transformed.
rendering chunks...
computing gzip size...
dist/index.html                   2.38 kB │ gzip:  0.79 kB
dist/assets/index-CoLwqai9.css   38.51 kB │ gzip:  6.96 kB
dist/assets/index-BGQsT1gE.js   301.41 kB │ gzip: 87.19 kB
✓ built in 22.82s
exit code: 0
```

- **构建前** `dist` 已存在（8 文件 / 363 KB，来自此前构建）；本次为覆盖式重建，`dist` 条目数仍为 8。
- **零错误、零警告**：没有 chunk-size 警告、没有 sourcemap 警告、没有循环依赖提示。
- 构建过程未访问网络业务 API、未发送邮件。

### 3.2 `dist` 产物清单（构建后实测）

| 文件 | 字节 | 说明 |
|---|---:|---|
| `dist/index.html` | 2376 | SPA 入口（含注入的 JS/CSS 引用） |
| `dist/assets/index-BGQsT1gE.js` | 306309 | 主 JS bundle（gzip 87.19 kB） |
| `dist/assets/index-CoLwqai9.css` | 38505 | 主样式（gzip 6.96 kB） |
| `dist/_redirects` | 24 | 由 `public/_redirects` 复制，SPA fallback |
| `dist/favicon.svg` | 460 | 静态资源 |
| `dist/og-image.svg` | 4267 | 社交分享图 |
| `dist/robots.txt` | 80 | SEO |
| `dist/sitemap.xml` | 806 | SEO |
| **合计** | **363 KB**（8 文件） | — |

`dist` 被 `.gitignore` 忽略，未进入 `git status`（构建前后 status 均为 25 条）。

### 3.3 「API 代码存在」的核查口径

产物 JS 中检出的 `/api/*` 路径字符串共 **21 个唯一值**（说明前端 API 层已被完整打包）：

```
/api/contact                    /api/contact/token
/api/feedback                   /api/feedback/lookup
/api/feedback/reply             /api/feedback/token
/api/feedback/types             /api/auth/email/send-code
/api/auth/email/verify-code     /api/admin/auth/logout
/api/admin/auth/me              /api/admin/auth/send-code
/api/admin/auth/verify-code     /api/admin/console/admins
/api/admin/console/audit        /api/admin/console/dashboard
/api/admin/console/mail         /api/admin/console/mail/overrides
/api/admin/console/mail/policy  /api/admin/console/tickets
/api/admin/console/users
```

API 源码文件（5 个，全部为 C2 未跟踪文件，**未改动**）：

| 文件 | 字节 |
|---|---:|
| `src/api/admin.ts` | 10515 |
| `src/api/auth.ts` | 6911 |
| `src/api/feedback.ts` | 8266 |
| `src/api/admin.test.ts` | 2558 |
| `src/api/feedback.test.ts` | 4603 |

> ⚠️ **重要事实（非本批错误，需在设计阶段记住）**：仓库中**不存在** `functions/` 目录，也**不存在** `public/_routes.json`。因此 `dist` 中只有前端静态资源与 `src/api/*` 客户端调用代码，**没有任何服务端代理实现**。结合您确认的「Cloudflare 未看到 Pages Functions 资源绑定」，可确认：**当前生产形态是纯静态站点 + 直连外部后端**，BATCH9 讨论的同源 `/api` 代理（方案 A）尚未落地。启用它时必须新增 `functions/api/[[path]].ts` 与 `public/_routes.json`（否则会烧掉免费额度），属后续独立授权范围。

---

## 4. Test 验证（第 6–7 项要求）

### 4.1 并发参数的选择说明

用户要求「涉及 Node 并发时优先使用 `--test-concurrency=2`」。实测该参数是 **Jest 专有选项**，vitest 2.1.9 **不支持**：

```
$ ./node_modules/.bin/vitest run --help | grep -c "test-concurrency"
0
```

为遵守「限并发、不跳过测试」的**意图**，改用 vitest 的等价/更保守组合：

```
npm test -- --maxConcurrency=2 --maxWorkers=2 --minWorkers=1
```

- `--maxConcurrency=2`：单个 suite 内并发测试上限 2（对应要求）
- `--maxWorkers=2` / `--minWorkers=1`：worker 数限制在 1–2
- `vitest.config.ts` 本身已设 `fileParallelism: false`，文件级并行已关闭
- **未**使用 `--passWithNoTests`、未跳过/删除任何测试、未修改测试配置

事先确认测试安全性：`vitest.config.ts` 使用 `jsdom` + `src/test/setup.ts`，测试里 `https://api.test` 均为 `vi.stubEnv` 的假地址并配 mock，**本批没有任何真实邮件/验证码/业务 API 调用**。

### 4.2 命令与结果

```
$ npm test -- --maxConcurrency=2 --maxWorkers=2 --minWorkers=1
> nexora-website@1.0.0 test
> vitest run --maxConcurrency=2 --maxWorkers=2 --minWorkers=1

 RUN  v2.1.9 D:/develop/Sources/nexora

 Test Files  7 passed (7)
      Tests  33 passed (33)
   Start at  11:02:21
   Duration  43.45s (transform 375ms, setup 6.10s, collect 3.45s,
                     tests 8.98s, environment 18.60s, prepare 1.82s)
exit code: 0
```

**通过/失败/跳过：33 / 0 / 0。**

### 4.3 逐文件结果

| 测试文件 | 用例数 | 耗时 | 结果 |
|---|---:|---:|---|
| `src/pages/Ticket.test.tsx` | 8 | 1023ms | ✅ |
| `src/pages/Support.test.tsx` | 5 | 5962ms | ✅ |
| `src/api/feedback.test.ts` | 7 | 10ms | ✅ |
| `src/pages/admin/AdminTickets.test.tsx` | 2 | 708ms | ✅ |
| `src/pages/admin/AdminLogin.test.tsx` | 2 | 1263ms | ✅ |
| `src/api/admin.test.ts` | 5 | 11ms | ✅ |
| `src/lib/ticketCredentials.test.ts` | 4 | 8ms | ✅ |
| **合计** | **33** | **43.45s** | **全通过** |

较长的用例（均通过）：`Support page > blocks submission until the email proof is ready` 1472ms、`creates a ticket with the proof token...` 1657ms、`shows a server error...` 1544ms、`prevents duplicate submissions...` 1262ms、`admin login > requests a code...` 921ms。

### 4.4 测试告警（如实记录，未处理）

测试过程中出现 **React Router v7 future-flag 提示**，共 6 条（`stderr`），分布在 `Ticket.test.tsx`、`Support.test.tsx`、`AdminLogin.test.tsx` 三个文件的首个用例：

```
⚠️ React Router Future Flag Warning: React Router will begin wrapping state updates in
   `React.startTransition` in v7. ... (v7_starttransition)
⚠️ React Router Future Flag Warning: Relative route resolution within Splat routes is
   changing in v7. ... (v7_relativesplatpath)
```

- 性质：**升级前瞻提示**，非失败、非错误、非依赖漏洞。
- 成因：`react-router-dom@6.30.6` 默认未开启 v7 两个 future flag。
- 本批**未修改任何代码或配置**去消除它们（严格禁止项：不得为消除警告而擅自升级依赖/改源码）。
- 建议：留待 C3/C4 或独立批次评估是否在 `BrowserRouter`/`createBrowserRouter` 上加 `future={{ v7_startTransition: true, v7_relativeSplatPath: true }}`，并需重新跑测试确认行为无回归。

---

## 5. 仓库状态与未受影响证据（第 6–8 项要求）

### 5.1 `git status --short`（构建+测试后）

```
 M index.html
 M package.json
 M public/robots.txt
 M public/sitemap.xml
 M src/App.tsx
 M src/components/Footer.tsx
 M src/components/Navbar.tsx
 M src/config/site.ts
 M src/pages/Contact.tsx
 M tsconfig.app.json
?? deploy/
?? docs/
?? src/api/
?? src/components/CodeInput.tsx
?? src/components/admin/
?? src/components/support/
?? src/hooks/useEmailVerification.ts
?? src/lib/
?? src/pages/Support.test.tsx
?? src/pages/Support.tsx
?? src/pages/Ticket.test.tsx
?? src/pages/Ticket.tsx
?? src/pages/admin/
?? src/test/
?? vitest.config.ts
```

- 条数 **25**，与 BATCH17 结束后**逐条、同顺序一致** —— 无新增、无减少。
- 10 个 ` M` 全是 C2 修改文件；15 个 `??` 全是 C2/C3/C4 未跟踪路径。
- `package.json` 虽被 npm install 处理，但 sha 未变（`f6fa71aa…`），diff 仍是 BATCH17 后的纯 C2 内容。

### 5.2 `git diff HEAD --stat`（tracked 部分）

```
 index.html                |   2 +-
 package.json              |   8 +-
 public/robots.txt         |   2 +-
 public/sitemap.xml        |  10 +--
 src/App.tsx               |  43 +++++++++-
 src/components/Footer.tsx |  10 +++
 src/components/Navbar.tsx |   1 +
 src/config/site.ts        |  14 +++-
 src/pages/Contact.tsx     | 183 +++++++++++++++++++++++++++++++++++++++++++++-
 tsconfig.app.json         |   3 +-
 10 files changed, 263 insertions(+), 13 deletions(-)
```

`git diff --check` → exit **0**，无空白错误。（未跟踪的 C2 新增文件不出现在该 stat 中，属正常。）

### 5.3 关键指针与旁证

| 项 | 值 | 判定 |
|---|---|---|
| HEAD | `8a61f850cb05415e4dc77159dfc36d731b878012` | 未变 |
| 分支 | `feature/feedback-support-system` | 未变 |
| 暂存文件数 | **0** | 未变 |
| tracked 文件数 | 125 | 未变 |
| `package.json` sha | `f6fa71aa…` | 未变 |
| `backend/package.json` sha | `69603c63…` | ✅ 未修改 |
| `backend/package-lock.json` sha | `ea8a9608…` | ✅ 未修改 |
| backend 目录 npm 操作 | **0 次** | ✅ |
| `.env` / 数据库 / 生产数据 | 未触碰 | ✅ |
| 邮件 / 验证码 / 业务 API | 未发送、未调用 | ✅ |
| Cloudflare / LXI / DNS | 未访问 | ✅ |
| git 写命令 | **0 次**（无 add/commit/push/reset/checkout/clean） | ✅ |
| 备份 / 清理操作 | 未执行 | ✅ |
| C2 以外的源码变化 | **0** | ✅ |

**结论：本批唯一持久性变更**是「根 `package-lock.json` 内容收敛」与「`node_modules` 移除 1 个自引用链接包」，二者都是**明确授权范围**内的产物；加上 `dist` 覆盖重建（被忽略）。工作区源码集合完全不变。

---

## 6. 命令与退出码总表

| # | 命令 | 退出码 | 备注 |
|---|---|---:|---|
| 1 | `git rev-parse HEAD` / `--abbrev-ref HEAD` | 0 | 前置复核 |
| 2 | `git status --short` / `git diff --cached --name-only` | 0 | 25 / 0 |
| 3 | `node --version` / `npm --version` | 0 | v22.23.4 / 10.9.9 |
| 4 | **`npm install`** | **0** | `removed 1 package in 15s` |
| 5 | **`npm run build`** | **0** | 1613 模块，22.82s，零警告 |
| 6 | **`npm test -- --maxConcurrency=2 --maxWorkers=2 --minWorkers=1`** | **0** | 33/33 通过 |
| 7 | `npm ls --depth=0` | 0 | 17 个顶层依赖，无异常 |
| 8 | `git diff --check` | 0 | 无空白错误 |

日志留存（仓库外，不进入 git）：
- `/tmp/nexora-batch18-npm-install.log`
- `/tmp/nexora-batch18-build.log`
- `/tmp/nexora-batch18-test.log`

---

## 7. 剩余待办与待授权

### 7.1 C2 当前进度

| 步骤 | 内容 | 状态 |
|---|---|---|
| C2-1 | 删除根 `package.json` 自引用依赖 | ✅ BATCH17 |
| **C2-2** | **npm install + build + test 三道门禁** | ✅ **本批完成** |
| C2-3 | 39 文件 `git add`（10 修改 + 29 新增） | ⏸ 待授权 |
| C2-4 | 暂存复核（预期 39 条 + `git diff --cached --check`） | ⏸ 待授权 |
| C2-5 | 本地 commit（不推送） | ⏸ 待授权 |

C2 边界仍为 **39 文件 = 10 修改 + 29 新增**，API 路径 ↔ 后端路由 29 条 0 差异，零跨层引用。C2-2 未改变该边界（根 lock 被 gitignore、不在 39 内）。

### 7.2 本批新增的待评估项（不阻塞 C2）

| 编号 | 项 | 性质 | 建议 |
|---|---|---|---|
| R18-1 | React Router v7 future-flag 警告 ×6 | 前瞻提示，非失败 | 独立批次评估加 `future` 标志，勿在 C2 顺手改 |
| R18-2 | 无 `functions/` 与 `public/_routes.json` | 确认了 BATCH9 方案 A 未实施 | 若要同源代理，须单独设计/授权，并同时处理 `trust proxy=1` 导致限流退化的风险 |
| R18-3 | `dist` 主 JS 301.41 kB（gzip 87.19 kB） | 无 Vite chunk-size 警告，未超阈值 | 无需处理 |

### 7.3 仍未确认的 Cloudflare 侧事实（沿用编号）

U2（Variables 表是否 Production/Preview 均空）、U7（自定义域绑定）、U9（`master` 分支保护）。已确认项：Production branch=`master`、自动部署 Enabled、Build=`npm run build`、Output=`dist`、Build system V3、Fail open、无 Functions 绑定。

---

## 8. 判定

**BATCH18 通过。** 三道门禁全绿：

- `npm install` exit 0，自引用消除，lock 收敛，符号链接清除；
- `npm run build` exit 0，零警告，`dist` 8 文件 / 363 KB，前端 API 层 21 个路径完整打包；
- `npm test` exit 0，7 文件 / 33 用例**全通过、零跳过**，仅 6 条 React Router v7 前瞻提示（已如实记录，未处理）。

仓库身份、暂存区、25 条 status、tracked 125、backend 包文件、源码集合**全部未变**；未做任何 git 写、部署或外部服务操作。

**本批到此停止，等待审核与下一步授权（C2-3）。**
