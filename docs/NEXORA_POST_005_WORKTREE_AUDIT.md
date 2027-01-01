# NEXORA — Migration 005 后续工作区整理审计

- 审计时间：2026-12-15 10:24–10:35（UTC+8）
- 仓库：`D:\develop\Sources\nexora`，分支 `feature/ux-completion`
- 基准提交：`c5108009355aec9e5bcc513c3c98006cbe5e6600`（`fix(db): complete admin username uniqueness migration 005`）
- 审计方式：**只读**。未修改任何源文件、未暂存/提交、未推送/合并、未执行迁移、未访问生产、未创建 Migration 006。唯一新建文件为本报告。
- 测试使用独立临时库（`DB_PATH` 指向 `mkdtemp`），`backend/data/dev.db` 前后逐字节不变。

## 0. 结论摘要

005 提交后剩余 **65 项**（34 已跟踪修改 + 31 未跟踪），可归为 **6 组**。其中 3 组（密码登录、UX 导航、Phase 0 报告）边界清晰可独立提交；**前端英文化**与**用户名规则前端**因共享文件（`src/api/admin.ts`、`AdminAdmins.tsx`、`AdminLogin.tsx`）高度交织，必须整组一起提交，不能按功能拆分。未发现 005 遗留的功能代码；唯一与 005 相关的是它的审计/预检报告文档。

**关键判断**：`docs/DEPLOYMENT_P4.md` 已被 005 提交「部分消费」——版本口径已进 commit，密码登录文档仍留在工作区。这是上次提交按授权刻意做的安全拆分，属预期状态，不是遗留错误，但**该文件再次提交时只能提交剩余 hunks**。

---

## 1. 当前 Git 状态

| 项 | 值 |
|---|---|
| 分支 | `feature/ux-completion`（未切换） |
| HEAD | `c510800` = Migration 005 独立提交 |
| staged | **0**（暂存区干净） |
| unstaged | **34** 个已跟踪文件修改 |
| untracked | **31** 个新文件 |
| 合计 | **65 项** |
| 与 origin/master | `1  1`（左=远端领先 1，右=本地领先 1；未 fetch，按上次读数） |
| `dev.db` | `212992B / sha256 c718871d…3845a3 / mtime 12-14 09:23:22`，审计前后不变 |

## 2. 005 提交完整性复查

`git show --stat HEAD` 确认恰好 12 文件、+739/−37，与审计报告 §7 建议清单逐项一致。工作区检索 `005` / `username_unique` / `migration` 只命中 `docs/NEXORA_MIGRATION_005_PRECOMMIT_AUDIT.md`（文档，非代码）。

- **无遗留功能文件**：迁移 SQL、precheck、409 映射、凭证校验、三个部署脚本、`DEPLOYMENT_P4.md` 版本口径均已在 commit 中。
- **无冲突改动**：工作区没有第二个 `user_version`、`COLLATE NOCASE`、迁移注册或 `LATEST_VERSION` 相关修改。
- `docs/DEPLOYMENT_P4.md` 的 staged 部分已在 commit 中（7 处版本口径，密码登录关键词净引入 0）；unstaged 部分只剩 16 行密码登录文档（3 行含关键词），属 G1，不是 005 遗留。
- 审计前通用校验：后端 **398/398**、前端 **57/57**、`tsc -b --noEmit` **0 错误**。

---

## 3. 剩余文件分类清单（65 项）

### G1 — 管理员密码登录（13 文件）

| 文件 | 状态 | 作用 |
|---|---|---|
| `backend/src/utils/password.js` | 新 | scrypt 哈希，`scrypt$N$r$p$salt$key`，恒定时间比较，`random$` 占位拒验 |
| `backend/scripts/set-admin-password.js` | 新 | `npm run admin:password`，密码只从 env/隐藏输入，禁止 argv |
| `backend/test/password-hash.test.js` | 新 | 哈希格式、参数边界、无 trim/无大小写折叠（112 行） |
| `backend/test/admin-password-login.test.js` | 新 | 路由成功/失败/审计（235 行） |
| `backend/test/admin-password-throttle.test.js` | 新 | 限流共用（71 行） |
| `backend/src/services/adminAuth.js` | M | `loginWithPassword()`、诱饵哈希抗时序枚举、统一 401 |
| `backend/src/routes/adminAuth.js` | M | `POST /api/admin/auth/password`，复用登录限流 |
| `backend/package.json` | M | 新增 `admin:password` 脚本 |
| `src/pages/admin/AdminLogin.tsx` | M（**共享**） | 密码页签 + 英文化（HEAD 中文 9 行 → 0） |
| `src/pages/admin/AdminLogin.test.tsx` | M（**共享**） | 密码交互用例 + 英文文案断言 |
| `src/api/admin.ts` | M（**共享**） | `adminPasswordLogin` + `invalid_credentials` 等英文文案 + 404 守卫 + username 类型 |
| `docs/NEXORA_ADMIN_PASSWORD_LOGIN_REPORT.md` | 新 | 实现报告 |
| `docs/DEPLOYMENT_P4.md` | M（**共享，unstaged 部分**） | 16 行密码登录部署说明 |

