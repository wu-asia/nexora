# NEXORA LXI 迁移 Phase 4.1 — BATCH25 报告

## C3 暂存前安全检查

- **批次**：BATCH25
- **日期**：2026-12-13 11:51 GMT+8
- **性质**：**严格只读** — 未修改、未暂存、未提交、未执行任何脚本、未访问外部服务
- **最终结论**：**CONDITIONAL** — C3 具备暂存的技术条件，但须满足两项暂存期约束（见 §六）

---

## 〇、当前状态基线（任务一）

| 项 | 预期 | 实测 | 结果 |
|---|---|---|---|
| 分支 | `feature/feedback-support-system` | `feature/feedback-support-system` | ✅ |
| HEAD | `94030f9a542a79925134f8581b3639cf365a9bef` | `94030f9a542a79925134f8581b3639cf365a9bef` | ✅ |
| 暂存区 | — | 0 | ✅ |
| 未暂存源码差异 | 无 | 空 | ✅ |
| `deploy/` 未跟踪 | 8 | 8（逐一列出） | ✅ |
| BATCH23 两文件已过 BATCH24 复核 | 是 | 哈希与 BATCH24 记录一致 | ✅ |
| BATCH24 报告存在 | 是 | `docs/NEXORA_LXI_PHASE4_1_BATCH24_REPORT.md`（7302 B） | ✅ |

`git status --short`：`?? deploy/`、`?? docs/`，无其他状态。

---

## 一、smoke-test.sh 重点审查（任务二）

### 1.1 是否可能意外触发真实 Resend 邮件 —— ⚠️ 有条件触发，缺二次确认

| 项 | 结论 |
|---|---|
| 真实发信入口 | 第 63 行 `POST /api/auth/email/send-code`，会消耗一次 Resend 配额并产生真实邮件 + 数据库写入 |
| 触发条件 | `TEST_EMAIL` 非空（第 58 行 `if [ -z "$TEST_EMAIL" ]` 判断为假时继续） |
| 默认行为 | 第 20 行 `TEST_EMAIL="${TEST_EMAIL:-}"` → **默认空，默认不发信**（安全默认值）✅ |
| 二次确认 | ❌ **无交互确认**：一旦设置 `TEST_EMAIL`，脚本直接发信，仅在发信**之后**第 67–68 行才 `read` 验证码 |
| 残留风险 | 若操作者 shell 中已 `export TEST_EMAIL`（如上一次测试后忘记 unset），再次运行会真实发信，无任何拦截 |

**最小修复建议**：第 62 行后、发信前加显式确认，例如
`read -r -p "将真实发信至 $TEST_EMAIL，确认? [y/N] " c; [ "$c" = y ] || exit 0`。
**分类**：可通过文档限制使用（禁止未授权时设置 `TEST_EMAIL`；用完即 `unset`），或后续部署阶段加确认。

### 1.2 是否输出 Token / 验证码 / Cookie / 凭据 —— ⚠️ 异常分支存在回显

| 行号 | 输出内容 | 敏感性与触发 |
|---|---|---|
| 30 | `echo "$HEALTH"` | `/health` 响应，后端不输出 env/DB 路径，无敏感 ✅ |
| 51 | `echo "$NEG"` | 步骤 3 负向响应（缺 proof → 400），不含 token ✅ |
| **72** | `fail "verify-code did not return emailProofToken: $PROOF_JSON"` | **异常时回显 verify-code 完整响应体**，可能含 `emailProofToken` 或其他字段 ⚠️ |
| **64** | `fail "send-code failed: $SEND"` | 异常时回显 send-code 响应体，通常无敏感但含服务内部信息 ⚠️（低） |
| 80 | `echo "$POST"` | 步骤 4 写入响应（201），后端不回显 token ✅ |
| 67–68 | `read -r CODE`（非 `-s`） | 验证码在终端**明文回显**（用户手动输入，非脚本主动输出敏感值）⚠️（低） |

**正面的点**：`FORM_TOKEN`（第 43/76 行）与 `PROOF`（第 71 行）提取后**仅作请求体使用，未 echo**；脚本不涉及管理员登录，不产生/输出 Cookie。

**最小修复建议**：第 72/64 行 `fail` 只打印 HTTP 状态码而非完整响应体；第 68 行改 `read -r -s` 隐藏验证码。
**分类**：可通过文档限制使用（终端输出不得留存/截屏）或后续部署阶段脱敏，不阻塞暂存。

### 1.3 SKIP 分支可达性 —— ❌ 确认不可达（BATCH22 P2-1 复核成立）

