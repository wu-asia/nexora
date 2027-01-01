# Nexora AI 客服稳定性专项报告

> 分支：`feature/nexora-final-completion`
> 代码基线：`9effad9`（统一入口）、`7dc17fc`（生命周期与认证）、`b293369`（测试与浏览器验收脚本）
> 本地验证：前端 195/195、后端 681/681、TypeScript 0 error、生产构建成功、真实 Chrome 四档视口交互验收 PASS（本地 API 夹具）
> **未执行任何生产环境变更**

## 1. 用户反馈的原始问题与根因

| # | 原始现象 | 代码根因 |
| --- | --- | --- |
| 1 | 顶部导航栏 AI Chat 入口与右下角悬浮入口重复 | `Navbar.tsx` 的 `navLinks` 含 `{ to: "/ai-chat", label: "AI Chat" }`；`AccountDashboard.tsx` 另有 `/ai-chat` 卡片；`/ai-chat` 独立页面又通过 `useAiChatDock` 打开面板，形成多入口 |
| 2 | 桌面端聊天记录侧边栏无法收起、占用宽度 | `AiChatPanel.tsx` 中 `sidebarCollapsed` 默认 `false`，桌面打开即常驻 192/224px 侧栏；移动端抽屉状态 `sidebarOpen` 与桌面列状态混用；标题栏没有明确的关闭/返回按钮 |
| 3 | 退出登录后 AI 客服窗口仍挂在页面上 | `AiChatDock` 只维护自身的 `open/everOpened`，完全不订阅 `AccountContext` 的登录态；用户退出后 `ChatBody` 与 SSE 连接继续存活 |
| 4 | 移动端历史记录没有直接返回按钮 | 历史抽屉内没有 `×`；子栏的 Toggle 按钮被 `z-20` 抽屉与 `z-10` 遮罩覆盖，用户必须任选一条历史对话才能退出列表 |
| 5 | 移动端顶部导航栏遮挡聊天窗口关闭按钮 | `Navbar` 为 `fixed z-50`，而 `AiChatPanel` 为 `fixed z-40`，在移动端全屏 `top-0` 时导航栏覆盖了面板右上角关闭按钮；面板还挂在应用 DOM 树内，可能受父级 `transform`/`overflow` 影响 |
| 6 | 使用 AI Chat 后账号“莫名其妙退出”并提示 `Your session has expired. Please sign in again.` | 两条独立缺陷：① `AccountContext.refresh()` 把任何非 `unauthorized` 的 `/api/auth/me` 失败（含 `network_error` / `server_error`）一律解释为用户登出，长时间 AI 请求期间的网络抖动会误清主站会话；② `describeFailure()` 把所有 AI 接口的 401 直接映射为“主站会话过期”，未向权威 `/api/auth/me` 复核，混淆主站会话失效、AI 会话校验失败与 Provider 认证失败 |

后端认证链路核查结论：`backend/src/routes/aiChat.js` 全部继承 `requireUserSession` + `requireUserCsrf` + `userOriginAllowed`，不触碰 `logoutUser` 或会话销毁；AI Provider 认证失败返回 `502 AI_PROVIDER_AUTH_ERROR`，CSRF 失败返回 `403 csrf_failed`，均不会被后端转换为主站登出。问题位于前端状态解释与窗口生命周期。

## 2. 修复详情

### 2.1 统一入口与桌面端历史侧边栏
- `src/components/Navbar.tsx`：删除桌面/移动导航中的 `AI Chat` 链接。
- `src/pages/account/AccountDashboard.tsx`：删除账户页 `/ai-chat` 卡片与 `Bot` 图标引用。
- `src/App.tsx`：旧 `/ai-chat` 路由改为 `<Navigate to="/" replace />`，保留书签兼容但不产生第二套聊天界面；删除 `src/pages/account/AiChat.tsx`。
- `src/components/ai/AiChatDock.tsx`：仅保留右下角圆形悬浮按钮（`h-14 w-14 rounded-full`，图标 `Bot`，无文字），打开后由面板取代；关闭后恢复。
- `src/components/ai/AiChatPanel.tsx`：`sidebarCollapsed` 默认 `true`，桌面打开即全宽；`toggleHistory()` 桌面切换列、移动切换抽屉，互不污染；`aside` 标题栏新增显式 `Close conversation history` (`×`)，子栏按钮同步 `aria-expanded` 与图标；`closeHistory()` 仅改变面板显示状态，**不修改 `activeId`、消息或服务端历史**。

### 2.2 移动端独立窗口层级与历史返回
- 面板通过 `createPortal(..., document.body)` 渲染，脱离页面 `transform`/`overflow` 包含块。
- 建立明确层级：网站导航栏 `z-50`，AI 聊天覆盖层 `z-[60]`（`aria-modal="true"`），悬浮入口 `z-30`；不是无节制提高 `z-index`。
- 移动端占满动态视口 `inset-0 h-[100dvh]`，顶部适配 `env(safe-area-inset-top)`，输入区适配 `env(safe-area-inset-bottom)`，消息区 `overflow-y-auto overscroll-contain` 独立滚动。
- 打开时锁定 `document.body.style.overflow = "hidden"`，关闭时恢复原值；桌面端为右侧圆角浮层（`top-4 bottom-4 md:w-[560px] lg:w-[660px]`）。
- 历史抽屉头部提供明确 `×`（`Close conversation history`）与遮罩点击关闭；返回进入历史前的对话状态（新对话或既有对话），不触发任何写入或删除请求。

