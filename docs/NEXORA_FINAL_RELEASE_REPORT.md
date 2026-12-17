# Nexora — Final Release Report（正式发布报告）

- 版本：正式发布候选（`feature/ux-completion` → `master`）
- 生成日期：2026-12-17（GMT+8）
- 发布范围：现有网站、注册用户系统、Support / Tickets、Admin / Owner/Admin 安全管理系统
- 明确暂缓：AI Assistant / AI Customer Service（本版本不包含、不启用、不需要 AI API Key）
- 当前状态：**发布前检查、测试、构建与本地迁移验证已完成；生产数据库迁移 / Owner 初始化 / 正式部署等待人工安全门确认后执行**（见第 12、14 节）

---

## 1. 本次发布功能范围

| 模块 | 发布内容 |
|---|---|
| 公共网站 | Home、About、Services、Contact、Support、Ticket 查询、Privacy、NotFound；响应式导航 / Footer / SEO；Cloudflare Pages SPA 路由（`public/_redirects`） |
| 联系与工单 | 联系表单、Support 工单提交、工单凭据查询、工单线程、回复与状态流转；邮箱验证码（访客验证）与 `emailProofToken` 机制 |
| 注册用户系统 | 注册、邮箱验证、登录/登出、忘记密码 / 重置密码、个人中心、个人资料、我的工单列表 / 新建工单 / 工单详情与回复；用户 Session + CSRF + Origin 保护、邮箱域名白名单（DB 管理） |
| 管理后台（Admin） | 管理员密码登录 / 验证码登录、强制改密、工单管理、用户查询、邮件策略 / 覆盖 / 发送记录、邮箱域名白名单、Admin 管理与生命周期（创建、重置密码、暂停 / 恢复、角色、软删除）、审计日志、登录历史、Session 管理 |
| Owner/Admin 安全体系（Phase 1–6） | Owner 显式 Bootstrap / Recovery、细粒度权限（17 个权限键，默认普通 Admin 8 项窄基线）、Owner-only 保护、双 Cookie Impersonation（只读 / 可结束 / 绑定 Owner Session / 全量审计）、旧 `ADMIN_TOKEN` 通道默认关闭且与 console 隔离 |
| 数据库迁移 | migration 001–011（当前最新 `user_version = 11`），含 v5/v7/v8/v9/v10 升级路径测试 |
| 生产部署配置 | 前端生产构建默认 API 基址 `https://alexmike.lxi.be`（`VITE_API_BASE_URL` 可覆盖）；后端环境模板、部署 / 备份 / 恢复草案；README / 部署文档同步更新 |

### 本阶段为发布新增的配置修正

1. `src/config/site.ts`：生产构建（`import.meta.env.PROD`）在未配置 `VITE_API_BASE_URL` 时使用正式 API 基址 `https://alexmike.lxi.be`，避免 Cloudflare Pages 未设置面板变量时生产包退化为静态空配置；本地开发仍读取 `.env.local`（`http://localhost:3000`），测试环境仍为空。
2. `README.md` / `backend/README.md`：补全 migration 006–011 列表、邮箱域名白名单来源说明与生产构建 API 说明，仅文档修正，不改变业务功能。

---

## 2. 暂缓的 AI 功能及处理方式

- **结论**：当前工作区与发布代码中**不存在** AI Assistant / AI Customer Service 的页面、路由、导航入口、API 客户端、后端路由或依赖；`grep` 检索 `src/` 与 `backend/src/` 的 AI/Chatbot/OpenAI/Gemini/Claude 等关键字**零命中**。
- **发布处理**：
  1. 不新增、不启用任何 AI 页面或入口，无需隐藏/禁用不存在的 UI；
  2. 不配置 AI API Key，不引入 AI 相关依赖或环境变量；
  3. 不删除任何与 AI 无关的正常业务代码；
  4. 本地 `.workbuddy-ai/` 是 AI 开发工具的工作目录，已被 `.gitignore` 忽略，不进入发布提交、不进入构建产物、不部署。
- **生产影响**：无。正式版本中 AI Assistant 不会出现在导航、页面或 API 中。

---

## 3. 发布文件清单

发布提交仅包含以下范围（完整路径见附录 A）：

| 分类 | 数量 | 说明 |
|---|---:|---|
| 修改的已跟踪文件 | 61 | 前端源码/测试、后端源码/测试、README、`.env.example`、`deploy/env.production.example`、`src/config/site.ts` |
| 新增的后端源码 / 迁移 / 脚本 | 27 | migration 006–011、用户/权限/模拟/会话服务与仓库、`bootstrap-owner.js` 等 |
| 新增的后端测试 | 20 | Phase 2–6、用户、权限、生命周期、迁移升级、屏蔽账号、Owner Bootstrap 等 |
| 新增的前端源码 / 测试 | 24 | 账户页面与 API、Admin 新增页面、Contact/Admin 测试等 |
| 新增的发布文档 | 8 | `NEXORA_OWNER_ADMIN_ARCHITECTURE_AUDIT.md`、Phase 1–5 报告、`NEXORA_OWNER_ADMIN_FINAL_AUDIT.md`、本报告 |
| **合计** | **140** | 不含任何数据库、环境文件、依赖、构建产物、日志或秘密 |

**决定纳入版本的文件说明**：

- **Phase 6 新增测试 `backend/test/admin-phase6-final-audit.test.js`**：**纳入**。它覆盖最终权限矩阵、模拟安全、过期模拟、失败审计、秘密扫描、非法 Cookie、软删除 Owner 等回归，属于发布质量门禁。
- **`docs/NEXORA_OWNER_ADMIN_FINAL_AUDIT.md`**：**纳入**。Phase 6 最终审计报告是本次发布的安全验收依据。
- **Phase 1–5 Owner/Admin 报告与架构审计**：**纳入**，构成 Phase 1–6 的完整追溯链。
- **其他历史批次报告（40 份未跟踪文档）**：**不纳入本次发布提交**，保留在工作区原位，不修改、不删除；列入第 4 节排除清单。

---

## 4. 排除文件清单

以下内容**明确不进入 Git / 不进入生产发布**：

