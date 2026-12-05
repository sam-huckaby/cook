# Cook and the recipe apps

[Cook](app/README.md) in `app/` is the combined mobile-first app, with Cook and Plan tabs and recipe management under the user menu. Its planned home-server address is **cook.huckaby.family**; deployment is pending.

The standalone apps remain available:

- **Supper Index** at the repository root: recipe editing, index maintenance, and meal history.
- [Supper Planner](planner/README.md): meal planning.
- [Supper Cookbook](cookbook/README.md): read-only recipe browsing.

## Repository setup and database

The repository includes app source, shared server code, schema migrations, package lockfiles, tests, icons, and deployment templates.

**The household SQLite database is deliberately not in git.** After cloning, transfer a consistent backup of the existing `family_dinners_master.sqlite` separately. For local use, place it at the repository root; Cook defaults to that file when launched from `app/`. Do not replace the accepted catalog with an empty database or assume a clone contains the recipes.

Install and build Cook from the repository root:

```sh
npm ci
cd app
npm ci
npm run build
```

The build and isolated tests do not require the household database; running the apps does. Standalone `planner/` and `cookbook/` each have their own `npm ci` setup.

Use SQLite's backup API (or stop all database users before copying) to create a consistent snapshot for `scp`; copying a running database's main file alone may omit WAL changes. The intended server database path is `/var/lib/cook/catalog.sqlite`, separate from the clone and release directories.

See [the deployment runbook](app/deploy/README.md) before deployment. The helper runs from a clean server-side clone, builds committed HEAD, and seeds the separately transferred catalog only on first install. Later deployments preserve server data.

## Retired recovery workflow

The current master database is the accepted recipe catalog. The former Pinterest extraction, OCR/review queues, recovery reports, baseline JSON imports, and associated scripts have been retired. They are not needed to run or build any app.

Those files and the original workflow documentation were archived outside the repo under `~/development/recipes-recovery-retired-20261205T205845761957Z/`, with a SHA-256 manifest. A new recovery workflow will be designed later. Existing database content, source attribution, review statuses, and historical provenance tables are unchanged.

## Run Supper Index locally

From the repository root:

```sh
npm ci
npm run dev
```

Open `http://localhost:5174`; its API runs on `http://localhost:3101`.

For a production build:

```sh
npm run build
npm start
```

Then open `http://localhost:3101`. Set `DATABASE_PATH` to use a different SQLite file; relative paths resolve from the project directory.

## Database schema migrations

The current master database is already migrated. Keep these commands for older database copies and test fixtures; they update schemas, not recipe content from retired imports:

```sh
npm run migrate
npm run migrate:content
npm run migrate:roles
```

- Recipe migration creates a backup, adds reusable recipes and ordered main/side components, and preserves legacy transcription fields.
- Content migration adds structured ingredient/instruction sections, yield, timings, tags, source attribution, and content status.
- Role migration classifies recipes as main, side, or both based on recorded uses, leaving unused records unclassified. The apps also ensure this migration at startup.

Each meal entry can contain one optional main recipe and ordered side recipes. Its recorded role is independent of a recipe's dish classification.

`researched_draft` and `verified` remain existing content statuses; retiring the recovery workflow does not automatically change them. Collections/placeholders can retain descriptions and history without fabricated ingredients or instructions.

## Data safety

- Foreign-key enforcement is enabled.
- Merge operations update meal components before removing obsolete recipe records.
- Composition edits preserve legacy normalized names and raw side text.
- Merge, reassignment, and delete operations create timestamped backups in `backups/`.
- Original transcription text and source locations are retained during replacement.

## Checks

From the repository root:

```sh
npm run typecheck
npm test
npm run build
```

See each app's README for its checks. Cook also has iPhone 12/desktop browser tests and local deployment-safety tests.