**触发链**（`TEST_EMAIL` 为空时）：
1. 第 48–54 行步骤 3 先执行，`POST /api/contact` 携带 `email=""`（第 50 行）；
2. 后端 `contact.js` 校验顺序为 honeypot → formToken → 字段校验（`validateContact`）→ proof；`validate.js:60` 对空 email 返回 `"Email is required."`，响应为 `error: "validation_failed"`；
3. 第 52 行 `grep -q 'email_verification_required'` **不命中** → 第 53 行 `fail` → **`exit 1`**；
4. 因此第 58–61 行的 SKIP 分支永远走不到。

**实际影响**：不触发真实邮件（步骤 4 第 63 行永远不可达），所以**不会误发信**；但"不设置 TEST_EMAIL 做无副作用冒烟"会以 FAIL 而非 SKIP 告终，行为与注释承诺不符，易误导运维。

**最小修复建议**：将第 58–61 行的 SKIP 判断**上移到步骤 3 之前**（即第 47 行前），或步骤 3 用固定合法占位邮箱（如 `smoke@example.com`）构造负向用例。
**分类**：可通过文档明确限制（"空 TEST_EMAIL 会在步骤 3 失败，属已知行为"），或后续部署阶段修复，不阻塞暂存。

### 1.4 其他不安全默认行为 —— ✅ 基本安全

| 项 | 结论 |
|---|---|
| `set -euo pipefail`（第 17 行） | ✅ 严格模式，命令失败即停 |
| `API_BASE="${API_BASE:?...}"`（第 19 行） | ✅ 未设置即报错退出 |
| curl 参数（第 21 行） | ✅ `-sS --max-time 90`，无 `-k`/TLS 绕过，超时适配 LXI 冷启动 |
| `API_BASE` 协议校验 | ⚠️（低）未强制 HTTPS，误配 `http://` 会使请求明文；文档示例为 https |
| 定时化风险 | ✅ 注释明确禁止改造为 cron/循环，不构成保活 |

---

## 二、其他 deploy 文件 P2 问题与处理分类（任务三、四）

> 分类口径：**A=必须提交前修复**（本批未发现）；**B=可通过文档明确限制使用**；**C=留待后续部署阶段处理**。

| # | 文件:行号 | 问题 | 触发条件 | 实际影响 | 最小修复建议 | 分类 |
|---:|---|---|---|---|---|---|
| 1 | `smoke-test.sh:58-61` + `:50` | SKIP 分支不可达（详见 §1.3） | `TEST_EMAIL` 为空 | 无副作用冒烟以 FAIL 告终；**不会误发信** | SKIP 判断上移，或负向用固定合法邮箱 | **B**（文档说明已知行为） |
| 2 | `smoke-test.sh:72`、`64` | fail 分支回显响应体，异常时可能含 token（详见 §1.2） | verify-code/send-code 返回异常 | 终端/日志残留短期 token | fail 只打印 http_code | **B** |
| 3 | `smoke-test.sh:63` + `:20` | 发信无二次确认（详见 §1.1） | 环境残留 `TEST_EMAIL` | 意外真实发信，耗配额 | 发信前 `read` 确认 | **B** |
| 4 | `smoke-test.sh:68` | 验证码明文回显 | 执行到步骤 4 | 验证码显示在终端 | `read -r -s` | **B** |
| 5 | `nexora-api.service:54` | 注释仍提 `better-sqlite3` 原生模块，C1 已迁 `node:sqlite` | 仅注释 | 误导排障，不影响运行 | 更新注释文字 | **C** |
| 6 | `nexora-api.service:37` | `ExecStart=/usr/local/bin/node` 硬编码 | 迁普通 VPS 且 node 路径不同 | 服务无法启动 | 部署时按目标机路径调整 | **C** |
| 7 | `env.production.example:20,22` | `ALLOWED_ORIGINS`/`PUBLIC_ORIGIN` 用 dpdns/pages.dev 域名，待面板核实（U1/U7） | 生产 origin 与模板不符 | CSRF Origin 校验拒绝写操作 | 部署前按实际 origin 填写 | **C** |
| 8 | `env.production.example:15` vs `backend/src/config/index.js:89` | DB_PATH 口径不一致：部署用 `/data/nexora/data.db`，代码默认 `./data/nexora.db`（相对 backend） | EnvironmentFile 缺失/漏配 DB_PATH | 静默双库，备份与业务库不一致 | 统一默认值或手工执行 restore 时 source env | **C** |
| 9 | `backup.py:26`、`restore.sh:48`、`smoke-test.sh:33` | `user_version=4` 断言散落三处 | schema 升级到 5 | 备份/恢复/冒烟同时失败（fail-closed） | 集中单一常量来源 | **C** |
| 10 | `backup.py:73-78` | prune 中任一旧备份 `validate` 失败即 `sys.exit(1)` | 存在损坏旧副本 | 整次备份标记失败（新备份已落盘） | 降为告警并继续 | **C** |
| 11 | `restore.sh:31-35` + `:59-60` | 步骤 2 备份但**未清除**原位置 WAL/SHM；步骤 5 只替换主库 | 异常退出残留 `-wal`/`-shm` | 恢复后旧 WAL 可能污染新库 | 替换前删除原 `-wal`/`-shm` | **C**（恢复正确性，部署阶段演练时验证） |
| 12 | `nexora-backup.service:11` | `Wants=nexora-api.service` 会在备份时拉起 API | timer 触发备份 | 按量唤醒沙箱产生非预期启动 | 确认是否符合"备份不唤醒"意图 | **C** |
| 13 | `backend/scripts/backup.sh:20,25`（已入库旧脚本） | 依赖 VPS 缺失的 `sqlite3` CLI + `rm -f` | 误用旧脚本 | 备份失败 | 明确废弃/改名，与 backup.py 二选一 | **C** |

