# Nexora AI — Phase 9：正式生产部署报告

> 执行时间：2026-12-31 15:00–15:30 (GMT+8)
> 结论：**部署完成（除真实 NJFU API 连通性测试待授权外）**。AI 功能在生产处于**安全关闭**状态（fail-closed），等待 API Key 与连通性测试授权。

---

## 1. Git 发布结果

| 分支 | 推送 | 结果 |
|---|---|---|
| `feature/ux-completion` | `79ce9ee..b113bd8`（fast-forward） | ✅ 远程 SHA = 本地 HEAD `b113bd8`（ls-remote 核实） |
| `master`（CF 生产分支） | `7bcfa20..229aca3`（fast-forward） | ✅ 远程 SHA = 本地 `229aca3` |

- 推送的四笔提交：`4967f81`（%2D 热修）→ `c8db5fc`（AI 核心）→ `eecd3e2`（模型白名单收紧）→ `b113bd8`（文档+README）。
- **master 曾分叉**（含 2 笔 PR 合并空提交 `bf2a2a3`/`7bcfa20`，文件树与 `8300f46` 完全一致）——已将 `origin/master` 合并进 feature 分支生成合并提交 `229aca3`（**零文件变化**，双方历史完整保留），再 fast-forward 推送。无 force push、无历史覆盖。
- 工作区状态：已跟踪修改 0；未跟踪仅历史文档（未清理）。

## 2. 生产数据库备份与恢复演练 ✅

- **备份路径**：`/workspace/backups/nexora-prod-v11-pre-ai-20261231-065819.db`（404 KiB，权限 600）
- **SHA-256**：`01e9d485ae403373dffa58ee98573b127058a035afe89eeba384c951de0353f8`（校验文件同目录同名 `.sha256`）
- **方式**：`node:sqlite` 只读连接 `VACUUM INTO`（含 3.4 MiB WAL 一致快照；未 checkpoint、未停机、未删 WAL/SHM、未覆盖任何已有文件）
- **验证**：独立打开 → integrity_check **ok**、user_version **11**、users=3 / administrators=2 / feedback=1、表数 **25**
- **恢复演练**：复制至独立临时路径 → integrity ok、user_version 11、users=3 → 通过后临时文件已删除
- **生产复查**：备份操作后生产库 user_version 仍为 11、integrity ok（未受影响）
- 账户配额 104 MB / 5 GB（面板），备份 <1 MB，空间充足

## 3. AI_KEY_ENCRYPTION_SECRET 配置 ✅

- 本地 `node:crypto.randomBytes(32)` 生成、Base64 编码，经 **SSH stdin 管道**写入 `.env`（密钥不曾在命令行参数、shell 历史、文件、日志或聊天中出现）。
- **验证**（仅存在性/格式，无明文）：出现 1 次、长度 44、合法 base64(32B) 格式、与 `IP_SALT`/`FORM_SECRET` 值不同、`.env` 原 699B 内容 SHA 未变、17 个变量全部可解析（无 malformed）、权限 **600**。
- 配置前已备份 `.env` → `/workspace/backups/nexora-test.env.pre-aikey-20261231-065944`（600 权限）。
- **执行中异常（已完全恢复）**：
  1. 首次写入因 heredoc/管道 stdin 冲突，误将脚本尾部文本追加进 `.env`（699→1596B）→ 从备份精确恢复（SHA 比对一致）。
  2. 第二次写入漏掉变量名前缀（裸 base64 行）→ 再次从备份恢复后正确追加。两次瞬态写入均被完整回退；密钥本身全程未泄露。
- **应用已实际读取**：`getHealth()` 返回 `encryption_configured: true`（无需重启——应用在密钥配置后的首次冷启动加载）。
- ⚠️ **请您通过自己的 SSH 会话独立保管该密钥的恢复副本**（一经投产不可更换，否则已存 Provider Key 将无法解密）。

## 4. 后端部署与哈希验证 ✅

- **部署前快照**：`/workspace/backups/nexora-test-pre-ai-20261231-070250/`（660K，旧 app.js SHA `5304a281...` 留档）→ 回滚能力就绪。
- **传输**：32 个运行时文件经 tar-over-SSH 精确替换（7 修改 + 25 新增，含 4 个 Migration SQL）。
- **SHA-256 验证**：本地基准与远端实值 **32/32 全部一致**。
- **未触碰**：`.env`（仅 A3 追加 1 行）、数据库/WAL/SHM、`node_modules`（106 项）、`package.json`、`data/`。未执行 npm install（依赖零变更）。
- **迁移 v11→v15**：首次唤醒自动执行，`/health` HTTP 200（15.9s 冷启动）返回 **schemaVersion: 15**。

