# Nexora AI — 第十四节：SSE 流式响应技术可行性分析与实施方案

- 日期：2027-01-01
- 分支：`feature/chat-incremental-ux`（基于 `33092f9`）
- 性质：只读分析 + 本地 Mock 验证；未修改任何业务代码，未调用真实 NJFU API，未触碰生产环境

**证据分级约定**：
- 【代码确认】= 已读当前代码核实
- 【本地验证】= 本次 Mock 测试实测通过
- 【官方文档】= NJFU 官方文档支持
- 【待验证】= 假设，需真实环境/登录文档确认

---

## 1. NJFU SSE 能力证据及未验证事项

### 已确认事实

- 【官方文档+实测】NJFU AIHub 首页（`https://acm.njfu.edu.cn/aihub`）公开可见的只有登录入口与维护者署名；`/aihub/api/docs`、`/aihub/docs` 均为 404——**文档在登录墙后，公开渠道无法获得任何接口说明**。
- 【代码确认】生产实测曾成功：`GET /models` HTTP 200（2026-12-31 15:47）、`POST /chat/completions`（stream=false）HTTP 200 返回标准 OpenAI 非流式响应体（`choices[].message.content` + `usage`，2026-12-31 Phase 14）。平台自我标识为 OpenAI 兼容，但**兼容深度未知**。
- 【代码确认】当前适配器采用保守能力画像：`AI_OPENAI_ALLOWED_PARAMS` 默认白名单仅 `model,messages,max_tokens`——**`stream` 参数当前根本不会发往上游**。开启流式只需在环境变量追加 `stream`（以及可能的 `stream_options`），无需改代码（`buildPayload` 按白名单动态组装）。

### 逐项能力判定

| # | 能力 | 判定 | 依据 |
|---|---|---|---|
| 1 | `stream=true` 被接受 | 【待验证】 | 登录墙后文档不可读；OpenAI 兼容标签不足以证明 |
| 2 | 标准 SSE 格式（`text/event-stream`） | 【待验证】 | 同上 |
| 3 | `data: [DONE]` 终止标记 | 【待验证】 | 同上 |
| 4 | 增量 `delta.content` | 【待验证】 | 同上 |
| 5 | 流式 usage | 【待验证】 | OpenAI 规范中流式默认无 usage，兼容实现差异大 |
| 6 | `stream_options.include_usage` | 【待验证】 | 社区兼容实现支持度最参差的一项 |
| 7 | 流中错误事件格式 | 【待验证】 | 无先例 |
| 8 | 客户端断开后上游连接释放 | 【待验证】 | 需 NJFU 确认或实测观察 |
| 9 | 特殊请求头/超时要求 | 【待验证】 | 无公开资料 |

**结论：NJFU 的 SSE 能力全部待验证。** 确认途径（按成本排序）：① 登录 AIHub 文档页查看 `/chat/completions` 说明（用户可提供截图/内容）；② 获得授权后发一次 `stream=true` 最小真实请求观察响应头与事件流（与 Phase 14 同一授权模式）；③ 联系维护者（Ziyou Xu，ziyouxu@njfu.edu.cn）确认。

### 未验证事项的最坏情形预案

若 NJFU 不支持 SSE：方案自然终止，现有非流式链路不变（回退零成本）。若支持 SSE 但不支持 `include_usage`：账本结算退化为"按 [DONE] 前最后 chunk 的 usage（若有）或 completion_tokens 估算（`content.length` 近似）+ 以非流式探测校准"，需在实施时明确记账口径。

---

## 2. 当前 Nexora AI 请求链路（全部【代码确认】）

```
前端 AiChatPanel（src/components/ai/AiChatPanel.tsx）
  → aiSendMessage（src/api/account.ts，POST /api/ai/chat，60s/120s 超时）
→ 路由 backend/src/routes/aiChat.js（session → Origin → eligibility → CSRF → rateLimit）
→ 服务 backend/src/services/aiChat.js（校验 → reserveQuotaSlot → insertOpeningMessages
   → completeChat → completeAssistantMessage → insertUsageEvent/estimateCostMicros
   → setReservationStatus("committed")）
→ 网关 backend/src/ai/gateway.js completeChat（快照/开关 → routeCompletion → recordGatewayOutcome）
→ 路由引擎 backend/src/ai/routingEngine.js（attempt 循环、重试、ambiguous 不盲发）
→ 适配器 backend/src/ai/adapters/openaiCompatible.js（白名单 payload → callUpstream → JSON.parse 整体响应）
→ providerManager.callUpstream → utils/aiUrlGuard.js safeProviderUrl/requestOnce
   （SSRF 校验、DNS 固定（IPv4 优选）、TLS 验证、30–60s 超时、六阶段计时）
```

