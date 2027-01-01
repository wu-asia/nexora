# NEXORA — G1/G2/G7 前端集成审计

- 时间：2026-12-15（UTC+8）
- 基线：分支 `feature/ux-completion`，HEAD `8b7bf8615b9b46c147689619e13dae1427e4ef4c`（G1 后端 = `8b7bf86`，G3 = `ba1da1e`，Migration 005 = `c510800`）
- 方式：**只读**。未修改代码、未暂存/提交、未推送、未部署、未迁移、未访问生产、未清理其他未提交文件。
- 工作区：审计前后均为 `M=26`、`??=30`、staged=0；`backend/data/dev.db` 指纹始终为 `c718871d2305cc9acc34334f45860a7b1ec247c7e839ef63337f84c1433845a3`。

## 0. 结论：**READY（有条件）**

- **前端闭包 READY**：剩余 **28 个前端文件**（23 个 tracked + 5 个 untracked）作为一个**单一原子提交**时，功能与依赖闭合；当前共存态前端测试 **57/57 通过**，`tsc -b --noEmit` **0 错误**。
- **不可按 G1/G2/G7 分组拆分**：`src/api/admin.ts`、`src/pages/admin/AdminLogin.tsx`、`src/pages/admin/AdminLogin.test.tsx`、`src/pages/admin/AdminAdmins.tsx`、`src/App.test.tsx` 是共享文件，必须整批提交。
- **条件**：`README.md` 与所有未跟踪审计报告不纳入；README 的测试计数 `398` 已过期（实际后端 403），不应原样提交。若要求“全站英文”也由同一次提交完成，还需额外授权纳入 2 个纯 G2 后端文件（`backend/src/utils/validation.js`、`backend/test/email-verification.test.js`）。
- 无阻塞前端功能缺陷；不存在普通用户认证代码混入。

---

## 1. 文件清单与代码归属

### 1.1 待提交前端闭包（28 个文件）

| 文件 | 归属 | 说明 |
|---|---|---|
| `src/api/admin.ts` | **G1/G2/G7 共享** | `invalid_credentials` 文案与 `adminPasswordLogin()`（G1）；全部 MESSAGES 英文化 + 非结构化 404 守卫（G2）；`username_taken`/`username_invalid`、`AdminAccount.username?`、`adminAddAdmin({username})`（G7） |
| `src/api/admin.test.ts` | G2（随共享组） | 非结构化 404 守卫用例；与 `admin.ts` 强耦合 |
| `src/api/auth.ts` | G2 | 英文错误文案、调用时 `getApiBaseUrl()`、非结构化 404 守卫 |
| `src/api/auth.test.ts` | G2（新增） | 路由、`getApiBaseUrl`、404 守卫、结构化错误保留（4 用例） |
| `src/api/feedback.ts` | G2 | 英文文案 + 404 守卫；结构化 404（未知工单）仍走原映射 |
| `src/api/feedback.test.ts` | G2 | 404 守卫用例 |
| `src/components/support/EmailVerificationCard.tsx` | G2 | 验证码发送/重发/验证提示英文化 |
| `src/components/support/TicketThread.tsx` | G2 | 作者与空态文案英文化 |
| `src/hooks/useEmailVerification.ts` | G2 | 仅六位验证码错误提示英文化；状态机逻辑未改 |
| `src/lib/ticketFormat.ts` | G2 | 状态与工单类型标签英文化 |
| `src/pages/Contact.tsx` | G2 | 邮箱验证区与提交错误英文化 |
| `src/pages/Support.tsx` | G2 + UX | 表单/成功态英文化；新增 hero 双入口与 `#new-ticket` 跳转锚点 |
| `src/pages/Support.test.tsx` | G2 | 对应英文标签/按钮/成功态断言 |
| `src/pages/Ticket.tsx` | G2 | 查询、回复、状态与对话区英文化 |
| `src/pages/Ticket.test.tsx` | G2 | 对应英文断言 |
| `src/pages/admin/AdminAdmins.tsx` | **G2/G7 共享** | username 输入、本地校验、服务端 `fields.username` 错误展示（G7）+ 全页英文化（G2） |
| `src/pages/admin/AdminAdmins.test.tsx` | G7（新增） | 非法字符拦截、重复名服务端提示、username 可选（3 用例） |
| `src/lib/credentials.ts` | G7（新增） | 与后端 `credentials.js` 一致的用户名/密码规则与 `usernameKey()` |
| `src/lib/credentials.test.ts` | G7（新增） | 前后端规则一致性、CJK/emoji/空格拒绝（7 用例） |
| `src/pages/admin/AdminLogin.tsx` | **G1/G2/G3 共享** | 密码页签/显隐/失败清理（G1）+ 标题/按钮英文化（G2）+ `Back to the website`/Support Center 链接（G3 遗留） |
| `src/pages/admin/AdminLogin.test.tsx` | **G1/G2 共享** | 验证码流程英文标签（G2）+ 4 个密码登录用例（G1） |
| `src/pages/admin/AdminAudit.tsx` | G2 | 审计日志页英文化 |
| `src/pages/admin/AdminDashboard.tsx` | G2 | 仪表盘卡片与统计英文化 |
| `src/pages/admin/AdminMail.tsx` | G2 | 邮件策略与发送记录英文化 |
| `src/pages/admin/AdminTickets.tsx` | G2 | 工单台英文化 |
| `src/pages/admin/AdminTickets.test.tsx` | G2 | 对应英文断言 |
| `src/pages/admin/AdminUsers.tsx` | G2 | 用户/联系邮箱页英文化 |
| `src/App.test.tsx` | **G3/G2/G1 共享（新增）** | 首页入口、Support 双入口、staff 登录页、404 布局（4 用例） |

