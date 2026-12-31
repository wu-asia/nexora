# Nexora AI Phase 13 — Production Deployment Plan (PREPARED, NOT EXECUTED)

状态：**等待授权**。本文档仅为部署准备方案，截至撰写时未对生产执行任何写操作。

## 0. 授权状态

- Phase 12（本地修复）：✅ 已完成（`4fc3888` + `a54628f`，已推送 `fix/ai-timeout-telemetry`）
- Phase 13（生产部署）：⏸ **待明确授权**
- Phase 14（真实 NJFU 调用）：⏸ **待明确授权**

## 1. 待部署内容

### 后端（`/workspace/apps/nexora-test`，非 git 部署 → 文件替换）

来源分支 `fix/ai-timeout-telemetry`，需覆盖生产的三笔提交增量（相对生产现有 v15/Phase 9 部署基线）：

- `da79d7f` Phase 11：超时链（config）、Migration 016、失败遥测、前端超时（后端部分 27 文件中的后端子集）
- `4fc3888` Phase 12：IPv4 优选 + 错误分层 + AbortSignal（7 文件）
- 部署前用 `git diff <生产基线>..HEAD -- backend/src` 生成精确文件清单 + SHA-256（Phase 9 流程复用）

**不覆盖**：`.env`、`/workspace/apps/nexora-data/`（DB/WAL/SHM）、`node_modules`。

### 前端（Cloudflare Pages）

- push `fix/ai-timeout-telemetry` → 合并 master → CF Pages 自动构建（Phase 9 流程复用；**合并 master 需在 Phase 13 授权中明确**）
- 产物含：120s 聊天超时、Dashboard 空耗时 `—`、request_log_id 关联展示

## 2. 部署前检查清单

| # | 检查 | 命令/方式 |
|---|---|---|
| 1 | DB 备份 + SHA-256 | `VACUUM INTO '/workspace/backups/nexora-prod-v15-pre-phase13-<ts>.db'` |
| 2 | integrity_check | `PRAGMA integrity_check` → ok |
| 3 | 当前 user_version | 预期 v15（若 v16 则 Migration 016 已生效，跳过迁移步骤） |
| 4 | 行数基线 | users/conversations/messages 等 ≥ Phase 10 记录值 |
| 5 | 文件清单 + SHA-256 | 本地生成清单，部署后逐文件比对 |
| 6 | Global AI switch | 只读确认 `chat_enabled=true`（部署后不得改变） |

## 3. 部署后验证（后端）

1. 服务健康：`GET /health` → `version: 16`（首启自动迁移；若已 v16 记录为"跳过"）
2. Migration 016 生效：`ai_settings.request_timeout_ms=60000`（或 Owner 自定义值保留不变）；`ai_providers.timeout_ms` 同规则
3. IPv4 生效验证：Owner 控制台 Provider 健康测试（`/models` 探测）成功 → 说明出站走通（探测与 chat 同路径）
4. `AI_KEY_ENCRYPTION_SECRET` 在位（`test -f` + 行数计数，不输出内容）
5. `chat_enabled=true`、provider/model enabled、5 条 AI 权限 owner_only 不变
6. 认证/CORS：未认证请求仍 401、恶意 Origin 仍拒

## 4. 部署后验证（前端）

1. CF Pages 构建成功、生产域名可达
2. API Base URL 指向 `https://alexmike.lxi.be`
3. `/ai-chat` 页面加载正常

## 5. 回滚方案

- 后端文件：恢复部署前备份目录（部署前 `cp -r` 现有 backend）
- 代码回滚无需 DB 回滚：迁移 016 additive，旧代码兼容 v16 schema
- 配置回滚：`.env` 追加 `AI_PROVIDER_FORCE_IPV4=false` + 重启

## 6. Phase 14 预告（需另行授权）

- 已验证账号登录前端，发送一次 `请只回复：OK` 真实对话（**恰好一次，不重试**）
- 记录：HTTP 状态、TTFB、总耗时、Token、request_id、Dashboard 状态、账本记录
- 失败时按 detail 分层归因（`transport_failure:dns/tcp/tls` 或 HTTP 401/429/5xx 或 60s 读取超时），不自动加超时

## 7. 风险

- LXI 反向代理 60–90s 区间超时未证实（Phase 11 已标注）：部署后首次真实请求若超过代理上限，表现为前端收 504/524 —— 不影响已落库的遥测归因
- 迁移窗口：LXI 冷启动 + 首启迁移约 16s（Phase 9 实测），部署后首个请求可能偏慢