对任务第二部分八个问题的直接回答：

1. **请求经过哪些函数**：如上链路；幂等键 `requestId` 在服务层生成并贯穿 reservation/log/attempt/adapter（`Idempotency-Key` 头）。
2. **内容在哪层解析**：`openaiCompatible.complete()` 中 `JSON.parse(response.body)`——**响应在 requestOnce 中被完整缓冲**后才进入解析。
3. **为什么必须等待完整内容**：① `requestOnce` 将响应体累积到 `Buffer.concat` 后一次性返回（流式改造的最大单点）；② adapter 假设整体 JSON；③ 路由引擎/网关以"完整 outcome"为单位结算账本；④ Express 路由以单一 JSON 响应返回；⑤ 前端 `aiSendMessage` 以单一 Promise 解析。
4. **可复用层**：路由（认证/权限/CSRF/限流/eligibility）、服务层 reservation 开启/结算路径、网关开关/配额/快照、路由引擎 attempt 与 ambiguous 语义、SSRF/IPv4/TLS 层、前端面板状态机（Section 12/13 全部增量机制）。
5. **需改造层**：`requestOnce`（新增流式读取模式）、adapter（新增 `streamComplete`）、路由引擎/网关（新增流式 outcome 通道）、服务层（持久化与结算时点前移到流结束）、路由（新增 SSE 端点）、前端（fetch+ReadableStream 消费器替代单次 Promise）。
6. **timing 适配**：SSE 模式下天然获得精确 TTFB（首个 chunk 时刻）；`prepare/persist` 语义不变；`upstream_ms` 变为"流总时长"，另可记录 `first_delta_ms`。现有六阶段结构可保留，字段含义微调。
7. **增量文本传递**：后端以下文 §3 的事件封装转发；前端按 `content_delta` 追加到本地 assistant 消息（Section 13 已证明 append-only 更新无闪烁/无重挂载）。
8. **只持久化一次**：持久化动作只存在于流结束后的单个事务（`completeAssistantMessage`），消费端/网关均不落库；以 `requestId` 唯一性兜底（§6）。
9. **只结算一次**：usage 事件与 reservation 结算由服务层流结束回调单点执行，`request_log` 的 `request_id` 唯一索引 + `Idempotency-Key` 上游幂等双保险。

---

## 3. SSE 推荐架构

```
浏览器 AiChatPanel → 前端流式消费器（fetch+ReadableStream）
  → POST /api/ai/chat/stream（新增端点）
  → AiChat Service（reservation/消息开启与现状一致）
  → Gateway/RouteEngine（流式通道）
  → OpenAI Adapter streamComplete（stream=true）
  → aiUrlGuard.requestOnceStream（逐块读取）
  → NJFU AIHub（SSE）
```

推荐**新增独立流式端点**而非改造现有端点（§9），上游格式（OpenAI SSE）与对前端的封装格式（自定义事件）解耦。

### 3.1 SSE 事件格式（Nexora → 前端）

| 事件 | data 结构 | 作用 |
|---|---|---|
| `message_start` | `{request_id, message_id, conversation_id, model}` | 确认会话/消息锚点，前端把乐观占位升级为服务端消息（含真实 messageId 作为 key） |
| `content_delta` | `{text}` | 一次增量文本（一上游 chunk 或合并后的批次）；前端 append |
| `usage` | `{prompt_tokens, completion_tokens, total_tokens, ...}` | 最终用量（流结束时发，前端仅展示） |
| `message_complete` | `{finish_reason, timing:{prepare_ms,connect_ms,ttfb_ms,first_delta_ms,upstream_ms,persist_ms,total_ms}, request_log_id}` | 流正常结束；前端固化气泡状态 |
| `error` | `{code, message, retryable, ambiguous, detail}` | 任意阶段失败；前端渲染失败态并按 `retryable/ambiguous` 决定 UI |

传输层即标准 SSE（`text/event-stream`，事件间空行分隔），前端无需解析 OpenAI chunk 格式——后端完成格式归一。

### 3.2 前端消费方案比较

