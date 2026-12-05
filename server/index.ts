import { resolve } from "node:path";
import { Catalog } from "./catalog";
import { createApp } from "./app";
import { migrateRecipeRoles } from "./recipe-role-schema";

const port = Number(process.env.PORT ?? 3101);
const databasePath = resolve(
  process.cwd(),
  process.env.DATABASE_PATH ?? "family_dinners_master.sqlite",
);
const backupDirectory = resolve(process.cwd(), "backups");
const productionClientPath = process.env.NODE_ENV === "production"
  ? resolve(process.cwd(), "dist/client")
  : undefined;

await migrateRecipeRoles(databasePath, backupDirectory);
const catalog = new Catalog(databasePath, backupDirectory);
const app = createApp(catalog, productionClientPath);
const server = app.listen(port, () => {
  console.log(`Recipe cleanup API listening at http://localhost:${port}`);
});

function shutdown() {
  server.close(() => {
    catalog.close();
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
