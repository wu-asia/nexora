# Nexora AI — Phase 7：Release Readiness 发布就绪审查报告

- 日期：2026-12-31
- 审查性质：只读（允许读取、分析、独立数据库副本测试、生成报告）
- Git HEAD：`79ce9ee`（`feature/ux-completion`，与 `origin/feature/ux-completion` 一致）
- 生产环境：未修改、未部署、未连接；生产数据库仍为 v11
- 本阶段未执行：commit / push / merge / git reset / git clean / 生产 Migration / 真实付费 API 调用

---

## 1. Git 发布基线

只读检查结果（`git status` / `git diff` / `git diff --stat` / `git log` / 分支关系）：

- 分支：`feature/ux-completion`，与远程同步；`origin/master` 为 `7bcfa20`（PR #2 合并点，生产发布基线 8300f46 已在 master）。
- 已修改未暂存：24 个文件（+787 / -38）。
- 未跟踪：AI 后端模块、4 个迁移、AI 测试、AI 文档，以及大量历史遗留 docs（见第 2 节 E 类）。
- 本地工作副本与生产 LXI 的关系：生产已通过带外热修部署 `%2D` 路径修复，Git 中对应变更为 `backend/src/app.js`（未提交）。提交后 Git 才会与生产代码对齐。

### 特别检查项逐项结论

| 检查项 | 状态 | 说明 |
|---|---|---|
| `backend/src/app.js` | 已修改（+19） | 仅新增：`%2D` 路径解码中间件（生产热修的 Git 对应物）+ `/api/ai` 路由挂载。无其他行为变更 |
| `backend/test/proxy-path-normalization.test.js` | 新增（未跟踪） | 专测 `%2D` 解码：path 解码、query 不动、originalUrl 不变 |
| Migration 012–015 | 新增（未跟踪） | 4 个 additive 迁移，详见第 3 节 |
| AI Gateway（backend/src/ai/） | 新增 | gateway/routingEngine/providerManager/modelManager/configCache/snapshot/errors/chatConcurrency + adapters |
| NJFU Adapter | 新增 | `adapters/openaiCompatible.js`（保守参数白名单）；`anthropicCompatible.js` 为占位 |
| Admin AI API | 新增 | routes/aiAdmin.js + services/aiAdmin.js + repositories/aiAdmin.js，挂载于 adminConsole 中间件链 |
| 用户 Chat API | 新增 | routes/aiChat.js + services/aiChat.js + repositories/aiChat.js，requireUserSession/Origin/CSRF |
| 前端 AI Chat | 新增 | src/pages/account/AiChat.tsx + src/components/ai/SafeMarkdown.tsx（无 dangerouslySetInnerHTML） |
| Admin AI 管理界面 | 新增 | src/pages/admin/ai/ 7 页面 + AdminAiGuard + AiUi；api/admin.ts +15 函数 |

### 变更分类

- **A. 生产热修**（1 项）
  - `backend/src/app.js` 中 `%2D` 解码中间件（生产已带外修复，需提交使 Git 与生产一致）。
  - `backend/test/proxy-path-normalization.test.js`（热修的配套测试）。
- **B. AI 新功能**（后端 + 前端）
  - 后端：`backend/src/ai/`（9 文件）、migrations 012–015、repositories/routes/services 6 个 AI 文件、`utils/aiKeyEncryption.js`、`utils/aiUrlGuard.js`。
  - 后端修改：`config/index.js`（+92 AI 配置）、`database/index.js`（迁移注册+inspectSchema）、`userSession.js`（导出 `userOriginAllowed`，行为不变）、`adminPermissions.js`（+5 ownerOnly 权限）、`adminConsole.js`（挂载 `/ai` + 审计失败动作）、`backend/.env.example`、`deploy/env.production.example`。
  - 前端：`src/pages/admin/ai/`（8 文件含测试）、`src/components/admin/ai/`、`src/components/ai/`、`AdminAiGuard.tsx`、`AiChat.tsx`；修改：`App.tsx`、`Navbar.tsx`、`AdminLayout.tsx`（AI 导航分组 + ownerOnly 过滤）、`AccountDashboard.tsx`、`api/admin.ts`、`api/account.ts`。