统计：23 tracked（M）+ 5 untracked（新增）。

### 1.2 与前端同批但需要单独授权的文件

| 文件 | 归属 | 说明 |
|---|---|---|
| `backend/src/utils/validation.js` | G2（后端） | 邮箱服务商不支持提示中→英；前端 `DOMAIN_NOT_SUPPORTED_MESSAGE` 已英文。严格“全站英文”建议同批，但前端编译/运行不依赖它 |
| `backend/test/email-verification.test.js` | G2（后端） | 对应断言英文化 |
| `README.md` | 混合文档 | G1 密码段落 + G2/G7 测试计数 hunk；当前 `398 backend tests` 已过期（实际 403），不应原样提交 |

### 1.3 明确排除

- 所有 `docs/NEXORA_*.md` 未跟踪审计报告（含本报告）。
- 已提交的 G3 五个源文件与 G1 后端九文件，不在本轮剩余改动中。
- 无普通用户账户系统代码；未发现 `register` / `signUp` / `user_sessions` 等前端符号。

---

## 2. 功能依赖图

```text
已提交基线
  005 username NOCASE ──▶ backend/src/utils/credentials.js（已提交）
  G1 后端 8b7bf86 ──────▶ POST /api/admin/auth/password（已提交）
  G3 ba1da1e ───────────▶ Navbar / Footer / Home / SupportCTA（已提交）

待提交前端闭包（必须整体提交）
  src/api/admin.ts ─┬─ G1: adminPasswordLogin + invalid_credentials
                    │        └─▶ AdminLogin.tsx ──▶ AdminLogin.test.tsx
                    ├─ G2: 英文 MESSAGES + 非结构化 404 守卫 ──▶ admin.test.ts
                    └─ G7: username_taken/invalid + AdminAccount.username
                             + adminAddAdmin({username})

  src/lib/credentials.ts ─┬─▶ AdminAdmins.tsx ──▶ AdminAdmins.test.tsx
                          └─▶ credentials.test.ts（与后端 credentials.js 对齐）

  src/api/auth.ts ──▶ useEmailVerification.ts ──▶ EmailVerificationCard.tsx
                  └─▶ Contact.tsx
                  └─▶ auth.test.ts

  src/api/feedback.ts ──▶ Support.tsx ──▶ Support.test.tsx
                      └─▶ Ticket.tsx ──▶ Ticket.test.tsx
                      └─▶ feedback.test.ts

  AdminLogin.tsx（英文标题 + G3 返回链接）
  Support.tsx（#new-ticket 双入口）
  NotFound.tsx（HEAD 已英文）
        └──────────────────────▶ App.test.tsx
```

**不可拆分的共享节点**：`admin.ts` 是 G1/G2/G7 的唯一汇合点；`AdminLogin.tsx` 同时承载密码页签、英文文案与 G3 链接；`AdminAdmins.tsx` 的 username 输入框与英文提示交织；`App.test.tsx` 同时断言三个分组的成果。任一分组单独提交都会留下未定义类型、错误文案或测试红。

---

## 3. 功能审计结果

### 3.1 管理员密码登录页面与 API

- `adminPasswordLogin(email,password)` 以同域 POST 调用已提交的 `/api/admin/auth/password`，密码只进请求体，不入 URL/localStorage/sessionStorage/日志；成功返回与验证码流程相同的 `AdminSession`（HttpOnly cookie + CSRF token）。
- `AdminLogin.tsx` 新增 `method: "code" | "password"` 页签；密码默认隐藏，可显式切换显隐；失败后清空密码输入并显示服务端统一文案；切换页签时清空密码/验证码/错误。
- `finish()` 把验证码与密码两条成功路径合并为同一处设置 CSRF + 跳转，未引入普通用户认证。
- 测试覆盖：6 个 `AdminLogin.test.tsx` 用例中 4 个为密码路径（成功、显隐、通用失败、切页签清理）。
- 覆盖缺口：`src/api/admin.test.ts` 没有为 `adminPasswordLogin()` 单独断言请求 URL/body（仅有 404 守卫用例）。非阻塞，但建议补测。

