# Nexora AI — Phase 5：前端 AI 管理中心与聊天界面

日期：2026-12-30
状态：**已完成本地开发与验证，未部署生产、未提交 Git**

本阶段在现有 React 18 + TypeScript + Vite + Tailwind 项目中扩展，沿用现有 Admin Console 组件体系、`src/api` 封装、Session / CSRF / credentials 机制，未创建独立前端项目。

---

## 一、新增页面

### 1. Owner-only AI 管理中心（`src/pages/admin/ai/`）

| 页面 | 路由 | 能力 |
| --- | --- | --- |
| `AdminAiDashboard.tsx` | `/admin/ai` | Provider 状态、默认/备用模型、总请求量、成功率、失败率、Token 用量、最近错误；**无数据时显示空状态，绝不伪造统计** |
| `AdminAiProviders.tsx` | `/admin/ai/providers` | 查看/添加/修改/启用禁用/删除/测试连接 Provider，首期默认引导配置 NJFU AI Hub |
| `AdminAiModels.tsx` | `/admin/ai/models` | 查看/添加/修改/启用禁用/测试模型，配置默认模型与备用模型 |
| `AdminAiRouting.tsx` | `/admin/ai/routing` | 全局 AI 开关、默认/备用模型、故障切换开关、请求超时、最大 Token、用户额度 |
| `AdminAiApiKeys.tsx` | `/admin/ai/api-keys` | 设置/修改 API Key、显示掩码与「是否已配置」；**页面只接收并展示 `key_hint` 掩码，不显示真实密钥** |
| `AdminAiLogs.tsx` | `/admin/ai/logs` | 请求日志，支持分页、时间范围与状态筛选 |
| `AdminAiStatistics.tsx` | `/admin/ai/statistics` | 用量统计，支持时间范围筛选 |

共享 UI 原语：`src/components/admin/ai/AiUi.tsx`（`AiPageHeader`、`AiCard`、`AiAlert`、`AiBadge`、`AiEmpty`、`AiField` 等），沿用现有 Admin Console 的 slate 深色视觉与 Tailwind 令牌，不引入新 UI 框架。

### 2. 用户 AI 客服（`src/pages/account/AiChat.tsx`）

路由 `/ai-chat`，位于 `AccountGuard` 之下。

- 左侧历史对话列表（移动端可折叠抽屉）、新建对话、删除对话（二次确认）
- 聊天消息区、输入框、发送按钮、加载状态、错误提示、空白欢迎页
- 多轮聊天、历史消息加载、失败后重试、防重复提交（`useRef` 同步守卫 + 按钮禁用）
- 长文本：`maxlength=4000` 与 `whitespace-pre-wrap break-words`
- Markdown：仅 AI 回复经 `SafeMarkdown` 渲染；用户消息始终为纯文本节点

### 3. 安全 Markdown（`src/components/ai/SafeMarkdown.tsx`）

零依赖、不使用 `dangerouslySetInnerHTML`、不包含 HTML 解析器。输入被切分为 React 文本节点/元素，白名单仅支持：行内代码、粗体、斜体、围栏代码块、列表、引文、http/https/mailto 链接（`rel="noopener noreferrer nofollow"`）。任何 `<script>`、`<img onerror=...>`、`javascript:` URL 与非法链接都作为惰性纯文本输出，无法执行 HTML。

---

## 二、权限与导航（三层防护）

1. **后端**（Phase 2 既有）：所有 `/api/admin/console/ai/*` 由 `requireOwner` + 5 个 `ownerOnly` 权限保护，并受 `requireImpersonationWritable` 限制。
2. **前端导航判断**：`src/components/admin/AdminLayout.tsx` 的 `LINKS` 新增 "AI management" 分组（7 项，均 `ownerOnly: true` + ownerOnly 权限键）。`visibleLinks` 对 `impersonation || admin.role !== "owner"` 直接过滤掉所有 `ownerOnly` 项，普通 Admin 与模拟会话看不到 AI 配置入口。
3. **页面路由保护**：`src/components/admin/AdminAiGuard.tsx` 在渲染 AI 页面前重新请求 `/api/admin/console/me`，校验 `role === "owner"`、无 `impersonation`、且 5 个 `AI_OWNER_PERMISSIONS` 全部具备；否则渲染 "AI management is Owner-only" 拒绝页（含原因与返回控制台链接）。直接输入 URL 或陈旧标签页均无法绕过。

