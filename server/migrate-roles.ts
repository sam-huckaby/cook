import { resolve } from "node:path";
import { migrateRecipeRoles } from "./recipe-role-schema";

const databasePath = resolve(process.cwd(), process.env.DATABASE_PATH ?? "family_dinners_master.sqlite");
const result = await migrateRecipeRoles(databasePath, resolve(process.cwd(), "backups"));
console.log(result.alreadyMigrated
  ? "Recipe roles already migrated."
  : `Backed up to ${result.backupPath}; classified ${result.classified} recipes from meal history.`);