1. **本地环境与秘密文件**（均被 `.gitignore` / `backend/.gitignore` 忽略）：
   - `.env.local`（本地开发 `VITE_API_BASE_URL=http://localhost:3000`）
   - `backend/.env`（本地后端密钥与 Resend key，权限仅本地）
   - 生产 `.env`（位于 LXI `/workspace/apps/nexora-test/.env`，绝不复制到本地/仓库；归档备份仅留在服务器 `/workspace/backups` 且权限 600）
2. **数据库与本地数据**：
   - `backend/data/dev.db`、`dev.db-wal`、`dev.db-shm`
   - 根目录空目录 `data/`
   - 本地临时 `/tmp/nexora-prod-copy-20261217.db`（生产库只读验证副本，不提交）
   - 生产数据库 `/workspace/apps/nexora-data/nexora.db*`（不纳入 Git、不当作生产库上传）
3. **依赖、构建与缓存**：`node_modules/`、`backend/node_modules/`、`dist/`、`.wrangler/`、`*.tsbuildinfo`
4. **本地工具/代理目录**：`.workbuddy/`、`.workbuddy-ai/`
5. **未纳入发布的历史文档（40 份，保持 untracked、原位不改）**：
   - `docs/NEXORA_ADMIN_PASSWORD_BACKEND_AUDIT.md`、`NEXORA_ADMIN_PASSWORD_LOGIN_REPORT.md`
   - `docs/NEXORA_BACKEND_G2_FINAL_PRECOMMIT_AUDIT.md`、`NEXORA_BATCH_B_INTEGRATION_ACCEPTANCE.md`、`NEXORA_BATCH_C_SECURITY_DATABASE_AUDIT.md`、`NEXORA_BATCH_D_HOSTING_DEPLOYMENT_ASSESSMENT.md`、`NEXORA_BATCH_E_FINAL_PRODUCTION_HANDOFF.md`
   - `docs/NEXORA_EMAIL_DOMAIN_ALLOWLIST_IMPLEMENTATION_REPORT.md`、`NEXORA_FINAL_DELIVERY_BASELINE_AUDIT.md`、`NEXORA_FINAL_IMPLEMENTATION_HANDOFF.md`、`NEXORA_FINAL_RELEASE_PREPARATION_REPORT.md`、`NEXORA_FINAL_SPRINT_REPORT.md`
   - `docs/NEXORA_G1_*`、`NEXORA_G3_PRECOMMIT_AUDIT.md`、`NEXORA_G8_UNIFIED_CONTACT_TICKETS_REPORT.md`（共 8 份）
   - `docs/NEXORA_LXI_PHASE4_1_BATCH32_REPORT.md` 至 `BATCH41A_REPORT.md`、`BATCH38B1_1_MANUAL_CHECKLIST.md`（共 13 份）
   - `docs/NEXORA_MIGRATION_005_PRECOMMIT_AUDIT.md`、`NEXORA_POST_005_WORKTREE_AUDIT.md`、`NEXORA_README_FINAL_AUDIT.md`、`NEXORA_README_REVISION_REPORT.md`
   - `docs/NEXORA_REGISTERED_USER_IMPLEMENTATION_REPORT.md`、`NEXORA_REGISTERED_USER_PHASE0_AUDIT.md`、`NEXORA_UX_AND_CREDENTIALS_COMPLETION_REPORT.md`、`NEXORA_UX_COMPLETION_REPORT.md`
6. **不得提交的测试/临时内容**：任何 `/tmp` 日志、`git status` 中的临时脚本/构建产物；`.env.production` **未创建**（生产 API 基址由代码默认值与可选 `VITE_API_BASE_URL` 提供，不引入 `.env` 文件入 Git）。

---

## 5. 测试和构建结果

全部命令在本轮发布候选代码上实际执行，使用隔离临时数据库与邮件 stub（`https://resend.test`），**未发送真实邮件**：

| 检查 | 命令 | 结果 |
|---|---|---|
| 后端完整测试 | `cd backend && node --test test/*.test.js` | **50 个测试文件，525 项测试全部通过；0 失败 / 0 跳过**（退出码 0） |
| 前端完整测试 | `npx vitest run` | **19 个测试文件，123 项测试全部通过**（退出码 0） |
| TypeScript 检查 | `npx tsc --noEmit -p .` | **通过，0 错误**（退出码 0） |
| 生产构建 | `VITE_API_BASE_URL=https://alexmike.lxi.be npm run build` | **成功**：1633 modules transformed；`dist/index.html` 2.38 kB / gzip 0.79 kB，CSS 44.60 kB / gzip 7.90 kB，JS 427.38 kB / gzip 108.33 kB |
| 产物注入检查 | 检查 `dist/assets/index-*.js` | `https://alexmike.lxi.be` 出现 **2 次**；`http://localhost:3000` 出现 **0 次**；`RESEND_API_KEY` / `FORM_SECRET` / `IP_SALT` / `nexora_admin` / 真实 key / 测试邮箱模式 **0 命中** |
| 生产库副本迁移验证 | 只读复制生产库到临时文件 → `DB_PATH=<tmp> DB_DRIVER=node:sqlite NODE_ENV=production node scripts/db-init.js --check` | v4 → v11 全部迁移成功；`version: 11 (verified)`；`integrity_check: ok`；`foreign_key_check: 0 violation(s)`；24 张表完整；原生产库未被写入 |
| 专项覆盖 | 后端测试包含 | 用户注册/登录/邮箱验证/密码重置（`user-accounts.test.js`、`unified-contact-tickets.test.js`）；工单完整流程（`feedback-api`、`admin-tickets`、`admin-phase4-security`、`unified-contact-tickets`）；Owner/Admin 权限矩阵（`admin-permissions`、`admin-fine-permissions`、`admin-phase6-final-audit`）；Impersonation 安全（`admin-phase5-impersonation`、`admin-phase5-upgrade`、`admin-phase6-final-audit`）；迁移升级（`user-migration-upgrade` v5、`admin-lifecycle-upgrade` v7、`admin-permissions-upgrade` v8、`admin-phase4-upgrade` v9、`admin-phase5-upgrade` v10 → v11） |

