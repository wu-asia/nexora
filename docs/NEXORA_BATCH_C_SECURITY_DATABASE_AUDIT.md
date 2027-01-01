# Nexora — BATCH C 数据库、安全与认证联合验收

- 审计时间：2026-12-16 16:48–16:54（UTC+8）
- 分支：`feature/ux-completion`
- HEAD：`e5bd4fcb31cd4a99ad0e2347f1bde0c4da07ca7f`（本轮未提交）
- 进入时实际工作区（未假设干净）：`staged=0`、`modified=2`（BATCH B 修复 `src/api/admin.ts` + `src/api/admin.test.ts`）、`untracked=33`（32 份既有报告 + BATCH B 报告）。与本批次任务描述给定的基线一致。
- 方式：只读审计 + 临时隔离数据库验证 + 全套自动化测试；未提交、未推送、未合并、未部署、未执行任何真实数据库迁移、未访问 LXI/Cloudflare/Resend/生产、未读取或输出任何密钥。
- 数据库：`backend/data/dev.db` 审计前后指纹均为 `c718871d2305cc9acc34334f45860a7b1ec247c7e839ef63337f84c1433845a3`，size 212992，mtime `2026-12-14 09:23:22 +0800`；内容未读取。所有迁移/安全验证仅用 `fs.mkdtempSync` 临时库或 `:memory:`，运行后删除。

## 最终结论：READY WITH CONDITIONS

数据库迁移 001–005、安全机制、管理员认证、工单访问控制、邮箱验证及 BATCH B 修复的联合审计未发现新的功能性或安全缺陷。BATCH B 修复经代码路径、权限、CSRF、Session 与运行时测试四方面复核，确认合理且无副作用。全套自动化验证全绿（前端 61/61、后端 403/403、TypeScript 0 错误、生产构建成功）；补充的迁移隔离验证覆盖既有测试未触及的「旧版本升级 / 未来版本守卫 / NOCASE 实际约束 / 事务回滚」四个维度并全部通过。本轮未修改任何代码（无新问题需要修复）。条件项均为本批次明确禁止或依赖生产/真实邮件/真机环境的事项，详见 §7–§9。

---

## 1. 已读取的既有证据（避免重复无意义检查）

完整读取：`NEXORA_BATCH_B_INTEGRATION_ACCEPTANCE.md`、`NEXORA_FINAL_DELIVERY_BASELINE_AUDIT.md`、`NEXORA_G1_FINAL_PRECOMMIT_AUDIT.md`、`NEXORA_BACKEND_G2_FINAL_PRECOMMIT_AUDIT.md`、`NEXORA_ADMIN_PASSWORD_BACKEND_AUDIT.md`（及其中引用的 R1 报告）。检索并引用其结论：`NEXORA_G1_R1_REMEDIATION_REPORT.md`、`NEXORA_MIGRATION_005_PRECOMMIT_AUDIT.md`、`NEXORA_LXI_MIGRATION_TEST.md`、`DEPLOYMENT_P4.md`、`NEXORA_LXI_PHASE4_1_BATCH10/11/12/13/15/16/20/22_REPORT.md`、`NEXORA_FINAL_SPRINT_REPORT.md`。

上述报告已充分证明、本轮**不重复审计**的项：提交链与远端未推送状态、R1 时序侧信道修复过程、G2 英文化、迁移 005 预检设计意图、WAL/备份脚本正确性、DB/WAL/SHM 不删除约束、多实例/固定窗口限流的已知局限。本轮只做基线一致性复核，并把资源集中在既有报告未覆盖的联合与运行时维度。

## 2. BATCH B 修复复核（§1 任务）

### 2.1 改动内容
- `src/api/admin.ts`：`adminMe()` 从 `GET /api/admin/auth/me` 改为 `GET /api/admin/console/me`（端点字符串 + 3 行说明注释）。
- `src/api/admin.test.ts`：新增回归用例 `restores the console from the endpoint that carries permissions`（断言 URL、`credentials:"include"`、`permissions` 载荷原样保留）。
- `docs/NEXORA_BATCH_B_INTEGRATION_ACCEPTANCE.md`：完整验收报告。

