# NEXORA LXI 迁移 Phase 4.1 — BATCH27 报告

## BATCH26 修改后 smoke-test.sh 独立只读复核

- **批次**：BATCH27
- **日期**：2026-12-13 12:25 GMT+8
- **性质**：**严格独立只读复核** — 未修改、未执行仓库脚本、未联网、未发信
- **最终结论**：**PASS** — 四项修复均成立，`set -euo pipefail` 下无阻断性缺陷；附带 4 项 P2 / 3 项 INFO 残留建议，均不阻塞 C3 暂存

---

## 〇、基线与前置核对

| 项 | 预期 | 实测 | 结果 |
|---|---|---|---|
| 分支 | `feature/feedback-support-system` | 同 | ✅ |
| HEAD | `94030f9a542a79925134f8581b3639cf365a9bef` | 同 | ✅ |
| 暂存区 | 0 | 0 | ✅ |
| 未暂存源码差异 | 无 | 空 | ✅ |
| `deploy/` 未跟踪 | 8 | 8 | ✅ |
| `smoke-test.sh` SHA256 | `edbe10d2…` | **`edbe10d24f3674d208723fff102c616db81dee8cb48c15babd355f1d43535889`** | ✅ |
| BATCH25 / BATCH26 报告 | 存在 | 均已读取（158 / 152 行） | ✅ |
| `bash -n` | — | exit 0 | ✅ |

`git status --short` 仅 `?? deploy/`、`?? docs/`。本批复核基于**当前文件全文（153 行）**与 BATCH25/BATCH26 报告，未复用上一批结论。

---

## 一、四项修复的独立代码证据

### 1.1 空 `TEST_EMAIL` → SKIP 可达，且不会调用发信接口 —— ✅ 成立

| 证据 | 行号与内容 |
|---|---|
| 默认空值 | `:23` `TEST_EMAIL="${TEST_EMAIL:-}"` |
| 负向用例独立化 | `:78-79` 请求体写死 `email:"smoke-negative@example.com"`，**不再出现 `$TEST_EMAIL`** |
| 负向判定 | `:80-82` `resp_body "$NEG" | grep -q 'email_verification_required' \|\| http_fail …`，成功后 `pass` |
| SKIP 出口 | `:86-89` `if [ -z "$TEST_EMAIL" ]` → 输出 `SKIP` → `exit 0` |
| 发信唯一入口 | `:108` `POST /api/auth/email/send-code`，位于 `:93-106` 全部门禁**之后** |

静态事实：空邮箱时 `:108` 不可达（`:88` 已 exit），因此**不会调用真实发信接口**。BATCH25 的不可达根因（空 email → `validate.js:64` `Email is required.` → `validation_failed`）已被移除：占位邮箱可通过 `validate.js` 校验，缺 proof 时由 `contact.js:87` 返回 `email_verification_required`，且该返回位于 `contact.js:109` 的 `INSERT INTO contact_messages` **之前**（只读核对：`contact.js:35` 路由、`:87` 拒绝、`:109` 写库）；`contact.js` 与 `controllers/contact.js` 中 **0 处** `sendMail/resend/mailer` 调用。即负向用例**既不写库也不发信**。

### 1.2 非空 `TEST_EMAIL` 必须 TTY 精确 `yes` —— ✅ 成立

| 证据 | 内容 |
|---|---|
| `:93-96` | `[ ! -t 0 ]` → `ABORT` + `exit 2`，发生在任何 API 调用之前 |
| `:97` | 提示中回显 `$TEST_EMAIL`（地址本身，非凭据） |
| `:98-102` | `CONFIRM=""` 后 `IFS= read -r CONFIRM`，EOF/读取失败 → `ABORT` + `exit 2` |
| `:103-106` | 仅 `yes` 放行；含 `yes `、`YES`、`y` 等一律 `SKIP` + `exit 0` |

脚本**未读取** `CONFIRM`/`ASSUME_YES`/`CI` 等环境变量作为确认（`:98` 先置空），环境变量无法绕过。

### 1.3 非交互、取消、EOF 均在发信前安全退出 —— ✅ 成立

- 非交互：`:93-96` → exit 2；取消：`:103-106` → exit 0；确认 EOF：`:99-102` → exit 2；验证码读取失败：`:115-118` → exit 1。
- 四条路径的 `exit` 全部位于 `:108` 发信之前；不存在"未取得验证码仍继续"的路径。
- `fail()` 定义在 `:27`（`echo >&2; exit 1`），在函数中调用时 **退出整个脚本**，不会仅退出函数后继续。

### 1.4 不输出完整 `$PROOF_JSON` / Token / 验证码 —— ✅ 成立

