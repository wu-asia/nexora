# NEXORA — 邮箱域名白名单管理实现报告

日期：2026-12-16
分支：`feature/ux-completion`（HEAD `e5bd4fcb31cd4a99ad0e2347f1bde0c4da07ca7f`）
范围：将硬编码邮箱域名白名单改为数据库驱动，并提供管理员管理接口与后台页面。未提交、未推送、未合并、未部署。

## 1. 实现概要

- 新增迁移 **007**：`email_domain_allowlist` 表，大小写不敏感唯一域名；把原 `config/emailDomains.js` 中硬编码的 31 个域名原样迁入种子数据，迁移前后注册策略一致。
- 管理员接口（`/api/admin/console/email-domains`）：列表、添加、删除；沿用管理员会话、CSRF/Origin 校验与审计日志。
- 注册与访客邮箱验证在每次请求时查询数据库白名单（无内存缓存、无硬编码回退）；注册被拒时返回精确英文提示：`This email domain is not currently supported.`
- 新增后台页面 `Admin → Settings → Email domain allowlist`（路由 `/admin/settings/email-domains`，导航项 “Email domains”），支持列表、添加、删除前确认、加载/空/成功/错误状态与重复/非法域名反馈。
- 删除域名只影响后续注册/验证；已有用户、会话、工单不受影响；管理员登录不受白名单约束；访客工单提交与凭据查询保持可用。

## 2. 文件清单

### 新增（源码与测试，6 个）

- `backend/src/database/migrations/007_email_domain_allowlist.sql`
- `backend/src/repositories/emailDomains.js`
- `backend/src/services/emailAllowlist.js`
- `backend/test/email-domain-allowlist.test.js`
- `src/pages/admin/AdminEmailDomains.tsx`
- `src/pages/admin/AdminEmailDomains.test.tsx`

（另有本报告 `docs/NEXORA_EMAIL_DOMAIN_ALLOWLIST_IMPLEMENTATION_REPORT.md`。）

### 修改（本轮功能涉及，含此前未提交文件中继续编辑的）

- 后端：
  - `backend/src/database/index.js`（注册迁移 007、`inspectSchema` 预期表）
  - `backend/src/repositories/emailDomains.js`（新增）
  - `backend/src/services/emailAllowlist.js`（新增）
  - `backend/src/utils/emailDomain.js`（改为域名解析/输入校验纯函数，移除硬编码策略判断）
  - `backend/src/services/userAuth.js`（注册/验证/重发使用数据库白名单与指定错误文案；找回/重置密码仅做格式校验，保障已有用户）
  - `backend/src/controllers/auth.js`（访客邮箱验证改用数据库白名单，保留原错误码与既有文案）
  - `backend/src/routes/adminConsole.js`（新增列表/添加/删除路由与审计记录）
  - `backend/src/config/emailDomains.js`（保留为历史种子参考并更新注释，运行时不读取）
  - 测试：`backend/test/email-domain.test.js`（改为隔离临时库：种子一致性 + 匹配/绕过防护 + 输入校验）、`backend/test/email-verification.test.js`（引用新策略函数）、`backend/test/driver-contract.test.js`、`backend/test/schema-username-unique.test.js`、`backend/test/user-accounts.test.js`、`backend/test/user-migration-upgrade.test.js`（迁移版本 6→7 同步，升级测试校验 31 条白名单种子）
- 前端：
  - `src/api/admin.ts`（新增 `EmailDomainEntry`、`adminEmailDomains`/`adminAddEmailDomain`/`adminDeleteEmailDomain`、`domain_exists` 错误码与文案）
  - `src/api/account.ts`（`EMAIL_DOMAIN_NOT_SUPPORTED` 回退文案更新为指定英文提示）
  - `src/App.tsx`（新增 `/admin/settings/email-domains` 路由）
  - `src/components/admin/AdminLayout.tsx`（新增 “Email domains” 导航项）
  - `src/pages/admin/AdminEmailDomains.tsx`、`AdminEmailDomains.test.tsx`（新增）

## 3. 数据库迁移 007

`backend/src/database/migrations/007_email_domain_allowlist.sql`：

- `email_domain_allowlist` 字段：`id`、`domain`、`created_at`、`updated_at`、`created_by_admin_id`/`updated_by_admin_id`（外键 `administrators(id) ON DELETE SET NULL`）。
- 唯一索引 `idx_email_domain_allowlist_domain ON email_domain_allowlist(domain COLLATE NOCASE)`；创建人索引。
- 种子：`INSERT OR IGNORE` 写入原硬编码的 31 个域名（gmail.com、outlook.com、qq.com、163.com、126.com、foxmail.com 等），与旧策略完全一致。
- 仅新增表/索引；不改写 001–006，不删除或修改既有用户、会话、验证码、工单、管理员数据。
- `inspectSchema()` 预期表加入 `email_domain_allowlist`；迁移仅在隔离临时库测试中执行，未对 `backend/data/dev.db` 执行。

## 4. 管理员接口

