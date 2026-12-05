#!/usr/bin/env bash
# Managed by Cook deployment
set -euo pipefail
umask 077
DB=/var/lib/cook/catalog.sqlite
OUT="/var/backups/cook/catalog-$(date -u +%Y%m%dT%H%M%SZ)-$$.sqlite"
[[ -f "$DB" ]] || { echo "Cook database missing" >&2; exit 1; }
sqlite3 -readonly "$DB" ".timeout 10000" ".backup '$OUT'"
[[ "$(sqlite3 -readonly "$OUT" 'PRAGMA integrity_check;')" == ok ]] || { echo "Backup integrity check failed: $OUT" >&2; exit 1; }
[[ -z "$(sqlite3 -readonly "$OUT" 'PRAGMA foreign_key_check;')" ]] || { echo "Backup foreign key check failed: $OUT" >&2; exit 1; }
echo "Cook backup verified: $OUT"
# Retention is intentionally explicit: never silently delete household backups.