| 检查 | 结果 |
|---|---|
| `PROOF_JSON` 字符串 | **0 命中**（已彻底移除） |
| 响应体回显 | `:56` 仅回显 `/health`（后端字段仅 `ok/db/schema/schemaVersion`）；`:65`、`:80`、`:109`、`:124` 仅作 grep/字段提取；无 `echo "$NEG"/"$SEND_RAW"/"$PROOF_RAW"/"$POST"` |
| 失败输出 | `:45-51` `http_fail` 只打印 `HTTP <code>, error=<error_type>`；`:70`、`:117`、`:120` 均为无响应体的简短 fail |
| 成功输出 | `:126` 明确标注"已取得 emailProofToken（值不输出）"；`:137` 不回显写入响应 |
| 验证码 | `:115` `IFS= read -r -s CODE`（静默）；`:120` `[[ "$CODE" =~ ^[0-9]{6}$ ]]` 严格 6 位数字 |
| 落盘 | 脚本内无 `>` 写文件、无 `tee`、无临时日志路径 |

BATCH25 指出的 `:72`、`:64`（旧编号）回显 `PROOF_JSON`/`SEND` 已分别被 `:125`、`:109` 的脱敏调用取代。

---

## 二、`set -euo pipefail` 行为复核（任务三）

| 构造 | 行号 | 判断 |
|---|---|---|
| `set -euo pipefail` | `:20` | 全局严格模式 |
| `API_BASE="${API_BASE:?…}"` | `:22` | 未设置立即终止，无默认值 |
| `json_field()` | `:35-42` | `python3 … 2>/dev/null <<<"$1" \|\| true` → 解析失败返回空串且函数返回码 0，不会误触 `set -e`；异常与原始响应体均不打印 |
| `http_fail()` | `:45-51` | `local` 参数齐全（所有调用均传 2 参），`fail` 内 `exit 1` 终止全脚本 |
| `read` ×2 | `:99`、`:115` | 均有 `\|\| { … exit; }` 兜底；EOF 返回非 0 不会静默跳过 |
| `resp_body \| grep -q … \|\| …` | `:80-81`、`:109` | `pipefail` 下任一段失败都进入统一失败函数 |
| 命令替换赋值 | `:55`、`:64`、`:68`、`:78`、`:108`、`:122`、`:129`、`:133` | curl 非零退出会导致赋值失败 → `set -e` 立即终止（fail-closed，curl 自身 stderr 只含 URL/错误号，不含凭据） |
| `exit` vs `return` | `:27`、`:51`、`:88`、`:95`、`:101`、`:105`、`:117`、`:120`、`:125`、`:131`、`:136` | 全部通过 `fail`/直接 `exit` 终止脚本；无仅退出函数导致继续的风险 |

**本地微测试（纯 Bash，无网络、未执行仓库脚本）**：
- 长响应体（20 万字符）`printf … | grep -q` 在 `pipefail` 下命中分支仍正确进入，`exit 0`；模拟 `resp_body | grep -q` 的两层管道同样正确命中 → 未发现 SIGPIPE 误判。
- here-string `grep -q … <<<"$s"` 行为正常。
- 结论：`pipefail` 未引入"成功被判失败"或"失败被判成功"的阻断性问题。

---

## 三、占位邮箱使用位置审查（任务四）

- 全仓 `smoke-negative@example.com` 共 3 处：脚本 `:79`（唯一运行时使用）、BATCH26 报告、当日记忆日志。
- 脚本中 `TEST_EMAIL` 的运行时使用点为 `:97,108,123,134`，**全部在步骤 4**（`:85` 之后）。
- 唯一发信调用 `:108` 使用 `$TEST_EMAIL`；占位邮箱只出现在 `:79` 的 `/api/contact` 负向请求，且**不带 `emailProofToken`**。
- 因此占位邮箱**不会成为收信目标**；后端对该请求在写库前返回 400（见 §1.1）。

---

## 四、BATCH26 九场景模拟与本脚本的一致性 / 覆盖缺口

逐条对照 BATCH26 报告 §3.2 的 S1–S9 与当前 `:1-153`：输入条件、预期退出码、关键输出、send-code 调用与否**均与当前代码路径一致**，未发现报告描述与代码不符。本报告未重跑这些场景（严格只读约束），结论基于静态逐行比对。

**测试覆盖不到的情况（建议后续隔离模拟补充，本批未执行）**：

| # | 未覆盖场景 | 代码预期 | 风险等级 |
|---:|---|---|---|
| 1 | 确认成功（TTY 输入 `yes`）**之后**验证码读取 EOF | `:115-118` → `FAIL 读取验证码失败` exit 1，不调 verify-code；BATCH26 的 S8 实测的是**确认读取 EOF**，非验证码 EOF | INFO |
| 2 | JSON 提取失败 / 响应非 JSON（如 `contact/token` 返回 HTML） | `:69-70` → `cannot obtain formToken（响应体不回显）` exit 1；`json_field` 静默 | INFO |
| 3 | curl 网络错误、非 2xx、空响应 | curl 非零 → `set -e` 直接退出；空响应 → `grep`/字段校验失败；不发信风险为 0，但错误信息为 curl 原始 stderr | INFO |
| 4 | `error` 字段本身被服务端填入长串/敏感值 | `:48` 取 `error` 后 `:50` 直接打印，仅做非空兜底，**未做白名单或截断** | **P2** |
| 5 | `TEST_EMAIL` 含引号/换行等 JSON 特殊字符 | `:108/:123/:134` 直接字符串插值进 JSON，可能生成非法请求体；无越权/改收件人风险 | **P2** |
| 6 | 仅靠 pty 包装喂入 `yes` 自动化确认 | 脚本无法区分真人与 pty，`-t 0` 只保证是终端 | INFO |

