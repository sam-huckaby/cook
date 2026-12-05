# Project Structure

- **Cook** in `./app` is the combined mobile-first app: Cook and Plan tabs, with recipe management under the user menu. Only management creates recipes.
- **Supper Index** at the repository root is the standalone recipe-index editor.
- **Supper Planner** in `./planner` and **Supper Cookbook** in `./cookbook` are standalone mini-apps.
- All apps use the existing `family_dinners_master.sqlite` catalog. Shared server code and styles support the combined app; preserve standalone behavior.

# Database and Recipe Content

- The existing master SQLite database is the accepted catalog and is excluded from git. Cloning does not supply recipe data; transfer a consistent SQLite backup separately.
- The old Pinterest extraction, OCR, recovery, and baseline-import workflow has been retired and archived outside the repository. Do not recreate it or rely on its old JSON files/scripts. A replacement workflow will be designed later.
- Keep database schemas/migrations and existing provenance fields/tables intact. Retiring tooling does not authorize deleting recipes, changing their review status, or dropping historical data.
- Never invent recipe quantities, timings, steps, or attribution when editing content. Preserve intentionally missing values.
- The recipe primary key is `recipe_id`, not `id`.
- Destructive catalog operations use the existing backup safeguards. Never replace the master database with an empty catalog or overwrite a deployed database during code updates.

# Validation

- Root: `npm run typecheck`, `npm test`, `npm run build`.
- Combined app (`app/`): `npm test`, `npm run test:e2e`.
- Standalone apps (`planner/`, `cookbook/`): `npm test`, `npm run build`.
- Deployment safety checks: `python3 -m unittest discover -s app/deploy -p 'test_*.py' -v`.
- Tests use isolated temporary databases, not the household catalog.

# Deployment

Home-server deployment to `cook.huckaby.family` is pending and must be walked through with the user. Read `~/development/AGENT.md` and `app/deploy/README.md` before deploying. `app/deploy.sh` defaults to an offline dry run; apply runs as the checkout owner from a clean Ubuntu server clone, exports committed HEAD, and requests sudo only for installation. The initial database is transferred separately; updates must never reseed or overwrite the server catalog.
