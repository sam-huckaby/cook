import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { basename, join } from "node:path";

export type DishRole = "main" | "side" | "both";

export async function migrateRecipeRoles(databasePath: string, backupDirectory: string) {
  const db = new Database(databasePath);
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  try {
    const columns = db.prepare("PRAGMA table_info(recipes)").all() as Array<{ name: string }>;
    if (columns.some((column) => column.name === "dish_role")) {
      return { alreadyMigrated: true, backupPath: null, classified: 0 };
    }

    mkdirSync(backupDirectory, { recursive: true });
    const stamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
    const random = Math.random().toString(36).slice(2, 8);
    const backupPath = join(backupDirectory, `${basename(databasePath, ".sqlite")}-pre-dish-roles-${stamp}-${random}.sqlite`);
    await db.backup(backupPath);

    const classified = db.transaction(() => {
      db.exec("ALTER TABLE recipes ADD COLUMN dish_role TEXT CHECK (dish_role IN ('main', 'side', 'both'))");
      return db.prepare(`UPDATE recipes SET dish_role = CASE
        WHEN EXISTS (SELECT 1 FROM plan_entry_components c WHERE c.recipe_id = recipes.recipe_id AND c.role = 'main')
         AND EXISTS (SELECT 1 FROM plan_entry_components c WHERE c.recipe_id = recipes.recipe_id AND c.role = 'side') THEN 'both'
        WHEN EXISTS (SELECT 1 FROM plan_entry_components c WHERE c.recipe_id = recipes.recipe_id AND c.role = 'main') THEN 'main'
        WHEN EXISTS (SELECT 1 FROM plan_entry_components c WHERE c.recipe_id = recipes.recipe_id AND c.role = 'side') THEN 'side'
        ELSE NULL END
        WHERE EXISTS (SELECT 1 FROM plan_entry_components c WHERE c.recipe_id = recipes.recipe_id AND c.role IN ('main', 'side'))`).run().changes;
    })();
    return { alreadyMigrated: false, backupPath, classified };
  } finally {
    db.close();
  }
}

export function assertRecipeRoles(db: Database.Database) {
  const columns = db.prepare("PRAGMA table_info(recipes)").all() as Array<{ name: string }>;
  if (!columns.some((column) => column.name === "dish_role")) {
    throw new Error("Recipe roles are missing. Run `npm run migrate:roles` first.");
  }
}
