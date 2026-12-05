import { resolve } from "node:path";
import { migrateRecipeSchema } from "./recipe-schema";

const databasePath = resolve(
  process.cwd(),
  process.env.DATABASE_PATH ?? "family_dinners_master.sqlite",
);
const backupDirectory = resolve(process.cwd(), "backups");
const result = await migrateRecipeSchema(databasePath, backupDirectory);

if (result.alreadyMigrated) {
  console.log(`Recipe schema already contains ${result.recipesCreated} recipes; no changes made.`);
} else {
  console.log(`Created ${result.recipesCreated} recipes.`);
  console.log(`Linked ${result.mainComponentsCreated} main components.`);
  console.log(`Linked ${result.sideComponentsCreated} side components.`);
  console.log(`Backup: ${result.backupPath}`);
}