- **C. AI 测试**
  - 新增：`backend/test/ai-*.test.js` 12 个（含 phase6-release-audit 13 项审计）。
  - 修改的 11 个既有测试：均为断言适配（`LATEST_VERSION` 11→15、Owner 权限数 17→22），无逻辑变更。
  - 前端：`SafeMarkdown.test.tsx`、`AiChat.test.tsx`、`AdminAiAccess.test.tsx`。
- **D. 文档**
  - `docs/NEXORA_AI_PHASE2~6` 共 10 份（Phase 7 本报告即第 11 份）。
- **E. 其他历史遗留文件（约 40 份未跟踪 docs）**
  - `NEXORA_LXI_PHASE4_1_BATCH*`、`G1/G2/G7/G3/G8` 系列、`ADMIN_PASSWORD_*`、`FINAL_*` 等——均为此前阶段的验收/审计报告，一直未纳入 Git。
  - **按要求不清理、不删除**。建议未来单独决定是否入库（例如仅保留最终 handoff 类）。

---

## 2. Migration 012–015 审查

逐一读取完整 SQL 后的结论（以生产 v11 为起点的完整链 v11→v12→v13→v14→v15）：

| 迁移 | 内容 | DROP TABLE | DROP COLUMN | 数据删除 | 不可逆操作 | 用户/管理员/工单数据修改 |
|---|---|---|---|---|---|---|
| 012 | 9 张 AI 表 + 5 条 ownerOnly 权限 + 6 条默认设置 | 无 | 无 | 无 | 无 | 无 |
| 013 | ai_providers 3 列（provider_type/enabled/timeout_ms）+ 2 设置 | 无 | 无 | 无 | 无（仅 ADD COLUMN，默认值填充） | 无 |
| 014 | ai_request_logs/ai_usage_events 加 request_id + 防重复计费唯一部分索引 | 无 | 无 | 无 | 无 | 无 |
| 015 | conversations.public_id 回填、messages.request_id、额度预留表 + 1 设置 | 无 | 无 | 无 | 015 的 UPDATE 仅回填新增列 | 无 |

### 十项审查结论

1. **前置条件**：仅 005 有 precheck（用户名大小写冲突，012–015 无需）；012–015 均要求前置版本存在对应表/列，按顺序执行天然满足。
2. **后置条件**：`user_version` 依次 +1，`inspectSchema()` 期望表清单已含 9 张 AI 表。
3. **DROP TABLE**：无。
4. **DROP COLUMN**：无。
5. **数据删除**：无。
6. **不可逆操作**：无。唯一 UPDATE（015 回填 public_id）只填充新增的 NULL 列，不影响既有数据。
7. **users / administrators / feedback 等既有数据**：零修改（012 权限 INSERT 为追加；`updated_by_admin_id` 仅外键引用，不动数据）。
8. **事务处理**：迁移运行器将 `exec(sql)` 与 `user_version` 赋值包在同一个事务（`database/index.js` applyMigrations），任一失败整体回滚。
9. **重复执行安全**：`CREATE TABLE/INDEX IF NOT EXISTS` + `INSERT OR IGNORE`；按 `user_version` 跳过已应用迁移；演练中重开应用未重复执行。
10. **失败恢复**：迁移失败 → 事务回滚、`user_version` 不变 → 下次启动自动重试；`user_version > LATEST_VERSION` 时拒绝启动（防降级覆盖）。

### 唯一需注意点

- 015 的 `public_id` 回填使用 `randomblob(12)`，仅在迁移时刻执行一次；此后新会话由应用层生成。回填本身可重入（`WHERE public_id IS NULL`）。
- 013 使用 `ALTER TABLE ... ADD COLUMN`（SQLite 支持且不可回退到"未加列"状态，但列带默认值、无破坏性）。

