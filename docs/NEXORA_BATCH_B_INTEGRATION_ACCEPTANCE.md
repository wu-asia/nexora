# Nexora — BATCH B 全系统功能与前后端集成验收

- 审计时间：2026-12-16 16:19–16:32（UTC+8）
- 分支：`feature/ux-completion`
- HEAD：`e5bd4fcb31cd4a99ad0e2347f1bde0c4da07ca7f`（本轮未提交；工作树修复见 §9）
- 方式：审计只读 + 本文件所述的最小范围修复与回归测试；未提交、未推送、未合并、未部署、未迁移、未访问 LXI/Cloudflare/Resend/生产、未读取或输出任何密钥。
- 数据库：`backend/data/dev.db` 审计前后指纹均为 `c718871d2305cc9acc34334f45860a7b1ec247c7e839ef63337f84c1433845a3`，size 212992，mtime `2026-12-14 09:23:22 +0800`；内容未被读取。所有后端测试在各自 `mkdtemp` / `:memory:` 临时库运行（逐文件核对 `DB_PATH` 设置），未触碰该文件。

## 最终结论：READY WITH CONDITIONS

代码层面的五条功能链路（游客工单、管理员认证、管理员管理、邮箱验证、全站 UX）前后端契约自洽，自动化验证全绿（前端 61/61、后端 403/403、TypeScript 0 错误、生产构建成功）。本轮发现并修复 1 个前后端响应结构不一致缺陷（B-1，`adminMe()` 端点接线错误），已补回归测试。条件项均为本批次被明确禁止或依赖外部环境的事项：未推送、未提交本轮修复、真实邮件/真实数据库迁移/生产环境未验证、普通用户账户系统不在交付范围。详见 §10–§11。

---

## 1. 已读取的既有报告（未重复已有充分证据的检查）

完整读取：`docs/NEXORA_FINAL_DELIVERY_BASELINE_AUDIT.md`、`NEXORA_G1_FINAL_PRECOMMIT_AUDIT.md`、`NEXORA_G1_G2_G7_FRONTEND_FINAL_PRECOMMIT_AUDIT.md`、`NEXORA_G3_PRECOMMIT_AUDIT.md`、`NEXORA_BACKEND_G2_FINAL_PRECOMMIT_AUDIT.md`、`NEXORA_ADMIN_PASSWORD_BACKEND_AUDIT.md`、`NEXORA_G1_G2_G7_FRONTEND_AUDIT.md`、`NEXORA_UX_COMPLETION_REPORT.md`。

检索并引用（未逐字重读）：`NEXORA_REGISTERED_USER_PHASE0_AUDIT.md`、`NEXORA_MIGRATION_005_PRECOMMIT_AUDIT.md`、`NEXORA_G1_R1_REMEDIATION_REPORT.md`、`NEXORA_README_REVISION_REPORT.md`、`NEXORA_LXI_PHASE4_1_BATCH16/20_REPORT.md`（既有 BATCH20 已记录 P2-6 owner-only 控件对普通 admin 也渲染，非安全问题，本轮不重复）。

上述报告已充分证明的项（提交链、远端未推送、迁移 005、R1 时序侧信道修复、G1/G2/G3/G7 边界、README 计数）本轮不重复审计，只做基线一致性复核。

## 2. 前端功能链路验收结果

