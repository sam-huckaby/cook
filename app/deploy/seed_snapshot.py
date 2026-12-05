#!/usr/bin/env python3
"""Make a consistent, private snapshot; never create or edit the source database."""
import os
from contextlib import closing
from pathlib import Path
import sqlite3
import sys


def snapshot(source: Path, destination: Path) -> int:
    source = source.resolve(strict=True)
    if not source.is_file():
        raise ValueError("Source must be an existing SQLite file")
    # Fail rather than overwrite an existing snapshot or the source itself.
    fd = os.open(destination, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    os.close(fd)
    try:
        with closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)) as original:
            with closing(sqlite3.connect(destination)) as backup:
                original.backup(backup)
                if backup.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
                    raise ValueError("Snapshot failed integrity check")
                if backup.execute("PRAGMA foreign_key_check").fetchall():
                    raise ValueError("Snapshot failed foreign-key check")
                count = backup.execute("SELECT COUNT(*) FROM recipes").fetchone()[0]
                if count == 0:
                    raise ValueError("Refusing an empty recipe catalog")
                return count
    except BaseException:
        # Only remove the newly-created failed destination, never the source.
        destination.unlink()
        raise


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("Usage: python3 app/deploy/seed_snapshot.py SOURCE.sqlite SNAPSHOT.sqlite")
    try:
        recipes = snapshot(Path(sys.argv[1]), Path(sys.argv[2]))
    except (OSError, ValueError, sqlite3.Error) as error:
        raise SystemExit(f"Snapshot refused: {error}") from error
    print(f"Verified snapshot: {sys.argv[2]} ({recipes} recipes)")
