# Nexora AI — Phase 8A 最终验收报告

- 日期：2026-12-31
- 性质：验收（不再新增功能、不重构 AI 架构）
- Git HEAD：`79ce9ee`（未 commit/push/merge）
- Schema：**v15，无新增迁移**
- 本阶段边界遵守：未连接/修改生产数据库、未改 LXI 环境变量、未部署、未真实调用 NJFU API、零付费请求

---

## 1. 本阶段修改文件

| 文件 | 变更类型 | 内容 |
|---|---|---|
| `backend/src/ai/chatRecovery.js` | 新增 | 启动恢复扫描 + 结构化日志（唯一新增源码文件） |
| `backend/src/index.js` | 修改（+17） | 启动钩子：`getDb()` 成功后、`listen` 前执行恢复；失败不阻塞 |
| `backend/src/config/index.js` | 修改（+12） | `AI_CHAT_PENDING_TIMEOUT_SECONDS`（默认 300，min 60，max 86400） |
| `backend/.env.example` / `deploy/env.production.example` | 修改（各+5） | 新变量说明 |
| `backend/test/ai-phase8-recovery.test.js` | 新增 | 11 项恢复机制测试 |
| `docs/NEXORA_AI_PHASE8A_RECOVERY.md` / 本报告 | 新增 | 交付与验收文档 |

## 2. 恢复机制工作流程（实测）

```text
进程启动
  └─ getDb()（迁移至 v15）            [失败 → exit(1)，与既有行为一致]
  └─ recoverStalePendingChatTurns()   [本轮验收实测位置：迁移日志之后、listening 之前]
       └─ 单短事务（纯 DB 写，零网络）：
            1. SELECT role='assistant' AND status='pending' AND updated_at < now-300s
            2. 按 request_id 查 ai_usage_events → 决定预留去向
            3. UPDATE 消息 WHERE id=? AND status='pending'（changes=0 即放弃该请求）
            4. UPDATE 预留 WHERE request_id=? AND status='reserved'
  └─ logRecoverySummary()（结构化 JSON 事件行）
  └─ app.listen(0.0.0.0:PORT)
```

**真实启动实测**（独立 fixture 库 + 真实 `node src/index.js`）：

- 启动 #1（1 条超时 pending + 1 条未超时 pending + 预留）：
  `[ai-recovery] stale pending scan: recovered=1 released=1 billed=0 (timeout=300s)` → 一行扫描日志（不重复执行）→ `listening`。
  落库结果：超时消息 `failed`（AI_PROVIDER_UNAVAILABLE/internal），**未超时消息保持 `pending` 原样**，预留 `released`（release_reason=startup_recovery_stale_pending）。
- 启动 #2（强制恢复失败：重命名预留表）：
  `[ai-recovery] startup recovery failed (will retry next boot): no such table: ...` → **应用照常 `listening`**；
  落库结果：消息仍 `pending`、error_code 为空（事务完整回滚），下次启动自动重试。

## 3. 状态转换与额度处理规则

| 中断场景 | usage 证据 | 消息 | 预留 | 用户影响 |
|---|---|---|---|---|
| 死于 Provider 调用中 | 无账本行 | pending→failed | reserved→**released** | 额度即时归还 |
| Gateway 已记账、服务层未收尾 | event=error | pending→failed | reserved→**failed** | 不免费放行（同 RELEASE_ON_ERROR 策略） |
| 回复已产出、内容未落库 | event=completion | pending→failed | reserved→**committed** | 已真实消费 |

守卫不变量：completed/failed 消息与 committed/failed/released 预留永不被恢复改写；两次运行必空扫描（幂等）；超时最小值 60s=Gateway 总超时上限，正常在途请求（平台上限 120s）不可能被误判。

## 4. 全部测试结果

| 项目 | 命令 | 结果 |
|---|---|---|
| 后端严格模式 | `node --unhandled-rejections=strict --test` | **617/617 通过，0 失败**（23.7s） |
| 恢复机制专项 | `node --test test/ai-phase8-recovery.test.js` | **11/11 通过** |
| 前端全量 | `npx vitest run` | **143/143 通过（22 文件）**，99.6s，无错误 |
| TypeScript | `npx tsc -b tsconfig.app.json tsconfig.node.json` | **通过**（exit 0，零输出） |
| Vite 生产构建 | `npm run build` | **成功**：1644 模块，6.3s；index 2.38 kB / css 47.63 kB / js 498.02 kB（gzip 124.18 kB），**无新增警告** |

## 5. 启动与并发安全检查

| 检查项 | 结论 | 证据 |
|---|---|---|
| 恢复在 `getDb()` 后、`listen` 前 | ✅ | 启动 #1 日志顺序：migrations → ai-recovery → listening |
| 扫描不重复执行 | ✅ | 每次启动仅一条扫描日志（代码无定时器/循环）；重启才再次执行（幂等设计使其无害） |
| 恢复失败不阻塞启动 | ✅ | 启动 #2 实测：错误日志 + 照常监听 + 事务回滚 |
| 不误处理未超时 pending | ✅ | 启动 #1：fresh 消息原样；单元测试 #1/#9 |
| 异常有结构化日志 | ✅ | 成功：`[ai-recovery] ... + JSON 事件行`；失败：`startup recovery failed (will retry next boot)` |
| env 非法/缺失/边界值 | ✅ | 实测 9 组：缺失/空→默认 300；60/86400 接受；59/86401/`abc`/`-5`→启动时 fail-fast 明确报错；`300.7`→截断 300 |
| 无网络/无 Provider 调用 | ✅ | 单元测试断言 Mock 上游 0 请求；代码审计（事务内纯 DB 写） |