---

## 3. v11→v15 迁移演练证据

**未连接生产数据库**。使用本地备份 `backend/data/backups/dev-before-012-20261230-165038.db`（实测 v11：24 表、users=2、admins=2、feedback=2）复制为独立副本执行：

- 副本路径：`C:/tmp/phase7-v11-copy.db`
- 迁移前快照：23 张业务表逐表记录行数 + SHA-256 行哈希（`C:/tmp/phase7-pre-snap.json`）
- 使用项目真实迁移运行器（`backend/src/database/index.js` 的 `getDb()`，`DB_PATH` 指向副本）

**执行结果**：

```
[db] applied migration 12 (AI providers, encrypted secrets, models, routing, chats and usage)
[db] applied migration 13 (AI admin API provider columns and scheduling settings)
[db] applied migration 14 (AI gateway logical request id and duplicate-billing ledger)
[db] applied migration 15 (AI user chat public ids, message request ids and atomic quota ledger)
version: 15 / expected: 15
integrity: ok   quick_check: ok
fk_errors: []   missing_tables: []   table_count: 34
```

**AI 新表结构核验**：10 张表全部存在（ai_providers 15 列、ai_provider_secrets 14、ai_models 15、ai_routing_policies 11、ai_settings 7、ai_conversations 12、ai_messages 17、ai_request_logs 21、ai_usage_events 15、ai_chat_quota_reservations 9）；全部 0 行（无种子数据）；ai_settings 9 条默认值齐全。

**权限核验**：5 条 AI 权限全部 `owner_only=1`；`admin_permission_grants` 中 AI 权限授权 0 条（原 8 条授权不变）。

**数据对比（迁移前 vs 迁移后）**：

- 22 张既有表行数与哈希**完全一致**。
- 唯一差异：`admin_permissions` 17→22 行，即迁移 012 追加的 5 条 AI 权限（预期追加行为）；原有 17 条逐行未变。

**重复执行/重启验证**：关闭后再次 `getDb()`，无迁移重放，版本保持 15（幂等确认）。

---

## 4. AI 环境变量清单

仅列变量名、用途、必需性（无任何真实值）：

| 变量 | 用途 | 必需性 |
|---|---|---|
| `AI_KEY_ENCRYPTION_SECRET` | AES-256-GCM 主密钥，加密 ai_provider_secrets | **条件必需**：未配置 Provider 密钥前可缺省（应用正常启动）；配置 Provider API Key 时必需 |
| `AI_KEY_ENCRYPTION_SECRET_V2..V64` | 主密钥轮换版本 | 可选（轮换期间用） |
| `AI_PROVIDER_ALLOWED_HOSTS` | Provider base_url 主机白名单 | 可选（默认 `acm.njfu.edu.cn`） |
| `AI_ALLOW_INSECURE_PROVIDER_HTTP` | 允许 HTTP+loopback（仅非生产） | 可选；**生产代码强制忽略（恒 false）** |
| `AI_PROVIDER_HTTP_TIMEOUT_MS` | Provider HTTP 超时 | 可选（默认 10000，1000–30000） |
| `AI_CONFIG_CACHE_TTL_MS` | 配置缓存 TTL 兜底 | 可选（默认 2000） |
| `AI_GATEWAY_MAX_RETRIES` | 逻辑请求最大重试 | 可选（默认 1，0–5） |
| `AI_GATEWAY_TOTAL_TIMEOUT_MS` | 单逻辑请求总超时 | 可选（默认 60000） |
| `AI_GATEWAY_CIRCUIT_FAILURE_THRESHOLD` | 熔断连续失败阈值 | 可选（默认 3，1–20） |
| `AI_GATEWAY_CIRCUIT_COOLDOWN_MS` | 熔断冷却期 | 可选（默认 30000） |
| `AI_OPENAI_MAX_OUTPUT_FIELD` | 输出上限字段名 | 可选（默认 `max_tokens`，仅允许两个枚举值） |
| `AI_OPENAI_ALLOWED_PARAMS` | 允许发送的上游参数白名单 | 可选（默认 `model,messages,max_tokens`） |
| `AI_OPENAI_IDEMPOTENCY_HEADER` | 幂等键 Header 名 | 可选（默认 `Idempotency-Key`） |
| `AI_CHAT_RATE_LIMIT_PER_USER` / `_WINDOW_SECONDS` | 用户请求频率限制 | 可选（默认 20 次/60 秒） |
| `AI_CHAT_MAX_MESSAGE_CHARS` | 单条消息字符上限 | 可选（默认 4000） |
| `AI_CHAT_MAX_CONTEXT_MESSAGES` | 上下文消息条数上限 | 可选（默认 20） |
| `AI_CHAT_SYSTEM_PROMPT` | 系统提示词（用户不可覆盖） | 可选（有安全默认值） |
| `AI_CHAT_MAX_CONCURRENT_PER_USER` | 每用户并发在途请求 | 可选（默认 1） |
| `AI_CHAT_CONVERSATION_LIST_LIMIT` / `AI_CHAT_MESSAGE_LIST_LIMIT` | 列表分页上限 | 可选（默认 50/100） |

