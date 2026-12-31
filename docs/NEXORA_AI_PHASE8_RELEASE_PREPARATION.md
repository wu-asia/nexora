# Nexora AI — Phase 8：正式发布准备（Release Preparation）最终报告

> 日期：2026-12-31
> 范围：Git 正式提交、README 更新、NJFU Provider 接口确认（含用户提供的 AI Hub 控制台配置基准）、生产环境变量清单、数据库迁移与备份方案、发布前检查。
> 边界：已执行 `git add`/`git commit`（用户授权）；**未 push、未 merge、未部署、未触碰生产数据库/环境变量、未调用真实 NJFU API。**

---

## 1. Phase 8 完成情况

| 任务 | 状态 |
|---|---|
| Git 变更整理与正式提交（4 笔） | ✅ 完成 |
| README AI 功能说明 | ✅ 完成 |
| 发布版本完整性检查 | ✅ 完成（全量回归通过） |
| NJFU Provider 接口和配置确认 | ✅ 完成（区分已确认/实现假设/待核实） |
| 生产环境变量清单 | ✅ 完成（仅清单，未修改生产） |
| 数据库备份与迁移方案 | ✅ 完成（方案，未连接生产） |
| 最终发布准备报告 | ✅ 本文档 |

## 2. Git 发布基线及提交 SHA

提交前重新核实：HEAD `79ce9ee`（分支 `feature/ux-completion`，与 origin 同步），25 修改 + 102 未跟踪，零删除。

| # | SHA | 内容 | 规模 |
|---|---|---|---|
| 1 | `4967f81` | `fix(api)` 生产 `%2D` 路径归一化热修 + `proxy-path-normalization.test.js` | 2 文件，+84 |
| 2 | `c8db5fc` | `feat(ai)` AI 全量核心：后端 Gateway/Chat/Admin、前端聊天页+7 管理页、Migration 012–015（v15）、Phase 8A 启动恢复、12 个新测试套件 + 10 个既有测试适配 | 76 文件，+13656/-38 |
| 3 | `eecd3e2` | `fix(ai)` NJFU 首期模型目录限定为 `deepseek-flash`（见 §4） | 2 文件，+29/-10 |
| 4 | `b113bd8` | `docs(ai)` Phase 2–8A 共 11 份正式文档 + README AI 章节 | 12 文件，+1741/-9 |

**提交顺序**：热修 → AI 核心 → 模型目录修正 → 文档（时间线线性，无 rewrite/force）。

**提交说明（提交 3 的由来）**：用户在提交 2 完成后提供了 AI Hub 控制台配置基准（`glm-5.3` 不再确认为首期模型），该修正无法并入已完成的提交 2 且不宜 amend，故独立成笔——改动最小（1 行常量 + 1 个测试），可独立回滚。

**工作区剩余**：已跟踪修改 **0**；未跟踪仅剩 **40 份文档**（39 份历史遗留 + Phase 8B 计划报告），按约定不纳入、不删除。本报告生成后亦保持未提交，可在 push 授权时一并处理。无任何 AI 代码、密钥、数据库、构建产物滞留未跟踪状态。

**提交 1 拆分核实**：`app.js` 热修 hunk 与 AI 路由 hunk 已正确分离——提交 1 的 app.js diff 仅含 `%2D` 中间件；AI import/挂载位于提交 2。降级方案未启用。

## 3. README 更新情况

`README.md` 新增/更新 6 处：① 简介提及 `/ai-chat` 与 AI Gateway；② 新章节「AI Chat & AI Administration」（Gateway 链路、首期 Provider 与模型、配额与启动恢复、安全特性）；③ API 概览表新增 AI Chat 3 行 + Owner 管理 1 行；④ Admin console 表新增 `/admin/ai/*`；⑤ 迁移表补充 v12–v15；⑥ 测试计数更新为 617/143 并注明 AI 测试使用 mock 上游；⑦ 部署准备补充 `AI_KEY_ENCRYPTION_SECRET` 必需性与 fail-closed 行为。

## 4. NJFU Provider 接口验证结果（以用户提供的控制台配置为基准）

**已确认事实（来源：用户提供的 NJFU AI Hub 控制台信息，2026-12-31）**

| 项 | 值 |
|---|---|
| Provider ID / 名称 | `njfu` / NJFU AI Hub |
| OpenAI 兼容 Base URL | `https://acm.njfu.edu.cn/aihub/api/v1` |
| Chat Completions | `POST https://acm.njfu.edu.cn/aihub/api/v1/chat/completions`（首期统一使用） |
| Responses | `/responses`（已确认支持；首期不实现，保留扩展） |
| Anthropic 兼容 Base URL | `https://acm.njfu.edu.cn/api/anthropic`（具体路径/认证/请求体**待官方文档核实，不得推断**） |
| 首期唯一模型 | `deepseek-flash` |
| API Key | 控制台仅显示脱敏形式 `sk-aihub-3d7933…`；完整密钥须由用户通过安全渠道提供 |

**代码实现现状（与基准的比对）**