### 2.3 退出登录与认证异常隔离
- `src/context/AccountContext.tsx`：仅当 `/api/auth/me` 明确返回 `401 unauthorized` 时清空用户；网络/服务暂时异常且用户已登录时保留当前会话，不再误登出。
- `src/components/ai/AiChatDock.tsx`：订阅 `useAccount()`，监听已认证用户身份变化（`user.id` → `null` 或切换账号）时 `setOpen(false)` + `setEverOpened(false)`，卸载面板并恢复滚动锁；仅清理前端 UI 与请求，绝不调用 `DELETE /api/ai/conversations/*`。
- `src/components/ai/AiChatPanel.tsx`：
  - `ChatBody` 卸载时 `abort()` 正在进行的 SSE `AbortController`。
  - 新增 `classifyFailure()`：AI 接口返回 401 时先调用权威 `GET /api/auth/me` 复核；仅确认主站会话失效才触发 `refresh()` 与登录提示，否则返回 `ai_session_unverified`（“你的账号仍处于登录状态”），不清除主站会话、不调用 logout。
  - `describeFailure()` 区分 `unauthorized`、`ai_session_unverified`、`ai_provider_auth_error`、`csrf_failed`、`forbidden/ai_chat_not_allowed`、`AI_REQUEST_TIMEOUT` 与网络错误。
- `src/api/account.ts`：新增 `ai_session_unverified` 错误码与文案。

## 3. 认证回归测试（真实 App + 网络边界夹具）

`src/components/ai/AiChatStability.test.tsx` 共 13 项，覆盖要求的 13 个认证场景与窗口生命周期：

| 用例 | 场景 | 结果 |
| --- | --- | --- |
| 01 | 单一圆形悬浮入口、无顶部链接、旧 `/ai-chat` 重定向 | PASS |
| 02 | 面板挂载到 `document.body`、`z-[60]`、`aria-modal`、滚动锁与恢复 | PASS |
| 03 | 正常 SSE 流式发送，不调用 logout、不重复走非流式接口 | PASS |
| 04 | `AI_PROVIDER_AUTH_ERROR`：无“会话过期”提示、不登出、主站可继续访问 | PASS |
| 05 | Provider 超时与 SSE 中途断开：不登出、不误报会话过期 | PASS |
| 06 | 用户 Stop 取消：不登出 | PASS |
| 07 | AI 403 `ai_chat_not_allowed`：不清除主站 Session | PASS |
| 08 | AI 401 但 `/api/auth/me` 仍有效：保留登录态，提示 AI 会话校验失败 | PASS |
| 09 | 主站 Session 确实过期：面板关闭、切回访客、不调用主站 logout | PASS |
| 10 | 主动退出登录：关闭并卸载面板、中止 SSE、不删除服务端历史 | PASS |
| 11 | 重新登录后重新打开面板，状态干净且可发送 | PASS |
| 12 | 桌面端历史展开/收起，聊天可用、无横向挤压 | PASS |
| 13 | 移动端历史 `×` 返回原对话，不新建/不删除、关闭按钮仍可用 | PASS |

旧 `src/pages/account/AiChat.test.tsx` 更新为旧路由重定向与单一入口断言；`src/components/ai/AiChatPanel.test.tsx` 更新 U3 为显式历史关闭按钮断言。前端全量 **195/195 PASS**（30 个测试文件），后端全量 **681/681 PASS**，`tsc -b --force` **0 error**，`npm run build` 成功（540.31 kB / gzip 136.07 kB）。

## 4. 真实浏览器验收（Chrome Headless + CDP）

执行 `node scripts/browser-viewport-check.mjs http://127.0.0.1:4173`（本地生产构建 `vite preview` + 本地 API 夹具，避免访问生产 API）：

| 视口 | 面板矩形 | 关闭按钮可点击 | 历史宽度 | 历史 `×` 可点击 | 横向溢出 | 关闭后滚动恢复 |
| --- | --- | --- | --- | --- | --- | --- |
| 1440×900 | x=780, w=660, h=868 | YES (`elementFromPoint`) | 224px | YES | 无 | YES |
| 1280×800 | x=620, w=660, h=768 | YES | 224px | YES | 无 | YES |
| 768×1024 | x=208, w=560, h=992 | YES | 192px | YES | 无 | YES |
| 390×844 | x=0, y=0, w=390, h=844（全屏） | YES（未被导航栏遮挡） | 280px 抽屉 | YES | 无 | YES |

四档均确认：导航中 `/ai-chat` 链接数 = 0、圆形悬浮按钮唯一（56×56, `border-radius: 9999px`）、面板父节点为 `document.body`、`z-index: 60`、打开时 `body.overflow = hidden`、历史 `×` 收起后聊天仍打开且面板未关闭、关闭面板后悬浮入口恢复。截图位于系统临时目录 `nexora-browser-check/`（1440/1280/768/390 各 2 张），已人工目视核对移动端关闭按钮与历史返回、桌面端侧栏收起布局。

## 5. 已知限制与未测试项

- **真实生产登录态浏览器验收**：本地环境无生产用户凭据，且任务禁止读取生产密钥/会话；浏览器交互验收采用了本地 API 夹具注入已验证用户与对话数据，未代表生产真实会话。故生产 Owner/用户浏览器目视仍列为 `NOT TESTED`。
- **软键盘实际弹起**：Chrome Headless CDP 不支持真实移动端软键盘；已通过 `100dvh`、安全区 `env(safe-area-inset-*)`、`overscroll-contain` 与输入区独立固定布局处理，但真机软键盘遮挡列为 `NOT TESTED`。
- **ESLint**：项目无 ESLint 配置/依赖，`npm run lint` 报 `eslint is not recognized`，列为 `NOT TESTED`（非新增缺陷）。
- **真实 NJFU API 调用**：本轮未发起任何真实 Provider 请求，无额外 Token 消耗。