### 安全行为确认（代码级验证）

- **无默认密钥**：`AI_KEY_ENCRYPTION_SECRET` 默认为空，不存在任何内置/回退密钥。
- **禁止明文降级**：`aiKeyEncryption.js` 中缺钥、<32 字符、复用 `IP_SALT`/`FORM_SECRET`、`change-me-` 占位符一律抛错（fail closed），绝不明文写库或返回。
- **缺密钥时 AI 安全关闭**：加密不可用 → `prepareProviderCall` 抛 `AI_PROVIDER_AUTH_ERROR(credential_decryption_failed)`（不可重试）→ 无法发起任何 Provider 调用；同时 `ai_settings.chat_enabled` 默认 `false`，用户聊天入口双重关闭。现有业务（登录/工单等）不受影响。
- **生效方式**：环境变量需**重启进程**生效；`ai_settings` 表内设置（每日额度、chat_enabled、超时、默认策略等）由 Owner 写入 + 缓存即时失效（12 处 `invalidateAiConfigCache()`）+ 2s TTL 兜底，**无需重启**。

---

## 5. NJFU Provider 验收准备

> ⚠️ **诚实声明**：以下全部内容来自代码实现（Phase 0 明确未核实 NJFU AI Hub 公开文档）。除"OpenAI Chat Completions 通用约定"属行业惯例外，其余对上游行为的描述均为**代码假设**。未执行任何真实 API 调用，未产生费用，未编造测试结果。

### 请求契约（代码实现）