- ✅ `aiUrlGuard.js` 主机白名单即 `acm.njfu.edu.cn`——与官方 Base URL 主机一致。
- ✅ OpenAI 兼容 Adapter 走 `{base_url}/chat/completions` POST + Bearer 认证，非流式——与首期约束完全一致。
- ✅ Anthropic Adapter 为兼容占位，无实际调用——符合「不实现实际调用」约束。
- ✅ Responses API 未实现——符合约束。
- ✅ 提交 `eecd3e2` 将模型注册白名单从 `["deepseek-flash","glm-5.3"]` 收紧为 `["deepseek-flash"]`：`glm-5.3` 现会被注册 API 以 `400 model_not_supported` 拒绝；测试中的 glm-5.3 仅作为回退路由 fixture 直连 DB 播种（仅测试路径）。生产模型可用列表由 Owner 在管理台注册，当前唯一可注册模型即 `deepseek-flash`。
- ⚠️ 代码中 `base_url` 为 Owner 录入的 Provider 配置（非硬编码），部署后需在 `/admin/ai/providers` 录入 `https://acm.njfu.edu.cn/aihub/api/v1`。

**尚未核实（待凭据/官方文档/真实调用）**

1. 完整 API Key（脱敏串不可用、不得猜测）。
2. Anthropic 兼容接口的请求路径、认证头与请求体结构。
3. `deepseek-flash` 的实际可用性、`/models` 列举端点是否开放、usage 字段真实格式、真实错误码样本与超时表现。
4. 以上须待用户提供完整 API Key 并明确授权后，方可进行最小化真实验证（届时将先说明测试内容、预计请求数与费用）。

## 5. 生产环境变量清单（AI 相关，共 20 个）

| 变量 | 用途 | 必需 | 默认行为 | 生效方式 | 安全要求 |
|---|---|---|---|---|---|
| `AI_KEY_ENCRYPTION_SECRET` | AES-256-GCM 主密钥，加密 Provider API Key | **部署 AI 时必需** | 缺失时 fail-closed：已存密钥无法解密 + `chat_enabled` 生效值被强制关闭，AI 安全停用 | 需重启 | 独立随机 ≥32 字节；不得复用 `IP_SALT`/`FORM_SECRET`；不得入 Git/日志 |
| `AI_REQUEST_TIMEOUT_MS` | Provider 请求超时 | 否 | 30000 | 重启 | 1000–120000 |
| `AI_CONNECT_TIMEOUT_MS` | 连接超时 | 否 | 5000 | 重启 | |
| `AI_MAX_OUTPUT_TOKENS` | 输出上限 | 否 | 2048 | 重启 | 1–32768 |
| `AI_RATE_LIMIT_PER_USER_DAY` | 每用户日配额 | 否 | 50 | 重启 | |
| `AI_RATE_LIMIT_PER_USER_MINUTE` | 每用户分钟限速 | 否 | 10 | 重启 | |
| `AI_MAX_CONTEXT_MESSAGES` | 上下文消息数 | 否 | 20 | 重启 | |
| `AI_MAX_MESSAGE_CHARS` | 单条消息长度 | 否 | 8000 | 重启 | |
| `AI_CHAT_CONVERSATION_LIST_LIMIT` | 会话列表页大小 | 否 | 50 | 重启 | |
| `AI_CHAT_MESSAGE_LIST_LIMIT` | 消息列表页大小 | 否 | 100 | 重启 | |
| `AI_CHAT_PENDING_TIMEOUT_SECONDS` | 启动恢复超时阈值 | 否 | 300 | 重启 | 最小 60，非法值启动 fail-fast |
| `AI_MODEL_UNAVAILABLE_COOLDOWN_MS` | 熔断冷却 | 否 | 60000 | 重启 | |
| `AI_PROVIDER_FAILURE_THRESHOLD` | 熔断阈值 | 否 | 5 | 重启 | 上限 20 |
| `AI_PROBE_INTERVAL_MS` | half-open 探测间隔 | 否 | 300000 | 重启 | |
| `AI_ADMIN_CONFIG_CACHE_TTL_MS` | 配置缓存 TTL | 否 | 15000 | 重启 | |
| `AI_URL_GUARD_ALLOWED_HOSTS` | SSRF 白名单补充 | 否 | `acm.njfu.edu.cn` | 重启 | 不建议放宽 |
| `ai_settings` 行（DB 配置） | `chat_enabled`/`default_model_id` 等 | — | `chat_enabled=false` | **免重启**（写时失效缓存） | 仅 Owner 可改 |

检查结论：无默认密钥；不允许明文降级（加密失败即报错，绝不落明文）；缺密钥 AI 双重安全关闭；密钥不入日志（代码审计 0 处密钥输出）。

## 6. 数据库 v11→v15 迁移方案

**执行顺序**：启动时 `db:init`/应用启动自动按 `PRAGMA user_version` 依次应用 012→013→014→015。

