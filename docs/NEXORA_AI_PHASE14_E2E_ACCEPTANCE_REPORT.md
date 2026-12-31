# Nexora AI Phase 14 — Real NJFU Chat Completions E2E Acceptance Report

日期：2026-12-31 23:09–23:10 (GMT+8) ｜ 授权：恰好一次真实请求（内容「请只回复：OK」）

## 1. 执行方式（如实标注）

- 用户：**user 2（test001，已验证邮箱、active）**——user 1（Owner）`email_verified_at` 为空，按"已验证正式用户"要求选用 user 2
- 链路：**正式业务请求链（服务层直调）**——完整经过 chat_enabled 开关 → 并发闸 → 配额预留 → 路由引擎 → OpenAI 兼容适配器 → SSRF/IPv4 出站 → 账本结算 → 消息持久化；仅不经 HTTP 会话中间件（无用户密码凭据，无法登录会话；与 Phase 9/开放授权先例一致）
- 防重试：脚本将 `config.aiGatewayMaxRetries = 0`，**恰好一次上游 attempt**（实测 `attempt=1`）
- Key：从生产加密存储解密加载，全程内存，未输出

## 2. 执行结果 —— ✅ 成功

| 项 | 值 |
|---|---|
| request_id | `9db1b6b3-fb58-44b1-bd8f-ab45fee1432f` |
| HTTP 状态 | **200**（`http_status=200`，首次记录到真实上游状态码） |
| attempt | 1（无重试） |
| 总耗时 | **18,477 ms**（request_log `latency_ms=18477`；消息级 18,486 ms） |
| 连接/TTFB 分解 | 服务层执行无法直接分解；总耗时 < 60s Provider 窗口，含 TCP+TLS（此前实测 272ms/837ms 量级）+ 模型推理 |
| 模型回答 | **`OK`**（真实非空回答，正是所要求的内容） |
| Token | prompt 45 / completion 3 / **total 48** |
| conversation | id 3（新建，user 消息 id 5 + assistant 消息 id 6 均保存为 completed） |
| 请求落库时间 | 2026-12-31 15:09:49 → 15:10:07 (UTC) |

## 3. 检查项

| 检查 | 结果 |
|---|---|
| 真实模型回答 | ✅ `OK` |
| 用户消息保存 | ✅ id 5, completed |
| assistant 消息保存 | ✅ id 6, completed, `request_log_id=3` **正确关联**（Phase 11 遥测修复生效）|
| Token 账本 | ✅ usage event id 3（completion, 48 tokens, `request_log_id=3`, quota_day 2026-12-31）|
| 配额预留结算 | ✅ reservation id 3 `status=committed`（无残留、无重复扣费）|
| Dashboard 口径 | ✅ request_logs 现为 total 3 / success 1 —— 历史失败记录仍计入（success 33%）；本次成功记录含真实 HTTP 200 与 18.5s 耗时，**不再显示 "0 ms" / HTTP "—"**（Phase 11/12 修复生效）|
| 学校 AI Hub 控制台调用次数/额度 | **NOT TESTED** — 本地无法访问 NJFU 控制台；按用量推算本次消耗 48 tokens / 1 次调用，请管理员在控制台核对 |

## 4. 结论

**NJFU AI Hub 的 `/chat/completions` 在生产环境真实可用**：IPv4 优选路径 + 60s/90s/120s 超时链下，deepseek-flash 在约 18.5 秒内返回了正确回答。此前 30s 超时/链路抖动的故障已被本轮修复组合消除或吸收。

## 5. 执行过程备注（透明记录）

首次执行脚本在「请求已完成之后」的事证查询阶段因一处列名不匹配中断（请求本身已成功落库）；随即改用**只读**证据提取脚本完成取证，**未重发任何模型请求**。远端临时脚本已全部清理。