| 链路 | 主要文件 | 结果 |
|---|---|---|
| 游客提交工单 | `src/pages/Support.tsx`、`src/api/feedback.ts` | ✅ 表单校验（邮箱/称呼/分类/主题/描述）与后端 `LIMITS` 同源；提交前强制邮箱验证 gate（`emailProofReady` 且 proof 的邮箱与当前输入一致）；携带 `formToken` + `emailProofToken`；成功面板只展示一次 access code 并写入 tab 级 `sessionStorage`；重复提交由 `submittingRef` + `status` 双守卫拦截。 |
| 工单查询/回复 | `src/pages/Ticket.tsx` | ✅ 凭证对只在 POST body，不进 URL；刷新时从 `sessionStorage` 恢复凭证后向服务端重新拉取工单（不缓存正文）；`location.state` 凭证消费后 `navigate(replace, state:null)` 防历史重放；错误凭证会清除本地保存；关闭工单 UI 禁止回复。 |
| 管理员登录 | `src/pages/admin/AdminLogin.tsx` | ✅ 邮箱验证码 / 密码双页签互斥渲染，切换清空密码/验证码/错误；密码默认隐藏可切换；失败统一展示服务端通用文案并清空密码；`finish()` 保存 CSRF 后跳转。 |
| 管理员控制台 | `src/components/admin/AdminLayout.tsx`、各 `Admin*.tsx` | ✅ 子页在 `adminMe()` 成功前不挂载；失败清空 CSRF 并重定向登录；退出登录走 `POST /auth/logout`；导航按服务端 permissions 过滤。本轮修复了 permissions 来源（§9）。 |
| 加载/空/错误/成功态 | 全局 | ✅ 控制台 `Loading console…`、`No administrators yet.`、`role=alert` 错误条、各类成功 notice 均存在且为英文。 |

## 3. 后端功能链路验收结果

| 链路 | 主要文件 | 结果 |
|---|---|---|
| 游客工单 | `backend/src/routes/feedback.js`、`services/support.js`、`services/feedback.js`、`controllers/feedback.js` | ✅ `types`/`token`/提交/查询/回复路由与限流齐备；honeypot 静默 201；邮箱 proof 由服务端校验且绑定已归一化地址；查询需 reference + accessToken 双凭证、错误统一 404 `invalid_credentials`；仅返回 public thread，内部备注不下发。 |
| 管理员认证 | `backend/src/routes/adminAuth.js`、`services/adminAuth.js`、`middleware/adminSession.js` | ✅ 验证码登录与密码登录共享 IP/账号限流；密码路径所有失败统一 401 `invalid_credentials`（R1 decoy scrypt 已修复）；session 仅存 token/CSRF 的 SHA-256；`findValidSession` 同时校验 `revoked_at`/`expires_at`/`max_expires_at`/`disabled`；写操作需 CSRF + Origin。 |
| 管理员管理 | `backend/src/routes/adminConsole.js`、`services/adminManagement.js` | ✅ 列表/新增/改角色/删除齐备，owner-only 由 `requireOwner` 守卫；末位 owner 不可降级或删除；不可改/删自己；改角色吊销既有 session；username 大小写不敏感唯一性由 005 索引 + 服务层预检双保险；重复/非法输入返回 `fields.username`。**启用/禁用未作为控制台操作暴露**：`disabled` 字段存在于 DB、登录与会话校验会读取它，仓库层有 `setAdminDisabled()`（仅供测试/运维直接调用），但没有对应的 API 路由或 UI。因此“已实现的管理操作”为列表、新增、改角色、删除四项。 |
| 邮箱验证 | `backend/src/services/emailVerification.js`、`controllers/auth.js`、`routes/auth.js`、`config/index.js` | ✅ 白名单域名检查在格式检查之后、发信之前；6 位码（`EMAIL_CODE_LENGTH=6`）、TTL 600s、每码 5 次错误上限、每地址每日 3 次、重发冷却 300s（owner 例外由 override 提供）；仅存 salted hash；重发令旧码失效；每日配额按 UTC 日、失败发送也占额；provider 错误不外泄。 |
| 权限与 CSRF | `backend/src/middleware/adminRoles.js`、`adminSession.js` | ✅ 控制台内真实边界在服务端（owner-only 路由 + session/CSRF/Origin），前端导航过滤仅为 UX。 |

## 4. API 契约一致性

