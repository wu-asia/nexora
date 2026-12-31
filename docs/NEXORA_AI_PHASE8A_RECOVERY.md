# Nexora AI — Phase 8A：异常请求恢复与发布前修复

- 日期：2026-12-31
- 目标：关闭 Phase 7 报告 §6「进程重启」残余风险——进程在 AI Provider 调用中被杀导致 `ai_messages` 残留 `pending`、额度预留残留 `reserved`、用户额度被占用至 UTC 日切。
- 边界：未修改生产环境、未执行生产 Migration、未 commit/push/merge/部署、未调用真实 Provider。

---

## 1. 修改文件清单

| 文件 | 变更 |
|---|---|
| `backend/src/config/index.js` | 新增 `AI_CHAT_PENDING_TIMEOUT_SECONDS`（默认 300，min 60，max 86400）→ `config.aiChatPendingTimeoutSeconds` |
| `backend/src/ai/chatRecovery.js` | **新增**：启动恢复扫描 `recoverStalePendingChatTurns()` + 结构化日志 `logRecoverySummary()` |
| `backend/src/index.js` | 启动钩子：`getDb()` 成功后、`app.listen` 之前执行恢复；失败仅记录错误，不阻塞启动（下次启动重试） |
| `backend/.env.example` | 新增 `AI_CHAT_PENDING_TIMEOUT_SECONDS=300` 及说明 |
| `deploy/env.production.example` | 同上（注明 LXI 休眠唤醒即重启的场景） |
| `backend/test/ai-phase8-recovery.test.js` | **新增**：11 项恢复机制测试（Mock Provider + 独立数据库） |

无数据库迁移（`LATEST_VERSION` 保持 15，零发布面扩大）。持久审计记录复用现有行：消息 `error_code='AI_PROVIDER_UNAVAILABLE'` / `error_category='internal'`，预留 `release_reason='startup_recovery_stale_pending'`。

## 2. 状态转换图

```text
正常路径（进程存活）：
  reserved ──成功──▶ committed          pending ──成功──▶ completed
  reserved ──4xx/限流──▶ released       pending ──失败──▶ failed
  reserved ──5xx/超时──▶ failed         （与 Phase 4 RELEASE_ON_ERROR 策略一致）

恢复路径（进程曾中断，启动扫描接管，仅作用于超时的 pending/reserved）：
  pending(>300s) ──恢复──▶ failed(error_code=AI_PROVIDER_UNAVAILABLE)
  reserved ──恢复──▶ released   （无 usage event：请求未到达账本）
  reserved ──恢复──▶ failed     （usage event=error：上游可能已扣费，同进程内策略）
  reserved ──恢复──▶ committed  （usage event=completion：回复已产出、仅内容写库丢失）

不变量：
  * completed / failed 消息永不被恢复改写；
  * committed / failed / released 预留永不被恢复改写（status='reserved' 守卫）；
  * 恢复在单个短事务内完成，纯 DB 写，无任何网络调用。
```

## 3. 额度恢复逻辑

每条满足「`role='assistant' AND status='pending' AND updated_at < now-300s`」的消息，按其 `request_id` 查 `ai_usage_events`（014 迁移的唯一账本行）决定额度去向：

1. **无账本行**（进程死于 Provider 调用中）→ `released`。用户额度即时归还，当日配额计数（只统计 reserved/committed/failed）立即恢复。
2. **账本行 event_type='error'**（Gateway 已记账、服务层未收尾的窄窗口）→ `failed`。与进程内 `RELEASE_ON_ERROR` 策略一致：供应商侧可能已收到请求，不向用户免费放行。
3. **账本行 event_type='completion'**（回复已生成、内容写库前中断的极窄窗口）→ `committed`。已真实消费。

**幂等与并发安全**：

