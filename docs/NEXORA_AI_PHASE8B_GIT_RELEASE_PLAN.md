# Nexora AI — Phase 8B：Git Release Preparation（发布基线与提交计划）

> 日期：2026-12-31
> 性质：**只读审查**。未执行 `git add` / `commit` / `push` / `merge` / `reset` / `clean` / `checkout`，未删除或覆盖任何文件，未修改生产。
> 前置：Phase 8A 验收通过（后端严格模式 617/617、前端 143/143、TS 通过、Vite 构建成功、Schema v15）。

---

## 1. 当前 Git 基线（重新核实，以实际状态为准）

```
分支：feature/ux-completion（与 origin/feature/ux-completion 同步，无落后/领先）
HEAD：79ce9ee  "the markdown of nexora 12/27"
上一提交：8300f46  release: prepare Nexora production release
```

| 项 | 数量 |
|---|---|
| 已跟踪修改（未暂存） | 25 个文件，`+819 / -38` 行 |
| 未跟踪文件 | **102** 个 |
| 已删除 | **0**（`--name-status` 仅 `M`，无 `D`） |
| 已暂存 | 0 |

未跟踪文件构成：

| 类别 | 数量 |
|---|---|
| `backend/src/ai/`（含 adapters/ 3 个） | 12 |
| Migrations 012–015 | 4 |
| AI 后端源码（repositories 3 / routes 2 / services 2 / utils 2） | 9 |
| 后端新增测试（11 个 ai-phase + proxy-path） | 13 |
| 前端新增（AdminAiGuard、AiUi、SafeMarkdown×2、AiChat×2、admin/ai×8） | 14 |
| docs（AI 文档 11 + 历史遗留 39） | 50 |

> 历史报告的"约 80 个未跟踪"不准确，实际为 **102**；HEAD `79ce9ee` 核实无误。

---

## 2. 变更分类（A–H，逐文件）

### A. 生产 `%2D` 路径归一化热修
| 文件 | 状态 | 说明 |
|---|---|---|
| `backend/src/app.js` | M（**部分 hunk**） | 仅 `%2D` 解码中间件那一块（第 34–47 行附近） |
| `backend/test/proxy-path-normalization.test.js` | 未跟踪 | 热修配套测试 |

> ⚠️ **关键事实：`app.js` 的 diff 是混合文件**——除热修 hunk 外，还包含 AI 聊天路由的两处修改（`import aiChatRoutes` + `app.use("/api/ai", aiChatRoutes)`）。这三处 hunk 互相独立，可按 hunk 拆分归属（见 §5）。

### B. AI 后端实现
- 新增：`backend/src/ai/`（gateway / routingEngine / providerManager / modelManager / snapshot / errors / configCache / chatConcurrency / chatRecovery / adapters×3）、`repositories/aiAdmin.js`、`repositories/aiChat.js`、`repositories/aiGateway.js`、`routes/aiAdmin.js`、`routes/aiChat.js`、`services/aiAdmin.js`、`services/aiChat.js`、`utils/aiKeyEncryption.js`、`utils/aiUrlGuard.js`
- 修改：`backend/src/config/index.js`（AI_* 配置 + 超时变量）、`backend/src/database/index.js`（迁移链至 v15）、`backend/src/index.js`（启动恢复钩子）、`backend/src/middleware/userSession.js`（抽取 `userOriginAllowed` 供 AI Chat GET 复用）、`backend/src/repositories/adminPermissions.js`（5 条 ownerOnly AI 权限）、`backend/src/routes/adminConsole.js`（挂载 `/ai` 子路由 + 失败审计动作）、`backend/.env.example`、`deploy/env.production.example`
- 混合归属：`app.js` 中的 AI hunk（import + 路由挂载）

### C. AI 前端实现
- 修改：`src/App.tsx`（8 条路由）、`src/api/account.ts`（AI Chat API）、`src/api/admin.ts`（15 个管理函数）、`src/components/Navbar.tsx`、`src/components/admin/AdminLayout.tsx`（AI 导航分组 + ownerOnly 过滤）、`src/pages/account/AccountDashboard.tsx`
- 新增：`src/components/admin/AdminAiGuard.tsx`、`src/components/admin/ai/AiUi.tsx`、`src/components/ai/SafeMarkdown.tsx` + 测试、`src/pages/account/AiChat.tsx` + 测试、`src/pages/admin/ai/`（7 页面 + 1 访问测试）

### D. Migration 012–015
`012_ai_foundation.sql`、`013_ai_admin_api.sql`、`014_ai_gateway_ledger.sql`、`015_ai_chat_api.sql`（Phase 7 已完成 v11→v15 独立副本演练）。

