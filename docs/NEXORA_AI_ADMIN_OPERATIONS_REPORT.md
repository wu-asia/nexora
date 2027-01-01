# Nexora AI 管理与运营报告

> 对应分支：`feature/nexora-final-completion`；代码提交：`15e8132`（基线 `7ee74a3`）
> 覆盖已有 Admin AI 后台（Provider/模型/路由/密钥/日志/统计/用户额度）与本轮新增的**知识库、提示词/范围规则、双水桶额度与欠额运营**。
> 本报告仅覆盖本地开发、测试与发布准备；**未执行任何生产环境变更**。
> 结论：**COMPLETE（本地实现与验证范围内）**。

## 1. 架构与安全原则

- **AI 管理权限仅 Owner 拥有**：所有 `/api/admin/console/ai/*` 路由继承现有中间件链 `requireAdminSession → requirePasswordCurrent → applyImpersonation → requireImpersonationWritable → requireAdminCsrf`，并叠加 `requireOwner` 与对应 `ownerOnly` 权限键。普通 Admin、Impersonation 会话一律 403。
- **权限目录**：在既有 22 个权限基础上新增 6 个 Owner-only 键（共 28 个）：
  - `ai.knowledge.view`、`ai.knowledge.manage`
  - `ai.prompt.manage`
  - `ai.quota.view`、`ai.quota.manage`、`ai.quota.waive`（欠额豁免独立权限）
- **对话正文默认私密**：管理查询只读 `ai_request_logs`、`ai_usage_events`、`ai_chat_quota_reservations`、`ai_token_*`、`ai_knowledge_articles` 等运营表；不读取/返回 `ai_messages.content`、邮件、Cookie、Session、CSRF、API Key 或堆栈。用户只以脱敏 `u#<id>` 展示。
- **不以调整伪造消费**：额度人工调整写 `adjustment_tokens` + 账本 `admin_adjust`；豁免写 `waived_tokens` + 账本 `debt_waiver`；绝不写/改 `ai_usage_events`。
- **密钥安全**：未读取、输出、复制或修改生产 API Key 与 `AI_KEY_ENCRYPTION_SECRET`；Provider 密钥仅展示服务端 `key_hint`。
- **全部写操作审计**：复用 `admin_audit_log`，并在 `routes/adminConsole.js` 增加新审计目标映射；CSRF 校验与失败处理沿用现有机制，不破坏 Admin 生命周期、Session、Audit、Impersonation。

## 2. 已有 AI 管理能力（保留并回归通过）

- AI Dashboard 统计（请求/成功/失败/超时/取消、成功率、P50/P95 延迟、Token 口径一致性 `token_basis_consistent`、按模型/错误类别/日期明细、时间范围与 UTC 口径）。
- 趋势分析与无依赖 SVG 趋势图；Provider 健康状态由既有日志推导，不自动探测 Provider、不产生 Token 费用。
- Provider / 模型 / 路由 / API Key 管理、请求日志与统计、用户额度覆盖与调整审计（Phase 19 能力保留，回归测试通过）。

## 3. 本轮新增 Admin API（`routes/aiSupportAdmin.js` + `services/aiSupportAdmin.js`）

### 3.1 知识库与支持治理

| 方法与路径（前缀 `/api/admin/console/ai`） | 能力 |
| --- | --- |
| `GET /support/overview` | 概览：知识计数/分类/索引词数、提示词状态、规则统计、全局额度、生效验证（不返回文章正文或密钥） |
| `GET /knowledge/articles` | 列表：status / category / q 筛选、分页、计数、分类统计 |
| `GET /knowledge/articles/:id` | 文章详情 |
| `POST /knowledge/articles` | 新建（slug 唯一、字段校验；创建后立即建索引） |
| `PUT /knowledge/articles/:id` | 编辑（内容变更重建索引） |
| `DELETE /knowledge/articles/:id` | 删除（级联删除索引词） |
| `GET /knowledge/articles/:id/preview` | 预览 Chat 实际注入的参考块及字符数 |
| `POST /knowledge/retrieval-test` | 检索测试：执行真实 `planSupportResponse`（不调用 Provider），返回分类/动作/是否调用 Provider/原因/命中词/引用 |
| `GET/POST/PUT/DELETE /scope-rules[...]` | `allow_keyword / off_topic_keyword / handoff_keyword` 规则增删改，重复规则拒绝 |
| `GET/PUT /support/prompt` | 读取内置提示词与 Owner 覆盖（启用/停用/长度校验） |

