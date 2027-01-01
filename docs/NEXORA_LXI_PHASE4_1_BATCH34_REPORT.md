# NEXORA LXI 迁移 Phase 4.1 — BATCH34 报告

## C1–C4 本地发布前总审计

- **批次**：BATCH34
- **日期**：2026-12-13 13:15 GMT+8
- **性质**：**严格只读总审计** — 未 git 写（add/commit/reset/checkout）、未 push/fetch/pull/merge/rebase、未访问 GitHub/Cloudflare/LXI 面板、未修改任何源码/配置/文档/数据库、未执行部署/脚本/真实邮件、未输出任何真实凭据。唯一写入为本报告。
- **审计目标**：判断 `feature/feedback-support-system` 分支是否具备推送 GitHub 的条件。
- **最终结论**：**CONDITIONAL（建议进入 GitHub 远端只读核验；推送需另行授权）** — 本地 C1–C4 提交链完整、文件范围正确、无真实凭据、前后端一致；部署期仍有若干 P1/P2 风险，均非本地推送阻断项，但必须在真实部署前解决。

---

## 一、当前 Git 基准与状态（实测，未假设历史基准成立）

| 项 | 预期 | 实测 | 结果 |
|---|---|---|---|
| 当前分支 | `feature/feedback-support-system` | 同 | ✅ |
| HEAD | `46fdc5bad7dc211d72d0396ea64bde4f52514d8d` | 同 | ✅ |
| 原始基线 | `66ab2bc` | `66ab2bc7f97550f816e6d10c63300f9e5072bfa7`，是 HEAD 祖先 | ✅ |
| 本地 master | `37661e5` | `37661e55091ccf7d1a1edfa0e4aae6c1808b45e5`（未变） | ✅ |
| `66ab2bc..HEAD` 提交数 | 4 | 4 | ✅ |
| 该区间 merge commit | 0 | **0** | ✅ |
| 暂存区 | 空 | 0 | ✅ |
| 未暂存源码差异 | 0 | 0 | ✅ |
| 未跟踪文件 | 报告类 | 2（BATCH32、BATCH33 报告） | ✅ 符合预期 |

三区明细：
- **暂存**：0。
- **未暂存**：0。
- **未跟踪**：`docs/NEXORA_LXI_PHASE4_1_BATCH32_REPORT.md`、`docs/NEXORA_LXI_PHASE4_1_BATCH33_REPORT.md`（均为本轮后续报告，按约定**不擅自纳入**）。
- 已跟踪文件总数：205。

---

## 二、C1–C4 提交链验证

`git rev-list --parents` 实测四个提交均为**单一父**、首尾相接：

```
46fdc5b (C4) -> 63184f8   docs: add Nexora deployment audit reports
63184f8 (C3) -> 94030f9   chore(deploy): add LXI deployment and maintenance scripts
94030f9 (C2) -> 8a61f85   feat(frontend): add contact, feedback and admin console
8a61f85 (C1) -> 66ab2bc   feat(backend): migrate server to backend, add node:sqlite driver, ...
66ab2bc (基线) -> 37661e5
```

- 连续单父链：**是**（每段恰好 1 父，无分叉）。
- 意外 merge commit：**0**。
- 完整链：C4 `46fdc5b` → C3 `63184f8` → C2 `94030f9` → C1 `8a61f85` → 基线 `66ab2bc` → `37661e5`。
- 结论：**符合预期，无异常。**

---

## 三、四个提交的文件清单与统计

| 提交 | tree | 文件数 | A / M / D | 增 / 删 |
|---|---|---:|---|---|
| C1 `8a61f85` | `f73a8329…` | 100 | 86 A / 2 M / 22 D | +14398 / −728 |
| C2 `94030f9` | `483d1612…` | 39 | 29 A / 10 M / 0 D | +4962 / −13 |
| C3 `63184f8` | `72b337f5…` | 8 | 8 A / 0 M / 0 D | +546 / −0 |
| C4 `46fdc5b` | `4697b891…` | 43 | 43 A / 0 M / 0 D | +11665 / −0 |

