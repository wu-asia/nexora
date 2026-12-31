# Nexora AI — Phase 9：生产部署前检查（Pre-deployment Verification）

> 执行时间：2026-12-31 14:34 – 14:50（GMT+8）
> 性质：**只读检查**。未 push、未备份、未迁移、未改生产环境变量、未重启/停止生产进程、未调用真实 NJFU API。
> 检查方式：本地 Git/Grep + **SSH（优先方式，按用户 14:41 指示）** + 浏览器面板（仅前期少量使用，SSH 接通后停止）。

---

## 1. SSH 连接结果与执行证据（用户要求的记录项）

```
命令：ssh -p 2222 -i ~/.ssh/lxi_workbuddy_ed25519 -o BatchMode=yes alexmike@panel.lxi.be
首次尝试（无 -i）：Permission denied (publickey,password)
第二次（-i ~/.ssh/lxi_workbuddy_ed25519）：成功
远端返回：whoami=alexmike / hostname=lxi-workspace / pwd=/workspace
```

- 本地存在专用密钥 `~/.ssh/lxi_workbuddy_ed25519`（2026-12-09 创建），公钥认证成功；**未使用密码**。
- 远端主目录即 `/workspace`，用户给定的三个路径（apps/nexora-test、nexora-data/nexora.db、backups）全部验证存在。
- 后续所有检查均通过 SSH + stdin 脚本执行（`bash -s < phase9-db-check.sh`），每项命令均为只读。
- 浏览器面板仅在前段确认了磁盘（104 MB/5 GB 为面板配额口径）与文件树，SSH 接通后未再使用。

## 2. Git 与远程仓库状态（重新核实）

| 项 | 结果 |
|---|---|
| HEAD / 分支 | `b113bd8` @ `feature/ux-completion` |
| 四笔提交 | `4967f81 → c8db5fc → eecd3e2 → b113bd8`，父子链线性完整（逐笔 `--format=%p` 核实） |
| ahead / behind | **ahead 4 / behind 0** |
| 远端实时状态 | `git ls-remote origin` 实测：`feature/ux-completion` 仍在 `79ce9ee`——**无其他开发者新提交，push 无覆盖风险** |
| 远程仓库 | `https://github.com/wu-asia/nexora.git` |
| 未提交修改 | **0** |
| 未跟踪文件 | 41 份，全部为 docs（39 历史 + 2 份阶段报告），按要求不删除 |
| 提交内容抽查 | 提交 1 的 app.js 仅含 `%2D` 中间件；生产 `src/app.js` 中 `%2D` 热修实测存在（4 处匹配） |

**发布条件**：push 即可快进（fast-forward），无冲突可能。**Cloudflare Pages 是否 Git 集成自动部署：无法从本地确认**（dashboard 无访问权限，标记待验证）；Pages 触发取决于其监视的分支，若仅监视主分支则 push 当前分支不会立即触发生产前端发布。

**LXI 代码更新方式（实测）**：`/workspace/apps/nexora-test` **不是 git 仓库**——当前部署方式为文件直接替换（SSH/面板上传）+ 应用重启。若改用 git pull 流程需要另行初始化（不在本阶段范围）。

## 3. LXI 生产运行状态（SSH 实测）

| 项 | 结果 |
|---|---|
| Node.js | **v24.22.3**（与本地开发一致，`node:sqlite` 可用） |
| 运行状态 | 检查时**无 node 进程**——应用处于 LXI Free 休眠（预期行为，非故障） |
| 启动命令 | `package.json` → `"start": "node src/index.js"`（依赖仅 cors/dotenv/express + optional better-sqlite3，AI 功能零新增依赖） |
| 代码版本 | 非 git 仓库（见上）；`%2D` 热修在 `src/app.js` 实测存在 |
| `/health` | **单次检查**：HTTP 200，`{"ok":true,"db":"up","schemaVersion":11,"environment":"production"}`，冷启动后 1.09s 响应——应用可正常唤醒，未损坏 |
| 生产 CORS | `ALLOWED_ORIGINS=https://nexora.christina.dpdns.org,https://nexora-lfb.pages.dev`、`PUBLIC_ORIGIN=https://nexora.christina.dpdns.org`、Cookie `Secure=true`/`SameSite=None`——与双域名前端配置一致 |
| 进程管理 | **无用户可见 systemd 单元**：应用由 LXI 托管系统按需拉起（bwrap 容器）。重启/部署可靠性：此前 `%2D` 热修已验证「改文件→触发重启→生效」路径可行；**单实例假设未在控制台层面复核**（沿用 Phase 8A 标注） |
| 日志 | `/workspace/logs/` 仅历史开发日志；应用运行日志在宿主 journal，当前用户不可读（`journalctl` 无输出）——运行日志检查能力受限，标记为**无法验证** |

