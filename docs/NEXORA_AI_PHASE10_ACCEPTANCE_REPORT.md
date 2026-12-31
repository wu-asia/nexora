# Nexora AI — Phase 10：生产环境整体验收报告

> 验收时间：2026-12-31 15:32–15:40 (GMT+8)
> 方式：全程只读验收（HTTP 探测 + SSH 只读 + 代码证据比对）。未执行迁移、未创建备份、未修改任何生产数据/配置、未调用真实 NJFU API。

---

## 1. 验收结论

**PASS（有条件就绪）**：生产部署、数据库、加密、权限架构、备份全部验收通过；AI 服务处于设计内的安全关闭状态。**开启 AI 服务仅剩两项外部输入**：① 录入真实 NJFU API Key；② Owner 授权后开启 `chat_enabled`。

---

## 2. 生产前后端版本及部署状态

| 项 | 结果 | 证据 |
|---|---|---|
| 后端 `/health` | **PASS** | HTTP 200：`ok:true, db:up, schema:ok, schemaVersion:15, version:15, environment:production`（uptime 1601s 实测） |
| 后端代码 = Git 发布 | **PASS** | 32 个运行时文件 SHA-256 与提交 `c8db5fc`/`b113bd8` 树逐一比对一致（Phase 9 实测 32/32） |
| 前端生产构建 | **PASS** | `https://nexora.christina.dpdns.org/` 上线 `index-CcLlj6PH.js`（498KB），实测含 `ai-chat`×9 与 `/api/admin/console/ai`；对应 master `229aca3` |
| AI 页面可达 | **PASS** | `/ai-chat`、`/admin/ai`、`/admin/ai/providers` 均 HTTP 200（SPA 路由） |
| CORS 配置 | **PASS** | 合法 Origin 预检 204 + 精确 ACAO + credentials；恶意 Origin 预检 **401 拒绝** |

## 3. 数据库完整性与数据验证

| 项 | 结果 | 证据 |
|---|---|---|
| Schema 版本 | **PASS** | user_version = **15** |
| 表数量 | **PASS** | **35** 张（25 业务 + 10 AI） |
| integrity_check | **PASS** | `ok` |
| 外键约束 | **PASS** | `foreign_key_check` 0 违规 |
| 原有业务数据 | **PASS** | users=3 / administrators=2 / feedback=1（与迁移前基线一致） |
| AI 使用痕迹 | **PASS** | ai_messages=0、ai_conversations=0、ai_usage_events=0（干净初始态） |

## 4. 加密密钥与 Provider 安全状态

| 项 | 结果 | 证据 |
|---|---|---|
| `AI_KEY_ENCRYPTION_SECRET` 存在 | **PASS** | SET，长度 44（不回显值） |
| 与其他秘密独立 | **PASS** | ≠ IP_SALT、≠ FORM_SECRET（值比较布尔输出） |
| `.env` 权限 | **PASS** | `600` |
| 应用已加载密钥 | **PASS** | Phase 9 `getHealth()` 实测 `encryption_configured: true` |
| Provider Secret 加密算法 | **PASS（代码证据）** | `aiKeyEncryption.js` 强制 `aes-256-gcm`，解密时校验 algorithm/iv/authTag；生产 `ai_provider_secrets` 当前 0 行（尚无密钥可存） |
| 日志泄露扫描 | **PASS（尽力范围）** | 可访问的日志文件（npm logs 等）0 处 `sk-aihub`/密钥模式命中；应用 stdout 由平台托管不可直接读取——标注为"可见范围内未发现" |
| 当前安全开关 | **PASS** | `chat_enabled=false`、`secrets_configured=0`、`scheduling_enabled=false` |

## 5. Provider 与模型配置

| 项 | 结果 | 证据（生产库实值） |
|---|---|---|
| Provider `njfu` | **PASS** | id=1，`njfu-ai-hub`，`openai-compatible`，**active**，timeout 30000ms |
| Base URL | **PASS** | `https://acm.njfu.edu.cn/aihub/api/v1`（与用户确认的官方地址逐字一致） |
| 模型 | **PASS** | id=1 `deepseek-flash`，enabled=1，`supports_streaming=0`（非流式）；`glm-5.3` 不在库中 |
| 默认路由 | **PASS** | routing_policy id=1：primary_model_id=1，fallback=null，enabled=1 |
| SSRF 主机白名单 | **PASS（代码证据）** | `aiUrlGuard.js` 白名单含 `acm.njfu.edu.cn`，HTTPS 强制 + DNS 固定解析 + 重定向限 2 跳（Phase 2 SSRF 测试套件覆盖） |
| Secret 管理接口 | **PASS（代码证据）** | `POST/DELETE /api/admin/console/ai/providers/:id/secret` 存在（requireOwner + `ai.providers.manage`）；录入后 AES-256-GCM 加密落库 |
| 调度条件 | **PASS（代码证据）** | `isModelSchedulable` 要求 enabled 模型 + enabled/active Provider + `chat_enabled`；三项中 `chat_enabled=false` → 不会产生真实调用 |