### 3.2 管理员邮箱验证码登录兼容性

- `requestCode()` / `verifyCode()` 的调用端点、载荷、六位输入与 CSRF 处理未变；仅提示文案英文化，`finish()` 为共享重构。
- `AdminLogin.test.tsx` 前两个用例仍覆盖“验证码发送/验证成功”与“非白名单邮箱统一提示”，在英文标签下通过。
- 已提交后端未改验证码路由；前后端协议一致。

### 3.3 全站英文文案一致性

- 对 `src/**/*.{ts,tsx}` 做汉字扫描：仅 `src/lib/credentials.test.ts` 的非法字符样本（`"张三"`、中文密码）和 `credentials.ts` 的一行注释含中文，**UI 文案无中文、无中英混杂**。
- `src/api/auth.ts`、`feedback.ts`、`admin.ts` 的默认错误文案全部英文；`EMAIL_DOMAIN_NOT_SUPPORTED_MESSAGE` 与后端 `validation.js` 新文案一致。
- 后端 `credentials.js` 的用户提示也已英文；唯一中文仍在注释中。若把 `validation.js`/`email-verification.test.js` 排除在提交外，仅剩这两个文件的“运行时文案/断言”为旧中文，属一致性缺口而非前端闭包缺陷。

### 3.4 404 页面及路由守卫

- `src/App.tsx`（HEAD 未改）已为公开区与 `/admin/*` 各配置 `path="*"` → `NotFound`；`src/pages/NotFound.tsx` 未改且为英文。`App.test.tsx` 断言未知路由仍显示 “Page not found.” 与回首页链接。
- 三个 API 客户端新增**仅针对无结构化错误体的 404** 的守卫：`status === 404 && typeof body?.error !== "string"` 时给出“API 构建过旧/Base URL 错误”的明确提示；带 `error` 字段的业务 404（如未知工单）仍走原有错误映射。
- 测试：`admin.test.ts`、`feedback.test.ts`、`auth.test.ts` 均覆盖非结构化 404；`auth.test.ts` 另验证结构化 404 不被吞掉。**`admin.test.ts` 尚缺“结构化 404 保留”用例**，代码逻辑正确。

### 3.5 用户名规则（仅英文、数字、下划线）

- `src/lib/credentials.ts` 与已提交的 `backend/src/utils/credentials.js` 完全对齐：`/^[A-Za-z0-9_]+$/`，长度 3–40，先报字符规则再报长度，不 trim、不改大小写；密码规则为可打印 ASCII、10–200。
- `credentials.test.ts` 断言合法/非法字符集、长度边界、大小写比较键，并显式覆盖 CJK、emoji、连字符、点号、邮箱符号。
- `AdminAdmins.tsx` 在提交前本地校验，空值允许（邮箱派生 username），错误展示在字段下方；服务端 `fields.username` 错误同样落到字段下方，不重复进 banner。

### 3.6 用户名唯一性与大小写不敏感

- 后端 005 已提交 `idx_admin_username_nocase`（`COLLATE NOCASE`），服务层用 `usernameKey()` 做小写比较，重复时返回 `username_taken` + `fields.username`。
- 前端 `usernameKey()` 与后端同为 `toLowerCase()`，但**仅用于测试/未来本地预检**；`AdminAdmins.tsx` 不做本地重复判断，重复由服务端返回并展示。`AdminAdmins.test.tsx` 的第二用例验证服务端重复消息被正确显示。
- 判定：行为一致（大小写不同视为同一用户名，保留原 casing 展示）；轻微缺口是前端未在已加载管理员列表上做即时大小写不敏感预检，不阻塞。

### 3.7 邮箱验证码发送/输入/粘贴/错误/重试交互

- `useEmailVerification.ts` 状态机未改：发送 → `awaiting`（按服务端 `resendAfterSeconds` 倒计时）→ 验证成功 `verified`；地址变更会重置 proof；`sendingRef`/`verifyingRef` 防止同 tick 重复 POST；`rate_limited` 会按 `retryAfterSeconds` 重置冷却。
- `CodeInput.tsx`（HEAD 未改）以单一字符串管理六格，完整粘贴只触发一次 `onComplete`，自动填充/退格/方向键与重复提交守卫均在；无粘贴相关改动。
- 文案改动覆盖“完整六位验证码”“发送中/验证中/重发倒计时”“验证后提交”等提示；错误按 `invalid_code` / `code_expired` / `code_already_used` / `code_invalidated` 分类给出英文指引。
- 未发现交互回归；直接单元测试未覆盖粘贴（由 `CodeInput` 既有实现保证），`Support.test.tsx` 覆盖“未验证不得提交”。

