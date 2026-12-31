# Nexora AI — Phase 4：用户聊天 API 接口文档

> 状态：**已实现并通过本地验收，未部署生产**。
> 基线：Phase 3（v14）通过验收；本阶段迁移至 **v15**。
> 业务层唯一 AI 出口仍是 `completeChat()`（AI Gateway），本阶段未新增任何直连第三方 AI API 的代码。

## 1. 认证与权限（完整复用现有用户体系）

所有 `/api/ai/*` 路由继承 `backend/src/routes/user.js` 同一套注册用户认证模型，不新建管理员/用户鉴权：

| 顺序 | 中间件 / 检查 | 作用 |
| --- | --- | --- |
| 1 | `requireUserSession` | `nexora_user` Cookie → `findValidSession()`；SQL 内校验未撤销/未过期/`u.status='active'` |
| 2 | `userOriginAllowed` | Origin 白名单（对 **GET 也生效**），无 Origin 的服务端请求放行 |
| 3 | `requireAiChatEligibleUser` | 每次请求读取 `users` 行，显式要求 `status='active'` 且 `email_verified_at` 非空 |
| 4 | `requireUserCsrf` | 所有写操作（POST/DELETE）校验 `X-CSRF-Token` + Origin |
| 5 | `rateLimit`（`ai-chat:<userId>`） | 单用户请求频率限制 |

- Guest / 未登录 → **401**（由 `requireUserSession` 统一返回）。
- 未验证邮箱 / 状态异常 → **403 `ai_chat_not_allowed`**（或会话失效时 401）。
- 前端隐藏按钮**不参与**任何权限判断，服务端逐请求校验。
- 管理员 Cookie（`nexora_admin`）不会被 `nexora_user` 的解析接受；两个 Cookie 罐互不读取。

## 2. 接口清单

统一响应规范：`{ ok: true, ... }`；错误为 `{ ok: false, error: "...", message: "..." }`。

### 2.1 `POST /api/ai/chat`

请求体仅接受两个字段（**严格白名单**，多余字段一律 400 `validation_failed`）：

```json
{ "conversationId": null, "message": "你好，请介绍一下 Nexora" }
```

- `conversationId` 为 `null`/空 → 自动创建 Conversation；否则必须是 `/^cnv_[0-9a-f]{24}$/` 且属于当前用户。
- `message` 去空白后 1 ~ `AI_CHAT_MAX_MESSAGE_CHARS`（默认 4000）字符。
- 明确拒绝 `provider` / `baseUrl` / `apiKey` / `model` / `stream` / `maxTokens` 等字段，客户端无法指定 Provider URL、密钥、绕过管理员路由策略或强制使用未启用模型。

成功响应（普通 HTTP JSON，本版本**不实现 SSE**）：

```json
{
  "ok": true,
  "data": {
    "conversationId": "cnv_...",
    "messageId": "42",
    "content": "你好，我是 Nexora AI 客服。",
    "model": "deepseek-flash"
  }
}
```

错误码：

| 场景 | HTTP | error |
| --- | --- | --- |
| 未登录 / Guest | 401 | `unauthorized` |
| 未验证邮箱 / 状态异常 | 403 | `ai_chat_not_allowed` |
| CSRF / Origin 失败 | 403 | `csrf_failed` |
| 非法字段 / 消息过长 | 400 | `validation_failed` |
| 对话不存在或不属于本人 | 404 | `not_found` |
| 频率限制 | 429 | `rate_limited` |
| 已有请求进行中 | 429 | `ai_chat_concurrent_limit` |
| 单用户当日额度 | 429 | `ai_quota_exceeded`（含 `retryAfterSeconds`） |
| 全局当日额度 | 503 | `ai_global_quota_exceeded` |
| 全局 AI 开关关闭 | 503 | `ai_chat_disabled` |
| Phase 3 统一错误 | 400/429/502/503/504/500 | `AI_INVALID_REQUEST` / `AI_RATE_LIMITED` / `AI_PROVIDER_UNAVAILABLE` / `AI_REQUEST_TIMEOUT` / `AI_INTERNAL_ERROR` … |

对用户**只暴露** `AIError.toPublicJSON()` 的稳定码与安全文案；上游响应体、堆栈、密钥、文件路径不外泄。

### 2.2 对话接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/ai/conversations` | 仅本人对话，按 `updated_at DESC`；`?limit=` 上限 50 |
| GET | `/api/ai/conversations/:id` | 本人对话详情 |
| DELETE | `/api/ai/conversations/:id` | 事务内删除（需要 CSRF） |
| GET | `/api/ai/conversations/:id/messages` | 本人消息，按时间顺序；`?limit=`（默认/上限 100）、`?offset=` |

对话投影只含 `conversationId`（不透明 `cnv_` 句柄）、`title`、`status`、`messageCount`、`totalTokens`、`model`、`lastMessageAt`、`createdAt`、`updatedAt`。消息投影含 `messageId`、`role`、`content`、`status`、`model`、`provider`、Token 统计、`latencyMs`、`errorCode`、时间戳；**不含**密钥、Session、CSRF Token。

所有权全部在 SQL `WHERE user_id = ? AND public_id = ?` 中强制，伪造/猜测/数值型 ID 均返回 404，不泄露他人资源是否存在。

## 3. 多轮上下文策略

`buildContext()` 从**当前用户拥有**的对话读取历史：

