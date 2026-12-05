import { resolve } from "node:path";
import { CookbookCatalog } from "./catalog";
import { createApp } from "./app";

const databasePath = resolve(process.env.DATABASE_PATH ?? "../family_dinners_master.sqlite");
const catalog = new CookbookCatalog(databasePath);
const app = createApp(catalog, process.env.NODE_ENV === "production" ? resolve("dist/client") : undefined);
const port = Number(process.env.PORT ?? 3103);
const server = app.listen(port, () => console.log(`Supper Cookbook at http://localhost:${port}`));

function shutdown() {
  server.close(() => { catalog.close(); process.exit(0); });
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