> 说明：以上为完整套件结果，不是仅新增测试结果；构建前未删除、跳过或放宽任何测试。

---

## 6. 生产环境变量清单（只列名称，不显示秘密值）

### 6.1 LXI 后端（`/workspace/apps/nexora-test/.env`，权限 600）

| 变量名 | 必填/现状 | 用途与要求 |
|---|---|---|
| `NODE_ENV` | 必填，现状 `production` | 启用生产校验、Secure Cookie、拒绝占位符秘密 |
| `PORT` | 现状 `3000` | API 监听端口（保持与现有 LXI/Apache 反代一致，不擅自改动） |
| `DB_PATH` | 必填，现状 `/workspace/apps/nexora-data/nexora.db` | 生产 SQLite 持久路径（在 `public_html` 外） |
| `DB_DRIVER` | 必填，现状 `node:sqlite` | 固定使用 Node 24 内置 `node:sqlite`，不回退原生驱动 |
| `ALLOWED_ORIGINS` | 必填，现状两个正式前端域 | CORS 白名单（`https://nexora.christina.dpdns.org`、`https://nexora-lfb.pages.dev`） |
| `PUBLIC_ORIGIN` | 必填，现状 `https://nexora.christina.dpdns.org` | 邮件/工单链接与 CSRF Origin 允许集 |
| `IP_SALT` | 必填，现状已配置（长度 65） | IP 哈希盐；值不显示、不落 Git/日志 |
| `FORM_SECRET` | 必填，现状已配置（长度 65） | 表单/验证 token HMAC 密钥；与 `IP_SALT` 独立 |
| `ADMIN_TOKEN_ENABLED` | 现状 `false` | 保持旧 Bearer 通道关闭 |
| `ADMIN_TOKEN` | 应保持为空/不存在 | 生产不启用静态 token |
| `ADMIN_COOKIE_SECURE` | 现状 `true` | HTTPS 下必须 `true` |
| `ADMIN_COOKIE_SAMESITE` | 现状 `None` | 跨站前端必须大写 `None`；同源改造后才可改 `Lax` |
| `RESEND_API_KEY` | 现状已配置（长度 37） | Resend 受限发送 key；值不显示、不入 Git/日志 |
| `RESEND_FROM_EMAIL` | 现状已配置 | 须为 Resend 已验证域发件地址 |
| `RESEND_API_BASE_URL` | 现状 `https://api.resend.com` | Resend API 基址 |
| `ADMIN_OWNER_EMAIL` | 现状存在但新代码已忽略 | 旧版启动种子遗留键；不参与新 Owner 逻辑，后续可清理 |
| `DIAG_TOKEN` | 现状存在但新代码已不再使用 | 旧诊断接口遗留键；不参与新版本，后续可清理 |
| 可选调优（未显式配置时使用安全默认值） | 按需 | `ADMIN_SESSION_TTL_SECONDS`、`ADMIN_SESSION_MAX_TTL_SECONDS`、`ADMIN_CODE_TTL_SECONDS`、`ADMIN_CODE_MAX_ATTEMPTS`、`ADMIN_CODE_RESEND_COOLDOWN_SECONDS`、`ADMIN_IMPERSONATION_TTL_SECONDS`（默认 900，范围 60–1800）、`LOGIN_MAX_ATTEMPTS_PER_IP/USER`、`LOGIN_IP/USER_WINDOW_SECONDS`、`RESEND_TIMEOUT_MS`、`BODY_LIMIT`、`LOG_LEVEL` |

### 6.2 Cloudflare Pages 前端（Build-time）

| 变量名 | 要求 |
|---|---|
| `VITE_API_BASE_URL` | 可选覆盖，值应为正式 API 基址 `https://alexmike.lxi.be`（无尾斜杠）；未设置时 `src/config/site.ts` 生产构建自动使用同一默认值。仅公开基址，不含秘密 |
| `NODE_VERSION` | 建议 `20`（与 `.nvmrc` / Vite 5 匹配；Pages 不读取 `.nvmrc`） |

> 禁止将任何后端密钥（`IP_SALT`、`FORM_SECRET`、`RESEND_API_KEY`、`ADMIN_TOKEN`）配置为 `VITE_*` 或写入前端仓库/构建产物。

---

## 7. 数据库 migration 001–011 部署顺序

1. 部署前先备份生产库（第 12 节），记录 `PRAGMA user_version` 与 `sha256`。
2. 目标库当前实测：`user_version = 4`，`quick_check = ok`，14 张表，已有 1 个 Owner 管理员行与 1 条邮件策略/覆盖记录。
3. 新版本启动或执行 `npm run db:init` 时，迁移按以下固定顺序逐项在事务中应用（`PRAGMA user_version` 门控，已应用版本自动跳过，不重复执行）：
   1. `001_init.sql`（既有）— 联系消息、限流
   2. `002_feedback.sql`（既有）— 管理员/会话/审计、工单/回复/事件
   3. `003_email_verification.sql`（既有）— 验证码哈希与发送台账
   4. `004_admin_console.sql`（既有）— Admin 邮箱身份、登录码、邮件策略
   5. `005_username_unique.sql`（既有）— 管理员用户名 `COLLATE NOCASE` 唯一索引（含只读冲突预检）
   6. `006_user_accounts.sql` — 注册用户、用户会话、用户验证码/发送台账、工单归属
   7. `007_email_domain_allowlist.sql` — 注册邮箱域名白名单表（种子 31 个原硬编码域）
   8. `008_admin_lifecycle.sql` — 强制改密、密码时间、软删除列与索引
   9. `009_admin_permissions.sql` — 权限目录（17 键）与授权表；现有普通 Admin 窄基线，Owner 仍按角色授权
   10. `010_admin_audit_sessions.sql` — 审计快照/结果/摘要列、登录历史表、会话索引
   11. `011_admin_impersonation.sql` — 模拟会话表、审计模拟上下文字段、`admins.impersonate` 权限键
