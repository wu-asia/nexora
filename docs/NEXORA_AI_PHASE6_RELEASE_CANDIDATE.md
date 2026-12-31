# Nexora AI — Phase 6：最终集成与发布验收（发布候选版本）

日期：2026-12-30
状态：**READY AS RELEASE CANDIDATE — 等待用户明确批准后方可部署**
本阶段**未执行任何生产部署**：未部署 Cloudflare Pages、未部署 LXI、未修改生产环境变量、未执行生产 Migration、未修改生产数据库、未进行真实付费 API 调用、未提交 Git。

---

## 1. 完整架构图

```mermaid
flowchart TB
  subgraph Browser["浏览器（React 18 + Vite + TS + Tailwind）"]
    PUB["公开页面 / 账户中心"]
    CHAT["/ai-chat 用户 AI 客服"]
    ADMIN["/admin/ai* Owner 管理中心"]
  end

  subgraph Edge["接入层"]
    CF["Cloudflare Pages<br/>静态前端"]
    AP["LXI Apache 反代<br/>alexmike.lxi.be"]
  end

  subgraph API["Express 4 / Node 22 后端"]
    UAPI["/api/ai<br/>requireUserSession + Origin + 状态/邮箱验证 + requireUserCsrf"]
    AAPI["/api/admin/console/ai<br/>requireAdminSession + requirePasswordCurrent + applyImpersonation<br/>+ requireImpersonationWritable + requireAdminCsrf"]
    OTHER["既有 /api/auth, /api/user, /api/admin/console/*"]
  end

  subgraph ChatSvc["用户聊天层"]
    CS["services/aiChat.js<br/>上下文截断 / 消息状态机 / 并发与额度"]
    CR["repositories/aiChat.js<br/>所有权 SQL / 事务删除 / 原子额度预留"]
  end

  subgraph AI["AI Gateway（业务层唯一入口 completeChat）"]
    GW["gateway.js 统一响应 + 遥测/用量账本"]
    RE["routingEngine.js 主备路由 / 切换白名单 / 熔断门控 / 总超时"]
    PM["providerManager.js 密钥解密 / SSRF 受控出站 / 熔断"]
    MM["modelManager.js 调度资格 / 上下文与 Token 校验"]
    AD["adapters/openaiCompatible.js（NJFU）<br/>adapters/anthropicCompatible.js（接口占位）"]
    CACHE["configCache.js + snapshot.js<br/>TTL 与写时失效"]
    ERR["errors.js 8 类统一错误"]
  end

  subgraph Data["SQLite（本地 dev.db v12 / 代码 v15 / 生产 v11）"]
    DB[("迁移 001–015<br/>AI 10 表 + 权限目录 22 项")]
  end

  NJFU["NJFU AI Hub<br/>acm.njfu.edu.cn（凭据/端点待核实）"]

  PUB --> CF --> AP --> OTHER
  CHAT --> CF --> AP --> UAPI --> CS --> CR --> DB
  ADMIN --> CF --> AP --> AAPI --> DB
  UAPI --> GW --> RE --> PM --> AD --> NJFU
  RE --> MM
  GW --> CACHE --> DB
  AAPI -.写配置.-> CACHE
  GW --> ERR
  CS --> GW
```

**纯文本调用链**：`User AI API → AI Gateway → Routing Engine → Provider Manager → Adapter → NJFU AI Hub → 统一响应`；业务层（含用户聊天服务）**不允许直连第三方 AI API**，唯一合法入口为 `completeChat()`。

分层与文件位置：

| 层 | 主要文件 |
| --- | --- |
| 前端用户 | `src/pages/account/AiChat.tsx`、`src/components/ai/SafeMarkdown.tsx` |
| 前端管理 | `src/pages/admin/ai/*`（7 页）、`src/components/admin/AdminAiGuard.tsx`、`src/components/admin/ai/AiUi.tsx` |
| API 封装 | `src/api/account.ts`、`src/api/admin.ts` |
| 用户 API | `backend/src/routes/aiChat.js`、`services/aiChat.js`、`repositories/aiChat.js` |
| 管理 API | `backend/src/routes/aiAdmin.js`（挂于 `routes/adminConsole.js` 的 `/ai`）、`services/aiAdmin.js`、`repositories/aiAdmin.js` |
| Gateway | `backend/src/ai/{gateway,routingEngine,providerManager,modelManager,errors,configCache,snapshot,chatConcurrency}.js`、`adapters/*` |
| 数据 | `backend/src/repositories/aiGateway.js`、`database/migrations/012–015` |

