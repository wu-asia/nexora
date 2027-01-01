# NEXORA — G1 后端最终提交前审计

- 时间：2026-12-15（UTC+8）
- 基线：分支 `feature/ux-completion`，HEAD `ba1da1e28cbfa408c43afac34cb5ca19b9d9c2cf`（Migration 005 = `c510800`，G3 = `ba1da1e`）
- 依据：`docs/NEXORA_ADMIN_PASSWORD_BACKEND_AUDIT.md`、`docs/NEXORA_G1_R1_REMEDIATION_REPORT.md`
- 方式：**只读**。未暂存、未提交、未推送、未合并、未部署、未迁移、未访问生产。
- 数据库：`backend/data/dev.db` 审计前后均为 212992 B、mtime `2026-12-14 09:23:22 +0800`、SHA-256 `c718871d2305cc9acc34334f45860a7b1ec247c7e839ef63337f84c1433845a3`。
- 暂存区：审计前后均为空（staged = 0）。

## 0. 结论：**READY TO COMMIT（限 9 个后端/文档文件的独立提交）**

- G1 后端候选闭包已确认：**8 个后端源文件/测试 + `docs/DEPLOYMENT_P4.md` 的 16 行密码登录文档**，共 9 个文件。
- R1 时序侧信道修复已完整落盘并复核通过；未发现不必要的对外 API 暴露、认证行为变化或测试脆弱性导致的阻塞项。
- `README.md` 的测试计数 hunk 与 G2/G7/G3 混合，**不纳入本次提交**；前端共享文件全部排除。
- 无阻塞项。已知风险 R2–R6 仍按原审计报告记录，不属于本次提交边界缺陷。

---

## 1. 任务一：R1 修复复核

### 1.1 完整 diff 与关键逻辑

`backend/src/services/adminAuth.js`：

- 新增导入 `{ hashPassword, hasUsablePasswordHash, verifyPassword }`。
- 新增进程级 `decoyHashPromise` / `decoyHash()`，以随机字节生成一次 decoy scrypt 哈希。
- 新增导出 `verificationHashFor(admin)`：仅当 `admin` 存在且 `hasUsablePasswordHash(admin.password_hash)` 为真时返回真实哈希，否则返回 decoy。
- `loginWithPassword()` 中 `const stored = await verificationHashFor(admin);` 后**无条件**执行一次 `verifyPassword(password, stored)`。
- 修复前为 `admin?.password_hash || (await decoyHash())`：占位 `random$...` 为真值，直接进入 `verifyPassword()` 的 fail-fast 分支，完全没有 scrypt 派生；修复后所有失败路径统一派生成本。
- 未添加固定 sleep；成本来自同一套密码学计算。
- `ok = Boolean(admin) && !admin.disabled && verified`、失败 `401 invalid_credentials`、成功 `createSession()` + `admin_password_login` 审计均未变化。

`backend/test/admin-password-login.test.js` 新增 5 项（文件 363 行）：

1. `every credential failure category is externally identical` — 未知/禁用/未设密码/错误密码的 status、error、message、Set-Cookie 逐字段一致。
2. `a placeholder hash still spends one scrypt verification` — 动态计数 `crypto.scrypt`，预热 decoy 后断言占位账号恰好 1 次派生。
3. `NULL and malformed stored hashes fall back to the decoy hash` — 直接断言 NULL/undefined/畸形/占位均返回同一 decoy，真实哈希原值保留。
4. `a malformed stored hash still spends one scrypt verification on the route` — 路由级 spy，并断言库中畸形值未被改写。
5. `a failed password login creates no session row and no cookie` — 失败前后 `admin_sessions` 行数相同且无 cookie。

有效密码登录仍由既有 `a correct password starts a session and returns a CSRF token` 与 CLI 新增账号用例覆盖。

### 1.2 `verificationHashFor()` 导出必要性

