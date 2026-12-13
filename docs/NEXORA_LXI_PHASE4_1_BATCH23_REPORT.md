# NEXORA LXI 迁移 Phase 4.1 — BATCH23 报告

## C3 部署配置 P1 问题最小修复

- **批次**：BATCH23
- **日期**：2026-12-13 11:37 GMT+8
- **性质**：2 项 P1 已修复；**第 3 项触发停止条件，未执行**
- **写操作范围**：仅修改 `deploy/nexora-api.service`、`deploy/env.production.example` 两个文件；新增本报告（C4）

---

## 〇、前置核对（要求一）

已读取 `docs/NEXORA_LXI_PHASE4_1_BATCH22_REPORT.md` 全文（261 行），并重新核对实际文件与 Git 状态：

| 项 | 预期 | 实测 | 结果 |
|---|---|---|---|
| 分支 | `feature/feedback-support-system` | `feature/feedback-support-system` | ✅ |
| HEAD | `94030f9a542a79925134f8581b3639cf365a9bef` | `94030f9a542a79925134f8581b3639cf365a9bef` | ✅ |
| `deploy/` 未跟踪文件 | 8 | 8 | ✅ |
| 暂存区 | — | 0 | ✅ |
| 未提交源码修改 | 无 | `git diff --name-only` 为空 | ✅ |
| 8 文件哈希与 BATCH22 一致 | 是 | 8/8 逐一吻合 | ✅ |

修改前已备份：`/tmp/nexora-batch23-nexora-api.service.pre`（sha `aa641b2c66e7…`）、`/tmp/nexora-batch23-env.production.example.pre`（sha `bd98fd33d842…`）。

---

## 一、修复项 1：systemd 限流段位 ✅ 已完成

**文件**：`deploy/nexora-api.service`

将 `StartLimitIntervalSec=120`、`StartLimitBurst=5` 从 `[Service]` 段移到 `[Unit]` 段，数值原样保留（120/5），未改变重启策略（`Restart=always`/`RestartSec=5` 不动）、启动命令、工作目录、EnvironmentFile 路径。

diff（对比备份）：
```diff
 [Unit]
 After=network-online.target
 Wants=network-online.target
 # 明确不引用、不依赖、不覆盖 ka-http.service（平台 keepalive，3000 端口）
+# 启动失败不要无限猛重启，给排障窗口（StartLimit* 属 [Unit] 段指令）。
+StartLimitIntervalSec=120
+StartLimitBurst=5
 
 [Service]
 ...
 Restart=always
 RestartSec=5
-# 启动失败不要无限猛重启，给排障窗口。
-StartLimitIntervalSec=120
-StartLimitBurst=5
 TimeoutStopSec=15
```

验证：`[Service]` 段内 `StartLimit*` 命中 0；`[Unit]` 段内命中 2 行（16/17），位置正确。

---

## 二、修复项 2：Cookie SameSite 模板 ✅ 已完成

**文件**：`deploy/env.production.example`

基于已确定的 Cloudflare Pages 同源代理方案 B，`ADMIN_COOKIE_SAMESITE` 由 `None` → `Lax`；`ADMIN_COOKIE_SECURE=true` 保持不变（符合 HTTPS 生产预期）。同步将第 35 行描述跨站方案 A 的注释改为方案 B 说明，避免模板自相矛盾。

diff（对比备份）：
```diff
-# 跨站 SPA（pages.dev -> 发布 URL）必须为 None + Secure；发布 URL 是 HTTPS。
+# 同源代理方案 B（Cloudflare Pages /api 反代到本服务）：浏览器与 API 同源，
+# Cookie 用 Lax 即可（无需 None）；发布地址是 HTTPS，Secure 保持 true。
 ADMIN_COOKIE_SECURE=true
-ADMIN_COOKIE_SAMESITE=None
+ADMIN_COOKIE_SAMESITE=Lax
```

合法性：`backend/src/config/index.js:160-163` 以 `optional()` 读取该值，无枚举白名单，`Lax` 合法。**仅改模板，未改后端代码，未读取/修改真实 `.env`，不代表该值已应用到 LXI 或生产环境。**

---

## 三、修复项 3：删除 InstaBox CA 路径 —— ⛔ 触发停止条件，未执行

**指令要求**：删除 3 行 InstaBox 专属 CA 路径，但"如果无法确认删除后不会影响正常 TLS 行为，停止并报告，不要猜测"。

**核查结论：删除会破坏当前 LXI 环境的出站 TLS 行为，因此停止，不删除。** 证据链：

1. 文件自身的注释（`nexora-api.service` 第 31-32 行）：
   > `# 出站 Resend 走平台代理，保留 CA 配置，否则证书校验失败。`
2. `docs/DEPLOYMENT_P4.md:197`：
   > `**保留** NODE_EXTRA_CA_CERTS / SSL_CERT_FILE（出站 Resend 走平台代理，清掉会导致证书校验失败）。`
