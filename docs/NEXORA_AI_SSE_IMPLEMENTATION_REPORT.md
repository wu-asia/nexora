# Nexora AI — SSE 流式聊天：实现、测试、部署准备与验收总报告

- 日期：2027-01-01
- 分支：`feature/ai-sse-streaming`（基于 `feature/chat-incremental-ux`）
- 本报告覆盖：实现架构、后端/前端测试、性能（Mock 标注）、Git 提交、生产部署清单、备份回滚方案、最终验收矩阵

---

## 1. NJFU OpenAI SSE 真实验证（交付物 1）

**PASS**——见 `docs/NEXORA_AI_NJFU_SSE_VALIDATION_RESULT.md`。关键事实：
HTTP 200 + `text/event-stream` + `delta.content` 增量 + `[DONE]` + 默认携带 usage（35/8/43，无需 `stream_options.include_usage`）；TTFB 7.8s（对比非流式全量 18.5s）；**新发现 `deepseek-flash` 输出 `delta.reasoning_content`（推理模型）**。

## 2. LXI SSE 传输验证（交付物 2）

**NOT AUTHORIZED**（本轮未获 LXI 临时端点授权）。风险与方案已在可行性报告 §5 论证：最大风险是 Plesk/nginx 反代缓冲（伪流式），`X-Accel-Buffering: no` 响应头已实现但不能视为缓冲不存在的证据。**实施代码不依赖该验证，部署后用 `curl -N` 实测即可判定。**

## 3. SSE 架构与实现（交付物 3）

### 3.1 数据流

```
AiChatPanel（乐观双气泡）
→ aiChatStream（fetch + ReadableStream，POST /api/ai/chat/stream，CSRF/凭据复用）
→ routes/aiChat.js POST /chat/stream（SSE 响应头；req close → AbortController）
→ services/aiChat.js chatStream（reservation/openTurn 与非流式完全一致）
→ gateway.completeChatStream（快照/开关/配额；AI_CHAT_STREAM_ENABLED + 白名单双开关）
→ routingEngine.routeCompletionStream（attempt 语义复用；首 delta 后禁止 failover/retry）
→ openaiCompatible.streamComplete（stream:true 组装 + SSE 解析 + reasoning_content 隔离）
→ providerManager.callUpstreamStream → aiUrlGuard.safeProviderFetchStream
  （SSRF/DNS 固定/IPv4 优选/TLS 验证零改动；流式读取替代 Buffer.concat）
→ NJFU AIHub（SSE）
```

前端事件封装：`message_start` / `first_delta` / `content_delta` / `message_complete` / `cancelled` / `error` / `done`。响应头：`Content-Type: text/event-stream; charset=utf-8`、`Cache-Control: no-cache, no-transform`、`Connection: keep-alive`、`X-Accel-Buffering: no`。

### 3.2 关键实现决策