---

## 2. API 文档

### 2.1 用户 AI Chat（`/api/ai`，普通 JSON，无 SSE）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/chat` | 请求体严格白名单 `{ conversationId: null|string, message: string }`；首次自动创建对话 |
| GET | `/conversations` | 当前用户的对话列表（分页/上限） |
| GET | `/conversations/:id` | 单个对话详情 |
| DELETE | `/conversations/:id` | 事务内删除消息与对话，保留遥测/用量 |
| GET | `/conversations/:id/messages` | 历史消息（分页） |

成功响应遵循既有 Nexora 规范：`{ ok: true, data: { conversationId, messageId, content, model } }`。
权限链：`requireUserSession` → `userOriginAllowed`（GET 也校验）→ `users.status='active' && email_verified_at` → `requireUserCsrf`。Guest/未登录 401、未验证/挂起 403、CSRF/恶意 Origin 403。

### 2.2 Owner-only AI 管理（`/api/admin/console/ai`）

| 分组 | 接口 |
| --- | --- |
| Provider | `GET|POST /providers`、`PUT|DELETE /providers/:id`、`POST /providers/:id/test` |
| API Key | `POST|DELETE /providers/:id/secret` |
| Model | `GET|POST /models`、`PUT|DELETE /models/:id`、`POST /models/:id/test` |
| 调度 | `GET|PUT /settings` |
| 日志/统计 | `GET /logs`、`GET /statistics`、`GET /health`（分页、时间范围、状态筛选） |

所有接口继承 `adminConsole` 中间件链，并叠加 `requireOwner` + 对应 ownerOnly 能力。详见 `docs/NEXORA_AI_PHASE2_ADMIN_API.md`、`docs/NEXORA_AI_PHASE4_CHAT_API.md`。

---

## 3. 数据库结构

**迁移链**：`001–011`（既有业务）→ `012_ai_foundation.sql` → `013_ai_admin_api.sql` → `014_ai_gateway_ledger.sql` → `015_ai_chat_api.sql`。代码 `LATEST_VERSION = 15`。

### 3.1 AI 表（10 张）

| 表 | 用途 | 关键约束 |
| --- | --- | --- |
| `ai_providers` | Provider 配置 | 013 增 `provider_type / enabled / timeout_ms` |
| `ai_provider_secrets` | 加密 API Key | 每 Provider 仅一条 active 的唯一部分索引、版本号、掩码 |
| `ai_models` | 模型目录 | 关联 Provider、启停、Token/价格元数据 |
| `ai_routing_policies` | 主备路由策略 | primary ≠ fallback 约束 |
| `ai_settings` | 全局配置 | 012 六项 + 013 两项 + 015 一项 = 9 行 |
| `ai_conversations` | 用户对话 | 015 增 `public_id` 唯一索引、`user_id` 所有权 |
| `ai_messages` | 消息内容 | 015 增 `request_id`；`pending/completed/failed` 状态 |
| `ai_request_logs` | 逐次调用日志 | 014 增 `request_id`；不记密钥/Session/CSRF |
| `ai_usage_events` | 用量与计费账本 | 014 唯一部分索引「每逻辑请求至多一条」 |
| `ai_chat_quota_reservations` | 原子额度预留 | 015 新增；状态 `reserved/committed/failed/released` |

### 3.2 权限目录

`admin_permissions` 由 17 项扩至 **22 项**，新增 5 项全部 `ownerOnly: true`：`ai.providers.manage`、`ai.models.manage`、`ai.settings.manage`、`ai.logs.view`、`ai.usage.view`。Owner 隐式持有全部；普通 Admin 默认 8 项不变。