4. 预期结果：`user_version = 11`，`integrity_check = ok`，`foreign_key_check = 0`，表共 24 张（含 `_diag_probe` 遗留表）。
5. 已用生产库只读副本验证 v4→v11 全链升级成功、数据行保留、无外键错误；**正式迁移尚未执行，须先完成备份并获得人工确认**。
6. 回滚：迁移为增量加列/加表，旧代码不得打开 v11 库（版本高于构建时会拒绝启动）；若需回滚，必须同时恢复旧代码与迁移前数据库备份（见第 12 节）。

---

## 8. LXI 后端部署步骤

> 目标：`alexmike@panel.lxi.be:2222`（私钥 `~/.ssh/lxi_workbuddy_ed25519`），应用目录 `/workspace/apps/nexora-test`，数据库 `/workspace/apps/nexora-data/nexora.db`。当前生产进程在发布前探测中出现 `503 Service temporarily unavailable` / 超时，且远程仍为旧代码、schema v4；这些现状纳入部署前检查与验收。

1. **冻结与备份**（人工确认后执行）：
   - 记录远程当前文件清单、`sha256`、`.env` 哈希、数据库 `sha256/size/mtime`、`user_version`；
   - 通过 SQLite 只读备份 API 生成新备份 `/workspace/backups/nexora-data-<UTC>.db`（不覆盖既有备份，校验 integrity/quick_check）；
   - 复制 `.env` 到 `/workspace/backups/nexora-test.env.<UTC>`（600）；
   - 打包现有应用目录为 `/workspace/backups/nexora-test-app-<UTC>.tar.gz`（排除 `node_modules` 可选，但至少保留 `.env` 单独备份；600）。
2. **上传新后端到 staging（不触碰活动目录）**：
   - 将本地 `backend/` 中源码、迁移、脚本、`package.json`、`package-lock.json`、`.env.example`、README（**不含** `.env`、`node_modules`、`data`、`test` 可选）打包 → SSH 管道解压到 `/workspace/staging/nexora-release-<UTC>/`；
   - 生成 `MANIFEST.sha256`，在远端校验每个文件哈希与本地一致。
3. **远端隔离验证（不动生产库）**：
   - 在 staging 用远程 Node 24 + `DB_DRIVER=node:sqlite` 对生产库临时副本运行 `node scripts/db-init.js --check`（或复制到 `/tmp` 的副本），确认 v4→v11 迁移与完整性；
   - 检查新代码导入、语法与包依赖满足（`npm ls --omit=dev` 只读确认 `express`、`cors`、`dotenv` 存在；原生 `better-sqlite3` 不使用，因 `DB_DRIVER=node:sqlite`）。
4. **写入活动目录**（确认备份完成且已获授权后）：
   - 将 staging 文件覆盖/同步到 `/workspace/apps/nexora-test` 的对应路径，**保留** `.env`、`node_modules/`、`data/`、`public_html`；
   - 落地后 `sha256sum -c` 校验，确认 `.env` 哈希未变、数据库文件未被触碰。
5. **重启/唤醒应用**：
   - 通过 LXI 面板对 `nexora-test` Managed Website 执行 restart（SSH 沙箱位于 `bwrap` 命名空间内，无 systemd/宿主进程控制权限）；若平台按需冷启动，则首次请求触发启动。启动时 `getDb()` 自动按第 7 节执行迁移 005–011。
   - 观察启动日志/`/health`：期望 HTTP 200，`dbUp:true`，`schema:ok`，`schemaVersion:11`；确认 `cors allow-list` 为两个正式域、`legacy contact-message token: disabled`。
6. **失败即停**：若 `/health` 非 200、迁移失败或启动日志出现配置/权限错误，立即恢复旧应用目录与旧 `.env`，必要时用备份恢复数据库，禁止带病继续。
7. **生产 Owner 初始化/恢复**：见第 11 节；仅在数据库迁移完成且 `/health` 正常后执行。

---

## 9. Cloudflare Pages 前端部署步骤

1. 在本地完成 `npm run build` 验证（已通过；生产基址已注入）。
2. 提交并推送 `feature/ux-completion` 到 GitHub，创建指向 `master` 的 PR，等待 GitHub / Cloudflare Pages 预览检查（仓库无 `.github/workflows`，CI 检查由 Cloudflare Pages 提供）；确认预览构建成功、无冲突。
3. 按仓库既有流程合并 PR 到 `master`（使用 GitHub API/网页合并，不绕过检查）。
4. Cloudflare Pages 项目 `nexora-lfb`（连接 `wu-asia/nexora`，生产分支 `master`）自动触发生产构建：
   - Root directory：仓库根目录
   - Build command：`npm run build`
   - Build output directory：`dist`
   - SPA 路由：`public/_redirects`（已入库）
   - `VITE_API_BASE_URL`：面板已配置则以面板为准；未配置时本次代码默认值生效，仍指向 `https://alexmike.lxi.be`
5. 部署后校验：
   - `https://nexora.christina.dpdns.org/` 与 `https://nexora-lfb.pages.dev/` 返回 200；
   - 入口脚本哈希相异于旧营销站（旧 `index-DniHMy8A.js`）；
   - 下载新入口 JS 检查 `grep -c 'https://alexmike.lxi.be' >= 1`、无 `localhost`、无密钥模式；
   - 浏览器访问 `/support`、`/login`、`/admin/login` 等 SPA 路由均回退到 `index.html`。
6. 回滚：Cloudflare Pages → Deployments → 选中上一稳定部署执行 Rollback（秒级，不改 DNS、不动后端）。

---

## 10. Resend 生产邮件配置

- **现有生产配置**（仅列名称，不显示值）：`RESEND_API_KEY`（受限发送 key，长度 37，不落 Git/日志）、`RESEND_FROM_EMAIL`（发件人已配置）、`RESEND_API_BASE_URL=https://api.resend.com`、`RESEND_TIMEOUT_MS`（默认 8000）。
- **发件域要求**：`RESEND_FROM_EMAIL` 域名必须在 Resend 后台已验证；当前发送 key 为 send-only，不能调用 `/domains` / `/emails/:id` 查询，仅用于发送。
- **代码侧验证**：所有邮件发送逻辑通过统一 Resend 客户端；测试套件用 `https://resend.test` stub，不触网；验证码/登录码只存哈希与限速台账。
- **生产发信验收（需人工/单独授权）**：部署后使用测试邮箱走一次验证码发送/校验（或 Owner 登录码），确认 Resend API 200、真实收信、冷却与日限额生效；不得用真实用户邮箱做垃圾测试，不得在报告中输出验证码/API key。
- **失败处理**：若 Resend 返回 401/422/超时，检查 key 权限、发件域验证与出站连通；邮件失败不应影响注册/工单主体非邮件功能（返回明确错误并由前端提示）。