1. **请求 URL**：`{base_url}/chat/completions`（POST）。恢复探测：`GET {base_url}/models`。`base_url` 受 `AI_PROVIDER_ALLOWED_HOSTS` 白名单限制（默认 `acm.njfu.edu.cn`）、生产强制 HTTPS、DNS 固定解析、补全调用禁止跟随重定向（`maxRedirects: 0`）、通用调用限 2 跳。
2. **HTTP Method**：补全 `POST`；恢复探测 `GET`。
3. **请求 Headers**：`Content-Type: application/json`、`Accept: application/json`、`X-Request-Id: <logical request id>`、`Idempotency-Key: <同上>`（Header 名可配置）、`Authorization: Bearer <解密后的密钥>`。（anthropic-compatible 协议则用 `x-api-key` + `anthropic-version: 2023-06-01`，该适配器为占位，未启用。）
4. **请求 Body**：仅白名单参数——`model`、`messages`（role 限 system/user/assistant，content 为字符串或 text-part 数组）、`max_tokens`（字段名/白名单可配）。不发送 temperature/top_p/tools/stream/n/stop 等任何未列参数。
5. **响应解析**：`choices[0].message.content`（字符串或 content-parts 拼接）；`finish_reason`；`parsed.model`（上游实际模型）。非法 JSON/缺 choices/缺 content → `AI_INTERNAL_ERROR`。
6. **Usage 解析**：`usage.prompt_tokens`（兼容 input_tokens/camelCase 变体）、`completion_tokens`（兼容 output_tokens）、`total_tokens`（缺省取两者之和）。
7. **错误分类**（8 类统一错误码）：
   - 401/403 → `AI_PROVIDER_AUTH_ERROR`（响应文本含 quota/credit/balance/额度/余额 → `AI_QUOTA_EXCEEDED`）
   - 402 → `AI_QUOTA_EXCEEDED`
   - 429 → `AI_RATE_LIMITED`（仅当有 Retry-After 或明确可恢复标记才 retryable）
   - 400/422 → `AI_INVALID_REQUEST`（文本含 content policy/moderation → 内容策略拒绝）
   - 404 → 文本含 model → `AI_MODEL_UNAVAILABLE`（可切换）；否则 `AI_PROVIDER_UNAVAILABLE`
   - 408/504 → `AI_REQUEST_TIMEOUT`（可切换）；503 → `AI_MODEL_UNAVAILABLE` 或 `AI_PROVIDER_UNAVAILABLE`（可切换）；502 → `AI_PROVIDER_UNAVAILABLE`（可切换）
   - 其余 5xx → 不可切换的内部/上游错误；传输层错误（DNS/连接/超时）由 `classifyTransportError` 分类，发送后中断的标记 `ambiguous`。
8. **超时策略**：单次尝试超时 = min(总 deadline 剩余, `request_timeout_ms` 设置, provider.timeout_ms, 总上限)；总 deadline 默认 60s。
9. **主备切换条件**：**仅**网络失败/超时/502/503/504/可恢复 429/临时不可用模型（404+model）触发切换；**永不**因 401/403/400/额度不足/内容策略/意外 500 切换。默认 `max_retries=1`（含备选最多 2 次尝试）；候选链末次的 ambiguous 错误不重发。熔断：连续 3 次可恢复失败 → open 30s → half-open 用 `GET /models` 探测恢复。

### 文档支持 vs 代码假设

| 结论 | 依据 |
|---|---|
| 请求/响应结构为 OpenAI Chat Completions 惯例 | 行业通用约定（代码假设 NJFU 兼容） |
| `{base_url}/chat/completions` 路径、Bearer 认证可用 | **纯代码假设，未验证** |
| `max_tokens` 字段名、允许参数集合 | 保守假设，可通过环境变量调整 |
| `GET /models` 可用作健康探测 | **纯代码假设，未验证**（若 NJFU 不提供该端点，half-open 恢复探测将失败——可在验收时确认） |
| Idempotency-Key 被上游尊重 | **未验证**；本地账本（014/015）已保证本地不重复计费，但模糊网络错误下不承诺上游不重复扣费 |

### 验收所需（需用户提供）

1. NJFU AI Hub 的 base_url 确认（是否确为 `https://acm.njfu.edu.cn/...` 及 API 前缀）。
2. 有效 API Key（将仅以 AES-256-GCM 密文入库）。
3. 可用 model_id 列表（或确认 `GET /models` 可用）。
4. 若有官方 API 文档，用于核对路径/认证/参数/限额。

---

## 6. LXI 生产运行风险（LXI Free 托管 Node.js）

基于已确认的 LXI Free 已知限制（10 分钟空闲休眠）与代码实现分析；**未做**人为保活，**不引用**未证实的资源配额。