用户侧：Guest 显示 "Sign in to use Nexora AI"，未验证用户显示 "Verify your email to use Nexora AI"，并给出合理引导；**真实限制仍在后端**（`/api/ai` 的 `requireUserSession` + 状态检查 + 邮箱验证检查 + `requireUserCsrf` + Origin 校验）。

---

## 三、API 调用封装

### `src/api/admin.ts`（扩充，沿用 `get/post/put/del`、CSRF、`credentials: "include"`、30s `AbortSignal.timeout`）

新增 15 个 Owner-only AI 管理函数（统一前缀 `AI = "/api/admin/console/ai"`）：`adminAiProviders / AddProvider / UpdateProvider / DeleteProvider / TestProvider / SetProviderSecret / DeleteProviderSecret`，`adminAiModels / AddModel / UpdateModel / DeleteModel / TestModel`，`adminAiSettings / UpdateSettings`，`adminAiLogs / Statistics / Health`；以及 `AiProvider`、`AiModel`、`AiSecretMeta`、`AiSettings`、`AiSettingsResult`、`AiLogEntry`、`AiLogsResult`、`AiStatisticsResult`、`AiHealthResult`、`AiTestResult` 等类型。`AdminErrorCode` 增加 AI 相关错误码映射。

### `src/api/account.ts`（扩充，沿用现有 `AccountResult` / `AccountFailure` 规范）

新增 `aiSendMessage / aiListConversations / aiGetConversation / aiDeleteConversation / aiListMessages` 及 `AiConversation`、`AiChatMessage`、`AiChatReply`、`AiConversationList`、`AiMessageList` 类型；新增 `get`（原先只有 `post/patch`，本次补齐 GET 通道，仍复用同一 `request`）。

错误码与文案扩展：`ai_provider_unavailable`、`ai_provider_auth_error`、`ai_model_unavailable`、`ai_request_timeout`、`ai_rate_limited`、`ai_quota_exceeded`、`ai_invalid_request`、`ai_internal_error` 及对应 `AI_*` 大写统一错误类型；`AccountFailure` 增加 `status` 与 `retryAfterSeconds`。

### 前端请求处理（`AiChat.tsx` 的 `describeFailure`）

| 情况 | 用户可见处理 |
| --- | --- |
| 401 / `unauthorized` | "Your session has expired. Please sign in again." + 登录链接，禁用重试 |
| 403 / `ai_chat_not_allowed` | "A verified account is required to use AI chat." + 验证邮箱链接 |
| `csrf_failed` | 提示刷新页面重试 |
| 429 / 额度类 | "Too many requests or your usage limit was reached." + 若服务端给出 `Retry-After` 则显示等待秒数 |
| 503 / `ai_chat_disabled` / `ai_global_quota_exceeded` / provider 不可用 | "The AI service is temporarily unavailable." |
| 超时 / 网络错误 | 明确区分「请求超时」与「网络连接失败」 |
| 其他 | 显示服务端安全消息，不暴露第三方内部堆栈 |

失败后仍会刷新对话列表与消息列表，展示 `pending/completed/failed` 状态机结果，**不会显示一条成功完成的空回复**；可重试错误显示 Retry 按钮复用原文本。

第一版为普通 HTTP JSON 响应，未实现 SSE。

---

## 四、路由变化（`src/App.tsx`）

- `AdminRoutes` 新增 `aiPanel = (node) => panel(<AdminAiGuard>{node}</AdminAiGuard>)`，注册 7 条 `/admin/ai*` 路由。
- 公共/账户区块新增 `<Route path="/ai-chat" element={guarded(<AiChat />)} />`。
- 未改动任何既有路由的匹配顺序或 NotFound 行为。

## 五、导航变化

- `src/components/Navbar.tsx`：公开导航新增 `AI Chat`（`/ai-chat`）。
- `src/pages/account/AccountDashboard.tsx`：账户面板新增 "AI Chat" 卡片入口。
- `src/components/admin/AdminLayout.tsx`：新增 "AI management" 分组 7 项导航，受 `ownerOnly` 与权限双重过滤；`LINKS` 支持 `group` 分组标签渲染。

---

## 六、测试与构建结果

### 新增前端测试（3 个文件，共 20 项）

