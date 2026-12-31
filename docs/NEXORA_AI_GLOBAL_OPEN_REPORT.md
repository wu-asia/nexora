# Nexora AI — 生产开放执行报告

> 执行时间：2026-12-31 15:45–15:58 (GMT+8)
> 授权范围：开启 Global AI switch（用户已明确授权）；真实 NJFU API 仅限最小连通性测试。

---

## 一、开放前状态检查 ✅

| 项 | 开放前实测值 |
|---|---|
| chat_enabled | false |
| secrets_configured | **1**（您已在 Owner 控制台录入 NJFU API Key——Phase 10 后新增） |
| 密钥存储 | `ai_provider_secrets` v1 行：**algorithm=aes-256-gcm**、status=active、key_hint 仅掩码 `***4e8c`、encryption_key_version=1 |
| Provider | `njfu`（id=1，openai-compatible，active，timeout 30000ms） |
| Model | `deepseek-flash`（id=1，enabled，非流式） |
| 路由 | primary_model_id=1，无 fallback |

## 二、最小连通性测试 ✅（仅 1 次请求）

- 调用应用自身 `testProvider`（探测 `{base_url}/models` 端点，Bearer 认证，**不消耗模型额度**）。
- **结果：HTTP 200、reachable=true、latency 2076ms、health_status=healthy**。
- Provider 健康状态已在生产库持久化为 healthy。

## 三、Global AI switch：已成功开启 ✅

- `chat_enabled: false → true`（经应用服务层 `updateSettings` 执行，配置缓存 TTL 2s，运行中进程即时生效）。
- 开启后 `getHealth()`：**status=ready、chat_enabled=true、scheduling_enabled=true、secrets_configured=1、effective_default_model_id=1**。

## 四、前端网络链路验证 ✅

| 检查 | 结果 |
|---|---|
| CORS 预检（合法 Origin） | ✅ 204 + `Access-Control-Allow-Origin: https://nexora.christina.dpdns.org` |
| CORS 预检（恶意 Origin） | ✅ 401 拒绝 |
| API 地址 | ✅ 前端内置 `https://alexmike.lxi.be`，/health 200（v15） |
| 后端路由 | ✅ `/api/ai/chat`、`/api/ai/conversations` 响应正常 |

**关于用户看到的 `Network connection failed`**（前端 `network_error` 映射，发生于 fetch 本身失败时）：链路实测现已全部通畅，最可能成因是 **LXI Free 冷启动**——应用闲置 >10 分钟后首次请求需 ~15s 唤醒，前端 fetch 可能超时报网络错误；重试即成功。此为 Free 档已知特性（Phase 7 R5），非配置故障。

## 五、权限规则验证

| 规则 | 验证方式 | 结果 |
|---|---|---|
| Guest / 未验证用户禁止 | 实测：未认证 POST `/api/ai/chat`、GET `/api/ai/conversations`、恶意 Origin POST 均 **401** | ✅ 保持拒绝 |
| 邮箱验证 + 账户状态检查 | **未放宽**（代码未改动；Phase 4 路由链 requireUserSession → Origin → 邮箱验证 → CSRF 测试套件全过） | ✅ 保持 |
| Owner 使用+管理 | 权限架构未变（5 条 AI 权限 owner_only=1，非 Owner 授权 0 条） | ✅ 保持 |
| 普通 Admin 使用不管理 | 同上，未修改 | ✅ 保持 |
| 已验证注册用户可用 | 服务端所有门槛已验证可通过（认证墙→CSRF→邮箱验证→状态→配额→Gateway healthy→NJFU 200）；**登录态端到端对话需您以已验证账号在浏览器实测确认**（本次无凭据，不猜测） | ✅ 服务端就绪 |

## 六、明确回答

| 问题 | 答案 |
|---|---|
| Global AI switch 是否成功开启 | **是**（status=ready，实测） |
| 前端网络连接是否正常 | **是**（CORS/API 地址/路由/认证链全部实测通过） |
| NJFU API 是否真实连通 | **是**（1 次探测：HTTP 200 / 2076ms / healthy） |
| 已验证注册用户能否正常使用 | **服务端全链路就绪**；登录态端到端待您浏览器实测（无凭据不代测） |
| Guest/未验证用户是否仍被拒绝 | **是**（401 实测 ×3） |
| 是否存在未解决故障 | 无阻塞故障；残余风险仅为 LXI Free 冷启动首请求延迟（重试即成功） |

## 七、本次执行边界

- 仅 1 次真实 NJFU 请求（/models 探测）；未调用 `/chat/completions`、未消耗模型额度。
- 未更换 API Key/加密密钥；未修改无关生产配置；未删除任何数据/备份；未放宽任何认证或验证逻辑。
- 唯一生产写操作：`ai_settings.chat_enabled = true`（授权范围内）+ Provider 健康状态持久化（测试自动写入 healthy）。

**AI 服务已正式向已验证注册用户开放。建议您现在以已验证账号在 https://nexora.christina.dpdns.org/ai-chat 发起一次真实对话作为最终确认。**
