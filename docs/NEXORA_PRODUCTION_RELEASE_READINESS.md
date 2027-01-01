# Nexora 生产发布准备报告（仅准备，未执行）

> **授权边界声明**：本报告只形成生产发布方案、备份/迁移/回滚步骤与验收清单。
> 本轮**未**修改生产数据库、生产 `.env`、LXI 后端、Cloudflare Pages 生产分支，
> **未**合并或推送 `master`，**未**触发发布，**未**读取、生成或输出生产 API Key。
> 所有生产动作仍需单独明确授权后执行。
> 状态：**PENDING（等待生产授权）**，本地验证已通过。

## 1. 基线（本地已核实 / 生产为历史记录）

- 本地分支：`feature/nexora-final-completion`，基线 HEAD `7ee74a3`，本轮代码提交 `15e8132`（另有文档提交）。
- 本地领先 `master`：基线时 14 个提交 + 本轮 2 个提交（代码 + 文档）；**未合并、未推送**。
- 生产前端分支：`master`（历史记录 `faf3b50`）；生产后端 `https://alexmike.lxi.be`（目录 `/workspace/apps/nexora-test`）；生产数据库 `/workspace/apps/nexora-data/nexora.db`（历史记录 Schema **v16**，`node:sqlite`）。本轮未访问生产，部署前须重新确认实际版本与运行状态。
- 目标 Schema：**v18**（包含 v17 与 v18 两个增量迁移）。
- 本地验证状态：后端 714/714 PASS、前端 207/207 PASS、`tsc -b --force` 0 error、`vite build` 成功、Chrome 四档视口（Admin 12 项 + Chat 4 项）PASS。

## 2. 本轮变更清单（提交 `15e8132`）

### 2.1 后端新增
- `backend/src/database/migrations/018_ai_support_knowledge_and_quota_ledger.sql`
- `backend/src/ai/knowledge.js`、`knowledgeTokenizer.js`、`quota.js`、`usage.js`
- `backend/src/repositories/aiKnowledge.js`、`aiQuota.js`
- `backend/src/routes/aiSupportAdmin.js`、`backend/src/services/aiSupportAdmin.js`
- 测试：`backend/test/ai-phase20-knowledge-admin.test.js`、`ai-phase20-quota-ledger.test.js`、`ai-phase20-migration-recovery.test.js`

### 2.2 后端修改
- `backend/src/database/index.js`（注册 v18、更新 `inspectSchema` 表清单、导出 `applyMigrations` 供迁移测试）
- `backend/src/ai/chatRecovery.js`（恢复结算沿用 usage_source）
- `backend/src/ai/gateway.js`、`backend/src/ai/adapters/openaiCompatible.js`（额度守卫与 usage 归一化配合）
- `backend/src/middleware/errorHandler.js`（错误响应携带 `retryAfterSeconds` / `quota` / `debtRecovery`）
- `backend/src/repositories/aiGateway.js`、`aiChat.js`、`adminPermissions.js`
- `backend/src/routes/aiAdmin.js`（挂载支持管理子路由）、`aiChat.js`（`GET /chat/quota`）、`adminConsole.js`（审计目标映射）
- `backend/src/services/aiChat.js`（支持规划、准入/结算、稳定错误码）
- `backend/src/config/index.js`（相关配置）
- 同步既有测试的 schema 版本/权限计数/设置计数/上下文预算断言

### 2.3 前端新增
- `src/pages/admin/ai/AdminAiKnowledge.tsx`、`AdminAiSupport.tsx`、`AdminAiQuota.tsx`
- 测试：`AdminAiKnowledge.test.tsx`、`AdminAiSupport.test.tsx`、`AdminAiQuota.test.tsx`、`src/components/ai/AiChatPanelQuota.test.tsx`
- 本地验收脚本：`scripts/browser-ai-admin-viewport-check.mjs`

### 2.4 前端修改
- `src/api/admin.ts`（Phase 20 类型与端点）、`src/api/account.ts`（额度快照、错误码、`aiChatQuota`）
- `src/components/ai/AiChatPanel.tsx`（额度条、欠额/阻塞文案、发送禁用、自动刷新、错误映射）
- `src/components/admin/AdminLayout.tsx`（3 个 Owner-only 导航项）、`src/App.tsx`（3 个路由）
- `scripts/browser-viewport-check.mjs`（增加额度条夹具与布局检查）

