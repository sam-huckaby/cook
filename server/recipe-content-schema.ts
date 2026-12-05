import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { basename, join } from "node:path";

export const recipeContentSchema = `
  CREATE TABLE IF NOT EXISTS recipe_details (
    recipe_id TEXT PRIMARY KEY REFERENCES recipes(recipe_id) ON DELETE CASCADE,
    kind TEXT NOT NULL DEFAULT 'prepared_dish'
      CHECK (kind IN ('prepared_dish', 'simple_preparation', 'collection', 'placeholder')),
    content_status TEXT NOT NULL DEFAULT 'empty'
      CHECK (content_status IN ('empty', 'researched_draft', 'verified')),
    experience_status TEXT NOT NULL DEFAULT 'known'
      CHECK (experience_status IN ('known', 'untried')),
    description TEXT,
    yield_text TEXT,
    prep_minutes INTEGER CHECK (prep_minutes IS NULL OR prep_minutes >= 0),
    cook_minutes INTEGER CHECK (cook_minutes IS NULL OR cook_minutes >= 0),
    source_name TEXT,
    source_url TEXT,
    source_accessed_at TEXT,
    adaptation_notes TEXT,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS recipe_ingredients (
    ingredient_id INTEGER PRIMARY KEY AUTOINCREMENT,
    recipe_id TEXT NOT NULL REFERENCES recipes(recipe_id) ON DELETE CASCADE,
    section_name TEXT,
    section_position INTEGER NOT NULL CHECK (section_position >= 1),
    position INTEGER NOT NULL CHECK (position >= 1),
    quantity TEXT,
    unit TEXT,
    item TEXT NOT NULL,
    preparation TEXT,
    optional INTEGER NOT NULL DEFAULT 0 CHECK (optional IN (0, 1)),
    UNIQUE (recipe_id, section_position, position)
  );
  CREATE INDEX IF NOT EXISTS idx_recipe_ingredients_recipe
    ON recipe_ingredients(recipe_id, section_position, position);
  CREATE TABLE IF NOT EXISTS recipe_instructions (
    instruction_id INTEGER PRIMARY KEY AUTOINCREMENT,
    recipe_id TEXT NOT NULL REFERENCES recipes(recipe_id) ON DELETE CASCADE,
    section_name TEXT,
    section_position INTEGER NOT NULL CHECK (section_position >= 1),
    position INTEGER NOT NULL CHECK (position >= 1),
    instruction TEXT NOT NULL,
    UNIQUE (recipe_id, section_position, position)
  );
  CREATE INDEX IF NOT EXISTS idx_recipe_instructions_recipe
    ON recipe_instructions(recipe_id, section_position, position);
  CREATE TABLE IF NOT EXISTS recipe_tags (
    recipe_id TEXT NOT NULL REFERENCES recipes(recipe_id) ON DELETE CASCADE,
    tag TEXT NOT NULL COLLATE NOCASE,
    position INTEGER NOT NULL CHECK (position >= 1),
    PRIMARY KEY (recipe_id, tag),
    UNIQUE (recipe_id, position)
  );
  CREATE TABLE IF NOT EXISTS pinterest_recipe_imports (
    pin_id TEXT PRIMARY KEY,
    recipe_id TEXT NOT NULL REFERENCES recipes(recipe_id) ON DELETE CASCADE,
    pinterest_url TEXT NOT NULL,
    destination_url TEXT,
    original_destination_url TEXT,
    image_url TEXT,
    pin_title TEXT,
    pin_description TEXT,
    source_status TEXT NOT NULL,
    mapping_status TEXT NOT NULL
      CHECK (mapping_status IN ('matched_existing', 'created', 'duplicate')),
    match_method TEXT NOT NULL,
    imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_pinterest_imports_recipe
    ON pinterest_recipe_imports(recipe_id, pin_id);
`;

function backupName(databasePath: string) {
  const stamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
  const random = Math.random().toString(36).slice(2, 8);
  return `${basename(databasePath, ".sqlite")}-pre-content-${stamp}-${random}.sqlite`;
}

export async function migrateRecipeContentSchema(
  databasePath: string,
  backupDirectory: string,
) {
  const db = new Database(databasePath);
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  try {
    const exists = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'recipe_details'")
      .get();
    const columns = exists
      ? db.prepare("PRAGMA table_info(recipe_details)").all() as Array<{ name: string }>
      : [];
    const hasExperienceStatus = columns.some((column) => column.name === "experience_status");
    const hasPinterestImports = Boolean(db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'pinterest_recipe_imports'")
      .get());
    const schemaComplete = Boolean(exists) && hasExperienceStatus && hasPinterestImports;
    let backupPath: string | null = null;
    if (!schemaComplete) {
      mkdirSync(backupDirectory, { recursive: true });
      backupPath = join(backupDirectory, backupName(databasePath));
      await db.backup(backupPath);
    }

    const apply = db.transaction(() => {
      if (exists && !hasExperienceStatus) {
        db.exec(`ALTER TABLE recipe_details ADD COLUMN experience_status TEXT NOT NULL DEFAULT 'known'
          CHECK (experience_status IN ('known', 'untried'))`);
      }
      db.exec(recipeContentSchema);
      return db
        .prepare(
          `INSERT INTO recipe_details (recipe_id)
           SELECT recipe_id FROM recipes
           WHERE recipe_id NOT IN (SELECT recipe_id FROM recipe_details)`,
        )
        .run().changes;
    });
    const detailsCreated = apply();
    return { alreadyMigrated: schemaComplete, detailsCreated, backupPath };
  } finally {
    db.close();
  }
}

export function assertRecipeContentSchema(db: Database.Database) {
  const table = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'recipe_details'")
    .get();
  if (!table) throw new Error("Recipe content schema is missing. Run `npm run migrate:content` first.");
}
