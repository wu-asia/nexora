# Nexora AI — 第十五节：NJFU OpenAI Chat Completions SSE 能力验证准备

- 日期：2027-01-01
- 分支：`feature/chat-incremental-ux`
- 性质：只读代码检查 + 公开资料调查 + 本地测试方案设计；**未发起任何真实 NJFU 请求，未修改业务代码，未触碰生产环境**
- 前置文档：`docs/NEXORA_AI_SSE_FEASIBILITY_REPORT.md`（第十四节）

**证据分级约定**：
- 【代码确认】= 已读当前代码核实（本次逐行复核）
- 【实测】= 生产环境已发生过的真实请求结果（Phase 14 等）
- 【官方明确】= NJFU 官方文档明确说明（**当前为 0 项**）
- 【协议推断】= 仅依据 OpenAI 通用规范推断，不等于 NJFU 已实现
- 【待验证】= 需真实请求确认

---

## 0. 最重要的结论：前报告一处说法经复核不成立

第十四节报告 §1 曾写："开启流式只需在环境变量追加 `stream`（以及可能的 `stream_options`），无需改代码（`buildPayload` 按白名单动态组装）。"

**本次逐行复核 `backend/src/ai/adapters/openaiCompatible.js` 后确认该说法错误。**

`buildPayload`（openaiCompatible.js L59–78）的实际逻辑：

```js
buildPayload({ model, messages, maxOutputTokens }) {
  const allowed = new Set(config.aiOpenAiAllowedParams);
  const payload = {};
  if (allowed.has("model")) payload.model = model.model_id;
  if (allowed.has("messages")) { ... payload.messages = ... }
  if (maxOutputTokens != null && allowed.has(config.aiOpenAiMaxOutputField)) {
    payload[config.aiOpenAiMaxOutputField] = maxOutputTokens;
  }
  ...
}
```

关键事实：

1. **白名单（`AI_OPENAI_ALLOWED_PARAMS`）只对"已有显式赋值分支的参数"起开关作用**——即 `model`、`messages`、`max_tokens`（由 `AI_OPENAI_MAX_OUTPUT_FIELD` 决定字段名）三项。
2. **代码中不存在 `payload.stream = ...` 的任何赋值分支**。无论 `AI_OPENAI_ALLOWED_PARAMS` 写入什么值，`buildPayload` 都不可能发出 `stream` 字段。环境变量无法绕过代码限制。
3. 同理，`stream_options`、`temperature` 等任何其他 OpenAI 参数均无代码路径。

**修正后的结论：开启 SSE 必须修改代码**——至少需要：adapter 新增 `streamComplete()`（含 `stream:true` 组装与 SSE 解析）、`aiUrlGuard.requestOnce` 新增流式读取模式（当前 L290–300 将响应体 `Buffer.concat` 全量缓冲后一次性返回，与流式语义直接冲突）。这与第十四节 §7 文件清单一致，但"仅改环境变量"的捷径**不存在**，予以撤销。

另有一处实现时需注意的细节：adapter 当前硬编码 `Accept: "application/json"`（openaiCompatible.js L85），且 `aiUrlGuard.js` L361 有默认 `Accept: application/json`——流式请求应改为 `text/event-stream`（或两者并列），否则部分网关会据此协商返回非流式响应。

---

## 1. 当前代码链路（全部【代码确认】，本次复核）

```
前端 AiChatPanel → aiSendMessage（POST /api/ai/chat，单次 JSON 响应）
→ routes/aiChat.js（session/Origin/CSRF/限流）
→ services/aiChat.js（reservation → completeChat → 终态单点事务）
→ ai/gateway.js completeChat（快照/开关/配额 → recordGatewayOutcome）
→ ai/routingEngine.js（attempt 循环、ambiguous 不盲发）
→ ai/adapters/openaiCompatible.js complete()
   ├─ buildPayload：白名单三参数（model/messages/max_tokens），无 stream 路径
   ├─ headers：Content-Type: application/json + Accept: application/json
   │           + X-Request-Id + Idempotency-Key（config.aiOpenAiIdempotencyHeader）
   └─ JSON.parse(整份响应体)
→ ai/providerManager.js callUpstream
   └─ timeoutMs = min(adapter timeout, aiGatewayTotalTimeoutMs=90000)；maxRedirects: 0
→ utils/aiUrlGuard.js safeProviderFetch/requestOnce
   ├─ SSRF 主机白名单 + DNS 固定（IPv4 优选）+ TLS 验证 + 禁止重定向
   └─ res.on("data") 累积 → Buffer.concat → 全量 body 一次性返回   ← 流式最大单点
```

