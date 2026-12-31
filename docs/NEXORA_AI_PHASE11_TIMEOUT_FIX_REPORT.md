# Nexora AI — 超时处理 / 遥测 / Retry 修复报告（Phase 11）

> 分支：`fix/ai-timeout-telemetry`（基于 master `229aca3`，未触碰 master、无 force push）
> 日期：2026-12-31 · 依据诊断报告：`NEXORA_AI_TIMEOUT_DIAGNOSIS_20261231.md`
> 边界遵守：未部署生产、未改生产 DB/环境变量/密钥、未调用真实 NJFU API、未删除任何生产记录。

---

## 一、根本原因与修复内容

**根因**：生产唯一失败请求（`06e92a79`）是后端→NJFU 上游传输层超时——30s Provider 窗口对正常的 deepseek-flash 推理偏短；且失败遥测缺陷掩盖了真相（latency 记 NULL → Dashboard 显示 "0 ms"、HTTP 无值显示 "—"、失败消息未关联 request_log）。

| # | 修复 | 文件 |
|---|---|---|
| 1 | Gateway 总超时默认 60s → **90s**（env `AI_GATEWAY_TOTAL_TIMEOUT_MS` 仍可覆盖） | `backend/src/config/index.js` |
| 2 | **Migration 016**：`ai_settings.request_timeout_ms` 30000→60000、`ai_providers.timeout_ms` 30000→60000（均仅当仍为 30000 时，Owner 自定义值不动） | `backend/src/database/migrations/016_ai_timeout_tuning.sql`、`database/index.js` |
| 3 | 失败 attempt 记录**真实耗时**（路由引擎错误路径，含 prepare 阶段与 adapter 阶段） | `backend/src/ai/routingEngine.js` |
| 4 | 失败 assistant 消息回填 `request_log_id`，与网关日志关联 | `backend/src/services/aiChat.js`、`repositories/aiChat.js` |
| 5 | 前端 AI 聊天独立超时 **120s**（>90s 网关上限，结构化 504 必达 UI，不再被前端 60s 掐断成网络错误） | `src/api/account.ts`（`AI_CHAT_TIMEOUT_MS`，仅 `aiSendMessage` 使用，其余接口仍 60s） |
| 6 | Dashboard 失败条目 NULL 耗时显示 `—`（不再显示 0 ms）；HTTP 仍显示 `—` | `src/pages/admin/ai/AdminAiDashboard.tsx` |

## 二、LXI 运行限制核查（如实标注）

- **实证**：生产 32 秒请求（15:50:13→15:50:45）完整穿透反向代理并把 504 结构化响应送达前端 → 代理容忍 ≥32s。
- **面板栈**：panel.lxi.be 响应头显示 MiniServ/Virtualmin + PleskLin 托管栈；SSH 沙箱内不可读 nginx/代理配置，**60–90s 区间无法从服务端配置证实**。
- **设计决策**：采用「60s Provider + 90s Gateway + 120s 前端」的同步延长方案——即使代理上限恰为 60s，60–90s 区间的请求也只是回到"失败"现状（不劣化），而 32–60s 区间（本次事故区间）从必失败变为大概率成功。
- **异步任务轮询方案（备选，未实施）**：若生产观测到 >60s 推理常态化，下一步改为 `POST /api/ai/chat` 返回 202 + request_id，前端轮询状态直至 completed/failed——每个 HTTP 请求都短，彻底免疫代理超时。已具备基础：pending 消息/预留/Phase 8A 启动恢复扫描均为该方案预留。

## 三、超时架构（修复后）

```
前端 aiSendMessage            120s AbortSignal.timeout（仅聊天接口）
  └─ Gateway 总预算           90s（AI_GATEWAY_TOTAL_TIMEOUT_MS，默认 90000）
       └─ 单次 attempt        min(剩余预算, request_timeout_ms=60s, provider.timeout_ms=60s, 90s)
            └─ safeProviderFetch  requestOnce 定时器 + SSRF 校验，超时→ambiguous=true
失败 attempt                  现在记录真实 latency_ms；无 HTTP 响应 → http_status=NULL → 显示 "—"
```

## 四、Retry 与 Token 安全（未破坏现有幂等）