## 4. 生产数据库 v11 状态（SSH node:sqlite 只读实测）

```
/user_version = 11（与目标 v15 相差 012-015 四个迁移）
/integrity_check = ok
/journal_mode  = wal
表 25 张；users=3 / administrators=2 / feedback=1 / feedback_replies=2
文件：nexora.db 404 KiB（12-31 04:24）+ -shm 32 KiB + -wal 3.24 MiB（12-31 02:45）
目录权限 drwx------（仅 alexmike 可访问）✓
```

> ⚠️ **WAL 文件 3.24 MiB 未 checkpoint**——含大量未合并写入。**直接 `cp nexora.db` 会丢失 WAL 中的数据**，备份必须使用一致性方式（见 §5）。

## 5. 备份条件与恢复方案

**条件核查**：

| 项 | 结果 |
|---|---|
| 磁盘空间 | `/workspace` 剩余 **50 GB**（总 422 GB，已用 89%）——备份需求 <10 MB，充足 |
| `sqlite3` CLI | **未安装**——改用 `node -e` + `node:sqlite` 执行 `VACUUM INTO`（Node v24 内置，实测可用） |
| `sha256sum` | 可用 ✓ |
| 恢复到原路径 | 权限满足（同用户、目录可写）；历史备份先例存在（`backups/nexora-prod-db-before-release-20261217-114054.db` 等 2 份） |
| `VACUUM INTO` 能力 | ✓（WAL 库下生成一致性快照，且顺带完成 checkpoint 效果） |

**正式备份操作步骤（Phase 9.5 执行，需授权）**：

```bash
# 1) 一致性备份（node:sqlite，勿直接 cp 活跃 WAL 库）
ssh … 'node -e "const {DatabaseSync}=require(\"node:sqlite\");
  new DatabaseSync(\"/workspace/apps/nexora-data/nexora.db\",{readOnly:true})
    .exec(\"VACUUM INTO '\''/workspace/backups/nexora-pre-v15-$(date +%Y%m%d-%H%M%S).db'\''\")"'
# 2) 校验
sha256sum /workspace/backups/nexora-pre-v15-*.db
# 3) 验证可独立打开且业务数据一致
node -e（readOnly 打开备份：user_version=11、integrity ok、users=3/admins=2/feedback=1）
# 4) 下载一份到本地留存（scp）
```

**恢复步骤**：停/待应用休眠 → 备份当前库（二次保险）→ 用备份覆盖 `nexora.db` 并删除残留 `-wal`/`-shm` → `integrity_check` → 唤醒应用验证 `/health`。

**风险**：① 活跃写入窗口（备份瞬间有请求写入）——VACUUM INTO 自身一致性安全，但建议在休眠/低峰时执行；② WAL 中数据只有在正确工具下才会进入备份（已规避直接 cp）；③ 恢复操作覆盖数据，必须先有当次备份。

## 6. 生产环境变量核查（只列名称，无任何密钥值）

**已配置（16 个）**：`ADMIN_COOKIE_SAMESITE` / `ADMIN_COOKIE_SECURE` / `ADMIN_OWNER_EMAIL` / `ADMIN_TOKEN_ENABLED` / `ALLOWED_ORIGINS` / `DB_DRIVER` / `DB_PATH` / `DIAG_TOKEN` / `FORM_SECRET` / `IP_SALT` / `NODE_ENV` / `PORT` / `PUBLIC_ORIGIN` / `RESEND_API_BASE_URL` / `RESEND_API_KEY` / `RESEND_FROM_EMAIL`

**关键结论**：