- **事务边界**：每个迁移独立事务；任一步失败整体回滚，`user_version` 保持原值，下次启动自动重试。
- **数据影响**：全部 additive——无 DROP TABLE/COLUMN、无数据删除、无既有行修改（Phase 7 实测：22 张既有表 SHA-256 逐表比对完全未变，唯一差异为 012 追加的 5 条 ownerOnly AI 权限，授权 0 条）。
- **重试安全性**：`IF NOT EXISTS`/`OR IGNORE` 幂等；重复执行安全。
- **前置条件**：生产备份完成；磁盘余量充足；迁移在启动单线程执行（无并发写）。
- **演练证据**：Phase 7 用本地 v11 备份副本实测 v11→v15——4 迁移依次成功、integrity/quick_check ok、外键 0 错误、迁移后应用正常启动。

## 7. 生产备份与恢复方案（Phase 9 执行，本阶段不连接生产）

1. **位置**：LXI 服务器应用目录外独立路径（如 `~/nexora-backups/`），并下载一份到本地留存。
2. **备份前状态确认**：停止应用或确认无写入（LXI 单实例，停机窗口备份最稳妥）；记录 `PRAGMA user_version`（应为 11）与用户/管理员/工单行数。
3. **完整性预检**：`PRAGMA integrity_check` 与 `PRAGMA foreign_key_check` 必须先通过。
4. **备份**：在线库需用 SQLite backup API（`VACUUM INTO` 或 `sqlite3 .backup`，保证一致性快照），**禁止直接 cp 活跃 WAL 库**。
5. **SHA-256**：备份后立即计算并记录。
6. **备份验证**：对备份副本跑 `integrity_check` + 行数比对，确认可独立打开。
7. **失败恢复流程**：迁移失败/应用异常 → 停应用 → 用备份覆盖回 DB 路径 → 校验 integrity → 回滚应用代码（revert 对应提交）或修复后重启。**回滚红线**：v15 迁移为 additive，revert 代码后 v11 旧代码可正常运行于 v15 库（多余 AI 表被忽略），因此「代码回滚」和「数据回滚」二选一即可，通常无需同时。

## 8. 发布前测试结果（提交后最终回归，实测）

| 检查 | 结果 |
|---|---|
| 后端全量（`--unhandled-rejections=strict`） | ✅ **617/617**（25 秒） |
| 前端全量（Vitest） | ✅ **143/143**（22 文件） |
| TypeScript（app + node） | ✅ 通过 |
| Vite 生产构建 | ✅ 成功（498 kB JS / 47.6 kB CSS） |
| 明文密钥扫描（源码+文档+env 示例） | ✅ 0 命中 |
| `.env`/`.db`/备份/构建产物入 Git | ✅ 无（gitignore 实测覆盖） |
| `%2D` 热修在提交历史中完整保留 | ✅ 提交 1 独立可 revert |
| Schema | ✅ v15（LATEST_VERSION=15，无新增迁移） |
| 工作区变更归属 | ✅ 已跟踪修改 0；未跟踪仅 40 份文档 |

## 9. 未解决问题

| # | 问题 | 性质 |
|---|---|---|
| 1 | Git push 未执行（需单独授权）；push 后才能触发 Cloudflare Pages Git 集成 | 待授权 |
| 2 | NJFU 完整 API Key 未提供（控制台仅脱敏串） | 需用户提供 |
| 3 | Anthropic 兼容接口细节、`/models` 端点、真实错误样本、`deepseek-flash` 实际可用性 | 待凭据+授权后验证 |
| 4 | 生产 `AI_KEY_ENCRYPTION_SECRET` 未配置 | Phase 9 配置 |
| 5 | 生产数据库 v11 未迁移（按边界未触碰） | Phase 9 执行 |
| 6 | LXI 单实例假设未通过控制台复核（有文档依据；恢复机制与状态守卫不依赖该假设） | 低风险待验证 |
| 7 | 40 份未跟踪历史文档待未来归档决策 | 非阻塞 |

## 10. Phase 9 部署前置条件

1. **用户授权 push**（并确认 Cloudflare Pages 部署方式：Git 集成或 wrangler）。
2. **生产完整备份**（按 §7 流程，含 SHA-256 与验证）。
3. **LXI 环境变量**：新增 `AI_KEY_ENCRYPTION_SECRET`（独立随机 ≥32 字节）；确认既有变量不变；重启生效。
4. **生产首次启动自动迁移 v11→v15**；迁移后运行 `db:check` 等价检查。
5. **Owner 在管理台配置**：录入 Provider（`https://acm.njfu.edu.cn/aihub/api/v1` + 加密 API Key）、注册并启用 `deepseek-flash`、设置路由、最后开启 `chat_enabled`。
6. **回滚预案**：LXI 保留上一版本启动能力；数据库备份回滚流程见 §7。

## 11. 最终发布准备结论

**READY WITH WARNINGS** —— 可以进入 Phase 9（正式部署）。

- 代码、测试、构建、迁移、文档全部就绪并已固化为 4 笔可追溯提交。
- Warnings 均为非阻塞且有明确处置路径：NJFU 真实连通性待凭据验证（无凭据时 AI 安全停用、不产生费用）；`AI_KEY_ENCRYPTION_SECRET` 待配置；生产迁移与备份在 Phase 9 执行；push 待授权。

*本报告停止，未 push、未部署、未触碰生产，等待用户审核与 Phase 9 指令。*