| 风险 | 分析 | 缓解（已内置） | 残余风险 |
|---|---|---|---|
| **冷启动** | 空闲 10 分钟后首个请求需进程拉起 + SQLite 打开 + 迁移检查。迁移已应用时为秒级；AI 初始化无额外启动开销（无定时器、无预热连接） | 迁移幂等、启动即校验 | 首个 AI 请求叠加冷启动 + 上游延迟，可能偏慢 |
| **AI 请求超时** | Gateway 总超时 60s；LXI 边缘/反代层的请求超时上限**未证实** | 分层超时（attempt ≤ min(设置 30s, provider 15s)）使大多数请求 <30s | 若 LXI 平台超时 < 60s，极端慢响应会在平台层被切断（表现为客户端错误，本地记 ambiguous） |
| **并发** | 单 Node 进程；每用户并发默认 1；全局 SQLite 写串行 | 原子额度预留（015）防并发超发；busy_timeout 5s | 无多实例，吞吐受单进程限制；无数据竞态风险 |
| **内存** | 配置快照/熔断状态/并发槽均为进程内存，量级极小；消息有 4000 字符×20 条上限 | 上下文截断、列表分页上限 | 内存配额本身**未证实**（LXI Free 未公布），不猜测 |
| **SQLite 写入** | 仅短事务（openTurn、recordGatewayOutcome、额度预留）；网络调用绝不在事务内（已审计） | WAL + synchronous NORMAL + busy_timeout | 高频 AI 使用下 WAL 文件增长属正常，检查点自动进行 |
| **长时间请求** | AI 补全是最长请求类型，理论最长 60s | 分层超时 + 总 deadline + 无流式（当前实现） | 用户需等待完整响应；流式为后续可选项 |
| **配置缓存** | 进程内存缓存（TTL 2s），重启即失效 | 写时失效保证一致性；重启后首次读取重建，无脏数据风险 | 无 |
| **进程重启** | 休眠唤醒 = 进程重启。熔断器清零（安全侧：重新闭合，允许探测）；并发槽清零；配置缓存重建 | 均为内存态，DB 是唯一事实源 | **已知缺口**：若进程在 Provider 调用进行中被杀，该轮 assistant 消息停留 `pending`、额度预留停留 `reserved` 直到 UTC 日切（消息不会回放进上下文，安全；但该用户当日额度少 1 次）。概率低、影响小、有界 |
| **休眠期定时任务** | 无后台定时器依赖；额度按 UTC 日、请求时惰性计算 | — | 无 |

---

## 7. 生产部署前检查表

- [ ] **Git**：提交 AI 代码 + `%2D` 热修（建议拆分：热修一个 commit、AI 功能一个 commit、测试与文档若干 commit），推送 `feature/ux-completion` 并合入 master（PR 流程）。
- [ ] **凭据**：用户提供 NJFU base_url 确认、API Key、model_id（或确认 `/models` 可用）。
- [ ] **密钥**：生成 `AI_KEY_ENCRYPTION_SECRET`（≥32 字符独立随机值，不复用 IP_SALT/FORM_SECRET），写入 LXI 生产环境变量（仅 Owner 操作）。
- [ ] **Migration**：生产 DB 备份后，正常启动自动应用 v11→v15（无需手工 SQL）。
- [ ] **配置**：Owner 在 Admin AI 界面创建 Provider（active）→ 录入 API Key → 创建并启用 model → 创建 routing policy（primary+fallback）→ 打开 `chat_enabled`。
- [ ] **验证**：Owner 侧 `/admin/ai` Dashboard 健康检查；一条真实用户消息端到端验收（唯一涉及真实上游调用的步骤，需用户批准）。
- [ ] **前端**：Cloudflare Pages 构建发布（`npm run build` 已本地验证）。
- [ ] **回滚预案**：见第 8 节。

---

## 8. 数据库备份与回滚计划

**备份（部署前强制）**：

1. 在 LXI 面板停止应用（或确认无写入窗口）。
2. 下载生产 SQLite 文件（含 `-wal`/`-shm`，或先做一次 checkpoint）。命名规范：`pre-v15-<UTC 时间戳>.db`。
3. 本地对备份执行 `PRAGMA integrity_check` + `foreign_key_check` + 行数快照（同本次演练方法）。

**回滚方案（按场景）**：

