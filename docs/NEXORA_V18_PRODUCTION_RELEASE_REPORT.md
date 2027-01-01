# Nexora v18 正式生产发布报告

> 发布窗口：2027-01-01 20:59 – 22:11 (GMT+8) ／ 12:59 – 14:11 UTC ｜ 执行人：本地工程代理（经用户明确授权）
> 目标：将 AI 专属客服、知识库/RAG、双水桶额度、Token 欠额顺延、Admin 运营管理与用户端额度体验真正部署到生产环境。
> 授权边界：未修改/替换 `AI_KEY_ENCRYPTION_SECRET`，未读取或打印 Provider API Key，未将任何密钥写入 Git、日志或报告，未修改无关生产用户数据，未删除任何用户/对话/Ticket/Usage 记录，未购买服务，未更换 Provider 或模型配置，未重建生产数据库，未删除生产备份，未使用 force push。

## 1. 发布结论

| 维度 | 状态 | 说明 |
| --- | --- | --- |
| 代码发布（Git） | **COMPLETE** | `feature/nexora-final-completion` 已推送，`master` fast-forward 到 `fa74c5a` 并推送 |
| 数据库迁移 | **COMPLETE** | 生产 `user_version` 16 → 18（017 + 018），完整性通过，历史数据全部保留 |
| 后端部署（LXI） | **COMPLETE** | 25 个发布文件哈希校验后落盘；新进程冷启动加载 v18 代码，`/health` 200 / schema 18 |
| 前端部署（Cloudflare Pages） | **COMPLETE** | 线上 bundle 与本地生产构建哈希一致，两域名与 SPA 路由可访问 |
| 真实功能验收 | **COMPLETE** | 生产 API 验收 56/56、真实浏览器 16/16、Owner 权限验收、唯一一次成功真实 NJFU Provider 请求与账本核对全部通过 |
| **总体结论** | **COMPLETE** | 本次发布与验收范围全部完成；**次日额度刷新与欠额偿还标记「待观察」，不写为 PASS**（见第 9 节） |

## 2. Git 发布情况

| 项 | 值 |
| --- | --- |
| 原始分支 | `feature/nexora-final-completion` |
| 原始 HEAD | `fa74c5aa535d00a1a9a00661610348415592e249`（`fa74c5a`） |
| 发布分支 | `master` |
| 合并前 `origin/master` | `faf3b50ff8b37bd8e3a0ce1186c5f780c18b40f1`（本地与远程一致，工作区干净） |
| 领先提交数 | 16（`master..HEAD`，含 AI Chat UI 稳定性、Phase 19 Admin 运营、Phase 20 知识库/双水桶/欠额与 6 份交付文档） |
| 合并方式 / 合并提交 | **fast-forward**（`faf3b50 → fa74c5a`，无 merge commit，远程 master 无新提交、无冲突、未 force push） |
| 推送时间 | feature 分支 2027-01-01T13:43Z 前（21:43 GMT+8 前）；master **2027-01-01T13:45:05Z**（21:45 GMT+8，经 `git ls-remote` 复核远端 ref） |
| Cloudflare Pages 部署 ID | **未取得**（当前环境无 Cloudflare API 凭据；未新建/购买服务），改以线上资源指纹验证发布结果（见第 6 节） |
| 最终 HEAD | `fa74c5a`（`master` 与 `feature/nexora-final-completion` 同指；远端已同步） |

本地发布前确认（`git cat-file`）：`backend/src/ai/knowledge.js`、`backend/src/ai/quota.js`、`backend/src/database/migrations/018_ai_support_knowledge_and_quota_ledger.sql`、`src/pages/admin/ai/AdminAiQuota.tsx`、`src/components/ai/AiChatPanel.tsx` 均存在于发布提交；6 份交付文档齐全。发布前重新真实执行了本地全量测试、TypeScript 检查与生产构建（见第 8 节），无跳过/放宽断言。

## 3. 数据库迁移情况

**生产库**：`/workspace/apps/nexora-data/nexora.db`（WAL；`DB_DRIVER=node:sqlite`；Node v24.22.3）。

