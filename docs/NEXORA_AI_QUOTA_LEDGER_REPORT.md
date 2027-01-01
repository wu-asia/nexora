# Nexora AI 双水桶额度与 Token 欠额账本报告

> 代码提交：`15e8132`（分支 `feature/nexora-final-completion`，基线 `7ee74a3`）
> 验证环境：本地隔离临时 SQLite（schema v18），真实事务执行；未使用 mock 余额字段，未触碰生产数据库。
> 结论：**COMPLETE（本地实现与验证范围内）**。

## 1. 双水桶模型

每个用户每天同时受两个独立维度约束，两者都满足才允许发起新请求：

1. **每日请求次数桶**：按 `ai_chat_quota_reservations` 计数，新消息计一次（普通与 SSE 均一次；SSE delta 不重复计；历史读取/刷新/重连恢复不计；同一 `request_id` 唯一约束不重复扣）。达到上限禁止新请求，次日刷新不结转、不欠额。
2. **每日 Token 桶**：按业务时区（`ai_settings.quota_timezone`，默认 UTC）划分额度日；发起时只要仍有可用余额即允许当前请求**完整执行**（不中途截断），超出部分形成负余额 / 欠额；次日发放的新额度优先自动偿还欠额。

全局默认（`ai_settings`）：`daily_requests_per_user`、`daily_tokens_per_user`、`daily_requests_global`、`max_output_tokens`（单次最大 token）、`chat_enabled`、`quota_timezone`。全局修改后，未覆盖该维度的继承用户自动采用。

## 2. 个人额度四态

`ai_user_quota_policies(user_id, mode, daily_requests_limit, daily_tokens_limit)`：

| 模式 | 语义 | 说明 |
| --- | --- | --- |
| `inherit` | 继承全局（可按维度继承） | 默认；未设置的行等同 inherit |
| `custom` | 独立额度 | 可只覆盖请求次数或只覆盖 Token；`NULL` 维度继续继承全局 |
| `unlimited` | 无限额度 | **不可用 0 表示**；不落 token 桶、不产生欠额，但仍保留单次最大 token、并发与滥用防护 |
| `disabled` | 禁止使用 | 与 unlimited 明确区分；返回 403 `ai_user_disabled` |

全局默认、用户覆盖、当前有效额度、策略状态在数据库与业务层分别表达：`resolveQuotaPolicy(userId, settings)` 返回 `mode`、有效限额以及 `request_source` / `token_source`（global / custom / unlimited / disabled）。

## 3. 账本与不变量（Migration 018）

- `ai_token_daily_buckets(user_id, quota_day)`：`allowance_tokens`（当日发放）、`debt_opening`（历史欠额转入）、`adjustment_tokens`（有符号人工调整）、`waived_tokens`（人工免除）、`policy_mode`。
- **余额永远计算，不存储可变的 `remaining_tokens`**：
  `balance = allowance + adjustment + waived − debt_opening − 当日 usage`
  其中 usage 来自不可变的 `ai_usage_events`（排除以 `unlimited/disabled` 策略快照准入的消耗）。因此刷新、重新登录、重启、迁移、改全局/个人策略都不会让欠额消失。
- `ai_token_ledger` 为 append-only 审计镜像：`entry_type ∈ grant | auto_repay | admin_adjust | debt_waiver | usage | policy_change`，`amount` 有符号（发放/偿还/调整/免除为正，usage 为负）。约束：
  - `idempotency_key` 唯一部分索引 → 每日发放/自动偿还/人工操作幂等；
  - `usage` 每个 `request_id` 唯一部分索引 → 重试/恢复不重复扣减；
  - `request_id`、`admin_id`、`reason` 可审计追踪。
