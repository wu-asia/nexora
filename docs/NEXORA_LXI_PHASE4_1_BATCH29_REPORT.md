# NEXORA LXI 迁移 Phase 4.1 — BATCH29 报告

## C3 暂存区独立只读审查

- **批次**：BATCH29
- **日期**：2026-12-13 12:33 GMT+8
- **性质**：**严格独立只读审查** — 直接读取 Git 暂存区 blob，未修改任何文件、未执行任何脚本、未联网、未 git 写
- **最终结论**：**PASS** — 8 个暂存 blob 与历史审查版本逐一一致，四项安全修复在暂存内容中成立，无 P0/P1 残留缺陷，可授权 C3 本地提交

---

## 〇、基线与前置核对

| 项 | 预期 | 实测 | 结果 |
|---|---|---|---|
| 分支 | `feature/feedback-support-system` | 同 | ✅ |
| HEAD | `94030f9a542a79925134f8581b3639cf365a9bef` | 同 | ✅ |
| 暂存区文件数 | 8 | 8 | ✅ |
| 索引 tree | `72b337f562fef67adb4479f8657d550cc5f6d3d0` | 同 | ✅ |
| 未暂存源码差异 | 无 | `git diff --name-only` = 0 | ✅ |
| `git diff --cached --check` | exit 0 | exit 0 | ✅ |
| BATCH28 报告 | 存在 | 已读取（129 行） | ✅ |

已读取的历史报告：BATCH22（261 行）、BATCH25（158 行）、BATCH27（172 行）、BATCH28（129 行）。

**审查方法**：全部 8 个文件通过 `git show :deploy/<file>` **直接从暂存区读取 blob**，不依赖工作区文件；结论基于暂存内容，而非历史报告复述。

---

## 一、暂存路径与 Git mode（任务 3、4）

| # | 路径 | 类型 | 期望 mode | 实测 mode | 索引 blob SHA | 暂存内容 SHA256 |
|---:|---|---|---|---|---|---|
| 1 | `deploy/README.md` | A | `100644` | `100644` ✅ | `6fc7d2cf…` | `5bb1f3e1…` |
| 2 | `deploy/backup.py` | A | **`100755`** | **`100755`** ✅ | `fddec606…` | `50f1cc1a…` |
| 3 | `deploy/env.production.example` | A | `100644` | `100644` ✅ | `ea2fa645…` | `637f1c08…` |
| 4 | `deploy/nexora-api.service` | A | `100644` | `100644` ✅ | `97284f76…` | `4e56b9c7…` |
| 5 | `deploy/nexora-backup.service` | A | `100644` | `100644` ✅ | `cfbc4eb8…` | `718b2e12…` |
| 6 | `deploy/nexora-backup.timer` | A | `100644` | `100644` ✅ | `38542cd2…` | `27ff9b72…` |
| 7 | `deploy/restore.sh` | A | **`100755`** | **`100755`** ✅ | `4b99dd0b…` | `38488c89…` |
| 8 | `deploy/smoke-test.sh` | A | **`100755`** | **`100755`** ✅ | `dc45d293…` | `edbe10d2…` |

- 暂存路径**恰好 8**，全部为 `A`（新增）；`deploy/` 外命中 **0**，`docs/` 命中 **0**。
- mode：**3×`100755`**（backup.py / restore.sh / smoke-test.sh）+ **5×`100644`**，与授权清单逐一致。
- 每个 blob 的 SHA256 与 BATCH28 记录逐一相同（如 `smoke-test.sh` = `edbe10d2…`），证明暂存内容未被后续改动。
- 暂存 diff stat：**8 files changed, 546 insertions(+), 0 deletions(-)**。
  - 行数差异说明：`env.production.example` 现为 55 行（BATCH22 初审计为 54 行），系 BATCH23 Cookie 模板修复时注释扩展 +1 行所致，blob SHA `637f1c08…` 与 BATCH23/24/28 记录一致，非意外改动。

---

## 二、smoke-test.sh 四项安全修复（任务 5，基于暂存 blob 153 行）

### 2.1 空 `TEST_EMAIL` → SKIP 可达，且不会调用发信接口 —— ✅ 成立