### 3.3 本阶段数据库验收实测

| 检查 | 结果 |
| --- | --- |
| Migration 012 正常（v11→v12 升级测试） | 通过 |
| 本地 `backend/data/dev.db` 版本 | **v12**（`quick_check=ok`、`integrity_check=ok`、`foreign_key_check=[]`、32 张表） |
| 代码 `LATEST_VERSION` | **v15**（见「已知问题 K1」） |
| 原有数据完整 | `users=2`、`feedback=2`、`administrators=2`、`admin_sessions=12`、`ai_settings=6` |
| 外键有效 / quick_check | 通过 |
| 对话与消息关联、删除级联 | 通过（Phase 1/4/6 专项测试） |
| 备份与恢复演练 | 通过（见 §11） |
| 生产数据库 | **未连接、未读取、未修改**（生产仍 v11） |

备份副本上完整演练 `v12 → v13 → v14 → v15`：依次应用 13/14/15，`user_version=15`、`inspectSchema().ok=true`、`quick_check=ok`、`foreign_key_check=[]`、原有 `users/feedback/administrators` 行数不变、`ai_settings=9`、新增 `ai_chat_quota_reservations`、`ai_conversations.public_id`、`ai_messages.request_id` 均存在。

---

## 4. 环境变量清单

生产值统一存放于 `/data/nexora/secrets/api.env`（不进 Git、不进日志、不进 `dist/`）。以下为 `deploy/env.production.example` 与 `backend/.env.example` 的 AI 相关项：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `AI_KEY_ENCRYPTION_SECRET` | 空 | **必须单独配置**；32 字节 hex；不得复用 `IP_SALT`/`FORM_SECRET`；留空时加密模块失败关闭 |
| `AI_KEY_ENCRYPTION_SECRET_V2` | 空 | 主密钥轮换（可选） |
| `AI_PROVIDER_ALLOWED_HOSTS` | `acm.njfu.edu.cn` | Provider `base_url` 主机白名单 |
| `AI_PROVIDER_HTTP_TIMEOUT_MS` | `10000` | 单次 Provider HTTP 超时 |
| `AI_ALLOW_INSECURE_PROVIDER_HTTP` | 未设置 | **仅开发/测试**允许 HTTP + 回环；生产绝不开启 |
| `AI_CONFIG_CACHE_TTL_MS` | `2000` | Gateway 配置缓存 TTL；所有 Admin 写操作主动失效 |
| `AI_GATEWAY_MAX_RETRIES` | `1` | 最大重试次数（最多 2 次尝试） |
| `AI_GATEWAY_TOTAL_TIMEOUT_MS` | `60000` | 总请求超时 |
| `AI_GATEWAY_CIRCUIT_FAILURE_THRESHOLD` | `3` | 熔断阈值（1–20） |
| `AI_GATEWAY_CIRCUIT_COOLDOWN_MS` | `30000` | 熔断冷却与半开探测 |
| `AI_OPENAI_MAX_OUTPUT_FIELD` | `max_tokens` | 最大输出 Token 字段名 |
| `AI_OPENAI_ALLOWED_PARAMS` | `model,messages,max_tokens` | 保守参数白名单 |
| `AI_OPENAI_IDEMPOTENCY_HEADER` | `Idempotency-Key` | 稳定 `request_id` 作为幂等键 |
| `AI_CHAT_RATE_LIMIT_PER_USER` | `20` | 单用户频率限制 |
| `AI_CHAT_RATE_LIMIT_WINDOW_SECONDS` | `60` | 频率窗口 |
| `AI_CHAT_MAX_MESSAGE_CHARS` | `4000` | 最大请求长度 |
| `AI_CHAT_MAX_CONTEXT_MESSAGES` | `20` | 历史消息条数上限 |
| `AI_CHAT_MAX_CONCURRENT_PER_USER` | `1` | 每用户并发上限（1–10） |
| `AI_CHAT_CONVERSATION_LIST_LIMIT` | `50` | 对话列表上限 |
| `AI_CHAT_MESSAGE_LIST_LIMIT` | `100` | 消息列表上限 |
| `AI_CHAT_SYSTEM_PROMPT` | 内置英文提示词 | 用户无法通过请求体覆盖 |
| `VITE_API_BASE_URL` | 前端构建时注入 | 未注入时前端降级为「直接发邮件」 |

