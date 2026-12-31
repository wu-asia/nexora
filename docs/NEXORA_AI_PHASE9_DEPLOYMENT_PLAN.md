# Nexora AI — Phase 9：正式部署执行方案

> 生成时间：2026-12-31 14:48 (GMT+8)
> 性质：**执行方案编制**。本文档中的所有生产写操作（push / 备份 / 密钥配置 / 部署 / 迁移）均**未执行**，
> 每个操作都设有独立人工审批节点（A1–A7）。本文档不是部署授权。

---

## 0. 当前基线（部署前实测确认）

| 项 | 值 | 来源 |
|---|---|---|
| 本地 HEAD | `b113bd8`（领先 origin 4 笔，落后 0） | git log / ls-remote（2026-12-31 实测） |
| 远程 `feature/ux-completion` | `79ce9ee` — **无他人新提交，push 无覆盖风险** | `git ls-remote` 实测 |
| 工作区 | 已跟踪修改 0；未跟踪仅 42 份文档 | git status 实测 |
| 生产 DB | `/workspace/apps/nexora-data/nexora.db`，**v11**，integrity ok，WAL 模式（`-wal` 3.24 MiB 未 checkpoint），3 用户 / 2 管理员 / 1 工单 | SSH 只读实测 |
| 生产应用 | `/workspace/apps/nexora-test`（**非 git 仓库**），启动命令 `node src/index.js`，Node v24.22.3 | SSH 实测 |
| `/health` | HTTP 200，`schemaVersion: 11`，`db: up` | 单次唤醒实测 |
| `AI_KEY_ENCRYPTION_SECRET` | **未配置**（唯一配置类前置缺口） | SSH 脱敏核查 |
| 依赖 | AI 模块仅依赖 `node:crypto`/`node:sqlite`/全局 `fetch`/已有 `express`；`package.json` 自 `79ce9ee` **零变更** → **无需 npm install** | 代码审查实测 |
| SSH 通道 | `ssh -p 2222 -i ~/.ssh/lxi_workbuddy_ed25519 alexmike@panel.lxi.be`（公钥认证已验证） | Phase 9 实测 |
| 磁盘 | `/workspace` 文件系统剩余约 50G；账户配额 5 GB（已用 104 MB） | SSH df + 面板 |
| 工具备 | `sqlite3` CLI **缺失**；`node:sqlite` 可用；`sha256sum` 可用 | SSH 实测 |

---

## 1. Git 发布（审批节点 A1：push）

### 1.1 前置核实（执行时必须重跑）

```bash
git log --oneline 79ce9ee..HEAD        # 应恰好 4 笔（见下）
git ls-remote origin feature/ux-completion   # 必须仍为 79ce9ee...；若变了 → 停止并报告
git rev-list --left-right --count origin/feature/ux-completion...HEAD   # 应为 "0  4"
git status --short | grep -v "^??"     # 应为空
```

四笔提交（父子链线性）：

| # | SHA | 内容 |
|---|---|---|
| 1 | `4967f81` | `%2D` 生产路径热修 + `proxy-path-normalization.test.js` |
| 2 | `c8db5fc` | AI 全量核心（76 文件）：后端 AI 模块、Migration 012–015（v15）、前端 AI 页面、8A 恢复机制、测试 |
| 3 | `eecd3e2` | NJFU 模型白名单收紧为仅 `deepseek-flash` |
| 4 | `b113bd8` | Phase 2–8A 文档 11 份 + README AI 章节 |

### 1.2 push 命令（A1 批准后）

```bash
git push origin feature/ux-completion
```

- **预期结果**：`79ce9ee..b113bd8`，fast-forward，远程推进 4 笔。
- **失败处理**：
  - `rejected (fetch first)` → 说明 push 前远程被他人更新 → **不得 force push**，停止并报告。
  - 网络失败 → 重试一次；仍失败 → 停止。
