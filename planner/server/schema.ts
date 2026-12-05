import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { basename, join } from "node:path";

const schema = `
  CREATE TABLE IF NOT EXISTS planner_plans (
    plan_id TEXT PRIMARY KEY,
    start_date TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    reused_legacy_plan_id TEXT REFERENCES plans(plan_id)
  );
  CREATE TABLE IF NOT EXISTS planner_days (
    day_id INTEGER PRIMARY KEY AUTOINCREMENT,
    plan_id TEXT NOT NULL REFERENCES planner_plans(plan_id) ON DELETE CASCADE,
    plan_date TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 1),
    UNIQUE(plan_id, position),
    UNIQUE(plan_id, plan_date)
  );
  CREATE TABLE IF NOT EXISTS planner_day_recipes (
    day_recipe_id INTEGER PRIMARY KEY AUTOINCREMENT,
    day_id INTEGER NOT NULL REFERENCES planner_days(day_id) ON DELETE CASCADE,
    recipe_id TEXT REFERENCES recipes(recipe_id) ON DELETE SET NULL,
    role TEXT NOT NULL CHECK (role IN ('main', 'side')),
    position INTEGER NOT NULL CHECK (position >= 1),
    recipe_name_snapshot TEXT NOT NULL,
    ingredients_snapshot TEXT NOT NULL DEFAULT '[]',
    rating INTEGER CHECK (rating IS NULL OR rating BETWEEN 1 AND 5),
    dealt_experience_status TEXT CHECK (dealt_experience_status IN ('known', 'untried')),
    UNIQUE(day_id, role, position)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_planner_one_main
    ON planner_day_recipes(day_id) WHERE role = 'main';
  CREATE TABLE IF NOT EXISTS planner_legacy_plan_metadata (
    plan_id TEXT PRIMARY KEY REFERENCES plans(plan_id) ON DELETE CASCADE,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS planner_shopping_checks (
    plan_id TEXT NOT NULL,
    item_key TEXT NOT NULL,
    PRIMARY KEY (plan_id, item_key)
  );
  CREATE INDEX IF NOT EXISTS idx_planner_days_plan ON planner_days(plan_id, position);
  CREATE INDEX IF NOT EXISTS idx_planner_recipes_day ON planner_day_recipes(day_id, role, position);
`;

export async function migratePlannerSchema(databasePath: string, backupDirectory: string) {
  const db = new Database(databasePath);
  db.pragma("foreign_keys = ON");
  try {
    const exists = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'planner_plans'").get());
    let backupPath: string | null = null;
    if (!exists) {
      mkdirSync(backupDirectory, { recursive: true });
      const stamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
      backupPath = join(backupDirectory, `${basename(databasePath, ".sqlite")}-pre-planner-${stamp}.sqlite`);
      await db.backup(backupPath);
    }
    db.transaction(() => {
      db.exec(schema);
      // Legacy scans have no creation date. Date them once at planner migration time.
      db.prepare(`INSERT OR IGNORE INTO planner_legacy_plan_metadata (plan_id, created_at)
        SELECT plan_id, datetime('now') FROM plans`).run();
    })();
    return { alreadyMigrated: exists, backupPath };
  } finally { db.close(); }
}

export function assertPlannerSchema(db: Database.Database) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'planner_plans'").get()) {
    throw new Error("Planner schema is missing. Run `npm run migrate` first.");
  }
}
