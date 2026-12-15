#!/usr/bin/env bash
# Nexora 部署后功能检查 — 配置草案（本阶段不执行）
# 授权后在【运维机 / 沙箱内】人工单次执行，用于验证目标 7。
#
# 合规说明：这是一次性人工功能验证，不是周期性探测，不部署为服务、不设 cron、
# 不构成活动租约或保活机制。禁止把它改造成定时循环。
# 前置：沙箱可能已挂起，首个请求会有 ~45 s 唤醒延迟，故 curl 超时设为 90 s。
#
# 用法：
#   API_BASE=https://<平台分配的 3001 发布 URL> \
#   TEST_EMAIL=<可收信的受支持邮箱> \
#   ./smoke-test.sh
#
# 说明：send-code 会消耗一次 Resend 配额并产生真实邮件与数据库写入，
#       必须在用户明确授权后执行，且使用测试专用邮箱。
#       未设置 TEST_EMAIL 时只跑无副作用检查，明确输出 SKIP。
#       设置 TEST_EMAIL 后必须在交互式终端完整输入 yes 才发信；
#       非交互终端或任何未明确确认的情况一律 ABORT/SKIP，不用环境变量绕过。

set -euo pipefail

API_BASE="${API_BASE:?set API_BASE to the published HTTPS URL}"
TEST_EMAIL="${TEST_EMAIL:-}"
CURL="curl -sS --max-time 90 -H Content-Type:application/json"

# Lowest schema version this deployment must have applied. 5 = migration 005.
# This is a floor, not an equality: a later migration must not force an edit
# here, while a stale build is still caught (health already reports 503 and
# "schema":"outdated" whenever the database does not match the code it runs).
MIN_SCHEMA_VERSION="${MIN_SCHEMA_VERSION:-5}"

pass() { echo "  PASS  $*"; }
fail() { echo "  FAIL  $*" >&2; exit 1; }
step() { echo; echo "=== $* ==="; }

# 响应拆分：curl -w '\n%{http_code}' 的输出 = 正文 + 换行 + HTTP 状态码。
resp_code() { printf '%s\n' "$1" | tail -n 1; }
resp_body() { printf '%s\n' "$1" | sed '$d'; }

# 只取 JSON 中指定的字符串字段。解析失败返回空串，绝不回显原始响应体。
json_field() {
  python3 -c 'import json,sys
try:
    v=json.load(sys.stdin).get(sys.argv[1],"")
    print(v if isinstance(v,str) else "")
except Exception:
    pass' "$2" 2>/dev/null <<<"$1" || true
}

# 只取 JSON 中指定的整数字段（schemaVersion 是数字，不是字符串）。
# 解析失败或类型不符返回空串，绝不回显原始响应体。
json_number() {
  python3 -c 'import json,sys
try:
    v=json.load(sys.stdin).get(sys.argv[1])
    print(int(v) if isinstance(v,int) and not isinstance(v,bool) else "")
except Exception:
    pass' "$2" 2>/dev/null <<<"$1" || true
}

# 失败时只输出 HTTP 状态码与机器可读 error 类型，不输出正文/token/proof。
http_fail() {
  local label="$1" raw="$2" code err
  code="$(resp_code "$raw")"
  err="$(json_field "$(resp_body "$raw")" error)"
  [ -n "$err" ] || err="unknown"
  fail "$label (HTTP $code, error=$err)"
}

# ---------------------------------------------------------------------------
step "1. 健康检查（无副作用）"
HEALTH="$($CURL "$API_BASE/health")"
echo "$HEALTH"
echo "$HEALTH" | grep -q '"db":"up"'    || fail "health: db not up"
echo "$HEALTH" | grep -q '"schema":"ok"' || fail "health: schema not ok"
SCHEMA_VERSION="$(json_number "$HEALTH" schemaVersion)"
[[ "$SCHEMA_VERSION" =~ ^[0-9]+$ ]] || fail "health: schemaVersion missing or not a number"
# 数字比较而非字符串匹配：4 必须失败（旧构建），5/6 必须通过。
[ "$SCHEMA_VERSION" -ge "$MIN_SCHEMA_VERSION" ] \
  || fail "health: schemaVersion=$SCHEMA_VERSION < $MIN_SCHEMA_VERSION (stale build?)"
pass "GET /health -> 200, db=up, schema=ok, v$SCHEMA_VERSION (>= v$MIN_SCHEMA_VERSION)"

# ---------------------------------------------------------------------------
step "2. 数据库读取（无副作用）"
TYPES="$($CURL "$API_BASE/api/feedback/types")"
echo "$TYPES" | grep -q '"ok":true' || fail "feedback/types failed"
pass "GET /api/feedback/types -> 工单类型可读"

TOKEN_JSON="$($CURL "$API_BASE/api/contact/token")"
FORM_TOKEN="$(json_field "$TOKEN_JSON" token)"
[ -n "$FORM_TOKEN" ] || fail "cannot obtain formToken（响应体不回显）"
pass "GET /api/contact/token -> 签名时间戳可用"

# ---------------------------------------------------------------------------
step "3. 联系表单：服务端强制邮箱验证（负向用例，无写入、不发信）"
# 使用固定合法格式的占位邮箱构造负向用例：不调用 send-code、不产生 proof，
# 因此后端只会在校验通过后以 email_verification_required 拒绝，不会真实发信。
# 不依赖 TEST_EMAIL，空邮箱时本步骤也可安全执行。
NEG="$($CURL -w '\n%{http_code}' -X POST "$API_BASE/api/contact" \
  -d '{"name":"Smoke","email":"smoke-negative@example.com","service":"IT Consulting","subject":"probe","message":"probe message long enough","website":"","formToken":"'"$FORM_TOKEN"'"}')"