对第七项任务问题"现有 Gateway/Adapter/URL Guard 能否承载 SSE"的直接回答：

| 层 | 现状 | SSE 承载力 |
|---|---|---|
| URL Guard | 全量缓冲响应体；AbortSignal/IPv4/TLS/计时已具备 | **不能直接承载**；需新增流式读取模式，安全层可完整复用 |
| Adapter | 白名单无 stream 路径；假设整体 JSON | **不能直接承载**；需新增 `streamComplete()` |
| Routing Engine | 以"完整 outcome"为单位结算 | 可复用 attempt/ambiguous 语义，需加流式 outcome 通道 |
| Gateway | 开关/配额/快照/熔断以终态结果工作 | 可复用，需加流式通道 |
| Service/Routes | 单次 JSON 响应、终态事务 | 可复用记账/幂等，需新增 SSE 端点 |
| 前端 | 单次 Promise | 已有 Mock 验证的 fetch+ReadableStream 方案 |

即：**SSE 不是配置问题，是明确的代码改造**；改造范围与第十四节 §7 清单一致，账本/幂等/安全层几乎零改动。

---

## 2. NJFU 官方证据及证据缺口

### 证据现状（本次重新检索确认）

| 等级 | 内容 |
|---|---|
| 【官方明确】 | **无。** 公开渠道检索（通用搜索 + 公众号）未获得任何 NJFU AIHub 接口文档；第十四节已实测 `/aihub/api/docs`、`/aihub/docs` 均 404，首页仅登录入口与维护者署名（Ziyou Xu, ziyouxu@njfu.edu.cn）。文档在登录墙后。 |
| 【实测】 | ① `GET /aihub/api/v1/models` HTTP 200（2026-12-31）；② `POST /chat/completions` 非流式（stream=false/缺省）HTTP 200，返回标准 OpenAI 非流式结构 `choices[].message.content` + `usage`（Phase 14，"请只回复：OK"）。 |
| 【协议推断】 | 平台自标 OpenAI 兼容 + 非流式结构合规 → 推断其可能实现了标准流式分片。**仅推断，无任何 NJFU 特有证据。** |
| 【排除项】 | NJFU Anthropic 兼容接口（`/aihub/api/anthropic`，CC Switch 使用）的任何成功记录**均不构成** OpenAI `/chat/completions` SSE 支持的证据——两者是独立实现。 |

### 逐项能力判定（与任务第二部分 7 项对应）

| # | 能力 | 判定 | 依据 |
|---|---|---|---|
| 1 | `stream:true` 被接受 | 【待验证】 | 无官方文档；兼容标签不足以证明 |
| 2 | 返回 `text/event-stream` | 【待验证】 | 同上 |
| 3 | `choices[].delta.content` 增量 | 【待验证】 | 同上（最核心一项） |
| 4 | `data: [DONE]` 结束 | 【待验证】 | 同上 |
| 5 | `stream_options.include_usage` | 【待验证】 | OpenAI 兼容实现中支持度差异最大的一项；**首次测试不发送此参数**（见 §4 变量隔离说明） |
| 6 | 客户端断开后上游正确释放 | 【待验证】且**客户端单侧不可完全观测**（见 §5 测试 B 限制说明） |
| 7 | 现有代码承载 SSE | 【代码确认】不能直接承载，需 §1 所列改造 | 已逐行复核 |

### 证据缺口填补途径（按成本排序）

1. 用户登录 AIHub 文档页查看 `/chat/completions` 流式说明（零额度，最优先）；
2. 授权一次最小真实 `stream=true` 请求（本报告 §5 设计，额度消耗可忽略）；
3. 联系维护者确认（周期不可控）。

---

## 3. `stream` 参数白名单检查结果（任务第三部分重点）

| 检查项 | 结果 |
|---|---|
| `AI_OPENAI_ALLOWED_PARAMS` 默认值 | `model,messages,max_tokens`（config/index.js、.env.example、生产 .env 一致【代码确认】） |
| 白名单机制类型 | **开关式**：仅控制三个硬编码赋值分支（model / messages / max_tokens 字段名），不是通用透传过滤器 |
| `stream` 是否有代码路径 | **无**。`buildPayload` 无任何 stream 相关分支 |
| 仅改环境变量能否开启 SSE | **不能**。把 `stream`、`stream_options` 加入白名单后 `buildPayload` 仍不会发送它们（`allowed.has("stream")` 的结果无处被消费） |
| Adapter Accept 头 | 硬编码 `application/json`（openaiCompatible.js L85 + aiUrlGuard.js L361 默认值），流式实现时需调整 |
| 实施含义 | SSE 需按第十四节 §7 清单做代码改造；白名单届时应同步追加 `stream`（及视验证结果 `stream_options`），作为新代码路径的显式开关——这是安全机制的正确用法，而非绕过手段 |

