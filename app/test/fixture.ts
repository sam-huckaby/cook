import Database from "better-sqlite3";
import { join } from "node:path";
import { migrateRecipeSchema } from "../../server/recipe-schema";
import { migrateRecipeContentSchema } from "../../server/recipe-content-schema";
import { migrateRecipeRoles } from "../../server/recipe-role-schema";
import { migratePlannerSchema } from "../../planner/server/schema";

export async function fixture(directory: string) {
  const path = join(directory, "catalog.sqlite");
  const backups = join(directory, "backups");
  const db = new Database(path);
  db.exec(`
    CREATE TABLE plans (plan_id TEXT PRIMARY KEY, batch_id TEXT NOT NULL, source_file TEXT NOT NULL, source_page INTEGER NOT NULL, group_label TEXT, plan_type TEXT, grouping_basis TEXT NOT NULL, notes TEXT);
    CREATE TABLE meals (meal_id TEXT PRIMARY KEY, standard_name TEXT UNIQUE NOT NULL, normalization_status TEXT);
    CREATE TABLE plan_entries (entry_id TEXT PRIMARY KEY, plan_id TEXT NOT NULL REFERENCES plans(plan_id), source_page INTEGER NOT NULL, sequence_in_plan INTEGER NOT NULL, day_of_week TEXT, original_text TEXT, meal_id TEXT REFERENCES meals(meal_id), standard_name TEXT, sides TEXT, entry_type TEXT NOT NULL, review_status TEXT, review_note TEXT);
    INSERT INTO meals VALUES ('M0001', 'Apple pie', 'normalized'), ('M0002', 'Pasta', 'normalized');
    INSERT INTO plans VALUES ('P1','B1','test.pdf',1,'Menu','menu','same_plan',NULL);
    INSERT INTO plan_entries VALUES ('E1','P1',1,1,'Monday','Apple pie','M0001','Apple pie',NULL,'planned_meal',NULL,NULL);
    INSERT INTO plan_entries VALUES ('E2','P1',1,2,'Tuesday','Pasta','M0002','Pasta',NULL,'planned_meal',NULL,NULL);
  `);
  db.close();
  await migrateRecipeSchema(path, backups);
  await migrateRecipeContentSchema(path, backups);
  await migrateRecipeRoles(path, backups);
  await migratePlannerSchema(path, backups);
  return { path, backups };
}