| 证据 | 暂存 blob 行号与内容 |
|---|---|
| 默认空值 | `:23` `TEST_EMAIL="${TEST_EMAIL:-}"` |
| 负向用例独立化 | `:78-79` 请求体写死 `email:"smoke-negative@example.com"`，**不含 `$TEST_EMAIL`** |
| 负向判定 | `:80-82` `resp_body "$NEG" | grep -q 'email_verification_required' \|\| http_fail …` |
| SKIP 出口 | `:86-89` `if [ -z "$TEST_EMAIL" ]` → SKIP → `exit 0` |
| 发信唯一入口 | `:108` `/api/auth/email/send-code`，位于 `:93-106` 全部门禁**之后** |

空邮箱时 `:88` 已 `exit 0`，`:108` 不可达。后端交叉证据：`contact.js:87` 的 `email_verification_required` 拒绝先于 `:109` 的 `INSERT INTO contact_messages`；`contact.js` 路由 **0 处** `sendMail/resend/mailer` 调用。即负向用例**既不写库也不发信**。占位邮箱 `smoke-negative@example.com` 全脚本仅出现于 `:79`（负向请求体），未被用作真实验证码发送目标。

### 2.2 非空 `TEST_EMAIL` 必须 TTY 精确 `yes` —— ✅ 成立

| 证据 | 内容 |
|---|---|
| `:93-96` | `[ ! -t 0 ]` → ABORT + `exit 2`，在任何 API 调用之前 |
| `:97-98` | 回显目标邮箱（地址本身，非凭据）；`CONFIRM=""` 先清空 |
| `:99-102` | `IFS= read -r CONFIRM`，EOF/失败 → ABORT + `exit 2` |
| `:103-106` | 仅 `yes` 放行；其他输入（含 `yes `、`YES`、`y`）→ SKIP + `exit 0` |

脚本**未读取** `CONFIRM`/`ASSUME_YES`/`CI` 等环境变量作为确认（`:98` 先置空），环境变量无法绕过。

### 2.3 非交互、取消、EOF 均在发信前安全退出 —— ✅ 成立

- 非交互 `:93-96` exit 2；取消 `:103-106` exit 0；确认 EOF `:99-102` exit 2；验证码失败 `:115-118` exit 1；验证码格式 `:120` exit 1。
- 所有 `exit` 位于 `:108` 发信之前；不存在"未取得验证码仍继续"路径。
- `fail()`（`:27`，`echo >&2; exit 1`）在函数中调用时退出整个脚本，不会仅退出函数后继续。

### 2.4 不输出完整响应体 / Token / 验证码 —— ✅ 成立

| 检查 | 结果 |
|---|---|
| `PROOF_JSON` 字符串 | **0 命中**（已彻底移除） |
| 响应体回显 | `:56` 仅 `/health`（字段 `ok/db/schema/schemaVersion`）；`:65`/`:80`/`:109`/`:124` 仅作 grep/字段提取；无 `echo "$NEG"/"$SEND_RAW"/"$PROOF_RAW"/"$POST"` |
| 失败输出 | `http_fail`（`:45-51`）只打印 `HTTP <code>, error=<error_type>`；`:70`/`:117`/`:120` 为无响应体简短 fail |
| 成功输出 | `:126` 明确标注"已取得 emailProofToken（值不输出）"；`:137` 不回显写入响应 |
| 验证码 | `:115` `IFS= read -r -s CODE` 静默；`:120` `[[ "$CODE" =~ ^[0-9]{6}$ ]]` 严格 6 位数字 |
| 落盘 | 脚本内无 `>` 写文件、无 `tee`、无临时日志路径 |

---

## 三、systemd 单元、备份/恢复与环境变量模板（任务 6）

### 3.1 nexora-api.service（暂存 blob 58 行）—— ✅

- `StartLimitIntervalSec=120`（`:16`）、`StartLimitBurst=5`（`:17`）位于 **`[Unit]`** 段（`:10` 起）；`[Service]` 段（`:19` 起）**0 命中** → BATCH22 P1-1 已正确修复。
- `Restart=always`（`:40`）、`ExecStart=/usr/local/bin/node src/index.js`（`:37`）、`WorkingDirectory=/data/nexora/app/backend`（`:21`）、`EnvironmentFile=/data/nexora/secrets/api.env`（`:25`）均保持原值。
- **3 条 LXI CA 配置完整保留**（`:33-35`：`NODE_EXTRA_CA_CERTS` / `SSL_CERT_FILE` / `CURL_CA_BUNDLE`），残留计数 3，与 BATCH23/24 一致 → 当前 LXI 环境正确配置，非缺陷。
- `Environment=NODE_TLS_REJECT_UNAUTHORIZED=`（`:30`）显式清空，符合硬约束；无 `NODE_TLS_REJECT_UNAUTHORIZED=0`。
- 无 self-ping / keepalive / cron / 活动租约；不引用 `ka-http.service`。

