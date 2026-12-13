# NEXORA LXI 迁移 Phase 4.1 — BATCH26 报告

## smoke-test.sh 安全性与逻辑修复

- **批次**：BATCH26
- **日期**：2026-12-13 12:04 GMT+8
- **性质**：**单文件修复 + 隔离模拟验证** — 仅修改 `deploy/smoke-test.sh`
- **最终结论**：**PASS** — 四项必修项全部落地，九个本地模拟分支全部符合预期；未执行仓库脚本、未发信、未联网

---

## 〇、状态基线与前置核对

| 项 | 预期 | 实测 | 结果 |
|---|---|---|---|
| 分支 | `feature/feedback-support-system` | 同 | ✅ |
| HEAD | `94030f9a542a79925134f8581b3639cf365a9bef` | 同 | ✅ |
| 暂存区 | 0 | 0 | ✅ |
| 未暂存源码差异 | 无 | 空 | ✅ |
| `deploy/` 未跟踪 | 8 | 8 | ✅ |
| BATCH25 报告 | 存在 | 存在（11516 B） | ✅ |

`git status --short` 仅有 `?? deploy/`、`?? docs/`。BATCH25 四项发现逐条对应本批四项必修。

---

## 一、修改范围与备份

| 项 | 值 |
|---|---|
| 唯一修改文件 | `deploy/smoke-test.sh` |
| 备份 | `/tmp/nexora-batch26-smoke-test.sh.pre`（仓库外；改前哈希一致） |
| 改前 SHA256 | `7039b93cd5759e71efa78f5740dc5ac8ff6a555f671d2ce3c695305173c586e0` |
| **改后 SHA256** | **`edbe10d24f3674d208723fff102c616db81dee8cb48c15babd355f1d43535889`** |
| 行数 | 98 → 153（+55，全部为安全守卫与注释） |
| 权限 | `755 -rwxr-xr-x`（未变；未执行 chmod） |

其他 7 个 deploy 文件哈希与 BATCH22/23/25 记录逐一一致；`docs/`、后端源码、测试、`.env` 均未触碰。

---

## 二、四项修复与修改前后差异

### 2.1 SKIP 分支不可达 → 已修复

- **根因**：原步骤 3 把 `email:$TEST_EMAIL` 拼进负向请求；空邮箱时后端 `validate.js:63` 先返回 `validation_failed`，`grep email_verification_required` 不命中而 `exit 1`，永远走不到原第 58 行的 SKIP。
- **修复**：负向用例改用**固定合法格式的占位邮箱** `smoke-negative@example.com`，不再依赖 `TEST_EMAIL`。已只读核对 `backend/src/utils/validate.js`：`EMAIL_RE` 通过，name/service/subject/message 均满足规则；`backend/src/routes/contact.js` 校验顺序为 honeypot → formToken → 字段 → proof，缺 proof 时在**不发信、不写库**的前提下返回 `email_verification_required`。
- **结果**：空 `TEST_EMAIL` 时步骤 1–3 正常执行并 PASS，步骤 4 明确输出 `SKIP`，退出码 0。该占位邮箱仅用于**期望被拒绝的负向用例**，不是伪造成功，也不绕过任何后端校验。

### 2.2 防止真实邮件意外发送 → 已修复

- 非空 `TEST_EMAIL` 时，发送 `send-code` **之前**新增两道守卫：
  1. `[ ! -t 0 ]` → 非交互终端直接 `ABORT`，退出码 **2**；
  2. TTY 上 `printf` 提示后 `IFS= read -r CONFIRM`，**仅接受精确字符串 `yes`**；其他输入或 EOF → `SKIP`/`ABORT` 退出，**不调用任何 API**。
- 确认变量在读取前显式置空，**不读取也不信任** `CONFIRM`/`ASSUME_YES`/`CI` 等环境变量（模拟 S9 已验证无法绕过）。
- ABORT/SKIP 路径都在 `send-code` 之前 `exit`，不存在"未取得验证码仍继续"的可能。

