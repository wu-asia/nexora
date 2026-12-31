# Nexora AI — Phase 3 单元测试与集成测试报告

> 执行日期：2026-12-30；测试环境：本地 Node v22.23.4 / SQLite（better-sqlite3）+ 本机 HTTP Mock Provider。
> **未部署生产**；未使用任何真实 NJFU 凭据，未发起真实外部 API 调用；无真实密钥提交 Git。

## 1. 新增测试文件

| 文件 | 数量 | 覆盖 |
| --- | --- | --- |
| `backend/test/ai-phase3-gateway.test.js` | 16 | Mock Provider 全场景、调度、故障切换、熔断、缓存、配额、防重复计费 |
| `backend/test/ai-phase3-upgrade.test.js` | 1 | v13 → v14 升级与唯一索引 |
| `backend/test/ai-phase3-cache-invalidation.test.js` | 1 | Admin API HTTP 写 → Gateway 缓存即时失效 |

## 2. Mock Provider 验收明细

| 场景 | 结果 | 关键断言 |
| --- | --- | --- |
| 正常响应 | 通过 | 仅发送 `model/messages/max_tokens`，4 条多轮消息，Token 21/9/30，授权头与幂等键正确，1 条日志 + 1 条用量 |
| 超时 | 通过 | 主模型超时 → `AI_REQUEST_TIMEOUT` 且 `ambiguous_outcome=true` → 备用模型成功；仍只记 1 条用量 |
| 401 | 通过 | `AI_PROVIDER_AUTH_ERROR`，**不切换**，仅 1 次尝试；公开错误不含上游正文或密钥 |
| 429（明确可恢复，Retry-After） | 通过 | 主模型 `AI_RATE_LIMITED` → 备用模型成功 |
| 429（无恢复信号） | 通过 | `AI_RATE_LIMITED` 且 `retryable=false`，不切换 |
| 500 | 通过 | `AI_PROVIDER_UNAVAILABLE` 且 `retryable=false`，不在切换白名单，不泄露堆栈 |
| 503 | 通过 | 主模型 `AI_PROVIDER_UNAVAILABLE` → 备用模型成功 |
| 无效 JSON | 通过 | `AI_INTERNAL_ERROR`（`invalid_json`），不切换 |
| 错误响应格式（空 choices / 缺 content） | 通过 | `AI_INTERNAL_ERROR`（`invalid_response_format` / `missing_message_content`），不切换 |
| 默认模型故障 → 备用模型成功 | 通过 | 超时 / 429 / 503 均正确漫游到 `glm-5.3`，标记 `is_fallback=true` |
| 两个模型均失败 | 通过 | 2 条 `ai_request_logs`，1 条 `ai_usage_events`（防重复计费） |
| Provider 被禁用 | 通过 | `AI_MODEL_UNAVAILABLE`，0 次上游调用 |
| Model 被禁用 | 通过 | 单个模型禁用立即从调度剔除；全部禁用则拒绝调度，0 次额外调用 |
| 403 / 额度不足 / 内容策略拒绝 | 通过 | 分别映射 `AI_PROVIDER_AUTH_ERROR` / `AI_QUOTA_EXCEEDED` / `AI_INVALID_REQUEST`，均不切换 |
| 熔断与恢复探测 | 通过 | 达阈值后 `open` 并阻止出站；冷却后半开 `/models` 探测成功恢复 `closed` |
| 用户配额与 Adapter 白名单 | 通过 | `daily_requests_per_user` 触发 `AI_QUOTA_EXCEEDED`；Anthropic 占位返回 `AI_INTERNAL_ERROR` |
| 缓存失效（Admin API） | 通过 | Owner 切换默认模型与关闭 AI 开关后，下一次 `completeChat()` 立即生效 |
| v13 → v14 升级 | 通过 | 旧行保留；`request_id` 唯一部分索引阻止第二次用量写入 |

## 3. 全量回归

- 后端 `npm test`：**579/579 通过**（新增 18 项；同步更新 13 个既有测试中的 v13 → v14 断言）。
- 前端 `npx tsc --noEmit -p tsconfig.app.json`：0 错误；`npx vitest run`：**123/123 通过**。
- 新增模块全部通过 `node --check` 语法校验。

## 4. 边界与未决项

1. NJFU AI Hub 的真实协议、参数支持清单、端点与凭据仍**待核实与授权**；因此 Adapter 保持保守白名单，未做真实 API 连通性测试。
2. 本阶段仅交付 Gateway 服务层，未新增面向普通用户的 HTTP 路由（由 Phase 4 User AI API 接入 `completeChat()`）。
3. 对模糊网络错误不承诺上游不会重复计费；已通过 `Idempotency-Key` + 本地唯一账本降低风险，并在文档中显式披露。
4. 生产数据库仍为 v11，Phase 1/2/3 均未部署、未提交 Git；后续部署需单独授权并先备份生产库。