- **回滚**：`git push origin --force 79ce9ee:feature/ux-completion` 属于**破坏性操作**，仅在用户明确要求撤回发布时使用；正常回滚用 `git revert`。
- **⚠️ push 即触发 Cloudflare Pages 前端构建**（若项目为 Git 自动部署，见 §6）——前端先于后端上线。**前端向后兼容**：所有新 AI API 调用均由新页面/登录态触发，旧后端上旧前端不存在调 AI 接口的路径；反之旧前端不调用任何新后端接口。因此顺序无硬阻塞，但 §2 后端部署应紧随其后完成。

---

## 2. LXI 后端部署（审批节点 A4；A4 前置：A1/A2/A3 已完成）

部署方式：**SSH 文件清单替换**（生产目录非 git 仓库）。运行时需要替换的文件 = `79ce9ee..HEAD` 全部后端运行时变更（`package.json` 无变更 → 不需要 npm install）。

### 2.1 必须更新的文件（32 个运行时文件，含 SHA-256 基准）

**修改的既有文件（7 个，M）：**

```
backend/src/app.js                     673058e3ad7680d686b06b8cdff876b6a29aff9af6c069f5c49fd4ce46639dc4
backend/src/index.js                   3b00f8992626f95c5f0a28036eeb1d96f17969e47e97caf878cbeff802dd7030
backend/src/config/index.js            4bd0a197d4105c4bfbff7605e7ec51ca817062c877fdf1e0c85ef08a2ee4e461
backend/src/database/index.js          8ddc5ec2ffd7c435c4fbebe9eb31d8adf51e47c720d07b1e88e2ab15407ac6f4
backend/src/middleware/userSession.js  14cb503c22cac2e329666c2f91f0b7d1bcc40a248fc54ddd81b7efad20ff36da
backend/src/repositories/adminPermissions.js  f915a638003eb29c6a1f5d1bbe107f9e97fb6a09feff8c62baa37f8a2606915f
backend/src/routes/adminConsole.js     2d287f6ab53f5fe459b736a5d1b26508a6598db55bd5ac79291cfa0e0d2012ed
```

**新增文件（25 个，A）：**

```
backend/src/ai/adapters/anthropicCompatible.js  116e9ce0...
backend/src/ai/adapters/index.js                1c9c9270...
backend/src/ai/adapters/openaiCompatible.js     528bc6c7...
backend/src/ai/chatConcurrency.js               0e943d6c...
backend/src/ai/chatRecovery.js                  af267362...
backend/src/ai/configCache.js                   8a0028de...
backend/src/ai/errors.js                        fbd89baa...
backend/src/ai/gateway.js                       6156de68...
backend/src/ai/modelManager.js                  95f9cd48...
backend/src/ai/providerManager.js               f2f7ec18...
backend/src/ai/routingEngine.js                 17adf386...
backend/src/ai/snapshot.js                      320bd681...
backend/src/database/migrations/012_ai_foundation.sql  ff9f5e61...
backend/src/database/migrations/013_ai_admin_api.sql   5af6062a...
backend/src/database/migrations/014_ai_gateway_ledger.sql  beed5869...
backend/src/database/migrations/015_ai_chat_api.sql    5ede2578...
backend/src/repositories/aiAdmin.js             aaf2cc51...
backend/src/repositories/aiChat.js              39ef4ccd...
backend/src/repositories/aiGateway.js           960a7c52...
backend/src/routes/aiAdmin.js                   b0b831a3...
backend/src/routes/aiChat.js                    b14c3274...
backend/src/services/aiAdmin.js                 9c9c94ed...
backend/src/services/aiChat.js                  b7ed47e3...
backend/src/utils/aiKeyEncryption.js            8ea1e97f...
backend/src/utils/aiUrlGuard.js                 7abfdb05...
```

（完整 64 位哈希见附录 A。测试文件、`.env.example`、`deploy/`、文档**不属于运行时**，不部署。）

### 2.2 必须保留 / 不得覆盖的生产文件

