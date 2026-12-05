# Supper Planner

A standalone meal-planning interface backed by the Supper Index SQLite catalog.

```sh
npm run dev
```

Open `http://localhost:5175`. The planner API runs on `http://localhost:3102` and uses `../family_dinners_master.sqlite` by default. Set `DATABASE_PATH` to use another catalog database.

The app creates additive `planner_*` tables in the shared database. Run `npm run migrate` explicitly to prepare a database; the development and production server also ensures the migration has run at startup.

When filling a day manually, main-capable placeholder recipes (such as Dinner out) appear as repeatable categories and may be used on multiple days in the same plan. Regular dishes can be selected only once per plan. Random deals draw regular dishes only; collections are not available as recipe cards.

Checks:

```sh
npm test
npm run build
```
