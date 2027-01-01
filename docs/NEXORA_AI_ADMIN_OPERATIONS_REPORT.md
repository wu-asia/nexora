# Nexora AI 管理与运营完善报告

> 对应分支：`feature/nexora-final-completion`（包含 `feature/ai-chat-ui-ux` 与 `feature/ai-admin-operations-finalization` 的全部成果）
> 本报告仅覆盖本地开发、测试与生产发布准备；未执行任何生产环境变更。

## 1. 范围与架构原则

在既有 AI 管理后台（Phase 2 / 5）之上补齐运营能力，不重复实现既有 Provider、密钥、模型、路由、基础统计与日志功能。严格遵守既定架构决策：

- **AI 管理权限仅 Owner 拥有**：所有 `/api/admin/console/ai/*` 路由继承 `requireAdminSession → requirePasswordCurrent → applyImpersonation → requireImpersonationWritable → requireAdminCsrf`，并再次叠加 `requireOwner` 与对应 `ownerOnly` 权限键。普通 Admin 与 Impersonation 会话一律 403。
- **对话正文默认私密**：统计、日志、额度查询仅读取 `ai_request_logs`、`ai_usage_events`、`ai_user_quota_*` 与配置表；不查询 `ai_messages.content`，不返回邮件、Cookie、Session、CSRF、密钥或内部堆栈。
- **密钥安全**：未读取、输出、复制或修改生产 API Key 与 `AI_KEY_ENCRYPTION_SECRET`；Provider 密钥仅展示服务端不可逆转的 `key_hint`。
- **不以调整伪造消费**：额度调整写入独立的额度覆盖表与追加式调整审计表，绝不写/改 `ai_usage_events`。

## 2. AI Dashboard 改造

### 2.1 总览指标（`GET /api/admin/console/ai/statistics`）

所有指标从真实 SQLite 数据计算，无虚构或静态数字；空数据时前端明确展示空状态。

| 指标 | 定义与数据来源 |
| --- | --- |
| 总请求 / 成功 / 失败 / 超时 / 取消 | `ai_request_logs.status` 分组统计；`failed` 仅表示失败终态，用户主动取消为 `cancelled` |
| 成功率 | `success_count / total_requests * 100`（保留 2 位小数） |
| Prompt / Completion / Total Tokens | `ai_request_logs` 对应列求和，并与 `ai_usage_events` 合计比对给出 `token_basis_consistent` |
| 平均延迟 | `AVG(latency_ms)`，仅统计非 NULL 测量值，四舍五入到整数 |
| P50 / P95 延迟 | SQLite 窗口函数 `ROW_NUMBER() OVER (ORDER BY latency_ms, id)` 与 `COUNT(*) OVER ()` 精确计算，缺失测量值不计入，结果 `p50_latency_ms` / `p95_latency_ms` / `measured_latency_count` |
| 当前 AI 服务状态 | `GET /health`：disabled / degraded / ready，由全局开关、调度有效性与加密密钥配置共同决定 |

时间范围支持 `range=24h|7d|30d|all|custom`，以及 `from`/`to` 自定义（UTC `YYYY-MM-DD` 或 `YYYY-MM-DD HH:MM:SS`）。响应 `period` 明确给出 `from`、`to`、`preset`、`timezone: "UTC"` 与 `basis` 口径说明。**修复**：日期型 `to` 过去被当作 `YYYY-MM-DD` 直接字符串比较，会漏掉当天数据；现补齐为 `YYYY-MM-DD 23:59:59`。

### 2.2 趋势分析

- 新增 `dailyRequestTrend()`：按 `substr(created_at,1,10)` 聚合 `ai_request_logs`，输出每日请求量、成功/失败、超时、取消、SSE 请求数、成功率、平均延迟、Prompt/Completion/Total Tokens，上限 366 天。
- 新增无第三方依赖的 SVG 趋势图 `src/components/admin/ai/AiTrendChart.tsx`，支持请求量 / Token / 成功率 / 平均延迟 / 失败五个维度切换；对空数组、全零、NaN、NULL 延迟做防御，不因单条异常数据崩溃。
- 保留既有 `by_model`、`by_error_category`、`by_day`（Usage Event 账本）明细表。

### 2.3 Provider 健康状态（`GET /api/admin/console/ai/health`）

在原有全局状态基础上新增 `providers[]`，完全由配置与最近 7 个 UTC 日的既有请求日志推导，**不自动发起真实 Provider 请求**，因此查看后台不会产生 Token 费用：

- 配置层：`enabled`、`secret_configured`、`key_hint`、`enabled_models`、`config_complete`、`encryption_configured`。
- 运行层：`requests`、`successes`、`failures`、`success_rate`、`avg_latency_ms`、`last_success_at`、`last_failure_at`、`last_error_category`、`last_error_code`、`persistent_issue`。
- 状态区分：`disabled`（未启用）、`config_incomplete`（密钥/模型/加密缺失）、`insufficient_data`（样本 < 5 或尚无数据）、`healthy`（≥95%）、`degraded`（50%–95%）、`unavailable`（<50%）。
- 明确区分「配置存在」与「API 调用成功」；Owner 主动点击测试按钮仍使用既有 `/providers/:id/test` 与 `/models/:id/test` 低成本 `/models` 探测。

### 2.4 异常与稳定性分析

`anomalyBreakdown()` 基于 `error_category` + `error_code` + `status` 归类为：`provider_timeout`、`network_failure`、`auth_failure`、`rate_limit`、`no_quota`、`user_cancelled`、`sse_interrupt`、`recovery_failure`、`validation`、`internal_error`、`normal_completion`。每项标注 `recoverable` 与 `provider_fault`：

