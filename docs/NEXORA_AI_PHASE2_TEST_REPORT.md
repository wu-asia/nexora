# Nexora AI — Phase 2 测试报告

- 阶段：Admin API 管理（Phase 2）
- 分支：`feature/ux-completion`（与 Phase 0/1 一致，未切分支、未提交/推送）
- 日期：2026-12-30
- 结论：**全部通过（PASS）**；未部署生产，未修改生产数据库，未发起任何公网第三方 API 调用。

## 1. 测试环境与隔离

- 所有新增测试使用 `os.tmpdir()` 下的隔离临时 SQLite 数据库，测试结束自动删除。
- 连接测试使用本机 `127.0.0.1` mock upstream，依赖显式非生产参数 `AI_ALLOW_INSECURE_PROVIDER_HTTP=true`；生产环境该参数强制 `false`。
- `AI_KEY_ENCRYPTION_SECRET` 使用测试专用随机字符串；密钥明文仅存在于测试常量与 mock 请求头中，不落盘、不进日志。

## 2. 新增测试文件

| 文件 | 用例数 | 覆盖 |
| --- | ---: | --- |
| `backend/test/ai-phase2-admin-api.test.js` | 9 | 全接口 HTTP 集成、鉴权/CSRF/Impersonation、密钥加密与掩码、连接测试、调度实时生效、删除占用 Provider、审计与日志脱敏 |
| `backend/test/ai-phase2-ssrf.test.js` | 5 | HTTPS 强制、私有/回环/链路本地/CGNAT/元数据/IPv6 阻断、任意主机/凭据/查询串/端口阻断、DNS 固定与重定向限制 |
| `backend/test/ai-phase2-upgrade.test.js` | 1 | v12 → v13 additive 迁移、旧数据保留、新列默认值、新设置项、Owner 会话兼容 |

合计新增 **15 项测试**，全部通过。

### 关键断言明细

1. **鉴权边界**：未登录 401；普通 Admin 访问 `/providers`、`/settings` 均 403；CSRF 错误 403 `csrf_failed`。
2. **Impersonation**：Owner 模拟普通 Admin 时，GET 与 POST AI 接口均 403，且数据库中未产生任何新 Provider。
3. **Provider SSRF**：
   - `https://evil.example.com/v1` → 400 `ai_provider_url_blocked`；
   - 私有/回环/链路本地/CGNAT/保留 IPv4、非全局 IPv6、IPv4-mapped 私有地址、DNS 任一回答为私有地址 → 全部阻断；
   - 重定向超过 2 跳、重定向至 `169.254.169.254` → 400 `ai_provider_url_blocked`；跨域重定向自动剥离 `Authorization`；
   - 自定义 `lookup` 固定已校验 IP，Host/SNI 保持原值。
4. **API Key**：
   - 返回 `key_hint: "***9876"`，响应体与审计日志中均无明文 `sk-live-SUPERSECRET-9876` 与密文；
   - 数据库 `ciphertext` 非明文且含 auth_tag；轮换生成 `secret_version=2` 并清空旧版本密文；删除后无 active 密钥。
5. **Provider / Model 连接测试**：有效密钥 200 `reachable=true`；错误密钥 401 `reachable=false, health_status=degraded`；`deepseek-flash` 在上游 `/models` 中被确认 `model_available=true`；不支持的模型 ID 400。
6. **调度设置**：
   - 选禁用模型为默认 → 400；设置主备模型、超时、输出 Token、全局开关、配额、上下文限制 → 200；
   - 禁用默认模型后 `resolved.effective_default_model_id` 立即变为备用模型（`used_fallback_as_default=true`）；再禁用备用模型则 `scheduling_enabled=false`；重新启用后恢复，**无需重启**。
7. **删除占用 Provider**：启用中/含密钥/含模型时 409 `provider_in_use`；按序清理依赖后删除成功；全新未使用 Provider 可直接删除。
8. **日志与统计**：状态/时间范围筛选、分页正确；日志字段白名单不含密钥、Session、CSRF、密文；统计汇总与按模型/错误类别/按日聚合正确；`/health` 不泄露密钥。
9. **审计事件**：`ai_provider_created`、`ai_provider_updated`、`ai_provider_deleted`、`ai_provider_secret_updated`、`ai_provider_secret_deleted`、`ai_model_created`、`ai_model_updated`、`ai_model_deleted`、`ai_default_model_changed`、`ai_fallback_model_changed`、`ai_global_enabled`、`ai_global_disabled`、`ai_settings_updated` 均在 `/api/admin/console/audit` 中可查，且无明文密钥。
10. **迁移升级**：含 v12 数据与 Owner 会话的库升级到 v13 后，`provider_type='njfu-ai-hub'`、`enabled=0`、`timeout_ms=15000`，新增 `auto_fallback_enabled=true`、`default_context_length=8192`，旧模型与会话保持可用，普通 Admin 未获得任何 `ai.*` 授权。

## 3. 全量回归结果

| 命令 | 结果 |
| --- | --- |
| `cd backend && npm test` | **561 / 561 通过**，0 失败（含 Phase 1 原 546 项 + 新增 15 项） |
| `npx tsc --noEmit -p tsconfig.app.json` | 0 错误 |
| `npx vitest run` | **123 / 123 通过**（19 个测试文件） |

### 版本断言同步

迁移 013 将 `LATEST_VERSION` 从 12 提升至 13、`ai_settings` 种子从 6 增至 8；同步更新了 11 个既有测试中的版本/数量断言（`admin-lifecycle-upgrade`、`admin-permissions-upgrade`、`admin-phase4-upgrade`、`admin-phase5-upgrade`、`ai-phase1-foundation`、`ai-phase1-upgrade`、`driver-contract`、`email-domain-allowlist`、`schema-username-unique`、`user-accounts`、`user-migration-upgrade`），未降低任何测试标准、未删除或改写业务逻辑以适配测试。

## 4. 未覆盖 / 已知限制

- NJFU AI Hub 的真实端点与协议、API Key 及 `deepseek-flash` / `glm-5.3` 实际可用性仍待核实；本阶段未发起真实公网请求，因此 `/providers/:id/test` 与 `/models/:id/test` 只针对本地 mock 上游做了验证。
- 用户侧 AI Chat API、流式响应、配额执行与真实调度器属于后续阶段；Phase 2 仅提供 Owner 管理 API 与调度资格解析 `resolveSchedulableRouting()`。
- 生产数据库仍为 v11；Phase 1 与 Phase 2 均未部署生产，后续部署需单独授权并备份数据库。