### 3.2 backup.py（暂存 blob 116 行）—— ✅

- 只读源连接 `mode=ro` + `Connection.backup()` 在线一致性快照（`:93-99`），正确处理 WAL，不 `cp` 生产库。
- 先写 `.tmp` → `validate()`（integrity + user_version=4，`:35-47`）→ `tmp.replace()` 原子改名（`:102`）；失败删 tmp（`:107-108`）。
- `prune()`（`:50-78`）仅删 `BACKUP_DIR` 内 `data-*.db` 旧副本，删前再次 `validate`；无 `rm -rf`。
- 日志只输出文件名/大小/校验结果/版本（`:104`），不输出任何行数据。

### 3.3 restore.sh（暂存 blob 73 行）—— ✅

- 强制顺序：`systemctl stop`（`:25`）→ 保全当前库含 `-wal`/`-shm`（`:31-35`）→ 校验备份（`:39-49`）→ 临时副本 `db:check`（`:52-56`）→ 原子替换（`:59-60`）→ 启服探活（`:64-72`）。
- **绝不覆盖未备份的现有库**；无 `rm -rf`；`db:check` 脚本实际存在（`node scripts/db-init.js --check`，`db-init.js` 可执行）。
- 已知 C 类残留（BATCH22 P1 已列、破坏性小）：步骤 2 备走但未从原位置清除 `-wal`/`-shm`，异常退出残留时可能污染新库 —— 属部署演练验证项，不阻塞提交。

### 3.4 备份 service / timer —— ✅

- `nexora-backup.service`：`Type=oneshot`、`EnvironmentFile` 注入、`ExecStart=/usr/bin/python3 …/backup.py`；`Wants=nexora-api.service`（BATCH22 P2-9，已知，符合"备份需 DB 可读"的设计意图）。
- `nexora-backup.timer`：`OnCalendar=*-*-* 03:17:00 UTC`、`Persistent=true`、`RandomizedDelaySec=300`；注释明确"不构成活动租约、不得用作保活" → 符合红线。

### 3.5 env.production.example（暂存 blob 55 行）—— ✅

- `ADMIN_COOKIE_SAMESITE=Lax`（`:38`）、`ADMIN_COOKIE_SECURE=true`（`:37`），注释（`:35-36`）与同源代理方案 B 一致 → BATCH22 P1-2 已正确修复。
- 占位符/空值：`IP_SALT=<32-byte-hex-1>`、`FORM_SECRET=<32-byte-hex-2>`、`ADMIN_TOKEN=`、`RESEND_API_KEY=`；≥32 位连续字母数字 **0 命中**，私钥 / Bearer **0 命中** → 无真实密钥。
- 含业务标识（owner 邮箱、FROM 邮箱、dpdns/pages.dev 域名）—— 公开信息非密钥，U1/U7 待面板核实（已知 P2）。
- 本批**未读取、未修改**生产 `.env`。

### 3.6 README.md（暂存 blob 51 行）—— ✅

合规红线完整声明（不碰 ka-http.service / 不保活 / 不买付费 / 不改 DNS / 不生产切换 / 不提交推送合并），应用顺序清晰。无凭据。

---

## 四、暂存区敏感信息与文件类型检查（任务 7）

| 检查 | 结果 |
|---|---|
| 暂存路径含 `.env` / `.db` / `.sqlite` / `.pre` / `node_modules` | **0 命中** |
| 暂存 blob 含私钥 / Bearer / AKIA / sk- / ≥32 位连续串 | **0 命中** |
| 暂存 blob 含 `NODE_TLS_REJECT_UNAUTHORIZED=0` | **0 命中**（仅 `=` 清空写法） |
| 暂存 blob 含 `rm -rf` / `curl | sh` | **0 命中** |
| 备份文件（`/tmp/nexora-batch2[3-9]-*.pre`） | 全部在**仓库外**；仓库内 `.pre` / `batch2x` 文件 **0 命中**；未追踪、未暂存 |
| `docs/` C4 报告 | 未跟踪仍 39 个，暂存 **0**；本报告未入暂存 |

---

## 五、历史报告对照与问题状态更新