---

## 11. Owner 首次 Bootstrap 步骤

- **原则**：新版本启动**不再**自动创建 Owner、不再读取 `ADMIN_OWNER_EMAIL` 种子、不按邮箱提升普通 Admin；Owner 只能通过正式 CLI `npm run admin:bootstrap-owner` 创建或 `--recovery` 恢复。**不使用默认密码，也不擅自使用默认/未确认的 Owner 邮箱**。
- **当前生产事实**：LXI 生产库 `administrators` 已存在 1 行 `id=1`、`role=owner`（原管理系统遗留 Owner 账号，非新版本自动创建）；迁移 008/009 会保留该行并补齐新列/基线。生产 `.env` 中的 `ADMIN_OWNER_EMAIL` 为旧版遗留键，新代码忽略。
- **操作选项（需用户确认后执行其一）**：
  1. **保留现有 Owner 账号并重置密码（推荐，符合现有生产数据）**：在 LXI 后端目录执行正式 Recovery 流程：
     ```bash
     cd /workspace/apps/nexora-test
     NEXORA_OWNER_RECOVERY_CONFIRM=BOOTSTRAP-OWNER-RECOVERY \
       npm run admin:bootstrap-owner -- <已确认的现有Owner邮箱> --recovery
     ```
     密码通过交互式隐藏输入或受保护的临时 `NEXORA_OWNER_PASSWORD` 环境变量传入（不写入命令行参数、不进日志/报告）；执行后立即 `unset`。会重置 scrypt 哈希、软撤销该 Owner 全部旧 Session、写 `owner_recovered` 审计与安全事件。
  2. **使用新邮箱创建全新 Owner**：仅当用户明确要求替换现有 Owner 时执行；因库中已有 Owner，普通 bootstrap 会 409 `owner_exists`，不得绕过保护；需先按另行授权流程处理现有 Owner 行（本报告不擅自执行）。密码同样由用户提供/安全输入。
- **验收**：Owner 使用邮箱 + 新密码登录 `/admin/login`（以及 `POST /api/admin/auth/password`）成功；无旧 Session 残留；审计出现 Owner 创建/恢复记录且不含密码材料；Owner 可打开 `/admin/admins` 并创建普通 Admin；普通 Admin 无法进入 Owner-only 接口。
- **安全要求**：密码不得写入任何文档、脚本、命令行历史、Git 或聊天输出；建议使用密码管理器生成的高熵密码；生产 Owner 邮箱必须由用户明确确认。

---

## 12. 数据库备份、恢复和回滚方案

### 12.1 备份（生产迁移前必须执行，不覆盖既有文件）

在 LXI 主机以只读方式打开源库，使用 SQLite `Connection.backup()` 生成一致性快照到新文件名 `/workspace/backups/nexora-data-<UTC>.db`（600），并记录 `sha256`、大小、`quick_check`、`user_version`。同时备份：

- `.env` → `/workspace/backups/nexora-test.env.<UTC>`（600）
- 当前应用目录 → `/workspace/backups/nexora-test-app-<UTC>.tar.gz`（600）
- 记录当前 `/health`（若可用）与数据库表行数基线。
- 所有备份均为新文件名，**不覆盖已有备份**（现有 `/workspace/backups` 已有 2026-12-12 历史备份）。

### 12.2 恢复（数据库损坏 / 迁移失败）

1. 停止/暂停新应用（面板停止，避免写库）；
2. 将损坏/新库改名保留为取证副本，不直接删除；
3. 校验选定备份的 `sha256` 与 `quick_check`；
4. 恢复到临时路径并执行 `PRAGMA integrity_check` / `user_version` 检查；
5. 原子替换 `/workspace/apps/nexora-data/nexora.db`；若存在 `-wal`/`-shm`，仅在停服后按 SQLite 要求处理（不得在运行中删除）；
6. 启动服务并验证 `/health`（`dbUp:true`、`schema:ok`、`schemaVersion` 与代码匹配）；
7. 人工抽查注册/工单/管理员数据（仅计数与元数据，不输出敏感内容）。

### 12.3 回滚（新版本运行异常）

- **前端**：Cloudflare Pages 上一部署 Rollback（秒级）。
- **后端应用 + 数据库**：恢复旧应用目录 tar 包与旧 `.env`，停止新进程；恢复迁移前数据库快照（旧代码期望 v4；新库 v11 不能直接被旧代码打开，因此必须同时还原数据库）；启动旧代码并验证 `/health`。
- **仅配置回滚**：恢复 `.env` 备份并重启（无数据库变更时）。
- 任何回滚前保留当前新库与日志副本用于排障；全过程记录操作时间与校验和。

---

## 13. 上线后验收项目

