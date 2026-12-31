# Nexora AI Phase 12 — IPv4 Outbound Fix Report

日期：2026-12-31 ｜ 分支：`fix/ai-timeout-telemetry` ｜ 基线：`da79d7f` + `0e7860a`（Phase 11）

## 1. Phase 11 集成核实

分支 HEAD 含 Phase 11 全部两笔提交，代码逐一核实到位：

| Phase 11 项 | 位置 | 状态 |
|---|---|---|
| Gateway 总超时 90s | `config/index.js` `AI_GATEWAY_TOTAL_TIMEOUT_MS` 默认 90000 | ✅ |
| Migration 016（60s 窗口） | `migrations/016_ai_timeout_tuning.sql` + `database/index.js` 注册 | ✅ |
| 失败 attempt 记录耗时 | `routingEngine.js` `attemptStarted` + catch 路径 | ✅ |
| 失败消息关联 request_log_id | `repositories/aiChat.js` / `services/aiChat.js` | ✅ |
| 前端 120s 聊天超时 | `src/api/account.ts` | ✅ |
| Dashboard 空耗时显示 — | `AdminAiDashboard.tsx` | ✅ |

## 2. 根因（代码层定位）

`aiUrlGuard.js` 是**全部** Provider 出站流量的唯一通道（探测与 chat 共用）：

- `validateProviderUrl` 用 `dns.lookup(host, { all: true, verbatim: true })` 解析后取 `addresses[0]` 作为 SSRF vetted 地址；
- `requestOnce` 通过自定义 `lookup` 把该地址**固定（pin）**进 socket（防 DNS rebinding，安全机制，必须保留）。

LXI 无 IPv6 路由 + 解析器 AAAA 排前 ⇒ pin 到不可达 IPv6 ⇒ `ENETUNREACH`/`AggregateError` 快速失败；与 2026-12-31 独立测试证据（IPv4 TCP/TLS 正常、IPv6 ENETUNREACH、双栈请求 AggregateError）完全吻合。

## 3. 修复内容（prefer-not-force）

1. **`config/index.js`**：新增 `AI_PROVIDER_FORCE_IPV4`（`bool`，默认 `true`）。可回滚：设为 `false` 恢复原双栈行为，无需改代码。
2. **`utils/aiUrlGuard.js`**：
   - `validateProviderUrl` 新增 `forceIpv4` 选项：解析结果含 IPv4 时**优选** IPv4 作为 pinned 地址；**AAAA-only 主机继续用 IPv6**（不影响其他 Provider 的可达性）；
   - SSRF 校验逻辑零改动（仍校验全部 A/AAAA 记录，任一不安全即拒绝）；
   - 新增 `transportLayer()`：把 socket 错误归类为 `dns_failure / tcp_failure / tls_failure / network_failure`（覆盖 `ENOTFOUND`、`EAI_AGAIN`、`ECONNREFUSED`、`ENETUNREACH`、`ERR_TLS_*`、`CERT_*` 等）；
   - `requestOnce` 新增 `AbortSignal` 支持：abort → `req.destroy(timeoutError())`，语义与超时一致（无响应=结果不明确）；pre-aborted 立即拒绝，resolve/reject 后移除监听器；
   - `safeProviderFetch` 透传 `signal` 与 `forceIpv4`。
3. **`ai/errors.js`**：`classifyTransportError` 保留分层 detail（`transport_failure:tcp_failure` 等），对裸错误也能分类；AIError 对外码不变。
4. **`providerManager.js` / `aiAdmin.js`**：`networkOptions()` 注入 `forceIpv4` —— 探测与 chat 两条路径同时生效。
5. **`backend/.env.example`**：新增开关说明；同步修正 Phase 11 已改的 `AI_GATEWAY_TOTAL_TIMEOUT_MS` 示例值（60000→90000）。

**明确不做**：不改全局 Node/OS 网络配置、不硬编码 IP（DNS+SNI+证书验证全保留）、不改请求体/模型名/Idempotency-Key、不动 Key 加密逻辑、不禁用 TLS 验证。

## 4. 超时链现状（Phase 11 + 12）

```
前端 AI Chat 120s ≥ Gateway 总超时 90s ≥ Provider/模型窗口 60s
```

每次 attempt 的实际 `timeoutMs = min(剩余 deadline, request_timeout_ms, provider.timeout_ms, 90s)`；socket `timeout` 事件与 AbortSignal 双通道均映射为 `AI_REQUEST_TIMEOUT`（ambiguous）。

## 5. 测试（`backend/test/ai-ipv4-outbound.test.js`，13 项全过）

覆盖任务要求的 10 项：① 双栈只选 IPv4（单测 + 全链路）② 不可达 AAAA 不影响 ③ IPv4 全链路成功（adapter 层，校验 remoteAddress）④ IPv4 连接失败 → `transport_failure:tcp_failure` ⑤ TLS 验证 + SNI 保持（拦截 `https.request` 断言 `rejectUnauthorized:true`）⑥ AbortSignal 取消（in-flight + pre-aborted）⑦ 连接/读取超时仍有效 ⑧ Idempotency-Key/请求体逐字节不变 ⑨ 连接拒绝型失败记录真实 `latency_ms`（端到端 `completeChat` → `ai_request_logs`）⑩ AAAA-only Provider 走 IPv6 不受影响。另有配置默认值与 8 组错误码分类矩阵。

测试全程使用本地 loopback mock 上游 + 测试加密密钥，**零真实 API、零真实 Key**。

## 6. 完整验收结果

| 项 | 结果 |
|---|---|
| 后端全部测试 | **637/637** ✅（Phase 11 为 624） |
| 前端 vitest | **146/146** ✅ |
| `tsc --noEmit` | 0 错误 ✅ |
| Vite build | ✓ 7.20s ✅ |
| git diff 秘密/临时文件扫描 | 干净（6 改 + 1 新增测试）✅ |

## 7. Git

- 分支：`fix/ai-timeout-telemetry`（含 Phase 11 两笔提交，未动 master，无 force push）
- 提交：见 `git log`（本报告同笔或相邻 docs 提交）

## 8. 生产部署注意（Phase 13 待授权，本轮未执行）

1. 后端部署后首启自动 v15→v16（若 Phase 13 部署包含 Migration 016；若生产已是 v16 则跳过，幂等）。
2. **无需修改生产 `.env`**：`AI_PROVIDER_FORCE_IPV4` 默认生效；回滚只需追加 `AI_PROVIDER_FORCE_IPV4=false` 重启。
3. 前端需重新构建发布 CF Pages（120s 聊天超时 + Dashboard 显示修复）。
4. 部署后验证点：Dashboard → Provider 健康探测走 IPv4；一次真实对话观察是否仍 `AI_PROVIDER_UNAVAILABLE`（若仍失败，detail 会显示具体 `transport_failure:*` 层，可直接定位 DNS/TCP/TLS）。