### 2.2 合理性核对（逐项）
| 维度 | `/api/admin/auth/me`（原） | `/api/admin/console/me`（现） | 判定 |
|---|---|---|---|
| 会话守卫 | `router.get("/me", requireAdminSession, …)` | console 路由器顶部 `router.use(requireAdminSession)` | ✅ 同一中间件，等价 |
| 方法/CSRF | GET | GET；console 的 CSRF 中间件仅对非 GET/HEAD/OPTIONS 生效 | ✅ GET 属安全方法，无 CSRF 要求，无缺失 |
| 返回 `{ok, admin}` | 是 | 是（相同 `req.admin`，来自 `findSession`） | ✅ Session 身份一致 |
| `permissions` | 不返回 | `permissionsFor(req.admin.role)` 服务端计算 | ✅ 修复了前端已声明但拿不到的字段 |
| 限流 | `/me` 无专属限流；登录限流挂在 send-code/verify-code/password 路由上 | 同左，`/me` 无专属限流 | ✅ 无行为差异 |
| Cookie | 两路由均不写 Set-Cookie；`requireAdminSession` 内 `touchSession` 延长 idle 过期 | 完全相同 | ✅ Session 行为未改变 |
| 权限扩大 | — | owner 得全量；admin 得 `{mail:["read"], admins:[], audit:[]}`；真实边界仍在服务端 `requireOwner` | ✅ 按角色收敛，无越权 |

结论：端点切换是从「鉴权但缺字段」到「鉴权且含服务端计算字段」的等价替换，**不存在权限扩大、CSRF 缺失或 Session 行为改变**。

### 2.3 重跑的相关测试
- 前端 `npx vitest run src/api/admin.test.ts`：**10/10 通过**。
- 后端 `node --test test/admin-auth.test.js test/admin-permissions.test.js test/admin-management.test.js`：**22/22 通过**（含 disabled 会话拒绝、owner 边界）。
- 结论：修复在隔离与交互层面均稳定，保留工作树修改供下一轮统一审计/提交。

## 3. 数据库与迁移审计（§2 任务）

### 3.1 迁移清单、顺序与依赖
`backend/src/database/index.js` 使用**显式有序数组** `MIGRATIONS`（001→002→003→004→005），非 readdir 驱动，散落的 .sql 不会被误执行。逐文件：`001_init.sql`（contact_messages、rate_limits）、`002_feedback.sql`（administrators、admin_sessions、admin_audit_log、feedback、feedback_replies、feedback_events）、`003_email_verification.sql`（email_verification_codes、email_send_log）、`004_admin_console.sql`（admins 加 email/验证码/CSRF/revoked 列 + admin_login_codes + email_policy(_overrides)）、`005_username_unique.sql`（`idx_admin_username_nocase`）。依赖关系正确：004 的 `ALTER TABLE administrators ADD COLUMN email` 依赖 002 建表；005 的索引依赖 002 的 username 列。

### 3.2 幂等性、语法与约束
- 所有 `CREATE TABLE/INDEX` 均带 `IF NOT EXISTS`；`INSERT OR IGNORE INTO email_policy(id) VALUES(1)` 幂等。
- 迁移由 `user_version` 精确跟踪，每个文件一个 `database.transaction(() => { exec(sql); pragma(user_version=N); })`：失败回滚且版本号不变，下次启动重试。
- 枚举字段（`role`/`status`/`type`/`visibility`/`purpose`/`outcome` 等）均有 `CHECK` 约束；子表均有外键 `ON DELETE CASCADE/SET NULL`；`integrity_check` 与 `foreign_key_check` 在 `inspectSchema()` 中校验。
- 003 的 `idx_vcode_live_email` 与 004 的 `idx_admin_code_live_email` 为**部分唯一索引**（`WHERE … IS NULL`），在数据库层保证「一个地址同时只有一个活跃码」。

### 3.3 NOCASE 唯一索引与数据冲突处理
- 005 建立 `CREATE UNIQUE INDEX idx_admin_username_nocase ON administrators(username COLLATE NOCASE)`；应用层的 `fields.username` 预检只负责友好提示，真正不变量由索引保证，并发插入无法双双提交。
- 迁移执行器在 005 前运行只读 `precheck()`：`GROUP BY lower(username) HAVING count(*)>1` 检测仅大小写不同的重复，抛可读错误并列出冲突 id/名称，明确「No data was modified」，不重命名/合并/删除任何行，交由运维决定。

### 3.4 隔离验证（新建临时库，未触碰 dev.db）
用 `backend/_batchc_migverify.mjs`（运行后删除）在 `fs.mkdtempSync` 临时库上验证既有测试未覆盖的四个维度，结果全部通过：