3. `docs/DEPLOYMENT_P4.md:260`："**不要**清掉 `NODE_EXTRA_CA_CERTS` / `SSL_CERT_FILE`。"
4. `docs/DEPLOYMENT_INSTABOX_PHASE1.md:232`：TLS 红线要求"**保留** `NODE_EXTRA_CA_CERTS` / `SSL_CERT_FILE`，否则出站 Resend 证书校验失败"。
5. 项目硬约束（长期记忆）："生产环境绝不使用 `NODE_TLS_REJECT_UNAUTHORIZED=0`；**保留平台 CA 变量**。"
6. BATCH22 报告自身的定位是"迁移**普通 VPS 前**必须删除/替换"（§五 P1-3、§六兼容性表），且 §七 推荐做法为"为普通 VPS 兼容性预先准备一份**去掉 CA 三件套的 unit 变体**（或注释标明迁移时删除）"——指的是面向未来普通 VPS 的**变体**，而非从当前这份 LXI unit 中直接删除。

**关键矛盾**：这份 `nexora-api.service` 文件头明确标注目标是 LXI（`~/.config/systemd/user/nexora-api.service`），是 LXI 沙箱的落地配置。这 3 行 CA 正是 LXI 出站代理 TLS 校验的必要条件。直接从本文件删除会使 LXI 上 Resend 发信失败——与"保留服务正常启动所需的其他环境配置"及停止条件直接冲突。

**当前状态**：3 行原样保留，CA 路径残留计数 = **3**（与 BATCH22 一致）。

**建议后续决策（不在本批执行）**：
- 方案 A（推荐）：保持本 LXI unit 不变；另建普通 VPS 变体文件（如 `nexora-api.vps.service`）时去掉这 3 行。需单独授权。
- 方案 B：在本文件加注释标明"迁移普通 VPS 时删除这 3 行"，但不实际删除。需单独授权。
- 请用户决定后再行动；本批不猜测、不擅自处理。

---

## 四、验证结果（要求五）

| # | 检查项 | 结果 |
|---|---|---|
| 1 | `nexora-api.service` 段位与指令位置 | ✅ `StartLimit*` 在 `[Unit]`（16/17 行），`[Service]` 内 0 命中 |
| 2 | InstaBox CA 路径残留 | **3**（未删，见 §三） |
| 3 | Cookie 模板值 | `ADMIN_COOKIE_SAMESITE=Lax`、`ADMIN_COOKIE_SECURE=true` ✅ |
| 4 | 两个目标文件 diff | ✅ 仅 §一/§二所列改动，无越界 |
| 5 | `git diff --check` | exit 0，无空白错误 |
| 6 | `git status --short` | 仅 `?? deploy/`、`?? docs/` |
| 7 | HEAD / 分支 / 暂存 | `94030f9…` / `feature/feedback-support-system` / 暂存 0（均未变） |
| 8 | 其他 6 个部署文件 + 全部 docs | 6 文件哈希与 BATCH22 逐一一致；docs 改动数 0 |

### 修改后哈希
| 文件 | 改前 | 改后 |
|---|---|---|
| `deploy/nexora-api.service` | `aa641b2c66e7…` | `4e56b9c717ad…` |
| `deploy/env.production.example` | `bd98fd33d842…` | `637f1c081f6e…` |

---

## 五、仍未解决的问题

- **P1-3（本批停止）**：InstaBox CA 路径删除 —— 见 §三，待用户决策（普通 VPS 变体 / 注释标明 / 保持）。
- **P1-4（执行权限）**：`core.filemode=false`，索引 100755 数 0，三个脚本（`backup.py`/`restore.sh`/`smoke-test.sh`）需在暂存阶段用 `git update-index --chmod=+x` 处理 —— 本批按指令未执行。
- **P2 全部**：BATCH22 列出的 10 项 P2（smoke-test SKIP 路径、token 回显、DB_PATH 口径、`/usr/local/bin/node` 硬编码等）本批按"不得顺带处理"要求未动。
- **U2/U7/U9**：Cloudflare Variables 是否为空、自定义域、master 分支保护仍待面板核实。

---

## 六、禁止项遵守情况

| 禁止项 | 是否发生 |
|---|---|
| 修改 8 个部署文件以外的文件 | ❌ 未发生（仅新增本报告，属 C4） |
| 修改 backend 源码 / 数据库 / `.env` | ❌ 未发生 |
| 执行部署 / 备份 / 恢复 / 迁移 / smoke-test 脚本 | ❌ 未发生 |
| 访问 LXI / RackNerd / Cloudflare / DNS | ❌ 未发生 |
| 发送真实邮件 / 验证码 | ❌ 未发生 |
| `git add` / `commit` / `push` | ❌ 未发生 |
| `chmod` / `git update-index` | ❌ 未发生 |
| 清理或删除文件 | ❌ 未发生（备份写入 `/tmp`，未删任何文件） |
| 顺带处理 P2 | ❌ 未发生 |
| 写入真实密钥到报告 | ❌ 未发生（模板值均为占位符/空） |

---

## 七、结论与停止状态

**BATCH23 部分完成**：✅ 修复 P1-1（systemd 段位）与 P1-2（Cookie SameSite=Lax）；⛔ P1-3（删除 CA 路径）因触发停止条件**未执行**，原因与证据见 §三，等待用户决策。

仓库状态：HEAD `94030f9a542a79925134f8581b3639cf365a9bef`、分支 `feature/feedback-support-system`、暂存 0、`deploy/` 8 文件仍未跟踪、`docs/` 未改动。

已停止，等待审核与关于第 3 项的决策，以及后续暂存阶段授权。