| # | 验收项 | 判定标准 |
|---|---|---|
| 1 | 后端健康检查 | `https://alexmike.lxi.be/health` 返回 200；`dbUp:true`、`schema:ok`、`schemaVersion:11`；无敏感信息泄漏 |
| 2 | 前端正式页面 | `https://nexora.christina.dpdns.org/`、`/about`、`/services`、`/contact`、`/support`、`/ticket`、`/privacy`、404 路由正常；新构建入口脚本已替换旧包 |
| 3 | 前端 API 注入 | 生产入口脚本包含 `https://alexmike.lxi.be`，无 `localhost` / 测试地址 / 密钥 |
| 4 | 注册与邮箱验证 | 注册 → 收验证码 → 验证成功 → 登录成功；错误验证码/不支持域名/限速返回正确错误 |
| 5 | 登录、登出、密码重置 | 登录 Cookie 正常；登出后旧会话失效；忘记密码 → 重置 → 新密码登录；旧密码/旧会话失败 |
| 6 | 个人中心与工单 | `/account` 资料、`/account/tickets` 列表、新建工单、详情与回复正常；用户只能看到自己的工单 |
| 7 | 访客 Support / Tickets | `/support` 提交（含邮箱验证 proof）、`/ticket` 凭据查询、线程展示正常 |
| 8 | Admin 管理 | Admin 登录、强制改密、按授权访问工单/用户/邮件/域名；未授权接口 403/401；审计与登录历史写入且无秘密 |
| 9 | Owner 管理 | Owner 登录成功；可创建/暂停/恢复/重置/删除普通 Admin；权限授予/撤销即时生效；Owner-only 路由普通 Admin 和模拟均 403 |
| 10 | Impersonation | Owner 模拟普通 Admin 可开始；只读模拟写操作 403 且可立即结束；End 后旧模拟 Cookie 重放失败；Owner 原会话有效；审计保留真实 Owner actor |
| 11 | Session 管理 | 撤销会话后旧 Cookie 401；禁用/删除账号无法登录；Owner 会话受保护 |
| 12 | 邮件发送 | Resend 真实发信流程验证通过（测试邮箱/经授权），无密钥泄漏 |
| 13 | AI 隔离 | 正式站点无 AI Assistant / AI Customer Service 页面、导航或接口 |
| 14 | 安全响应头 / Cookie | 正式域 HTTPS、HSTS；`nexora_admin` 为 `HttpOnly; Secure; SameSite=None; Path=/api/admin`；CORS 仅两个正式域；`/api/admin/messages*` 默认 503 |
| 15 | 数据库与持久化 | `user_version=11`，数据完整；重启/冷启动后数据仍在；备份文件可读且校验通过 |
| 16 | 回滚演练准备 | 备份路径、校验和、回滚负责人已记录；异常时可执行前端 Rollback 与后端+DB 恢复 |

---

## 14. 未解决风险和需要人工操作的项目

### 14.1 必须人工确认/执行的安全门（阻塞正式生产部署）

1. **生产数据库备份与迁移执行确认**：当前生产库 v4；在执行备份、写入新后端代码/重启触发 migration 005–011 前，必须等待用户确认本报告第 7、8、12 节操作内容、影响与回滚方案。
2. **Owner 初始化/恢复确认**：需用户明确确认保留现有 Owner 账号（id=1）还是另有安排，并提供安全的 Owner 密码传入方式；不得使用默认密码或未经确认的邮箱。当前尚未执行任何恢复/创建操作。
3. **LXI 面板重启权限**：SSH 沙箱处于 `bwrap` 隔离命名空间，无法直接控制宿主 Managed Website 进程；新后端写入后需要在 LXI 面板执行重启/启动（或由平台下一次请求冷启动，需部署时确认）。当前生产 `/health` 在发布前探测为 503/超时，必须先恢复/重启并在验收中确认根因。
4. **Cloudflare Pages 面板/CI 检查**：本地无 `wrangler` / Cloudflare API 凭据；依赖仓库既有 Git 集成在合并 master 后自动构建部署。若 Pages 项目环境变量或构建配置与预期不符，需在 Cloudflare 面板确认（至少 `VITE_API_BASE_URL=https://alexmike.lxi.be` 或依赖代码默认值、`NODE_VERSION=20`）。
5. **真实邮件验收**：本轮未发送真实邮件；上线后需经授权用测试邮箱验证 Resend 发信、收信与限流。

### 14.2 非阻塞风险与已知限制

| 风险/限制 | 影响 | 处置 |
|---|---|---|
| 生产 LXI 免费 Managed Website 空闲挂起 / 冷启动 / 当前 503 探测异常 | 首包慢或短时不可用；上线前必须确认进程状态 | 部署后通过面板重启与 `/health` 验收；长期建议常驻托管 |
| 跨站第三方 Cookie（Safari/iOS 默认拦截） | Safari/iOS 管理后台不可用（现有架构 A 已知约束） | 明确产品限制；如需全平台支持，后续规划同源代理架构（架构 B） |
| `trust proxy=1` 与 Apache X-Forwarded-For 行为未证实 | 限流/审计 IP 可能失真，不导致权限绕过 | 上线后人工查看访问日志确认；证据前不改配置 |
| 审计/登录历史保留策略未定义 | 表为 append-only，长期容量增长 | 后续制定归档/导出/保留策略（`audit.export` 为预留键） |
| `emailProofToken` 为可重放的无状态 HMAC（15 分钟窗口） | 已有设计取舍，未在本次发布扩大范围 | 保留现状，后续兼容性迁移与开关另行评估 |
| 旧 Bearer 通道 `/api/admin/messages*` | 默认 503 关闭，不在新权限体系内 | 生产保持 `ADMIN_TOKEN_ENABLED=false`；如彻底移除需另行变更 |
| LXI 远端旧 `.env` 含遗留键 `ADMIN_OWNER_EMAIL` / `DIAG_TOKEN` | 新代码忽略，不造成功能/权限影响 | 保留不动，后续可在备份后清理 |
| 未跟踪历史文档未纳入 Git | 不影响运行与构建；仅本地留存 | 保留工作区原位，不修改不删除 |
| 本地 `.env.local` 指向 `localhost:3000` | 仅本地开发生效，未入库/未构建进生产包 | 保持 `.gitignore`；生产构建已验证无 localhost |
| 测试/构建产物 `dist/`、`node_modules/`、`backend/data/` | 被忽略，不进入发布 | 保持不提交；生产使用独立数据库路径 |

---

## 附录 A：发布文件完整清单（140 项）

> 生成规则：`git diff --cached --name-status`（发布提交暂存内容）加上本报告与 7 份 Owner/Admin 文档。运行时有完整清单如下。

共 140 项：