---

## 4. SSE 协议兼容性待验证清单（真实请求观察项）

一次真实 `stream=true` 请求需记录的完整观察清单：

| # | 观察项 | 合格标准（OpenAI 规范） | 不合格时的含义 |
|---|---|---|---|
| A1 | HTTP 状态码 | 200 | 4xx = 参数被拒（stream 不支持或请求格式问题）；5xx = 上游异常 |
| A2 | Content-Type | `text/event-stream` | `application/json` = 平台忽略 stream 参数按非流式返回（半支持） |
| A3 | 首个事件到达时刻 | 请求发出后数秒级（相比非流式 18.5s 全量，应显著提前） | 与全量同时到达 = 反代/平台缓冲（不影响数据正确性，影响体验） |
| A4 | 事件帧格式 | `data: {"choices":[{"delta":{"role":"assistant"/...}}]}` 起始，`delta.content` 增量 | 若为完整 `message` 而非 `delta` = 非标准流式 |
| A5 | 增量拼接结果 | 各 delta.content 拼接 = 完整回答 | 拼接缺失/重复 = 解析器需适配 |
| A6 | finish_reason | 某 chunk 携带 `finish_reason`（如 "stop"） | 缺失 = 终态判定退化为 [DONE] |
| A7 | 结束标志 | `data: [DONE]` | 缺失 = 连接关闭即结束（需 premature-close 语义处理，Mock 测试 08 已覆盖） |
| A8 | usage 字段 | 终端空 choices chunk 携带 usage（规范要求配 `include_usage`；部分实现默认携带） | 缺失 = 记账退化为估算口径（第十四节 §1 预案） |
| A9 | 流中错误事件 | （若中途失败）`data: {"error":...}` 或 HTTP 错误体 | 映射到现有 AIError 分类 |

**变量隔离说明**：`stream_options.include_usage` 与 `stream:true` 是两个独立变量，首次测试**只发 `stream:true`**，通过 A8 观察平台是否默认携带 usage。若未携带，include_usage 支持与否留待第二次授权单独测试（或登录文档确认），避免一次请求引入多变量导致归因困难。

---

## 5. 一次真实测试的完整请求设计（待授权后执行）

### 测试 A：最小流式请求（唯一一次真实 API 调用）

**请求定义**：

```
POST https://acm.njfu.edu.cn/aihub/api/v1/chat/completions
Headers:
  Authorization: Bearer <NJFU_API_KEY>     ← 运行时从环境变量注入，脚本内不解密不打印
  Content-Type: application/json
  Accept: text/event-stream
  X-Request-Id: sse-validate-<uuid>
Body:
  {
    "model": "deepseek-flash",
    "messages": [{"role": "user", "content": "请只回复：OK"}],
    "stream": true,
    "max_tokens": 16
  }
```

设计要点：

- **不携带** `stream_options`、`temperature` 等任何未验证参数（与现有保守画像一致）；
- `max_tokens: 16` 封顶输出，"请只回复：OK" 保证回答极短；
- 幂等键仅作观测标识（本次为一次性诊断脚本，不经 Nexora 账本）。

**执行与防重复机制**：

- 独立一次性 Node 脚本（或 curl + 手工记录，二者等价；脚本可自动记录毫秒级时序，推荐脚本）；
- 脚本内置**单次执行守卫**：无重试循环、无 fallback、进程结束即退出；运行结束输出结果文件后不再发起任何网络调用；
- `AbortController` 总超时 90s（对齐 `AI_GATEWAY_TOTAL_TIMEOUT_MS`），超时按失败终止且**不重试**；
- API Key 通过环境变量在启动时注入（用户提供或从本地已存凭据读取），脚本日志/结果文件/终端输出中**只出现 `Authorization: Bearer ***`**；
- 记录输出：请求时刻、HTTP 状态、响应头（Content-Type 等全部）、TTFB 毫秒、每个事件帧的到达时刻与原始内容（UTF-8 完整保留）、[DONE] 到达时刻、usage 内容、总耗时、是否发生 premature close。
- 额度消耗估算：1 次请求、输出 ≤16 token、prompt 约 10 token——**总计数十 token 级，可忽略**。