范围核对：
- C1 修改文件仅 `.gitignore`、`README.md`；22 个删除**全部为旧 `server/` 目录**（`server/src/**`、`server/test/**`、`server/.env.example` 等），系 C1「migrate server to backend」的预期移除；86 个新增全在 `backend/`，**无越界**。
- C2 全为前端（`src/`、`public/`、`index.html`、`package.json`、`tsconfig.app.json`、`vitest.config.ts` 等），与 BATCH19/20 清单一致。
- C3 全为 `deploy/` 8 个脚本/配置，与 BATCH28/29 一致（含 3×`100755`）。
- C4 全为 `docs/` 43 个文档，与 BATCH31/32 一致。
- 四提交顶层目录分布：`backend`(86) / `docs`(43) / `src`(33) / `server`(22 D) / `deploy`(8) / `public`(2) / 根级 3（`.gitignore`、`README.md`、`index.html`、`package.json`、`tsconfig.app.json`、`vitest.config.ts`）。
- BATCH32/33 报告**未进入任何提交**，仍为未跟踪。
- 结论：**无遗漏、无意外删除、无越界文件。**

---

## 四、安全扫描结果（仅报类型与位置，不泄露值）

对 HEAD 提交树全部 205 个跟踪文件做内容级模式扫描：

| 高危模式 | 命中 |
|---|---|
| 私钥 `BEGIN … PRIVATE KEY` | **0** |
| Resend 真 key `re_…` | **0** |
| `sk-…` | **0** |
| AKIA… | **0** |
| 真实密码赋值 | **0** |
| Cookie/session 值赋值 | **0** |
| 真实 `.env` 文件入树 | **0**（仅 `backend/.env.example` 模板） |
| `Bearer <token>` | **1** — `backend/test/admin-permissions.test.js:100`，测试内 legacy break-glass token 的**占位字符串**（测试上下文，非真实 token） |

区分说明：
- `backend/.env.example`：全部字段为 `<VALUE>` 占位符 + 注释，无真实值；其中已标注「NEVER commit .env」。
- 命中含 `token.js` / `ticketCredentials.ts` / `email-resend.test.js` 等**文件名**：均为 token 工具代码或测试，非凭据本体。
- 审计哈希（git 对象 SHA、文件 SHA256）与示例占位符已在历次批次逐一甄别，非秘密。

结论：**无真实凭据进入提交。**（注：`backend/.env.example` 的 `PUBLIC_ORIGIN=https://nexora.christina.dpdns.org` 为公开域名，非密钥，属已知业务标识。）

---

## 五、前后端一致性

| 检查项 | 结果 |
|---|---|
| 后端路由挂载（`app.js`） | `/api/contact`、`/api/feedback`、`/api/auth`、`/api/admin/auth`、`/api/admin/console`、`/api/admin` 全部就位 ✅ |
| 前端 API 路径 vs 后端 | `src/api/*.ts` 中 `/api/contact`、`/api/feedback`、`/api/feedback/token`、`/api/feedback/lookup`、`/api/feedback/reply`、`/api/auth/email/send-code`、`/api/auth/email/verify-code` 与后端 `feedback.js`/`auth.js` 路由逐条匹配 ✅ |
| 管理员认证 | `adminAuth.js`：`send-code`/`verify-code`/`me`/`logout`；`me`/`logout` 带 `requireAdminSession`，`logout` 带 `requireAdminCsrf` ✅ |
| 管理控制台 | `adminConsole.js` 全路由 `router.use(requireAdminSession)`，写操作 `requireAdminCsrf`，Owner 操作 `requireOwner` ✅ |
| Cookie | `adminSession.js`：HttpOnly + SameSite 由 `ADMIN_COOKIE_SAMESITE` 配置 + Secure；CSRF 绑定 `csrf_hash` 于 DB ✅ |
| 验证码接口 | `/api/auth/email/*` 与 `/api/admin/auth/*` 双通道均存在，含 IP/用户限流 ✅ |
| DB 迁移版本 | `backend/src/database/migrations/` 001–004 齐全，`MIGRATIONS` 数组末位 version=4 → `LATEST_VERSION=4`；与部署脚本/health 断言 `schemaVersion:4` 一致 ✅ |

结论：**前后端接口、认证边界、迁移版本一致，无断点。**

---

## 六、部署风险与未解决问题

### 6.1 LXI Managed Runtime 与部署脚本
- `nexora-api.service`：`Restart=always` + `StartLimitIntervalSec/Burst` 已移至 `[Unit]`（BATCH22 P1-1 闭环）；3 条平台 CA（`NODE_EXTRA_CA_CERTS`/`SSL_CERT_FILE`/`CURL_CA_BUNDLE`）完整保留，为出站 Resend TLS 必需，**当前 LXI 配置正确**，不删除。
- `trust proxy`：`app.js:31` 设 `app.set("trust proxy", 1)` —— 在代理后按 `X-Forwarded-For` 取客户端 IP 做限流；若生产未经可信代理直连，IP 可被伪造绕过限流。属部署期验证项。
- 免费沙箱限制：自动暂停 / 480 分钟上限 —— 项目硬约束禁止任何人为保活；`admin.ts` 30s 超时 < 45s 冷启动（P2-1）。

