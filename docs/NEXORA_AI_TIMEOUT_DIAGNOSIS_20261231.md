# Nexora AI — 生产首次 AI 请求失败精准诊断

> 诊断时间：2026-12-31 16:00–16:10 (GMT+8) · 方式：代码链路审查 + 生产库只读 SELECT（无任何写操作）
> 诊断对象：request_id `06e92a79-82be-4d0f-a4e0-9961fe1e7f67`（生产唯一一条 AI 请求记录）

---

## 一、结论（根本原因）

**失败发生在「后端 → NJFU 上游调用」这一层：后端已实际向 NJFU `POST {base_url}/chat/completions` 发出请求，
但 30 秒内未收到任何 HTTP 响应，被 `safeProviderFetch` 的超时定时器中止，归类为 `AI_REQUEST_TIMEOUT`（ambiguous=true）。**

- 不是前端超时（前端 60s > 后端 32s 实际返回 504，前端收到后端响应后才显示错误）。
- 不是 Gateway 逻辑故障（开关/调度/配额/SSRF 校验全部通过，请求成功进入上游调用阶段）。
- 不是 LXI 冷启动（后端进程当时是唤醒状态：请求 15:50:13 进入、15:50:45 即返回，全程响应正常；冷启动只影响入站首请求唤醒，本例后端已醒）。
- `/models` 探测成功（2s）**不能**代表 Completions 快——两者是不同端点、不同负载，本次已按要求严格区分。

## 二、生产库实测证据（只读）

| 记录 | 关键值 |
|---|---|
| `ai_chat_quota_reservations` id=1 | created **07:50:13** → updated **07:50:45**，status=`failed`，release_reason=`AI_REQUEST_TIMEOUT` |
| `ai_messages` id=1 (user) | status=`completed`，07:50:13 |
| `ai_messages` id=2 (assistant) | status=`failed`，error_code=`AI_REQUEST_TIMEOUT`，07:50:13 → 07:50:45（pending 32s） |
| `ai_request_logs` id=1 | status=`timeout`，http_status=`NULL`，latency_ms=`NULL`，attempt=1，created 07:50:45 |
| `ai_usage_events` id=1 | event_type=`error`，tokens 全 0，cost 0，request_log_id=1 |
| 配置 | `request_timeout_ms=30000`，provider `njfu` timeout_ms=30000，Base URL `https://acm.njfu.edu.cn/aihub/api/v1` |

**时间线（GMT+8）**：15:50:13 请求进入后端并预留额度 → ~15:50:14 向 NJFU 发出 `/chat/completions` → 等待 30s 无响应 → 15:50:44 超时中止 → 15:50:45 写入 timeout 日志/置 failed/向前端返回 **HTTP 504 `AI_REQUEST_TIMEOUT`**。**真实耗时约 32 秒**（预留创建→失败更新），并非 0ms。

## 三、请求执行链路与代码位置

```
前端 AiChat.tsx → POST /api/ai/chat（前端超时 60s，src/api/account.ts:23）
→ services/aiChat.js chat()：预留额度(pending) + 写 user/pending assistant 消息   [07:50:13]
→ ai/gateway.js completeChat()：开关/调度/配额检查全部通过
→ ai/routingEngine.js routeCompletion()：单候选 deepseek-flash，attempt 超时 = min(总超时60s, 30000, 30000) = 30s
→ adapters/openaiCompatible.js：POST /chat/completions + Idempotency-Key  ← 请求已发出
→ utils/aiUrlGuard.js requestOnce()：30s setTimeout 触发 → ai_provider_timeout
→ errors.js classifyTransportError()：→ AIRequestTimeout，ambiguous=true，httpStatusFromProvider=null
→ 路由引擎：ambiguous 且已是最后候选 → 不重发（routingEngine.js:157）→ 仅 1 次 attempt
→ aiChat.js catch：assistant 消息置 failed、预留置 failed（不释放）、返回 504   [07:50:45]
```

## 四、为什么 HTTP 是「—」、Duration 是「0 ms」