| 维度 | 原生 `EventSource` | `fetch` + `ReadableStream` |
|---|---|---|
| 请求方法 | 仅 GET | 任意（**POST 可用**） |
| 请求体 | 不支持 | JSON body 完整支持 |
| 自定义 Header | 仅限 cookie 之外的少数场景（无法带 `X-CSRF-Token`） | 完整支持（CSRF 头必须） |
| 自动重连 | 内置（**会自动重发 POST 语义的请求→重复扣费风险**） | 无自动重连（可控） |
| 断线检测 | 有限 | AbortController + 流错误可精确分类 |
| 与现有认证 | CSRF 头无法携带，Cookie 可带但 CSRF 写保护会拒 | 现有 session+CSRF 原样复用 |

**结论【代码确认+方案论证】：必须采用 `fetch` + `ReadableStream`。** 决定性理由：请求是 POST + JSON body + CSRF 头；`EventSource` 三者皆不可用，且其自动重连会重复触发上游请求，与幂等安全直接冲突。

前端处理要点（全部建立在 Section 12/13 已验证机制上）：

- `content_delta` 到达→`setMessages(prev => 更新指定 messageId 的 content)`；`MessageBubble` 已 memo 化、key 稳定，仅目标气泡重渲染，列表不重建。
- Markdown 增量显示：直接将累积内容喂给 SafeMarkdown（白名单渲染器对不完整 markdown 天然容错——未闭合的 `**` 渲染为字面文本，流结束后自愈）。【本地验证：跨块 markdown 拼接无损（测试 03）】
- 请求取消：`AbortController`，用户点停止/关面板时 abort；断开提示+保留已收到的部分内容（以 `message_complete` 缺失区分"未完成"状态）。
- 重连/恢复：**不做自动静默重连**。断线后若 `message_complete` 未到，状态标记 ambiguous——用户手动 Retry 时前端携带同一 `requestId` 请求查询/续传（见 §6）。

### 3.3 后端流式转发方案

逐项回答任务第三部分要求：

- **逐段读取上游**：`requestOnceStream` 对 `res` 的 `data` 事件逐块交给 SSE 解析器；不再累积整个响应。【本地验证：测试 14 证明 Node 可持续 flush、客户端在处理结束前就收到首块】
- **解析不完整数据块**：解析器以空行（`\n\n`/`\r\n\r\n`）为事件边界，尾部不完整块缓冲至下一块或流结束。【本地验证：测试 11】
- **UTF-8 多字节跨块**：`TextDecoder(stream:true)` 保持跨块的多字节序列 pending，不产生 U+FFFD。【本地验证：测试 02（"世"字三字节跨两次 write 完整还原）】
- **转发 SSE**：解析出的 delta 重新封装为 §3.1 事件写入 Express 响应：`res.write(\`event: content_delta\ndata: ${JSON.stringify(...)}\n\n\`)`。
- **响应头**：`Content-Type: text/event-stream`、`Cache-Control: no-cache, no-transform`、`Connection: keep-alive`、`X-Accel-Buffering: no`。【本地验证：测试 05 证明 content-type 校验是消费端第一道防线】【待验证：LXI 反代是否缓冲（§7）——头部不能保证穿透代理缓冲】
- **客户端断开**：`req.on("close")` 触发 → abort 上游 AbortController → 上游 socket 释放。【本地验证：测试 07 服务端确实观察到客户端 close】
- **上游异常**：HTTP 非 2xx（沿用 `classifyUpstreamResponse`）、流中 `error` 事件（【本地验证：测试 06】）、premature close（【本地验证：测试 08，归为 ambiguous】）三类分别映射。
- **避免响应缓冲**：Node 侧 `flushHeaders()` + 每块 `res.write()` 即时 flush（Node 默认无缓冲）【本地验证】； Express 无干预；**反代缓冲是唯一未验证环节**（X-Accel-Buffering 对 Plesk/nginx 通常有效，但【待验证】）。
- **超时协调**：空闲超时（如 20s 无 chunk → abort，归 AI_REQUEST_TIMEOUT-ambiguous）+ 总超时（复用 90s Gateway）；与前端 `AbortSignal.timeout(120000)` 的关系：前端超时 > 后端总超时，保证后端 error 事件可达。

---

## 4. 账本、幂等和消息持久化设计（核心安全设计）

**不变式**：reservation/usage/request log 的写入仍只在服务层的两个明确时点——开始（`reserveQuotaSlot`）与终态（流结束回调，单点事务）。流式只改变"结果送达前端的方式"，不改变记账语义。

### 五阶段状态模型（断线归因的基础）

