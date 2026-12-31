# Nexora AI — Phase 4：测试报告与修改文件清单

> 结论：**通过（未部署生产）**。
> 执行时间：2026-12-30；本地隔离 SQLite + 本机 Mock Provider，无真实 NJFU API 调用、无真实密钥。

## 1. 全量回归结果

| 项目 | 命令 | 结果 |
| --- | --- | --- |
| 后端全量 | `cd backend && npm test` | **593 / 593 通过**（Phase 3 为 579，本阶段新增 14 项） |
| 前端类型检查 | `npx tsc --noEmit -p tsconfig.app.json` | **0 错误** |
| 前端单测 | `npx vitest run` | **123 / 123 通过**（19 个测试文件） |
| 迁移 015 独立启动验证 | 临时库从零应用 001–015 | `user_version=15`，`inspectSchema().ok=true`，`missing=[]` |

## 2. 新增专项测试

### `backend/test/ai-phase4-chat-api.test.js`（13 项）

启动真实 Express 应用（临时 DB）+ 本机 HTTP Mock Provider + Resend 邮件桩；通过完整注册/验证/登录流程创建真实用户会话。

| # | 用例 | 覆盖要求 | 结果 |
| --- | --- | --- | --- |
| 1 | migration 015 结构与 `ai_settings` 9 行 | 迁移基线 | 通过 |
| 2 | 未登录 / Guest / 伪造管理员 Cookie / 未验证邮箱 / 挂起账号 / 缺 CSRF / 恶意 Origin | 认证矩阵、状态与邮箱验证检查、Origin 校验 | 通过 |
| 3 | 首次聊天自动建会话；两条消息 `completed`；模型/Provider/Token/`request_id` 落库；仅 `model,messages,max_tokens` 出站 | 正常聊天、对话保存、不允许客户端指定 Provider | 通过 |
| 4 | `model` / `provider` / `apiKey` / `baseUrl` / `stream` 额外字段全部 400，且无额度扣减 | 不绕过管理员路由策略 | 通过 |
| 5 | 第二轮上下文为 `system+user+assistant+user`（时间顺序）；列表/详情/消息接口；Token 统计；无密钥/Session/CSRF 泄露 | 多轮对话、对话历史 | 通过 |
| 6 | DELETE 需 CSRF；事务删除后消息清空、旧 ID 404、遥测保留且 `conversation_id` 置 NULL | 删除对话、事务一致性 | 通过 |
| 7 | 用户 B 对用户 A 的 list/detail/messages/delete/chat 全部 404；伪造 `cnv_` 与数值 ID 均 404 | 用户数据隔离、伪造 IDOR | 通过 |
| 8 | 缩小 `default_context_length` 后最旧轮次被丢弃、最新保留；超长消息 400 | 上下文超限、明确截断 | 通过 |
| 9 | `chat_enabled=false` → 503 `ai_chat_disabled`，且不创建预留 | 全局 AI 开关 | 通过 |
| 10 | Mock 超时 → 504 `AI_REQUEST_TIMEOUT`；助手消息 `failed` 且 `content=''`、用户消息仍 `completed`、预留 `failed`；响应无堆栈/密钥 | 请求超时、失败状态一致性 | 通过 |
| 11 | Mock 500 → 502 `AI_PROVIDER_UNAVAILABLE`；安全文案；失败消息落库 | Provider 失败、统一错误 | 通过 |
| 12 | 单用户日额度 2 次后第 3 次 429 `ai_quota_exceeded` 且无额外预留；全局额度置为当前计数后 503 `ai_global_quota_exceeded` | 用户额度超限、全局额度、原子扣减 | 通过 |
| 13 | 两个并发请求 → 一个 200、一个 429 `ai_chat_concurrent_limit`；仅 1 次上游调用、仅 1 条新增预留 | 并发请求、额度不超发 | 通过 |

### `backend/test/ai-phase4-upgrade.test.js`（1 项）

