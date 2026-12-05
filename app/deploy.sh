#!/usr/bin/env bash
set -euo pipefail
umask 077

usage() {
  cat <<'HELP'
Cook deployment: run from the cloned repo ON the Ubuntu home server.
Default: offline dry run, no changes. No SSH, SCP, fetch or pull is performed.

  bash app/deploy.sh [--dry-run]
  bash app/deploy.sh --apply --private-network-confirmed [options]

Options:
  --seed-database PATH         First deployment only: snapshot the separately SCP'd DB
  --install-prerequisites      Allow Ubuntu apt to install Node/npm and build tools
  --private-network-confirmed  Confirm LAN/VPN DNS and tunnel ingress were reviewed;
                              cook.huckaby.family must NOT be publicly routed
  --dry-run                    Print the plan; no build, sudo, installation or activation
  --apply                      Build committed HEAD and activate on this server
  --help

Does not modify DNS, VPN, tunnels, firewall, router forwarding, TLS renewal or other sites.
Requires existing nginx and a valid wildcard certificate. Never overwrites server data.
Run as the checkout owner (not sudo); the installer requests sudo when required.
Requires a clean checkout with a committed HEAD, git, tar, and Python 3.
HELP
}
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
APPLY=0 PRIVATE=0 PREREQUISITES=0 SEED=
while (($#)); do
  case "$1" in
    --apply) APPLY=1 ;;
    --dry-run) APPLY=0 ;;
    --private-network-confirmed) PRIVATE=1 ;;
    --install-prerequisites) PREREQUISITES=1 ;;
    --seed-database)
      [[ $# -ge 2 && -n "$2" && "$2" != --* ]] || { echo "Missing value for $1" >&2; exit 2; }
      SEED="$2"
      shift ;;
    --help|-h) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done
if [[ -n "$SEED" ]]; then
  [[ -f "$SEED" ]] || { echo "Seed database does not exist: $SEED" >&2; exit 2; }
  SEED="$(cd "$(dirname "$SEED")" && pwd)/$(basename "$SEED")"
fi
cat <<PLAN
Cook deployment plan:
  Target: THIS server (Ubuntu Linux x86_64, systemd, nginx)
  Source: committed HEAD of $ROOT (clean checkout required)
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
  Steps: export committed HEAD -> preflight -> Linux build/tests -> install -> health -> nginx -t
         -> reload nginx -> local HTTPS checks -> backup integrity check
  Failed activation restores prior code/config, but NEVER rolls back database writes.
PLAN
if [[ "$APPLY" != 1 ]]; then
  echo "DRY RUN ONLY. No builds, sudo, installations or service changes performed."
  exit 0
fi
[[ "$PRIVATE" == 1 ]] || { echo "Refusing deployment without --private-network-confirmed. Review wildcard tunnel and IPv6 exposure first." >&2; exit 2; }
[[ "$(uname -s)" == Linux && "$(uname -m)" == x86_64 ]] || { echo "Run --apply on the Ubuntu x86_64 home server, not the Mac." >&2; exit 2; }
[[ "$(id -u)" != 0 ]] || { echo "Run as the checkout owner, not root/sudo. The installer requests sudo itself." >&2; exit 2; }
for tool in git tar python3 sudo; do command -v "$tool" >/dev/null || { echo "Required on the server: $tool" >&2; exit 1; }; done
[[ "$(git -C "$ROOT" rev-parse --show-toplevel)" == "$ROOT" ]] || { echo "Run from the recipes/Cook repository." >&2; exit 2; }
REVISION="$(git -C "$ROOT" rev-parse --verify HEAD)" || { echo "Commit the source before deploying." >&2; exit 2; }
[[ "$REVISION" =~ ^([0-9a-f]{40}|[0-9a-f]{64})$ ]] || exit 2
CHECKOUT_STATUS="$(git -C "$ROOT" status --porcelain --untracked-files=normal)"
[[ -z "$CHECKOUT_STATUS" ]] || { echo "Checkout is dirty. Commit/push intended changes or use a clean checkout; nothing was deployed." >&2; exit 2; }
STAGE="$(mktemp -d /var/tmp/cook-deploy.XXXXXXXX)"
echo "Staging: $STAGE (retained for diagnostics; may contain a private DB snapshot)"
trap 'status=$?; if [[ "$status" != 0 ]]; then echo "Deployment stopped; staging retained at $STAGE" >&2; fi' EXIT
RELEASE="$(date -u +%Y%m%dT%H%M%SZ)-$$"
# git archive exports exactly the pinned commit, not ignored DBs, .env files,
# installed dependencies or generated builds from the working directory.
mkdir "$STAGE/source"
git -C "$ROOT" archive --format=tar "$REVISION" | tar -xf - -C "$STAGE/source"
printf '%s\n' "$REVISION" > "$STAGE/source-revision"
if [[ -n "$SEED" ]]; then
  python3 "$STAGE/source/app/deploy/seed_snapshot.py" "$SEED" "$STAGE/seed.sqlite"
fi
# Interactive sudo uses the owner's existing access; no new sudo rules/credentials.
sudo bash "$STAGE/source/app/deploy/install.sh" preflight "$STAGE" "$RELEASE" "$PREREQUISITES"
# Build as the checkout owner, never root. Native better-sqlite3 targets Linux.
# Prefer the same system Node used by cook.service, not an older user-level nvm
# runtime whose native-module ABI could differ from /usr/bin/node.
export PATH="/usr/bin:/bin:$PATH"
(
  cd "$STAGE/source"
  npm ci
  npm test
  cd app
  npm ci
  npm test
  npm run build
  npm ci --omit=dev
)
sudo bash "$STAGE/source/app/deploy/install.sh" activate "$STAGE" "$RELEASE" 0
echo "Deployed commit: $REVISION"
echo "Activation finished. Verify DNS/VPN access and editing on your iPhone."
echo "After verification, remove only the printed $STAGE staging directory (it may contain the seed DB)."