**A 类（提交前必须修复）= 0 项。** 上表均为 B 类（文档限制）或 C 类（部署阶段处理），无一项阻塞本地暂存。

---

## 三、三个脚本执行权限（任务二.5 / 禁止修改）

| 文件 | 磁盘权限 | Git 索引模式 | 说明 |
|---|---|---|---|
| `deploy/backup.py` | `755 -rwxr-xr-x` | 未跟踪（无索引项） | 磁盘正确 |
| `deploy/restore.sh` | `755 -rwxr-xr-x` | 未跟踪（无索引项） | 磁盘正确 |
| `deploy/smoke-test.sh` | `755 -rwxr-xr-x` | 未跟踪（无索引项） | 磁盘正确 |

- 索引中 `100755` 文件数 = **0**，`core.filemode=false`。
- **本批未执行 `chmod` / `git update-index`，权限与索引均未改动。**
- 影响与处理：暂存阶段须对这三文件用 `git update-index --chmod=+x`，并以 `git ls-files -s` 校验显示 `100755`（P1-4，留待暂存阶段，不阻塞本次暂存决策本身，但暂存时必须带上此操作）。

---

## 四、C3 是否具备安全暂存条件 —— **CONDITIONAL**

**具备暂存的技术与合规条件**：
- 无 P0/A 类问题；8 文件哈希稳定，BATCH23 修复已过 BATCH24 复核；
- 无真实密钥，无 TLS 绕过，无 rm -rf，无保活/改 DNS/碰 ka-http.service；
- smoke-test.sh **不会自动发信**（默认 `TEST_EMAIL` 为空），误发风险可通过文档与操作约束控制。

**但暂存必须满足两项约束（故为 CONDITIONAL 而非 PASS）**：
1. **执行位**：暂存时对 `backup.py`/`restore.sh`/`smoke-test.sh` 执行 `git update-index --chmod=+x`，并校验 `git ls-files -s` 为 `100755`（P1-4）。
2. **使用限制成文**：在部署/运维文档中明确 smoke-test.sh 的三条约束——(a) 仅在明确授权且设置测试邮箱时才真实发信，用完 `unset TEST_EMAIL`；(b) 空 `TEST_EMAIL` 会因步骤 3 提前 FAIL（SKIP 分支不可达）；(c) fail 回显与验证码明文属已知行为，终端输出不得留存。

满足上述两项后，C3 可进入暂存阶段；**本批不执行任何暂存操作**。

---

## 五、禁止项遵守情况

| 禁止项 | 是否发生 |
|---|---|
| 修改任何文件 | ❌ 未发生（仅新增本报告，属 C4） |
| 执行 smoke-test / backup / restore / 部署脚本 | ❌ 未发生 |
| 发送邮件 / 调用 Resend | ❌ 未发生 |
| `git add` / `commit` / `push` | ❌ 未发生 |
| `chmod` / `git update-index` | ❌ 未发生 |
| 访问 LXI / Cloudflare / DNS / 生产数据库 | ❌ 未发生 |
| 读取/输出生产 `.env` 真实凭据 | ❌ 未发生（仅读 deploy 模板，值均为占位符/空） |

---

## 六、下一步（待授权）

1. 用户确认 CONDITIONAL 的两项约束（执行位 + 使用限制成文）。
2. C3 暂存阶段（单独授权）：8 个明确路径 `git add` + 三脚本 `--chmod=+x` + `git ls-files -s` 校验 100755 + `docs/` 零命中，不提交。
3. 使用限制写入部署文档（属 C4，需单独授权，不在暂存阶段混入）。

已停止，等待下一步授权。