### G2 — 前端英文化（约 20 文件，`Not found` 修复与 404 守卫）

| 文件 | 状态 | 作用 |
|---|---|---|
| `src/api/auth.ts` | M | 英文文案、调用时 `getApiBaseUrl()`、非结构化 404 守卫 |
| `src/api/feedback.ts` / `feedback.test.ts` | M | 英文文案 + 404 守卫测试 |
| `src/api/admin.test.ts` | M | 404 守卫用例（与 `src/api/admin.ts` 的守卫对应） |
| `src/api/auth.test.ts` | 新 | 路由、`getApiBaseUrl`、404 守卫、结构化错误保留（78 行） |
| `src/lib/ticketFormat.ts` | M | 状态文案英文化 |
| `src/hooks/useEmailVerification.ts` | M | 文案英文化 |
| `src/components/support/EmailVerificationCard.tsx` / `TicketThread.tsx` | M | 文案英文化 |
| `src/pages/Support.tsx` / `Support.test.tsx` | M | 英文化（HEAD 中文 49 行 → 0） |
| `src/pages/Ticket.tsx` / `Ticket.test.tsx` | M | 英文化 |
| `src/pages/Contact.tsx` | M | 英文化 |
| `src/pages/admin/AdminDashboard.tsx` / `AdminTickets.tsx` / `AdminTickets.test.tsx` / `AdminUsers.tsx` / `AdminMail.tsx` / `AdminAudit.tsx` | M | 英文化 |
| `backend/src/utils/validation.js` | M | `EMAIL_DOMAIN_NOT_SUPPORTED_MESSAGE` 中文→英 |
| `backend/test/email-verification.test.js` | M | 对应断言改英文 |

### G3 — UX 页面与导航（6 文件）

| 文件 | 状态 | 作用 |
|---|---|---|
| `src/components/home/SupportCTA.tsx` | 新 | 首页反馈入口（submit + lookup 双入口，73 行） |
| `src/components/Navbar.tsx` | M | 新增 `/ticket` 入口 |
| `src/components/Footer.tsx` | M | 新增 Support/staff 导航区（`/support`、`/ticket`、`/admin`） |
| `src/components/home/Hero.tsx` | M | 移动优先的 support 快捷入口 |
| `src/pages/Home.tsx` | M | 挂载 `<SupportCTA />` |
| `src/App.test.tsx` | 新 | 公共入口、staff 页、404 布局（76 行） |

### G4 — 其他后端修改（0 独立文件）

`backend/src/utils/validation.js` 与 `backend/test/email-verification.test.js` 已归入 G2（英文化），没有既不属于密码登录也不属于英文化的后端改动。

### G5 — Phase 0 普通用户账户系统审计报告（1 文件）

| 文件 | 状态 | 作用 |
|---|---|---|
| `docs/NEXORA_REGISTERED_USER_PHASE0_AUDIT.md` | 新 | 只读架构审计 + 实施计划（489 行），明确不含 Phase 1 代码 |

### G6 — 其他文档与测试归档（20 文件）

| 分组 | 文件 | 数量 |
|---|---|---|
| BATCH 历史报告 | `docs/NEXORA_LXI_PHASE4_1_BATCH{32,33,34,35,36,37,38A,38B0,38B1,38B1_1_MANUAL_CHECKLIST,39,40,41A}_*` | 13 |
| 阶段报告 | `NEXORA_FINAL_RELEASE_PREPARATION_REPORT.md`、`NEXORA_FINAL_SPRINT_REPORT.md`、`NEXORA_UX_COMPLETION_REPORT.md`、`NEXORA_UX_AND_CREDENTIALS_COMPLETION_REPORT.md` | 4 |
| 005 审计 | `NEXORA_MIGRATION_005_PRECOMMIT_AUDIT.md` | 1 |
| `/test` 相关 | `src/App.test.tsx`、`src/api/auth.test.ts`、`src/lib/credentials.test.ts`、`src/pages/admin/AdminAdmins.test.tsx` | 4 |

> 注：上表 4 个测试文件按功能分别归属 G3 / G2 / G7 / G7，列在此处仅为「新增测试文件」盘点，不能整体作为一组提交。

### G7 — 用户名规则前端 / 凭证规范（4 文件，与 005 配套但未提交）