| 文件 | 原因 |
|---|---|
| `/workspace/apps/nexora-test/.env`（699B） | 生产密钥与配置，**绝对禁止覆盖**（步骤 3 会向其追加一行，其余不动） |
| `/workspace/apps/nexora-data/nexora.db` 及 `-wal`/`-shm` | 生产数据；部署代码不动它，迁移由应用启动自动执行 |
| `/workspace/apps/nexora-test/node_modules/**` | 无新增依赖，零改动 |
| `/workspace/apps/nexora-test/data/` | 应用本地目录，保持原样 |
| `package.json` / `package-lock.json` | 无变更，不替换 |

### 2.3 部署前快照（回滚依据，A4 内第一步）

```bash
TS=$(date +%Y%m%d-%H%M%S)
SNAP=/workspace/backups/nexora-test-pre-ai-$TS
cp -a /workspace/apps/nexora-test/src "$SNAP-src"
sha256sum /workspace/apps/nexora-test/src/app.js > "$SNAP-src/app.js.sha256"
echo "$SNAP-src" > /workspace/backups/nexora-test-pre-ai.latest
```

- **预期**：快照目录生成且 `app.js` 哈希与当前生产一致（部署前先记录生产现值）。
- **空间**：src 约 1–2 MB，配额充裕。

### 2.4 传输与校验（本地 → 生产）

```bash
# 本地（Git Bash，仓库根）：批量 scp 32 个文件，保持相对路径
ssh -p 2222 -i ~/.ssh/lxi_workbuddy_ed25519 alexmike@panel.lxi.be \
  "mkdir -p /workspace/apps/nexora-test/src/ai/adapters"
scp -P 2222 -i ~/.ssh/lxi_workbuddy_ed25519 \
  backend/src/app.js backend/src/index.js \
  alexmike@panel.lxi.be:/workspace/apps/nexora-test/src/
# ……（对其余 30 个文件逐目录 scp，命令清单在执行时生成）
```

**部署后立即在远端校验 SHA-256**（与 §2.1 基准逐行比对）：

```bash
ssh ... "cd /workspace/apps/nexora-test && sha256sum \
  src/app.js src/index.js src/config/index.js src/database/index.js \
  src/middleware/userSession.js src/repositories/adminPermissions.js \
  src/routes/adminConsole.js src/routes/aiAdmin.js src/routes/aiChat.js \
  src/repositories/aiAdmin.js src/repositories/aiChat.js src/repositories/aiGateway.js \
  src/services/aiAdmin.js src/services/aiChat.js \
  src/utils/aiKeyEncryption.js src/utils/aiUrlGuard.js \
  src/ai/*.js src/ai/adapters/*.js src/database/migrations/01[2-5]*.sql"
```

- **预期**：32 行哈希与本地基准完全一致。
- **失败处理**：任何一行不一致 → **不启动/不唤醒应用**，重新传输该文件再验。

### 2.5 生效方式与风险

- 应用当前**休眠**：文件替换后**下一次唤醒即运行新代码**（无需主动重启）。
- 若部署时应用正在运行：旧进程仍持旧代码，需经 LXI 面板或让进程自然结束（Free 档闲置 10 分钟休眠）后自然生效；**不在事务中强杀进程**（恢复机制可兜底，但仍以温和生效为准）。
- 首次唤醒 = 首次运行迁移 + 恢复扫描（见 §4/§5）。

### 2.6 回滚方法（代码级）

```bash
SNAP=$(cat /workspace/backups/nexora-test-pre-ai.latest)
# 1) 移除新增运行时文件
ssh ... "cd /workspace/apps/nexora-test && \
  rm -rf src/ai src/database/migrations/012_ai_foundation.sql \
  src/database/migrations/013_ai_admin_api.sql src/database/migrations/014_ai_gateway_ledger.sql \
  src/database/migrations/015_ai_chat_api.sql src/repositories/aiAdmin.js src/repositories/aiChat.js \
  src/repositories/aiGateway.js src/routes/aiAdmin.js src/routes/aiChat.js \
  src/services/aiAdmin.js src/services/aiChat.js src/utils/aiKeyEncryption.js src/utils/aiUrlGuard.js"
# 2) 还原 7 个修改文件
scp -P 2222 -i ~/.ssh/lxi_workbuddy_ed25519 "$SNAP"/{app.js,index.js} alexmike@panel.lxi.be:/workspace/apps/nexora-test/src/
# （config/、database/、middleware/、repositories/、routes/ 逐目录还原）
# 3) 校验 app.js 哈希 == 快照哈希；唤醒验证 /health schemaVersion 回到 11（迁移不自动回退，见 §5.4）
```

