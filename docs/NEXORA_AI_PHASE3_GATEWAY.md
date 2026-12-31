# Nexora AI — Phase 3 AI Gateway 与 NJFU AI Hub 设计文档

> 状态：开发完成并通过测试；**未部署生产**，未发起任何真实 NJFU API 调用。
> 本地数据库迁移至 v14；生产数据库仍为 v11（Phase 1/2/3 均未部署）。

## 1. 调用链与模块边界

```
User AI API（Phase 4 接入）
   ↓
AI Gateway            backend/src/ai/gateway.js
   ↓
Routing Engine        backend/src/ai/routingEngine.js
   ↓
Provider Manager      backend/src/ai/providerManager.js
   ↓
Adapter               backend/src/ai/adapters/*.js
   ↓
NJFU AI Hub（https://acm.njfu.edu.cn/aihub/api/v1，待核实）
   ↓
统一响应 / 统一错误 / 遥测与用量账本
```

- **唯一入口**：业务层只能调用 `completeChat()`；不得直接引入 Adapter、不得直接发 Provider HTTP 请求、不得解密密钥。
- **Model Manager**（`backend/src/ai/modelManager.js`）：调度资格、主备解析、输入校验与上下文/输出 Token 限制。
- **Snapshot / Cache**（`backend/src/ai/snapshot.js`、`configCache.js`）：Provider、密钥元数据、模型、设置与路由策略的一致快照。
- **数据层**：`backend/src/repositories/aiGateway.js` 写 `ai_request_logs`（每次尝试一行）与 `ai_usage_events`（每个逻辑请求至多一行）。

## 2. Phase 0 NJFU 文档核实状态（重要）

Phase 0 结论：NJFU AI Hub 的公开 API 文档、实际参数支持范围与真实凭据**均待核实**；本阶段未获得授权发起真实 API 调用。此前记录的候选端点为 `https://acm.njfu.edu.cn/aihub/api/v1`（OpenAI-compatible）与 `https://acm.njfu.edu.cn/aihub/api/anthropic`。

因此 **NJFU Adapter 不因路径包含 `/aihub/api/v1` 就假设全部标准 OpenAI 参数可用**：

- 请求体仅由 `AI_OPENAI_ALLOWED_PARAMS` 白名单生成，默认仅 `model,messages,max_tokens`。
- 不发送 `temperature`、`top_p`、`tools`、`response_format`、`stream`、`n`、`stop`、`logprobs` 等未核实参数。
- 输出 Token 字段名由 `AI_OPENAI_MAX_OUTPUT_FIELD`（默认 `max_tokens`，可切 `max_completion_tokens`）控制。
- 收到经授权的文档与凭据后，只需调整白名单/字段名并补充连接测试，无需改动 Gateway 或 Routing Engine。

## 3. Adapter 契约

| 项 | OpenAI-compatible NJFU Adapter | Anthropic-compatible |
| --- | --- | --- |
| 文件 | `adapters/openaiCompatible.js` | `adapters/anthropicCompatible.js` |
| 端点 | `${base_url}/chat/completions` | 预留 `/v1/messages` 接口 |
| 消息 | `system` / `user` / `assistant`，多轮上下文 | 本阶段不实现 |
| 输出限制 | `max_tokens` 或 `max_completion_tokens`（白名单控制） | — |
| 超时 | 由 Routing Engine 统一注入截止时间 | — |
| 请求标识 | `X-Request-Id` + `Idempotency-Key`（值均为 `request_id`） | — |
| Token 解析 | `usage.prompt_tokens/completion_tokens/total_tokens`，兼容 `input_tokens/output_tokens` 与 camelCase；缺失记 0 | — |
| 响应 | `content`、`finish_reason`、`upstream_model`、`usage`、`http_status`、`latency_ms` | — |
| 未实现时 | — | 抛 `AI_INTERNAL_ERROR`（`anthropic_adapter_not_implemented`），不切换协议 |

Adapter 只返回规范化字段，绝不回显上游响应体、请求头或密钥。

## 4. 调度与故障切换

`resolveRouting()` 明确按以下顺序执行：

1. 从快照获取有效 Provider（`enabled=1` 且 `status='active'`）。
2. 获取有效 Model（`enabled=1`）。
3. 检查 Provider 状态与加密密钥是否可解密。
4. 检查模型状态与协议 Adapter。
5. 读取默认模型（`ai_routing_policies.primary_model_id`）。
6. 读取备用模型（`fallback_model_id`），受 `auto_fallback_enabled` 控制。
7. 按 `[默认, 备用]` 顺序执行调用，每步独立超时与熔断检查。
8. 统一处理结果或抛出 `AIError`，落库遥测与账本。

### 切换矩阵

