import Database from "better-sqlite3";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../server/app";
import { Catalog } from "../server/catalog";
import { migrateRecipeContentSchema } from "../server/recipe-content-schema";
import { migrateRecipeSchema } from "../server/recipe-schema";
import { migrateRecipeRoles } from "../server/recipe-role-schema";

let directory: string;
let databasePath: string;
let backupDirectory: string;
let catalog: Catalog;

function seedLegacyDatabase(path: string) {
  const db = new Database(path);
  db.exec(`
    CREATE TABLE plans (
      plan_id TEXT PRIMARY KEY,
      batch_id TEXT NOT NULL,
      source_file TEXT NOT NULL,
      source_page INTEGER NOT NULL,
      group_label TEXT,
      plan_type TEXT,
      grouping_basis TEXT NOT NULL,
      notes TEXT
    );
    CREATE TABLE meals (
      meal_id TEXT PRIMARY KEY,
      standard_name TEXT UNIQUE NOT NULL,
      normalization_status TEXT
    );
    CREATE TABLE plan_entries (
      entry_id TEXT PRIMARY KEY,
      plan_id TEXT NOT NULL REFERENCES plans(plan_id),
      source_page INTEGER NOT NULL,
      sequence_in_plan INTEGER NOT NULL,
      day_of_week TEXT,
      original_text TEXT,
      meal_id TEXT REFERENCES meals(meal_id),
      standard_name TEXT,
      sides TEXT,
      entry_type TEXT NOT NULL,
      review_status TEXT,
      review_note TEXT,
      UNIQUE(plan_id, sequence_in_plan)
    );
    INSERT INTO plans VALUES ('P1', 'B1', 'Plans.pdf', 1, 'A', 'menu', 'same_plan', NULL);
    INSERT INTO meals VALUES
      ('M0001', 'Dinner out', 'provisional'),
      ('M0002', 'Birthday party', 'provisional'),
      ('M0003', 'Tacos', 'provisional');
    INSERT INTO plan_entries VALUES
      ('E1', 'P1', 1, 1, 'Monday', 'At a friend birthday', 'M0002', 'Birthday party', NULL, 'event', 'needs_review', 'Dinner away'),
      ('E2', 'P1', 1, 2, 'Tuesday', 'Birthday dinner', 'M0002', 'Birthday party', NULL, 'planned_meal', 'transcribed', NULL),
      ('E3', 'P1', 1, 3, 'Wednesday', 'Tacos with a feast', 'M0003', 'Tacos', 'Salad; corn; beans; rolls', 'planned_meal', 'transcribed', NULL);
  `);
  db.close();
}

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "supper-index-"));
  databasePath = join(directory, "catalog.sqlite");
  backupDirectory = join(directory, "backups");
  seedLegacyDatabase(databasePath);
  await migrateRecipeSchema(databasePath, backupDirectory);
  await migrateRecipeContentSchema(databasePath, backupDirectory);
  await migrateRecipeRoles(databasePath, backupDirectory);
  catalog = new Catalog(databasePath, backupDirectory);
});

afterEach(() => {
  catalog.close();
  rmSync(directory, { recursive: true, force: true });
});

describe("recipe catalog migration", () => {
  it("preserves every ordered side and creates a pre-migration backup", async () => {
    const app = createApp(catalog);
    const response = await request(app).get("/api/recipes/R0003/entries").expect(200);
    expect(response.body.entries[0]).toMatchObject({
      entryId: "E3",
      main: { recipeId: "R0003", name: "Tacos" },
      sides: [
        { name: "Salad" },
        { name: "corn" },
        { name: "beans" },
        { name: "rolls" },
      ],
      legacySides: "Salad; corn; beans; rolls",
    });
    expect(existsSync(backupDirectory)).toBe(true);
    expect(readdirSync(backupDirectory)).toHaveLength(3);
  });

  it("is idempotent after recipes have been migrated", async () => {
    catalog.close();
    const result = await migrateRecipeSchema(databasePath, backupDirectory);
    expect(result.alreadyMigrated).toBe(true);
    expect(readdirSync(backupDirectory)).toHaveLength(3);
    catalog = new Catalog(databasePath, backupDirectory);
  });
});

describe("dish classification migration", () => {
  it("classifies recorded main/side use, leaves unused dishes unclassified, and runs once", async () => {
    const app = createApp(catalog);
    const recipes = (await request(app).get("/api/recipes").expect(200)).body.recipes as Array<{ recipeId: string; name: string; dishRole: string | null }>;
    expect(recipes.find((recipe) => recipe.name === "Tacos")?.dishRole).toBe("main");
    expect(recipes.find((recipe) => recipe.name === "Salad")?.dishRole).toBe("side");
    expect(recipes.find((recipe) => recipe.name === "Dinner out")?.dishRole).toBeNull();
    const result = await migrateRecipeRoles(databasePath, backupDirectory);
    expect(result.alreadyMigrated).toBe(true);
    expect(readdirSync(backupDirectory)).toHaveLength(3);
  });

  it("backfills both when a recipe appeared as a main and a side", async () => {
    const otherPath = join(directory, "mixed-use.sqlite");
    seedLegacyDatabase(otherPath);
    await migrateRecipeSchema(otherPath, backupDirectory);
    const db = new Database(otherPath);
    db.prepare("INSERT INTO plan_entry_components (entry_id, recipe_id, role, position) VALUES ('E1', 'R0003', 'side', 1)").run();
    db.close();
    const result = await migrateRecipeRoles(otherPath, backupDirectory);
    expect(result.classified).toBe(6);
    const migrated = new Database(otherPath);
    expect(migrated.prepare("SELECT dish_role AS dishRole FROM recipes WHERE recipe_id = 'R0003'").get()).toEqual({ dishRole: "both" });
    expect(() => migrated.prepare("UPDATE recipes SET dish_role = 'dessert' WHERE recipe_id = 'R0003'").run()).toThrow();
    migrated.close();
  });
});