> **注意**：代码回滚**不会**自动回退数据库（v15 → v11 无逆向迁移）。代码回滚后旧代码读取 v15 库：旧迁移运行器只执行到自身 LATEST_VERSION，`user_version=15` 高于旧代码预期时旧行为是停止报错——因此**完整回滚 = 代码回滚 + 数据库还原（§5.5）**，两者必须成对执行。

---

## 3. 数据库备份（审批节点 A2；A2 前置：A1 可并行，不依赖）

> 只编制方案，**不执行**。工具：`node:sqlite`（sqlite3 CLI 未安装）。

### 3.1 备份前状态检查

```bash
ssh ... 'node -e "
const {DatabaseSync}=require(\"node:sqlite\");
const db=new DatabaseSync(\"/workspace/apps/nexora-data/nexora.db\",{readOnly:true});
console.log(\"version:\",db.prepare(\"PRAGMA user_version\").get().user_version);
console.log(\"integrity:\",db.prepare(\"PRAGMA integrity_check\").get().integrity_check);
console.log(\"tables:\",db.prepare(\"SELECT count(*) c FROM sqlite_master WHERE type=0x7461626c65\").get().c);
db.close();"'
```

- **预期**：`version: 11`、`integrity: ok`、`tables: 25`。任何不为 ok → **停止，不得继续部署**。
- 记录行数基准：users=3, administrators=2, feedback=1（供恢复验证比对）。

### 3.2 WAL 一致性处理

- **不执行 WAL checkpoint**（避免触碰生产库写路径）。
- `VACUUM INTO` 自身会读取**主文件 + WAL 的当前一致快照**，3.24 MiB 的 WAL 内容会被包含进备份——因此**直接 VACUUM INTO 即可，无需 checkpoint、无需停机**。

### 3.3 备份命令

```bash
TS=$(date +%Y%m%d-%H%M%S)
ssh ... "node -e '
const {DatabaseSync}=require(\"node:sqlite\");
const db=new DatabaseSync(\"/workspace/apps/nexora-data/nexora.db\",{readOnly:true});
db.exec(\"VACUUM INTO \\\"/workspace/backups/nexora-v11-$TS.db\\\"\");
db.close(); console.log(\"backup done\");'"
```

### 3.4 备份校验（三重）

```bash
# 1) SHA-256
ssh ... "sha256sum /workspace/backups/nexora-v11-$TS.db | tee /workspace/backups/nexora-v11-$TS.db.sha256"
# 2) 完整性
ssh ... 'node -e "...new DatabaseSync(\"备份文件\",{readOnly:true}); PRAGMA integrity_check; user_version 应=11"'
# 3) 行数比对：users=3 / administrators=2 / feedback=1
```

- **预期**：integrity ok、版本 11、行数一致；SHA-256 记录在案（本地留一份副本：`scp` 回本地 `/workspace/backups/`）。

### 3.5 独立目录恢复验证（不触碰生产）

```bash
ssh ... "cp /workspace/backups/nexora-v11-$TS.db /tmp/restore-drill.db && node -e '
const {DatabaseSync}=require(\"node:sqlite\");
const db=new DatabaseSync(\"/tmp/restore-drill.db\",{readOnly:true});
console.log(db.prepare(\"PRAGMA integrity_check\").get(), db.prepare(\"SELECT count(*) c FROM users\").get());
db.close();'"
```

- **预期**：integrity ok、users=3 → 备份可用于恢复。
- **空间确认**：备份 <1 MB（404 KiB 主文件 + WAL 归并）；配额 5 GB 已用 104 MB，充足。

### 3.6 恢复到原路径流程（仅在实际故障时使用）