| 项 | 迁移前（备份快照） | 迁移后 |
| --- | --- | --- |
| `PRAGMA user_version` | 16 | **18** |
| 表数量 | 34 | 42 |
| 索引数量（不含自动索引） | 83 | 97（+14） |
| 触发器 / 视图 | 0 / 0 | 0 / 0 |
| `PRAGMA integrity_check` | ok | **ok** |
| `PRAGMA foreign_key_check` | 0 violation | **0 violation** |
| `admin_permissions` | 22 | **28**（+6 个 Owner-only：`ai.knowledge.view`、`ai.knowledge.manage`、`ai.prompt.manage`、`ai.quota.view`、`ai.quota.manage`、`ai.quota.waive`） |
| `ai_settings` | 9 | **11**（+`quota_timezone=UTC`、`support_prompt_enabled=false`） |
| `ai_knowledge_articles` | 不存在 | **10 篇**，全部 `status=published`、`review_status=approved`、`source=product_documentation`、`source_version=v18` |
| `ai_scope_rules` | 不存在 | **63 条**（allow 28 / off_topic 16 / handoff 19，全部 enabled） |
| `ai_knowledge_terms` | 不存在 | 迁移后 0；经 `ensureKnowledgeIndex()` 惰性索引后 **849 条 / 10 篇已索引**（与线上首次检索同一路径） |
| `ai_user_quota_policies` | 不存在 | 0（迁移前无 `ai_user_quota_overrides` 行，回填无遗留） |
| `ai_token_daily_buckets` / `ai_token_ledger` | 不存在 | 0 / 0（未伪造历史发放或偿还） |

**新增表（8 张）**：017 的 `ai_user_quota_overrides`、`ai_user_quota_adjustments`；018 的 `ai_knowledge_articles`、`ai_knowledge_terms`、`ai_scope_rules`、`ai_user_quota_policies`、`ai_token_daily_buckets`、`ai_token_ledger`。

**新增索引（14 个）**：017 的 2 个调整审计索引；018 的 `idx_ai_knowledge_status`、`idx_ai_knowledge_category`、`idx_ai_knowledge_updated`、`idx_ai_knowledge_terms_article`、`idx_ai_scope_rules_kind_enabled`、`idx_ai_user_quota_policies_mode`、`idx_ai_token_buckets_day`、`idx_ai_token_ledger_user_day`、`idx_ai_token_ledger_request`、`idx_ai_token_ledger_idempotency`（唯一部分索引）、`idx_ai_token_ledger_one_usage`（唯一部分索引，每请求最多一条 usage）、`idx_ai_chat_reservations_user_day_policy`。

**扩展列**：`ai_chat_quota_reservations` +`policy_mode` / `daily_requests_limit` / `daily_tokens_limit` / `charged_tokens`（NOT NULL DEFAULT 0）/ `usage_source` / `settled_at`；`ai_usage_events` +`usage_source`。历史行数值未改动。

**执行方式**：备份验证通过并上传经校验的发布文件后，在生产应用目录直接调用项目自带迁移入口 `node scripts/db-init.js --check`（即 `src/database/index.js` 的 `applyMigrations`，与线上启动迁移完全同一代码路径，未手写 SQL 绕过版本记录），13:16:32Z 开始、13:16:33Z 结束：

```
[db] driver=node:sqlite (explicit)
[db] applied migration 17 (Owner-managed per-user AI quota overrides and adjustment audit)
[db] applied migration 18 (Support knowledge base, dual-bucket quota policy and token debt ledger)
[db] version: 18 (verified)
[db] integrity_check: ok
[db] foreign_key_check: 0 violation(s)
[db] status: OK
```

**历史数据保留核对（迁移前快照 → 迁移后，验收前）**：users 4→4、user_sessions 14→14、administrators 3→3、admin_sessions 8→8、feedback/feedback_replies 1/2→1/2、ai_conversations 13→13、ai_messages 38→38、ai_usage_events 19→19、ai_request_logs 19→19、ai_chat_quota_reservations 19→19、ai_providers/secrets/models/routing_policies 1/1/1/1 不变、admin_audit_log 25→25、admin_permission_grants 16→16。迁移前另以**备份副本**在本机完成一次完整预演（v16→v18），结论与生产一致。迁移后再次运行迁移入口为幂等 no-op（专项测试与迁移机制保证）。

## 4. 生产备份

**数据库一致性备份**（`VACUUM INTO`，WAL 在线一致快照，未覆盖旧备份）：

