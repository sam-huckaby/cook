import { resolve } from "node:path";
import { migrateRecipeContentSchema } from "./recipe-content-schema";

const databasePath = resolve(
  process.cwd(),
  process.env.DATABASE_PATH ?? "family_dinners_master.sqlite",
);
const backupDirectory = resolve(process.cwd(), "backups");
const result = await migrateRecipeContentSchema(databasePath, backupDirectory);

console.log(`Created ${result.detailsCreated} recipe detail records.`);
if (result.backupPath) console.log(`Backup: ${result.backupPath}`);
else console.log("Content schema already exists; no schema backup was needed.");