### 3.8 与已提交 G1 后端、G3 导航的兼容性

- 前端调用的 `/api/admin/auth/password` 与 `adminAddAdmin({username})` 均对应已提交后端；无新增环境变量、无 API 协议改写。
- G3 五个源文件已在 `ba1da1e` 提交；`App.test.tsx` 的首页入口用例现在可运行（本次实测通过）。`AdminLogin.tsx` 中 G3 遗留的 `Back to the website`/Support Center 链接必须随本次一起提交，否则 `App.test.tsx` 的 staff 用例失败。
- 游客工单链路（`/support`、`/ticket`、邮箱 proof token、访问凭证）端点与载荷未改；57/57 测试通过，含重复提交防护、关闭工单不可回复、凭证清理等既有断言。
- 管理员认证与普通用户认证保持独立：前端无注册/普通用户登录代码；`AdminUsers` 仅展示联系邮箱与工单数量。

---

## 4. 测试覆盖与验证结果

| 项目 | 命令/范围 | 结果 |
|---|---|---|
| 完整前端测试 | `npm test`（`vitest run`，11 文件） | **57 / 57 通过**，0 失败（React Router 未来标志警告 2 条，非错误） |
| TypeScript | `npx tsc -b --noEmit` | **0 错误** |
| 用例分布 | 11 个测试文件 | `App`4、`admin.api`6、`auth.api`4、`feedback.api`8、`credentials`7、`AdminAdmins`3、`AdminLogin`6、`AdminTickets`2、`Support`5、`Ticket`8、`ticketCredentials`4 |
| 工作区 | 测试前后 `git status` | `M=26`、`??=30`、staged=0，无变化 |
| 数据库 | `sha256sum backend/data/dev.db` | `c718871d…3845a3`，未触碰 |
| 构建 | 未运行 `npm run build` | 本轮只读，避免写 `dist/` |

**共存态功能闭包**：当前工作区同时包含 G1 后端、G3、G2/G7 前端与文档改动，前端 57/57 + tsc 0 表明末态自洽。按组拆分后，中间提交点可能测试红（共享文件另一侧未提交），因此必须以原子提交保证末态绿。

---

## 5. 提交边界建议

**推荐：一次提交 28 个前端文件（第 1.1 节全部）**

- 理由：共享文件 G1/G2/G7 交织，拆分会产生未定义类型、错误文案或测试红；28 文件整体是当前验证通过的末态闭包。
- 建议 message：`refactor(web): unify English copy, 404 handling and credential rules`（需授权后执行）。
- 可同批（需单独授权）：`backend/src/utils/validation.js`、`backend/test/email-verification.test.js` —— 纯 G2，保证前后端“邮箱服务商不支持”文案一致。
- 不纳入：`README.md`（测试计数已过期，需先更新为 403 backend / 57 frontend）、未跟踪审计报告、任何 G1 后端/G3 已提交文件。
- 禁止：对 `admin.ts`、`AdminLogin.tsx`、`AdminAdmins.tsx`、`AdminLogin.test.tsx`、`App.test.tsx` 做 hunk 拆分。
- 若 CI 按每个 commit 跑测试，应要求**该次提交后**的末态绿，而非此前中间状态绿。

---

## 6. 遗留问题

1. `README.md` 的 `398 backend tests` 已过期（当前 403），不应原样提交；需单独授权更新。
2. `src/api/admin.test.ts` 缺少 `adminPasswordLogin()` 的请求 URL/body 单测；`admin.test.ts` 缺少结构化 404 保留用例。
3. 前端有 `usernameKey()` 但未做本地大小写不敏感重复预检；重复提示完全依赖服务端。
4. 严格“全站英文”提交需额外纳入 2 个后端 G2 文件；否则这两处运行时文案/断言仍是旧中文，但前端闭包不受影响。
5. `src/App.test.tsx` 仍含 G3 职责（首页入口计数），因 G3 提交时按授权排除；现随前端闭包一起提交即可。
6. `Support.tsx` 的 hero 双入口与 `#new-ticket` 锚点属 UX 改动，混在 G2 英文化文件中；本轮按“文件闭合”整体纳入，若需按功能追溯应在 commit message 中说明。

---

## 7. 最终判定

- **前端原子提交范围（28 文件）：READY** —— 依赖闭合、测试 57/57、tsc 0、无阻塞缺陷。
- **按 G1/G2/G7 分组单独提交：BLOCKED** —— 五个共享文件不可拆分。
- **README 与审计报告：排除**（README 计数过期，审计文档需单独授权）。
- 本轮未执行任何修改、暂存、提交、推送、部署、迁移或生产访问；等待下一步授权。

检查结束。