| 阶段 | 服务端已知 | 断线时的处理 |
|---|---|---|
| S0 未向上游发送 | attempt=0 | 安全失败：reservation→released，无账本事件，允许干净重试 |
| S1 已发送未收到内容 | attempt≥1，0 delta | **ambiguous**：reservation 保持 pending（Phase 8A 恢复扫描按超时收编为 failed），不自动重试 |
| S2 已收到部分内容 | 部分 delta | **ambiguous**：部分内容按 §6 第 8 项处理 |
| S3 已完整生成未持久化 | finish_reason 已收，[DONE] 已收 | 进程存活则立即持久化；进程死亡同 S2/S1 由恢复扫描收编 |
| S4 已完成持久化 | 消息+账本+committed | 一切终态，客户端查询即得 |

### 十种场景逐项设计

| # | 场景 | reservation | usage/request log | assistant 消息 | 重试策略 |
|---|---|---|---|---|---|
| 1 | 正常完成 | →committed | 正常记录（usage 事件 1 条） | 完整保存 | — |
| 2 | 上游中途报错（流中 error） | →failed（明确，非 ambiguous） | error 事件入 log | 不保存（或空 failed 占位） | 允许手动 Retry（新 requestId） |
| 3 | 浏览器主动取消 | →released（明确：用户取消=未消费） | log 标记 client_cancelled；无 usage（若上游未计费）| 不保存；已收 delta 仅前端展示后丢弃 | 允许干净重试 |
| 4 | 关闭聊天面板 | **不受影响**：面板关闭不卸载（Section 13），流继续；真正离开页面才断开→同 #3 | 同 #3 | 同 #3 | 同 #3 |
| 5 | 切换会话 | 不受影响（Section 13 sameView 机制，流绑定发起会话） | 正常 | 正常 | — |
| 6 | 网络断开（客户端视角） | 服务端可能仍在生成 → 保持 pending，不立即判定 | 由服务端实际结果决定 | 按 S1–S3 实际阶段 | 前端展示 ambiguous 提示；Retry 走 #10 的查询路径 |
| 7 | 上游超时（空闲/总超时） | →failed（timeout，ambiguous=true 语义保留） | 超时 attempt 记录真实耗时（Phase 11 机制） | 不保存 | 不自动重试（ambiguous），手动 Retry |
| 8 | SSE 断开但上游可能仍在处理 | **保持 pending**——严禁当作干净失败 | 等待终态或恢复扫描 | 若已收部分内容：**保存为 completed（含部分文本）+ 标记 truncated**；若零内容按 #7 | 前端 Retry 前先以原 requestId 查询 `/chat/status`（新增轻量查询端点）——S4 直接取回结果，S1–S3 才真正重发 |
| 9 | 生成期间进程重启 | pending 残留 → Phase 8A 启动恢复扫描收编（超时→failed、reserved→released/failed/committed 按账本证据）【代码确认：机制已存在且已实测】 | 已收到的 usage 事件按账本去重 | 持久化前死亡则无消息；恢复扫描不重建消息 | 重启后前端请求状态查询返回 failed→用户手动重试 |
| 10 | 客户端重复提交同一请求 | 同一 requestId：reservation 唯一（request_id 唯一性【代码确认】）；服务层先查已存在 reservation/已完成消息 | usage 只结算一次（唯一偏索引【代码确认】） | 幂等：已存在则返回既有消息（重放 SSE 缓存或直接回完整内容） | 无重复扣费；无两条 assistant 消息 |

### 防重复扣费/防双消息的三重保险

1. **上游**：`Idempotency-Key: requestId`（【代码确认】现状已携带；上游若支持则拒绝同键二次执行——支持度【待验证】）。
2. **本地账本**：`ai_request_logs.request_id` 唯一 + usage 事件以 request_id 去重（【代码确认】现状）。
3. **消息层**：`insertOpeningMessages`/`completeAssistantMessage` 均以 requestId 关联（`ai_messages.request_id`【代码确认：v15 迁移引入】），完成状态守卫 `WHERE status='pending'`，二次完成不可能产生第二条。

### Idempotency-Key 保持唯一

`requestId` 在服务层每次"逻辑请求"生成一次；流式端点与非流式端点共用生成与传递逻辑；Retry 分两种：干净失败（S0/取消）→ 新 requestId 新请求；ambiguous（S1–S3）→ **同一 requestId 查询/续传**，不重发。

### 是否允许自动重试