describe("recipe catalog API", () => {
  it("creates a conventionally numbered recipe and blocks case-insensitive duplicates", async () => {
    const app = createApp(catalog);
    const created = await request(app)
      .post("/api/recipes")
      .send({ name: "Cranberry sauce", normalizationStatus: "normalized", notes: null, dishRole: "both" })
      .expect(201);

    expect(created.body.recipe).toMatchObject({
      recipeId: "R0008",
      name: "Cranberry sauce",
      normalizationStatus: "normalized",
      dishRole: "both",
      usageCount: 0,
    });
    await request(app)
      .post("/api/recipes")
      .send({ name: "cranberry SAUCE", normalizationStatus: "provisional", notes: null, dishRole: "side" })
      .expect(409);
    await request(app).post("/api/recipes").send({ name: "No role" }).expect(400);
    await request(app).post("/api/recipes").send({ name: "Bad role", dishRole: "snack" }).expect(400);
  });

  it("renames a recipe without changing preserved legacy transcription fields", async () => {
    const app = createApp(catalog);
    await request(app)
      .patch("/api/recipes/R0003")
      .send({ name: "Taco Night", normalizationStatus: "normalized", notes: "Family favorite", dishRole: "both" })
      .expect(200);

    const db = new Database(databasePath, { readonly: true });
    const legacy = db.prepare("SELECT meal_id, standard_name, sides FROM plan_entries WHERE entry_id = 'E3'").get();
    const recipe = db.prepare("SELECT name, notes, dish_role AS dishRole FROM recipes WHERE recipe_id = 'R0003'").get();
    db.close();
    expect(legacy).toEqual({ meal_id: "M0003", standard_name: "Tacos", sides: "Salad; corn; beans; rolls" });
    expect(recipe).toEqual({ name: "Taco Night", notes: "Family favorite", dishRole: "both" });
    await request(app).patch("/api/recipes/R0003").send({ name: "Taco Night", dishRole: "snack" }).expect(400);
  });

  it("merges recipes across main and side roles and creates a backup", async () => {
    const app = createApp(catalog);
    const response = await request(app)
      .post("/api/recipes/merge")
      .send({ sourceRecipeIds: ["R0002"], targetRecipeId: "R0001" })
      .expect(200);

    expect(response.body).toMatchObject({ replacedRecipeCount: 1, updatedEntryCount: 2 });
    const db = new Database(databasePath, { readonly: true });
    expect(db.prepare("SELECT * FROM recipes WHERE recipe_id = 'R0002'").get()).toBeUndefined();
    expect(db.prepare("SELECT COUNT(*) AS count FROM plan_entry_components WHERE recipe_id = 'R0001'").get()).toEqual({ count: 2 });
    db.close();
    expect(readdirSync(backupDirectory)).toHaveLength(4);
  });

  it("combines classifications on merge without changing archived component roles", async () => {
    const app = createApp(catalog);
    const salad = catalog.listRecipes().find((recipe) => recipe.name === "Salad")!;
    const merged = await request(app).post("/api/recipes/merge")
      .send({ sourceRecipeIds: [salad.recipeId], targetRecipeId: "R0003" }).expect(200);
    expect(merged.body.target.dishRole).toBe("both");
    const detail = await request(app).get("/api/recipes/R0003").expect(200);
    expect(detail.body.recipe.dishRole).toBe("both");
    const entries = await request(app).get("/api/recipes/R0003/entries").expect(200);
    expect(entries.body.entries[0].main).toMatchObject({ recipeId: "R0003", name: "Tacos" });
    expect(entries.body.entries[0].sides.some((side: { name: string }) => side.name === "Salad")).toBe(false);
  });

  it("reassigns selected recipe occurrences while preserving their roles", async () => {
    const app = createApp(catalog);
    const response = await request(app)
      .post("/api/entries/reassign")
      .send({ entryIds: ["E1"], sourceRecipeId: "R0002", targetRecipeId: "R0001" })
      .expect(200);

    expect(response.body.updatedEntryCount).toBe(1);
    const db = new Database(databasePath, { readonly: true });
    const rows = db.prepare("SELECT entry_id, recipe_id, role FROM plan_entry_components WHERE entry_id IN ('E1', 'E2') AND role = 'main' ORDER BY entry_id").all();
    db.close();
    expect(rows).toEqual([
      { entry_id: "E1", recipe_id: "R0001", role: "main" },
      { entry_id: "E2", recipe_id: "R0002", role: "main" },
    ]);
  });

  it("saves an unlimited ordered side list", async () => {
    const app = createApp(catalog);
    const recipes = (await request(app).get("/api/recipes").expect(200)).body.recipes as RecipeResponse[];
    const sideIds = ["Salad", "corn", "beans", "rolls"].map(
      (name) => recipes.find((recipe) => recipe.name === name)!.recipeId,
    );
    await request(app)
      .patch("/api/entries/E3")
      .send({
        dayOfWeek: "Thursday",
        originalText: "Tacos with a feast",
        mainRecipeId: "R0003",
        sideRecipeIds: [...sideIds, "R0001"],
        entryType: "planned_meal",
        reviewStatus: "transcribed",
        reviewNote: null,
      })
      .expect(200)
      .expect(({ body }) => {
        expect(body.entry.sides.map((side: { recipeId: string }) => side.recipeId)).toEqual([
          ...sideIds,
          "R0001",
        ]);
      });
  });

  it("guards referenced recipes and permits deletion after their entry is removed", async () => {
    const app = createApp(catalog);
    await request(app).delete("/api/recipes/R0003").expect(409);
    await request(app).delete("/api/entries/E3").expect(204);
    await request(app).delete("/api/recipes/R0003").expect(204);

    const db = new Database(databasePath, { readonly: true });
    expect(db.prepare("SELECT * FROM recipes WHERE recipe_id = 'R0003'").get()).toBeUndefined();
    db.close();
    expect(readdirSync(backupDirectory)).toHaveLength(5);
  });

  it("stores structured recipe content in order", async () => {
    const app = createApp(catalog);
    const content = {
      kind: "prepared_dish",
      contentStatus: "researched_draft",
      description: "A practical taco dinner.",
      yieldText: "6 servings",
      prepMinutes: 15,
      cookMinutes: 20,
      sourceName: "Example Kitchen",
      sourceUrl: "https://example.com/tacos",
      sourceAccessedAt: "2026-10-01",
      adaptationNotes: "Scaled for six.",
      tags: ["tacos", "weeknight"],
      ingredientSections: [{
        name: "Filling",
        ingredients: [
          { quantity: "1 1/2", unit: "lb", item: "ground beef", preparation: null, optional: false },
          { quantity: "12", unit: null, item: "tortillas", preparation: "warmed", optional: false },
        ],
      }],
      instructionSections: [{ name: null, steps: ["Brown the beef.", "Fill the tortillas."] }],
    };
    await request(app).put("/api/recipes/R0003/content").send(content).expect(200);
    const response = await request(app).get("/api/recipes/R0003").expect(200);
    expect(response.body.recipe).toMatchObject(content);
  });

  it("blocks a merge when both recipes contain authored content", async () => {
    const app = createApp(catalog);
    const content = {
      kind: "simple_preparation",
      contentStatus: "verified",
      description: "Reviewed content.",
      yieldText: "6 servings",
      prepMinutes: 5,
      cookMinutes: 10,
      sourceName: null,
      sourceUrl: null,
      sourceAccessedAt: null,
      adaptationNotes: null,
      tags: [],
      ingredientSections: [{ name: null, ingredients: [{ quantity: "1", unit: "lb", item: "food", preparation: null, optional: false }] }],
      instructionSections: [{ name: null, steps: ["Cook it."] }],
    };
    await request(app).put("/api/recipes/R0001/content").send(content).expect(200);
    await request(app).put("/api/recipes/R0002/content").send(content).expect(200);
    await request(app)
      .post("/api/recipes/merge")
      .send({ sourceRecipeIds: ["R0002"], targetRecipeId: "R0001" })
      .expect(409);
  });

  it("transfers the only populated recipe content into an empty merge target", async () => {
    const app = createApp(catalog);
    const content = {
      kind: "simple_preparation",
      contentStatus: "researched_draft",
      description: "A useful baseline.",
      yieldText: "6 servings",
      prepMinutes: 5,
      cookMinutes: 10,
      sourceName: "Example Kitchen",
      sourceUrl: "https://example.com/baseline",
      sourceAccessedAt: "2026-10-01",
      adaptationNotes: null,
      tags: ["quick"],
      ingredientSections: [{ name: null, ingredients: [{ quantity: "1", unit: "lb", item: "food", preparation: null, optional: false }] }],
      instructionSections: [{ name: null, steps: ["Cook it."] }],
    };
    await request(app).put("/api/recipes/R0002/content").send(content).expect(200);
    await request(app)
      .post("/api/recipes/merge")
      .send({ sourceRecipeIds: ["R0002"], targetRecipeId: "R0001" })
      .expect(200);
    const response = await request(app).get("/api/recipes/R0001").expect(200);
    expect(response.body.recipe).toMatchObject(content);
  });
});

type RecipeResponse = { recipeId: string; name: string };
