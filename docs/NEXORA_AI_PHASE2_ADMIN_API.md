# Nexora AI — Phase 2 Admin API 接口文档

> 状态：开发完成并通过测试；**未部署生产**。数据库本地迁移至 v13，生产仍为 v11（Phase 1 亦未部署）。

## 1. 路由与鉴权

所有接口统一挂载在 `/api/admin/console/ai`，复用 Admin Console 中间件链，不新建任何独立管理员认证体系：

```
requireAdminSession → requirePasswordCurrent → applyImpersonation
→ requireImpersonationWritable → requireAdminCsrf（所有写请求）
→ requireOwner → requirePermission(<owner-only 能力>)
```

- 未登录管理员：**401** `unauthorized`。
- 普通 Admin（含被授予任意 `ai.*` 权限的普通 Admin）：**403** `forbidden`（`requireOwner` 阻止）。
- CSRF / Origin 错误：**403** `csrf_failed`。
- Impersonation 期间（Owner 模拟普通 Admin）：**403** `forbidden`，包括只读和读写模拟；`requireOwner` 明确拒绝任何模拟上下文。
- 写请求（`POST` / `PUT` / `PATCH` / `DELETE`）必须带 `Content-Type: application/json` 与 `X-CSRF-Token`；无请求体的 `POST .../test` 传 `{}`。
- 权限映射：
  - Provider / Secret / Provider 测试 / Health：`ai.providers.manage`
  - Model / Model 测试：`ai.models.manage`
  - Settings：`ai.settings.manage`
  - Logs：`ai.logs.view`
  - Statistics：`ai.usage.view`
  - 全部 5 项 AI 权限在 `admin_permissions` 中 `owner_only = 1`，不向普通 Admin 发放。

响应字段统一采用 snake_case（与 Phase 1 迁移表结构一致），请求体同时接受 snake_case 与 camelCase。

## 2. 数据库变更（Migration 013，additive only）

`backend/src/database/migrations/013_ai_admin_api.sql`：

- `ai_providers` 新增 `provider_type TEXT NOT NULL DEFAULT 'njfu-ai-hub'`、`enabled INTEGER NOT NULL DEFAULT 0`、`timeout_ms INTEGER NOT NULL DEFAULT 15000 CHECK (1000..120000)`。
- `ai_settings` 新增 `auto_fallback_enabled = true`（boolean）、`default_context_length = 8192`（integer）。
- 不修改/删除旧列、旧行；不预置任何 Provider、Model 或密钥。
- `ai_settings.request_timeout_ms` 为超时权威值；`ai_routing_policies` 的 `default` 行与默认/备用模型、自动故障切换、超时保持同步。

## 3. SSRF 防护（`backend/src/utils/aiUrlGuard.js`）

Owner 也不能提交任意 Base URL：

1. **主机白名单**：`AI_PROVIDER_ALLOWED_HOSTS`（默认 `acm.njfu.edu.cn`）。Phase 2 仅支持 NJFU AI Hub；未来新增 Provider 通过配置加主机并在业务代码 `PROVIDER_TYPES` 扩展，无需另起一套鉴权。
2. **协议与端口**：生产强制 `https:` + 443；仅非生产且显式 `AI_ALLOW_INSECURE_PROVIDER_HTTP=true` 时允许 `http:` 和本地回环测试地址；生产无法启用。
3. **禁止**：URL 凭据、查询串/片段、localhost、`*.localhost`/`*.local`/`*.internal`/`*.arpa`、云元数据主机（如 `metadata.google.internal`）。
4. **IP 分类**：拒绝回环、RFC1918、CGNAT（100.64/10）、链路本地（169.254/16，含 169.254.169.254）、保留/组播地址、非全局 IPv6、IPv4-mapped 私有地址；DNS 返回的**每一个** A/AAAA 记录都必须通过检查。
5. **DNS 固定**：出站请求用自定义 `lookup` 回调锁定已校验 IP，防止检查和连接之间发生 DNS rebinding；TLS 保持 `rejectUnauthorized: true` 与 SNI。
6. **重定向**：最多 2 跳，逐跳重新执行完整校验；跨域重定向剥离 `Authorization`；超出跳数或跳向被禁地址返回 400 `ai_provider_url_blocked`。

## 4. Provider 接口

### `GET /providers`
返回 `{ ok: true, providers: [...] }`。每项字段：
`id, name, display_name, provider_type, base_url, protocol, enabled, status, health_status, timeout_ms, priority, last_checked_at, notes, secret, created_at, updated_at`。
`secret` 仅为 `{ configured, key_hint, secret_version, algorithm, encryption_key_version, activated_at, updated_at }` 或 `null`，**永不包含密文/明文**。