构造 v14 旧库（含已有 user / provider / model / conversation / 2 条消息），启动后升级到 v15：旧行完整保留、`public_id` 合规回填、`ai_messages.request_id` 为 NULL、预留表结构与唯一 `request_id` 生效、`daily_requests_global` 为 1000、`ai_settings` 9 行、`chat_enabled=false`。

## 3. 同步更新的既有测试断言

迁移 015 使 `LATEST_VERSION` 由 14 → 15、`ai_settings` 行数由 8 → 9，因此同步更新了 13 个既有测试中的版本/数量断言（未放宽任何断言，仅跟随基线）：

`admin-lifecycle-upgrade`、`admin-permissions-upgrade`、`admin-phase4-upgrade`、`admin-phase5-upgrade`、`ai-phase1-foundation`、`ai-phase1-upgrade`、`ai-phase2-upgrade`、`ai-phase3-upgrade`、`driver-contract`、`email-domain-allowlist`、`schema-username-unique`、`user-accounts`、`user-migration-upgrade`。

另将 `ai-phase3-upgrade.test.js` 的标题/注释更新为「v13 经 v14/v15 递进升级」，与实际行为一致。

## 4. 修改文件清单

### 新增（9 个）

| 文件 | 说明 |
| --- | --- |
| `backend/src/database/migrations/015_ai_chat_api.sql` | additive 迁移：public_id / request_id / 预留账本 / 全局额度设置 |
| `backend/src/repositories/aiChat.js` | 会话与消息数据层、所有权 SQL、事务删除、原子额度预留 |
| `backend/src/services/aiChat.js` | 上下文构建、消息状态机、限额/并发、Gateway 唯一调用、错误映射 |
| `backend/src/ai/chatConcurrency.js` | 进程内每用户并发槽计数与 `finally` 释放 |
| `backend/src/routes/aiChat.js` | `/api/ai` 五个接口 + 完整用户鉴权中间件链 |
| `backend/test/ai-phase4-chat-api.test.js` | 13 项集成测试 |
| `backend/test/ai-phase4-upgrade.test.js` | v14 → v15 升级测试 |
| `docs/NEXORA_AI_PHASE4_CHAT_API.md` | 接口文档 |
| `docs/NEXORA_AI_PHASE4_TEST_REPORT.md` | 本报告 |

### 修改（12 个 + 13 个测试断言）

| 文件 | 变更 |
| --- | --- |
| `backend/src/app.js` | 引入并挂载 `aiChatRoutes` 于 `/api/ai` |
| `backend/src/config/index.js` | 新增 7 项 `AI_CHAT_*` 配置 |
| `backend/src/database/index.js` | 注册迁移 015，`LATEST_VERSION=15` |
| `backend/src/middleware/userSession.js` | 抽取并导出 `userOriginAllowed()`，供 AI 路由与 CSRF 复用（行为不变） |
| `backend/src/ai/modelManager.js` | `DEFAULT_SETTINGS` 增加 `daily_requests_global: 1000` |
| `backend/.env.example` | Phase 4 配置项与说明 |
| `deploy/env.production.example` | Phase 4 生产配置模板 |
| 13 个既有测试 | 版本 14→15、`ai_settings` 8→9 断言同步 |

> 说明：`backend/src/ai/` 下其余文件（`gateway.js`、`routingEngine.js`、`errors.js` 等）为 Phase 3 已交付、本阶段**未修改**；因目录整体尚未纳入 Git，故在状态中显示为未跟踪目录。

## 5. 未覆盖 / 待后续阶段

- 真实 NJFU AI Hub 连通性（端点、参数、凭据待核实并单独授权）。
- SSE / 流式响应、自动摘要、Anthropic Adapter 实现。
- 生产部署：生产库仍为 v11，Phase 1–4 未部署、未提交 Git；后续部署须单独授权并先备份生产库。