### 测试 B：客户端中断（独立授权，不在测试 A 中执行）

**设计（单变量）**：重复测试 A 的请求（第二次授权），在**收到首个 delta 后立即 `AbortController.abort()`**，记录：

- abort 到本地 socket 关闭的延迟；
- 关闭后是否收到异常/残余帧（正常应为立即静默）。

**限制说明（必须如实告知）**：客户端单侧只能确认"我方已断开"，**无法直接观测 NJFU 侧是否释放了上游推理连接**。真实验证途径：① NJFU 文档/维护者确认；② 若测试 B 后 NJFU 侧出现异常计费或限流表现可作间接证据。因此第 6 项能力（客户端断开上游释放）很可能只能获得"协议层应然"结论，标注【待验证/部分可观测】。

### 结果判定矩阵

| 观察组合 | 判定 |
|---|---|
| 200 + `text/event-stream` + delta.content 增量 + [DONE] | **SSE 能力 PASS**，可进入实施（usage 缺失不阻塞，走降级记账） |
| 200 + `text/event-stream` 但帧格式非标准（如整段 message） | **PASS with adaptation**：解析器需适配，实施前补充格式映射方案 |
| 200 + `application/json`（stream 被忽略） | **BLOCKED（降级为不可流式）**：维持非流式链路，SSE 方案终止或另寻途径 |
| 4xx（stream 参数被拒/请求格式错误） | **BLOCKED**：记录错误体；若 400 明确指向 stream 字段则确认不支持 |
| 5xx / 超时 / 连接失败 | **BLOCKED（不确定）**：不重试不追加请求；归因记录后等待用户决定 |

---

## 6. 风险及额度消耗说明

| 风险 | 等级 | 说明/缓解 |
|---|---|---|
| 额度消耗 | 可忽略 | 测试 A 一次、≤16 输出 token；测试 B 若获授权再加一次同级。不自动重试机制杜绝放大 |
| 测试 A 失败引发上游异常计费 | 极低 | 失败即终止，无重试；Phase 14 同模式请求已验证失败路径干净 |
| Key 泄露 | 无（设计上） | 仅环境变量注入 + 输出脱敏；脚本不落盘 key |
| 测试结论误判 | 低 | 判定矩阵预先固定（§5），避免事后主观解读 |
| `stream:true` 触发 NJFU 侧未知行为（如计费口径不同） | 低但存在 | 单次短请求暴露面最小；结果如实记录，异常表现作为证据而非重试理由 |

## 7. 下一阶段 LXI 传输测试前置条件

SSE 代码实施部署到 LXI 之前，需依次满足：

1. **测试 A 判定为 PASS**（§5 矩阵）——NJFU 支持 OpenAI 标准流式分片；
2. （若 A8 缺 usage）`include_usage` 支持确认，或记账降级口径经用户认可；
3. 按第十四节 §7 清单完成代码改造（含 `AI_OPENAI_ALLOWED_PARAMS` 追加 `stream` 作为新代码路径开关、Accept 头调整、`requestOnceStream` 流式读取）；
4. 部署后 LXI 反代缓冲实测：`curl -N` 观察事件到达节奏（`X-Accel-Buffering: no` 已在方案中，是否穿透 Plesk/nginx 待实测）——被缓冲则 SSE 退化为"伪流式"，需重新评估收益；
5. 测试 B（客户端中断）可在实施后于 Nexora 流式端点上一并验证（复用端点取消逻辑），无需再直连 NJFU。

## 8. PASS / BLOCKED 判断（本阶段结论）

- **本阶段（验证准备）状态：PASS** —— 代码链路、白名单、证据缺口、测试设计全部就绪；未发起真实请求、未修改代码与生产环境，符合全部禁令。
- **SSE 实施阶段状态：BLOCKED，阻塞项唯一** —— NJFU `stream=true` 真实能力未验证（官方文档不可得，公开检索无新证据）。同时**纠正一个前置误解：该阻塞不能通过环境变量解决，必须代码改造**，因此即使能力确认，实施工作量也与第十四节 §7 清单一致而非"改配置即可"。
- 解除阻塞的最小路径：**用户授权执行测试 A（一次真实 `stream=true` 请求，数十 token 级消耗）**，或用户提供登录后 AIHub 文档中 `/chat/completions` 的流式说明。

---

**边界确认**：本阶段仅新增本报告；业务代码、生产环境、真实 API、master、CF Pages、LXI 全部未触碰。测试 A/B 均为设计方案，未经授权不会执行。