1. **`AI_KEY_ENCRYPTION_SECRET`：未配置（NOT SET）——部署 AI 前必须新增**（Phase 9 唯一配置类阻塞项）。
2. 独立性：现有 `IP_SALT` / `FORM_SECRET` 均已设置且为独立变量；新密钥按代码约束禁止复用二者（代码实测 fail-closed 校验）。
3. AES-256-GCM 要求：≥32 字节随机串；配置后需重启生效（env 仅启动读取）。
4. 缺失时 AI 双重 fail-closed（代码验证）：已存密钥不可解密 + `chat_enabled` 强制关闭——**不会以明文降级**。
5. **现有用户认证/工单功能不受影响**：上述功能代码不引用 AI 加密模块（静态核查）。

## 7. Migration 012–015 审查（结论复核，细节见 Phase 7/8 报告）

- **执行顺序**：应用启动 `getDb()` 时按 `user_version` 自动依次应用 012→013→014→015，无需手工命令。
- **事务边界**：每迁移独立事务；任一步失败整体回滚且 `user_version` 不变，**既有业务数据零破坏**（Phase 7 副本演练：22 张既有表 SHA-256 逐表一致）。
- **幂等/重试**：`IF NOT EXISTS` / `OR IGNORE` 全覆盖；失败后下次启动自动重试。
- **回滚行为**：additive——无 DROP、无数据删除；代码回滚后 v11 旧代码可在 v15 库上正常运行（多余表被忽略）。
- **迁移失败时应用行为**：`getDb()` 抛错 → 启动即失败（fail-fast），不接受流量——不会带坏 schema 运行。
- **新权限归属**：012 追加 5 条 AI 权限全部 `ownerOnly=true`，普通 Admin 默认无授权（演练实测 grants=0）。
- **启动恢复与迁移的先后**：`index.js` 中恢复扫描在 `getDb()`（含迁移）**之后**、`listen` 之前执行——先迁移、后恢复，顺序正确。
- **生产 v11 首启结论**：✅ 会自动完成全部迁移；失败场景不破坏既有数据（回滚 + fail-fast）。

## 8. Cloudflare Pages 部署条件

| 项 | 结果 |
|---|---|
| SPA 路由 | `public/_redirects`（`/* /index.html 200`）✓ |
| API 基址 | `src/config/site.ts` 内置 `PRODUCTION_API_BASE_URL="https://alexmike.lxi.be"`，`VITE_API_BASE_URL` 构建时可覆盖——当前构建已指向 LXI 后端，AI 前端上线**无需新变量** |
| 构建命令/输出 | `npm run build` → `dist/`（Phase 8 实测成功） |
| Node 版本 | Pages 默认满足 Vite 5 要求 |
| 自动部署触发 | **待验证**——无法从本地读取 Pages 项目设置；若 Git 集成监视主分支，push 当前分支不触发；若直接监视本分支则会立即发布。**push 前必须与用户确认** |
| 前后端兼容 | 当前生产前端（旧构建）调用既有 API 全部保留；AI 端点为纯新增，旧前端不受影响 ✓ |

## 9. NJFU Provider 配置核查（代码与文档一致性）

- OpenAI Base URL `https://acm.njfu.edu.cn/aihub/api/v1` + `/chat/completions`：文档（Phase 2/3/8 报告）与代码假设一致；SSRF 白名单主机实测为 `acm.njfu.edu.cn` ✓。
- 模型白名单：提交 `eecd3e2` 后仅 `deepseek-flash` 可注册；`glm-5.3` 注册被拒（400 `model_not_supported`，测试覆盖）✓。
- Anthropic 兼容 Base URL `…/api/anthropic`：仅记录于配置基准，Adapter 为占位无实际调用 ✓（其请求格式待官方文档，已标注不得推断）。
- Responses API 未实现（首期约束）✓；非流式 ✓；Provider/Key/路由仅 Owner 管理（ownerOnly 权限 5 条 + requireOwner 中间件）✓。
- 完整 API Key：仍缺（控制台仅脱敏 `sk-aihub-3d7933…`）；**不得猜测**。真实连通性测试须单独授权。

## 10. 风险清单