- `ai_chat_quota_reservations` 扩展：`policy_mode`、`daily_requests_limit`、`daily_tokens_limit`（发起时策略快照）、`charged_tokens`、`usage_source`、`settled_at`。
- `ai_token_daily_buckets` 生成规则（`ensureBucket` / `materialiseBucket`，均在同一事务）：
  - 新的一天：`debt_opening` = 上一已生成桶的未清欠额；按天向后补齐跳过的日期（最多 3700 天防死循环）；过去日未用额度作废，只结转欠额；
  - 每天记录 `grant`（幂等 `grant:userId:day`）与 `auto_repay`（幂等 `repay:userId:day`，金额 `min(欠额, 当日额度)`）；
  - 历史 `policyModeAt` 为 `unlimited/disabled` 的日期跳过（既不发放也不偿还），因此切换模式不会抹掉或凭空产生欠额；
  - 当日 allowance 随当前有效策略变化时更新当日桶并写 `policy_change` 账本；历史桶的发放额与债务不被改写。
- 请求次数计价谓词（`usedRequestsForDay` 与全局上限共用）：
  `status IN ('reserved','committed','failed') OR (status='released' AND charged_tokens > 0)`。
  即“已准入即计一次”；pre-provider 零消耗释放（参数校验失败、额度拒绝等）不计；客户端取消但已产生部分消耗计一次。

## 4. 准入、预留与结算

`reserveQuotaSlot`（单事务）：解析策略（读 `ai_user_quota_policies`，兼容旧的 `ai_user_quota_overrides`）→ disabled 拒绝 → 请求桶上限检查 → token 余额/欠额检查（必要时生成当日桶）→ 全局每日请求上限检查 → 插入 `reserved` 预留行并快照策略与账期日。失败返回稳定原因：`user_disabled`、`user_quota`、`token_debt`、`token_quota`、`global_quota`。

`settleReservation(requestId, {status, usage, usageSource, reason, now})`（单事务、幂等）：
- 仅当预留仍为 `reserved` 时更新为 `committed` / `failed` / `released`，写入 `charged_tokens`、`usage_source`、`settled_at`；重复调用返回 `already`，不重复扣。
- 有实际或估算消耗时写一条 `usage` 账本（`unlimited` 快照不记账不产生欠额）；无 usage 的失败/取消记 0。
- Token 结算以 Provider usage 优先（`usage_source = provider`），无 usage 时用可靠估算并标注（`estimated` / `estimated_partial` / `recovery_no_usage` 等），绝不当 0 处理真实消耗；无法可靠获取的标注不确定来源，保留可审计补偿路径（Owner 人工调整/免除带原因与幂等键）。
- 跨日：发起时锁定策略与账期日，结算始终记入预留行的 `quota_day`，不因结束时间跨过午夜而改记次日。
- 重启恢复：`chatRecovery` 对超时未结算预留调用 `settleReservation`，沿用原 usage event 的 `usage_source`，不重复扣请求、不丢失已产生的 usage。

## 5. 规格案例 1–8 的真实数据库验证（`backend/test/ai-phase20-quota-ledger.test.js`）

| 案例 | 验证内容 | 结果 |
| --- | --- | --- |
| 1 | 额度 10000，已用 9500，本次 2000 → 当前请求完整结束，余额 −1500，随后新请求被拒绝（`token_debt`） | PASS |
| 2 | 次日发放 10000，先自动偿还 1500 → 可用 8500 | PASS |
| 3 | 次日再耗 9000 → 余额 −500；第三天自动偿还 500 | PASS |
| 4 | 历史欠额 25000、每日 10000：前两天仅偿还且禁止新请求，第三天偿清后恢复可用 | PASS |
| 5 | 改全局额度、改个人额度、独立 ↔ 继承 ↔ 无限 ↔ 禁止切换后旧欠额仍在；个人修改不影响他人；全局降低不清零欠额 | PASS |
| 6 | 并发预留不重复使用同一额度槽；同一 `request_id` 重放不重复扣；结算幂等 | PASS |
| 7 | 第一天开始、第二天结束的请求按开始日快照（策略与账期日）结算；次日桶承接正确 | PASS |
| 8 | SSE 中断（保留部分输出）、网络重试、Provider 失败、无 usage（估算非 0）、服务重启后 `chatRecovery` 恢复结算，均一致且不重复扣 | PASS |