- 消息 UPDATE 条件 `WHERE id=? AND status='pending'`——并发写者（正常完成/失败路径）先到则恢复跳过（`changes=0` 即放弃，不处置该请求的预留）。
- 预留 UPDATE 条件 `WHERE request_id=? AND status='reserved'`——已结算行永不变更，重复运行绝不双重释放。
- 超时判定最小值 60s = Gateway 总超时上限，默认 300s ≈ 平台 requestTimeout 120s 的 2.5 倍裕量，正常在途请求不可能被误判；恢复又在 `listen` 之前运行，本进程无在途请求。
- 事务内零网络请求；SQLite 短事务 + `busy_timeout` 保证与并发写入串行化。
- 恢复异常 → 整体回滚 → 记录 `[ai-recovery] startup recovery failed (will retry next boot)` → 应用照常启动。

## 4. 新增测试结果

`backend/test/ai-phase8-recovery.test.js` — Mock Provider（本地 HTTP 上游，全程零请求断言）+ 独立临时数据库，**11/11 通过**：

1. ✅ 窗口内的 fresh pending 不被恢复。
2. ✅ 超时 pending 被恢复：消息 failed + error_code，预留 released，当日可计费计数归零（额度即时可用）。
3. ✅ 额度正确释放（含计费计数验证，并入 #2）。
4. ✅ completed 消息（即使回填旧 `updated_at`）不被修改。
5. ✅ failed 消息不重复处理。
6. ✅ 重复运行恢复：第二次 scanned=0，预留行仍只有一条、状态 released（无重复释放）。
7. ✅ 账本证据决定处置：error→failed、completion→committed（billed=2, released=0）。
8. ✅ 已结算（released）预留不被改写（`release_reason` 保持原值）。
9. ✅ 恢复期间并发聊天不受影响：in-flight fresh turn 未被误判；真实 chat 调用成功返回；事后该 turn 仍可正常完成。
10. ✅ 恢复异常时事务正确回滚（重命名预留表强制失败）：消息回滚至 pending、error_code 为空；表恢复后重跑成功。
11. ✅ 恢复全程零 Provider 请求（upstream 调用计数 = 0）+ 结构化日志安全（仅 id，无内容）。

**回归**：

- 后端全量：`node --test` → **617/617 通过**（Phase 6 的 606 + 新增 11），0 失败。
- 前端全量：`npx vitest run` → **143/143 通过（22 个文件）**，0 失败（本阶段未改任何前端文件）。首次运行因系统休眠出现的环境性超时已复跑排除（复跑耗时 1 分 36 秒）。

## 5. Phase 7 已知问题关闭说明

Phase 7 §6「进程重启」行原残余风险：

> 若进程在 Provider 调用进行中被杀，该轮 assistant 消息停留 `pending`、额度预留停留 `reserved` 直到 UTC 日切（消息不会回放进上下文，安全；但该用户当日额度少 1 次）。概率低、影响小、有界。

**现已关闭**：

- 启动恢复扫描在每次进程唤醒（含 LXI Free 休眠唤醒——这正是最常见的中断来源）时，自动将超时 pending 消息终态化为 `failed`，并在数秒内释放 `reserved` 额度——用户额度不再被占用到 UTC 日切。
- 上下文安全不变：`pending/failed` 消息从不回放进 Provider 上下文（Phase 4 既定行为）。
- 账本一致性增强：Gateway 已记账的中断请求按进程内同一策略处置（failed/committed），不会因恢复而免费放行。

**Phase 7 结论影响**：§9「尚未验证」中"进程重启时在途 AI 请求的 pending 残留（代码级推断，未在生产复现）"一项移入「已验证（本地）」。其余结论（NJFU 凭据待提供、LXI 平台超时/内存配额未证实、Git/部署待批准）维持不变。发布就绪仍为 **READY WITH WARNINGS**，阻塞项不变：① Git 提交、② 生产备份、③ `AI_KEY_ENCRYPTION_SECRET`、④ NJFU 凭据。

## 6. 备注

- 新增环境变量 `AI_CHAT_PENDING_TIMEOUT_SECONDS` 属可选配置（有安全默认值 300），生产无需强制设置。
- 恢复模块未新增数据库迁移表；若未来需要 SQL 级审计查询，可另立 additive 迁移（不在本阶段范围）。
- 首次前端回归运行时本机疑似休眠（总时长近 3 小时、vitest worker RPC 超时 1 例），已在复跑后以实际结果为准记录。