| 场景 | 操作 |
|---|---|
| 迁移中途失败（v12–v15 任一） | 事务自动回滚，`user_version` 不变 → 直接重启重试；无需回滚数据 |
| 迁移成功但应用异常 | 恢复备份文件（覆盖 db + 删除对应 wal/shm）→ 生产代码需配合回退到 v11 兼容版本（**注意**：本仓库无 v11 时代生产 tag 之外的独立回退构建，需以 PR revert 或部署上一镜像方式回退代码） |
| 迁移成功、应用正常、仅 AI 有问题 | 无需动库：Owner 将 `chat_enabled` 设为 false（即时生效），或停用 Provider——AI 全链路关闭，既有业务零影响 |
| 数据损坏（低概率） | 用部署前备份整库恢复；AI 数据（会话/用量）将回退到部署前时点，主业务数据同理 |

**关键事实**：012–015 全部 additive，生产 v11 数据库升级后**原表结构不改、原数据不改**，因此"AI 上线失败"的最小回滚 = 关闭 AI 开关，而非回滚数据库。

---

## 9. 最终发布就绪结论

### 已验证（本阶段实测）

- Migration 012–015 SQL 逐行审查：全 additive、无 DROP、无数据删除、事务保护、幂等、失败自动回滚重试。
- 独立副本 v11→v15 真实迁移演练：integrity/quick_check ok、外键零错误、22 张既有表数据哈希逐一比对未变、34 表结构正确、权限追加正确（AI 授权 0 条）、重复启动不重放。
- 加密模块 fail-closed 代码验证：无默认密钥、禁明文降级、禁密钥复用、缺密钥时 AI 安全关闭且业务不受影响。
- 配置生效机制：env 需重启；ai_settings 免重启即时生效。
- 全部请求/响应/错误/切换契约来自当前代码实现（可复现于测试 606 项后端 + 143 项前端）。

### 仅本地验证（未在生产环境复现）

- 后端 606 / 前端 143 测试、TS 检查、Vite Build。
- 迁移演练（本地副本 v11，与生产同为 v11 起点，但生产盘符/文件系统/WAL 状态可能不同）。
- `%2D` 中间件（生产已带外验证过该修复本身，但 Git 版本尚未提交比对）。

### 尚未验证

- NJFU AI Hub 真实连通性：路径、认证、参数兼容性、`/models` 探测端点、真实 model_id。
- LXI Free 的请求超时上限与内存配额（平台未公布）。
- 进程重启时在途 AI 请求的 `pending` 残留（代码级推断，未在生产复现）。

### 需要用户提供

1. NJFU AI Hub base_url / API 前缀确认与官方文档（若有）。
2. NJFU API Key（仅密文入库，绝不写入代码/日志）。
3. 可用 model_id 清单。
4. `AI_KEY_ENCRYPTION_SECRET` 的生成与写入（或授权我提供生成命令由 Owner 执行）。

### 需要用户批准

1. Git 提交与推送（AI 功能 + 热修 + 测试 + 文档），以及 PR 合并。
2. 生产部署（LXI 重启触发迁移 + Cloudflare Pages 前端发布）。
3. 端到端验收时允许的一次真实（可能是付费的）NJFU API 调用。
4. 历史遗留 docs（约 40 份）是否纳入 Git 的处置决定（非阻塞项）。

### 结论

**READY WITH WARNINGS — 代码与数据库层面具备发布条件。** 所有阻塞项均不在代码侧：AI 功能发布前必须完成 ①Git 提交、②生产备份、③`AI_KEY_ENCRYPTION_SECRET` 配置、④NJFU 凭据提供。在凭据到位前，即使部署也不会产生任何外部费用（chat_enabled 默认 false + 无密文密钥即无法调用上游）。

---

*本报告生成过程未修改任何生产代码、生产数据库、生产环境变量；未执行生产 Migration；未部署；未执行真实付费 API 请求；未 commit/push/merge。演练副本与脚本位于 `C:/tmp/`（phase7-v11-copy.db、phase7-drill.mjs、phase7-pre-snap.json），可随时删除。*
