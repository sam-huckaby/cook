import { resolve } from "node:path";
import { Catalog } from "../../server/catalog";
import { PlannerCatalog } from "../../planner/server/catalog";
import { migratePlannerSchema } from "../../planner/server/schema";
import { migrateRecipeRoles } from "../../server/recipe-role-schema";
import { createApp } from "./app";

const database = resolve(process.env.DATABASE_PATH ?? "../family_dinners_master.sqlite");
const backups = resolve(process.env.BACKUP_DIRECTORY ?? "../backups");
await migrateRecipeRoles(database, backups);
await migratePlannerSchema(database, backups);
const catalog = new Catalog(database, backups);
const planner = new PlannerCatalog(database);
const app = createApp(catalog, planner,
  process.env.NODE_ENV === "production" ? resolve("dist/client") : undefined);
const port = Number(process.env.PORT ?? 3104);
const server = app.listen(port, process.env.HOST ?? "127.0.0.1", () => console.log(`Cook at http://localhost:${port}`));
function shutdown() {
  server.close(() => { catalog.close(); planner.close(); process.exit(0); });
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