### 3.2 全局额度、用户与欠额运营

| 方法与路径 | 能力 |
| --- | --- |
| `GET /quota/global` | 全局每日请求/Token、全局请求上限、单次 max_output_tokens、时区、AI 开关、状态计数、未清欠额汇总、可选时区列表 |
| `PUT /quota/global` | 修改全局默认（校验 IANA 时区/正整数/开关），返回 changes，立即生效；继承用户自动采用，不清零任何历史欠额 |
| `GET /quota/debts` | 欠额用户列表：未清欠额、期初欠额、额度、当日已用、策略、阻塞原因、预计清偿天数、最近日期；汇总与分页 |
| `GET /quota/users` | 用户额度列表：按 all/debt/blocked/inherit/custom/unlimited/disabled 过滤 + 搜索 + 分页；每行含策略、有效额度、今日请求/Token、余额、欠额、阻塞与恢复估计 |
| `GET /quota/users/:id` | 用户详情：策略视图、当日快照、欠额统计、每日桶（allowance/debt/usage）、append-only 账本、最近预留（含 `request_id`、`charged_tokens`、`usage_source`、结算时间） |
| `PUT /quota/users/:id/policy` | 设置策略：inherit / custom（可只覆盖请求或 Token 维度）/ unlimited / disabled；记录 `policy_change` 账本与审计；历史欠额保留 |
| `POST /quota/users/:id/token-adjustments` | 调整**当前可用** Token（正负非零整数 + 原因 3–300 + 幂等键）；重复键幂等重放 |
| `POST /quota/users/:id/waive-debt` | 人工免除欠额（原因必填、金额可不传或传正整数且封顶实际欠额）；幂等键；`ai.quota.waive` 独立权限 + 审计 |

语义边界明确区分：**调整每日额度**（`policy`，影响当前/后续账期发放）≠ **调整当前可用额度**（`token-adjustments`，只改当日桶 `adjustment_tokens`）≠ **人工偿还/豁免欠额**（`waive-debt`，只写 `waived_tokens`，需原因）。

## 4. Admin 前端页面（React + Tailwind，沿用现有暗色风格与 `AiUi.tsx` 组件）

- 路由（`src/App.tsx`，均包裹 `AdminAiGuard` 与 `AdminLayout`）：
  - `/admin/ai/knowledge` → `AdminAiKnowledge.tsx`：4 张统计卡、筛选表单、文章表格（状态/审核/来源版本/优先级/更新时间、Edit / Preview / Publish 或 Disable / 删除二次确认）、分页、新建/编辑表单、参考预览卡片、检索测试卡片。
  - `/admin/ai/support` → `AdminAiSupport.tsx`：4 张概览卡、内置提示词只读 + Owner override 编辑/启用/清除、新增范围规则表单、按 kind 分组的规则列表（Disable/Enable、删除二次确认）。
  - `/admin/ai/quota` → `AdminAiQuota.tsx`：全局额度表单（含时区 datalist、AI 开关）、欠额汇总表（Inspect）、用户额度筛选表（Inspect/Selected、分页）、用户详情卡、三列操作卡（Set quota policy / Adjust today's available tokens / Waive token debt，均带原因/幂等键）、四个明细卡（每日桶、账本、最近预留、每日欠额历史与自动偿还/豁免/调整）。
- 导航：`AdminLayout.tsx` 的 `LINKS` 追加 3 个 Owner-only 条目（`ai.knowledge.view` / `ai.prompt.manage` / `ai.quota.view`，分组 `AI management`）；普通 Admin 与 Impersonation 不显示；直达 URL 仍受 `AdminAiGuard` 与后端双重拒绝。
- API 客户端：`src/api/admin.ts` 新增 Phase 20 类型与全部调用函数；`AdminErrorCode` / `MESSAGES` 补充新错误码文案（`ai_user_disabled`、`ai_token_debt`、`ai_quota_tokens`、`slug_exists`、`rule_exists`、`no_outstanding_debt`、`unlimited_has_no_debt`、`policy_not_applicable` 等）。