- 全仓引用仅 5 处：模块内 1 处调用，测试文件 4 处断言（第 305、308、312、317 行）。
- 它是**内部模块导出**，不属于 HTTP 协议、路由或数据库接口；不扩大任何外部攻击面。
- 导出理由成立：`password_hash` 在现有 schema 中为 `NOT NULL`，无法直接写 NULL 行，NULL 分支只能通过该函数做可测试性验证；路由级 spy 已覆盖占位与畸形哈希。
- 判定：**必要且范围最小**，无阻塞。

### 1.3 测试脆弱性与报告一致性

- 耗时数字不作为断言，主证据是对 `crypto.scrypt` 调用路径的确定性计数；符合“不得用固定 sleep 或单次毫秒阈值”的要求。
- 全局替换 `crypto.scrypt` 依赖 `node:test` 默认顺序执行，且每处均在 `finally` 中还原；当前 44/44 稳定通过。若未来启用并发测试，需改为依赖注入，属低风险改进项，不阻塞本次提交。
- `every credential failure category is externally identical` 硬编码了完整错误文案，会随文案变更失败，但该耦合本身是协议锁定意图，可接受。
- `docs/NEXORA_G1_R1_REMEDIATION_REPORT.md` 描述的修改文件、修复前后逻辑、5 个新增测试、耗时统计与数据库指纹均与当前代码/状态一致。

---

## 2. 任务二：G1 后端提交闭包

### 2.1 最终候选清单（9 个文件）

| # | 文件 | 状态 | 提交理由 |
|---|---|---|---|
| 1 | `backend/src/routes/adminAuth.js` | M | 新增 `POST /api/admin/auth/password` 与 `requirePassword`；复用 `loginIpLimit` / `loginUserLimit` / `requireEmail`、cookie 下发与成功后计数重置；不改动验证码路由。 |
| 2 | `backend/src/services/adminAuth.js` | M | 新增 `loginWithPassword()`、`decoyHash()`、`verificationHashFor()`（含 R1 修复）；失败统一 `401 invalid_credentials`，成功复用 `createSession()` 并写审计。 |
| 3 | `backend/src/utils/password.js` | 新增 | scrypt 哈希/验证原语：`scrypt$N$r$p$salt$key`、读取参数上限、`timingSafeEqual`、不改写/不回显密码；`hasUsablePasswordHash()` 供 R1 哈希选择使用。 |
| 4 | `backend/scripts/set-admin-password.js` | 新增 | `npm run admin:password` CLI；密码仅来自 env 或隐藏交互输入，不进 argv；upsert 白名单行并写审计。 |
| 5 | `backend/package.json` | M | 仅新增 `"admin:password": "node scripts/set-admin-password.js"` 一行，无依赖变更。 |
| 6 | `backend/test/password-hash.test.js` | 新增 | 哈希格式、参数、唯一 salt、大小写/空白敏感、200 字符上限、畸形哈希 fail-closed 的单元测试。 |
| 7 | `backend/test/admin-password-login.test.js` | 新增 | 路由级成功/失败会话、CSRF、cookie、大小写、审计脱敏、不发邮件，以及 R1 的 5 项回归测试。 |
| 8 | `backend/test/admin-password-throttle.test.js` | 新增 | 密码路由与验证码路由共用 IP/账号限流的证明。 |
| 9 | `docs/DEPLOYMENT_P4.md` | M | 仅 16 行密码登录部署说明；005 的 7 处版本口径已随 `c510800` 提交，当前 diff 中不存在。 |

### 2.2 排除清单

