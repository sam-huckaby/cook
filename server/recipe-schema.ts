import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { basename, join } from "node:path";

export type MigrationResult = {
  alreadyMigrated: boolean;
  recipesCreated: number;
  mainComponentsCreated: number;
  sideComponentsCreated: number;
  backupPath: string | null;
};

const recipeSchema = `
  CREATE TABLE IF NOT EXISTS recipes (
    recipe_id TEXT PRIMARY KEY,
    name TEXT NOT NULL COLLATE NOCASE UNIQUE,
    normalization_status TEXT,
    notes TEXT
  );
  CREATE TABLE IF NOT EXISTS plan_entry_components (
    entry_id TEXT NOT NULL REFERENCES plan_entries(entry_id) ON DELETE CASCADE,
    recipe_id TEXT NOT NULL REFERENCES recipes(recipe_id),
    role TEXT NOT NULL CHECK (role IN ('main', 'side')),
    position INTEGER NOT NULL CHECK (position >= 1),
    PRIMARY KEY (entry_id, role, position),
    UNIQUE (entry_id, recipe_id, role)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_entry_one_main
    ON plan_entry_components(entry_id) WHERE role = 'main';
  CREATE INDEX IF NOT EXISTS idx_components_recipe
    ON plan_entry_components(recipe_id, entry_id);
`;

function backupName(databasePath: string) {
  const stamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
  const random = Math.random().toString(36).slice(2, 8);
  return `${basename(databasePath, ".sqlite")}-pre-recipes-${stamp}-${random}.sqlite`;
}

export async function migrateRecipeSchema(
  databasePath: string,
  backupDirectory: string,
): Promise<MigrationResult> {
  const db = new Database(databasePath);
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");

  try {
    const recipesTable = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'recipes'")
      .get();
    if (recipesTable) {
      const count = db.prepare("SELECT COUNT(*) AS count FROM recipes").get() as { count: number };
      if (count.count > 0) {
        return {
          alreadyMigrated: true,
          recipesCreated: count.count,
          mainComponentsCreated: 0,
          sideComponentsCreated: 0,
          backupPath: null,
        };
      }
    }

    mkdirSync(backupDirectory, { recursive: true });
    const backupPath = join(backupDirectory, backupName(databasePath));
    await db.backup(backupPath);

    let recipesCreated = 0;
    let mainComponentsCreated = 0;
    let sideComponentsCreated = 0;

    const migrate = db.transaction(() => {
      db.exec(recipeSchema);

      const meals = db
        .prepare(
          "SELECT meal_id AS mealId, standard_name AS name, normalization_status AS status FROM meals ORDER BY meal_id",
        )
        .all() as Array<{ mealId: string; name: string; status: string | null }>;
      const entries = db
        .prepare(
          "SELECT entry_id AS entryId, meal_id AS mealId, sides FROM plan_entries ORDER BY entry_id",
        )
        .all() as Array<{ entryId: string; mealId: string | null; sides: string | null }>;

      const recipesByName = new Map<string, string>();
      const recipesByMeal = new Map<string, string>();
      let nextId = 1;
      const insertRecipe = db.prepare(
        "INSERT INTO recipes (recipe_id, name, normalization_status) VALUES (?, ?, ?)",
      );

      const getOrCreateRecipe = (name: string, status = "provisional") => {
        const key = name.trim().toLocaleLowerCase();
        const existing = recipesByName.get(key);
        if (existing) return existing;
        const recipeId = `R${String(nextId++).padStart(4, "0")}`;
        insertRecipe.run(recipeId, name.trim(), status);
        recipesByName.set(key, recipeId);
        recipesCreated += 1;
        return recipeId;
      };

      for (const meal of meals) {
        recipesByMeal.set(
          meal.mealId,
          getOrCreateRecipe(meal.name, meal.status ?? "provisional"),
        );
      }

      const insertComponent = db.prepare(
        `INSERT OR IGNORE INTO plan_entry_components
          (entry_id, recipe_id, role, position) VALUES (?, ?, ?, ?)`,
      );

      for (const entry of entries) {
        if (entry.mealId) {
          const mainRecipeId = recipesByMeal.get(entry.mealId);
          if (mainRecipeId) {
            mainComponentsCreated += Number(
              insertComponent.run(entry.entryId, mainRecipeId, "main", 1).changes,
            );
          }
        }

        const seenSides = new Set<string>();
        const sides = entry.sides?.split(";").map((side) => side.trim()).filter(Boolean) ?? [];
        let position = 1;
        for (const side of sides) {
          const recipeId = getOrCreateRecipe(side);
          if (seenSides.has(recipeId)) continue;
          seenSides.add(recipeId);
          sideComponentsCreated += Number(
            insertComponent.run(entry.entryId, recipeId, "side", position).changes,
          );
          position += 1;
        }
      }
    });

    migrate();
    return {
      alreadyMigrated: false,
      recipesCreated,
      mainComponentsCreated,
      sideComponentsCreated,
      backupPath,
    };
  } finally {
    db.close();
  }
}

export function assertRecipeSchema(db: Database.Database) {
  const recipesTable = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'recipes'")
    .get();
  const componentsTable = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'plan_entry_components'")
    .get();
  if (!recipesTable || !componentsTable) {
    throw new Error("Recipe schema is missing. Run `npm run migrate` first.");
  }
}