## 5. 用户端额度体验（`AiChatPanel.tsx` + `api/account.ts`）

- 新增 `GET /api/ai/chat/quota`（`aiChat.getMyQuota`），返回服务端权威快照：`quota_day/timezone/resets_at/retry_after_seconds/policy_mode/requests{used,limit,remaining,unlimited}/tokens{used,allowance,balance,remaining,debt,unlimited}/blocked{reason}/recovery/chat_enabled/can_send`。
- `AiChatPanel` 在输入区上方展示 `QuotaStrip`：`Requests left X / Y`、`Tokens left X / Y`、`Resets …`（unlimited 显示 unlimited）；存在欠额时单独提示（含 `recovery` 天数与预计恢复时间，并明确 “This is not a normal daily reset”）；被禁止时提示原因（`user_disabled` / 请求额度 / Token 耗尽 / 欠额）并禁用发送；到达 `resets_at` 自动刷新；每次成功/失败后用响应中的 `quota` 或重新拉取同步，不依赖前端本地扣减。
- 错误映射：`ai_user_disabled` 403（不可重试）、`ai_token_debt` 429（含欠额、预计恢复时间与“不是普通每日刷新”说明）、`ai_quota_tokens` 429（重置时间）、`ai_global_quota_exceeded` 503、默认 `ai_quota_exceeded` 429（按 snapshot 区分请求/Token 上限）；响应与错误均不暴露内部细节。
- 不破坏现有布局：桌面与移动端均适配，四档视口（1440/1280/768/390）真实浏览器验证通过（详见回归报告）。

## 6. 权限、审计与安全检查

| 检查项 | 结果与证据 |
| --- | --- |
| 未登录 / 普通 Admin / Impersonation / 错误 CSRF | 新端点全部 401/403 拒绝；knowledge 测试 02、quota 测试与 `ai-phase19-admin-operations.test.js` 覆盖 |
| 欠额豁免独立权限 | 普通 Admin 调 `waive-debt` 返回 403（quota 测试断言） |
| IDOR / 越权 | 用户维度接口按 `:id` 查询但仅 Owner 且只返回脱敏 `u#id` 与运营数据；用户 Chat 端点始终按 session `user_id` 限定 |
| SQL 注入 | 全部参数化绑定；排序/过滤字段白名单 |
| XSS | 新页面均为 React 文本渲染，无 `dangerouslySetInnerHTML` |
| 审计 | 知识 CRUD、规则、提示词、全局额度、用户策略、Token 调整、欠额豁免均写 `admin_audit_log`（含原因与操作者）；测试断言审计行与原因 |
| 敏感数据 | 概览/列表/详情响应不含文章正文（概览）、密钥、Cookie、Session、CSRF、提示词原文（概览只返回长度）；错误响应不含堆栈 |
| 速率/并发 | 管理端写操作幂等键 + SQLite 事务；Chat 端沿用既有速率限制与额度事务 |

## 7. 验证结果

- 后端：`ai-phase20-knowledge-admin.test.js` 12/12、`ai-phase20-quota-ledger.test.js` 17/17、`ai-phase20-migration-recovery.test.js` 4/4 全部 PASS；后端全量 **714/714 PASS**。
- 前端：新增 `AdminAiKnowledge.test.tsx`（3）、`AdminAiSupport.test.tsx`（3）、`AdminAiQuota.test.tsx`（3）、`AiChatPanelQuota.test.tsx`（3）全部 PASS；前端全量 **207/207 PASS**；`npx tsc -b --force` 0 error；`npm run build` 成功。
- 真实浏览器（Chrome Headless + CDP，本地 `vite preview` + 本地 API 夹具）：3 个新页面 × 4 档视口 12/12 通过——无页面横向溢出、无越界元素、关键数据与标题可见；Chat 面板 4/4 视口通过——额度条位于面板内、无溢出、历史抽屉与关闭行为正常。

## 8. 已知限制

- 知识检索为词项加权匹配（非向量语义）；可通过标签/关键词规则或文章内容调整。
- 概览与列表不返回文章正文/提示词原文（设计如此）；编辑时按 id 读取单篇。
- 未新增全站国际化、语言切换或大规模重构；保持既有页面与交互不变。
- 浏览器验收使用本地夹具，未使用生产 Owner 凭据；生产真实登录态验收需授权后执行。