| 文件 | 归属 | 排除理由 |
|---|---|---|
| `backend/src/utils/validation.js` | G2 | 仅邮箱服务商提示中英文化，与密码登录无关。 |
| `backend/test/email-verification.test.js` | G2 | 对应断言文案英文化。 |
| `README.md` | 混合 | 3 个 hunk：`@@ -198` 与 `@@ -210,0 +211,23` 为纯 G1；`@@ -221,5 +244,6` 同时包含测试计数 267→398 / 33→57（依赖全部未提交分组）和一句 G1 说明，无法按整 hunk 干净纳入。**本次整体排除**；若后续单独授权，可用 `git apply --cached` 只暂存前两个 hunk，第三个 hunk 必须完整排除。 |
| `src/api/admin.ts` | G1/G2/G7 混合 | 需按 hunk 拆分，整文件提交会越界。 |
| `src/pages/admin/AdminLogin.tsx` | G1/G2/G3 混合 | 同上。 |
| `src/pages/admin/AdminLogin.test.tsx` | G1/G2 混合 | 同上。 |
| `src/api/admin.test.ts` | 非 G1 | 仅 404 守卫用例。 |
| `docs/NEXORA_*.md`（未跟踪审计报告，含本报告） | 审计交付物 | 不是后端实现文件；是否入库需单独授权。 |
| `src/App.test.tsx` 及其他 G2/G7 工作区文件 | 其他分组 | 不属于 G1 后端。 |
| `backend/src/database/**`、`backend/src/config/**` | 无改动 | 无新增迁移、无新增环境变量。 |

---

## 3. 任务三：完整性验证

### 3.1 候选 diff 与依赖

- 已逐文件查看 9 个候选的完整 diff（未跟踪文件以 `/dev/null` 对照查看），未发现 G2/G7/G3 文案、前端改动或测试计数 hunk 混入。
- 迁移依赖：无新增迁移、无 schema 变更。`password_hash TEXT NOT NULL` 与 `admin_sessions` 定义来自 HEAD 的 `002_feedback.sql`；`csrf_hash` / `revoked_at` 来自 `004_admin_console.sql`；用户名 NOCASE 唯一索引来自已提交的 005。
- 依赖/环境变量：`package.json` 只增加脚本，无新依赖；没有新环境变量；`credentials.js` / `LIMITS.password` 已在 HEAD。

### 3.2 隔离态测试（HEAD + 仅 9 个 G1 候选）

- 在系统临时目录用 `git archive HEAD` 导出基线，仅复制 9 个候选文件；用临时 ESM 解析器将包请求指向原 `backend/node_modules`，并通过 `NODE_OPTIONS` 让其作用于测试子进程。未改动项目文件、配置或依赖。
- G1 定向测试（4 个文件）：**44 / 44 通过**，0 失败。
- 完整后端测试：**374 通过、1 跳过、0 失败（共报告 375 项）**。与主工作区 403 项的差异来自临时树没有本地 `node_modules`，`driver-contract` 生成的子测试套件数量不同（suites 3 vs 6），不是 G1 回归。
- 临时目录已删除；工作区无隔离残留；staged 仍为 0。

### 3.3 主工作区复核

| 项目 | 命令 | 结果 |
|---|---|---|
| G1 定向测试 | `node --test test/password-hash.test.js test/admin-password-login.test.js test/admin-password-throttle.test.js test/admin-auth.test.js` | **44 / 44 通过** |
| 完整后端测试 | `node --test test/*.test.js` | **403 / 403 通过**，6 suites，0 失败 |
| TypeScript | `npx tsc -b --noEmit` | **0 错误** |
| 数据库指纹 | `sha256sum backend/data/dev.db` | `c718871d…3845a3`，与基线一致 |
| 暂存区 | `git diff --cached --name-only` | 空 |

---

## 4. 任务四：判定与注意事项

- **READY TO COMMIT**：后端独立提交边界为上述 9 个文件；无阻塞项。
- 提交前必须再次确认 staged 清单恰好为这 9 个文件，尤其不得包含 `backend/src/utils/validation.js`、`backend/test/email-verification.test.js`、`README.md` 测试计数 hunk 或任何前端文件。
- 建议 commit message：`feat(admin): add optional password sign-in for allow-listed administrators`（仅建议，需授权后执行）。
- 已知但未在本轮处理的原审计风险：R2（单一弱因子、无 MFA/轮换）、R3（部署文档示例会把密码写入 shell 历史）、R4（CLI 审计 email 未掩码）、R5（前端共享文件混合）、R6（Safari 第三方 cookie）。R1 的首次失败冷启动 decoy 生成与未来 scrypt 参数升级差异见修复报告。
- 本审计未执行提交、推送、合并、部署、迁移，未访问生产环境，未修改 `backend/data/dev.db`。

检查结束。等待下一步授权。