| 场景 | 统一错误 | 可切换 | 说明 |
| --- | --- | --- | --- |
| 网络连接失败 / DNS / TLS / socket 重置 | `AI_PROVIDER_UNAVAILABLE` | 是 | 标记 `ambiguous=true` |
| 请求超时 | `AI_REQUEST_TIMEOUT` | 是 | 标记 `ambiguous=true` |
| Provider 503 / 502 / 504 | `AI_PROVIDER_UNAVAILABLE` / `AI_REQUEST_TIMEOUT` | 是 | 503 为典型可切换 |
| 明确可恢复 429（带 `Retry-After` 或明确 retryable 错误码） | `AI_RATE_LIMITED` | 是 | `retryable=true` |
| 模型暂时不可用（404 model / 503 model/capacity） | `AI_MODEL_UNAVAILABLE` | 是 | 逐候选尝试 |
| 401 / 403 | `AI_PROVIDER_AUTH_ERROR` | **否** | 认证/权限问题 |
| 非可恢复 429 | `AI_RATE_LIMITED` | **否** | 无恢复信号 |
| 400 / 422 / 内容策略拒绝 | `AI_INVALID_REQUEST` | **否** | 参数或策略拒绝 |
| 余额/额度不足（402 或 401/403 含 quota 信号） | `AI_QUOTA_EXCEEDED` | **否** | 用户或上游额度 |
| 意外 500 或其他 5xx | `AI_PROVIDER_UNAVAILABLE` | **否** | 不在切换白名单 |
| 无效 JSON / 响应格式异常 | `AI_INTERNAL_ERROR` | **否** | 上游响应契约异常 |

### 边界与防重复计费

- `AI_GATEWAY_MAX_RETRIES`（默认 1）限制额外尝试次数；`AI_GATEWAY_TOTAL_TIMEOUT_MS`（默认 60000）为总截止时间，并在每次尝试前重算剩余预算。
- 熔断：按 Provider 维护 `closed / open / half_open`，连续失败达 `AI_GATEWAY_CIRCUIT_FAILURE_THRESHOLD`（默认 3）后打开，`AI_GATEWAY_CIRCUIT_COOLDOWN_MS`（默认 30000）后进入半开并执行 `/models` 恢复探测；探测成功关闭熔断，失败重新计时。
- 稳定 `request_id` 贯穿所有重试并作为 `Idempotency-Key` 与 `X-Request-Id` 发送；迁移 014 的唯一部分索引保证 `ai_usage_events` 每个逻辑请求至多一条，本地额度与成本绝不重复计费。
- **对模糊网络错误不作“不会重复计费”的承诺**：超时或连接中断后上游可能已处理请求；Gateway 仅标记 `ambiguous_outcome=true` 并转发幂等键，是否避免上游重复扣费取决于 Provider 是否尊重该键。对最后一个候选的模糊错误不盲目重发同一请求。

## 5. 统一错误类型

全部 8 类定义于 `backend/src/ai/errors.js`：

`AI_PROVIDER_UNAVAILABLE`、`AI_PROVIDER_AUTH_ERROR`、`AI_MODEL_UNAVAILABLE`、`AI_REQUEST_TIMEOUT`、`AI_RATE_LIMITED`、`AI_QUOTA_EXCEEDED`、`AI_INVALID_REQUEST`、`AI_INTERNAL_ERROR`。

每个 `AIError.toPublicJSON()` 仅包含 `code`、`message`（通用安全文案）、`category`、`retryable`、`ambiguous_outcome`；上游堆栈、错误正文、密钥、会话和 CSRF Token 永不外泄，也不进入遥测日志。

## 6. 配置缓存失效

- 快照 TTL 由 `AI_CONFIG_CACHE_TTL_MS`（默认 2000ms）兜底。
- `repositories/aiAdmin.js` 的所有写操作（Provider/Secret/Model/Settings/Policy 与健康状态更新）调用 `invalidateAiConfigCache()`，使 Admin API 修改在**下一次 Gateway 调用立即生效**，无需重启。
- `getGatewayDiagnostics()` 暴露缓存代数、熔断状态与有效调度模型，不包含任何密钥或对话内容。

## 7. 迁移 014（additive only）

`backend/src/database/migrations/014_ai_gateway_ledger.sql`：

- `ai_request_logs` 新增 `request_id TEXT` 与索引（每次尝试可关联同一逻辑请求）。
- `ai_usage_events` 新增 `request_id TEXT`、普通索引与 `UNIQUE ... WHERE request_id IS NOT NULL` 部分索引（防重复计费）。
- 不修改旧列、旧行；不预置 Provider/Model/密钥。

## 8. 配置项

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `AI_CONFIG_CACHE_TTL_MS` | 2000 | 配置快照 TTL（写时主动失效） |
| `AI_GATEWAY_MAX_RETRIES` | 1 | 额外尝试次数上限 |
| `AI_GATEWAY_TOTAL_TIMEOUT_MS` | 60000 | 单次逻辑请求总超时 |
| `AI_GATEWAY_CIRCUIT_FAILURE_THRESHOLD` | 3 | 熔断失败阈值 |
| `AI_GATEWAY_CIRCUIT_COOLDOWN_MS` | 30000 | 熔断冷却时间 |
| `AI_OPENAI_MAX_OUTPUT_FIELD` | `max_tokens` | 输出上限字段名（`max_tokens` / `max_completion_tokens`） |
| `AI_OPENAI_ALLOWED_PARAMS` | `model,messages,max_tokens` | 允许发往上游的参数白名单 |
| `AI_OPENAI_IDEMPOTENCY_HEADER` | `Idempotency-Key` | 幂等键请求头 |

安全边界沿用 Phase 2：主机白名单 `AI_PROVIDER_ALLOWED_HOSTS`、生产强制 HTTPS、DNS 固定防 rebinding、禁止重定向（`maxRedirects: 0` on completion POST）、密钥 AES-256-GCM 加密且仅以 `purpose: "provider-call"` 解密。