### `POST /providers`
请求体：`name`（slug，小写字母/数字/连字符）、`display_name?`、`provider_type?`（Phase 2 仅 `njfu-ai-hub`）、`protocol`（`openai-compatible` | `anthropic-compatible`）、`base_url`（经 SSRF 校验）、`enabled?`（默认 false）、`timeout_ms?`（1000..120000，默认 15000）、`notes?`。
成功 **201** `{ ok: true, provider }`；重名 409 `provider_exists`；非法 URL 400 `ai_provider_url_blocked`。

### `PUT /providers/:id`
可修改 `display_name, provider_type, protocol, base_url, enabled, timeout_ms, notes`。`enabled` 会同步 `status`（`active`/`inactive`）；`name` 为稳定标识不可修改。成功 200。

### `DELETE /providers/:id`
若 Provider 处于以下任一「正在使用」状态，返回 **409** `provider_in_use`：
- `enabled = 1`；
- 存在 active 加密密钥；
- 存在关联的 `ai_models` 行。

清理依赖后方可删除。成功 200 `{ ok: true, deleted: true }`。

### `POST /providers/:id/test`
请求体 `{}`。要求已配置密钥（否则 409 `missing_credential`）。对 `${base_url}/models` 发起 SSRF 受控探测（OpenAI 用 `Authorization: Bearer`，Anthropic 用 `x-api-key`），更新 `health_status` 与 `last_checked_at`，返回：
`{ ok: true, reachable, http_status, latency_ms, health_status, error_category }`。**响应绝不回显密钥或上游响应体**。

## 5. API Key 接口

### `POST /providers/:id/secret`
请求体 `{ "api_key": "<key>" }`。仅 Owner 可操作。
- 加密依赖 `AI_KEY_ENCRYPTION_SECRET`（缺失/过短/占位符/复用 `IP_SALT`/`FORM_SECRET` 时 500 失败关闭，绝不降级明文）。
- AES-256-GCM、12 字节随机 IV、16 字节 authTag、AAD 绑定算法与密钥版本；轮换时在同一事务内退役旧版本并清空其密文。
- 返回 **200** `{ ok: true, secret: { configured: true, key_hint: "***abcd", secret_version, algorithm, encryption_key_version, activated_at, updated_at } }`，**永不返回明文或密文**。
- 写审计 `ai_provider_secret_updated`，仅记录掩码与版本号。

### `DELETE /providers/:id/secret`
退役 active 密钥并清空密文，返回 `{ ok: true, deleted: true, secret: { configured: false, key_hint: null } }`；写审计 `ai_provider_secret_deleted`。

## 6. Model 接口

### `GET /models`
可选 `?provider_id=`。返回含 `is_default`、`is_fallback` 标记的模型列表。

### `POST /models`
请求体：`provider_id`、`model_id`、`display_name?`、`enabled?`（默认 false）、`supports_streaming?`、`context_window?`、`max_output_tokens?`、`input_price_per_million?`、`output_price_per_million?`、`priority?`、`notes?`。
- 必须关联已存在的 Provider；`njfu-ai-hub` 首期仅允许 `deepseek-flash`、`glm-5.3`。
- 默认 `enabled=false`，不假定模型可用，需通过 `/test` 后再启用。
- 成功 **201**；重复 `(provider_id, model_id)` 409 `model_exists`。

### `PUT /models/:id`
可修改 `display_name, enabled, supports_streaming, context_window, max_output_tokens, prices, priority, notes`；`provider_id` 与 `model_id` 不可变。

### `DELETE /models/:id`
被设为默认/备用模型时返回 409 `model_in_use`；否则 200。

### `POST /models/:id/test`
请求体 `{}`。要求 Provider 已启用且已配置密钥，调用 `${base_url}/models` 校验上游是否通告该 `model_id`（不消耗 token、不发起真实补全），成功后更新 `last_verified_at`。返回 `{ ok: true, reachable, model_available, http_status, latency_ms, last_verified_at, error_category }`。

## 7. 调度设置接口

### `GET /settings`
返回：
```json
{
  "ok": true,
  "settings": {
    "default_model_id": 1,
    "fallback_model_id": 2,
    "auto_fallback_enabled": true,
    "request_timeout_ms": 30000,
    "max_output_tokens": 2048,
    "chat_enabled": false,
    "daily_requests_per_user": 20,
    "daily_tokens_per_user": 200000,
    "default_context_length": 8192
  },
  "resolved": {
    "default_model": null,
    "fallback_model": null,
    "effective_default_model_id": null,
    "effective_fallback_model_id": null,
    "scheduling_enabled": false,
    "used_fallback_as_default": false
  }
}
```