| 项 | 值 |
| --- | --- |
| 备份目录 | `/workspace/backups/nexora-prod-v16-pre-v18-20270101-131209/`（权限 700） |
| 备份文件 | `/workspace/backups/nexora-prod-v16-pre-v18-20270101-131209/nexora.db` |
| 附属文件 | `manifest.json`、`nexora.db.sha256` |
| 时间（UTC） | 2027-01-01T13:12:16Z |
| 大小 | 643,072 字节（628 KiB） |
| SHA256 | `a72842f035eb683c108cda23af99d20644d4046065b40ea52be782a9a580751d` |
| 源库/备份 `user_version` | 16 / 16 |
| 备份 `integrity_check` / `foreign_key_check` | ok / 0 |
| 备份表数 / 关键行数 | 34 表；users 4、conversations 13、messages 38、usage 19、reservations 19、feedback 1、administrators 3、admin_audit_log 25（与源库逐项一致） |

**备份验证（独立临时路径）**：复制到 `/workspace/tmp/verify-backup-20270101-131209.db` 后独立打开：SHA256 与源备份一致、`user_version=16`、`integrity_check=ok`、`quick_check=ok`、`foreign_key_check=0`、34 表；读取用户列表、管理员、会话/对话/消息/Usage/Reservation 样本正常；临时副本已删除，未覆盖生产数据库。另将备份副本下载到本机完成 v16→v18 迁移预演，证明可恢复且欠额/账本逻辑可用。

**应用文件备份**：`/workspace/backups/nexora-backend-pre-v18-20270101-131502.tar.gz`（197,505 字节，SHA256 `2085dc1059240bf56e4c1709b22ccf86675ee19a556b11541821525e1fd7105f`），含生产 `src/`、`scripts/`、`package.json`、`package-lock.json`、`.env.example`（130 个 tar 条目），明确排除 `.env`、`data/`、`node_modules/`、任何 `*.db` / 密钥。两个备份均保留，未删除。

## 5. 后端部署

**发布内容**：`faf3b50..fa74c5a` 中后端差异共 **25 个源码/迁移文件**（10 新增、15 修改）加 `.env.example`。`package.json`、`package-lock.json` 与生产完全一致，**无依赖变更，未安装/升级任何包**。发布包 `nexora-backend-v18-20270101-131502.tgz`（101,776 字节，SHA256 `b972e64572f27fb2cdc4d2abe27fcd797cb889175f12efede6e26ac71de318ec`）上传到 `/workspace/staging/nexora-v18-20270101-131502/` 后核对 tar SHA256 一致，26 个文件解包哈希与本地逐项一致，复制到 `/workspace/apps/nexora-test` 后 25/25 哈希再次一致。未上传本地数据库、`.env`、密钥或 `node_modules`。

**运行环境（核实）**：Node.js `v24.22.3`；npm `11.19.1`；`npm start` → `node src/index.js`；`DB_DRIVER=node:sqlite`；`NODE_ENV=production`；`DB_PATH=/workspace/apps/nexora-data/nexora.db`；`PORT=3000`；CORS 白名单 `https://nexora.christina.dpdns.org, https://nexora-lfb.pages.dev`。`.env` 未被本任务修改（13:30:48 平台唤醒流程重写了文件，只读核对键名与既有配置一致，含 `AI_KEY_ENCRYPTION_SECRET` 在位；未读取/打印值）。无新增环境变量需求。

**导入冒烟**：在生产目录用生产 Node 24 导入 `src/app.js` 并 `createApp()` 成功；`ensureKnowledgeIndex()` 为 10 篇种子文章建立 849 条词项。

**进程切换与冷启动**：LXI Managed Website 为 bwrap 沙箱按需进程，SSH 会话（独立 PID namespace）无法直接信号或观测宿主进程；文件落盘后等待平台回收旧进程，公网请求触发 `npm start` 冷启动。期间 Apache 于 13:32–13:39 返回 `503 Service Unavailable`（`Retry-After: 5`）共 4 次，按既有部署先例（间隔 45–60s 重试 1–2 次）在 **13:40:27Z 唤醒成功**（uptime 11s）。手动在 SSH 命名空间以生产配置 `npm start` 的启动日志实证：

```
[db] driver=node:sqlite (explicit)
[ai-recovery] stale pending scan: 0 orphaned turns (timeout=300s)
[nexora-api] listening on http://0.0.0.0:3000
[nexora-api] env=production schema=v18 db=/workspace/apps/nexora-data/nexora.db
[nexora-api] cors allow-list: https://nexora.christina.dpdns.org, https://nexora-lfb.pages.dev
[nexora-api] legacy contact-message token (non-console): disabled
```

