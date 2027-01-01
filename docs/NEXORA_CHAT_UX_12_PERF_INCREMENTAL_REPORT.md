# Nexora 聊天界面重构 · 第十二节 — 响应性能与消息增量更新报告

分支：`feature/chat-incremental-ux`（自 `fix/ai-timeout-telemetry` = master 内容之上）｜ 2027-01-01

## 一、AI 请求实际耗时与分阶段耗时（12.1）

### 生产实测基线（Phase 14，2026-12-31，真实请求）

一次真实 deepseek-flash 对话：**总耗时 18,477ms**，其中此前已可区分：上游调用全程 `latency_ms=18477`（含 IPv4 TCP/TLS 约 0.3–0.9s + 模型推理）。**本轮未调用生产 NJFU API**（遵守边界）。

### 本轮新增的可区分阶段遥测（已实现，随响应返回，不落库不改 schema）

| 阶段 | 字段 | 测量点 |
|---|---|---|
| 前端请求发起 → 收到响应 | `clientWaitMs`（前端本地计） | `performance.now()` 差值 |
| 后端准备（校验/配额/上下文/落 pending） | `prepare_ms` | `services/aiChat.js` |
| Provider 网络连接（TCP+TLS） | `connect_ms` | `aiUrlGuard.requestOnce`（socket `connect`/`secureConnect` 事件） |
| 首字节（TTFB，响应头到达） | `ttfb_ms` | 同上（response 回调时刻） |
| 上游调用全程 | `upstream_ms` | `safeProviderFetch.latencyMs` |
| 响应解析 + 数据库持久化 | `persist_ms` | assistant 完成落库 + 预留结算 |
| 整轮 | `total_ms` | 服务层总计时 |

携带方式：`POST /api/ai/chat` 成功响应 `data.timing{...}`；失败路径不返回 timing（attempt 级耗时已在 Dashboard，Phase 11/12 遥测）。后端测试证明各阶段可分离：慢上游（400ms delay）时 `upstream_ms ≥ 400` 而 `prepare/persist` 保持毫秒级——**推理耗时与前端渲染耗时从此可区分**（前端渲染不计入任何后端字段）。

瓶颈结论（基于既有证据 + 新遥测能力）：耗时主体在 **NJFU 推理**（TTFB 前段），`connect_ms` 与 `persist_ms` 为百毫秒级，后端开销可忽略——与 Phase 14 的 18.5s 实测一致。

## 二、非流式响应限制（如实说明）

**仍为非流式**，用户需等待整段回复生成完毕后一次性显示。现有架构不支持流式的明确原因：
1. 服务链为"一次请求-一次响应"模型：上游 `stream=false`（适配器白名单只发送 `model/messages/max_tokens`，未实现 SSE 透传）；
2. 路由引擎按"完整响应"做 attempt 记录/token 结算/幂等（Idempotency-Key 与 usage 事件模型均以整响应为粒度）；
3. 反代（LXI）与前端 API 层（`AbortSignal.timeout`）均为整响应超时语义。

已在 UI 中明确告知：等待指示注明 "the reply arrives as one message — no streaming in this version"。SSE/流式属后续架构改造（需上游流式透传 + 账本按流结算设计），本轮未实现。

## 三、每次发送消息实际触发的 API 请求

| 场景 | 重构前 | 重构后 |
|---|---|---|
| 发送（成功） | POST /chat + **GET /conversations + GET /messages（全量重拉）** | POST /chat + GET /conversations（仅侧栏标题/计数） |
| 发送（失败） | POST /chat + GET /conversations + **GET /messages（全量重拉）** | POST /chat；仅首 turn 失败时 +GET /conversations（定位新建会话供 Retry） |
| 重试 | POST /chat + GET ×2 | POST /chat（无任何 GET） |
| 切换会话 / 刷新 / 首载 | GET /messages | GET /messages（不变，白名单场景） |

## 四、消息增量更新（12.2）— 已实现

- **用户发送**：立即本地追加 user 气泡（稳定本地 ID `local-<uuid>` 作 key），不等服务器；
- **等待**：独立"thinking"状态（秒数计时 + 非流式提示），不重拉任何数据；
- **返回**：仅追加对应 assistant 消息（含 model/timing/等待耗时），**不调用 GET /messages，不清空不重建列表**；
- **失败**：保留乐观 user 消息 + 本地 failed 占位，输入框草稿恢复，无历史重拉；
- **重试**：复用本地 user 气泡（pop 后重发），不产生重复气泡；
- **滚动**：仅当用户处于列表底部（<120px）时自动滚动到底，向上翻阅时位置保持；
- **React 性能**：`MessageBubble` `memo` 化，key 全部稳定（服务端 `messageId` / 本地 `local-*`），父组件重渲染不重建列表；
- **视图一致性**：进行中请求绑定发送时会话视图（`pendingViewRef`），中途切换会话不会把回复错追加到当前视图；
- 面板/组件在响应完成时**不卸载不重挂**（无 key/条件卸载变化）。

## 五、验收测试（12.3）

前端 `AiChat.test.tsx`（fetch-stub 全链路风格）新增 4 项 + 既有 12 项全过：

| 验收项 | 覆盖 |
|---|---|
| 连续发送旧消息不闪烁/不消失 | test "appends both turns locally…"（断言 4 条气泡各出现恰好 1 次）|
| 回答完成只新增对应消息 | 同上 |
| 消息列表不整体重载 | 断言 `GET /messages` 调用次数为 **0** |
| 面板不重新挂载 | 组件无卸载路径（结构断言 + 列表 DOM 连续存在）|
| 滚动位置保留 | 近底部才自动滚动（<120px 判定）|
| 连续发送无重复消息 | 断言 `getAllByText(...).length === 1` |
| 网络失败不丢已有对话 | test "does not reload history when a send fails…" |
| 思考状态 + 秒数 | test "shows the elapsed wait seconds…"（断言 `(1s)`）|
| 页面切换/重开后历史正常 | 既有 test "loads historical messages when a conversation is selected" |
| 防重复提交 | 既有 test "prevents duplicate submission…"（ref guard + disabled）+ 新 in-flight 断言 |

后端新增 `ai-chat-timing.test.js` 3 项（connect/TTFB/timing 块完整性、无敏感信息、阶段可分离）。

## 六、完整验收结果

- 后端 **640/640** ✅（+3）
- 前端 **150/150** ✅（+4）
- `tsc --noEmit` 0 错误 ✅
- Vite build ✓ 7.31s ✅
- diff：7 文件修改 + 1 新测试文件，无秘密/临时文件

## 七、遗留与说明

1. 非流式等待仍存在（见第二节，属架构限制，UI 已明示）。
2. 服务器端重试语义未变：失败后重试会在服务器对话中再插入一条 user 消息（既有行为，服务端幂等/账本不受影响）；前端 UI 层无重复。
3. 生产部署未执行（本轮为本地开发）；部署时后端 4 文件 + 前端 2 文件需发布，timing 字段向后兼容（旧前端忽略）。