| # | 决策 | 说明 |
|---|---|---|
| 1 | **无数据库迁移** | 现有 schema 已含 `ai_request_logs.streaming`、`ai_messages.request_id/status`、唯一 usage 偏索引；全部复用 |
| 2 | **双开关** | `AI_CHAT_STREAM_ENABLED`（端点）+ `AI_OPENAI_ALLOWED_PARAMS` 含 `stream`（adapter 组装）——白名单是显式能力开关，修正 Phase 15 发现的"仅改环境变量"误区 |
| 3 | **reasoning_content** | 解析、捕获但不混入 content、不持久化、不渲染（预留未来"思考过程"展示通道） |
| 4 | **usage 默认携带**（NJFU 实测） | 记账口径与非流式完全一致，零退化 |
| 5 | **首 delta 后锁死 attempt** | 内容已到客户端 → 不 failover 不重试；中途失败带 `partialContent` 上抛 |
| 6 | **JSON 降级适配** | 上游忽略 `stream:true` 返回 JSON 时，解析为单 delta 流完成（生成成功的事实不应被传输格式否决） |
| 7 | **premature close 三分支** | 有部分内容 → 消息 `completed` + `AI_STREAM_TRUNCATED` 标记，reservation 保持 `reserved`（恢复扫描收编）；零内容 → 消息 `failed` + reservation 保持 `reserved`；两者都不盲发重试 |
| 8 | **客户端取消** | 消息 `cancelled`（空内容，`AI_CLIENT_CANCELLED`），reservation `released`（用户取消=未消费） |
| 9 | **空闲超时** | `AI_STREAM_IDLE_TIMEOUT_MS`（默认 30s）< Provider 60s < Gateway 90s < 前端 120s |
| 10 | **前端降级安全** | 仅当流尝试失败且**未建立任何服务端状态**（404 旧构建 / 400 streaming_disabled）才回退非流式；网络错误/流中失败一律**不自动第二次请求** |
| 11 | **重试先查状态** | 手动 Retry 先调 `GET /api/ai/chat/requests/:id/status`：completed/truncated → 刷新会话取回；pending（模糊）→ 阻止重发提示；failed/released/cancelled → 干净重发 |

### 3.3 变更文件清单

| 层 | 文件 | 变更 |
|---|---|---|
| 传输 | `backend/src/utils/aiUrlGuard.js` | +`requestOnceStream` / `safeProviderFetchStream` |
| 解析 | `backend/src/ai/sseParser.js`（新增） | SseParser（14 项 Mock 验证的同款实现）+ readStreamBody |
| 管理 | `backend/src/ai/providerManager.js` | +`callUpstreamStream` |
| 适配 | `backend/src/ai/adapters/openaiCompatible.js` | +`streamComplete()`（`complete()` 原样保留） |
| 路由引擎 | `backend/src/ai/routingEngine.js` | +`routeCompletionStream` |
| 网关 | `backend/src/ai/gateway.js` | +`completeChatStream` |
| 账本 | `backend/src/repositories/aiGateway.js` | `streaming` 标志写入 request log |
| 服务 | `backend/src/repositories/aiChat.js` | +`cancelAssistantMessage` / 状态查询；`completeAssistantMessage` 支持 errorCode |
| 服务 | `backend/src/services/aiChat.js` | +`chatStream` / `getChatRequestStatus` |
| API | `backend/src/routes/aiChat.js` | +`POST /chat/stream`、`GET /chat/requests/:id/status` |
| 配置 | `backend/src/config/index.js`、`.env.example` | +`AI_CHAT_STREAM_ENABLED`、`AI_STREAM_IDLE_TIMEOUT_MS` |
| 前端 | `src/api/account.ts` | +`aiChatStream`（SSE 消费器）、`aiChatRequestStatus`；timing 增 `first_delta_ms`；status 增 `cancelled` |
| 前端 | `src/components/ai/AiChatPanel.tsx` | 流式优先发送、增量渲染、Stop 按钮、降级、状态检查重试、truncated/cancelled 气泡 |

## 4. 后端测试报告（交付物 4）

**671/671 通过**（654 既有 + 17 新增；全部 node:test，隔离临时 DB，Mock 上游，无真实 API）。

新增 `backend/test/ai-sse-streaming.test.js`（14 项）覆盖：正常流全链路（增量事件+持久化+committed+usage 单次+log streaming=1）、UTF-8 跨块、reasoning_content 隔离、流中 error 事件（明确失败+账本一致）、premature close 含部分内容（truncated+reserved）、premature close 零内容（failed+reserved）、空闲超时（ambiguous）、客户端取消（上游观察到 close+released+cancelled 消息）、401 分类、上游忽略 stream 的 JSON 适配、恢复状态端点逻辑（completed/truncated/pending/unknown/非法 id）、非流式回归（streaming=0）、重复 [DONE]/usage 不重复记账、Markdown 跨块无损。