```bash
ssh ... "
  pkill -f 'node src/index.js' 2>/dev/null; sleep 2        # 停应用（需用户确认）
  rm -f /workspace/apps/nexora-data/nexora.db-wal /workspace/apps/nexora-data/nexora.db-shm
  cp /workspace/backups/nexora-v11-$TS.db /workspace/apps/nexora-data/nexora.db
  sha256sum /workspace/apps/nexora-data/nexora.db   # 必须与备份哈希一致
"
```

- **风险**：恢复时间点之后的写入丢失；必须在报告/会话中记录恢复时刻。

---

## 4. 加密密钥 `AI_KEY_ENCRYPTION_SECRET`（审批节点 A3）

> 只编制方案，**不生成、不配置**真实生产密钥。

### 4.1 生成（在**本地**执行，或由用户自行生成）

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
# 或 openssl rand -base64 32
```

- 要求：≥32 字节随机、独立于 `IP_SALT`/`FORM_SECRET`、只出现一次、不进 Git、不进文档、不进日志。
- 生成后**只经用户认可的通道**送达（由用户自行粘贴最稳妥；若用户授权 Agent 注入，密钥也不得在会话输出中回显）。

### 4.2 注入（SSH 追加，不重写整个 .env）

```bash
ssh ... "printf '\nAI_KEY_ENCRYPTION_SECRET=%s\n' \"\$KEY\" >> /workspace/apps/nexora-test/.env"
```

- **预期结果**：`.env` 仅追加 1 行；其余 699B 原内容不动（注入前后 `sha256sum .env` 留痕，注入后 diff 应只显示新增行）。

### 4.3 验证（脱敏）

```bash
ssh ... 'SEC=$(grep -E "^AI_KEY_ENCRYPTION_SECRET=" /workspace/apps/nexora-test/.env | cut -d= -f2);
[ -n "$SEC" ] && echo "SET length=${#SEC}" || echo "NOT SET";
# 独立性检查：与 IP_SALT/FORM_SECRET 不得相同
grep -q "^IP_SALT=.*" /workspace/apps/nexora-test/.env   # 仅比对布尔与长度，不输出值'
```

- **预期**：`SET`、长度 ≥44（base64(32B)）、与两个既有密钥值不同（比对用比较布尔，不回显）。

### 4.4 生效与安全行为

- env 于**下次进程启动**读取（LXI 下次唤醒即生效）。
- 缺失/错误时 **fail-closed**（已代码验证）：API Key 无法加解密 → AI 管理页/聊天不可用；`chat_enabled` 默认 false；**现有用户认证与工单功能完全不受影响**（代码不引用该模块）。
- 一旦用某密钥加密录入 Provider API Key，**更换密钥会导致已存密钥无法解密**——密钥一经投产不可再变更（除非清空重录）。

---

## 5. 数据库迁移 v11 → v15（审批节点 A4 内自动执行；本节仅方案）

### 5.1 执行顺序与机制

生产应用启动时由 `getDb()` 自动依次执行：

```
v11 → 012（AI 基础 9 表 + 5 条 ownerOnly AI 权限）
    → 013（provider_type/enabled/timeout_ms + 调度设置）
    → 014（request_id 幂等账本 + 唯一部分索引防重复计费）
    → 015（conversation public_id、ai_messages.request_id、ai_chat_quota_reservations 原子预留）