均挂载在 `/api/admin/console`（`requireAdminSession` + 写操作 `requireAdminCsrf` 继承既有中间件；仅有效管理员会话可访问，普通用户 Cookie 返回 401）：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/admin/console/email-domains` | 返回 `{ ok: true, domains: [{ domain, createdAt, updatedAt }] }`，按域名排序，不返回任何管理员身份信息 |
| POST | `/api/admin/console/email-domains` | 请求 `{ domain }`；规范化（去空白、小写）并校验；成功 201 `{ ok: true, domain }`；非法 400 `validation_failed`（`fields.domain`）；重复 409 `domain_exists`（`fields.domain`） |
| DELETE | `/api/admin/console/email-domains/:domain` | 大小写不敏感删除；成功 `{ ok: true, removed: true, domain }`；不存在 404 `not_found`；非法 400 `validation_failed` |

- 输入校验：拒绝空值/非字符串、`@`、scheme、路径、端口、空白、首尾点、空标签、标签超长（>63）、总长超 253、全数字 TLD、单标签；所有 SQL 使用绑定参数。
- 审计：添加记录 `email_domain_added`、删除记录 `email_domain_removed`（`targetType: "email_domain"`，`targetId` 为域名）。
- 授权：任意已认证的管理员会话（owner 或 admin 角色）均可查看与管理；未认证请求返回 401；普通用户 Cookie 无法访问。未新增普通用户可写的任何接口。

## 5. 注册与验证行为

- 注册（`POST /api/auth/register`）每次请求实时查询数据库白名单，域名精确、大小写不敏感匹配；不在名单时返回 400 `EMAIL_DOMAIN_NOT_SUPPORTED`，消息为 `This email domain is not currently supported.`，不创建用户、不发送邮件、不消耗验证码配额。
- 添加域名后下一次注册立即可用；删除域名后新注册立即被拒。
- 已有已验证账号不受删除域名影响：密码登录、会话/`/api/auth/me`、个人资料读取均正常；找回/重置密码流程仅校验邮箱格式（不限域名），已有用户仍可完成重置；管理员邮件验证码登录不检查该白名单；访客工单提交与凭据查询保持可用，访客邮箱验证同样实时读取数据库白名单（种子域名行为不变）。
- 密码哈希、验证码 TTL/尝试上限/单次使用、限流、防枚举响应（未知邮箱找回密码仍返回通用成功）、会话与 CSRF 行为保持不变。

## 6. 安全要点

- 服务端强制管理员会话 + CSRF 令牌 + Origin 白名单校验；不信任前端权限。
- 输入服务端校验后再入库，渲染由 React 转义，无 dangerouslySetInnerHTML，避免存储型 XSS。
- 列表响应仅含 `domain`、`createdAt`、`updatedAt`，不泄露管理员邮箱/ID 或密码等敏感信息；审计记录不含令牌。
- 删除仅作用于白名单表，不级联删除用户/会话/验证码/工单。
- 列表与匹配 SQL 全部参数化并使用 `COLLATE NOCASE`；唯一索引为并发重复的最终防线。

## 7. 测试与构建结果

| 检查 | 结果 |
| --- | --- |
| 后端完整测试 `node --test test/*.test.js` | **430 / 430 通过**（新增 14 项白名单集成测试；迁移版本断言同步） |
| 前端完整测试 `npx vitest run` | **92 / 92 通过**（14 个测试文件；新增 9 项管理页测试） |
| TypeScript `npx tsc -b --noEmit` | 通过 |
| 生产构建 `npm run build` | 通过（Vite 1629 modules） |

新增后端测试覆盖：管理员列出、添加有效域名、重复（含大小写）拒绝、非法/空/危险输入拒绝、大小写不敏感唯一、删除、未认证 401、普通用户 Cookie 被拒、CSRF/Origin 保护、审计记录、允许域名注册、禁止域名注册（校验精确错误文案）、添加后注册成功、删除后注册被拒且已有用户登录/资料/重置密码不受影响、管理员邮件验证码登录不受影响、访客工单提交与查询不受影响。

新增前端测试覆盖：加载态、列表渲染、空状态、加载错误 + 重试、空提交本地拦截、添加成功并刷新、重复域名反馈、非法域名反馈、删除确认/取消/确认删除、删除失败保留行并提示错误。

## 8. Git 状态

- 开始时（本任务前）：分支 `feature/ux-completion`，HEAD `e5bd4fc`，staged=0，modified=15，untracked 条目=54（展开 64 个文件，含上一轮注册用户系统未提交工作、BATCH B 遗留修改及既有审计文档）。
- 结束时：分支与 HEAD 不变；staged=0，modified=22，untracked 条目=61（含本报告；展开 71 个文件）。所有既有未提交修改与未跟踪文件均保留，未回退或覆盖任何既有工作；BATCH B 的 `src/api/admin.ts`、`src/api/admin.test.ts` 仍在（`admin.ts` 本轮另追加了域名管理 API 客户端函数）。
- 仓库未执行 `git commit`、`git push`、`git merge`，未部署；未修改 Cloudflare/Resend/LXI 或生产配置，未发送真实邮件（测试全部拦截到 `https://resend.test/`）。
- `backend/data/dev.db` 未修改：SHA-256 `c718871d2305cc9acc34334f45860a7b1ec247c7e839ef63337f84c1433845a3`，212992 字节，mtime `2026-12-14 09:23:22 +0800`。
- `.workbuddy/` 与既有审计报告未修改。
