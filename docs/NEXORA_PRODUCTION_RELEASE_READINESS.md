# Nexora 生产发布准备报告（仅准备，未执行）

> **授权边界声明**：本报告只形成生产发布方案、备份/迁移/回滚步骤与验收清单。
> 本任务**未**修改生产数据库、生产 `.env`、LXI 后端、Cloudflare Pages 生产环境，
> **未**合并或推送 `master`，**未**触发生产部署，**未**读取或输出生产 API Key。
> 所有生产动作仍需单独明确授权。

## 1. 基线确认

- 生产前端分支：`master`（当前远端 `faf3b50`）
- 生产后端：`https://alexmike.lxi.be`，目录 `/workspace/apps/nexora-test`
- 生产数据库：`/workspace/apps/nexora-data/nexora.db`，当前 Schema **v16**，驱动 `node:sqlite`
- 本功能分支：`feature/nexora-final-completion`（代码 HEAD `b293369`），包含：
  - `feature/ai-chat-ui-ux` 的 5 笔第十八阶段 UI/UX 提交（`d137e08..881f226`）
  - `feature/ai-admin-operations-finalization` 的 AI 管理运营、全站回归修复与测试（`f44726c..e14e169`）
  - 本轮 AI 客服统一入口、生命周期/认证异常修复、移动端层级修复与稳定性测试（`7dc17fc`、`9effad9`、`b293369`）
- 目标 Schema：**v17**（新增 Migration 017，纯增量、可重复执行）
- 测试状态：后端 681/681 PASS、前端 195/195 PASS、`tsc -b --force` 0 error、`vite build` 成功、Chrome 四档精确视口交互验收 PASS（本地 API 夹具）

## 2. 生产环境文件变更清单

### 2.1 后端（部署到 LXI `/workspace/apps/nexora-test`）

新增：
- `backend/src/database/migrations/017_ai_user_quota_management.sql`
- `backend/test/ai-phase19-admin-operations.test.js`（可选，仅测试）

修改：
- `backend/src/database/index.js`（注册 v17、更新 `inspectSchema` 表清单）
- `backend/src/ai/gateway.js`（`checkUserQuota` 使用 `effectiveUserDailyQuota`）
- `backend/src/repositories/aiGateway.js`（新增 `effectiveUserDailyQuota`）
- `backend/src/repositories/aiAdmin.js`（新增筛选、P50/P95、趋势、异常、Provider 健康、用户额度仓储）
- `backend/src/services/aiAdmin.js`（统计/日志/健康扩展、用户额度服务）
- `backend/src/routes/aiAdmin.js`（新增 3 条 Owner 端点）
- `backend/src/routes/adminConsole.js`（失败审计目标映射）

### 2.2 前端（构建并发布到 Cloudflare Pages）

新增：
- `src/components/admin/ai/AiTrendChart.tsx`
- `src/pages/admin/ai/AdminAiUsers.tsx`
- `src/components/admin/ai/AiTrendChart.test.tsx`、`src/hooks/useScrollReveal.test.tsx`、`src/pages/admin/ai/AdminAiOperations.test.tsx`、`src/pages/admin/ai/AdminAiUsers.test.tsx`
- `src/components/ai/AiChatStability.test.tsx`、`scripts/browser-viewport-check.mjs`（本地验收工具）

删除：
- `src/pages/account/AiChat.tsx`（旧独立入口页，路由改为重定向到首页）

修改：
- `src/api/admin.ts`、`src/api/account.ts`（含 `ai_session_unverified` 错误码）
- `src/App.tsx`、`src/components/admin/AdminLayout.tsx`、`src/components/Navbar.tsx`、`src/pages/account/AccountDashboard.tsx`
- `src/context/AccountContext.tsx`（仅 401 确认才清空主站会话）
- `src/components/ai/AiChatDock.tsx`（单一圆形悬浮入口、退出登录卸载面板、Portal + body 滚动锁）
- `src/components/ai/AiChatPanel.tsx`（桌面历史默认收起、移动历史 `×` 返回、AI 401 权威复核、SSE 卸载中止、z-[60] 覆盖层）
- `src/components/admin/ai/AiUi.tsx`
- `src/pages/admin/ai/AdminAiDashboard.tsx`、`AdminAiStatistics.tsx`、`AdminAiLogs.tsx`、`AdminAiAccess.test.tsx`
- `src/hooks/useScrollReveal.ts`（修复 `/contact` 空白缺陷）
- `src/components/ai/AiChatPanel.test.tsx`、`src/pages/account/AiChat.test.tsx`

### 2.3 数据库迁移清单

| 版本 | 文件 | 性质 | 影响 |
| --- | --- | --- | --- |
| 017 | `017_ai_user_quota_management.sql` | 纯增量、可重复执行 | 新增 `ai_user_quota_overrides`、`ai_user_quota_adjustments` 与 3 个索引；不修改/删除历史数据，不触碰 `ai_usage_events`、`ai_provider_secrets`、`ai_messages` |

## 3. 备份要求（授权执行前必须完成）

1. 在 LXI 执行一致性备份（在线 WAL 模式使用 SQLite 备份 API 或 `.backup`）：
   - `PRAGMA integrity_check;` 必须为 `ok`
   - `PRAGMA foreign_key_check;` 必须为空
   - 记录 `PRAGMA user_version;`（应为 16）
