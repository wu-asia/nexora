#!/usr/bin/env bash
# Consistent SQLite backup using the online backup API.
# Keeps the most recent 7 copies. Usage: ./scripts/backup.sh
set -euo pipefail

DB_PATH="${DB_PATH:-/data/nexora/data.db}"
BACKUP_DIR="${BACKUP_DIR:-/data/nexora/backups}"
KEEP=7

if [ ! -f "$DB_PATH" ]; then
  echo "No database at $DB_PATH — nothing to back up." >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
TARGET="$BACKUP_DIR/data-$STAMP.db"

# .backup is safe while the server is running (it copies a consistent snapshot).
sqlite3 "$DB_PATH" ".backup '$TARGET'"
echo "Backed up to $TARGET"

# Prune old backups beyond KEEP, oldest first.
ls -1t "$BACKUP_DIR"/data-*.db 2>/dev/null | tail -n +$((KEEP + 1)) | while read -r old; do
  rm -f "$old"
  echo "Removed old backup: $old"
done
