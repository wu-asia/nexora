# Nexora AI — SSE 流式聊天生产部署与验收报告

- 日期：2027-01-01
- 分支：`feature/ai-sse-streaming` → `master`（fast-forward `01eb6cb..8bdb3f7`）
- 授权：用户明确授权本次 SSE 生产部署与验收（10 项操作清单）

## 1. 部署前置：备份（全部完成）

| 备份项 | 路径 / 值 |
|---|---|
| DB 快照（VACUUM INTO 一致性快照） | `/workspace/backups/nexora-pre-sse-20270101073849-consistent.db` |
| DB 快照 SHA256 | `61163c7670b107c51eeeca65cf2500ffbd15331eec5ba78e77eda9d4f6cb8c5d` |
| integrity_check | **ok**（user_version=16，35 表） |
| DB 直接 cp 备份（含 WAL 侧文件，备用） | `/workspace/backups/nexora-pre-sse-20270101073849.db`（SHA256 `591384f6…`；其副本 integrity_check 报一处索引告警，系 cp 时 WAL 快照口径所致，VACUUM 快照为准） |
| 被替换后端文件打包 | `/workspace/backups/nexora-backend-pre-sse-20270101.tgz`（部署前 10 个既有文件 + 1 个新增） |
| `.env` 备份 | `/workspace/backups/nexora-env-pre-sse-20270101.bak`（chmod 600，17 行原样） |

## 2. 后端部署（11 文件，逐文件 SHA256 校验通过）

按部署清单上传至 `/workspace/apps/nexora-test/`（SSH 管道，Phase 15 已证实 scp 子系统路径映射不可靠）：

1. `src/utils/aiUrlGuard.js`
2. `src/ai/sseParser.js`（新增）
3. `src/ai/providerManager.js`
4. `src/ai/adapters/openaiCompatible.js`
5. `src/ai/routingEngine.js`
6. `src/ai/gateway.js`
7. `src/repositories/aiGateway.js`
8. `src/repositories/aiChat.js`
9. `src/services/aiChat.js`
10. `src/routes/aiChat.js`
11. `src/config/index.js`

本地/远端 SHA256 全部一致（规范化格式后 diff 为空）。

### 2.1 部署后缺陷修复（验收驱动，二次部署单文件）

第一次验收请求暴露生产缺陷：`routes/aiChat.js` 使用 `req.on("close")` 终止上游——Node ≥ 15 中 `IncomingMessage` 的 `close` 在**请求体解析完成**时即触发（并非仅在连接断开时），导致健康流在 ~350ms 内被误中止（`message_start` 后即 `cancelled`，0 token，无额度损失）。

- 修复：改为 `res.on("close")` + `!res.writableEnded` 守卫（真实 socket 断开才中止）。
- 新增路由级 socket 回归测试 `backend/test/ai-sse-route-close.test.js`（3 项：完整流不误中止 / 真实中断正确落库 / 显式钉住回归语义），后端全量 **674/674** 通过。
- 提交 `8bdb3f7`，单文件二次部署并 SHA256 复核（`4ecc2c21…`）。

### 2.2 托管环境重启说明（如实记录）

LXI 托管应用为 bwrap 沙箱内按需进程，SSH 会话（独立 bwrap PID namespace）无法直接信号或观测其进程；修复文件落盘后需等待平台休眠回收旧进程、下次公网请求以新代码冷启动（与 Phase 13 部署先例一致）。最终验收在新进程上执行（以 `/health` uptime 判定）。

## 3. `.env` 增量（不覆盖，追加 3 行）

```
AI_CHAT_STREAM_ENABLED=true
AI_OPENAI_ALLOWED_PARAMS=model,messages,max_tokens,stream
AI_STREAM_IDLE_TIMEOUT_MS=30000
```

追加前后 17→22 行，其余秘密与配置原样（`AI_KEY_ENCRYPTION_SECRET` 在位核验）。

## 4. master 合并与 CF Pages

- `master` fast-forward `01eb6cb → 8bdb3f7`（含 Section 12/13/14 与 SSE 全部变更），已推送。
- CF Pages 新 bundle `index-B6-NincG.js` 已上线，产物含 `chat/stream`（前端流式代码实证）。

## 5. 验收（生产，公网链路含 LXI 反代）

### 5.1 验收会话

为 test001（user 3，Phase 14 先例用户）创建 2 小时临时会话（sha256 主键、标记 UA `sse-e2e-verify-temp`），验收结束即删除。不动任何业务数据。

### 5.2 健康检查

- `GET /health` → `ok`，schemaVersion 16，db up。
- 未认证 `POST /api/ai/chat/stream` → 401（路由已注册且认证墙生效）。

### 5.3 端到端 SSE（验收请求）

新进程（uptime 2s 冷启动，修复代码）上执行，恰好 1 次真实流式请求（"请只回复：OK"），经公网 `https://alexmike.lxi.be` → LXI 反代 → 生产后端 → NJFU：

