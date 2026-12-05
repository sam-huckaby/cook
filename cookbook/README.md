# Supper Cookbook

A mobile-first, read-only recipe browser backed by the Supper Index catalog at `../family_dinners_master.sqlite`.

## Run locally

```sh
cd cookbook
npm install
npm run dev
```

Open `http://localhost:5176` on your computer. The API runs on `http://localhost:3103`.
To use an iPhone on the same Wi-Fi, start the web server with `npm run dev:web -- --host 0.0.0.0` and the API with `npm run dev:api` in separate terminals, then visit `http://<your-computer-LAN-IP>:5176` on your phone.

Cookbook lists the full catalog, including collections and placeholders. Entries without ingredients or instructions explain what's missing. Ingredient checkmarks are temporary and reset when you reopen a recipe. Each recipe has a direct URL: `/recipes/<recipe-id>`.

Set `DATABASE_PATH` to use a different, already-migrated catalog; relative paths resolve from the `cookbook/` directory. Cookbook opens the database read-only and does not perform migrations.

## Production build

```sh
npm run build
npm start
```

Open `http://localhost:3103`. Set `PORT` to choose another production port.

## Checks

```sh
npm run typecheck
npm test
npm run build
```
