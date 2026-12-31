# Nexora AI Phase 13 — Production Deployment Report

日期：2026-12-31 22:58–23:10 (GMT+8) ｜ 授权：用户明确授权（合并 master + 部署 + 真实验收）

## 1. 部署前检查（全部通过）

| 项 | 结果 |
|---|---|
| 分支提交核对 | `da79d7f` `0e7860a` `4fc3888` `a54628f` `01eb6cb` 全部在 `fix/ai-timeout-telemetry` ✅ |
| Phase 11/12 集成 | 逐项代码核实（超时链/016/遥测/IPv4）✅ |
| 一致性备份 | `VACUUM INTO` → `/workspace/backups/nexora-prod-v15-pre-phase13-20261231-225801.db`（588 KiB）|
| 备份 SHA-256 | `696e7dfe0550e192214fbeb3e07befd156e53247517f35f30fa16fed0eb086d7` |
| 源库状态 | v15、integrity ok、chat_enabled=true、users 3 / conversations 2 / messages 4 / request_logs 2 |
| 快照恢复可用性 | 独立打开：35 表、integrity ok、v15 ✅ |

## 2. Git 合并（无 force push）

- merge-base = `origin/master` (`229aca3`) → **fast-forward** `229aca3..01eb6cb` push 成功
- master 现指向 `01eb6cb`；CF Pages 构建随之触发

## 3. 后端部署（文件替换，严格排除清单）

部署基线 = 生产现有 `229aca3` 树，精确 diff 得 **10 文件**：

```
src/ai/errors.js  src/ai/providerManager.js  src/ai/routingEngine.js
src/config/index.js  src/database/index.js
src/database/migrations/016_ai_timeout_tuning.sql
src/repositories/aiChat.js  src/services/aiAdmin.js
src/services/aiChat.js  src/utils/aiUrlGuard.js
```

- `backend/package.json` 无变化，未动 `node_modules`
- **未触碰**：`.env`、数据库/WAL/SHM、备份目录
- **10/10 文件 SHA-256 逐个与本地比对一致**
- `.env` 部署后核查：`AI_KEY_ENCRYPTION_SECRET` 仍在位（1 行，未输出内容）

## 4. Migration 016（冷启动自动应用）

部署时 LXI 处于休眠（无运行进程）→ 公网请求唤醒 → 新代码加载 + 自动迁移：

```
GET /health → {"ok":true,"schemaVersion":16,"version":16,"db":"up","environment":"production"}
```

## 5. 部署后验收（只读核验，零模型请求）

| 验收项 | 结果 |
|---|---|
| Schema v16 / integrity ok | ✅ |
| `request_timeout_ms` | **60000**（016 生效）✅ |
| Provider `njfu` timeout_ms | **60000**（016 生效）、active、openai-compatible ✅ |
| `deepseek-flash` enabled | ✅ |
| Active secret | 1（未读取内容）✅ |
| Global AI switch | `chat_enabled=true`（未改变）✅ |
| Owner 自定义配置 | 未被覆盖（016 仅在值仍为 30000 时更新；两键均为非自定义值）✅ |
| AI 权限 | 5 条全 `owner_only=1`；`ai.*` 授权 **0** 条（既有 8 条 2026-12-30 非 AI 授权不变）✅ |
| 认证墙 | 未认证 POST `/api/ai/chat` → **401** ✅ |
| CORS | 合法 Origin 预检 **204** ✅ |
| **IPv4 实际生效** | ✅ **部署代码实证**：调用生产 `aiUrlGuard.validateProviderUrl`（DNS-only）→ pinned `121.248.150.233` **family 4**（即独立测试中可达的 IPv4 地址）；`AI_PROVIDER_FORCE_IPV4=true` 默认生效于探测与 chat 共用路径 |

## 6. 前端部署（Cloudflare Pages）

- push master → CF Pages 自动构建发布 ✅
- 线上 `index.html` 引用新 bundle；CSS hash 与本地构建一致（`index-U814FwzU.css`），JS 中 120s 聊天超时常量与本地构建特征一致（新代码实证；JS hash 差异为 CF Pages 构建环境 env 注入所致）
- `https://nexora.christina.dpdns.org/` 200；`/ai-chat` 随路由正常加载

## 7. 异常

无。部署全程未发送任何模型请求（Phase 13 边界遵守）。