| # | 风险 | 等级 | 处置 |
|---|---|---|---|
| R1 | `AI_KEY_ENCRYPTION_SECRET` 未配置 | **部署阻塞** | Phase 9.4 生成并配置（用户生成或授权生成），重启生效 |
| R2 | WAL 3.24 MiB 未 checkpoint——错误备份方式会丢数据 | 高（已规避） | 强制 VACUUM INTO 一致性备份 |
| R3 | CF Pages 自动部署触发分支未知 | 中 | push 前向用户确认 Pages 项目分支设置 |
| R4 | LXI 代码目录非 git 仓库——后端部署为文件替换 | 中 | 明确部署清单（复制 4 笔提交涉及的文件）或初始化 git pull 流程 |
| R5 | 单实例假设未在控制台复核 | 低 | 恢复机制状态守卫不依赖该假设；上线后可复核 |
| R6 | 运行日志用户不可读——部署后排障能力受限 | 低 | 以 `/health` + 结构化启动日志（stdout，LXI 收集）为主 |
| R7 | 磁盘已用 89%（50G 剩余） | 低 | 本项目需求 <10 MB；提醒宿主整体水位 |
| R8 | NJFU 真实连通性未验证 | 中 | 无凭据时 AI 安全停用、零费用；凭据到位后单独授权测试 |

## 11. 正式部署操作顺序

| 步骤 | 内容 | 授权要求 |
|---|---|---|
| 1 | 确认远程 Git 状态（已完成：ahead 4 / behind 0，无冲突） | — |
| 2 | **git push origin feature/ux-completion** | ⚠️ **用户单独授权** |
| 3 | SSH 执行生产数据库 VACUUM INTO 备份 + SHA-256 + 本地留存 | ⚠️ **用户单独授权**（生产写操作） |
| 4 | SSH 配置 `AI_KEY_ENCRYPTION_SECRET`（生成方式由用户指定） | ⚠️ **用户单独授权** |
| 5 | 确认后端发布方式（文件替换清单 / git pull 初始化） | 需用户选择 |
| 6 | 部署后端代码 → 触发重启 → 首启自动迁移 v11→v15 → `db:check` 等价校验 | ⚠️ **用户单独授权** |
| 7 | `/health` 验证（schemaVersion 应为 15）+ 用户登录/工单冒烟 | 随步骤 6 |
| 8 | Cloudflare Pages 前端部署（自动触发或手动 wrangler） | ⚠️ 触发方式需确认 |
| 9 | Owner 登录管理台：录入 NJFU Provider（Base URL + 加密 Key）→ 注册/启用 `deepseek-flash` → 路由设置 → 开启 `chat_enabled` | Owner 操作 |
| 10 | 真实 NJFU API 连通性测试（1–3 次最小请求） | ⚠️ **用户单独授权**（产生外部请求） |
| 11 | Phase 10 生产验收 | 用户指令 |

## 12. 仍需用户提供的信息

1. **Push 授权**（以及是否合并到 Pages 监视的分支）。
2. **Cloudflare Pages 项目设置**：监视分支、构建命令——确认 push 是否立即触发生产前端发布。
3. **后端部署方式选择**：继续文件替换（我给出文件清单）或初始化 git pull。
4. **`AI_KEY_ENCRYPTION_SECRET` 提供方式**：用户自行生成配置，或明确授权由我生成并通过 SSH 写入（写入后仅报告“已设置+长度”，不回显值）。
5. **NJFU 完整 API Key**（安全渠道提供，仅写入加密存储，不进入聊天/日志/报告）。
6. 备份执行授权（§5 步骤）。

## 13. 需要用户明确授权的操作汇总

`git push` · 生产数据库备份（写 `/workspace/backups`）· 生产 env 写入 · 后端代码部署与重启（触发 v11→v15 迁移）· Cloudflare Pages 部署触发 · 真实 NJFU API 调用。以上在授权前一律不执行。

---

## 最终结论：**READY WITH WARNINGS**

所有**可验证**前置条件已通过 SSH/本地实测确认：Git 基线干净且 push 无冲突、生产应用健康（`/health` 200、v11）、磁盘/工具满足备份条件、迁移链经副本演练证明安全且自动执行、env 除 AI 密钥外全部就绪、NJFU 配置代码与文档一致。

Warnings（均非阻塞、有明确处置路径）：`AI_KEY_ENCRYPTION_SECRET` 未配置（R1）、WAL 备份方式约束（R2）、CF Pages 触发分支待确认（R3）、后端非 git 部署方式待选择（R4）、NJFU 真实连通性待凭据（R8）。

*本报告不构成部署授权。已停止，等待用户审核与逐项授权。*
