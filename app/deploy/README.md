# Cook deployment runbook

**Prepared only; no home-server deployment has been run or verified.**

## Before applying

Review current server settings with the owner. The script targets Ubuntu x86_64 at `huckaby@192.168.4.71`, systemd, existing nginx, and the existing wildcard certificate. These are inventory assumptions, not a live inspection.

1. Verify LAN/VPN resolution for `cook.huckaby.family`, nginx site conventions, and certificate renewal.
2. Verify Cloudflare One private routing and that no public wildcard tunnel forwards this hostname. Do not publish a public DNS record pointing at the home server, open router ports, or expose IPv6 directly.
3. Confirm port 3104 and the proposed account/paths are available.
4. Decide the initial authoritative database. After cutover, server data is authoritative: local standalone apps do **not** synchronize with it.
5. Review `nginx-access.conf` against actual LAN and VPN client source addresses. The defaults reflect the inventory's LAN/ULA ranges; they might need adjustment. Loopback is allowed for health checks/private ingress, which also means a mistakenly public tunnel would bypass the IP boundary. `--private-network-confirmed` is an operator attestation, not a privacy detector.
6. Review the script and templates before granting sudo. Run the helper from the server checkout as your normal user, not with `sudo`. Only the installer requests sudo; no credentials are embedded or new sudo rules installed.

## Local-only preview and tests

From `recipes/`:

```sh
bash app/deploy.sh --dry-run
python3 -m unittest discover -s app/deploy -p 'test_*.py' -v
```

The default/dry-run works on either the Mac or server and does not build, run sudo, install, or modify services. Apply works only on Linux x86_64, refuses root execution and a dirty checkout, and never connects by SSH or performs a git pull. The installer itself requires Linux/root and is not run by the local tests.

## 1. Publish the updated source from the Mac

From `~/development/recipes`, review and commit the deployment changes, then push to `origin/main`. The repository remote is `git@github.com:sam-huckaby/cook.git`. These instructions do not mean a commit or push has already been made.

The helper exports **committed HEAD** using `git archive` into a private build directory. Modified or untracked nonignored files cause apply to stop. Ignored database files, `.env` files, dependencies and builds are not exported. Ensure such files have not been force-committed either.

## 2. Create and transfer a fresh database snapshot from the Mac

Stop making changes in the local apps while preparing cutover so edits don't diverge after the snapshot. From `~/development/recipes`:

```bash
SNAPSHOT="$HOME/development/cook-seed-$(date -u +%Y%m%dT%H%M%SZ).sqlite"
python3 app/deploy/seed_snapshot.py family_dinners_master.sqlite "$SNAPSHOT"
scp "$SNAPSHOT" huckaby@192.168.4.71:~/cook-initial.sqlite
```

`cook-initial.sqlite` is a first-deployment upload name; choose another name if a valuable file already exists there. The snapshot tool opens the source read-only, includes committed WAL content, checks integrity and foreign keys, rejects an empty catalog, creates the snapshot with mode 0600, and refuses to overwrite an existing destination. It does not change the master database.

## 3. Clone the code on the server

```sh
ssh huckaby@192.168.4.71
mkdir -p ~/repos
cd ~/repos
git clone git@github.com:sam-huckaby/cook.git
cd cook
```

Use the server's normal GitHub access (for a private repo, an authorized deploy key or other existing method). Do not copy your personal private SSH key to the server. If git or Python 3 is missing, install them first with Ubuntu's package manager; Python 3 is required before the helper snapshots the seed.

## 4. Preview and confirm private ingress

```sh
bash app/deploy.sh --dry-run --seed-database "$HOME/cook-initial.sqlite"
python3 -m unittest discover -s app/deploy -p 'test_*.py' -v
getent hosts cook.huckaby.family
```

Review the nginx access template and existing LAN/VPN DNS and tunnel configuration before continuing. `getent` alone does not prove private ingress or phone access. If a DNS/private-route entry is missing, configure it separately using the established home-server process; the helper does not alter DNS, firewall, router or tunnel settings.

## 5. First activation — on the server, after review

From the clean `~/repos/cook` checkout, run **without wrapping the helper in sudo**:

```sh
bash app/deploy.sh --apply \
  --private-network-confirmed \
  --install-prerequisites \
  --seed-database "$HOME/cook-initial.sqlite"
```

`--install-prerequisites` explicitly permits Ubuntu `apt-get` to install Node.js, npm, SQLite, curl and native build tools. It does not add repositories or install Docker/nginx. If the Ubuntu Node package is older than 22, deployment stops; select a supported runtime rather than silently adding a third-party installer.

The helper re-snapshots the SCP'd seed into private staging. A seed is mandatory only when no server database exists; a seed supplied for an existing server database is rejected. The installer copies the verified catalog to `/var/lib/cook/catalog.sqlite`, not into the clone.

Dependencies and native `better-sqlite3` are installed and built **on Linux as the checkout owner**, not copied from macOS or built as root. Root is used only for package installation and service/configuration activation. Source is exported to private staging, so the checkout is not changed by installs/builds.

Staging under `/var/tmp/cook-deploy.*` is printed and retained on success or failure for diagnostics; it can contain the seed snapshot. Remove that exact directory and any redundant uploaded seed only after verification. Release directories and deployment-history snapshots are retained as well. No broad automatic cleanup is performed.

## 6. Verify the running app

```sh
systemctl status cook.service --no-pager
curl --fail http://127.0.0.1:3104/api/health
curl --fail https://cook.huckaby.family/api/health
systemctl list-timers cook-backup.timer --no-pager
cat /opt/cook/current/REVISION
```