`deploy/nexora-api.service` 显式清空 `NODE_TLS_REJECT_UNAUTHORIZED`、保留 `NODE_EXTRA_CA_CERTS` / `SSL_CERT_FILE` / `CURL_CA_BUNDLE`，**生产绝不关闭出站 TLS 校验**。

---

## 5. AI Provider 配置说明

首期仅支持 **NJFU AI Hub**（`provider_type = njfu-ai-hub`，`protocol = openai-compatible`）。启用步骤（需 Owner 且非 Impersonation）：

1. 在 `/data/nexora/secrets/api.env` 配置 `AI_KEY_ENCRYPTION_SECRET`，重启后端。
2. `/admin/ai/providers` 添加 Provider：`base_url` 必须 HTTPS、主机名在 `AI_PROVIDER_ALLOWED_HOSTS` 内、端口 443、无凭据/查询串；默认禁用。
3. 「测试连接」验证 `/models`；通过后才启用。
4. `/admin/ai/api-keys` 设置 API Key（只保存密文，页面仅显示 `***xxxx` 掩码）。
5. `/admin/ai/models` 注册 `deepseek-flash`、`glm-5.3`，分别测试并启用；在 `/admin/ai/routing` 指定默认/备用模型。
6. 打开全局 AI 开关后用户侧 `/ai-chat` 才可用；修改配置**无需重启**（缓存写时失效，已实测）。

**SSRF 策略**：主机白名单、生产强制 HTTPS/443、拒绝任意/私有/回环/链路本地/CGNAT/云元数据/非全局 IPv6、DNS 全记录校验、出站固定已校验 IP 防 rebinding、重定向最多 2 跳且逐跳重校验与跨域剥离 `Authorization`。

**重要**：NJFU AI Hub 的 `/api/v1` 与 `/api/anthropic` 端点、参数清单、凭据与模型可用性**仍未核实**，无公开文档/凭据，本阶段及历次阶段均未发起真实公网 API 调用，测试一律使用本机 Mock Provider。Adapter 采用保守参数白名单（默认仅 `model,messages,max_tokens`），不因路径含 `/aihub/api/v1` 而假设标准 OpenAI 参数均可用。

---

## 6. API Key 加密说明

`backend/src/utils/aiKeyEncryption.js`：AES-256-GCM、12 字节随机 IV、base64 密文 + `authTag`、算法与 `keyVersion` 元数据、AAD 绑定算法/版本；`decryptApiKey()` 强制 `purpose: "provider-call"`。

- 主密钥缺失/过短/占位符/复用 `IP_SALT` 或 `FORM_SECRET` 时**失败关闭**，绝不明文降级。
- 支持 `AI_KEY_ENCRYPTION_SECRET_V2` 轮换。
- 读取路径仅返回 `publicSecret()` 的 `{ configured, key_hint, secret_version, algorithm, encryption_key_version, activated_at, updated_at }`，**无密文/IV/authTag/明文**。
- 明文仅在「设置请求」与「解密后构造上游 Authorization 头」的瞬间存在；不写日志、不写审计、不写遥测、不进 Git、不进 `dist/`。本阶段已扫描 `admin_audit_log`、`ai_request_logs`、`ai_usage_events`、`ai_messages`、`ai_settings` 与全部 AI API 响应及构建产物，无明文密钥/CSRF/Session 泄漏。

---

## 7. 权限矩阵