### 2.5 文档
- `docs/NEXORA_AI_KNOWLEDGE_BASE_REPORT.md`
- `docs/NEXORA_AI_QUOTA_LEDGER_REPORT.md`
- `docs/NEXORA_AI_ADMIN_OPERATIONS_REPORT.md`
- `docs/NEXORA_FINAL_REGRESSION_REPORT.md`
- `docs/NEXORA_PRODUCTION_RELEASE_READINESS.md`（本文件）
- `docs/NEXORA_AI_PLATFORM_IMPLEMENTATION_PROGRESS.md`

### 2.6 迁移清单

| 版本 | 文件 | 性质 | 影响 |
| --- | --- | --- | --- |
| 017 | `017_ai_user_quota_management.sql` | 纯增量 | `ai_user_quota_overrides`、`ai_user_quota_adjustments` + 索引（若生产仍为 v16 则先执行） |
| 018 | `018_ai_support_knowledge_and_quota_ledger.sql` | 纯增量、单事务 | 6 张新表、12 个新索引、`ai_chat_quota_reservations` +6 列、`ai_usage_events` +1 列、旧 overrides 复制为 custom 策略、6 个 Owner-only 权限、2 个设置、10 篇文章、63 条规则；**不删表、不改历史行、不触碰 `ai_messages` 内容、不写/改 `ai_usage_events` 历史值** |

## 3. 备份要求（授权执行前必须完成）

1. 在 LXI 以 SQLite 一致性方式备份（在线 WAL 下用备份 API / `.backup` / `VACUUM INTO`，不要只复制活动主文件而丢弃 `-wal`）：
   - `PRAGMA integrity_check;` 必须为 `ok`；
   - `PRAGMA foreign_key_check;` 必须为空；
   - 记录 `PRAGMA user_version;` 与关键表行数（`users`、`ai_usage_events`、`ai_chat_quota_reservations`、`ai_messages`）。
2. 备份文件存至 `/workspace/apps/nexora-data/backups/nexora-<原版本>-<UTC时间戳>.db` 并记录 SHA256。
3. 打包当前 `/workspace/apps/nexora-test` 后端代码目录作为代码回滚点。
4. 记录生产 `.env` 的权限/大小/变量名清单；**不得读取或输出密钥值**。

## 4. 环境变量

无新增、无修改、无删除。特别是：
- `AI_KEY_ENCRYPTION_SECRET` 保持不变，不得重新生成或轮换；
- Provider 配置/API Key 由 Admin 控制台管理，本轮不修改；
- 新增业务配置（`quota_timezone`、`support_prompt_enabled` 等）由 Migration 018 写入 `ai_settings`，默认 `UTC` / `false`。

## 5. 建议部署顺序（需单独授权）

1. 冻结写入窗口（低峰期），完成第 3 节备份并校验 SHA256 与完整性。
2. 上传提交 `15e8132` 中的后端文件到 `/workspace/apps/nexora-test`，逐文件核对 SHA256；不覆盖生产 `.env`。
3. 重启后端服务；启动日志应依次出现 `[db] applied migration 17 …`（如当前为 v16）与 `[db] applied migration 18 (Support knowledge base, dual-bucket quota policy and token debt ledger)`；若任一迁移失败，进程应拒绝启动且 `user_version` 保持原值（每个迁移单事务）。
4. 校验 `/health`、`PRAGMA user_version = 18`、`integrity_check = ok`、`foreign_key_check` 为空。
5. 前端：合并/发布 `feature/nexora-final-completion` 到生产分支（触发 Cloudflare Pages 构建）。**该合并与发布需另行授权**。
6. 校验生产前端 bundle 包含新路由与端点路径；校验 `/admin/ai/knowledge`、`/admin/ai/support`、`/admin/ai/quota` 仅 Owner 可见。
7. 执行第 6 节验收清单并观察 24 小时错误率、延迟与 429/503 比例。

## 6. 健康检查与验收步骤

