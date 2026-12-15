#!/usr/bin/env bash
# Nexora 数据库恢复 — 配置草案（未部署、未执行）
# 授权后目标位置：/data/nexora/app/backend/scripts/restore.sh
# 用法：./restore.sh /data/nexora/backups/data-YYYYMMDDTHHMMSSZ.db
#
# 强制顺序：停服 → 先备份现有库 → 校验选定备份 → 恢复到临时路径并 db:check
#           → 原子替换 → 启动 → /health → 人工抽查。
# 绝不覆盖未备份的现有库。绝不跳过任何校验。

set -euo pipefail

BACKUP_FILE="${1:-}"
DB_PATH="${DB_PATH:-/data/nexora/data.db}"
APP_DIR="${APP_DIR:-/data/nexora/app/backend}"
RESTORE_DIR="${RESTORE_DIR:-/data/nexora/restore}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"

# Schema range this build can bring up. The app migrates an older database
# forward at boot and refuses to start on a newer one, so a restorable snapshot
# is:
#   >= MIN_RESTORABLE_USER_VERSION  (4 = last pre-005 schema; 005 is applied on
#                                    boot, and db:check in step 4 already proves
#                                    the migrated copy is sound)
#   <= SUPPORTED_USER_VERSION       (5 = schema this code ships; anything above
#                                    belongs to a later build and is rejected)
# Overridable by the operator, e.g. during a coordinated rollback.
MIN_RESTORABLE_USER_VERSION="${MIN_RESTORABLE_USER_VERSION:-4}"
SUPPORTED_USER_VERSION="${SUPPORTED_USER_VERSION:-5}"

fail() { echo "[nexora-restore] ERROR: $*" >&2; exit 1; }

[ -n "$BACKUP_FILE" ] || fail "usage: restore.sh <backup-file.db>"
[ -f "$BACKUP_FILE" ] || fail "backup not found: $BACKUP_FILE"

# 1. 停止写入
echo "[nexora-restore] stopping nexora-api"
systemctl --user stop nexora-api.service || fail "cannot stop service"

# 2. 无论库看起来多坏，先保住当前状态（含 WAL 侧文件）
mkdir -p "$RESTORE_DIR"
SAFE_DIR="$RESTORE_DIR/pre-restore-$STAMP"
mkdir -p "$SAFE_DIR"
for suffix in "" "-wal" "-shm"; do
  if [ -f "${DB_PATH}${suffix}" ]; then
    cp -a "${DB_PATH}${suffix}" "$SAFE_DIR/" || fail "cannot preserve ${DB_PATH}${suffix}"
  fi
done
echo "[nexora-restore] current state preserved at $SAFE_DIR"

# 3. 校验选定备份（integrity + schema 版本区间）
python3 - "$BACKUP_FILE" "$MIN_RESTORABLE_USER_VERSION" "$SUPPORTED_USER_VERSION" <<'PY' || fail "backup validation failed"
import sqlite3, sys
p, min_version, max_version = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
try:
    con = sqlite3.connect(f"file:{p}?mode=ro", uri=True)
    integrity = con.execute("PRAGMA integrity_check").fetchone()[0]
    version = con.execute("PRAGMA user_version").fetchone()[0]
    con.close()
except sqlite3.Error as exc:
    raise SystemExit(f"[nexora-restore] cannot read backup ({exc}); refusing to restore")
print(f"[nexora-restore] backup integrity={integrity} user_version={version}")
if integrity != "ok":
    raise SystemExit(f"[nexora-restore] integrity_check failed: {integrity}")
if version < min_version:
    raise SystemExit(
        f"[nexora-restore] user_version={version} is older than the oldest "
        f"restorable schema ({min_version}); refusing to restore"
    )
if version > max_version:
    raise SystemExit(
        f"[nexora-restore] user_version={version} is newer than this build "
        f"supports ({max_version}); refusing to restore"
    )
print(f"[nexora-restore] schema version accepted ({min_version} <= {version} <= {max_version})")
PY

# 4. 恢复到临时路径，用 DB_PATH 指向它跑结构自检
TEST_DB="$RESTORE_DIR/restore-$STAMP.db"
cp -a "$BACKUP_FILE" "$TEST_DB"
DB_PATH="$TEST_DB" npm --prefix "$APP_DIR" run db:check >/dev/null \
  || fail "db:check failed on restored copy; original database left untouched"
echo "[nexora-restore] restored copy passed db:check"

# 5. 校验通过才原子替换
cp -a "$TEST_DB" "${DB_PATH}.new"
mv "${DB_PATH}.new" "$DB_PATH"
echo "[nexora-restore] database replaced"

# 6. 启动并探活
systemctl --user start nexora-api.service
for i in $(seq 1 20); do
  if curl -fsS --max-time 5 http://127.0.0.1:3001/health >/dev/null 2>&1; then
    echo "[nexora-restore] /health OK"
    echo "[nexora-restore] DONE — 请人工抽查工单与邮件发送记录条数"
    exit 0
  fi
  sleep 2
done
fail "service did not become healthy; preserved state is at $SAFE_DIR"