不自动。与现状一致：非最后候选的上游失败可由路由引擎按既定 retry 逻辑处理（【代码确认】），ambiguous 一律不盲发。

---

## 5. LXI 运行环境风险

| # | 问题 | 判定 | 说明 |
|---|---|---|---|
| 1 | 长时间 HTTP 响应 | 部分【代码确认】 | 生产实测 32s 与 18.5s 请求完整穿透反代；90s 区间【待验证】（Phase 11 起遗留） |
| 2 | 反代是否缓冲 SSE | 【待验证】**首要风险** | Plesk/nginx 默认 `proxy_buffering on` 可能积压事件导致"伪流式"（全部缓冲后一次送达）。`X-Accel-Buffering: no` 是标准解法且容器内不可见 nginx 配置无法确认。**验证方法**：部署后用 curl -N 观察到达节奏即可判定；若被缓冲，SSE 退化为一次性到达（不丢数据但失去流式体验） |
| 3 | 固定响应超时 | 【待验证】 | 未见 32s/18.5s 被截断的证据；>90s 场景未实测 |
| 4 | Node 能否持续 flush | 【本地验证】测试 14 | Node http 层无缓冲、每块即时送达；与 LXI 无关 |
| 5 | 客户端断开释放资源 | 【本地验证】测试 07 + 【代码确认】Phase 12 AbortSignal 语义 | `req close` → abort 上游 → socket 释放；node:sqlite 短事务不悬挂 |
| 6 | 休眠中断生成 | 【代码确认+实测】 | LXI Free 闲置休眠会杀死进程 → 场景 #9，Phase 8A 恢复扫描已兜底；SSE 连接同样会被休眠掐断，用户视角=断线（场景 #6） |
| 7 | 90s Gateway 与前端超时协调 | 【代码确认】 | 现状：Provider 60s < Gateway 90s < 前端 120s，结构可整体沿用；SSE 增加"空闲超时"维度（建议 20–30s），三者仍保持单调 |

**总体判断**：LXI Free 上的 SSE 最大风险不是被禁止，而是**被反代缓冲成"伪流式"**与**休眠掐断长连接**。两者都不造成数据损坏或重复扣费（§6 设计兜底），只影响体验。无证据表明需要升级套餐。

---

## 6. Mock 测试结果（14/14 全部通过，`backend/test/ai-sse-mock.test.js`）

参考实现（解析器+消费者）完全内嵌于测试文件，业务代码零改动。

| # | 场景 | 结果 |
|---|---|---|
| 01 | 正常增量输出拼接 | ✅ |
| 02 | 中文 UTF-8 多字节跨块（"世"三字节跨两次 write） | ✅ 无乱码 |
| 03 | Markdown 跨块拼接（`**`、反引号切分） | ✅ 无损 |
| 04 | 空内容流 | ✅ |
| 05 | [DONE] 正常终止 + 非 event-stream content-type 拒绝 | ✅ |
| 06 | 流中 error 事件 → upstream_error | ✅ |
| 07 | 客户端取消 → 服务端观察到 close | ✅ |
| 08 | 服务端中途断开 → premature_close（ambiguous） | ✅ |
| 09 | 空闲超时 abort | ✅ |
| 10 | usage 在 choices 空数组 chunk 到达、不误拼内容 | ✅ |
| 11 | 不完整 SSE 块缓冲与补齐 | ✅ |
| 12 | 重复事件/重复 [DONE] 不崩溃不重复终止 | ✅ |
| 13 | 前端镜像 reducer：渲染粒度=事件数（远小于字符数） | ✅ |
| 14 | Node 持续 flush：首块先于处理结束到达 | ✅ |

运行后端全套：**654/654 通过**（640 既有 + 14 新增）。前端/TS/构建未受影响（业务代码零改动）。

---

## 7. 需要修改的文件清单（实施阶段，非本次）