| 验证项 | 结果 |
|---|---|
| 全新库一次迁移至 v5 | exit 0；version=5；14 张表；integrity `ok`；FK 错误 0；`missing=[]` |
| 从 v1（仅 001）升级至 v5 | exit 0；version 1→5；11→14 张表；integrity `ok` |
| 从 v3（001+002+003）升级至 v5 | exit 0；version 3→5；integrity `ok` |
| 未来版本守卫（user_version=99） | 拒绝启动（exit 1），命中 "newer than this build"，版本号不变 |
| NOCASE 实际约束 | `Case_User` 存在时插入 `case_user` 被 UNIQUE 拒绝；索引定义含 `COLLATE NOCASE` |
| 迁移中途失败回滚 | 以复制 SQL 追加非法语句模拟失败：抛错、version 保持 3、004 新增的 email 列未泄漏（事务完整回滚） |

说明：回滚用例只在临时库上以「读入 SQL 字符串 + 追加非法语句」模拟，未修改任何真实迁移文件。

### 3.5 新旧库兼容性
从 v1/v3 升级均成功（§3.4），表明旧版库可平滑升级；v5 库用本构建打开只读检查正常；库版本高于代码版本时拒绝启动，避免新库被旧代码破坏性打开。既有 `schema-username-unique.test.js` 的「v4 冲突库拒绝 + 干净库升级」两例一并随完整后端套件通过。

## 4. 安全联合审计（§3 任务）

| 主题 | 实现要点 | 判定/依据 |
|---|---|---|
| 密码哈希与验证 | scrypt `scrypt$N$r$p$salt$key`（N=16384,r=8,p=1）；参数随串存储便于演进；不 trim/不改大小写；失败仅返回 false；读取端有 MAX_N/R/P/KEY/SALT 上限防恶意参数 DoS；`timingSafeEqual` 比较 | ✅ `utils/password.js` + `password-hash.test.js` |
| 未知邮箱/占位/畸形哈希 | 登录一律先 `verificationHashFor()`：有可用 scrypt 哈希用真哈希，否则用进程级 `decoyHash()`（随机字节生成，无固定 sleep）；`random$…`、NULL、畸形均走诱饵 | ✅ `services/adminAuth.js`；R1 修复已随 G1 提交，本轮代码确认在位 |
| 登录失败时序一致性 | 所有失败路径均花费一次 scrypt；外部统一 401 `invalid_credentials`；`admin-password-throttle.test.js` 覆盖 | ✅ 不泄露账号枚举 |
| 管理员验证码 | 6 位 CSPRNG（`randomInt` 无偏）；哈希含 `ipSalt`+域名前缀 `admin-login`；TTL 600s；每码 5 次错误上限后失效；重发冷却 60s；一次性消费（条件 UPDATE） | ✅ `services/adminAuth.js`、`config/index.js` |
| 访客邮箱验证码 | 6 位；TTL 600s；每码 5 次错误；每地址每日 3 次（UTC 日）；重发冷却 300s（owner override 例外）；每日配额按 email_send_log 精确计数，IP 变更无法绕过；失败发送仍占额；salted hash；不返回剩余次数 | ✅ `services/emailVerification.js` + `email-verification/rate-limit/resend/domain` 测试 |
| Session 创建/销毁/过期 | DB 存 token/CSRF 的 SHA-256（不存明文）；`findValidSession` 同时校验 `revoked_at`/`expires_at`/`max_expires_at`/`disabled`；logout 吊销并清 Cookie；改角色吊销既有会话 | ✅ `services/adminAuth.js`、`repositories/admins.js`、`routes/adminAuth.js` |
| Cookie 属性 | `HttpOnly`、`Path=/api/admin`、`SameSite=Lax(dev)/None(prod)`、生产 `Secure`、`Max-Age`；清除时 Max-Age=0 | ✅ `middleware/adminSession.js`；跨站 Cookie 行为列为生产待验证 |
| CSRF | Cookie 写操作需 `X-CSRF-Token` + 允许的 Origin（双校验）；`requireJsonBody` 拒绝非 JSON POST/PATCH/PUT；bearer 为应急通道无环境凭证故不暴露 CSRF | ✅ `adminSession.js`、`cors.js` |
| CORS 白名单 | 显式 allow-list（`ALLOWED_ORIGINS` + 硬编码生产域），仅对白名单启用 credentials；无 Origin 的 curl/健康检查不受限；预检 204 | ✅ `cors.js` + `infra.test.js` |
| 工单 Token 生成/验证/边界 | reference 8 位无歧义字母 + 拒绝采样均匀生成；accessToken 32 字节 CSPRNG，仅存 SHA-256；查询/回复需 reference+token 双凭证，`timingSafeEqual` 比较；错误统一 404 `invalid_credentials`；访客仅见 public thread，内部备注不下发 | ✅ `utils/ticketRef.js`、`services/support.js` + `ticketRef.test.js`、`feedback-api.test.js` |
| 管理员权限校验 | 控制台每路由 `requireAdminSession` + CSRF；owner-only 由 `requireOwner` 服务端守卫；前端导航过滤仅 UX | ✅ `middleware/adminRoles.js`、`routes/adminConsole.js` + `admin-permissions.test.js` |
| 敏感配置/日志泄露 | 配置启动校验（占位符生产拒绝、密钥最短 16 字符）；`/health` 不泄露路径/计数/env；错误信息不外泄 provider 原因/栈；源码无 `console.*` 打印 password/secret/token | ✅ `config/index.js`、`infra.test.js`、源码扫描 |
| 限流与多实例 | 固定窗口计数存 SQLite（重启后仍有效），懒扫描无定时器；登录双维度（IP+账号）、反馈/查询/发信分维度；**局限**：SQLite 单写者 + 固定窗口边界突发，多实例共享单库文件需评估写竞争（既有报告已载，生产待验证） | ✅ 实现存在；多实例为已知部署约束，非本轮缺陷 |