| 契约点 | 前端 | 后端 | 判定 |
|---|---|---|---|
| 创建工单响应 `{ok, reference, accessToken, ticket}` / honeypot `{ok:true}` | `feedback.ts` `CreateTicketResult` | `controllers/feedback.js` 201 双形态 | ✅ |
| 查询响应 `ticket.thread/history` 字段 | `TicketDetail` | `services/support.js` `lookupFeedback` 只返回 public thread | ✅ |
| 回复响应 `{reply, status, updatedAt}` | `ReplyResult` | `services/support.js` `addVisitorReply` | ✅ |
| 邮箱发送响应 `{expiresInSeconds,resendAfterSeconds,quotaRemaining}` | `auth.ts` `SendCodeSuccess` | `controllers/auth.js` `sendCode` | ✅ |
| 域名不支持文案 | `auth.ts` `DOMAIN_NOT_SUPPORTED_MESSAGE` | `validation.js` `EMAIL_DOMAIN_NOT_SUPPORTED_MESSAGE`（G2 已英文化） | ✅ 逐字一致 |
| 密码登录 `{email,password}` / `invalid_credentials` | `admin.ts` `adminPasswordLogin` | `routes/adminAuth.js` `/password` | ✅ |
| 新增管理员校验错误 | `AdminAdmins.tsx` 展示 `fields.username` | `services/adminManagement.js` 返回 `fields.username` | ✅ |
| **控制台会话恢复响应含 `permissions`** | `admin.ts` `adminMe` 声明返回 `permissions`；`AdminLayout` 消费 | `/api/admin/auth/me` **不返回** `permissions`；`/api/admin/console/me` 返回 | ❌ **B-1，本轮已修复** |
| 404 守卫 | 三个 API 客户端仅对“无结构化 error 体的 404”显示构建过旧提示 | `notFoundHandler` 结构化业务 404 带 `error` | ✅ 业务错误不被吞 |

## 5. 全站 UX 检查

- 导航/页脚/支持入口：`Navbar.tsx` 移动抽屉 `My Tickets`、`Footer.tsx` 支持与 staff 链接组、`Home.tsx` + `SupportCTA.tsx` + `Hero.tsx` 入口均在，英文文案，与 G3 已提交范围一致。
- 用户可见文案：对 `src/**/*.{ts,tsx}` 汉字扫描，非测试文件唯一命中为 `src/lib/credentials.ts:38` 的注释（示例 `"张三"`，不可见）；测试中的 `"张三"`/`中文密码` 为非法输入样本。`backend/src` 的中文同样仅为注释与测试 fixture。未发现用户可见中文。
- 占位符/未完成标记：`TODO`/`FIXME`/`lorem`/`coming soon` 在源码中零命中；`placeholder=` 属性均为正常输入提示；`Page not found.` 为 `NotFound.tsx` 的预期 404 页，非缺陷。
- SVG 图标：仅 `Navbar.tsx`、`Footer.tsx` 各一处品牌 Logo SVG，`viewBox`/`path` 合法，无错误图标。
- 刷新一致性：工单凭证存 `sessionStorage` 且刷新后重新向服务端拉取；控制台刷新经 `adminMe()` 恢复（修复后含 permissions）；管理员登录页为独立 shell，无公开导航。

## 6. 自动化测试、构建与类型检查

确认安全前提后执行：所有后端测试文件在头部设置 `process.env.DB_PATH` 到 `mkdtemp` 临时目录或 `:memory:`；前端测试使用 jsdom + mock fetch，不访问任何真实数据库或生产资源。

| 项目 | 命令 | 修复前 | 修复后 |
|---|---|---|---|
| 完整前端测试 | `npm test`（vitest run，11 文件） | 60/60 通过 | **61/61 通过**（新增 1 回归用例） |
| 完整后端测试 | `backend: node --test test/*.test.js`（6 suites） | 403/403 通过 | **403/403 通过** |
| TypeScript | `npx tsc -b --noEmit` | 0 错误 | **0 错误** |
| 前端生产构建 | `npm run build`（vite build） | 成功（1615 modules，`index-DmFP55FB.js` 317.74 kB / gzip 88.31 kB） | **成功**（`index-DpkJkDRG.js` 317.74 kB / gzip 88.31 kB） |
| 后端集成测试 | 随完整后端套件执行（app 挂临时端口 + 临时库） | 通过 | 通过 |