### 2.3 防止 Token 泄露 → 已修复

- 新增 `resp_code()` / `resp_body()` 拆分 `curl -w '\n%{http_code}'` 响应；新增 `json_field()` 只取指定字符串字段，解析异常返回空串且 **stderr 丢弃、原始响应体绝不回显**；新增 `http_fail()` 统一输出 `HTTP <code>, error=<error_type>`。
- 删除原 `echo "$SEND"`、`echo "$NEG"`、`echo "$POST"` 及 `fail "...: $PROOF_JSON"`/`fail "...: $SEND"`；`PROOF_JSON` 变量已完全消失。
- 现在所有失败路径只输出 HTTP 状态码 + 机器可读 `error` 类型；成功路径只输出"已取得 emailProofToken（值不输出）"。验证码与 proof 仅留在内存中，不写临时日志或文件。

### 2.4 验证码静默读取与格式校验 → 已修复

- `read -r CODE` → `printf` 提示 + `IFS= read -r -s CODE`（`-s` 静默，终端不回显），随后 `printf '\n'` 恢复换行。
- 读取失败 → `ABORT`/`FAIL` 退出，不调用 `verify-code`；`[[ "$CODE" =~ ^[0-9]{6}$ ]]` 校验空值与非 6 位数字，失败立即安全退出（退出码 1）。

---

## 三、验证结果

### 3.1 Shell 语法

`bash -n deploy/smoke-test.sh` → **exit 0**（修改前后各执行一次）。`git diff --check` → **exit 0**。

### 3.2 隔离模拟（九场景，全部符合预期）

模拟方式：将脚本**复制到 `/d/tmp/nexora-batch26-sim/`**后运行副本；`curl` 由本地 Bash 函数桩替代（`https://sim.invalid` + 固定响应），**零 DNS、零 TCP、零真实 API**。仓库中的 `deploy/smoke-test.sh` **从未被执行**。PTY 不可用的场景（本机 Python 无 `termios`）改为在副本中把 `[ ! -t 0 ]` 静态替换为 `false` 后由管道喂入输入；`-t 0` 守卫本身由 S2 在未替换的副本上验证。

| 场景 | 输入 / 条件 | 退出码 | 关键输出 | send-code 调用 | 结论 |
|---|---|---:|---|---|---|
| S1 | `TEST_EMAIL=` | 0 | `SKIP 未设置 TEST_EMAIL…` | ❌ | ✅ 负向用例 PASS 后干净跳过 |
| S2 | 非空邮箱 + stdin=`/dev/null` | 2 | `ABORT 非交互终端…` | ❌ | ✅ 守卫生效 |
| S3 | TTY 模拟 + `no` | 0 | `SKIP 未获得明确确认（仅接受 yes）` | ❌ | ✅ 默认拒绝 |
| S4 | `yes` + `123`（无效码） | 1 | `FAIL 验证码格式无效…未继续调用 verify-code` | ✅（已确认） | ✅ 不调用 verify-code |
| S5 | `yes` + `123456` + verify-code 400 | 1 | `FAIL verify-code (HTTP 400, error=invalid_code)` | ✅ | ✅ 只输出状态码与 error |
| S6 | `yes` + `123456` + 全成功 | 0 | 全链 PASS，最终 HTTP 201 | ✅ | ✅ 完整路径可用 |
| S7 | `yes` + 空验证码 | 1 | `FAIL 验证码格式无效…` | ✅ | ✅ 空值安全退出 |
| S8 | 仅有 `yes`、确认读取 EOF | 2 | `ABORT 读取确认失败：未发信、未取验证码` | ❌ | ✅ EOF 安全退出 |
| S9 | 输入 `no` + `CONFIRM=yes`/`ASSUME_YES=1`/`CI=true` | 0 | `SKIP 未获得明确确认` | ❌ | ✅ 环境变量无法绕过 |