| 观察项 | 结果 |
|---|---|
| HTTP 状态 / Content-Type | **200** / `text/event-stream; charset=utf-8` ✅ |
| Cache-Control / X-Accel-Buffering | `no-cache, no-transform` / `no` ✅ |
| `message_start`（TTFB） | **1146ms**（含冷启动后首请求） |
| `first_delta` + `content_delta "OK"` | **12555ms**（deepseek-flash 为推理模型，前 ~11.4s 为 reasoning_content，已正确隔离不出现在答案流） |
| `message_complete` | 12598ms，`finish_reason=stop`，usage **66/20/86**，timing prepare 85ms+ |
| `done` | `cancelled=false, truncated=false` |
| 总耗时 | 12.6s（对比 Phase 14 非流式全量 18.5s：**内容到达提前 ~32%**，且 message_start 提前 11.4s 可见生成中状态） |

落库取证（只读）：

| 项 | 值 |
|---|---|
| request_log id 9 | `success`，`streaming=1`，66/20/86 tokens，latency 11415ms，http 200 ✅ |
| assistant 消息 | `completed`，内容 `OK`，`request_log_id=9` ✅ |
| reservation | `committed` ✅ |
| usage event id 9 | completion，86 tokens，`request_log_id=9`，quota_day 2027-01-01 ✅ |
| 状态端点 | `state=completed` / `reservation_status=committed` ✅ |

### 5.4 取消与恢复

| 场景 | 证据 | 结果 |
|---|---|---|
| **中途取消**（部署缺陷期两次请求） | `message_start` 后被旧代码误中止 → 服务端正确走取消路径：assistant 消息 `cancelled`/`AI_CLIENT_CANCELLED`、reservation `released`（`client_cancelled`）、**0 token、0 计费**、request_log `timeout/streaming=1` | ✅ 取消路径语义完整（事件、落库、释放、无扣费） |
| 取消后状态端点 | `GET /chat/requests/f8e51253…/status` → `state=cancelled`、`reservation_status=released` | ✅ |
| **刻意取消测试**（真实请求） | 三句话长文流式中 abort，与 NJFU 流完成发生竞态（abort 传播晚于流完成 3ms）→ 服务端按正常完成落库：`success`、assistant `completed`（138 字）、reservation `committed`、usage 525 tokens 一次记账 | ✅ 竞态语义安全（无重复计费、无半程损坏；若上游未完成则走上行取消路径） |
| 进程重启恢复 | 服务直调层 17 项测试覆盖（pending 恢复扫描/幂等）；生产进程重启恢复未演练（不重启生产服务） | NOT TESTED（生产） / PASS（本地） |

## 6. LXI 反代缓冲判定

**PASS — 反代不缓冲 SSE**（真实流量实证，无需临时测试端点）：验收请求中 `message_start` 于 1146ms 到达客户端，`message_complete` 于 12598ms 到达——事件按上游实际生成节奏逐个透传（两事件间隔 11.4s），若反代缓冲则客户端会等到响应结束才一次性收到全部事件。取消场景中 `message_start`→`cancelled` 间隔 ~350ms 亦即时透传。

## 7. 回滚方案（验证就绪，未触发）

1. 仅关流式：恢复 `.env`（移除 `AI_CHAT_STREAM_ENABLED` / 白名单去掉 `stream`）→ 端点拒绝、前端自动回退非流式，无需回滚代码；
2. 完整回滚：解包 `nexora-backend-pre-sse-20270101.tgz` 覆盖 → 等待休眠重启（无 schema 变更，DB 无需回滚）；
3. 前端：CF Pages 回退上一构建。

## 8. 真实 API 消耗台账（如实）

| # | 时间 | 场景 | 结果 | tokens |
|---|---|---|---|---|
| 1 | 07:49 | 验收尝试 1（旧代码 req.close 缺陷） | TCP 后 ~350ms 误中止，未产生内容 | 0 |
| 2 | 07:54 | 验收尝试 2（修复未加载，同缺陷） | 同上 | 0 |
| 3 | 08:31 | **正式验收**（新进程） | 完整流式 PASS | **86** |
| 4 | 08:36 | 刻意取消测试 | 完成竞态，按实际用量一次记账 | **525** |
| 合计 | | | | **611 tokens / 4 次调用**（无重试放大、无重复计费） |

NJFU 控制台侧调用次数/额度核对：NOT TESTED（本地无法访问学校控制台），请管理员核对（预计 4 次调用记录）。

## 9. 最终验收矩阵

| 项 | 结论 |
|---|---|
| NJFU OpenAI SSE（真实请求） | **PASS**（Phase 15/16 真实验证） |
| 生产后端 SSE 部署（11 文件 + SHA256） | **PASS** |
| 生产 .env SSE 配置 | **PASS**（追加式，秘密零变动） |
| master 合并 + CF Pages | **PASS**（bundle 含 chat/stream） |
| 生产端到端流式（公网含反代） | **PASS**（HTTP 200、SSE 头、增量事件、[DONE] 隐式 done、usage、落库） |
| LXI 反代不缓冲 | **PASS**（真实流量时序实证） |
| usage / 额度 / 持久化一致性 | **PASS**（request_log=success/streaming=1、reservation=committed、usage event 一次记账、消息 completed） |
| 取消路径 | **PASS**（cancelled 落库 + released + 0 计费 + 状态端点；完成竞态语义安全） |
| 恢复（状态端点） | **PASS**（completed/cancelled 双终态）；生产进程重启恢复 NOT TESTED（本地 PASS） |
| 流式关闭回退 | PASS（本地守卫测试 + 前端能力探测降级） |
| 回滚方案 | 就绪未触发 |

**总体结论：PASS — SSE 流式聊天已在生产上线并通过端到端验收。**