2. 将备份文件存至 `/workspace/apps/nexora-data/backups/nexora-v16-<UTC时间戳>.db`，并计算 SHA256 留档。
3. 打包当前 `/workspace/apps/nexora-test` 后端代码目录作为代码回滚点。
4. 记录并保留当前生产 `.env` 的权限与文件大小；**不得读取或输出其中密钥值**。

## 4. 环境变量变更要求

**无新增、无修改、无删除**。特别是：
- `AI_KEY_ENCRYPTION_SECRET`：保持不变，不得重新生成或轮换。
- Provider 配置与 API Key 由 Admin AI Dashboard 管理，本次不修改。
- 如部署脚本需要确认，仅比对变量名清单与文件权限，不回显变量值。

## 5. 建议部署顺序（需单独授权后执行）

1. 冻结写入窗口（低峰期），完成第 3 节备份并校验 SHA256。
2. 上传上述后端文件到 `/workspace/apps/nexora-test`；逐文件核对 SHA256。
3. 重启后端服务；启动日志应出现 `[db] applied migration 17 (Owner-managed per-user AI quota overrides and adjustment audit)`。
4. 检查 `/health` 与 `GET /api/admin/console/ai/health`（Owner 会话）：状态与既有配置一致、无 500。
5. 合并单一 `feature/nexora-final-completion` 到 `master` 并推送，触发 Cloudflare Pages 构建（已包含第十八阶段 UI/UX 与本轮全部修复）。
6. 校验 CF Pages bundle 包含新端点路径 `/api/admin/console/ai/users` 与 `/quota-adjustments`。
7. 执行第 6 节验收清单；观察 24 小时错误率与延迟。

## 6. 健康检查与验收步骤

- **基础**：`GET /health` 200；`PRAGMA user_version = 17`；`PRAGMA integrity_check = ok`；`foreign_key_check` 为空。
- **权限**：Owner 可访问 `/api/admin/console/ai/statistics?range=7d`、`/health`、`/logs`、`/users`；普通 Admin 与 Impersonation 会话访问上述端点均 403；错误 CSRF 写请求 403。
- **统计口径**：`summary.token_basis_consistent === true`；`period.timezone === "UTC"`；P50/P95 不为 0 或虚构值；空数据时前端展示空状态。
- **隐私**：`/logs` 与 `/users/:id/quota` 响应不含任何对话正文、API Key、Cookie、Session、CSRF 或堆栈。
- **额度**：在 Owner 界面做一次带唯一 `idempotency_key` 的小额调整，验证 `ai_user_quota_adjustments` 与 `admin_audit_log` 各新增 1 条、`ai_usage_events` 行数不变；重复同键提交返回 `idempotent_replay: true`。
- **Chat 回归**：普通 Chat 与 SSE 流式各 1 次（如授权真实 API 调用），确认首个 Token 延迟、落库、Reservation Commit、Usage Event 单点记账；Stop 取消后 Reservation 正确释放。
- **UI**：1440 / 1280 / 768 / 390 四档宽度本地真实 Chrome 验收已完成（PASS，使用本地 API 夹具）；生产真实登录态目视检查仍需在生产授权后执行。重点验证：顶部无 AI Chat 入口、唯一圆形悬浮按钮、桌面历史可收起、移动历史 `×` 返回、移动端关闭按钮不被导航栏遮挡、退出登录后窗口关闭且不删服务端历史。

## 7. 回滚方案

1. **应用回滚（不涉及数据库）**：恢复上一版后端代码目录并重启；前端在 Cloudflare Pages 回滚到上一成功部署。v17 新增表为纯增量，旧版代码不读取它们，因此可安全共存。
2. **数据库回滚（仅在确认需要撤销迁移时）**：
   - 停止后端写入；
   - 使用第 3 节 v16 一致性备份恢复 `/workspace/apps/nexora-data/nexora.db`（保留 `-wal`/`-shm` 处理说明，避免覆盖活跃 WAL）；
   - 校验 `PRAGMA user_version = 16`、`integrity_check = ok` 与关键表行数；
   - 恢复旧版后端并重启。
3. **不得**通过删除表、删改审计记录或手工改 `ai_usage_events` 来回滚。

## 8. 风险说明

- **Schema 版本跃迁**：生产 v16 → v17 由启动自动迁移；若数据库只读或权限不足，服务将启动失败并保留 v16，需按备份方案处理。
- **Owner 额度覆盖生效**：新覆盖额度会立即影响 Gateway 配额校验；评审调整值时应避免误将全局默认值设得过低。
- **前端包体**：主 JS chunk 540.31 kB（gzip 136.07 kB）超过 Vite 500 kB 提示阈值，属既有特征，不影响功能。
- **真实 Provider 费用**：新增健康检查不自动调用 Provider，仅 Owner 主动点击测试会发起低成本 `/models` 探测；本次未发起任何真实请求。
- **未在本轮验证的生产项**：真实 Owner/用户生产登录态浏览器目视检查、真机软键盘弹起、生产迁移执行与真实 E2E 验收，均需在生产授权后完成。