## 5. 迁移后数据库验证 ✅

| 项 | 结果 |
|---|---|
| user_version | **15** |
| integrity_check / foreign_key_check | ok / 0 违规 |
| 表数 | 35（25 原有 + 10 AI：`ai_providers, ai_provider_secrets, ai_models, ai_routing_policies, ai_settings, ai_usage_events, ai_request_logs, ai_conversations, ai_messages, ai_chat_quota_reservations`） |
| 业务数据 | users=3 / administrators=2 / feedback=1 —— 与迁移前完全一致 |
| AI 权限 | admin_permissions 22 条（17 原有 + 5 条 AI，**全部 owner_only=1**） |
| AI 授权 | 非 Owner 管理员的 AI 权限授予 **0 条** |

## 6. Cloudflare Pages 前端部署 ✅

- master push 触发自动构建，生产 `https://nexora.christina.dpdns.org/` 已上线新构建（`assets/index-CcLlj6PH.js`，498 KB）。
- 实测新 bundle 含 **9 处 `ai-chat`** 引用与 **`/api/admin/console/ai`** 管理接口 —— AI 前端已生效。
- 未修改任何 Cloudflare 配置；未改变生产分支设置。

## 7. NJFU Provider 配置 ✅（经应用自身服务层校验链执行）

| 配置项 | 值 |
|---|---|
| Provider | `njfu`（id=1，NJFU AI Hub，openai-compatible，**active**） |
| Base URL | `https://acm.njfu.edu.cn/aihub/api/v1`（经 SSRF 白名单校验通过） |
| 模型 | `deepseek-flash`（id=1，enabled，**非流式**；`glm-5.3` 不在白名单） |
| 默认路由 | `default_model_id=1`（无 fallback） |
| 配额默认值 | 20 请求/日/用户、200k tokens/日/用户、单请求超时 30s、max_output 2048 |

**当前安全状态（getHealth 实测）**：
`chat_enabled:false`、`scheduling_enabled:false`、`secrets_configured:0`、`encryption_configured:true` —— **AI 全面安全关闭，不可能产生任何真实 API 调用或费用**。

## 8. 执行过程中的异常与处置

| # | 异常 | 处置 | 影响 |
|---|---|---|---|
| 1 | A2 备份验证脚本表数查询返回 0（hex 字面量比较写法错误） | 修正查询重验 = **25** ✅ | 无 |
| 2 | A3 两次写入失误（stdin 冲突污染 / 缺前缀） | 两次均从 `.env` 备份精确恢复后重做，SHA 验证 | 无（密钥未泄露） |
| 3 | SSH 连接触发远端频率限制（Connection reset/reset ById），中断约 15 分钟 | 冷却后恢复；期间 HTTPS 应用服务不受影响 | 延迟 |
| 4 | scp 的 sftp `/tmp` 与 ssh shell `/tmp` 隔离（PrivateTmp） | 改用 `/workspace` 共享路径 | 无 |

## 9. 明确未执行的事项

- **NJFU 真实 API 连通性测试**：未执行（未授权 + 无 API Key）。待授权后的最小方案：1 次 `/models` 探测 + 1–2 次 `/chat/completions` 短 prompt 调用（预计消耗：极少量 token 额度）。
- **Provider API Key 录入**：等待您提供完整 API Key（控制台展示的 `sk-aihub-3d7933…` 为脱敏串）。录入通道已就绪（`POST /api/admin/console/ai/providers/1/secret`，AES-256-GCM 加密存储）。
- 未重启/停止生产进程（应用经自然冷启动加载新代码与新密钥）。
- 未删除任何备份/历史文件；未修改其他生产环境变量。

## 10. 完成标准对照

| 标准 | 状态 |
|---|---|
| Git 代码发布完成 | ✅ feature + master 双推送 |
| 备份与恢复验证成功 | ✅ SHA-256 + integrity + 恢复演练 |
| 加密密钥安全配置 | ✅（待您自留恢复副本） |
| 后端部署 + Schema v15 | ✅ 32 文件哈希一致、迁移实测通过 |
| Cloudflare 前端部署 | ✅ 新构建已上线 |
| NJFU Provider 配置 | ✅（除 API Key 待录入） |
| 非计费检查全部通过 | ✅ |
| 真实 API 测试 | ⏸ **待授权**（未执行） |

## 11. 下一步（进入 Phase 10 前）

1. 您提供完整 NJFU API Key → Owner 录入（加密存储）。
2. 您授权真实连通性测试 → 最小化验证（1–3 次请求）。
3. 测试通过后 Owner 开启 `chat_enabled` → Phase 10 生产验收。