| 现象 | 原因 | 层级 |
|---|---|---|
| HTTP — | 超时发生在传输层，**没有任何 HTTP 响应可记录**；`http_status` 只在收到上游响应（含错误状态码）时才有值（`errors.js toLogFields` 用 `httpStatusFromProvider`） | 数据缺失合理 |
| Duration 0 ms | ① 错误路径的 attempt 记录**不记录已耗时间**（`routingEngine.js buildAttemptRecord`：`latency_ms: result?.latency_ms ?? null`，仅成功路径有值）；② 前端 Dashboard 把 null 渲染成 `0`（`AdminAiDashboard.tsx:200`：`{log.latency_ms ?? 0} ms`），Logs 页渲染成 `—` | **遥测记录缺陷**（真实 ~32s 可由预留 07:50:13→07:50:45 推得） |

## 五、故障层级判定（按要求的六分法）

- 请求没有发出 → ❌ 排除（attempt=1 且状态 `timeout`，证明 adapter 已执行 upstream 调用）
- 请求已发出但没有响应 → ✅ **本地可确认到此层**（未收到响应、也未收到连接错误——连接拒绝/DNS/TLS 类错误会归类为 `AI_PROVIDER_UNAVAILABLE` 而非 timeout）
- Provider 返回错误 → ❌ 排除（若 NJFU 返回 408/504 等会带 http_status，实测为 NULL）
- 后端处理超时 → ⚠️ 表现为后端 30s 上游超时，但根因在上游无响应
- 前端等待超时 → ❌ 排除（前端 60s 上限未到，收到的是后端 504）
- 请求成功但响应未送达前端 → ❌ 排除（错误码由后端落库并返回）

## 六、Token 处理结果 ✅

- 预留 `reserved` → **`failed`**（保留不释放，因上游可能已收到请求；符合 `RELEASE_ON_ERROR` 白名单设计，timeout 不在其中）。
- 用量账本：1 条 `error` 事件、0 token、0 成本；Dashboard Total tokens=0 一致。
- 配额影响：失败请求仍占 1 次/日额度（`countUserUsageToday` 统计所有 events，含 error）——设计如此，提示用户即可。
- Phase 8A 启动恢复扫描：无 pending 残留（状态已同步收敛），恢复逻辑无需介入。

## 七、Retry 安全性 ✅

- 本次仅 1 次上游 attempt：`ambiguous && 最后候选` → 引擎主动不重发，杜绝盲目重试重复计费。
- 幂等：上游请求携带 `Idempotency-Key: <requestId>`（若 NJFU 支持则上游侧去重）；本地账本 `INSERT OR IGNORE` + request_id 唯一偏索引 → 同一逻辑请求最多计费 1 次。
- 用户点"重试"会生成新 requestId/新预留，与本条 failed 记录互不影响，不存在重复扣费。
- 已知边界（文档既有声明）：对 ambiguous attempt，无法向上游保证零重复计费——这是设计上的诚实限制，非缺陷。

## 八、缺少的证据（不猜测）

1. **NJFU 侧是否收到并处理了该请求**——本地无法判定（ambiguous by design），需 NJFU AI Hub 后台调用日志才能闭环。
2. **NJFU 为何 >30s 无响应**——无其侧数据；可能性包括其推理冷启动/过载，仅是假设。
3. 后端无持久化运行日志（无结构化日志），错误详情 `detail=transport_timeout` 未落库，只能靠代码推演。

## 九、最小修复方案（本轮不执行，仅建议）

| # | 修复 | 改动 | 优先级 |
|---|---|---|---|
| 1 | **调大上游超时**：Owner 控制台把 `request_timeout_ms` 30000 → 60000，同步把环境变量 `AI_GATEWAY_TOTAL_TIMEOUT_MS` 60000 → 90000（覆盖首轮推理冷启动） | 1 项设置 + 1 个环境变量，无代码改动 | 高 |
| 2 | 错误路径补记耗时：`routingEngine.js` attempt 开始时记时间，失败 attempt 写入 `Date.now() - attemptStart` | 约 3 行 | 中 |
| 3 | Dashboard 渲染修正：`AdminAiDashboard.tsx:200` 把 `?? 0` 改为 `?? "—"` | 1 行 | 低 |
| 4 | 失败 assistant 消息回填 `request_log_id`，并可选：AIError `detail` 落入日志便于排障 | 小改动 | 低 |

修复 1 后建议由您以已验证账号重试一次真实对话验证（避免本轮代发请求）。

**诊断结束。本轮未修改任何生产数据、配置或密钥，未发起任何新的真实 API 调用；临时诊断脚本已清理。**