**健康检查与认证墙**：`GET /health` → 200，`{"ok":true,"status":"ok","uptimeSeconds":…,"db":"up","schema":"ok","schemaVersion":18,"version":18,"environment":"production"}`，字段集最小、无环境变量/密钥/内部路径泄露；uptime 单调增长 11→23→601→776→1720→1812 秒，无崩溃重启循环。未登录 `POST /api/ai/chat`、`POST /api/ai/chat/stream`、`GET /api/ai/chat/quota`、`GET /api/admin/console/ai/support/overview`、`…/quota/global`、`…/knowledge/articles` 全部 **401**；合法 Origin 预检 **204**（Credentials/Allow-Headers/Expose-Headers Retry-After 正确），非法 Origin 预检 **401**。

**日志与异常**：LXI 面板/应用 stdout 日志在 SSH 沙箱内不可读（`/workspace/logs` 仅为指向不可读 virtualmin 路径的符号链接），因此以数据库遥测与 HTTP 响应做异常扫描：`ai_request_logs` 中 `AI_REQUEST_TIMEOUT` 6 条（5 条为 10:50–10:55 部署前历史超时，1 条为本次 13:52 非流式验收请求），`status=success` 15；`admin_audit_log` 近期 18 条无密钥/Cookie/聊天正文标记；无应用 5xx、无持续崩溃、无迁移错误、无启动恢复异常。

## 6. 前端发布

推送 `master` 触发 Cloudflare Pages 自动构建。**构建验收**：线上 `index.html` 引用 `assets/index-CvG8RPvi.js` 与 `assets/index-BzI2cMOu.css`，与本地 `VITE_API_BASE_URL=https://alexmike.lxi.be npm run build` 产物哈希完全一致（构建命令 `npm run build`、输出 `dist`）。线上 JS（602,007 字节）实测标记：`https://alexmike.lxi.be` ✓、`ai-quota-strip` ✓、`/admin/ai/knowledge` ✓、`/admin/ai/support` ✓、`/admin/ai/quota` ✓、`Outstanding token debt` ✓、`Built-in Nexora prompt` ✓、`chat/stream` ✓；**无任何 `localhost` 或密钥标记**。生产 API Base URL 正确且不含 localhost。

**可用性**：`https://nexora.christina.dpdns.org/` 200、`https://nexora-lfb.pages.dev/` 200；SPA 路由 `/admin/ai/quota`、`/admin/ai/knowledge`、`/admin/ai/support`、`/ai-chat` 均 200 且返回 SPA HTML。13:36 主域名曾出现一次 20s 代理超时（与后端唤醒窗口同期的网络瞬断），随后复测 200；14:13–14:15 最终复测时本地出口代理再次间歇性 TLS 握手失败/超时（主域名 3 次中 2 次 200、1 次 000；`pages.dev` 始终 200，同一 JS bundle 已完整取自 pages.dev 验证），判定为**本地验证链路网络瞬断**，非 Cloudflare/Pages 发布失败；其余静态资源与路由正常。部署 ID 未从当前环境取得（无 API 凭据），未伪称取得。

## 7. 生产功能验收

验收使用既有 Owner（id 1）、普通 Admin（id 3）、既有用户 test001（id 3）的**临时会话**（标记 UA `v18-release-acceptance`），验收结束已删除 3 条临时会话；未新建管理员、未修改真实用户额度、未删除任何业务数据。