| 文件 | 状态 | 作用 |
|---|---|---|
| `src/lib/credentials.ts` | 新 | 与已提交的 `backend/src/utils/credentials.js` 行为一致的前端校验（108→本文件 66 行） |
| `src/lib/credentials.test.ts` | 新 | 前后端一致性、非法字符（含 CJK）用例（59 行） |
| `src/pages/admin/AdminAdmins.tsx` | M（**共享**） | username 输入 + 英文化（HEAD 中文 13 行 → 0，8 个 hunk 交织） |
| `src/pages/admin/AdminAdmins.test.tsx` | 新 | 用户名非法拦截、重复提示、可选用户名（80 行） |

---

## 4. 各组依赖关系与独立提交可行性

| 组 | 内部依赖 | 对外部依赖 | 能否独立提交 |
|---|---|---|---|
| G1 密码登录 | `password.js` ← `services/adminAuth.js` ← `routes/adminAuth.js`；CLI 脚本独立；前端 `adminPasswordLogin` ← `AdminLogin.tsx` ← 其测试 | 后端 `adminManagement.js`（已在 005 commit，含 `publicAdmin.username`）；前端共享文件见 §5 | **后端可独立**（8 文件 + 文档）；前端因共享文件必须与 G2/G7 同批 |
| G2 英文化 | `auth.ts`/`feedback.ts` ← 各自测试；`validation.js` ← `email-verification.test.js` | `src/api/admin.ts`、`AdminLogin.tsx`、`AdminAdmins.tsx` 中另有英文化改动，属共享文件 | **不可纯拆**：三个共享文件必须同批提交，否则 `tsc` 与测试会红 |
| G3 UX 导航 | `SupportCTA.tsx` ← `Home.tsx`；`App.test.tsx` 验证全部入口 | 仅依赖既有路由和 `site.ts`，不依赖密码/英文化 | **可独立**，且建议优先提交（用户可见价值高、边界干净） |
| G5 Phase 0 报告 | 纯文档 | 无 | **可独立** |
| G6 归档报告 | 纯文档/历史记录 | 无 | **可独立**，但不建议进 master 主提交；可作为单独的 `docs:` 提交 |
| G7 用户名规则前端 | `credentials.ts` ← 其测试；`AdminAdmins.tsx` ← `AdminAdmins.test.tsx`；`admin.ts` 的 `username` 类型 | 后端 `credentials.js` 已在 005 commit；`AdminAdmins.tsx` 调用 `adminAddAdmin({username})`，该类型只在 `admin.ts` 新增 | **不可纯拆**：必须与 G2 共享文件同批，且后端已提交 → 本组提交后前端才与后端契约对齐 |

### 共享文件清单（禁止 hunk 拆分）

| 文件 | 交织的功能 | 原因 |
|---|---|---|
| `src/api/admin.ts` | 英文化（MESSAGES 中→英）、404 守卫、密码登录 `adminPasswordLogin` + `invalid_credentials`、username 类型 | 4 种关注点在同一导出面；拆任一 hunk 会留下未定义类型或丢失文案 |
| `src/pages/admin/AdminAdmins.tsx` | username 输入框（G7）+ 全页英文化（G2） | 8 个 hunk，username 与文案改动互相嵌套（如同一 `<label>` 同时加字段和改文案） |
| `src/pages/admin/AdminLogin.tsx` | 密码页签（G1）+ 英文化（G2） | HEAD 有 9 行中文，密码 UI 与文案重写落在同一批 hunk |
| `src/api/admin.test.ts` | 404 守卫用例 + 英文化文案断言 | 与 `admin.ts` 守卫强耦合 |
| `docs/DEPLOYMENT_P4.md` | 已提交的 005 口径 + 未提交的密码登录文档 | 已按授权做过精确 hunk 拆分；再次提交时必须只取剩余 hunks |

---

## 5. 测试与验证状态

| 项 | 结果 | 说明 |
|---|---|---|
| 后端全量 | **398 / 398 通过** | 含密码哈希 12、登录路由 14、限流 2、005 用户名唯一 15；全部走临时库 |
| 前端全量 | **57 / 57 通过**（11 文件） | 含 `AdminLogin` 密码用例、`App.test` 公共入口、`credentials` 规则、404 守卫 |
| `tsc -b --noEmit` | **0 错误** | 共享文件当前状态自洽 |
| `dev.db` | 逐字节不变 | 测试前后 `c718871d…3845a3` |
| 未执行 | `npm run build` | 会写 `dist/`（已 gitignore）；本批次禁止修改文件，未跑 |
| 未执行 | `db:check` / 迁移 | 会以读写方式打开库；本批次禁止 |