- `修改` `README.md`
- `修改` `backend/.env.example`
- `修改` `backend/README.md`
- `修改` `backend/package.json`
- `新增` `backend/scripts/bootstrap-owner.js`
- `修改` `backend/scripts/set-admin-password.js`
- `修改` `backend/src/app.js`
- `修改` `backend/src/config/emailDomains.js`
- `修改` `backend/src/config/index.js`
- `修改` `backend/src/controllers/auth.js`
- `修改` `backend/src/database/index.js`
- `新增` `backend/src/database/migrations/006_user_accounts.sql`
- `新增` `backend/src/database/migrations/007_email_domain_allowlist.sql`
- `新增` `backend/src/database/migrations/008_admin_lifecycle.sql`
- `新增` `backend/src/database/migrations/009_admin_permissions.sql`
- `新增` `backend/src/database/migrations/010_admin_audit_sessions.sql`
- `新增` `backend/src/database/migrations/011_admin_impersonation.sql`
- `修改` `backend/src/index.js`
- `修改` `backend/src/middleware/adminRoles.js`
- `修改` `backend/src/middleware/adminSession.js`
- `修改` `backend/src/middleware/errorHandler.js`
- `新增` `backend/src/middleware/impersonation.js`
- `修改` `backend/src/middleware/requireAdmin.js`
- `新增` `backend/src/middleware/userSession.js`
- `新增` `backend/src/repositories/adminImpersonations.js`
- `新增` `backend/src/repositories/adminLoginHistory.js`
- `新增` `backend/src/repositories/adminPermissions.js`
- `修改` `backend/src/repositories/admins.js`
- `新增` `backend/src/repositories/emailDomains.js`
- `修改` `backend/src/repositories/feedback.js`
- `新增` `backend/src/repositories/userEmailCodes.js`
- `新增` `backend/src/repositories/userSessions.js`
- `新增` `backend/src/repositories/users.js`
- `修改` `backend/src/routes/admin.js`
- `修改` `backend/src/routes/adminAuth.js`
- `修改` `backend/src/routes/adminConsole.js`
- `新增` `backend/src/routes/user.js`
- `新增` `backend/src/routes/userAuth.js`
- `修改` `backend/src/services/adminAuth.js`
- `修改` `backend/src/services/adminDashboard.js`
- `新增` `backend/src/services/adminImpersonation.js`
- `修改` `backend/src/services/adminManagement.js`
- `新增` `backend/src/services/adminPermissions.js`
- `新增` `backend/src/services/adminSecurity.js`
- `新增` `backend/src/services/adminSessions.js`
- `修改` `backend/src/services/adminTickets.js`
- `修改` `backend/src/services/audit.js`
- `新增` `backend/src/services/emailAllowlist.js`
- `新增` `backend/src/services/ownerBootstrap.js`
- `新增` `backend/src/services/userAuth.js`
- `新增` `backend/src/services/userTickets.js`
- `新增` `backend/src/utils/auditIdentity.js`
- `修改` `backend/src/utils/emailDomain.js`
- `修改` `backend/test/admin-auth.test.js`
- `修改` `backend/test/admin-dashboard.test.js`
- `新增` `backend/test/admin-disabled-account.test.js`
- `新增` `backend/test/admin-fine-permissions.test.js`
- `新增` `backend/test/admin-lifecycle-upgrade.test.js`
- `新增` `backend/test/admin-lifecycle.test.js`
- `修改` `backend/test/admin-mail.test.js`
- `修改` `backend/test/admin-management.test.js`
- `修改` `backend/test/admin-password-login.test.js`
- `新增` `backend/test/admin-password-reset.test.js`
- `新增` `backend/test/admin-permissions-upgrade.test.js`
- `修改` `backend/test/admin-permissions.test.js`
- `新增` `backend/test/admin-phase4-security.test.js`
- `新增` `backend/test/admin-phase4-upgrade.test.js`
- `新增` `backend/test/admin-phase5-impersonation.test.js`
- `新增` `backend/test/admin-phase5-upgrade.test.js`
- `新增` `backend/test/admin-phase6-final-audit.test.js`
- `修改` `backend/test/admin-tickets.test.js`
- `新增` `backend/test/admin-token-default.test.js`
- `新增` `backend/test/admin-token-enabled.test.js`
- `修改` `backend/test/api.test.js`
- `修改` `backend/test/credentials.test.js`
- `修改` `backend/test/driver-contract.test.js`
- `新增` `backend/test/email-domain-allowlist.test.js`
- `修改` `backend/test/email-domain.test.js`
- `修改` `backend/test/email-verification.test.js`
- `新增` `backend/test/owner-bootstrap.test.js`
- `修改` `backend/test/rateLimit.test.js`
- `修改` `backend/test/schema-username-unique.test.js`
- `新增` `backend/test/unified-contact-tickets.test.js`
- `新增` `backend/test/user-accounts.test.js`
- `新增` `backend/test/user-migration-upgrade.test.js`
- `修改` `deploy/env.production.example`
- `新增` `docs/NEXORA_FINAL_RELEASE_REPORT.md`
- `新增` `docs/NEXORA_OWNER_ADMIN_ARCHITECTURE_AUDIT.md`
- `新增` `docs/NEXORA_OWNER_ADMIN_FINAL_AUDIT.md`
- `新增` `docs/NEXORA_OWNER_ADMIN_PHASE1_REPORT.md`
- `新增` `docs/NEXORA_OWNER_ADMIN_PHASE2_REPORT.md`
- `新增` `docs/NEXORA_OWNER_ADMIN_PHASE3_REPORT.md`
- `新增` `docs/NEXORA_OWNER_ADMIN_PHASE4_REPORT.md`
- `新增` `docs/NEXORA_OWNER_ADMIN_PHASE5_REPORT.md`
- `修改` `src/App.tsx`
- `新增` `src/api/account.test.ts`
- `新增` `src/api/account.ts`
- `修改` `src/api/admin.test.ts`
- `修改` `src/api/admin.ts`
- `修改` `src/components/Footer.tsx`
- `修改` `src/components/Navbar.tsx`
- `新增` `src/components/account/AccountGuard.tsx`
- `新增` `src/components/account/AuthShell.tsx`
- `修改` `src/components/admin/AdminLayout.tsx`
- `修改` `src/components/home/Hero.tsx`
- `修改` `src/components/home/SupportCTA.tsx`
- `修改` `src/config/site.ts`
- `新增` `src/context/AccountContext.tsx`
- `新增` `src/pages/Contact.test.tsx`
- `修改` `src/pages/Contact.tsx`
- `修改` `src/pages/Support.test.tsx`
- `修改` `src/pages/Support.tsx`
- `修改` `src/pages/Ticket.tsx`
- `新增` `src/pages/account/AccountDashboard.tsx`
- `新增` `src/pages/account/AccountNewTicket.tsx`
- `新增` `src/pages/account/AccountTicketDetail.tsx`
- `新增` `src/pages/account/AccountTickets.tsx`
- `新增` `src/pages/account/ForgotPassword.tsx`
- `新增` `src/pages/account/Login.tsx`
- `新增` `src/pages/account/Register.tsx`
- `新增` `src/pages/account/ResetPassword.tsx`
- `新增` `src/pages/account/VerifyEmail.tsx`
- `新增` `src/pages/account/account-flow.test.tsx`
- `修改` `src/pages/admin/AdminAdmins.test.tsx`
- `修改` `src/pages/admin/AdminAdmins.tsx`
- `修改` `src/pages/admin/AdminAudit.tsx`
- `新增` `src/pages/admin/AdminChangePassword.test.tsx`
- `新增` `src/pages/admin/AdminChangePassword.tsx`
- `新增` `src/pages/admin/AdminEmailDomains.test.tsx`
- `新增` `src/pages/admin/AdminEmailDomains.tsx`
- `新增` `src/pages/admin/AdminImpersonation.test.tsx`
- `新增` `src/pages/admin/AdminImpersonations.tsx`
- `修改` `src/pages/admin/AdminLogin.test.tsx`
- `修改` `src/pages/admin/AdminLogin.tsx`
- `新增` `src/pages/admin/AdminLoginHistory.tsx`
- `新增` `src/pages/admin/AdminSecurityPages.test.tsx`
- `新增` `src/pages/admin/AdminSessions.tsx`
- `修改` `src/pages/admin/AdminTickets.test.tsx`
- `修改` `src/pages/admin/AdminTickets.tsx`
- `新增` `src/pages/contact-routing.test.tsx`