1. `ai_messages` 按 `id ASC` 组织为时间顺序；
2. 仅 `status='completed'` 且 `role IN ('user','assistant')`、内容非空的消息可进入上下文（pending/failed 不会被当作成功回复重放）；
3. 历史条数上限 `AI_CHAT_MAX_CONTEXT_MESSAGES`（默认 20），SQL `LIMIT` 先取最近 N 条；
4. 总上下文 Token 上限取管理员设置 `default_context_length`（`ai_settings`，改后无需重启）；估算与 Gateway 一致（约 2 字符/Token）；
5. **预留系统提示词** `AI_CHAT_SYSTEM_PROMPT` 与当前用户消息，并留 16 Token 余量；
6. 超限时从最旧消息开始**明确截断**（保留最近窗口），第一版不做自动摘要；
7. 最终 `messages = [{role:'system'}, ...history, {role:'user', content: 当前消息}]`，Gateway 再次做一致性上下文校验。

## 4. 对话保存与失败一致性

一次对话轮次在同一个流程中完成：

| 阶段 | 用户消息 | AI 回复消息 |
| --- | --- | --- |
| 调用 Gateway 前（事务） | `completed` | `pending`，`content=''` |
| 成功（事务） | — | `completed` + `content` / `model_id` / `provider_id` / `request_log_id` / Token 统计 / `latency_ms` |
| 失败（事务） | 保持 `completed` | `failed` + 空 `content` + `error_code` / `error_category` |

同时更新 `ai_conversations.message_count`、`total_tokens`、`model_id`、`last_message_at`；首轮标题取用户消息首 80 字符。`ai_messages.request_id`（迁移 015 新增）与 Gateway 的 `request_id`/上游 `Idempotency-Key` 对齐，可确定性地定位某次调用。**绝不返回"已完成的空回复"**。

删除对话在**单个事务**中显式删除 `ai_messages` 后删除 `ai_conversations`（`ON DELETE CASCADE` 为第二道防线）；`ai_request_logs` / `ai_usage_events` 的统计行保留，`conversation_id` 由外键置 NULL。删除后旧 ID 再发消息返回 404。

## 5. 调用限额与并发

| 限制 | 来源 | 实现 |
| --- | --- | --- |
| 单用户请求频率 | `AI_CHAT_RATE_LIMIT_PER_USER` / `..._WINDOW_SECONDS` | 现有 `rateLimit` 中间件（SQLite 固定窗口） |
| 单用户日额度 | `ai_settings.daily_requests_per_user` | **原子预留账本** |
| 全局调用开关 | `ai_settings.chat_enabled` | 服务 + Gateway 双重校验 |
| 全局日额度 | `ai_settings.daily_requests_global`（迁移 015 新增，默认 1000） | 原子预留账本 |
| 最大请求长度 | `AI_CHAT_MAX_MESSAGE_CHARS` | 服务层校验 |
| 最大响应 Token | `ai_settings.max_output_tokens` | 传给 Gateway → Adapter 保守参数白名单 |
| 并发请求 | `AI_CHAT_MAX_CONCURRENT_PER_USER`（默认 1） | `ai/chatConcurrency.js` 进程内计数，`finally` 必释放 |

**并发额度原子性**：新增 `ai_chat_quota_reservations` 表，`request_id` 唯一。检查（统计 `status IN ('reserved','committed','failed')` 的当日行数）与预留行 `INSERT` 在**同一个 SQLite 事务**内完成，多个并发请求不可能同时通过同一计数。配合默认每人 1 个在途请求，Token 额度也不会被并发超发。

**失败请求额度规则（显式）**：
- `AI_INVALID_REQUEST` / `AI_QUOTA_EXCEEDED` / `AI_RATE_LIMITED`（客户端/配额/限流侧，未产生有效上游调用）→ 预留置 `released`，**不扣额度**；
- 超时、5xx、认证、内部错误等 Provider 侧失败 → 预留置 `failed`，**占一个请求槽**，因为上游可能已收到请求，且 Phase 3 的 `ai_usage_events` 也会记录一条 `error` 事件；Token 始终按可靠的使用量数据记账。
- 成功 → `committed`。

## 6. 配置

新增环境变量（`backend/.env.example`、`deploy/env.production.example`）：

```
AI_CHAT_RATE_LIMIT_PER_USER=20
AI_CHAT_RATE_LIMIT_WINDOW_SECONDS=60
AI_CHAT_MAX_MESSAGE_CHARS=4000
AI_CHAT_MAX_CONTEXT_MESSAGES=20
AI_CHAT_MAX_CONCURRENT_PER_USER=1
AI_CHAT_CONVERSATION_LIST_LIMIT=50
AI_CHAT_MESSAGE_LIST_LIMIT=100
# AI_CHAT_SYSTEM_PROMPT=...
```

管理员可在不重启后端的情况下通过 Phase 2 `/api/admin/console/ai/settings` 调整 `chat_enabled`、`daily_requests_per_user`、`daily_requests_global`、`default_context_length`、`max_output_tokens`；写操作会主动失效配置缓存。

## 7. 数据库迁移 015（纯新增）

- `ai_conversations.public_id TEXT` + 唯一部分索引，历史行一次性回填 `cnv_` + 24 hex；
- `ai_messages.request_id TEXT` + 索引；
- 新表 `ai_chat_quota_reservations`（唯一 `request_id`、状态机 `reserved/committed/failed/released`）；
- `ai_settings` 新增 `daily_requests_global`（默认 1000）。

不修改旧列、不删除/更新旧行、不预置 Provider/Model/密钥/对话。`LATEST_VERSION = 15`。

## 8. 边界说明

- NJFU AI Hub 真实端点、参数清单与授权凭据仍**未核实**；本阶段未发起任何真实公网 API 调用，测试使用本机 Mock Provider。
- 生产数据库仍为 v11；Phase 1–4 均未部署生产、未提交 Git。部署需单独授权并先备份生产库。
- 第一版仅普通 HTTP JSON，无 SSE/流式；无自动摘要；Anthropic Adapter 仍为接口占位。