| 层 | 文件 | 改动 |
|---|---|---|
| 传输 | `backend/src/utils/aiUrlGuard.js` | 新增 `requestOnceStream`（流式读取模式；复用 SSRF/IPv4/TLS/计时） |
| 适配器 | `backend/src/ai/adapters/openaiCompatible.js` | 新增 `streamComplete()`（buildPayload 加 stream 参数、SSE 解析、delta/usage/finish 回调） |
| 路由引擎 | `backend/src/ai/routingEngine.js` | 流式 outcome 通道（attempt 语义复用，ambiguous 处理沿用） |
| 网关 | `backend/src/ai/gateway.js` | 新增 `completeChatStream()`（开关/配额/快照复用） |
| 服务 | `backend/src/services/aiChat.js` | `chatStream()`：开启逻辑复用；终态单点事务（消息+usage+committed）；取消/断开回调 |
| 路由 | `backend/src/routes/aiChat.js` | 新增 `POST /api/ai/chat/stream`（SSE 响应）+ `GET /api/ai/chat/status/:requestId`（断线恢复查询） |
| 配置 | `backend/src/config/index.js` + `.env.example` | 新增空闲超时等；上游白名单经环境变量追加 `stream`（+`stream_options`，视验证结果） |
| 前端 | `src/api/account.ts` | `aiChatStream()`（fetch+ReadableStream 消费器，AbortController） |
| 前端 | `src/components/ai/AiChatPanel.tsx` | 思考态→流式渲染；message_start 锚定；取消按钮；断线/ambiguous UI |
| 测试 | 上述各层对应测试 + 前端组件流式测试 | Mock 上游沿用本报告参考实现 |

**是否需要数据库 Migration：不需要。** 现有 `ai_messages`（request_id、status、error 字段）与账本结构足以承载全部设计；"部分内容保存为 truncated"用现有 status/error_code 字段表达（如 `error_code='AI_STREAM_TRUNCATED'`，为字符串字段无需 schema 变更）。

**是否调整幂等机制：不需要调整，只扩展。** reservation/request log/usage 的唯一性与状态机原样复用；新增的仅是"以同一 requestId 查询状态"的只读端点。

## 8. 实施顺序与回滚方案

**实施顺序（每步可独立验收）**：
1. 确认 NJFU SSE 能力（登录文档 → 授权一次 stream=true 实测）
2. 后端：requestOnceStream + adapter streamComplete + 单测（Mock 上游）
3. 后端：gateway/service/routes 流式端点 + 账本终态事务 + 恢复场景单测
4. LXI 反代缓冲实测（部署到测试路径或直接小流量验证 curl -N）
5. 前端消费器 + 面板接入 + 组件测试
6. 端到端验收（含断线/取消/重启恢复）

**兼容与回滚**：
- 非流式 `POST /api/ai/chat` 原样保留——旧前端、API 调用方、回退路径三者共用。
- 前端按能力探测：流式端点失败/不支持 → 自动回退非流式（一次代码路径判断，无重复请求——回退请求用**新 requestId**，仅当原请求处于 S0 干净失败时）。
- 生产灰度：先内部账号验证 → 全量。
- 回滚：配置开关（如 `AI_CHAT_STREAM_ENABLED=false`）或直接回退前端探测逻辑；后端流式端点独立存在，关闭后系统回到纯非流式；无 schema 回滚负担。

## 9. 最终建议：是否进入实际开发

**有条件建议进入——条件先行**：

1. **值得实现**：瓶颈在 NJFU 推理段（生产实测 18.5s），SSE 将首字等待从"整段 18.5s"压缩到"首 delta 到达时刻"（数秒级），体验收益实质；全部安全设计已论证且与现有架构零冲突；技术可行性已由 14 项本地 Mock 全部验证。
2. **前置条件**（未满足则不启动）：
   - NJFU `stream=true` 能力确认（文档或授权实测）——**当前全部待验证，这是唯一硬阻塞项**；
   - LXI 反代缓冲实测（若被缓冲则收益大打折扣，需先确认）。
3. **建议排期**：待上述两项确认后，按 §7 清单与 §8 顺序实施；工作量集中在后端转发链与前端消费器，账本/幂等层几乎零改动。

## 10. 剩余风险汇总

| 风险 | 等级 | 缓解 |
|---|---|---|
| NJFU 不支持 stream | 阻塞级 | 前置确认；不支持则维持现状（零损失） |
| 反代缓冲 → 伪流式 | 高 | 部署后实测；被缓冲则无体验收益但无数据风险 |
| 流式 usage 缺失（无 include_usage） | 中 | 退化记账口径需实施时确认；或流结束以非流式校准 |
| 休眠掐断长连接 | 中 | 恢复扫描兜底；用户视角为断线提示+可恢复 |
| 客户端断开≠上游失败 的误判 | 低 | 五阶段模型 + requestId 状态查询端点 + 恢复扫描三重设计（§6/§4） |

---

**边界确认**：本阶段仅新增独立测试文件（`backend/test/ai-sse-mock.test.js`，参考实现内嵌）与本报告；业务代码、生产环境、真实 API、master、CF Pages 全部未触碰。