| 类别 | 结果 |
| --- | --- |
| AI Chat | 真实浏览器 1440/1280/768/390 四档：悬浮入口 → 打开面板 → 额度条 → 关闭面板全部 PASS；额度条显示 `Requests left 7 / 20`、`Tokens left 191,090 / 200,000`、`Resets`（服务端真实快照），Send 可用，条带在面板内，无横向溢出。API 层：历史对话读取（8 个）、确定性 SSE 流（`message_start`→`content_delta`→`message_complete`→`done`，无 error）通过 |
| 知识库 | 10 篇 published / 849 词项；文档预览返回 `chat_visible` 与参考块字符数；检索测试命中 `support-tickets` 且 `would_call_provider=true`；测试文档 `v18-acceptance-temp-*` 走完 新建 draft → 预览（draft 不可见）→ published → disabled → 删除 全流程并留审计；列表/概览不返回正文、提示词或密钥 |
| 业务边界 | `Tell me a joke about cats` → `out_of_scope` 确定性拒答（model null、0 Token、仅计 1 次请求）；`I want a refund for my payment` → `human_support_required` 确定性引导 Tickets；检索测试覆盖 `nexora_support` / `out_of_scope` / `human_support_required` 三类判定；明显无关问题不调用 Provider |
| 双水桶 | 全局额度 20 请求 / 200,000 Token / 1000 全局上限 / 2048 单次上限 / UTC / chat_enabled=true；用户列表与 user3 详情（inherit、20/200000）正确；`waive-debt` 空 reason 与 `token-adjustments` amount=0 均被 400 拒绝（未产生写入）；列表无邮箱泄露 |
| 欠额管理 | 生产欠额列表为空、概览 `outstanding_debt_tokens=0`、无欠额用户；未执行任何真实豁免或额度调整（避免影响真实用户）；账本 append-only、余额计算式与唯一约束经真实结算验证；跨日欠额案例 1–8 由本地真实 SQLite 事务测试覆盖 |
| Admin 权限 | Owner 28 权限含 6 个新 Owner-only key；普通 Admin 对 AI 路由与 waive 全部 **403**；坏 CSRF token **403 csrf_failed**；Impersonation（只读）下 Owner-only API **403**、`me` 正确显示 actor/impersonation、结束后 Owner 恢复；近期 18 条审计无敏感标记 |
| Provider 真实请求 | 共 2 次受控单条请求（无循环/并发/压测）：① 13:52 非流式 `/api/ai/chat` 遇 `AI_REQUEST_TIMEOUT`（61s，Apache 侧 503），后端安全结算为 `failed`、`usage_source=uncertain`、0 Token、无账本写入；② 13:54 **SSE 路径成功**：`deepseek-flash`，`support.category=nexora_support`、`action=generate`、引用 3 篇知识文章，usage `prompt 718 + completion 172 = 890`，`upstream_ms 6426`，SSE 正常结束 |
| Token Usage 结算 | 成功请求预留 `d4385f48…` → `committed`、`charged_tokens=890`、`usage_source=provider`、`policy_mode=inherit`（策略快照）；`ai_usage_events` 同值 890；`ai_token_ledger` 唯一一条 `usage -890 / settlement:provider`；`ai_request_logs` success 6424ms；`ai_messages` 助手行 890；额度快照 Token 8020→8910（+890）、请求 12→13（+1），**无重复扣费、无重复账本/Usage 行** |

## 8. 测试结果

### 8.1 本地自动化测试（发布前重新真实执行）

| 项目 | 命令 | 结果 |
| --- | --- | --- |
| 后端全量 | `cd backend && npm test` | **714 / 714 PASS**（0 fail / 0 skip） |
| 前端全量 | `npm test` | **207 / 207 PASS**（34 文件） |
| TypeScript | `npx tsc -b --force` | **0 error** |
| 生产构建 | `VITE_API_BASE_URL=https://alexmike.lxi.be npm run build` | 成功；`index-CvG8RPvi.js` 601.44 kB（gzip 148.48 kB）、`index-BzI2cMOu.css` 53.88 kB |
| 浏览器四档视口（本地 CDP） | Admin 3 路由 × 4 视口；Chat × 4 视口 | Admin **12/12 PASS**；Chat **4/4 PASS** |

专项：`ai-phase20-knowledge-admin.test.js` 12、`ai-phase20-quota-ledger.test.js` 17（规格案例 1–8 + 并发/幂等/跨日/恢复 + HTTP 契约）、`ai-phase20-migration-recovery.test.js` 4（v17→v18、重复启动幂等、部分失败回滚、备份恢复）；前端新增 4 文件 12 项。发布前发现本机 gitignored `.env.local` 含 localhost 覆盖，已用显式生产 API base 重新构建验证；Cloudflare 从 Git 构建不含该文件，`src/config/site.ts` 生产默认即 `https://alexmike.lxi.be`。

### 8.2 生产只读检查

- HTTP：health、6 个未登录认证墙、CORS 合法/非法 Origin 预检、两域名与 4 个 SPA 路由、线上 bundle 指纹与 9 项标记。
- 数据库只读：`user_version=18`、`integrity_check=ok`、`foreign_key_check=0`、42 表 / 97 索引、28 权限 / 11 设置 / 10 文章 / 63 规则 / 849 词项、Provider 配置（njfu、`https://acm.njfu.edu.cn/aihub/api/v1`、openai-compatible、模型 `deepseek-flash`、60s 超时、active/healthy、密钥 active 仅 `key_hint` 掩码）、预留/Usage/账本/桶/审计/请求日志一致性与重复行扫描。
- 生产 API 验收套件：**56 / 56 PASS**（健康、认证墙、Owner 权限、概览、知识列表/预览/检索测试、CSRF、测试文档生命周期、规则/提示词、全局额度/欠额/用户列表/详情/校验写入、普通 Admin 403、Impersonation、用户额度快照、历史、确定性拒答/转接/SSE）。
- 真实浏览器验收：**16 / 16 PASS**（3 个 Admin 路由 × 4 视口 + Chat dock × 4 视口；无页面横向溢出；额度条在面板内；Send 可用；面板可关闭）。