**测试覆盖对拆分的启示**：当前 398+57 是在「全部改动共存」的工作区上跑通的。一旦按组拆成多次提交，**中间提交点**（例如只提 G1 后端、前端还没提）在那一刻无法独立通过全量 `tsc`/测试，因为共享文件的另一侧仍在未提交状态。这不影响最终状态，但意味着 CI 若按每个 commit 跑测试，应只保证**末态**绿，而非中间每步绿。

---

## 6. 推荐提交顺序

按「依赖先行 + 用户价值 + 共享文件一次性消费」排列：

1. **`feat(web): expose support and staff entry points`（G3，6 文件）**
   `SupportCTA.tsx`、`Home.tsx`、`Navbar.tsx`、`Footer.tsx`、`Hero.tsx`、`App.test.tsx`。边界最干净，无共享文件，纯前端。

2. **`feat(admin): add password sign-in and provisioning CLI`（G1 后端 8 文件 + 文档）**
   `password.js`、`set-admin-password.js`、3 个密码测试、`services/adminAuth.js`、`routes/adminAuth.js`、`backend/package.json`、`docs/NEXORA_ADMIN_PASSWORD_LOGIN_REPORT.md`。后端自成闭环；前端部分留到第 3 步。

3. **`refactor(web): unify English copy, 404 handling and credential rules`（G2 + G7 + G1 前端 + G6 测试，约 28 文件）**
   包含全部共享文件：`admin.ts`、`AdminAdmins.tsx`、`AdminLogin.tsx`、`admin.test.ts`、各页面/组件英文化、`credentials.ts` 及测试、`App.test.tsx`（如未在步骤 1 提交）。**一次性提交**可避免中间态类型断裂。`README.md` 建议并入此处（含密码登录 + 测试数字更新）。

4. **`docs: align DEPLOYMENT_P4 with password sign-in`（G1 文档尾）**
   `docs/DEPLOYMENT_P4.md` 剩余 16 行密码登录说明。可与步骤 2 或 3 合并；若单独提交，须再次精确取剩余 hunks。

5. **`docs: record registered-user Phase 0 audit`（G5，1 文件）**
   纯文档，任意时点可提。

6. **`docs: archive historical batch reports`（G6，18 文件）**
   历史交付记录与 005 审计报告。**建议**：不进功能提交，单独 `docs:` 提交，或留在本地（是否进 master 属产品决策）。`docs/NEXORA_LXI_PHASE4_1_BATCH38B1_1_MANUAL_CHECKLIST.md` 是历史手动检查清单，不应被后续脚本改写。

> 密码登录的**生产启用**（在 VPS 上对生产库执行一次 `npm run admin:password`）不属于本工作区整理范围，需单独授权；本次仅涉及本地代码与文档。

---

## 7. 仍需人工决策的事项

1. **共享文件是否接受「大杂烩」提交**（步骤 3）。若坚持按功能细拆，必须用 `git add -p` 按 hunk 处理 `admin.ts` / `AdminAdmins.tsx` / `AdminLogin.tsx`，风险是中间态 `tsc` 红；审计建议一次性提交。
2. **19 份历史报告 + 2 份审计报告是否进 master**（步骤 5–6）。会让 diff 增加一个数量级的文档，建议单独 decide。
3. **生产库 005 冲突预检仍为上线前置**（`SELECT lower(username), COUNT(*) FROM administrators GROUP BY 1 HAVING COUNT(*)>1`），本批次禁止访问生产，未做。
4. **`src/lib/credentials.ts` / `.test.ts` 内的 4 行中文是测试非法样例与注释**（"张三"、"密码密码…"），不是面向用户的英文文案违规，与「全站英文统一」不冲突；如追求零 CJK 可改成日语假名或符号样例，但会削弱「CJK 必拒」的测试语义，暂不建议改。
5. **`README.md:283` 的 `## Roadmap / 待确认事项`** 是内部路线图标题，非面向用户文案，可保留双语。
6. **`docs/DEPLOYMENT_P4.md` 再次提交时的 hunk 边界**：commit `c510800` 已消费 7 处版本口径，工作区仅剩密码登录 16 行；提交时必须重新核对 staged diff，避免重复或漏提。
7. **CF Pages 的 `VITE_API_BASE_URL` 与前端构建产物**仍是部署前置（与本次工作区整理无关，但影响这些前端改动最终是否生效）。
8. **未 fetch**：与 `origin/master` 的关系是上次读数（1/1），本次未同步；任何 push/PR 前应重新 fetch 确认。

---

审计结束。未修改任何源文件、未暂存/提交/推送、未执行迁移、未访问生产。工作区仍为 65 项（另加本报告 1 项），`dev.db` 逐字节未变。等待进一步授权。