### E. AI 测试及既有测试适配
- 新增：11 个 `ai-phase*.test.js`（Phase 1–6 审计 + Phase 8 恢复）——注意 `proxy-path-normalization.test.js` 归 **A** 不归 E
- 修改（既有断言适配，各 2–6 行）：`admin-fine-permissions`、`admin-lifecycle-upgrade`、`admin-permissions-upgrade`、`admin-phase4-upgrade`、`admin-phase5-upgrade`、`driver-contract`、`email-domain-allowlist`、`schema-username-unique`、`user-accounts`、`user-migration-upgrade` 共 10 个

### F. Phase 2–8A 正式文档（11 份）
`PHASE2_ADMIN_API` + `PHASE2_TEST_REPORT`、`PHASE3_GATEWAY` + `PHASE3_TEST_REPORT`、`PHASE4_CHAT_API` + `PHASE4_TEST_REPORT`、`PHASE5_FRONTEND`、`PHASE6_RELEASE_CANDIDATE`、`PHASE7_RELEASE_READINESS`、`PHASE8A_RECOVERY`、`PHASE8A_ACCEPTANCE`

### G. 历史遗留文档（39 份，不清理）
Phase 8A 之前的 BATCH/G1-G8/LXI_BATCH32-41A/ADMIN_PASSWORD/FINAL_*/README_* 等审计报告。**全部保留原状，不纳入本次提交，不删除。**

### H. 其他
**无。** 所有变更均可归入 A–G；无调试残留文件、无临时产物。

---

## 3. 安全检查结果

| 检查项 | 结果 |
|---|---|
| `.env` 被追踪 | ❌ 无（`backend/.env` 被 .gitignore 覆盖，已实测） |
| `.db` / `.sqlite` / 备份被纳入 | ❌ 无（`backend/data/`、`backend/data/backups/`、`dist/` 均被忽略，实测 check-ignore 通过） |
| 明文 API Key 模式（`sk-`、`AKIA`、私钥块） | ❌ AI 源码、前端代码、AI 文档全部 0 命中 |
| env 示例含真实值 | ❌ 无——全部为占位符（example / change-me / 生成指引），`AI_KEY_ENCRYPTION_SECRET` 为空占位 |
| 追踪文件中的 "credentials" | 4 个均为**既有合法工具文件**（credentials.js 及测试、工单凭据库），非密钥，本次未修改 |
| TODO / FIXME / XXX / HACK | ❌ AI 代码 0 处 |
| `console.*` | 仅设计内结构化日志：`chatRecovery.js` 3 处启动恢复日志；`index.js` 为既有模式 + 新增恢复失败告警 1 处 |
| 意外删除 | ❌ 无（name-status 仅 M） |
| 历史覆盖 | ❌ 无（HEAD 未变，无 rewrite） |
| 迁移 SQL 被 ignore | ❌ 未被忽略，可正常提交 |
| 生产 `%2D` 热修完整 | ✅ 实测 app.js diff 含完整中间件 + 独立测试文件存在 |

**CRLF 提示（无害）**：10 个文件（多为既有测试 + `src/api/admin.ts`）存在 CRLF→LF 换行提示，属 Git 自动规范化，不影响提交内容。

---

## 4. 代码发布审查

- ✅ AI 后端/前端/Migration/测试源码**全部存在**于工作区，与 Phase 6–8A 报告清单一致（102 = 逐类对账吻合）。
- ✅ Migration 012–015 完整，`database/index.js` 注册至 `LATEST_VERSION = 15`。
- ✅ Phase 8A 的 `backend/src/index.js` 启动钩子已纳入（15 行 diff：恢复调用 + 失败不阻塞）。
- ✅ 既有测试适配均为最小断言更新（版本 15、权限数 22、超时数组等），无逻辑改动。
- ✅ 前端路由、API 层、7 个管理页、聊天页、SafeMarkdown 全部齐备。
- ✅ 环境变量示例同步了全部 AI_* 变量（含新增 `AI_CHAT_PENDING_TIMEOUT_SECONDS`），无真实密钥。
- ⚠️ **README / 部署文档未提及 AI 功能**：`README.md`（382 行）无 AI 章节。建议后续补一段简短说明（AI 配置入口、`AI_KEY_ENCRYPTION_SECRET` 必需性），可并入文档提交；**本计划不擅自新增修改文件**，留待用户决定。
- ✅ 无未完成 TODO、调试代码、无用文件。

---

## 5. 提交分组方案（待授权后执行）

用户建议三分组可行，唯一技术障碍是 `app.js` 混合 hunk。方案如下：

### 提交 1：生产 `%2D` 路径归一化热修
| 项 | 内容 |
|---|---|
| 文件 | `backend/src/app.js`（**仅热修 hunk**，用 `git apply --cached` 从 diff 中单独摘取；三处 hunk 互相独立，摘取干净可行）＋ `backend/test/proxy-path-normalization.test.js` |
| 提交说明 | `fix(api): normalize %2D-encoded hyphens in proxied request paths (production hotfix)` |
| 依赖 | 无（中间件自包含，不引用 AI 文件） |
| 风险 | hunk 摘取需精确；执行时用 `git diff --cached` 逐行复核，提交后跑该测试验证 |
| 独立回滚 | ✅ 可以——`revert` 此提交即移除中间件 + 测试，不影响 AI |