本轮未发现新的安全缺陷，故未做任何安全相关代码修改。

## 5. 认证与权限审计（§3/§1 交叉）

- 两种登录（邮箱验证码 / 密码）共享 IP+账号限流，成功即 `reset` 失败计数；密码路径 R1 诱饵哈希在位（§4）。
- Session 读取经 `findSession`（SHA-256(token)）→ `findValidSession`（四重时间/状态校验）；过期/吊销/disabled 会话均 401；退出登录写审计并清 Cookie。
- 权限模型：`permissionsFor(role)` 服务端计算，owner/admin 分级；owner-only 操作（白名单、邮件策略、审计）由 `requireOwner` 守卫；末位 owner 不可降级/删除；改角色吊销会话。
- BATCH B 的 `adminMe()` 切换未改变以上任何边界（§2.2）。

## 6. 自动化测试、构建与类型检查（§5 任务）

安全前提确认：所有后端测试文件在头部把 `DB_PATH` 指向 `mkdtemp` 临时目录或 `:memory:`；前端测试用 jsdom + mock fetch，不访问真实数据库/生产资源；本轮临时迁移脚本仅用临时库并在运行后删除。

| 项目 | 命令 | 结果 |
|---|---|---|
| 完整前端测试 | `npm test`（vitest run，11 文件） | **61/61 通过** |
| 完整后端测试 | `backend: node --test test/*.test.js`（6 suites / 31 文件） | **403/403 通过** |
| TypeScript | `npx tsc -b --noEmit` | **0 错误**（exit 0） |
| 前端生产构建 | `npm run build` | **成功**（1615 modules；`index-DpkJkDRG.js` 317.74 kB / gzip 88.31 kB；`index-Bm3YI7B7.css` 39.94 kB / gzip 7.19 kB） |
| BATCH B 定向回归 | `vitest run src/api/admin.test.ts` | **10/10 通过** |
| 认证/权限定向 | `node --test admin-auth / admin-permissions / admin-management` | **22/22 通过** |
| 迁移隔离验证 | `_batchc_migverify.mjs`（临时库，运行后删除） | **6/6 维度通过**（§3.4） |

**测试覆盖的业务链路**：游客工单提交/凭证签名/proof 绑定/匿名/honeypot/查询大小写容忍/错误凭证同响/内部备注隔离/回复重开；邮箱验证白名单/哈希存储/重发冷却/每日配额/失败占额/5 次错误烧毁/一次性消费/并发唯一；管理员验证码与密码登录的会话/CSRF/Origin/限流/审计脱敏/枚举防护/时序一致性；管理员管理的 owner 边界/末位 owner/改角色吊销/用户名 NOCASE 唯一；迁移结构/约束/幂等/005 冲突；驱动契约与加固；infra（CORS/health/no-store/404/校验）。