→ PRAGMA user_version=15 → 启动恢复扫描（chatRecovery）→ app.listen
```

- **每个迁移独立事务**：失败自动回滚该迁移且 `user_version` 不变，下次启动重试。
- **全部 additive**：无 DROP TABLE/COLUMN、无数据删除、无既有行修改（唯一既有表差异 = `admin_permissions` 追加 5 行）。
- **幂等**：`IF NOT EXISTS` / `OR IGNORE`；`v11→v15` 已在真实 v11 副本演练通过（22 张既有表 SHA-256 逐表比对未变）。
- **启动恢复与迁移的先后**：迁移在前（getDb 内），恢复扫描在后（listen 前）——恢复只处理 `updated_at` 早于超时阈值的 pending 消息，不依赖迁移新表以外的写操作，顺序安全。

### 5.2 失败处理

| 失败点 | 行为 | 处置 |
|---|---|---|
| 迁移 SQL 出错 | 该迁移回滚、`user_version` 不变、**应用启动失败（exit 1）** | 查看启动日志 → 修复代码 → 重新唤醒。**业务数据无损**（事务已回滚），无需还原备份 |
| 迁移成功但应用崩溃 | 库已 v15 | 与代码回滚配套还原备份（§5.5）或修复代码后直接重启 |
| `/health` 长时间 503/超时 | Free 档冷启动或启动失败 | 先 SSH 看进程/日志，再判断 |

### 5.3 迁移后验证清单（唤醒一次后）

```bash
curl -s https://alexmike.lxi.be/health   # 预期 schemaVersion: 15
ssh ... 'node -e "只读查 user_version / 25+9=34 张表 / users=3 administrators=2 feedback=1"'
```

- 新权限验证：Owner 登录管理台可见 AI 导航组；非 Owner 管理员不可见（AdminAiGuard 三层防护）。

### 5.4 逆向迁移

**不存在** v15→v11 迁移。若需回到 v11，唯一途径 = 还原 §3 备份（代码同步回滚）。

### 5.5 完整回滚方案（代码 + 数据成对）

1. 停应用（用户确认）。
2. 还原 v11 备份到原路径（§3.6），校验 SHA-256。
3. 代码回滚（§2.6），校验 app.js 哈希。
4. 唤醒 → `/health` 应返回 `schemaVersion: 11`。

---

## 6. Cloudflare Pages 前端部署（审批节点 A5）

### 6.1 已确认（本地）

- 生产前端 `https://nexora.christina.dpdns.org/`，API 基址 `https://alexmike.lxi.be`（内置）。
- 构建链：Vite + TypeScript；本次变更 20 个前端文件（含 7 个 Owner AI 管理页 + `/ai-chat`）。
- 本地 `npm run build` 成功（1644 模块）；TS 零错误；前端 143/143 测试通过。

### 6.2 待确认（执行 A5 前必须核实，本地无法验证）

| 项 | 方法 | 关注点 |
|---|---|---|
| 项目连接的 Git 仓库/分支 | Cloudflare Dashboard → Workers & Pages → 该项目 → Settings | 应为同仓库 `feature/ux-completion`（或该分支映射的生产分支）；若项目绑定的是 main，则 push feature 分支**不会**触发生产发布，需要明确合并策略 |
| 生产分支 / 构建命令 / 输出目录 | Settings → Build & deployments | Build: `npm run build`；Output: `dist`；Node ≥20 |
| 环境变量 `VITE_API_BASE_URL` | Settings → Environment variables | 应为 `https://alexmike.lxi.be`（或留空走内置值） |
| 自动部署触发 | push 即构建 | A1 push 后观察一次构建记录，失败则在 Dashboard 查看 build log |

### 6.3 部署后验证

- 打开 `https://nexora.christina.dpdns.org/` → 正常登录 → `/ai-chat` 入口可见（管理员）。
- Owner → `/admin/ai` 7 个管理页可访问。
- 失败回滚：Cloudflare 项目 Deployments 列表 → 回退上一个成功版本（平台原生即时回退，无本地操作）。

---

## 7. NJFU Provider 配置核查（无需部署操作，Owner 后台操作）

代码与配置基准一致性（已核查 ✅）：

- SSRF 白名单主机 = `acm.njfu.edu.cn` ✅；OpenAI 兼容 Chat Completions 非流式 ✅；Anthropic Adapter 占位 ✅；Responses API 未实现 ✅。
- 模型白名单 = 仅 `deepseek-flash`（`glm-5.3` 注册将返回 400）✅。
- AES-256-GCM 密钥加密存储 ✅；Provider 配置仅 Owner 权限 ✅。

**Owner 操作步骤（A3 完成后，管理台内）：**
1. `/admin/ai/providers` → 新建 Provider：类型 `njfu-ai-hub`、Base URL `https://acm.njfu.edu.cn/aihub/api/v1`、粘贴完整 API Key（经加密存储）。
2. `/admin/ai/models` → 注册 `deepseek-flash`（非流式）。
3. `/admin/ai/routing` → 配置路由（首期单模型，无备选）。
4. 保持 `chat_enabled=false` 直至连通性验证通过（A7）。