| 主体 | 用户 AI Chat | AI 管理 API | AI 管理页面/导航 |
| --- | --- | --- | --- |
| 匿名 / Guest | 401（前端显示登录引导） | 401 | 不可见管理入口 |
| 已登录未验证邮箱 | 403 | — | 显示验证引导 |
| 已登录已验证用户 | ✅（受频率/日额度/全局开关/并发约束） | 401（非管理员会话） | — |
| 普通 Admin | 与注册用户同 | **403**（`requireOwner` + ownerOnly 权限） | 导航过滤 + `AdminAiGuard` 拒绝页 |
| Owner | 与注册用户同 | ✅（全部 15 个接口） | 完整 7 页 + "AI management" 分组 |
| Owner 处于 Impersonation | — | **403**（`requireImpersonationWritable` + `requireOwner`） | 导航隐藏 + 拒绝页 |

前端三层防护：后端鉴权 → `AdminLayout.visibleLinks` 导航判断 → `AdminAiGuard` 重读 `/console/me` 的页面路由保护。前端判断**不替代**后端鉴权。

---

## 8. 测试统计

| 类别 | 结果 |
| --- | --- |
| 后端 `npm test` | **62 个文件 / 606 项全部通过**（含本阶段新增 `ai-phase6-release-audit.test.js` 13 项） |
| 后端严格模式 `node --unhandled-rejections=strict --test` | 606/606 通过，**无未处理 Promise rejection**（仅 `node:sqlite` ExperimentalWarning） |
| 前端 `npx vitest run` | **22 个文件 / 143 项全部通过** |
| TypeScript `tsc --noEmit -p tsconfig.app.json` | 0 错误 |
| 生产构建 `vite build` | 1644 模块；`index-DGxNlJnz.js` 498.02 kB（gzip 124.18 kB）、`index-U814FwzU.css` 47.63 kB |
| **合计** | **749 项自动化测试全部通过** |

覆盖：原有业务测试、AI 新增测试、迁移 012/013/014/015 升级测试、AI Chat、Admin AI 页面、Owner 权限、Guest 限制、邮箱验证限制、错误提示、移动端布局（响应式类名 + 抽屉）、并发、超时、SSRF、加密、CSRF、越权、熔断、缓存失效、备份恢复。

### 本阶段新增专项测试（13 项）

`backend/test/ai-phase6-release-audit.test.js`：发布基线、API 响应密钥扫描、审计/日志/消息密钥扫描、CSRF/Origin 全端点绕过、普通 Admin 与 Impersonation 全端点边界、客户端模型/Provider/密钥/URL/系统角色覆盖、重试边界、系统提示词注入与泄漏、删除对话后消息确实删除与旧 ID 失效、用户隔离与 Guest/未验证、并发额度与 SQLite 写不阻塞、配置缓存即时失效、超时/恢复/多轮上下文/DB 读写基准。

---

## 9. 安全审查结果

| # | 检查项 | 结论 | 证据 |
| --- | --- | --- | --- |
| 1 | API Key 是否通过任何 API 返回 | **无** | 15 个 AI 端点响应扫描 + `publicSecret()` 仅掩码；Phase 2/6 测试 |
| 2 | 明文密钥日志 | **无** | AI 模块无 `console.*`；审计/日志/用量/消息/设置表扫描无明文；`dist/` 无命中 |
| 3 | SSRF | **已防护** | `aiUrlGuard.js` 白名单 + DNS 全校验 + 固定 IP + 重定向限制；5 项 SSRF 专项测试 |
| 4 | 用户对话越权 | **无** | 所有权在 SQL 中强制；Phase 4/6 IDOR 测试（读/删/消息/伪造 ID/旧 ID） |
| 5 | CSRF 绕过 | **无** | 7 个 AI 写端点 + 用户 chat/delete 缺少 CSRF 与恶意 Origin 均 403 |
| 6 | 管理员权限绕过 | **无** | 普通 Admin 对全部 AI 读/写端点 403 |
| 7 | Impersonation 访问 Owner-only AI API | **被阻止** | 全部端点 403；`requireImpersonationWritable` + `requireOwner` |
| 8 | 未授权模型调用 | **无** | 请求体白名单，8 种覆盖字段均 400；上游仅收到管理员指定模型与白名单参数 |
| 9 | 无限重试 | **无** | `AI_GATEWAY_MAX_RETRIES=1` + 总超时 + 熔断；503 持续时上游调用 ≤ 2 |
| 10 | 并发额度超发 | **无** | `ai_chat_quota_reservations` 原子预留 + 每用户并发限制；6 并发请求预留数精确相等 |
| 11 | 上下文注入导致系统提示词泄漏 | **无** | 用户内容只能作为 `user` 消息；系统消息恒为 1 条且置顶；响应/消息/日志均不含系统提示词 |
| 12 | 删除对话后消息确实删除 | **通过** | 事务删除；删除后 `ai_messages` 计数 0，旧 ID 404，遥测/用量保留 |