---

## 五、其他 7 个 deploy 文件与备份核对

| 文件 | SHA256（前 8 位） | 与 BATCH22/23/25 记录 |
|---|---|---|
| `README.md` | `5bb1f3e1` | 一致 |
| `backup.py` | `50f1cc1a` | 一致 |
| `env.production.example` | `637f1c08` | 一致（BATCH23 改后值） |
| `nexora-api.service` | `4e56b9c7` | 一致（BATCH23 改后值） |
| `nexora-backup.service` | `718b2e12` | 一致 |
| `nexora-backup.timer` | `27ff9b72` | 一致 |
| `restore.sh` | `38488c89` | 一致 |

备份 `/tmp/nexora-batch26-smoke-test.sh.pre` 位于**仓库外**，哈希仍为改前值 `7039b93cd5759e71efa78f5740dc5ac8ff6a555f671d2ce3c695305173c586e0`，未被追踪/暂存/删除；仓库内无 `.pre` 文件。

---

## 六、尚存风险与最小修复建议（均不阻塞暂存）

| 级别 | 风险 | 触发条件 | 最小修复建议 |
|---|---|---|---|
| **P2-1** | `http_fail` 直接打印后端 `error` 字段（`:48-50`），若服务端被篡改可能在 stderr 输出敏感串 | 恶意/异常后端返回含敏感值的 `error` | 用白名单校验 `error`：仅允许 `^[a-z_]{1,40}$`，否则替换为 `unknown`，并截断长度 |
| **P2-2** | `TEST_EMAIL` 未转义直接插值进 JSON（`:108/:123/:134`） | 邮箱含 `"`/`\` /换行 | 用 `python3 -c 'import json,sys;print(json.dumps(sys.argv[1]))'` 生成字符串字面量 |
| **P2-3** | `/health`、`send-code` 只校验 body 不含显式 2xx 断言（`:55-60`、`:109-110`） | 非 2xx 但 body 含 `"ok":true` | 两者也加 `-w '\n%{http_code}'`，断言 `200` |
| **P2-4** | BATCH25 P2「`API_BASE` 未强制 HTTPS」仍在（`:22`） | 误配 `http://` 明文传输 | 增加 `case "$API_BASE" in https://*) ;; *) fail …;; esac` |
| INFO-1 | TTY 确认可被 pty 包装自动化（非环境变量绕过） | 人为构造 pty 喂 `yes` | 若要更强保证，要求输入邮箱地址或一次性随机串 |
| INFO-2 | curl 超时发生在服务端已发信之后时，脚本无法区分"未发/已发" | 网络抖动 | 运维侧以 Resend 日志/验证码记录为准 |
| INFO-3 | 负向用例与版本断言 `schemaVersion:4`（`:59`）为硬编码 | schema 升级到 5 | 与 backup/restore 同步集中常量（BATCH25 P2-9） |

---

## 七、Git 状态与终值

| 项 | 值 |
|---|---|
| HEAD | `94030f9a542a79925134f8581b3639cf365a9bef`（未变） |
| 分支 | `feature/feedback-support-system`（未变） |
| 暂存区 | **0**；本报告与 `deploy/`、`docs/` 均未暂存 |
| 已跟踪文件差异 | `git diff --name-only` = 0 |
| `git status --short` | `?? deploy/`、`?? docs/` |
| `deploy/smoke-test.sh` SHA256 | `edbe10d24f3674d208723fff102c616db81dee8cb48c15babd355f1d43535889`（未变） |

**禁止项遵守**：未修改任何文件（仅新增本报告）、未执行仓库脚本、未联网/调用 API、未发信、未执行 backup/restore/部署、未 git add/commit/push、未 chmod/update-index、未读取生产 `.env`。

---

## 八、结论与下一步

**独立复核结论：PASS**。BATCH26 的四项修复在当前脚本中均可由代码证据支撑，SKIP 可达、发信受控、凭据不回显、验证码静默且严格校验；`set -euo pipefail` 未发现阻断性缺陷。残留 P2/INFO 为防御纵深与部署期事项，可在后续批次或部署文档中处理。

下一步（需单独授权）：C3 暂存阶段——8 个明确路径 `git add`（禁 `.`/`-A`）→ 三脚本 `git update-index --chmod=+x` → `git ls-files -s` 校验 100755 → `docs/` 零命中，**不提交**。

已停止，等待审核与下一步授权。