**测试覆盖的业务链路**：游客工单的提交/凭证签名/proof 绑定/匿名工单/honeypot/SQL 注入形状输入/查询大小写容忍/错误凭证同响/内部备注隔离/回复重开已解决工单；邮箱验证的域名白名单/哈希存储/重发冷却/每日配额/失败占额/5 次错误烧毁/一次性消费/并发唯一性；管理员验证码与密码登录的会话/CSRF/Origin/限流/审计脱敏/枚举防护；管理员管理的 owner 边界/末位 owner/改角色吊销会话/用户聚合视图；工单台的过滤/日期过滤/内部备注/状态转换/审计。前端覆盖 Support 五例、Ticket 八例、AdminLogin 六例、AdminAdmins 三例、AdminTickets 两例、API 客户端与凭证/规则工具函数。

**尚未被自动化覆盖或未验证的真实环节**：
1. 真实邮件投递（Resend）——测试用 stub provider，未发送真实邮件。
2. 真实数据库迁移 005 在生产库上的冲突预检——迁移 SQL 未被修改或执行到生产。
3. 跨站 Cookie（`SameSite=None; Secure`）、Safari/iOS 第三方 Cookie、真实 CORS 预检在正式域的行为——需生产环境验证。
4. 浏览器真机视口截图（响应式布局）——本轮为源码/静态检查，未做真机复验。
5. `AdminLayout` 导航过滤的组件级测试——本轮补的是 API 层回归测试（端点 + permissions 载荷），未新增组件级断言。
6. 普通用户注册/个人中心——未实现，不在交付范围（见 §10）。
7. odex `emailProofToken` 为可重放的无状态 HMAC（README 已知问题）、seeded owner 发信例外保留 IP 限流——属既有产品取舍，本轮未改。

## 7. 本轮发现的问题

- **B-1（中，已修复）**：见 §8.1 与 §9。`adminMe()` 请求 `/api/admin/auth/me`，该端点只返回 `{ok, admin}`，不含 `permissions`；`AdminLayout` 按 `p?.admins.includes("read")` 过滤导航，导致 owner 也看不到 Administrators/Audit log 入口。运行时用临时脚本复现（临时库已删除）：`auth/me hasPermissions=false`，`console/me hasPermissions=true`。判定为前后端响应结构接线错误，后端已有正确端点，非权限边界问题。
- **B-2（观察，非缺陷，未改）**：`src/lib/ticketFormat.ts` 使用 `toLocaleString("zh-CN", ...)`，实测输出 `2026/12/16 16:30` 为纯数字日期，无汉字，不违反“英文界面”要求；该用法自 94030f9 起存在，本轮不属新引入缺陷，且改动会触及既有日期语义，故不修改。
- **B-3（范围说明，非缺陷）**：管理员“启用/禁用”没有 API/UI，只有 DB 字段与仓库函数（§3）。若产品需要该操作，属新功能需另行授权，本轮不自行设计。

## 8.1 问题证据（修复前记录，B-1）

- 前端 `src/api/admin.ts:229` 原为：`adminMe = () => get<AdminSession & { permissions: AdminPermissions }>("/api/admin/auth/me")`。
- 前端 `src/components/admin/AdminLayout.tsx:54`：`setPermissions(result.permissions)`；第 22/29 行导航项依赖 `p?.admins.includes("read")` / `p?.audit.includes("read")`。
- 后端 `backend/src/routes/adminAuth.js:167-170`：`GET /api/admin/auth/me` 仅 `{ ok: true, admin: req.admin }`，无 `permissions`。
- 后端 `backend/src/routes/adminConsole.js:50-56`：`GET /api/admin/console/me` 返回 `{ ok, admin, permissions: permissionsFor(role) }`，注释明确「Capabilities are computed server-side」。
- 运行时复现（临时脚本、临时库，运行后已删除）：
  - `/api/admin/auth/me` → `200 hasPermissions=false permissions=null`
  - `/api/admin/console/me` → `200 hasPermissions=true permissions={"tickets":["read","reply","note","status"],"users":["read"],"mail":["read","write"],"admins":["read","write"],"audit":["read"]}`