- **不变量保持**：`Idempotency-Key: <requestId>` 仍随上游请求发送；`ai_usage_events` 唯一偏索引仍保证单逻辑请求最多 1 条账本；ambiguous 超时在最后候选上**绝不盲发**（routingEngine.js:157）。
- 预留策略不变：timeout → `failed`（不释放，因上游可能已处理）；本次 0 token / 0 成本已由测试复核。
- 已知边界（诚实声明）：NJFU 侧是否处理过 ambiguous 请求仍无法本地判定；上游若不支持 Idempotency-Key 则无法防上游重复计费——与 Phase 3 设计一致，本次未改变。

## 五、新增测试与完整结果

**新增 3 个测试文件、11 个测试用例**（覆盖任务要求 10 项场景）：

- `backend/test/ai-timeout-telemetry.test.js`（6 项）：① Provider 正常响应；② 慢响应（150ms<1000ms 窗口）成功且记录耗时；③ 上游无响应 → timeout 记录真实 latency、http_status=NULL、ambiguous、**仅 1 次上游 POST 不重发**；④ 服务层失败 → assistant 消息关联 request_log_id + 预留 `failed`；⑤ 用户消息 completed / 助手 failed 状态一致性；⑥ 同 requestId 两次调用 → 账本仅 1 条（防重复扣费）。
- `backend/test/ai-timeout-config.test.js`（1 项）：Gateway 默认 90s。
- `src/pages/admin/ai/AdminAiDashboard.test.tsx`（3 项）：NULL 耗时显示 `—` 且**不含 "0 ms"**、真实耗时正常显示数值、前端聊天 120s > 90s 网关上限。

（前端超时/后端超时/HTTP 错误/幂等/预留结算等其余场景由既有 `ai-phase3-gateway`、`ai-phase4-chat-api`、`ai-phase8-recovery` 套件覆盖，全部通过。）

**完整测试结果**：

| 套件 | 结果 |
|---|---|
| 后端 `npm test`（node --test） | **624/624 通过**（含迁移版本断言 15→16 同步更新） |
| 前端 `npx vitest run` | **146/146 通过**（23 个文件，含新增 3 项） |
| `npx tsc --noEmit` | 0 错误 |
| `npm run build`（Vite） | ✓ built in 6.92s |

## 六、修改文件清单（代码提交）

```
M  backend/src/config/index.js                    （Gateway 总超时默认 90s）
M  backend/src/ai/routingEngine.js                （失败 attempt 记录真实耗时）
M  backend/src/services/aiChat.js                 （失败消息回填 request_log_id）
M  backend/src/repositories/aiChat.js             （failAssistantMessage 支持 requestLogId）
M  backend/src/database/index.js                  （注册 migration 16）
A  backend/src/database/migrations/016_ai_timeout_tuning.sql
A  backend/test/ai-timeout-telemetry.test.js
A  backend/test/ai-timeout-config.test.js
A  src/pages/admin/ai/AdminAiDashboard.test.tsx
M  src/api/account.ts                             （AI_CHAT_TIMEOUT_MS=120s）
M  src/pages/admin/ai/AdminAiDashboard.tsx        （NULL → "—"）
M  backend/test/*（15 个既有测试的 LATEST_VERSION/user_version 断言 15→16）
```

## 七、Git 提交记录

```
<fix-hash>    fix(ai): widen timeout chain, record failure latency and link failed turns to gateway logs
<docs-hash>   docs(ai): phase 8B-11 release, deployment and timeout diagnosis reports
```

（远端分支 `fix/ai-timeout-telemetry` 已推送，未触碰 master、未使用 force push。）

## 八、生产部署注意事项（下一阶段由您授权执行）

1. **后端部署**（32+ 文件中的本次 5 个源文件 + 新迁移）后，首次启动自动应用 **v16** 迁移（additive、guarded，幂等可重跑）。
2. 迁移生效后 `request_timeout_ms=60000` 自动生效；**无需修改生产环境变量**（90s 为新代码默认值；生产未显式设置 `AI_GATEWAY_TOTAL_TIMEOUT_MS`）。
3. 前端需随本次一起重新构建发布 CF Pages（120s 聊天超时）。
4. **建议授权一次最小连通性验证**：以已验证账号发一次真实对话（这正是此前失败的路径）；预期最坏 60–90s 内返回结构化 504、最快数秒成功。
5. 观测点：Dashboard 的失败耗时将显示真实毫秒数；若 >60s 超时开始常态化，启动「异步任务轮询方案」（见第二节）。
6. LXI 冷启动（首请求 ~15s 唤醒）与本次修复正交：120s 前端预算已把唤醒时间纳入容差。

**本任务到此停止，等待您审核后再决定是否部署。**
