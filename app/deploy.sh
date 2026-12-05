#!/usr/bin/env bash
set -euo pipefail
umask 077

usage() {
  cat <<'HELP'
Cook home-server deployment (default: LOCAL DRY RUN, no SSH or changes).

  bash app/deploy.sh [--dry-run]
  bash app/deploy.sh --apply --private-network-confirmed [options]

Options:
  --target USER@HOST           Default: huckaby@192.168.4.71
  --seed-database PATH         First deployment only: snapshot this existing SQLite DB
  --install-prerequisites      Allow Ubuntu apt to install Node/npm and build tools
  --private-network-confirmed  Confirm LAN/VPN DNS and tunnel ingress were reviewed;
                              cook.huckaby.family must NOT be publicly routed
  --dry-run                    Print plan locally; never connect to the server
  --apply                      Build, upload, then explicitly activate on the server
  --help

Does not modify DNS, VPN, tunnels, firewall, router forwarding, TLS renewal or other sites.
Requires existing nginx and a valid wildcard certificate. Never overwrites server data.
HELP
}
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET=huckaby@192.168.4.71
APPLY=0 PRIVATE=0 PREREQUISITES=0 SEED=
while (($#)); do
  case "$1" in
    --apply) APPLY=1 ;;
    --dry-run) APPLY=0 ;;
    --private-network-confirmed) PRIVATE=1 ;;
    --install-prerequisites) PREREQUISITES=1 ;;
    --target|--seed-database)
      [[ $# -ge 2 && -n "$2" && "$2" != --* ]] || { echo "Missing value for $1" >&2; exit 2; }
      if [[ "$1" == --target ]]; then TARGET="$2"; else SEED="$2"; fi
      shift ;;
    --help|-h) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done
[[ "$TARGET" =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]*@[a-zA-Z0-9][a-zA-Z0-9.-]*$ ]] || { echo "Use USER@HOST (no shell syntax)." >&2; exit 2; }
if [[ -n "$SEED" ]]; then
  [[ -f "$SEED" ]] || { echo "Seed database does not exist: $SEED" >&2; exit 2; }
  SEED="$(cd "$(dirname "$SEED")" && pwd)/$(basename "$SEED")"
fi
cat <<PLAN
Cook deployment plan:
  Target: $TARGET (Ubuntu Linux, systemd, nginx; rechecked before activation)
  URL: https://cook.huckaby.family (private LAN/VPN routing only)
  Backend: 127.0.0.1:3104; service: cook.service
  Releases: /opt/cook/releases; active symlink: /opt/cook/current
  Persistent DB: /var/lib/cook/catalog.sqlite
  Backups: /var/backups/cook; daily cook-backup.timer (no automatic pruning)
  Environment: /etc/cook/cook.env
  Nginx: /etc/nginx/sites-available/cook.huckaby.family
  Nginx access rules: /etc/cook/nginx-access.conf (existing rules preserved)
  Seed: ${SEED:-none; existing server DB required}
  Install prerequisites via apt: $PREREQUISITES
  Steps: preflight -> Linux build/tests -> install -> upstream health -> nginx -t
         -> reload nginx -> local HTTPS checks -> backup integrity check
  Failed activation restores prior code/config, but NEVER rolls back database writes.
PLAN
if [[ "$APPLY" != 1 ]]; then
  echo "DRY RUN ONLY. No SSH, builds, uploads, installations or service changes performed."
  exit 0
fi
[[ "$PRIVATE" == 1 ]] || { echo "Refusing deployment without --private-network-confirmed. Review wildcard tunnel and IPv6 exposure first." >&2; exit 2; }
for tool in ssh scp tar python3; do command -v "$tool" >/dev/null || { echo "Required locally: $tool" >&2; exit 1; }; done
LOCAL="$(mktemp -d "${TMPDIR:-/tmp}/cook-deploy.XXXXXXXX")"
trap 'rm -f "$LOCAL/source.tar.gz" "$LOCAL/seed.sqlite"; rmdir "$LOCAL" 2>/dev/null || true' EXIT
RELEASE="$(date -u +%Y%m%dT%H%M%SZ)-$$"
if [[ -n "$SEED" ]]; then
  python3 - "$SEED" "$LOCAL/seed.sqlite" <<'PY'
import pathlib, sqlite3, sys
with sqlite3.connect(pathlib.Path(sys.argv[1]).as_uri() + "?mode=ro", uri=True) as source:
    with sqlite3.connect(sys.argv[2]) as snapshot:
        source.backup(snapshot)
        if snapshot.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
            raise SystemExit("Seed snapshot failed integrity check")
PY
fi
# Explicit source allowlist; no household data, environment files, dependencies or Mac binaries.
tar -czf "$LOCAL/source.tar.gz" \
  --exclude=node_modules --exclude=dist --exclude=test-results --exclude=playwright-report \
  --exclude=__pycache__ --exclude='*.pyc' \
  --exclude='.env' --exclude='.env.*' --exclude='*.sqlite*' --exclude='.DS_Store' \
  -C "$ROOT" package.json package-lock.json tsconfig.json vite.config.ts vitest.config.ts \
  server client test planner/server planner/shared planner/client/src/styles.css \
  cookbook/client/src/styles.css app
STAGE="$(ssh "$TARGET" 'umask 077; mktemp -d /var/tmp/cook-deploy.XXXXXXXX')"
[[ "$STAGE" =~ ^/var/tmp/cook-deploy\.[a-zA-Z0-9]+$ ]] || { echo "Invalid remote staging directory" >&2; exit 1; }
echo "Remote staging: $STAGE (retained for diagnostics; contains a private snapshot if seeded)"
scp "$LOCAL/source.tar.gz" "$TARGET:$STAGE/source.tar.gz"
ssh "$TARGET" "mkdir '$STAGE/source'; tar -xzf '$STAGE/source.tar.gz' -C '$STAGE/source'"
if [[ -n "$SEED" ]]; then scp "$LOCAL/seed.sqlite" "$TARGET:$STAGE/seed.sqlite"; fi
# Interactive sudo uses the owner's existing access; no new sudo rules or credentials.
ssh -t "$TARGET" "sudo bash '$STAGE/source/app/deploy/install.sh' preflight '$STAGE' '$RELEASE' '$PREREQUISITES'"
# Build as the SSH user, never root. Native better-sqlite3 is installed for Linux.
ssh "$TARGET" "set -eu; cd '$STAGE/source'; npm ci; npm test; cd app; npm ci; npm test; npm run build; npm ci --omit=dev"
ssh -t "$TARGET" "sudo bash '$STAGE/source/app/deploy/install.sh' activate '$STAGE' '$RELEASE' '0'"
echo "Activation finished. Verify DNS/VPN access and editing on your iPhone."
echo "After verification, remove only the printed $STAGE staging directory (it may contain the seed DB)."