**仍待用户提供**：完整 API Key（`sk-aihub-3d7933…` 为脱敏展示，非真实密钥）。

---

## 8. 正式部署操作顺序总览（含人工审批节点）

| 步骤 | 操作 | 审批节点 | 前置 |
|---|---|---|---|
| S1 | Git 核实（§1.1） | 无需（只读） | — |
| S2 | `git push origin feature/ux-completion` | **A1** | S1 通过 |
| S3 | 生产 DB 状态检查 + VACUUM INTO 备份 + SHA-256 + 恢复演练（§3） | **A2** | — |
| S4 | 生成并注入 `AI_KEY_ENCRYPTION_SECRET`（§4） | **A3** | — |
| S5 | 后端文件部署：快照 → scp 32 文件 → SHA-256 校验（§2） | **A4** | A1✅ A2✅ A3✅ |
| S6 | 首次唤醒 → 自动迁移 v11→v15 → `/health` schemaVersion=15 → 数据验证（§5.3） | A4 内 | S5 ✅ |
| S7 | Cloudflare Pages 确认/触发/验证（§6） | **A5** | A1 ✅ |
| S8 | Owner 配置 NJFU Provider/模型/路由（§7） | **A6** | A3 ✅ S6 ✅ |
| S9 | 真实 API 连通性测试（预计请求数与费用先报批） | **A7** | A6 ✅ |
| S10 | Phase 10 生产验收 | 另行启动 | S9 ✅ |

**失败即停原则**：任一步预期结果不符 → 停止 → 按对应失败处理处置 → 报告用户，不带病进入下一步。

---

## 9. 风险清单

| # | 风险 | 等级 | 缓解 |
|---|---|---|---|
| R1 | push 触发前端先上线（后端未部署） | 低 | 前端不主动调用 AI 接口除非用户进入 AI 页面；S6 紧随其后；最坏情况 = AI 页面报网络错误 |
| R2 | 迁移在首次唤醒自动执行，无"演练窗口" | 中 | 已用真实 v11 副本演练通过（Phase 7）；additive + 事务化；备份（A2）可完整恢复 |
| R3 | WAL 未 checkpoint | 已缓解 | VACUUM INTO 含 WAL 快照，无需停机 |
| R4 | 加密密钥丢失/更换 → 已存 Provider Key 不可解密 | 中 | 密钥一经投产不可更换；备份 .env 时一并备份（脱敏管理） |
| R5 | Free 档冷启动导致首验 503 | 低 | 重试 1–2 次间隔 60s；仍失败才视为异常 |
| R6 | 部署时应用正在运行持旧代码 | 低 | 文件校验后温和生效；必要时面板重启 |
| R7 | 前端生产分支绑定 main（未确认） | 中 | A5 前必须在 Dashboard 确认；若绑定 main 则需用户决定合并策略 |
| R8 | NJFU 真实连通性未知（凭据未验证） | 记录在案 | A7 单独授权 + 最小化请求测试 |

---

## 10. 结论

**部署方案就绪。** 所有前置检查已完成、32 个部署文件与 SHA-256 基准已固化、备份/密钥/迁移/回滚方案已成型。执行等待用户逐节点授权：**A1 push → A2 备份 → A3 密钥 → A4 后端部署+迁移 → A5 前端 → A6 Provider 配置 → A7 真实连通性测试**。

---

## 附录 A：运行时文件完整 SHA-256 清单（32 项，部署后远端逐行比对）

