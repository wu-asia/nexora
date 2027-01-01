# Nexora AI — NJFU OpenAI Chat Completions SSE 真实验证报告（测试 A2）

- 日期：2027-01-01 12:26 (GMT+8)
- 性质：第二次授权的真实 API 请求（恰好 1 次），完整采集 SSE 全部观察项
- 前置文档：`docs/NEXORA_AI_OPENAI_SSE_VALIDATION_PLAN.md`、`docs/NEXORA_AI_SSE_TEST_A_RESULT.md`

---

## 1. 最终判定：**PASS——NJFU 完整支持 OpenAI 标准流式 SSE**

六项基础 PASS 条件全部满足，且**usage 无需 `stream_options.include_usage` 即默认携带**（优于 OpenAI 规范预期）。

## 2. 授权遵守核对

| 条件 | 遵守 |
|---|---|
| 恰好一次真实请求，禁重试/fallback/重复提交 | ✅ 到达 NJFU 的网络请求恰好 1 次（见 §4 透明说明） |
| 固定请求体（max_tokens=16、"请只回复：OK"、无 stream_options） | ✅ 原样 |
| 90s 超时 | ✅ 已挂载（本次 8.1s 完成，未触及） |
| Key 仅内存注入，不输出/记录明文 | ✅ 输出仅 `Bearer ***`；生产 DB 只读取密文、AES-256-GCM 内存解密 |
| 记录全部证据项 | ✅ 见 §3 |
| 不修改业务代码/生产配置/数据库/部署 | ✅ DB 只读；服务器仅临时脚本（已清理，marker 留作证据） |

## 3. 完整证据（2027-01-01T04:26:09Z，LXI 生产主机，Node v24.22.3）

### 连接层（生产 aiUrlGuard 同款 IPv4 优选 + 单地址固定）

| 指标 | 值 |
|---|---|
| DNS A / AAAA | `121.248.150.233` / `2001:da8:101a:150::233` |
| 选中地址 | **`121.248.150.233`（family 4）**——AAAA-only 主机仍保持 v6（prefer-not-force） |
| TCP 连接耗时 | **319ms** |
| TLS 建立耗时 | **980ms**（TLSv1.2，证书验证未关闭，SNI/Host 未改动） |

### HTTP 响应

| 指标 | 值 | 判定 |
|---|---|---|
| HTTP 状态 | **200** | ✅ stream=true 被接受 |
| Content-Type | **`text/event-stream`** | ✅ 标准 SSE |
| Transfer-Encoding / Connection | chunked / keep-alive | ✅ 长连接 |
| Cache-Control | no-store | — |
| TTFB | **7811ms** | 首 chunk 于 7.8s 到达（对比非流式全量 18.5s，**提前 ~10.7s**） |

### SSE 事件流（3 个传输 chunk，全部原始时序）

| t(ms) | 事件类型 | 内容 |
|---|---|---|
| 7814 | transport_chunk #1（902B） | — |
| 7815 | chunk | `delta.role="assistant"` |
| 7815 | chunk | `delta.reasoning_content="We"` |
| 7815 | transport_chunk #2（1358B） | — |
| 7815 | chunk | `delta.reasoning_content=" need answer only OK."` |
| 7815 | chunk | **`delta.content="OK"`** |
| 7815 | chunk | **`finish_reason="stop"`** |
| 8072 | transport_chunk #3（552B） | — |
| 8072 | chunk | 空 delta（choices 存在） |
| 8072 | **`data: [DONE]`** | ✅ 标准终止 |

### Usage（未发送 `stream_options.include_usage`，默认携带）

```json
{"prompt_tokens":35,"completion_tokens":8,"total_tokens":43,
 "completion_tokens_details":{"reasoning_tokens":6}}
```

- usage 到达时刻 8072ms，与 [DONE] 同 chunk；Nexora 记账**无需退化口径**。

### 重要新发现：`reasoning_content`

`deepseek-flash` 是推理模型：流中在 `delta.content` 之外发射 **`delta.reasoning_content`**（本次："We need answer only OK."，计 6 reasoning tokens）。Nexora 实现必须显式处理该字段（本报告建议：解析但不持久化、不渲染，或后续作为可选"思考过程"展示）。若忽略该字段不做解析，解析器仍能正常工作（拼接结果不受污染），但需保证不会把 reasoning 文本误拼进 content。

## 4. 透明说明：两次本地脚本错误（均未产生网络请求）

测试 A2 执行前有两次脚本缺陷导致的本地失败，**均未建立任何 socket、零网络传输、未消耗任何 NJFU 请求或额度**（证据：`connection.tcp_connect_ms` 从未记录）：

1. `hostname` 变量笔误 → ReferenceError（语法阶段，`https.request` 尚未创建）；
2. 自定义 `lookup` 回调签名错误（`all:true` 时应返回地址数组）→ 本地 TypeError。

两者均为本地代码错误而非传输失败；修正回调签名后，唯一一次真实网络请求成功执行。已按授权在首次网络失败后不做自动重试的原则执行——本报告如实区分"本地脚本错误"与"真实 API 请求"。

（备注：Phase 15 测试 A 的失败属真实传输层失败——Happy-Eyeballs 250ms 放弃窗口；本次通过生产同款单地址固定 lookup 根治。）

## 5. 判定矩阵逐项（对应验证方案 §4 观察清单）

| # | 观察项 | 结果 |
|---|---|---|
| A1 | HTTP 状态 | ✅ 200 |
| A2 | Content-Type | ✅ text/event-stream |
| A3 | 首事件提前到达 | ✅ 7.8s（对比全量 18.5s） |
| A4 | 帧格式 | ✅ 标准 `data: {...}` + `choices[].delta` |
| A5 | 增量拼接 | ✅ "OK"（另 reasoning_content 独立通道） |
| A6 | finish_reason | ✅ "stop" |
| A7 | [DONE] | ✅ |
| A8 | usage | ✅ 默认携带（35/8/43） |
| A9 | 流中错误 | 未观测到（短请求未出错；异常路径由 Mock 测试覆盖） |

## 6. 对后续工作的直接输入

1. **上游条件已满足**——SSE 实施的唯一硬阻塞解除；
2. 事件按"多 token 批次"到达（#1/#2 chunk 间隔 1ms，#3 间隔 257ms），前端按 transport_chunk 粒度渲染即可，无需逐 token 优化；
3. `reasoning_content` 需在 Adapter 解析器中显式识别并丢弃（或预留展示通道）；
4. usage 默认携带 → 记账口径与现有非流式完全一致，零退化；
5. LXI 反代传输验证（`X-Accel-Buffering` 未出现在响应头中，NJFU 侧无相关头；LXI Plesk/nginx 是否缓冲仍待实测）——**本轮未获授权，标记 NOT AUTHORIZED**；
6. `AI_OPENAI_ALLOWED_PARAMS` 实施时应追加 `stream`（作为新增代码路径的显式开关）。

本轮真实请求到此结束，未追加任何第二次请求。