新增 `backend/test/ai-sse-stream-guard.test.js`（3 项）：白名单无 `stream` 时 `streamComplete` 在任何网络活动前拒绝；`AI_CHAT_STREAM_ENABLED=false` 时 `completeChatStream` 拒绝。

## 5. 前端测试报告（交付物 5）

**161/161 通过**（既有 157 全部保留 + 净增 4）。`AiChatPanel.test.tsx` 23 项：20 项既有测试通过降级路径语义不变（baseRoutes 模拟旧后端 404 → 自动回退 JSON API，`/api/ai/chat` 调用断言全部保持）；新增 4 项流式专项：

- S1 流式回复增量渲染完整、且从不调用 JSON chat API；
- S2 Stop 中止流、移除 pending 占位、不产生任何第二次上游请求；
- S3 流中 ambiguous 错误保留部分内容、不提供盲目 Retry；
- S4 truncated 完成保留部分内容并在气泡中标记"内容可能不完整"。

TypeScript 检查 0 错误；`npm run build` 成功（chunk 体积警告为既有状态）。

## 6. 性能验收（交付物 6，Mock 数据标注）

**以下为 Mock 环境测量，仅验证结构与粒度，不代表生产数值。**

| 指标 | Mock 流式 | Mock 非流式 | 真实参考值 |
|---|---|---|---|
| 首事件时间 | 与首 delta 同步（测试断言 `first_delta_ms >= 0` 存在） | 无（等全量） | NJFU 实测 TTFB 7811ms / 首 delta 7815ms（真实请求 A2） |
| 首字等待改善 | 结构性成立：首 delta 后即可渲染 | 需等全部生成 | 真实对比：7.8s vs 18.5s（**-57%**，来自 §1 真实测量，非 Mock） |
| 渲染粒度 | 每 SSE 事件一次 setMessages（测试 13 证明事件数 << 字符数，Section 14 Mock 已验证） | 单次 | — |
| clientWaitMs | 面板记录（流式挂于 message_complete） | 面板记录 | — |
| persist_ms / total_ms | message_complete.timing 携带（Mock：persist 2 / total 130） | 相同结构 | — |

生产真实对比数据需在部署后采集（health check + 验收对话），当前仅 7.8s vs 18.5s 为真实测量，其余为 Mock。

## 7. Git 提交记录（交付物 7）

分支 `feature/ai-sse-streaming`，6 个提交（工作区仅剩未跟踪的历史 docs 与临时脚本，脚本按授权不入库）：

```
c821e14 test(chat): panel streaming tests (incremental render, stop, truncated, capability fallback)
3f831c3 feat(chat): fetch+ReadableStream streaming consumer, incremental panel rendering, stop and status-checked retry
f1ac127 test(ai): backend SSE integration suite (17 scenarios) and capability guard tests
4fa598f feat(ai): streaming chat service (truncated/ambiguous/cancel terminal states), SSE endpoint and recovery status API
d68dbc6 feat(ai): SSE upstream streaming chain (url guard stream mode, adapter streamComplete, routing/gateway stream channels)
(ad86deb 基线：feature/chat-incremental-ux 之前的全部工作)
```

未提交 `.env`、API Key、生产数据库、临时测试脚本（`scripts/ai-sse-*.mjs/.cjs` 保持本地未跟踪）。

## 8. 生产部署清单（交付物 8，**待独立授权**）

**前置条件**：LXI 反代缓冲实测（`curl -N`）建议先于灰度进行——被缓冲不阻塞部署，但需如实告知体验退化。

后端文件（SSH `alexmike@panel.lxi.be:2222` → `/workspace/apps/nexora-test/`，按 `${f#backend/}` strip）：

1. `src/utils/aiUrlGuard.js`、`src/ai/sseParser.js`（新增）、`src/ai/providerManager.js`、`src/ai/adapters/openaiCompatible.js`、`src/ai/routingEngine.js`、`src/ai/gateway.js`
2. `src/repositories/aiGateway.js`、`src/repositories/aiChat.js`、`src/services/aiChat.js`、`src/routes/aiChat.js`
3. `src/config/index.js`