Open **https://cook.huckaby.family** on the iPhone using the intended LAN/VPN connection, and verify reading, editing and planning. After successful cutover, use the server app as the authoritative catalog; local apps do not synchronize.

## Subsequent updates — on the server

```sh
cd ~/repos/cook
git pull --ff-only origin main
bash app/deploy.sh --dry-run
bash app/deploy.sh --apply --private-network-confirmed
```

Review the revision before applying; the script never fetches, pulls or resets code itself. Do **not** pass `--seed-database` on updates. Existing environment and nginx access rules are preserved. Files not marked as managed by Cook are never overwritten. Each release has a unique directory and a `REVISION` file; activation switches the `current` symlink and restarts only Cook.

## Installed layout

| Purpose | Location |
| --- | --- |
| Releases / active release | `/opt/cook/releases/<release>` / `/opt/cook/current` |
| Deployed git commit | `/opt/cook/current/REVISION` |
| Runtime user / unit | `cook` / `cook.service` |
| Backend | `127.0.0.1:3104` |
| Environment | `/etc/cook/cook.env` |
| Persistent SQLite database | `/var/lib/cook/catalog.sqlite` |
| Consistent backups | `/var/backups/cook/` |
| Backup utility / schedule | `/usr/local/libexec/cook-backup` / `cook-backup.timer` |
| Nginx available / enabled site | `/etc/nginx/sites-{available,enabled}/cook.huckaby.family` |
| Nginx access rules | `/etc/cook/nginx-access.conf` |
| TLS files (existing) | `/etc/letsencrypt/live/huckaby.family/{fullchain,privkey}.pem` |
| Prior config + pre-activation database | `/var/lib/cook-deploy-history/<release>/` |
| Logs | `journalctl -u cook.service`; `/var/log/nginx/cook.{access,error}.log` |

The service account can write only to its data and backup directories under systemd hardening. Release files are root-owned. Startup uses existing schema migration routines, which can write migration backups.

The nginx site proxies the whole app, including deep links and `/api`, to Node. It uses the existing wildcard certificate, IPv4/IPv6 listeners, proxy headers, a 250k request limit, and an HTTP-to-HTTPS redirect. `nginx -t` must pass before any reload; shared sites/snippets are not edited.

## Verification

The script verifies certificate hostname/remaining lifetime, existing nginx syntax, upstream `/api/health`, nginx syntax after installation, the Cook virtual host's presence in `nginx -T`, HTTPS Host routing/certificate through loopback, a direct recipe route, and a fresh backup's integrity/foreign keys.

Nginx reload is asynchronous. Backend and post-reload HTTP checks retry up to 20 times, with a one-second delay between failed attempts and bounded curl timeouts. A single response from an old/default worker no longer triggers immediate rollback. The probes bypass environment HTTP proxies, require the Cook health payload/page and the correct redirect target, and identify the failed check, HTTP status, or curl error without printing response bodies.

Sanitized check results are retained alongside deployment history as `backend-check.log`, `nginx-config-check.log`, and `https-check.log`. `nginx -T` checks parsed on-disk configuration, not worker readiness; the subsequent HTTPS probes verify readiness.

### Retrying a failed first installation

Rollback removes newly-created nginx site files, so their absence afterward is expected. It does not remove an already-installed catalog. Before retrying:

```sh
sudo test -f /var/lib/cook/catalog.sqlite && echo "Existing catalog: do not reseed"
```

If the catalog exists, pull the committed fix into the clean `~/repos/cook` checkout and retry **without** `--seed-database`:

```sh
git pull --ff-only origin main
bash app/deploy.sh --apply --private-network-confirmed
```

If it fails again, inspect the named check log in the printed `/var/lib/cook-deploy-history/<release>/` directory, along with `/var/log/nginx/cook.error.log`. A persistent 404 with empty Cook access logs suggests another virtual host answered and needs investigation; retries do not assume that every routing failure is a timing race.

Still verify together:

- DNS and HTTPS from the actual iPhone on LAN and intended VPN.
- No unintended public ingress, including wildcard tunnels and IPv6.
- Search, editing, planning, and home-screen name/icon on Safari.
- Other hosted apps still work.
- Restart/reboot behavior and certificate renewal.
- A restore into a temporary database, before relying on backups.

## Backups and rollback

The timer runs daily around 03:15 server time, with a randomized delay and persistent catch-up. Backups use SQLite `.backup`, then integrity and foreign-key checks. There is **no automatic pruning** until a retention policy is agreed. These local backups do not protect against losing the server disk; an off-server backup destination is a separate decision.

During activation, the previous config and a consistent database snapshot are saved. On an activation failure, the script attempts to restore prior code/config and service enablement and revalidates nginx before reloading. **It never automatically restores/deletes the live database**: that could discard edits made during deployment. Inspect service status and logs after any failure; rollback is not a substitute for a verified restore.

For manual code rollback, stop `cook.service`, select a previous release in `/opt/cook/releases`, atomically repoint `/opt/cook/current`, and restart. If configuration changed, restore the matching saved files and run `systemctl daemon-reload` / `nginx -t` as appropriate.

If a migration makes the prior release incompatible, perform a deliberate data restore together: stop the service, preserve the current database **and any WAL/SHM sidecars**, restore a verified consistent snapshot to the configured path with `cook:cook` ownership and mode 0600, ensure no stale sidecars accompany the restored snapshot, then start and verify. Do not mix a restored main file with unrelated live sidecars.