## 9. 已修复的问题及对应回归测试

- **修复 B-1**：将 `src/api/admin.ts` 的 `adminMe()` 从 `GET /api/admin/auth/me` 改为 `GET /api/admin/console/me`（该端点由同一 `requireAdminSession` 保护，返回结构恰为前端已声明的 `AdminSession & { permissions }`）。仅改端点字符串 + 3 行说明注释，未改变任何后端、业务规则或权限边界。
- **回归测试**：在 `src/api/admin.test.ts` 新增 `restores the console from the endpoint that carries permissions`，断言请求 URL 为 `.../api/admin/console/me`、`credentials:"include"`、返回的 `permissions` 原样保留。定向运行 `npx vitest run src/api/admin.test.ts`：10/10 通过。
- **修复后完整验证**：前端 61/61、后端 403/403、TypeScript 0 错误、生产构建成功（见 §6）。

## 10. 未解决问题及严重程度

| 项 | 严重程度 | 说明 |
|---|---|---|
| 本轮修复尚未提交 | 中（流程） | 按本批次授权保留在工作树，供下一轮统一审计；`git status` 见 §12。 |
| 分支未推送 | 中（流程） | `feature/ux-completion` 仅本地存在，远端无该分支；本批次禁止推送。 |
| 普通用户注册/个人中心未交付 | 低（范围外） | 无 `users`/`user_sessions`/`user_email_codes`/`feedback.user_id`，仅有 Phase-0 审计报告；明确不在本批次范围。 |
| `emailProofToken` 可重放、owner 发信例外 | 低（既有取舍） | README 已记载；本轮未改。 |
| Safari/iOS 第三方 Cookie 与跨站会话 | 中（环境相关） | 架构固有约束，需在正式域人工验证。 |
| owner-only 控件对所有 admin 渲染（BATCH20 P2-6） | 低（UX） | 后端 `requireOwner` 为真实边界；本轮未改。 |

## 11. 需要后续人工或生产环境验证的项目

1. 在正式域用真实管理员账号走完验证码登录与密码登录（需真实邮件、已设置密码的账号）。
2. 验证 `VITE_API_BASE_URL` 构建时注入、CORS `ALLOWED_ORIGINS`、Cookie `SameSite/Secure` 与 CSRF 在跨站正式域的实际行为（含 Safari/iOS）。
3. 在生产库执行迁移 005 前做 username 大小写冲突预检（禁止本批次执行）。
4. 真实 Resend 发信、每日配额与重发冷却的端到端行为（本轮仅 stub）。
5. 移动端/真机浏览器视口截图复验响应式布局。
6. 下一轮对 B-1 修复再做一次提交前审计并提交；随后按授权处理文档报告入库与否、推送分支。

## 12. 最终核对（停止点）

- HEAD 保持 `e5bd4fcb31cd4a99ad0e2347f1bde0c4da07ca7f`，未提交任何内容。
- `backend/data/dev.db` 指纹 `c718871d2305cc9acc34334f45860a7b1ec247c7e839ef63337f84c1433845a3`，size 212992，mtime `2026-12-14 09:23:22 +0800`（与基线一致）。
- 文件变更清单：`src/api/admin.ts`（M，端点修复）、`src/api/admin.test.ts`（M，新增 1 回归用例）、`docs/NEXORA_BATCH_B_INTEGRATION_ACCEPTANCE.md`（本文件，新增）。其余既有 32 个 untracked 报告未删未改。
- 临时复现脚本 `backend/_batchb_repro.mjs` 已运行后删除，无残留。
- 未推送、未合并、未部署、未迁移、未修改迁移 SQL、未创建普通用户系统、未读取或输出密钥、未访问 LXI/Cloudflare/Resend/生产环境。

检查结束。停止并等待下一批次授权。