- 用户主动取消（`cancelled`）归入 `user_cancelled`，`provider_fault=false`，不计为 Provider 故障。
- 超时与网络失败 `provider_fault=true`、`recoverable=true`；认证失败 `recoverable=false`；额度不足 `provider_fault=false`。
- 正常完成竞态按 `success` 记录，不统计为错误。

## 3. AI 请求日志（`GET /api/admin/console/ai/logs`）

- 新增筛选：`user_id`、`provider_id`、`streaming`（standard/SSE）、`request_id` 精确搜索、状态、错误分类、时间范围、分页与排序。
- 返回字段白名单 `LOG_FIELDS` 新增 `request_id`，并派生 `user_ref`（`u#<id>` 伪匿名标识）、`request_type`、`error_summary`（仅由安全错误码/分类拼接）。
- 明确不返回对话正文、完整用户信息、API Key、Cookie、Session、CSRF、ciphertext 或内部堆栈；专项测试断言上述字符串不出现在响应体中。

## 4. 用户额度与用量管理

### 4.1 新增接口（全部 Owner 专属）

| 接口 | 权限 | 说明 |
| --- | --- | --- |
| `GET /api/admin/console/ai/users` | `ai.usage.view` | 用户周期用量、累计请求、今日 UTC 用量/额度/剩余、是否自定义覆盖 |
| `GET /api/admin/console/ai/users/:id/quota` | `ai.usage.view` |  allowance、今日用量、累计用量、Usage Events、最近请求日志（无正文）、调整历史 |
| `POST /api/admin/console/ai/users/:id/quota-adjustments` | `ai.settings.manage` | 事务化额度调整，记录 before/after、原因、操作者、幂等键与审计 |

### 4.2 一致性保障

- 实际消费仍由 Gateway 依据 `ai_usage_events`（每个逻辑 `request_id` 唯一一条）计算；`repositories/aiGateway.js` 新增 `effectiveUserDailyQuota()`，Gateway `checkUserQuota()` 实时读取 Owner 设置的覆盖额度，无需重启即生效。
- 调整通过 `applyUserQuotaAdjustment()` 在单个 SQLite 事务内写 `ai_user_quota_overrides` 与追加式 `ai_user_quota_adjustments`，并由 `idempotency_key` 唯一索引防止重复提交；相同键不同参数返回 409。
- 每次成功调整由 `audit(req, "ai_user_quota_adjusted", ...)` 写入既有 `admin_audit_log`，失败写入由 `adminConsole.js` 的 `ai_change_failed` 中间件记录。未修改或删除任何历史审计记录。

## 5. 权限安全设计回归

- `admin_permissions` 中五个 `ai.*` 权限保持 `owner_only = 1` 且不对普通 Admin 授权；新增额度管理复用 `ai.settings.manage` / `ai.usage.view`，未新增可授予普通 Admin 的权限。
- 后端专项测试覆盖匿名 401、普通 Admin 403、Impersonation 403、错误 CSRF 403；前端 `AdminAiAccess` 覆盖导航隐藏、直达 URL 拦截及 `/admin/ai/users` 的 Owner 门禁。
- 前端 API 客户端复用 HttpOnly Cookie + 内存/sessionStorage CSRF + `credentials: "include"` + `cache: "no-store"`。

## 6. API 与数据库变更清单

### 6.1 API 变更（均为增量，向后兼容）

- `GET /statistics`：新增 `period.preset/timezone/basis`、`summary.p50_latency_ms/p95_latency_ms/measured_latency_count/usage_event_tokens/token_basis_consistent`、`trend[]`、`anomalies[]`。
- `GET /logs`：新增 `period` 与请求日志筛选参数、字段 `request_id/user_ref/request_type/error_summary`。
- `GET /health`：新增 `health_basis` 与 `providers[]`。
- 新增 `GET /users`、`GET /users/:id/quota`、`POST /users/:id/quota-adjustments`。

### 6.2 数据库变更：Migration 017（仅本地验证，未执行生产）

文件：`backend/src/database/migrations/017_ai_user_quota_management.sql`；`LATEST_VERSION` 由 16 → 17。

- 新增 `ai_user_quota_overrides`（`user_id` 主键，可选每日 tokens/requests 覆盖，`updated_by_admin_id`）。
- 新增 `ai_user_quota_adjustments`（追加式，`field`、`before_value`、`after_value`、`reason`、`idempotency_key UNIQUE`、`admin_id`）。
- 两个表均通过外键引用 `users(id) ON DELETE CASCADE`；新增 2 个查询索引 + 1 个唯一索引。
- 纯增量、`CREATE TABLE IF NOT EXISTS`、可重复执行、无历史数据修改、无凭据或内容种子数据。

## 7. 验证结果

- 后端专项 `backend/test/ai-phase19-admin-operations.test.js`：7/7 PASS（迁移 v17、权限/CSRF/Impersonation、P50/P95 与趋势、异常分类、日志脱敏、Provider 健康零 API 调用、额度调整幂等与审计、Gateway 真实额度拦截）。
- 后端全量：681/681 PASS；前端全量：195/195 PASS（30 测试文件，含新增 `AiChatStability.test.tsx` 13 项）；`tsc -b --force`：0 error；`vite build`：成功（540.31 kB / gzip 136.07 kB）。
- Owner 权限、对话正文隐私、日志脱敏、Token 账本一致性与额度事务未因 AI Chat 稳定性修复而改变；详见 `docs/NEXORA_AI_CHAT_STABILITY_REPORT.md`。
