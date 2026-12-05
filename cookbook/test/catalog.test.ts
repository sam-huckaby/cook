import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { afterAll, expect, it } from "vitest";
import { createApp } from "../server/app";
import { CookbookCatalog } from "../server/catalog";

const directory = mkdtempSync(join(tmpdir(), "cookbook-test-"));
const file = join(directory, "catalog.sqlite");
const db = new Database(file);
db.exec(`
  CREATE TABLE recipes (recipe_id TEXT PRIMARY KEY, name TEXT NOT NULL);
  CREATE TABLE recipe_details (recipe_id TEXT PRIMARY KEY, kind TEXT, content_status TEXT,
    description TEXT, yield_text TEXT, prep_minutes INTEGER, cook_minutes INTEGER, source_name TEXT, source_url TEXT);
  CREATE TABLE recipe_ingredients (recipe_id TEXT, section_name TEXT, section_position INTEGER,
    position INTEGER, quantity TEXT, unit TEXT, item TEXT, preparation TEXT, optional INTEGER);
  CREATE TABLE recipe_instructions (recipe_id TEXT, section_name TEXT, section_position INTEGER,
    position INTEGER, instruction TEXT);
  INSERT INTO recipes VALUES ('R1', 'Apple pie'), ('R2', 'Dinner ideas');
  INSERT INTO recipe_details VALUES ('R1', 'prepared_dish', 'verified', 'A pie', '8 slices', 20, 45, 'Family', NULL);
  INSERT INTO recipe_details VALUES ('R2', 'collection', 'empty', 'A collection', NULL, NULL, NULL, NULL, NULL);
  INSERT INTO recipe_ingredients VALUES ('R1', 'Filling', 2, 2, '2', 'tsp', 'cinnamon', NULL, 1);
  INSERT INTO recipe_ingredients VALUES ('R1', 'Crust', 1, 1, '1', 'cup', 'flour', 'sifted', 0);
  INSERT INTO recipe_ingredients VALUES ('R1', 'Filling', 2, 1, '4', NULL, 'apples', NULL, 0);
  INSERT INTO recipe_instructions VALUES ('R1', 'Finish', 2, 1, 'Bake the pie.');
  INSERT INTO recipe_instructions VALUES ('R1', 'Prepare', 1, 2, 'Fill the crust.');
  INSERT INTO recipe_instructions VALUES ('R1', 'Prepare', 1, 1, 'Mix the filling.');
`);
db.close();
const catalog = new CookbookCatalog(file);
const app = createApp(catalog);

afterAll(() => { catalog.close(); rmSync(directory, { recursive: true, force: true }); });

it("lists the complete catalog, including collections without a method", async () => {
  const response = await request(app).get("/api/recipes").expect(200);
  expect(response.body.recipes).toEqual([
    expect.objectContaining({ recipeId: "R1", ingredientCount: 3, stepCount: 3 }),
    expect.objectContaining({ recipeId: "R2", kind: "collection", ingredientCount: 0, stepCount: 0 }),
  ]);
});

it("returns ordered ingredient and step sections, preserving optional ingredients", async () => {
  const response = await request(app).get("/api/recipes/R1").expect(200);
  expect(response.body.recipe.ingredientSections).toEqual([
    { name: "Crust", ingredients: [{ quantity: "1", unit: "cup", item: "flour", preparation: "sifted", optional: false }] },
    { name: "Filling", ingredients: [
      { quantity: "4", unit: null, item: "apples", preparation: null, optional: false },
      { quantity: "2", unit: "tsp", item: "cinnamon", preparation: null, optional: true },
    ] },
  ]);
  expect(response.body.recipe.instructionSections).toEqual([
    { name: "Prepare", steps: ["Mix the filling.", "Fill the crust."] },
    { name: "Finish", steps: ["Bake the pie."] },
  ]);
});

it("returns a clear 404 for a missing recipe", async () => {
  await request(app).get("/api/recipes/missing").expect(404, { error: "Recipe not found." });
});
