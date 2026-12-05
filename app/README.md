# Cook — combined app

Mobile-first Cook and Plan, with recipe management under the user menu. This is the combined app intended for **https://cook.huckaby.family**. **Deployment has not been performed.**

## Local development

Requires Node.js 22+ and npm. From the `recipes/` directory:

```sh
npm ci
cd app
npm ci
npm run dev
```

Open **http://localhost:5177**. Vite listens on the local network, so an iPhone on the same Wi-Fi can use `http://<your-Mac-LAN-IP>:5177`. The API is proxied through Vite; no second URL is needed. Allow local incoming connections if macOS asks.

## Local production preview

From `app/`:

```sh
npm run build
npm start
```

Open **http://localhost:3104**. For a trusted local-network preview:

```sh
HOST=0.0.0.0 npm start
```

Then open `http://<your-Mac-LAN-IP>:3104` on your phone.

### Storage and configuration

Environment variables (provided by the shell or process manager; `.env` files are not automatically loaded):

| Variable | Default, relative to `app/` |
| --- | --- |
| `DATABASE_PATH` | `../family_dinners_master.sqlite` |
| `BACKUP_DIRECTORY` | `../backups` |
| `PORT` | `3104` |
| `HOST` | `127.0.0.1` |

The app uses the same active database as Index, Planner, and Cookbook. **Normal edits from any app affect that shared catalog.** Startup ensures the existing recipe-role and planner schemas are present, using their existing backup behavior. The recipe/content schema must already exist. No new combined-app tables are required.

The production server is bundled into `dist/server/index.js`; production client assets live in `dist/client/`. Build from the full project checkout (shared server code and styles are reused), rather than copying just the unbuilt `app/` folder.

## Navigation

- **Cook** is the landing page. Search stays pinned while browsing; phones open recipes on their own screen. Desktop uses a list-and-reader layout.
- Ingredients and numbered steps are prominent. Other recipe fields live under collapsed **Recipe details**.
- **Edit recipe** edits the current recipe. Title, metadata, ingredients, and steps save atomically; Cancel returns to reading without saving.
- **Plan** retains the current planner, including meals, sides, ratings, reordering, and shopping lists. Expanded meals stack on phones.
- The **user menu → Manage recipes** opens catalog maintenance: creation, index updates, merge, delete, and meal-history maintenance.
- Recipe creation is absent from Cook and Plan. The combined server also rejects planner quick-create requests.
- Switching between bottom tabs keeps the selected recipe, ingredient checkmarks, editor draft, planner state, and page scroll. Cooking checkmarks are in-memory session state, not permanent database changes.
- Direct recipe links use `/recipes/<id>`; planner is `/plan`, management is `/manage`.

## Validation

```sh
npm run typecheck
npm test
npx playwright install chromium webkit
npm run test:e2e
```

Tests use isolated temporary databases, never the household catalog. Browser tests run the production build in iPhone 12 WebKit emulation and desktop Chromium. Real-device Safari testing on your phone is still recommended.

The original Index and Planner test suites remain available from the project root and `planner/`.

## Deployment — script prepared, not run

The next phase is deployment to the home server at **cook.huckaby.family**, to be completed together. Start with the [deployment runbook](deploy/README.md):

```sh
# From recipes/: local dry run, never connects to the server.
bash app/deploy.sh --dry-run
python3 -m unittest discover -s app/deploy -p 'test_*.py' -v
```

Run the opt-in script as the checkout owner from a clean server-side clone. It builds committed HEAD on Linux, installs a loopback-only systemd service, installs `/etc/nginx/sites-available/cook.huckaby.family`, validates/reloads nginx, and schedules consistent backups. It never uploads source or runs git pull. First deployment requires an explicit database seed transferred separately with SCP; later deployments refuse to overwrite server data. See the runbook for exact Mac and server steps.

Private ingress must be reviewed before applying. The user menu is not authentication; the nginx IP rules are defense in depth, **not protection against an accidentally public loopback Cloudflare Tunnel**. DNS, VPN/tunnel policy, router forwarding and certificate renewal are not changed by the script.

No DNS, reverse-proxy, TLS, home-server services, or production data have been configured or changed.