| 文件 | 项数 | 覆盖 |
| --- | --- | --- |
| `src/components/ai/SafeMarkdown.test.tsx` | 3 | 粗体/代码/链接等基础格式；`<img onerror>` 与 `javascript:` 链接不执行、不产生 DOM；`rel` 安全属性 |
| `src/pages/account/AiChat.test.tsx` | 12 | 路由与身份状态（Guest、未验证、正常）、对话列表、历史消息、消息发送（严格白名单 `{conversationId, message}` 与 CSRF 头）、防重复提交、长度上限、失败重试、401/429/超时错误映射、删除对话二次确认、AI 回复 HTML 不执行 |
| `src/pages/admin/ai/AdminAiAccess.test.tsx` | 5 | Owner 可见 AI 导航组与 Dashboard 空状态、普通 Admin 隐藏导航且直接 URL 被拒、Impersonation 被拒、缺少 ownerOnly 权限被拒、非 AI 控制台页面对普通 Admin 不受影响 |

测试在网络边界 stub `fetch`，渲染真实 `App` / `AccountProvider` / API 客户端，不 mock 组件内部实现。

### 验证结果

| 检查 | 结果 |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.app.json` | **0 错误** |
| `npx vitest run` | **22 个测试文件 / 143 项全部通过**（原 123 项 + 新增 20 项） |
| `npx vite build` | 成功，1644 模块；`dist/assets/index-DGxNlJnz.js` 498.02 kB（gzip 124.18 kB）、`index-U814FwzU.css` 47.63 kB |
| 后端 `npm test` 全量回归 | **593/593 通过**（Phase 1–4 后端未受前端改动影响） |

测试期间修复的健壮性问题：`AdminAiDashboard.tsx` 对 `settings.resolved` 增加可选链保护，避免服务端返回缺省字段时渲染崩溃。

---

## 七、修改文件清单

### 新增（14 个文件）

```
src/components/admin/AdminAiGuard.tsx
src/components/admin/ai/AiUi.tsx
src/components/ai/SafeMarkdown.tsx
src/components/ai/SafeMarkdown.test.tsx
src/pages/account/AiChat.tsx
src/pages/account/AiChat.test.tsx
src/pages/admin/ai/AdminAiDashboard.tsx
src/pages/admin/ai/AdminAiProviders.tsx
src/pages/admin/ai/AdminAiModels.tsx
src/pages/admin/ai/AdminAiRouting.tsx
src/pages/admin/ai/AdminAiApiKeys.tsx
src/pages/admin/ai/AdminAiLogs.tsx
src/pages/admin/ai/AdminAiStatistics.tsx
src/pages/admin/ai/AdminAiAccess.test.tsx
```

### 修改（6 个既有源文件 + 1 个新增页内修复）

```
src/App.tsx                              # 7 条 AI 管理路由 + /ai-chat 路由
src/api/admin.ts                          # AI 管理 API 封装与类型、错误码
src/api/account.ts                        # AI Chat API 封装、GET 通道、错误码/文案
src/components/Navbar.tsx                # 公开导航 AI Chat 入口
src/components/admin/AdminLayout.tsx      # AI management 导航分组与 ownerOnly 过滤
src/pages/account/AccountDashboard.tsx     # 账户面板 AI Chat 卡片
src/pages/admin/ai/AdminAiDashboard.tsx  # 新增页内修复：settings.resolved 可选链
```

本阶段另新增交付文档 `docs/NEXORA_AI_PHASE5_FRONTEND.md`。

未改动后端源码、数据库迁移、环境变量模板与部署配置；Phase 5 是纯前端阶段。

---

## 八、边界与说明

- **未部署生产**：未构建产物上传、未改生产环境变量/数据库、未提交 Git。生产数据库仍为 v11，Phase 1–5 均仅在本地。
- **真实密钥**：前端只接收掩码 `key_hint`；`src/api/admin.ts` 的 `adminAiSetProviderSecret` 仅在提交请求体时携带明文，不写入日志或本地存储。测试未使用任何真实凭据。
- **NJFU AI Hub** 真实端点、参数清单与模型可用性仍待核实；Provider/Model 首期默认禁用，需 Owner 在管理页测试连接后启用。
- 前端权限判断仅为体验与纵深防御，**不替代后端鉴权**；Impersonation 期间的 Owner-only 限制同时由后端 `requireImpersonationWritable` 和前端 `AdminAiGuard` 保证。
