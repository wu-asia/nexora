#!/usr/bin/env python3
"""Nexora SQLite online backup — 配置草案（未部署、未启用）。

授权后目标位置：/data/nexora/app/backend/scripts/backup.py

为什么需要它：VPS 上 `sqlite3` CLI 缺失（实测），现有 backup.sh 的
`sqlite3 "$DB" ".backup"` 会直接失败。Python 3.13 自带 sqlite3 3.46.1，
支持 Connection.backup()，可在 WAL 模式下生成一致性快照，无需停服、无需安装。

红线：
  - 绝不 cp data.db（WAL 中可能有未 checkpoint 的已提交事务）。
  - 校验通过后才原子改名；失败即删临时文件。
  - 日志只输出文件名 / 大小 / 校验结果 / schema 版本，绝不输出任何行数据。
"""

from __future__ import annotations

import os
import pathlib
import sqlite3
import sys
from datetime import datetime, timezone

DB_PATH = os.environ.get("DB_PATH", "/data/nexora/data.db")
BACKUP_DIR = pathlib.Path(os.environ.get("BACKUP_DIR", "/data/nexora/backups"))
EXPECTED_USER_VERSION = 4
KEEP_DAILY = 7
KEEP_WEEKLY = 4


def log(message: str) -> None:
    print(f"[nexora-backup] {message}", flush=True)


def validate(path: pathlib.Path) -> None:
    con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    try:
        integrity = con.execute("PRAGMA integrity_check").fetchone()[0]
        version = con.execute("PRAGMA user_version").fetchone()[0]
    finally:
        con.close()
    if integrity != "ok":
        raise RuntimeError(f"integrity_check failed: {integrity}")
    if version != EXPECTED_USER_VERSION:
        raise RuntimeError(
            f"unexpected user_version={version}, expected {EXPECTED_USER_VERSION}"
        )


def prune() -> None:
    """保留最近 7 份日备 + 最近 4 份周备（周一 03:17 的快照）。"""
    files = sorted(
        BACKUP_DIR.glob("data-*.db"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    daily = files[:KEEP_DAILY]
    weekly: list[pathlib.Path] = []
    # 周备按 ISO 周选取，避免依赖文件名编码星期。
    seen_weeks: set[str] = set()
    for path in files:
        stamp = datetime.fromtimestamp(path.stat().st_mtime, tz=timezone.utc)
        week = stamp.strftime("%G-W%V")
        if week not in seen_weeks:
            seen_weeks.add(week)
            weekly.append(path)
        if len(weekly) >= KEEP_WEEKLY:
            break
    keep = {p.name for p in daily + weekly}
    for path in files:
        if path.name not in keep:
            try:
                validate(path)  # 删除前再次确认是完好副本
                path.unlink()
                log(f"pruned old backup {path.name}")
            except Exception as exc:  # noqa: BLE001
                log(f"ERROR: refusing to prune {path.name}: {exc}")
                sys.exit(1)


def main() -> int:
    src = pathlib.Path(DB_PATH)
    if not src.is_file():
        log(f"ERROR: database not found at {src}")
        return 1

    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    tmp = BACKUP_DIR / f".data-{stamp}.db.tmp"
    target = BACKUP_DIR / f"data-{stamp}.db"

    try:
        source = sqlite3.connect(f"file:{src}?mode=ro", uri=True)
        output = sqlite3.connect(tmp)
        try:
            source.backup(output)  # 在线一致性快照，正确处理 WAL
        finally:
            output.close()
            source.close()

        validate(tmp)
        tmp.replace(target)  # 原子改名
        size = target.stat().st_size
        log(f"OK file={target.name} bytes={size} integrity=ok user_version={EXPECTED_USER_VERSION}")
    except Exception as exc:  # noqa: BLE001
        log(f"ERROR: backup failed: {exc}")
        if tmp.exists():
            tmp.unlink(missing_ok=True)
        return 1

    prune()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