- **基础**：`GET /health` 200；`user_version = 18`；`integrity_check = ok`；`foreign_key_check` 空；`ai_knowledge_articles = 10` 篇 published、`ai_scope_rules = 63`、`admin_permissions = 28`。
- **权限**：Owner 可访问 `/api/admin/console/ai/support/overview`、`/knowledge/articles`、`/scope-rules`、`/quota/global`、`/quota/debts`、`/quota/users`；普通 Admin 与 Impersonation 访问均 403；错误 CSRF 403；`ai.quota.waive` 独立拒绝普通 Admin。
- **知识库**：Admin 检索测试（不调用 Provider）验证 off-topic 拒绝、handoff 回复、知识命中；新建 draft 不可检索，发布后立即可检索，停用后立即消失；编辑/删除有审计记录。
- **双水桶与欠额**：`GET /api/ai/chat/quota` 返回正确额度日（UTC 或已配置时区）与重置时间；一次真实 Chat/SSE 请求后 `requests.used +1`、usage 记 1 条、Token 扣减正确；SSE delta 不重复计数；超额度请求完整完成并产生次日 `debt_opening`；次日 `auto_repay` 记录出现。
- **用户端面板**：显示剩余请求/Token 与重置时间；欠额时显示欠额与预计恢复时间（非普通每日刷新）；被禁止时发送按钮禁用且提示原因。
- **隐私**：错误与日志响应不含对话正文、API Key、Cookie、Session、CSRF、系统提示词或堆栈；管理端只显示 `u#<id>`。
- **真实登录态**：生产授权后用真实 Owner 与普通用户各做一次界面验收（1440/1280/768/390）；真机移动端检查软键盘与安全区。

## 7. 回滚方案

1. **应用回滚（不涉及数据库）**：恢复上一版后端代码目录并重启；前端在 Cloudflare Pages 回滚到上一成功部署。v17/v18 为纯增量表/列，旧代码不读取它们，可安全共存（但旧代码的 AI 用量将回到旧规则，新表数据保留）。
2. **数据库回滚（仅在确认必须撤销迁移时）**：
   - 停止后端写入；
   - 用第 3 节一致性备份恢复 `/workspace/apps/nexora-data/nexora.db`（同时清理/处理 `-wal`、`-shm`，避免旧 WAL 覆盖恢复文件）；
   - 校验 `user_version` 恢复为原版本、`integrity_check = ok`、关键表行数一致；
   - 恢复旧版后端并启动。
3. **禁止**通过删表、删改审计记录、手改 `ai_usage_events` 或删除欠额/账本记录来“回滚”。

## 8. 风险与注意事项

| 风险 | 说明与缓解 |
| --- | --- |
| 迁移期间启动失败 | 每个迁移单事务；失败即回滚并拒绝启动，`user_version` 不变；修复后重启可重试（已有测试覆盖部分失败回滚与重试） |
| 生产当前版本不确定 | 部署前重新确认 `user_version`（可能为 v16 或 v17）；v16 → v18 会连续执行 017 与 018，步骤 3 日志应体现两行 |
| 欠额阻塞真实用户 | `ai_token_debt` 期间用户无法新发请求直至每日额度偿还；上线前 Owner 可在 `/admin/ai/quota` 查看欠额列表、调整或豁免（需原因与审计）；建议上线前与客服同步口径 |
| 时区变更边界 | `quota_timezone` 默认 UTC；上线后修改时区可能产生一个边界账期日，属可审计行为，建议固定时区后再开放 |
| 知识错误/不准确 | 只有 published 文章可见；Owner 可通过检索测试与预览核对，必要时立即停用/编辑，即时生效 |
| 估算 usage 偏差 | 无 Provider usage 时按估算入账并标注 `usage_source`，可通过人工调整补偿 |
| 前端包体 | `index-*.js` 约 601 kB（gzip 148 kB），Vite 提示 >500 kB；属既有特征，不影响功能，可后续单独做代码分割 |
| 真实 Provider 费用 | 本轮未调用真实 API；上线后验收Chat 会产生少量真实 token 费用，需业务确认 |
| 多实例部署 | 额度与结算依赖 SQLite 单写者事务；部署架构需保持单实例后端，与现状一致 |

## 9. 需单独授权后才能执行的动作

- 推送 `feature/nexora-final-completion` 到远端 / 合并 `master` / 触发 Cloudflare Pages 生产构建；
- 在生产数据库执行 Migration 017/018（启动即自动执行）；
- 重启 LXI 生产后端、修改生产 `.env` 或 Provider 配置；
- 使用真实 Provider 进行生产端到端验收（产生费用）。