补充静态核查：AI 调用路径中 `transaction()` 仅用于短时 DB 写入（`aiChat.openTurn`、`aiGateway.recordGatewayOutcome`），网络请求不在事务内；`repositories/aiAdmin.js` 共 12 处写操作主动失效配置缓存；生产 `api.env` 模板无真实凭据；`NODE_TLS_REJECT_UNAUTHORIZED` 显式清空。

---

## 10. 已知问题

| 编号 | 问题 | 影响 / 建议 |
| --- | --- | --- |
| **K1** | 验收条款写「数据库版本为 12」，而代码 `LATEST_VERSION=15`、本地 `dev.db` 确为 v12、生产库仍 v11 | 该条款是 Phase 1 时点基线，已被 Phase 2–5 的迁移 013/014/015 超越。发布前须将生产库按 012→015 顺序迁移至 v15（本阶段已在备份副本演练通过），迁移前必须备份 |
| **K2** | NJFU AI Hub 真实端点、参数清单、凭据与模型可用性未核实 | 无真实连通性验证；上线后需 Owner 用授权凭据执行连接/模型测试，必要时调整 `AI_OPENAI_ALLOWED_PARAMS` |
| **K3** | LXI Free 计划空闲约 10 分钟自动暂停、Apache 冷启动 ~30s 超时 | 免费档无法合规 7×24 持续运行后端；首次 AI 请求可能 503。**禁止**使用定时 ping/活动租约/周期探测等人为保活；仅作按需唤醒的演示/预发布环境 |
| **K4** | 生产存在未提交的应用层 `%2D` 路径归一化热修（`app.js`） | 生产领先 GitHub 一个热修；发布前需单独提交该热修与 `proxy-path-normalization.test.js`，否则重新部署会回退 `%2D` 修复 |
| **K5** | Phase 1–6 全部 AI 代码与 39+ 份文档尚未提交 Git | 当前 HEAD `79ce9ee`；发布候选尚未形成可追溯提交，须经用户授权后分批提交 |
| **K6** | 模糊网络错误无法确认上游是否已处理 | 系统显式标记 `ambiguous_outcome=true` 并以稳定 `request_id` 作幂等键，但**不承诺上游不会重复扣费**；需真实 Provider 侧幂等支持确认 |
| **K7** | 前端管理页 Provider/Model 首期默认禁用、无真实密钥 | Dashboard 显示空状态而非伪造统计，符合验收；上线后需 Owner 完成初始化 |
| **K8** | 生产前端 `VITE_API_BASE_URL` 为构建时注入 | 重新构建前端必须显式注入 `https://alexmike.lxi.be`，否则降级为「直接发邮件」 |

---

## 11. 备份和回滚步骤

### 11.1 本阶段已完成的本地备份演练（未触碰生产）

- 备份文件：`backend/data/backups/phase6-predeploy-20261230-223820.db`（Python `sqlite3.Connection.backup()` 在线一致快照，环境无 sqlite3 CLI）。
- 源 `dev.db` SHA-256 `e5a8851e…`；备份文件因 SQLite 页布局差异字节不同，但 **32 张表全部行内容逐行一致、逻辑摘要一致**。
- 备份 `user_version=12`、`quick_check=ok`、`integrity_check=ok`、`foreign_key_check=[]`。
- 恢复到临时路径后 `user_version=12`、`quick_check=ok`、文件字节与备份一致。
- 在恢复副本上演练 `v12→v15` 全链迁移成功且原数据完整（见 §3.3）。