resp_body "$NEG" | grep -q 'email_verification_required' \
  || http_fail "negative contact probe" "$NEG"
pass "缺 emailProofToken -> HTTP $(resp_code "$NEG") email_verification_required（不回显响应体）"

# ---------------------------------------------------------------------------
step "4. 邮件发送 + 验证 + 联系表单写入（有副作用，需授权）"
if [ -z "$TEST_EMAIL" ]; then
  echo "  SKIP  未设置 TEST_EMAIL；跳过真实发信、验证码与写入（第 3 步负向用例已验证）"
  exit 0
fi

# 二次确认：只接受 TTY 上人工输入的 yes。非交互终端一律拒绝，
# 且不存在任何环境变量可以绕过此确认（不读取 CONFIRM/ASSUME_YES 一类变量）。
if [ ! -t 0 ]; then
  echo "  ABORT 非交互终端（stdin 非 TTY）：拒绝自动发送真实邮件；未发信、未取验证码。" >&2
  exit 2
fi
printf "  即将向 %s 发送真实验证码邮件（消耗 Resend 配额）。确认请完整输入 yes: " "$TEST_EMAIL"
CONFIRM=""
IFS= read -r CONFIRM || {
  echo "  ABORT 读取确认失败：未发信、未取验证码。" >&2
  exit 2
}
if [ "$CONFIRM" != "yes" ]; then
  echo "  SKIP  未获得明确确认（仅接受 yes）：未发信、未取验证码，跳过本步骤。"
  exit 0
fi

SEND_RAW="$($CURL -w '\n%{http_code}' -X POST "$API_BASE/api/auth/email/send-code" -d "{\"email\":\"$TEST_EMAIL\"}")"
resp_body "$SEND_RAW" | grep -q '"ok":true' || http_fail "send-code" "$SEND_RAW"
pass "POST /api/auth/email/send-code -> HTTP $(resp_code "$SEND_RAW")，应已真实收信"

# 静默读取验证码：终端不回显；读取失败/空值/格式错误均安全退出。
printf "  请输入收到的 6 位验证码: "
CODE=""
IFS= read -r -s CODE || {
  printf '\n'
  fail "读取验证码失败：未继续调用 verify-code"
}
printf '\n'
[[ "$CODE" =~ ^[0-9]{6}$ ]] || fail "验证码格式无效（需 6 位数字）：未继续调用 verify-code"

PROOF_RAW="$($CURL -w '\n%{http_code}' -X POST "$API_BASE/api/auth/email/verify-code" \
  -d "{\"email\":\"$TEST_EMAIL\",\"code\":\"$CODE\"}")"
PROOF="$(json_field "$(resp_body "$PROOF_RAW")" emailProofToken)"
[ -n "$PROOF" ] || http_fail "verify-code" "$PROOF_RAW"
pass "POST /api/auth/email/verify-code -> HTTP $(resp_code "$PROOF_RAW")，已取得 emailProofToken（值不输出）"

# 重新取 token（formToken 含最小提交间隔与时效）
TOKEN_RAW="$($CURL -w '\n%{http_code}' "$API_BASE/api/contact/token")"
FORM_TOKEN="$(json_field "$(resp_body "$TOKEN_RAW")" token)"
[ -n "$FORM_TOKEN" ] || http_fail "contact/token (retry)" "$TOKEN_RAW"
sleep 3
POST="$($CURL -w '\n%{http_code}' -X POST "$API_BASE/api/contact" \
  -d "{\"name\":\"Smoke Test\",\"email\":\"$TEST_EMAIL\",\"service\":\"IT Consulting\",\"subject\":\"Deploy smoke test\",\"message\":\"Verifying contact form persistence after deployment.\",\"website\":\"\",\"formToken\":\"$FORM_TOKEN\",\"emailProofToken\":\"$PROOF\"}")"
POST_CODE="$(resp_code "$POST")"
[ "$POST_CODE" = "201" ] || http_fail "contact submission" "$POST"
pass "POST /api/contact（携带 proof）-> HTTP $POST_CODE，已写入 contact_messages（响应体不回显）"

# ---------------------------------------------------------------------------
step "5. 数据库写入确认（只读查询，需 SSH 到沙箱执行）"
echo "  在沙箱执行："
echo "    python3 -c \"import sqlite3;c=sqlite3.connect('file:/data/nexora/data.db?mode=ro',uri=True);"
echo "    print(c.execute('select count(*) from contact_messages').fetchone(),"
echo "    c.execute('select count(*) from email_send_log').fetchone(),"
echo "    c.execute('select count(*) from email_verification_codes').fetchone());c.close()\""
echo "  判据：contact_messages / email_send_log 计数较测试前 +1，验证码记录存在且为哈希值。"
echo
echo "  管理后台读取验证（需 Owner 登录码，人工在 /admin 完成）："
echo "    GET /api/admin/console/dashboard  -> 200，含工单与邮件统计"
echo "    GET /api/admin/console/mail       -> 200，含本次 send 记录"

echo
echo "=== 全部可执行项完成；第 5 步需人工在沙箱内确认 ==="