**LXI 单实例核查（如实标注）**：

- 有本地文档依据：`docs/NEXORA_FINAL_RELEASE_PREPARATION_REPORT.md` R-5「后端为单实例 Free 计划」、`docs/DEPLOYMENT_P4.md`（systemd 单一管理器决策）。
- **本阶段未通过生产控制台验证**（按边界要求未触碰生产）→ **单实例假设标记为「待验证」**，建议 Owner 在 LXI 面板确认实例数为 1。
- 缓解说明：即使单实例假设不成立，恢复机制依然安全——它只触碰超过 300s 的记录（不可能是在途请求），状态守卫 + SQLite 事务保证多实例并发恢复也不产生重复处置或误判；单实例仅影响恢复的及时性，不影响正确性。

## 6. Git 变更影响（只读）

- **跟踪修改 25 文件（+819/−38）** = Phase 7 基线 24 文件（+787/−38）+ Phase 8A 的 `backend/src/index.js`；差值 +32 行与新变量/启动钩子/文档说明一致。
- **未意外修改其他 AI 模块**：除上述清单外无其他源码 diff。
- **Migration 012–015 未被修改**：4 个文件 mtime 均为 Dec 30（Phase 8A 开始前），`LATEST_VERSION` 仍为 15，无 016。
- **`%2D` 生产热修不受影响**：`app.js` 中解码中间件与 `/api/ai` 挂载完整保留（diff 复核）。
- **无调试代码/无关文件**：`console.*` 审计——AI 模块内仅 `chatRecovery.js` 的设计内结构化日志；`index.js` 为既有启动日志 + 1 行恢复失败日志。无 `console.log` 调试残留、无临时脚本入库。
- 验收过程中的临时产物已清理：误建的 `backend/data/nexora.db`（gitignored 空库+fixture）已删除；演练文件保留在系统临时目录 `C:/tmp/`（不在仓库内）。
- 历史文档未做任何清理。

**观察项（如实报告）**：本地 `backend/data/dev.db`（gitignored 开发库）现为 v15（原为 v12）——业务数据完好（2 用户/2 管理员/2 工单，integrity ok，外键 0 错误，10 张 AI 表全部 0 行）。这是该开发库在某次本地应用启动时被 additive AI 迁移更新的结果（测试套件全部使用临时目录，已排除是测试所为）。**仅影响本地开发文件，生产数据库仍为 v11 未动**。

## 7. 未解决问题

| # | 事项 | 状态 |
|---|---|---|
| 1 | LXI 单实例确认 | **待验证**（需 Owner 在生产面板查看；有文档依据，机制正确性不依赖该假设） |
| 2 | NJFU base_url / API Key / model_id / 官方文档 | **需用户提供**（Phase 7 遗留，未变） |
| 3 | 生产部署（Git 提交、备份、AI_KEY_ENCRYPTION_SECRET、迁移执行） | **需用户批准**（Phase 7 遗留，未变） |
| 4 | LXI 平台请求超时上限与内存配额 | 未证实（平台未公布，Phase 7 遗留） |
| 5 | 本地 dev.db 的 v12→v15 具体触发时点 | 低影响观察项（数据完好，见 §6） |

无已知高严重性问题。

## 8. Phase 8A 最终验收结论

| 验收标准 | 结果 |
|---|---|
| 后端严格模式测试全部通过 | ✅ 617/617（`--unhandled-rejections=strict`） |
| 前端测试全部通过 | ✅ 143/143 |
| TypeScript 检查通过 | ✅ |
| 前端生产构建成功 | ✅ 无新增错误/警告 |
| 启动恢复机制关键路径验证 | ✅ 真实启动 ×2 + 单元测试 ×11 + env 边界 ×9 |
| 无已知高严重性问题 | ✅（仅 1 项待验证：单实例确认；机制正确性不依赖它） |
| Schema 仍为 v15、无新增迁移 | ✅ |

### **结论：Phase 8A 验收通过 ✅**

异常请求恢复机制具备进入正式发布候选版本（Release Candidate）的条件：

- 恢复逻辑在真实启动路径实测正确（超时恢复 / 未超时不动 / 失败回滚不阻塞）；
- 严格模式下 617 项后端 + 143 项前端 + TS + 构建全绿；
- 幂等、并发安全、零网络、零 Provider 调用均有测试与代码证据；
- 未引入迁移、未触碰生产、未破坏 `%2D` 热修与其他 AI 模块。

**发布候选阻塞项（不变，均不在代码侧）**：① Git 提交与合并；② 生产备份；③ `AI_KEY_ENCRYPTION_SECRET` 配置；④ NJFU 凭据；⑤（新增，低优先）LXI 单实例确认。

本报告完成后停止，等待用户审核。
