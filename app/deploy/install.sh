#!/usr/bin/env bash
# Runs on the Ubuntu home server via deploy.sh. Do not invoke on the Mac.
set -Eeuo pipefail
umask 077
[[ "${EUID}" == 0 ]] || { echo "Server installer requires sudo." >&2; exit 1; }
[[ $# == 4 ]] || { echo "Usage: install.sh preflight|activate STAGE RELEASE INSTALL_PREREQUISITES" >&2; exit 2; }
ACTION="$1" STAGE="$2" RELEASE="$3" PREREQUISITES="$4"
[[ "$ACTION" == preflight || "$ACTION" == activate ]] || exit 2
[[ "$STAGE" =~ ^/var/tmp/cook-deploy\.[a-zA-Z0-9]+$ && -d "$STAGE/source/app/deploy" ]] || exit 2
[[ "$RELEASE" =~ ^[0-9]{8}T[0-9]{6}Z-[0-9]+$ ]] || exit 2
[[ "$PREREQUISITES" == 0 || "$PREREQUISITES" == 1 ]] || exit 2
[[ -f "$STAGE/source-revision" ]] || { echo "Missing pinned source revision." >&2; exit 2; }
REVISION="$(cat "$STAGE/source-revision")"
[[ "$REVISION" =~ ^([0-9a-f]{40}|[0-9a-f]{64})$ ]] || exit 2
[[ "$(uname -s)" == Linux && "$(uname -m)" == x86_64 ]] || { echo "Expected Linux x86_64; review target architecture." >&2; exit 1; }
grep -q '^ID=ubuntu$' /etc/os-release || { echo "This installer targets Ubuntu." >&2; exit 1; }
exec 9>/run/lock/cook-deploy.lock
flock -n 9 || { echo "Another Cook activation is running." >&2; exit 1; }
TEMPLATES="$STAGE/source/app/deploy"
SITE=/etc/nginx/sites-available/cook.huckaby.family
LINK=/etc/nginx/sites-enabled/cook.huckaby.family
DB=/var/lib/cook/catalog.sqlite
CERT=/etc/letsencrypt/live/huckaby.family/fullchain.pem
KEY=/etc/letsencrypt/live/huckaby.family/privkey.pem
FILES=("$SITE" /etc/systemd/system/cook.service /etc/systemd/system/cook-backup.service
  /etc/systemd/system/cook-backup.timer /usr/local/libexec/cook-backup
  /etc/cook/cook.env /etc/cook/nginx-access.conf)
fail() { echo "$*" >&2; exit 1; }
managed() { grep -q '^# Managed by Cook deployment$' "$1"; }

if [[ "$ACTION" == preflight && "$PREREQUISITES" == 1 ]]; then
  # Only distribution packages: no new apt repositories, curl|bash, or runtime managers.
  apt-get update
  apt-get install -y --no-install-recommends nodejs npm sqlite3 build-essential python3 curl
fi
for tool in /usr/bin/node npm sqlite3 curl python3 systemctl nginx openssl runuser ss; do
  command -v "$tool" >/dev/null || fail "Missing $tool; review --install-prerequisites."
done
/usr/bin/node -e 'if (+process.versions.node.split(".")[0] < 22) process.exit(1)' ||
  fail "Node 22+ required at /usr/bin/node; install a supported runtime before continuing."
nginx -t
[[ -r "$CERT" && -r "$KEY" ]] || fail "Existing wildcard certificate/key missing. No TLS changes made."
openssl x509 -in "$CERT" -checkend 604800 -noout || fail "Certificate expires within seven days."
openssl x509 -in "$CERT" -checkhost cook.huckaby.family -noout || fail "Certificate does not cover cook.huckaby.family."
[[ "$(df -Pk /var/tmp | awk 'NR==2 {print $4}')" -gt 2097152 ]] || fail "Need at least 2 GiB free for build/release staging."
if [[ -e /opt/cook ]]; then
  [[ -f /opt/cook/.managed ]] || fail "Existing /opt/cook is not managed by this installer."
elif getent passwd cook >/dev/null; then
  fail "Existing cook account is not owned by this deployment. Review before adopting it."
fi
for file in "${FILES[@]}"; do
  [[ ! -L "$file" ]] || fail "Refusing unexpected symlink: $file"
  if [[ -e "$file" ]]; then managed "$file" || fail "Refusing to replace unmanaged config: $file"; fi
done
if [[ -L "$LINK" ]]; then
  [[ "$(readlink "$LINK")" == "$SITE" ]] || fail "Existing nginx site link points elsewhere."
elif [[ -e "$LINK" ]]; then
  fail "Existing nginx enabled site is not the expected symlink."
fi
while IFS= read -r file; do
  [[ "$file" == "$LINK" ]] || fail "Another nginx site mentions cook.huckaby.family: $file"
done < <(grep -rlE 'server_name[[:space:]].*cook[.]huckaby[.]family' /etc/nginx/sites-enabled || true)
LISTENERS="$(ss -H -ltnp '( sport = :3104 )')"
if [[ -n "$LISTENERS" ]]; then
  PID="$(systemctl show cook.service -p MainPID --value 2>/dev/null || true)"
  [[ "$PID" =~ ^[1-9][0-9]*$ ]] || fail "Port 3104 is occupied by another service."
  while IFS= read -r listener; do
    [[ "$listener" == *"pid=$PID,"* ]] || fail "Port 3104 has a listener not owned by cook.service."
  done <<<"$LISTENERS"
fi
if [[ -f /etc/cook/cook.env ]]; then
  for setting in NODE_ENV=production HOST=127.0.0.1 PORT=3104 \
    DATABASE_PATH=/var/lib/cook/catalog.sqlite BACKUP_DIRECTORY=/var/backups/cook; do
    [[ "$(grep -cFx "$setting" /etc/cook/cook.env)" == 1 ]] || fail "Cook environment differs from expected paths/port; review manually."
  done
fi
if [[ -f "$DB" && -f "$STAGE/seed.sqlite" ]]; then
  fail "Server database already exists. Never reseed an existing deployment; retry without --seed-database."
fi
[[ -f "$DB" || -f "$STAGE/seed.sqlite" ]] || fail "Initial deployment needs --seed-database PATH."
echo "Preflight passed. DNS/VPN ingress and certificate renewal still require operator verification."
if [[ "$ACTION" == preflight ]]; then exit 0; fi

ARTIFACT="$STAGE/source/app"
[[ -f "$ARTIFACT/dist/server/index.js" && -d "$ARTIFACT/node_modules" ]] || fail "Linux build artifacts missing."
[[ ! -e "/opt/cook/releases/$RELEASE" ]] || fail "Release already exists; never overwrite a release."
OLD_CURRENT=
if [[ -L /opt/cook/current ]]; then
  OLD_CURRENT="$(readlink -f /opt/cook/current)"
  [[ "$OLD_CURRENT" == /opt/cook/releases/* && -d "$OLD_CURRENT" ]] || fail "Unexpected current release target."
elif [[ -e /opt/cook/current ]]; then
  fail "Current release path is not a symlink."
fi
OLD_ACTIVE=0 OLD_ENABLED=0 OLD_TIMER=0
systemctl is-active --quiet cook.service && OLD_ACTIVE=1
systemctl is-enabled --quiet cook.service 2>/dev/null && OLD_ENABLED=1
systemctl is-enabled --quiet cook-backup.timer 2>/dev/null && OLD_TIMER=1
SNAPSHOT="/var/lib/cook-deploy-history/$RELEASE"
install -d -m 0700 "$SNAPSHOT"
for file in "${FILES[@]}"; do
  if [[ -f "$file" ]]; then cp -p "$file" "$SNAPSHOT/$(basename "$file")"; fi
done
if [[ -L "$LINK" ]]; then cp -a "$LINK" "$SNAPSHOT/site-enabled"; fi
printf '%s\n' "$OLD_CURRENT" > "$SNAPSHOT/previous-release"
printf '%s\n' "$REVISION" > "$SNAPSHOT/source-revision"
PHASE="installing release and service files"

rollback() {
  local status="$1"
  trap - ERR INT TERM
  set +e
  echo "Activation failed during: $PHASE (installer line ${2:-unknown})." >&2
  echo "Restoring prior code/config; database is NOT restored or deleted." >&2
  for unit in cook.service cook-backup.timer; do
    if systemctl cat "$unit" >/dev/null 2>&1; then systemctl stop "$unit"; fi
  done
  # Disable new units while their files still exist; after removing first-install
  # files and daemon-reload, systemctl disable would report a missing unit.
  if [[ "$OLD_ENABLED" == 0 ]] && systemctl cat cook.service >/dev/null 2>&1; then systemctl disable cook.service; fi
  if [[ "$OLD_TIMER" == 0 ]] && systemctl cat cook-backup.timer >/dev/null 2>&1; then systemctl disable cook-backup.timer; fi
  for file in "${FILES[@]}"; do
    if [[ -f "$SNAPSHOT/$(basename "$file")" ]]; then
      cp -p "$SNAPSHOT/$(basename "$file")" "$file"
    else
      rm -f "$file"
    fi
  done
  rm -f "$LINK"
  if [[ -L "$SNAPSHOT/site-enabled" ]]; then cp -a "$SNAPSHOT/site-enabled" "$LINK"; fi
  if [[ -n "$OLD_CURRENT" ]]; then
    ln -s "$OLD_CURRENT" "/opt/cook/.rollback-$RELEASE"
    mv -Tf "/opt/cook/.rollback-$RELEASE" /opt/cook/current
  else
    rm -f /opt/cook/current
  fi
  systemctl daemon-reload
  if [[ "$OLD_ACTIVE" == 1 ]]; then systemctl start cook.service; fi
  if [[ "$OLD_TIMER" == 1 ]]; then systemctl start cook-backup.timer; fi
  nginx -t && systemctl reload nginx
  echo "Inspect service status/journal and $SNAPSHOT. A failed first install may leave new persistent data for recovery." >&2
  exit "$status"
}
trap 'rollback $? "$LINENO"' ERR
trap 'rollback 130' INT
trap 'rollback 143' TERM

if ! getent passwd cook >/dev/null; then
  useradd --system --user-group --home-dir /var/lib/cook --no-create-home --shell /usr/sbin/nologin cook
fi
install -d -m 0755 /opt/cook /opt/cook/releases /etc/cook /usr/local/libexec
touch /opt/cook/.managed
install -d -o cook -g cook -m 0700 /var/lib/cook /var/backups/cook
install -d -m 0755 "/opt/cook/releases/$RELEASE"
cp -a "$ARTIFACT/dist" "$ARTIFACT/node_modules" "$ARTIFACT/package.json" "$ARTIFACT/package-lock.json" "/opt/cook/releases/$RELEASE/"
printf '%s\n' "$REVISION" > "/opt/cook/releases/$RELEASE/REVISION"
chown -R root:root "/opt/cook/releases/$RELEASE"
chmod -R a+rX,go-w "/opt/cook/releases/$RELEASE"
if systemctl cat cook.service >/dev/null 2>&1; then systemctl stop cook.service; fi
if [[ -f "$DB" ]]; then
  # Service is stopped: save a consistent pre-activation snapshot before migrations.
  # Use the runtime identity so any WAL/SHM sidecars retain the right ownership.
  PRE_BACKUP="/var/backups/cook/pre-activation-$RELEASE.sqlite"
  runuser -u cook -- sqlite3 -readonly "$DB" ".timeout 10000" ".backup '$PRE_BACKUP'"
  [[ "$(sqlite3 -readonly "$PRE_BACKUP" 'PRAGMA integrity_check;')" == ok ]]
  cp "$PRE_BACKUP" "$SNAPSHOT/pre-activation.sqlite"
else
  [[ "$(sqlite3 -readonly "$STAGE/seed.sqlite" 'PRAGMA integrity_check;')" == ok ]]
  install -o cook -g cook -m 0600 "$STAGE/seed.sqlite" "$DB"
fi
if [[ ! -e /etc/cook/cook.env ]]; then
  cat > /etc/cook/cook.env <<'ENV'
# Managed by Cook deployment
NODE_ENV=production
HOST=127.0.0.1
PORT=3104
DATABASE_PATH=/var/lib/cook/catalog.sqlite
BACKUP_DIRECTORY=/var/backups/cook
ENV
  chown root:cook /etc/cook/cook.env
  chmod 0640 /etc/cook/cook.env
fi
if [[ ! -e /etc/cook/nginx-access.conf ]]; then
  install -m 0644 "$TEMPLATES/nginx-access.conf" /etc/cook/nginx-access.conf
fi
install -m 0644 "$TEMPLATES/cook.service" /etc/systemd/system/cook.service
install -m 0644 "$TEMPLATES/cook-backup.service" /etc/systemd/system/cook-backup.service
install -m 0644 "$TEMPLATES/cook-backup.timer" /etc/systemd/system/cook-backup.timer
install -m 0755 "$TEMPLATES/backup.sh" /usr/local/libexec/cook-backup
ln -s "/opt/cook/releases/$RELEASE" "/opt/cook/.next-$RELEASE"
mv -Tf "/opt/cook/.next-$RELEASE" /opt/cook/current
PHASE="systemd unit validation and Cook startup"
systemd-analyze verify /etc/systemd/system/cook.service /etc/systemd/system/cook-backup.service /etc/systemd/system/cook-backup.timer
systemctl daemon-reload
systemctl enable cook.service
systemctl start cook.service
PHASE="backend health check"
python3 "$TEMPLATES/verify_proxy.py" backend 2>&1 | tee "$SNAPSHOT/backend-check.log"
PHASE="nginx site installation and configuration verification"
install -m 0644 "$TEMPLATES/cook.huckaby.family" "$SITE"
if [[ ! -L "$LINK" ]]; then ln -s "$SITE" "$LINK"; fi
nginx -t
python3 "$TEMPLATES/verify_proxy.py" config 2>&1 | tee "$SNAPSHOT/nginx-config-check.log"
PHASE="nginx reload"
systemctl reload nginx
# Reload is asynchronous. Poll bounded probes for the new workers instead of
# rolling back on the first response from an old/default virtual host.
PHASE="post-reload HTTPS health, recipe page and redirect checks"
python3 "$TEMPLATES/verify_proxy.py" https 2>&1 | tee "$SNAPSHOT/https-check.log"
PHASE="backup timer and backup integrity verification"
systemctl enable --now cook-backup.timer
systemctl start cook-backup.service
systemctl is-active --quiet cook.service
trap - ERR INT TERM
echo "Cook release $RELEASE activated. Prior code/config: $SNAPSHOT"
echo "Database: $DB; logs: journalctl -u cook.service; backups: /var/backups/cook"
echo "Still verify: iPhone/VPN DNS, ingress privacy, other sites, reboot startup and certificate renewal."