### 6.2 Cloudflare Pages 同源代理（方案 A）—— 未实现
- HEAD 树中**无** `functions/` 目录、**无** `public/_routes.json` → 同源 API 代理方案 A 尚未落地。
- 当前为纯静态站点 + 直连外部后端；`_redirects` 会把相对 `/api` 回退为 HTML 200，若 `VITE_API_BASE_URL` 误配为相对路径会导致「假成功」（P2-4）。
- 根治跨站 Cookie（Safari/Firefox 第三方 Cookie 拦截）需实施方案 A，未纳入本批次。

### 6.3 Cookie 方案冲突（重点）
- 代码默认（`config/index.js:160-163`）：生产 `ADMIN_COOKIE_SAMESITE=None` + `ADMIN_COOKIE_SECURE=isProduction(true)` —— 对应**跨站方案 A**。
- `backend/.env.example`：BATCH23 已改为 `ADMIN_COOKIE_SAMESITE=Lax` + `SECURE=false`（模板默认），注释表述方案 B（同源）—— 与代码生产默认 `None` **口径不一致**。
- 实际生效值取生产 `api.env`（未入库、未读取）；方案 B 要求同源代理（未实现）。此项必须在真实部署前据实际架构统一，列为 **P1（部署期）**。

### 6.4 历史遗留 P2/INFO 汇总
- 来自 BATCH20：P2×9（含 admin.ts 30s 超时、跨站 Cookie 前提、U2 变量未知、`_redirects` 假成功、lint 无 eslint、Owner-only UX 过滤、5 管理页无组件测试、apiBaseUrl 双读取口径、空 proof 未拦截）+ INFO×7。
- 来自 BATCH29：P2×4（smoke-test error 字段未白名单、`TEST_EMAIL` 未转义、health/send-code 未显式断言 2xx、`API_BASE` 未强制 HTTPS）+ INFO×3（restore 残留 `-wal`/`-shm`、`DB_PATH` 口径、schema 版本断言散落）。
- 来自 BATCH31：P2×1（BATCH30 报告 docs 计数措辞时点差异，不影响事实）+ INFO×3。
- U1（生产域）、U2（CF Variables）、U7（自定义域绑定）、U9（master 分支保护）仍待面板核实，**本批次未联网核验**。

---

## 七、问题分级

| 级别 | 数量 | 说明 |
|---|---:|---|
| **P0**（推送阻断） | 0 | 无 |
| **P1**（部署前必须解决，非推送阻断） | 2 | ① Cookie 方案 A/B 冲突（代码默认 `None` vs env 模板 `Lax` vs 方案 B 同源代理未实现）；② `trust proxy=1` 下客户端 IP 限流的可信代理前提需验证 |
| **P2** | 约 15 | BATCH20×9 + BATCH29×4 + BATCH31×1 + manifest 类；含 30s<45s 冷启动超时、`_redirects` 假成功、lint 缺依赖、空 proof、smoke-test 防御纵深等 |
| **INFO** | 约 13 | 公开业务标识、旧 HEAD 声明、编码假象、备份残留、DB_PATH 口径、版本断言散落等 |

注：P1/P2/INFO 均为**部署期或既有设计事项**，不构成本地提交缺陷，也不阻断推送到 GitHub 远端做核验。

---

## 八、是否建议进入 GitHub 远端核验

**建议：可以进入 GitHub 远端的只读核验阶段**（即先核对远端 `master` 状态、分支保护、与本地提交的关系），但：
- **本批次未获授权联网**，未访问 GitHub，也未执行任何 `ls-remote` 之外的远端操作 —— 实际上本批次完全未联网。
- **推送（push）需单独授权**，且推送本分支不会触发生产构建（Production branch=master，本分支无 upstream）。
- 真实部署 / CF 生产切换 / LXI 部署 / push 前，须先处置 §六 P1 与核实 U1/U2/U7/U9。

---

## 九、最终结论

**CONDITIONAL。** 本地 C1–C4 总审计通过：提交链连续单父、无 merge、master 未变、文件范围正确、无真实凭据入提交、前后端与迁移版本一致、暂存/未暂存区干净（仅 2 个未跟踪报告，按约定未纳入）。**具备推送 GitHub 的本地条件**；建议进入远端只读核验。**未授权推送、未联网核验、未改变任何 Git 状态或文件。** 剩余 P1×2 / P2 / INFO 均为部署期事项，须在真实部署前解决。

已停止，等待审核。