环境变量（生产 `.env` 增量，**逐项授权**）：
- `AI_CHAT_STREAM_ENABLED=true`
- `AI_OPENAI_ALLOWED_PARAMS=model,messages,max_tokens,stream`（追加 stream）
- `AI_STREAM_IDLE_TIMEOUT_MS=30000`（可选，默认 30s）

前端：合并到 master 触发 Cloudflare Pages 构建（当前分支含全部前端变更）。

部署步骤：备份 DB（SHA256 + integrity_check）→ scp 后端文件（逐文件 SHA256 校验）→ 更新 .env → 重启 node（LXI 托管）→ 健康检查（`GET /api/health`、user chat 200）→ 灰度验收对话（一次流式真实请求：验证 SSE 头、增量到达、持久化、账本、timing）→ 失败回滚。

## 9. 生产备份与回滚方案（交付物 9）

**备份**（部署前执行）：
```
cp /workspace/apps/nexora-data/nexora.db /workspace/backups/nexora-pre-sse-$(date +%Y%m%d%H%M%S).db
sha256sum <backup> | tee <backup>.sha256
/opt/lxi-node24/bin/node -e "new (require('node:sqlite')).DatabaseSync('<backup>',{readOnly:true}).prepare('PRAGMA integrity_check').get()"
```
被替换的后端文件先打包备份：`tar czf /workspace/backups/nexora-backend-pre-sse-<ts>.tgz <files>`（记录逐文件 SHA256）。

**回滚**：
1. 恢复 .env（移除 `AI_CHAT_STREAM_ENABLED` / `AI_OPENAI_ALLOWED_PARAMS` 恢复原值）→ **仅此一步即可关闭流式**（端点拒绝、前端自动回退非流式），无需回滚代码；
2. 若需完整回滚：解包后端文件备份覆盖 → 重启进程（无 schema 变更，DB 无需回滚）；
3. 前端回滚：Cloudflare Pages 回退到上一生产构建。
回滚后验证：`POST /api/ai/chat` 200（非流式）、`POST /api/ai/chat/stream` 400 streaming_disabled。

## 10. 最终验收矩阵（交付物 10）

| 项 | 结论 | 依据 |
|---|---|---|
| NJFU 支持 OpenAI SSE | **PASS** | 真实请求 A2（docs/NEXORA_AI_NJFU_SSE_VALIDATION_RESULT.md） |
| NJFU usage 默认携带 | **PASS** | 同上（35/8/43，未发 include_usage） |
| NJFU 客户端断开上游释放 | **NOT TESTED**（部分可观测，留待 NJFU 确认或部署后观测） |
| LXI 反代不缓冲 SSE | **NOT AUTHORIZED**（临时端点未授权；部署后 curl -N 实测） |
| 本地后端 SSE 实现 | **PASS** | 671/671 测试（Mock 上游） |
| 本地前端 SSE 实现 | **PASS** | 161/161 + TSC 0 + build ✓ |
| 非流式功能回归 | **PASS** | 后端测试 12 + 面板 20 项既有测试 |
| 生产部署 | **NOT AUTHORIZED**（等待独立授权，清单/备份/回滚已备） |
| 生产端到端 SSE | **NOT TESTED**（依赖部署授权） |

**核心声明**：Mock 成功未被声称为生产成功；HTTP 200 从未被单独视为 SSE 成功（A2 按九项观察项判定）；本地 671/671 + 161/161 是全 Mock 证据；生产数值仅 7.8s/18.5s 来自真实测量。

**下一步唯一阻塞**：用户授权 LXI 生产部署（含 .env 两个变量变更与一次流式验收请求）。授权前所有可独立完成的工作已全部完成。