| 编号 | 问题 | 状态（本批复核） |
|---|---|---|
| P1-1 | systemd 限流段位 | ✅ 已修复（StartLimit 在 `[Unit]`） |
| P1-2 | Cookie SameSite 模板 | ✅ 已修复（Lax）；生产 `.env` 尚未调整（模板 ≠ 生产生效，属部署期） |
| P1-3 | InstaBox CA 路径 | ✅ 当前 LXI 保留 CA 为**正确配置，非缺陷**；普通 VPS 变体暂缓待决策 |
| P1-4 | 执行位入库 | ✅ 已解决（3×`100755` + 5×`100644`） |
| P0 | 任何阻断项 | ✅ **0 项** |
| P2 / INFO | 残留 | 见 §六，均不阻塞提交 |

**BATCH27 测试覆盖核对**：BATCH27 九场景模拟（S1–S9）与当前暂存脚本逻辑逐条一致；其指出的覆盖缺口（JSON 提取失败、curl 错误/空响应、`error` 字段敏感值、`TEST_EMAIL` 特殊字符、pty 自动化）均属防御纵深与部署期事项，已在 §六列出，不影响本次暂存内容正确性。

---

## 六、尚存风险与最小修复建议（均不阻塞 C3 提交）

| 级别 | 风险 | 位置 | 最小修复建议 |
|---|---|---|---|
| P2-1 | `http_fail` 直接打印后端 `error` 字段，未白名单/截断 | `smoke-test.sh:48-50` | 白名单 `^[a-z_]{1,40}$`，否则 `unknown` 并截断 |
| P2-2 | `TEST_EMAIL` 未转义直接插值进 JSON | `:108/:123/:134` | 用 `python3 json.dumps` 生成字符串字面量 |
| P2-3 | `/health`、`send-code` 只验 body 未显式断言 2xx | `:55-60/:109-110` | 加 `-w '\n%{http_code}'` 断言 200 |
| P2-4 | `API_BASE` 未强制 HTTPS | `:22` | 增加 `case "$API_BASE" in https://*) ;; *) fail …;; esac` |
| INFO-1 | restore.sh 未清除原 `-wal`/`-shm` | `restore.sh:31-35/59-60` | 恢复演练时验证；替换前删除原侧文件 |
| INFO-2 | DB_PATH 口径不一致（代码默认相对路径 vs 部署绝对路径） | `env.example:15` vs `config/index.js:89` | 生产靠 EnvironmentFile 注入，手工 restore 时 source env |
| INFO-3 | `schemaVersion:4` / `user_version=4` 断言散落三处 | backup/restore/smoke | schema 升级时集中常量 |

以上均为 BATCH22/25/27 已知项的延续，本批无新增缺陷。

---

## 七、禁止项与状态终值

**禁止项遵守**：未修改任何文件（仅新增本报告，属 C4）、未执行任何部署/备份/恢复/smoke-test 脚本、未 git add/commit/push/merge、未 chmod/update-index、未访问 LXI/Cloudflare/DNS/Resend、未读取或修改生产 `.env` 与数据库、未发信。

| 项 | 终值 |
|---|---|
| HEAD | `94030f9a542a79925134f8581b3639cf365a9bef`（未变） |
| 分支 | `feature/feedback-support-system`（未变） |
| 暂存区 | 8（`deploy/*`，均在暂存区，未提交） |
| 索引 tree | `72b337f562fef67adb4479f8657d550cc5f6d3d0`（未变） |
| `git diff --cached --check` | exit 0 |
| 工作区已跟踪差异 | 0 |
| `git status --short` | 8×`A deploy/*` + `?? docs/` |

---

## 八、结论与下一步

**独立只读审查结论：PASS。**

C3 暂存区的 8 个文件通过 `git show :<path>` 直接读取 blob 独立审查，内容与 BATCH22/25/27/28 审查版本逐一一致；smoke-test.sh 四项安全修复（SKIP 可达、发信受 TTY 精确 yes 管控、凭据不回显、验证码静默且严格校验）在暂存内容中全部成立；systemd 单元、备份/恢复闭环、环境变量模板均正确；无真实密钥、无生产 `.env`/数据库/备份文件混入；P0 = 0、P1 残留 = 0（P1-1~4 均已闭环），剩余 P2/INFO 均为防御纵深与部署期事项。

**可授权 C3 本地提交。** 提交仅限当前 8 个暂存文件，不含 `docs/`、不含 push / merge / 部署。生产部署、CF 生产切换、U1/U3/U7 面板核实、P2 修复仍需各自单独授权。

已停止，等待提交授权。