此外同文件覆盖：全局额度/时区校验与审计、用户策略四态与校验、欠额列表与明细、人工调整与免除（原因必填、金额封顶、幂等重放、独立权限、审计）、账本 append-only 完整性；以及 HTTP 契约测试：`GET /api/ai/chat/quota` 返回 `ok/chat_enabled/can_send/blocked/recovery/requests/tokens/resets_at/retry_after_seconds`；`POST /api/ai/chat` 被拒时返回 429 `ai_token_debt`（含 `Retry-After`、`retryAfterSeconds`、`debtRecovery{debt_tokens,days_until_clear}` 与服务端 `quota` 快照）、429 `ai_quota_tokens`、503 `ai_global_quota_exceeded`（不插入预留行）。

## 6. 迁移、幂等与备份恢复（`backend/test/ai-phase20-migration-recovery.test.js`，4/4 PASS）

1. **v17 → v18 增量升级**：构造含用户、旧 `ai_user_quota_overrides`、历史 usage 事件与预留的 v17 库，启动迁移后校验 `user_version = 18`、`integrity_check = ok`、`foreign_key_check` 为空、`inspectSchema().missing = []`；历史 usage / 预留数据不变（新列为 NULL / 0）；旧覆盖被复制为 `custom` 策略（含仅覆盖单个维度的行）；新增 6 个 Owner-only 权限（总数 +6）、2 个设置、10 篇文章、63 条规则、全部新索引存在。
2. **重复启动幂等**：直接再次执行 `applyMigrations` 以及关闭后重新 `getDb()`，快照完全一致，无重复授权/发放/账本行。
3. **部分失败安全恢复**：模拟迁移中途 `ALTER TABLE` 冲突（`duplicate column name: policy_mode`）失败；断言整个迁移事务回滚——v18 新表/列/种子/权限/设置均不存在，`user_version` 保持 17；移除冲突列后重跑迁移成功。
4. **备份恢复验证**：制造 1500 tokens 超额消耗形成 −500 欠额 → `VACUUM INTO` 生成备份并校验备份库完整性 → 备份后继续调整额度、改策略、新增文章与请求 → 停止连接、用备份替换主库并清理 `-wal/-shm` → `getDb()` 重启后校验数据与备份快照完全一致、备份后的变更消失、原欠额仍在且同日仍被 `token_debt` 拦截；次日新额度先偿还 500 再允许新请求（账本 `grant 1000` / `auto_repay 500` / `usage -100`，余额 400，欠额 0）。

## 7. 并发与区块边界

- 所有准入/结算/桶生成/管理操作在 SQLite 事务内完成；唯一约束（`request_id`、账本幂等键、usage 每请求唯一）兜底并发竞争与重复提交。
- 长 SSE 流不持有写事务：预留为短事务，流结束后单独结算事务；流中断由恢复任务幂等结算。
- 服务端为唯一可信来源：前端只展示 `GET /api/ai/chat/quota` 与响应/错误里的 `quota` 快照，不在客户端计算剩余或判断能否发送。
- 人工操作语义清晰区分：调整每日额度（改策略/次日生效维度）、调整今日可用（`adjustment_tokens`，写 `admin_adjust`）、免除欠额（`waived_tokens`，写 `debt_waiver`，原因必填，不可超过实际欠额）。

## 8. 已知限制

- 时区切换后，历史桶的 `quota_day` 标签不重写（账期标签按生成时业务时区）；切换当天可能产生一个边界日，属于可审计的账本行为。
- 估算 usage（无 Provider usage 时）为确定性估算，可能略高于或低于真实消耗；以 `usage_source` 标注并可由 Owner 人工调整。
- 管理端与用户端均依赖单实例 SQLite 写串行化；多实例部署时需保持单写者（与现有部署架构一致）。