**Canary 测试**：桩在 verify-code 响应中埋入 `LEAK_CANARY_SECRET` / `LEAK_CANARY_PROOF_TOKEN`；九个场景的输出经扫描 **0 命中**，确认响应体、错误 message 与 proof 均未被打印。

### 3.3 `set -euo pipefail` 分支行为

- 所有 `read` 失败均以 `|| { … exit 2; }` 显式兜底，不会因 `set -e` 静默中断。
- `json_field()` 内部 `python3 … || true`，解析失败返回空串，不会触发 `set -e` 退出。
- `resp_body | grep -q … || http_fail …` 在 `pipefail` 下失败时进入统一脱敏失败函数；`http_fail` 内 `fail` 直接 `exit 1`。
- 退出码语义：**0 = PASS 或 SKIP**，**1 = 检查/格式失败**，**2 = 安全 ABORT（非交互或确认 EOF）**。

---

## 四、残留风险判断

| 风险 | 结论 |
|---|---|
| Token / proof 泄露 | **已消除**：无完整响应体回显、无 `PROOF_JSON`、失败只输出状态码 + error 类型；Canary 九场景 0 命中 |
| 验证码明文回显 | **已消除**：`read -r -s`，S1–S9 输出中均无验证码本体 |
| 真实邮件误发送 | **已消除为受控行为**：空邮箱不发信；非空邮箱必须 TTY 人工输入 `yes`；非交互/取消/EOF 均在发信前退出；环境变量无法绕过。**仅在操作者明确确认后才会真实发信，这属于预期受授权行为，不再是"意外"** |
| 未取得验证码仍继续 | **已消除**：所有 ABORT/SKIP 都在 `send-code` 之前 `exit` |
| 临时日志残留 | 脚本不写任何响应体到文件；Bash here-string 由 shell 内部处理，非脚本落盘 |

**说明**：脚本仍会（在设计上）于人工确认后产生真实邮件与数据库写入，这是冒烟测试的目的，不是缺陷；部署前仍须遵守"先授权、用测试邮箱、用完 `unset TEST_EMAIL`"的运维约束。

---

## 五、禁止项遵守情况

| 禁止项 | 是否发生 |
|---|---|
| 修改其他文件 | ❌ 未发生（仅新增本报告，属 C4） |
| 执行仓库中的 smoke-test.sh 本身 | ❌ 未发生（只运行 `/d/tmp` 隔离副本） |
| 发送邮件 / 调用 Resend / 任何网络请求 | ❌ 未发生（curl 为本地桩，域名 `sim.invalid`） |
| `git add` / `commit` / `push` | ❌ 未发生 |
| `chmod` / `git update-index` | ❌ 未发生 |
| 执行 backup / restore / 部署 / 数据库操作 | ❌ 未发生 |
| 修改生产 `.env` | ❌ 未发生 |
| 访问 LXI / Cloudflare / DNS / 生产 API | ❌ 未发生 |

---

## 六、Git 状态与终值

| 项 | 值 |
|---|---|
| HEAD | `94030f9a542a79925134f8581b3639cf365a9bef`（未变） |
| 分支 | `feature/feedback-support-system`（未变） |
| 暂存区 | **0**（本报告与 `deploy/` 均未暂存） |
| 未暂存源码差异 | 0 |
| `git status --short` | `?? deploy/`、`?? docs/` |
| `deploy/smoke-test.sh` SHA256 | `edbe10d24f3674d208723fff102c616db81dee8cb48c15babd355f1d43535889` |

---

## 七、下一步（待授权）

1. **BATCH27（待授权）**：C3 暂存前复核 —— 确认 smoke-test 修复未引入回归、其余 7 文件未变。
2. **C3 暂存阶段（需单独授权）**：8 个明确路径 `git add`（禁 `.`/`-A`）→ 三脚本文 `git update-index --chmod=+x` → `git ls-files -s` 校验 100755 → `docs/` 零命中，**不提交**。
3. BATCH25 中剩余的 smoke-test P2（API_BASE 未强制 HTTPS 等）本批未处理，留待部署阶段。

已停止，等待审核与下一步授权。
