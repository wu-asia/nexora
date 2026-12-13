# NEXORA LXI 迁移 Phase 4.1 — BATCH24 报告

## C3 修复后只读复核

- **批次**：BATCH24
- **日期**：2026-12-13 11:39 GMT+8
- **性质**：**严格只读** — 未修改、未暂存、未提交、未执行任何脚本、未访问外部服务
- **最终结论**：**PASS** — BATCH23 的两项修复正确落盘且无越界，可进入下一步（待授权）

---

## 〇、前置状态核对（要求一）

开始前重新检查实际状态，全部符合预期：

| 项 | 预期 | 实测 | 结果 |
|---|---|---|---|
| 分支 | `feature/feedback-support-system` | `feature/feedback-support-system` | ✅ |
| HEAD | `94030f9a542a79925134f8581b3639cf365a9bef` | `94030f9a542a79925134f8581b3639cf365a9bef` | ✅ |
| `deploy/` 目标文件 | 8 | 8 | ✅ |
| BATCH23 修改文件 | 2（api.service / env.example） | 仅此 2 个哈希变化 | ✅ |
| 其余 6 个部署文件 | 不变 | 哈希与 BATCH22 逐一一致 | ✅ |
| 暂存区 | — | 0 | ✅ |
| 未暂存源码修改 | 无 | `git diff --name-only` 为空 | ✅ |

`git status --short`：`?? deploy/`、`?? docs/`（仅两类未跟踪目录，无其他状态）。

---

## 一、重点复核结果

### 1. `deploy/nexora-api.service` ✅ 全部符合

| 检查项 | 实测 |
|---|---|
| `[Unit]` 含 `StartLimitIntervalSec=120` | ✅ 第 16 行 |
| `[Unit]` 含 `StartLimitBurst=5` | ✅ 第 17 行 |
| `[Service]` 不含这两个指令 | ✅ 0 命中（awk 段位判定：两行均归属 `Unit` 段） |
| `Restart=always` 保持 | ✅ 第 40 行 |
| `ExecStart=/usr/local/bin/node src/index.js` 保持 | ✅ 第 37 行 |
| `WorkingDirectory=/data/nexora/app/backend` 保持 | ✅ 第 21 行 |
| `EnvironmentFile=/data/nexora/secrets/api.env` 保持 | ✅ 第 25 行 |
| `Type=simple` / `RestartSec=5` / `KillSignal=SIGTERM` 保持 | ✅ 第 20/41/44 行 |
| 原有 3 条 LXI CA 配置完整 | ✅ 第 33/34/35 行，逐字符保留 |
| 未删除或替换任何 CA 路径 | ✅ 残留计数 = 3 |

与 BATCH23 备份 `/tmp/nexora-batch23-nexora-api.service.pre` 的 diff 仅含：新增 3 行到 `[Unit]`（1 注释 + 2 指令），从 `[Service]` 删除 3 行（1 注释 + 2 指令）。**无任何 CA 相关增删。**

### 2. `deploy/env.production.example` ✅ 全部符合

| 检查项 | 实测 |
|---|---|
| `ADMIN_COOKIE_SAMESITE=Lax` | ✅ 第 38 行 |
| `ADMIN_COOKIE_SECURE=true` | ✅ 第 37 行，保持 |
| 注释与同源代理方案 B 一致 | ✅ 第 35–36 行为方案 B 说明（"浏览器与 API 同源，Cookie 用 Lax 即可"） |
| 无真实密钥 / 真实凭据 | ✅ `IP_SALT=<32-byte-hex-1>`、`FORM_SECRET=<32-byte-hex-2>` 为占位符；`ADMIN_TOKEN=`、`RESEND_API_KEY=` 为空；≥32 位连续字母数字串 0 命中 |

与 BATCH23 备份 diff 仅含：注释 1 行替换为 2 行方案 B 说明，`ADMIN_COOKIE_SAMESITE` 由 `None` → `Lax`。**无其他改动。**

> 说明：第 41/43 行的"方案 A/B"是关于 **Resend API key 托管方式**的注释（secrets 托管 vs 落盘），与 Cookie 跨站方案 A/B 是不同语境，属原有内容，无需修改，也未修改。

### 3. 其余 6 个部署文件 ✅ 与 BATCH22 哈希逐一一致

| 文件 | 当前 SHA256（前 12） | BATCH22 记录 | 结果 |
|---|---|---|---|
| `deploy/README.md` | `5bb1f3e1738d` | `5bb1f3e1738d` | ✅ 未变 |
| `deploy/backup.py` | `50f1cc1a193d` | `50f1cc1a193d` | ✅ 未变 |
| `deploy/nexora-backup.service` | `718b2e127783` | `718b2e127783` | ✅ 未变 |
| `deploy/nexora-backup.timer` | `27ff9b723d8d` | `27ff9b723d8d` | ✅ 未变 |
| `deploy/restore.sh` | `38488c89e107` | `38488c89e107` | ✅ 未变 |
| `deploy/smoke-test.sh` | `7039b93cd575` | `7039b93cd575` | ✅ 未变 |

