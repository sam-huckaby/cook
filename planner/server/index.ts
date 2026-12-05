import express from "express";
import { resolve } from "node:path";
import { createApp } from "./app";
import { PlannerCatalog } from "./catalog";
import { migratePlannerSchema } from "./schema";
import { migrateRecipeRoles } from "../../server/recipe-role-schema";

const databasePath = resolve(process.env.DATABASE_PATH ?? "../family_dinners_master.sqlite");
const backupDirectory = resolve(process.env.BACKUP_DIRECTORY ?? "../backups");
await migratePlannerSchema(databasePath, backupDirectory);
await migrateRecipeRoles(databasePath, backupDirectory);
const catalog = new PlannerCatalog(databasePath);
const app = createApp(catalog);
if (process.env.NODE_ENV === "production") app.use(express.static(resolve("dist/client")));
app.listen(3102, () => console.log("Supper Planner API at http://localhost:3102"));