### 8.3 生产真实写入测试（严格受控、可恢复）

临时会话 3 条（已删除）；Impersonation 只读行 1 条（已结束，保留作审计）；测试知识文档 1 篇（id 12，已删除，0 残留）；3 次确定性聊天 + 1 次确定性 SSE（0 Token，各计 1 次请求）；2 次真实 Provider 请求（1 超时、1 成功，共 890 Token）；**孤儿预留安全恢复 1 条**：10:50 部署前遗留的 `reserved` 行（usage 0、助手消息已 failed），用项目自带 `settleReservation` 幂等结算为 `failed` / `usage_source=error` / `charged_tokens=0`，恢复后 `reserved_left=0`、无重复账本、`integrity_check=ok`，未删除任何记录。

### 8.4 未完成 / 待观察测试

- **次日额度刷新与欠额偿还：待观察**（本次窗口距 2027-01-02T00:00:00Z 约 10 小时，不伪装 PASS；逻辑已由本地案例 1–8 真实事务测试覆盖）。
- 非流式 `/api/ai/chat` 路径本次一次 Provider 60s 超时；SSE 生产路径成功。未再次重复非流式请求（避免循环）。
- 生产应用 stdout 日志全文不可从 SSH 沙箱读取（已用 DB 遥测与 HTTP 替代）；Cloudflare 部署 ID 无凭据取得；真机软键盘、多实例压测、生产真实登录密码流程、长期 7×24 稳定性观察未在本窗口执行。

## 9. 风险和遗留问题

**未解决阻塞问题：无。** 发布链路、迁移、后端、前端、Owner 验收、Provider 真实请求与账本一致性均已通过。

**待观察事项**：次日 00:00 UTC 额度刷新与欠额偿还（本地案例 1–8 已验证）；首批真实用户请求后的 429/503、欠额分布与 SSE 中断率；非流式路径 Provider 超时是否为偶发。

**已知风险（不改代码，如实记录）**：
1. LXI 免费档按需进程 + Apache 代理约 33s 超时：冷启动期间首请求可能 503（`Retry-After: 5`），间隔重试可恢复；本次 13:32–13:40 复现并恢复。
2. 非流式 `/api/ai/chat` 一次 60s Provider 超时；历史成功调用均为 streaming。当前前端默认 SSE 路径，实测成功。
3. 前端 bundle 601.44 kB 触发 Vite >500 kB 提示（既有，非本次引入）；ESLint 项目未配置。
4. 历史评估已标注跨站第三方 Cookie 在 Safari/iOS 的限制；本次 Chrome 真实浏览器验收正常。
5. 回滚风险：**代码回滚不等于数据库回滚**。新后端依赖 v18 schema；若需回滚后端代码必须先评估与 v18 schema 兼容性。数据库备份（v16）与应用文件备份均已保留且 SHA256 验证，可支持恢复演练。

## 10. 最终状态

| 项 | 状态 |
| --- | --- |
| 已合并 `master` | ✅ fast-forward `faf3b50 → fa74c5a` |
| 已推送 GitHub | ✅ `master` 与 `feature/nexora-final-completion` 均为 `fa74c5a`（远端 refs 复核） |
| 已完成 Cloudflare 发布 | ✅ 线上 bundle 与本地生产构建哈希一致，两域名可访问 |
| 已完成 LXI 后端部署 | ✅ 25 文件哈希校验、冷启动 `schema=v18`、`/health` 200 |
| 已完成 Migration 018 | ✅ v16 → v18（017 + 018），历史数据完整 |
| 已完成生产 Owner 验收 | ✅ Owner/普通 Admin/Impersonation 权限墙、知识库与额度页面真实浏览器 16/16 |
| 已完成 NJFU 真实 Provider 验收 | ✅ 单条 SSE 请求成功，890 Token 结算与账本/Usage/预留一致、无重复扣费 |

**明确未执行**：未读取/替换生产密钥，未更换 Provider/模型，未改无关生产环境变量，未删除用户/对话/Tickets/Usage，未购买服务或产生额外费用，未 force push，未删除生产备份，未在生产人为制造欠额或压测。