### `PUT /settings`
接受任意子集，范围：
- `default_model_id` / `fallback_model_id`：null 或已存在且**已启用**的模型 ID（所属 Provider 必须启用），两者不能相同。
- `auto_fallback_enabled` / `chat_enabled`：boolean。
- `request_timeout_ms`：1000..120000。
- `max_output_tokens`：1..32768。
- `daily_requests_per_user`：1..10000；`daily_tokens_per_user`：1000..10_000_000。
- `default_context_length`：256..1_000_000。

在单事务内写入 `ai_settings` 并同步 `ai_routing_policies(name='default')`；`default_model_id=null` 时删除默认策略行。所有值实时从数据库读取，**修改无需重启后端**。
`resolveSchedulableRouting()` 是调度资格唯一入口：禁用模型、禁用 Provider 或 `chat_enabled=false` 时，模型不会进入有效调度；开启自动故障切换时若默认模型不可调度，会临时降级到备用模型并标记 `used_fallback_as_default=true`。

## 8. 日志、统计与健康

### `GET /logs`
支持 `page`（默认 1）、`page_size`（1..100，默认 25）、`from`、`to`（`YYYY-MM-DD` 或 `YYYY-MM-DD HH:MM:SS`）、`status`（`success|failed|timeout|cancelled`）、`error_category`、`provider_id`、`model_id`、`sort`、`order`。
返回 `{ ok: true, logs, pagination: { page, pageSize, total, totalPages } }`。日志字段经显式白名单过滤，不含密钥、Session、CSRF Token 或对话正文。

### `GET /statistics`
支持同样的 `from`/`to`/`status`/`error_category`/`provider_id`/`model_id` 过滤。返回：
`summary`（请求数、成功率、按状态计数、平均延迟、token、活跃用户、估算成本）、`inventory`（Provider/模型数量与调度开关）、`by_model`、`by_error_category`、`by_day`。

### `GET /health`
返回 `{ ok: true, status: "ready"|"degraded"|"disabled", encryption_configured, chat_enabled, scheduling_enabled, providers_total, providers_enabled, secrets_configured, models_total, models_enabled, effective_default_model_id, effective_fallback_model_id, request_timeout_ms, default_context_length }`。

## 9. 审计事件

写入 `admin_audit_log`（通过统一 `audit(req, ...)`，Impersonation 场景记录真实 Owner 为 actor）：

| 事件 | 触发 |
| --- | --- |
| `ai_provider_created` | Provider 创建 |
| `ai_provider_updated` | Provider 修改 |
| `ai_provider_deleted` | Provider 删除 |
| `ai_provider_secret_updated` | API Key 创建/轮换（仅掩码与版本） |
| `ai_provider_secret_deleted` | API Key 删除 |
| `ai_model_created` / `ai_model_updated` / `ai_model_deleted` | Model 增改删 |
| `ai_default_model_changed` | 默认模型变化 |
| `ai_fallback_model_changed` | 备用模型变化 |
| `ai_global_enabled` / `ai_global_disabled` | AI 全局启停 |
| `ai_settings_updated` | 其余调度设置变化 |
| `ai_provider_tested` / `ai_model_tested` | 连接测试 |
| `ai_change_failed` | 写请求失败（仅安全错误码） |

审计详情绝不序列化请求体、明文密钥、Session 或 CSRF Token。

## 10. 首期 NJFU AI Hub 初始化流程（Owner）

此前记录的候选端点（**凭据与协议仍待核实，本阶段未发起任何公网真实调用**）：

- OpenAI-compatible：`https://acm.njfu.edu.cn/aihub/api/v1`
- Anthropic-compatible：`https://acm.njfu.edu.cn/aihub/api/anthropic`

建议顺序：
1. `POST /providers` 创建 `njfu-ai-hub`，`enabled: false`。
2. `POST /providers/:id/secret` 写入加密密钥，确认返回 `key_hint`。
3. `POST /providers/:id/test` 验证连通性；按需 `PUT /providers/:id` 设置 `enabled: true`。
4. `POST /models` 分别注册 `deepseek-flash`、`glm-5.3`（`enabled: false`）。
5. `POST /models/:id/test` 确认模型在上游可用后再 `PUT /models/:id` 启用。
6. `PUT /settings` 设置默认/备用模型与全局开关 `chat_enabled: true`。

## 11. 配置项

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `AI_KEY_ENCRYPTION_SECRET` | 空（必填才能写密钥） | 独立 AES-256-GCM 主密钥，≥32 字符，禁止复用 |
| `AI_PROVIDER_ALLOWED_HOSTS` | `acm.njfu.edu.cn` | Provider Base URL 主机白名单 |
| `AI_PROVIDER_HTTP_TIMEOUT_MS` | `10000` | 探测 HTTP 超时上限 |
| `AI_ALLOW_INSECURE_PROVIDER_HTTP` | `false` | 仅非生产可开启；允许 HTTP 与回环用于本地 mock 测试，生产强制 false |