### 11.2 生产发布时的备份（待用户批准后执行）

1. 发布窗口前，用 `sqlite3.Connection.backup()` 备份 `/workspace/apps/nexora-data/nexora.db` 到 `/workspace/backups/nexora-pre-ai-<时间戳>.db`，记录 SHA-256 与 `user_version`。
2. 备份当前生效的 `api.env`、后端 `app.js`、前端 `dist/`（生产热修仍在 `app.js`，**必须先备份**）。
3. 校验备份 `quick_check=ok`、`integrity_check=ok`、`foreign_key_check=[]`。

### 11.3 回滚

- **代码回滚**：恢复已备份的后端文件/前端 `dist/`，重启应用进程（通过面板 Pause→Enable，不修改平台 `ka-http.service`）。
- **数据库回滚**：迁移 012–015 均为 **additive**（新增表/列/索引/目录项，不改旧列旧行），通常无需反向迁移；若必须完全回退，停止写入后用备份文件覆盖数据库并恢复 `api.env`。
- **AI 功能紧急关闭**：优先使用 Owner 管理页 `PUT /settings` 将 `chat_enabled=false`（实时生效、无需重启、无需改库），即可停用全部 AI 调用而不影响既有 Nexora 业务。
- 回滚后复验：`/health`、既有工单/注册/登录/管理员控制台、9 条 `%2D` 归一化路径。

---

## 12. 生产部署步骤（**仅计划，本阶段未执行**）

> 以下每一步都需要在用户**逐项明确授权**后执行；commit/push 本身不等于获准部署。

1. **Git 收口**：提交 `%2D` 应用热修与测试、按 Phase 1→6 分批提交 AI 代码与文档；分支保持 `feature/feedback-support-system`（或当前工作分支），不切 master/main、不改写已推送历史。
2. **前端构建**：`VITE_API_BASE_URL=https://alexmike.lxi.be npx vite build`，确认产物与本地构建一致；**暂不部署 Cloudflare Pages**。
3. **后端代码同步**：同步新增 `backend/src/ai/`、`routes/aiAdmin.js`、`routes/aiChat.js`、`services/*`、`repositories/*`、`utils/*`、迁移 012–015 与测试；**保留**生产 `%2D` 热修。
4. **环境变量**：在用户已登录机器配置 `AI_KEY_ENCRYPTION_SECRET`（新生成、独立）与 AI 相关变量到 `/data/nexora/secrets/api.env`；不提交、不进日志。
5. **数据库迁移**：先按 §11.2 备份生产库，再启动应用使迁移按 012→015 顺序自动应用；核验 `user_version=15`、`inspectSchema().ok`、`quick_check=ok`、`foreign_key_check=[]` 与原有数据行数。
6. **重启与冷启动验证**：面板 Pause→Enable；考虑 K3 冷启动超时，首次 `/health` 可能需重试。
7. **Owner 初始化**：按 §5 顺序配置 Provider、API Key、两个模型、路由、全局开关；使用**经授权的凭据**做连接测试，不提交真实密钥。
8. **上线验收**：`/health`、既有业务回归、用户 AI Chat 首次对话、Admin AI 7 页、日志/统计不泄密、9 条 `%2D` 路径、CORS。
9. **前端发布**：确认后端稳定后，再单独请求批准部署 Cloudflare Pages。
10. **观察期**：关注 `AI_*` 错误率、熔断状态、额度预留、`ai_chat_quota_reservations` 积压与 LXI 休眠行为；异常按 §11.3 回滚。

---

## 终态确认

- 未部署 Cloudflare Pages、未部署 LXI、未修改生产环境变量、未执行生产 Migration、未修改生产数据库、未进行真实付费 API 调用。
- 未执行 `git commit` / `git push`；工作区保留全部 AI 开发文件与文档（含 39+ 份历史未跟踪 docs，未清理）。
- 本地 `dev.db` 保持 v12 未升级；全部迁移/性能/安全验证在临时库或备份副本上完成。
- **最终等待用户确认生产发布。**