## 6. 管理端权限验收

| 项 | 结果 | 证据 |
|---|---|---|
| 未授权访问管理 AI API | **PASS** | 未认证 GET `/api/admin/console/ai/providers` 与 `/settings` 均 **401**（错误 JSON 干净，无内部信息） |
| Owner-only 数据库约束 | **PASS** | 5 条 AI 权限（providers/models/settings.manage + logs/usage.view）`owner_only=1`；非 Owner 授权 **0 条** |
| 前端三层防护 | **PASS（测试套件证据）** | Phase 5 `AdminAiAccess.test.tsx`：requireOwner（后端）+ AdminLayout 隐藏（ownerOnly 过滤）+ AdminAiGuard 重读 `/console/me`；617 后端测试含越权/Impersonation/未授权模型用例 |
| Owner/普通 Admin 登录态实测 | **NOT TESTED** | 需真实 Owner/Admin 账号登录生产——本次未持有凭据且不得创建测试账号（会写入业务数据） |

## 7. 用户端功能验收

| 项 | 结果 | 证据 |
|---|---|---|
| AI 对话页面加载 | **PASS** | `/ai-chat` HTTP 200，bundle 含完整聊天组件 |
| 未授权请求拒绝 | **PASS** | 未认证 POST `/api/ai/chat`、GET `/api/ai/conversations` 均 **401**（"Please sign in to your account"，无泄露） |
| 会话列表/历史/新建/删除/隔离 | **NOT TESTED（生产）** | 需注册用户登录态；生产创建测试账号会写入业务数据，超出本次授权。**代码级证据**：Phase 4/6 测试覆盖所有权 SQL 强制隔离、事务删除、历史截断（617 项含并发额度用例全过） |
| 网络异常/错误处理 | **PASS（代码证据）** | 失败消息状态机（failed + 错误码）、8 类 AI 错误统一文案；前端 AI_* 错误码映射（Phase 4/5 测试） |
| 真实对话端到端 | **BLOCKED** | 依赖真实 NJFU API Key + `chat_enabled=true` + 用户明确授权 |

## 8. 备份与恢复验证

| 项 | 结果 | 证据 |
|---|---|---|
| 备份存在 | **PASS** | `/workspace/backups/nexora-prod-v11-pre-ai-20261231-065819.db`（404 KiB，权限 600） |
| SHA-256 一致 | **PASS** | 实测 `01e9d485ae403373dffa58ee98573b127058a035afe89eeba384c951de0353f8` = Phase 9 记录 |
| 备份完整性 | **PASS** | 独立打开 integrity ok、user_version=11 |
| 恢复演练记录 | **PASS** | Phase 9 已在独立临时路径演练成功（integrity ok、users=3，临时文件已清理） |
| 未重复创建/覆盖备份 | **PASS** | 本次验收零写操作 |

## 9. 未通过 / 未验证 / 阻塞项目汇总

| # | 项 | 状态 | 说明 |
|---|---|---|---|
| 1 | Owner/Admin 登录态下的管理端实测 | **NOT TESTED** | 需凭据；代码+测试套件已覆盖 |
| 2 | 登录用户的会话全流程（列表/新建/删除/隔离） | **NOT TESTED** | 生产建测试账号需授权 |
| 3 | NJFU 真实连通性 | **BLOCKED** | 无 API Key + 未授权（本次明确禁止调用） |
| 4 | 端到端真实 AI 对话 | **BLOCKED** | 同上，且 `chat_enabled=false` |
| 5 | 应用 stdout 日志泄露检查 | **PARTIAL** | 平台托管日志不可直接读取；可见日志 0 命中 |

**无 FAIL 项。**

## 10. 是否具备开启 AI 服务的条件

**具备**——技术侧全部就绪：Schema v15、加密已加载、Provider/模型/路由配置正确、权限架构 Owner-only、备份与回滚能力完备。开启仅需两步（均待您的输入/授权）：

1. **提供完整 NJFU API Key** → Owner 经 `POST /api/admin/console/ai/providers/1/secret` 录入（AES-256-GCM 加密，仅存密文）。
2. **授权最小连通性测试**（1 次 `/models` 探测 + 1–2 次 `/chat/completions` 短调用）→ 通过后 Owner 开启 `chat_enabled`。

当前生产 AI 服务保持关闭：`chat_enabled=false`、`secrets_configured=0` ✅

---

*Phase 10 验收完成，已停止。等待您审核后进入真实 Key 录入与连通性测试授权流程。*