两个修改文件的当前哈希与 BATCH23 报告记录一致：`nexora-api.service` = `4e56b9c717ad…`、`env.production.example` = `637f1c081f6e…`。

### 4. 备份文件 ✅ 位置合规、未被改动

| 检查项 | 实测 |
|---|---|
| BATCH23 备份具体位置 | `/tmp/nexora-batch23-nexora-api.service.pre`、`/tmp/nexora-batch23-env.production.example.pre` |
| 是否位于仓库 / `deploy/` / `docs/` | ❌ 否，均在 `/tmp`（仓库外） |
| 备份哈希 | `aa641b2c66e7…`、`bd98fd33d842…`，仍为改前值，未被改动 |
| 是否被删除 | ❌ 未删除（本批只读） |
| 是否被 git 追踪 / 暂存 | ❌ 均 0 命中 |

### 5. Git 状态 ✅ 全部未变

| 检查项 | 实测 |
|---|---|
| HEAD | `94030f9a542a79925134f8581b3639cf365a9bef`（未变） |
| 分支 | `feature/feedback-support-system`（未变） |
| 暂存区 | 0（未变） |
| `git diff`（已跟踪文件） | 空（deploy/docs 均未跟踪） |
| `git diff --check` | exit 0 |
| C4 报告暂存命中 | 0（含本报告在内均未暂存） |

---

## 二、问题状态更新（按要求三）

> 重要口径：**保留的 CA 配置是当前 LXI 环境的正确配置，不是未解决缺陷。**

| 编号 | 更新后状态 |
|---|---|
| **P1-1** systemd 限流段位 | **已修复，本批复核通过**（`StartLimit*` 位于 `[Unit]`，数值 120/5，服务策略未变）。 |
| **P1-2** Cookie SameSite 模板 | **已修复，本批复核通过**（模板为 `Lax` + `Secure=true`）。**注意：生产 `.env` 尚未调整**——模板改动不等于生产配置已生效，实际部署时需由用户填写真实 `api.env`。 |
| **P1-3** InstaBox CA 路径 | **当前 LXI 配置保留 CA（正确配置，非缺陷）**；普通 VPS 变体**暂缓**，留待用户决策后另建变体文件处理。本批复核确认 3 条 CA 完整保留。 |
| **P1-4** 脚本执行权限 | **尚未处理**，留待暂存阶段用 `git update-index --chmod=+x` 处理三个脚本（本批未执行）。 |
| **P2**（10 项） | **暂不处理**（本批按指令未动）。 |

---

## 三、最终结论

**PASS。** 具体含义：

- BATCH23 的两项修复（P1-1 段位、P1-2 Cookie 模板）**正确落盘、diff 范围精确、无越界**；
- 其余 6 个部署文件、全部 C4 文档、备份文件、HEAD/分支/暂存区**均未受影响**；
- 无真实密钥泄露，`git diff --check` 通过；
- **P1-3 的 CA 保留是当前 LXI 环境的正确状态，不作为未解决缺陷**；普通 VPS 变体属未来决策项。

PASS 仅针对"C3 修复后状态正确"，不代表可暂存、提交、部署或切换生产；后续动作均需单独授权。

---

## 四、禁止项遵守情况

| 禁止项 | 是否发生 |
|---|---|
| 修改任何文件 | ❌ 未发生（仅新增本报告，属 C4） |
| `chmod` / `git update-index` / `git add` | ❌ 未发生 |
| 执行部署 / 备份 / 恢复 / 迁移 / smoke-test | ❌ 未发生 |
| 访问 LXI / Cloudflare / DNS / 生产 API | ❌ 未发生 |
| 修改真实 `.env` | ❌ 未发生 |
| `commit` / `push` / `merge` | ❌ 未发生 |
| 处理 P2 问题 | ❌ 未发生 |

---

## 五、下一步（待授权）

1. **关于 P1-3**：用户决定普通 VPS 变体方案（另建变体 / 注释标明 / 保持现状）。
2. **C3 暂存阶段**（需单独授权）：8 个明确路径 `git add`，对 3 个脚本 `--chmod=+x`，校验 `git ls-files -s` 为 100755，`docs/` 零命中，不提交。
3. 之后才是 commit / push / 合并 master / 部署（各自需单独授权）。

已停止，等待下一步授权。