## 附录 B：排除的历史文档清单（40 项，保持本地未跟踪）

共 40 项：

- `docs/NEXORA_ADMIN_PASSWORD_BACKEND_AUDIT.md`
- `docs/NEXORA_ADMIN_PASSWORD_LOGIN_REPORT.md`
- `docs/NEXORA_BACKEND_G2_FINAL_PRECOMMIT_AUDIT.md`
- `docs/NEXORA_BATCH_B_INTEGRATION_ACCEPTANCE.md`
- `docs/NEXORA_BATCH_C_SECURITY_DATABASE_AUDIT.md`
- `docs/NEXORA_BATCH_D_HOSTING_DEPLOYMENT_ASSESSMENT.md`
- `docs/NEXORA_BATCH_E_FINAL_PRODUCTION_HANDOFF.md`
- `docs/NEXORA_EMAIL_DOMAIN_ALLOWLIST_IMPLEMENTATION_REPORT.md`
- `docs/NEXORA_FINAL_DELIVERY_BASELINE_AUDIT.md`
- `docs/NEXORA_FINAL_IMPLEMENTATION_HANDOFF.md`
- `docs/NEXORA_FINAL_RELEASE_PREPARATION_REPORT.md`
- `docs/NEXORA_FINAL_SPRINT_REPORT.md`
- `docs/NEXORA_G1_FINAL_PRECOMMIT_AUDIT.md`
- `docs/NEXORA_G1_G2_G7_FRONTEND_AUDIT.md`
- `docs/NEXORA_G1_G2_G7_FRONTEND_FINALIZATION_REPORT.md`
- `docs/NEXORA_G1_G2_G7_FRONTEND_FINAL_PRECOMMIT_AUDIT.md`
- `docs/NEXORA_G1_R1_REMEDIATION_REPORT.md`
- `docs/NEXORA_G3_PRECOMMIT_AUDIT.md`
- `docs/NEXORA_G8_UNIFIED_CONTACT_TICKETS_REPORT.md`
- `docs/NEXORA_LXI_PHASE4_1_BATCH32_REPORT.md`
- `docs/NEXORA_LXI_PHASE4_1_BATCH33_REPORT.md`
- `docs/NEXORA_LXI_PHASE4_1_BATCH34_REPORT.md`
- `docs/NEXORA_LXI_PHASE4_1_BATCH35_REPORT.md`
- `docs/NEXORA_LXI_PHASE4_1_BATCH36_REPORT.md`
- `docs/NEXORA_LXI_PHASE4_1_BATCH37_REPORT.md`
- `docs/NEXORA_LXI_PHASE4_1_BATCH38A_REPORT.md`
- `docs/NEXORA_LXI_PHASE4_1_BATCH38B0_REPORT.md`
- `docs/NEXORA_LXI_PHASE4_1_BATCH38B1_1_MANUAL_CHECKLIST.md`
- `docs/NEXORA_LXI_PHASE4_1_BATCH38B1_REPORT.md`
- `docs/NEXORA_LXI_PHASE4_1_BATCH39_REPORT.md`
- `docs/NEXORA_LXI_PHASE4_1_BATCH40_REPORT.md`
- `docs/NEXORA_LXI_PHASE4_1_BATCH41A_REPORT.md`
- `docs/NEXORA_MIGRATION_005_PRECOMMIT_AUDIT.md`
- `docs/NEXORA_POST_005_WORKTREE_AUDIT.md`
- `docs/NEXORA_README_FINAL_AUDIT.md`
- `docs/NEXORA_README_REVISION_REPORT.md`
- `docs/NEXORA_REGISTERED_USER_IMPLEMENTATION_REPORT.md`
- `docs/NEXORA_REGISTERED_USER_PHASE0_AUDIT.md`
- `docs/NEXORA_UX_AND_CREDENTIALS_COMPLETION_REPORT.md`
- `docs/NEXORA_UX_COMPLETION_REPORT.md`

---

**报告结束。正式发布提交、PR、CI、部署地址、生产数据库版本与线上验收结果将在执行后由最终验收消息补充报告。**