**自动化测试 vs 隔离环境 vs 生产待验证**：
- 自动化 + 临时库隔离环境已验证：上表全部项目，含迁移顺序/回滚/NOCASE/版本守卫。
- 仅隔离环境验证、未上生产：迁移 v1/v3→v5、005 冲突拒绝、诱饵哈希时序、CSRF/Origin 组合。
- 生产待验证（本批次禁止）：真实迁移 005 前的 username 大小写冲突预检、真实邮件投递与配额、跨站 Cookie（SameSite=None;Secure）与真机 Safari/iOS、CORS 预检在正式域、多实例共享单库写竞争。

## 7. 已修复的问题及对应回归测试

本轮联合审计**未发现需要修复的新缺陷**，因此未修改任何源代码，未新增回归测试。BATCH B 遗留的修复（B-1）保持工作树修改状态，其回归测试已在 §2.3 重跑通过。本轮仅新增本报告文件。

## 8. 未解决问题及严重程度

| 项 | 严重程度 | 说明 |
|---|---|---|
| BATCH B 与本报告尚未提交 | 中（流程） | 按授权保留工作树，供下一轮统一审计/提交；未暂存、未提交。 |
| 分支未推送 | 中（流程） | `feature/ux-completion` 仅本地存在；本批次禁止推送。 |
| 普通用户注册/个人中心未交付 | 低（范围外） | 无 `users`/`user_sessions`/`user_email_codes`/`feedback.user_id`；明确不在交付范围。 |
| `emailProofToken` 可重放、seeded owner 发信例外 | 低（既有取舍） | README 已记载；本轮未改。 |
| Safari/iOS 第三方 Cookie 与跨站会话 | 中（环境相关） | 架构固有约束，需正式域人工验证。 |
| SQLite 多实例写竞争与固定窗口限流边界突发 | 中（部署约束） | 既有报告已载；单库单进程场景可控，多实例需评估，非本轮代码缺陷。 |
| `synchronous=NORMAL` 异常断电可能丢失末几个事务 | 低（已知取舍） | DEPLOYMENT_P4 已评估，是否改 FULL 待确认。 |
| owner-only 控件对所有 admin 渲染（BATCH20 P2-6） | 低（UX） | 后端 `requireOwner` 为真实边界；非安全问题，本轮未改。 |

## 9. 需要后续人工或生产环境验证的项目

1. 生产库执行迁移 005 前先跑 username 大小写冲突预检（禁止本批次执行）。
2. 正式域用真实管理员账号走完验证码登录与密码登录（需真实邮件、已设置密码的账号）。
3. 真实 Resend 发信、每日配额与重发冷却端到端行为（本轮仅 stub）。
4. `VITE_API_BASE_URL` 构建时注入、CORS `ALLOWED_ORIGINS`、Cookie `SameSite/Secure` 与 CSRF 在跨站正式域（含 Safari/iOS）的实际行为。
5. 多实例部署下 SQLite 写竞争与限流一致性的压力验证。
6. 下一轮对 BATCH B 修复 + 本报告做提交前审计，再按授权处理文档入库与分支推送。

## 10. 最终核对（停止点）

- HEAD 保持 `e5bd4fcb31cd4a99ad0e2347f1bde0c4da07ca7f`，未提交任何内容。
- `backend/data/dev.db` 指纹 `c718871d2305cc9acc34334f45860a7b1ec247c7e839ef63337f84c1433845a3`，size 212992，mtime `2026-12-14 09:23:22 +0800`（与基线一致）。
- 最终 `git status`：staged=0、modified=2、untracked=34。
- 文件变更清单：`src/api/admin.ts`（M，BATCH B 端点修复，本轮未再改）、`src/api/admin.test.ts`（M，BATCH B 回归测试，本轮未再改）、`docs/NEXORA_BATCH_C_SECURITY_DATABASE_AUDIT.md`（本文件，新增，18688 字节）。其余 33 个既有 untracked 报告未删未改、未暂存。临时迁移验证脚本 `_batchc_migverify.mjs` 已运行后删除，无残留；`dist/` 被 gitignore。
- 未推送、未合并、未部署、未执行迁移、未修改迁移 SQL、未创建普通用户系统、未读取或输出密钥、未访问 LXI/Cloudflare/Resend/生产环境。

检查结束。停止并等待下一批次授权。