> 若 hunk 摘取失败，**替代方案**：将 app.js 整体放入提交 2（AI），提交 1 只含说明性空提交或与 AI 合并——但首选摘取方案，因为热修已在生产运行，应单独成为可回滚的最小提交。**绝不把 AI import 放进热修提交**（会产生引用不存在文件的坏提交）。

### 提交 2：Nexora AI 核心功能（后端 + 前端 + Migration + 测试）
| 项 | 内容 |
|---|---|
| 文件 | B（14 新增 + 8 修改 + app.js 剩余 2 个 AI hunk）＋ C（6 修改 + 14 新增）＋ D（4 迁移）＋ E（12 新增 + 10 适配） |
| 提交说明 | `feat(ai): end-to-end AI gateway, chat, admin console (migrations 012-015, schema v15)` |
| 依赖 | 无前置依赖（独立可编译、可测试；后端 617/617、前端 143/143 已验证） |
| 风险 | ① 首次部署该提交时生产库 v11→v15 迁移自动执行（已在副本演练，additive 且幂等）；② 体量大（约 90 文件），但属于同一功能切片，**不建议再拆**：ai-phase6 发布审计测试同时覆盖后端与前端，拆开会产生单侧测试不完整的历史点。若团队规范强制前后端分离，可拆为「后端+迁移+测试」「前端+测试」两笔（各自测试套件独立通过），依赖关系为前端后置 |
| 独立回滚 | ✅ 单笔 revert 即整体移除 AI 功能（迁移为 additive，revert 后旧代码不识别新表，无破坏） |

### 提交 3：Phase 2–8A 正式文档
| 项 | 内容 |
|---|---|
| 文件 | F（11 份 AI 文档）；若用户同意，另附 README AI 简章（需先修改 README.md，属新增变更，不在当前工作区） |
| 提交说明 | `docs(ai): phase 2-8A development, acceptance and release-readiness reports` |
| 依赖 | 无（建议在提交 2 之后，使文档描述的代码已在历史中） |
| 风险 | 无 |
| 独立回滚 | ✅ 纯文档 |

**不纳入提交**：G 类 39 份历史文档（保留在工作区，未来另行归档）、本报告本身（生成后可并入提交 3）。

### 建议提交顺序
`提交 1（热修）→ 提交 2（AI 核心）→ 提交 3（文档）`
理由：热修已在生产运行且最小、零依赖，最先固化为可回滚基线；AI 主体随后；文档收尾。全程不使用 force/rewrite。

---

## 6. 发布风险

| 风险 | 等级 | 说明 |
|---|---|---|
| app.js hunk 摘取错误 | 低 | 执行阶段用 `git diff --cached` 复核 + 测试验证，摘不干净则走替代方案 |
| 部署触发生产迁移 v11→v15 | 中（已缓解） | additive、事务化、副本演练通过；首次启动自动执行，需保留迁移前备份 |
| `AI_KEY_ENCRYPTION_SECRET` 未配置 | 高（部署阻塞） | 缺失时 AI fail-closed 安全关闭（不泄露、不崩溃），但功能不可用 |
| NJFU 凭据未核实 | 中 | 无凭据时聊天返回统一 `AI_PROVIDER_UNAVAILABLE`，不产生费用 |
| CRLF 换行提示 | 极低 | Git 自动规范化，无功能影响 |

---

## 7. 尚未解决的问题

1. **提交授权**：本阶段只读，三笔提交需用户明确批准后执行。
2. **README 是否补 AI 章节**：需用户决定（涉及新增修改文件，超出当前工作区状态）。
3. NJFU base_url / API Key / model_id：仍待用户提供。
4. 生产 `AI_KEY_ENCRYPTION_SECRET`：待配置（需重启生效）。
5. G 类 39 份历史文档的去留：本次不动，未来另行处理。

## 8. 最终 Git 发布建议

**结论：具备提交条件，建议批准上述三笔提交计划。**

- 当前工作区 127 项变更（25 修改 + 102 未跟踪）全部有明确归属，无一遗漏、无一多余。
- 安全检查 11 项全过；无敏感信息、无删除、无历史覆盖。
- 唯一需要执行期技巧的点是 `app.js` 的 hunk 摘取，已给出可操作方法与失败降级路径。
- 提交完成后，发布剩余阻塞项（与 Phase 7/8A 一致）：生产备份 → `AI_KEY_ENCRYPTION_SECRET` → NJFU 凭据 → LXI 部署授权。

*本报告生成后即停止，未执行任何 Git 写操作，等待用户审核与授权。*