```
673058e3ad7680d686b06b8cdff876b6a29aff9af6c069f5c49fd4ce46639dc4  src/app.js
3b00f8992626f95c5f0a28036eeb1d96f17969e47e97caf878cbeff802dd7030  src/index.js
4bd0a197d4105c4bfbff7605e7ec51ca817062c877fdf1e0c85ef08a2ee4e461  src/config/index.js
8ddc5ec2ffd7c435c4fbebe9eb31d8adf51e47c720d07b1e88e2ab15407ac6f4  src/database/index.js
14cb503c22cac2e329666c2f91f0b7d1bcc40a248fc54ddd81b7efad20ff36da  src/middleware/userSession.js
f915a638003eb29c6a1f5d1bbe107f9e97fb6a09feff8c62baa37f8a2606915f  src/repositories/adminPermissions.js
2d287f6ab53f5fe459b736a5d1b26508a6598db55bd5ac79291cfa0e0d2012ed  src/routes/adminConsole.js
b0b831a37f118d71ea14eb098f287cc35da22cb4be27ac044da6df08dc04f6ba  src/routes/aiAdmin.js
b14c32748c7f976dd055f7a2401a0e31bc47560e2d7e11c29883b92ac989cbb7  src/routes/aiChat.js
aaf2cc51d65fd22742432a4d317735959800e9ca041dac621458a7eaa1638eb3  src/repositories/aiAdmin.js
39ef4ccd37f36251099e7ffda040eb7baf6819dff92a2216336dc3ad0b62d881  src/repositories/aiChat.js
960a7c525dc3fe2964df761741d1914a2f4b6ffc75a19fe7cc17cab865c54ce7  src/repositories/aiGateway.js
9c9c94ed139f94a2ad080f3d97cab8a5a0d5f58e5983dbbcced3e159062bcc4d  src/services/aiAdmin.js
b7ed47e3935e42b60e06afe10dda55d519b4686002887ea35cbd31b259cd57ca  src/services/aiChat.js
8ea1e97f4616f8886ae519315f8551fb9263bbbd9dd8850d6a6111af9605f0b1  src/utils/aiKeyEncryption.js
7abfdb057fcd8cb6282b9a874bdf98a4e462bd4439942462c00a0351be5e702c  src/utils/aiUrlGuard.js
116e9ce0a26f2a2b9c66973a1a48a277ff35985f31c8639c086f0103956850bb  src/ai/adapters/anthropicCompatible.js
1c9c9270818b4ec45fa13ad43b1c30727eefb2226daf6dc3906aeb1aaad93bd7  src/ai/adapters/index.js
528bc6c7429fff631e7d882092ccbcedfb42099860187a3d43b432f61293596f  src/ai/adapters/openaiCompatible.js
0e943d6c95c05d488380033f98a24ce91d5d6af01adaa584d300f13d499566b5  src/ai/chatConcurrency.js
af2673624f861cc65c55a47defa308513bf18420419fed16f33f4b57630d10f7  src/ai/chatRecovery.js
8a0028de888c8ad9cbcc410cd171fbb1b2b327ac578a8f5f31de817840387df6  src/ai/configCache.js
fbd89baa58b11493824aefd3758cdfeea64bcf436950291a8865e03f12c8b460  src/ai/errors.js
6156de68cc563f290eaa9db927ce305db5916a720a65d18e7a3c508723046bad  src/ai/gateway.js
95f9cd482fae37b0672bbb12a2de4a52dc03e851f1e33832bfe694105cd325f7  src/ai/modelManager.js
f2f7ec18161296f6fe68281119d629cfdf62093906d10b52fa0da1e71c8ac4ec  src/ai/providerManager.js
17adf386321a3666b1b1f20ec3436679faa89ee257fca313e62b499036cc3c63  src/ai/routingEngine.js
320bd681596798b55142f19288c42b774389976fc5ab798a7c36a1db4f8342fd  src/ai/snapshot.js
ff9f5e61a418fef481f91d4d9e824cf6bfbd23463dfc696ba51f461b38863c47  src/database/migrations/012_ai_foundation.sql
5af6062a11be9fe943c1d8e2fe3d7de60d0d618ea248c524f8fb83c7e20054f6  src/database/migrations/013_ai_admin_api.sql
beed58694d91f600a2bce47f956cef6d7100c140023b1dbbb6b3084e6db16d5d  src/database/migrations/014_ai_gateway_ledger.sql
5ede25783679d4f6edba88a0122eda221cd7086faee8dbd58b5922864be37228  src/database/migrations/015_ai_chat_api.sql
```
