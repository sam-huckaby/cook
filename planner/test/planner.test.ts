import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../server/app";
import { PlannerCatalog } from "../server/catalog";
import { migratePlannerSchema } from "../server/schema";
import { migrateRecipeRoles } from "../../server/recipe-role-schema";
import { shoppingItems } from "../shared/shopping";
import { addDays, localToday, openPlans } from "../shared/open-plans";

let directory: string;
let databasePath: string;
let catalog: PlannerCatalog;
let currentDate: string;

function seed(path: string) {
  const db = new Database(path);
  db.exec(`
    CREATE TABLE plans (plan_id TEXT PRIMARY KEY, batch_id TEXT NOT NULL, source_file TEXT NOT NULL, source_page INTEGER NOT NULL, group_label TEXT, plan_type TEXT, grouping_basis TEXT NOT NULL, notes TEXT);
      CREATE TABLE recipes (recipe_id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE, normalization_status TEXT, notes TEXT, dish_role TEXT CHECK (dish_role IN ('main', 'side', 'both')));
     CREATE TABLE recipe_details (recipe_id TEXT PRIMARY KEY REFERENCES recipes(recipe_id), kind TEXT NOT NULL, content_status TEXT NOT NULL DEFAULT 'empty', experience_status TEXT NOT NULL);
    CREATE TABLE recipe_ingredients (ingredient_id INTEGER PRIMARY KEY, recipe_id TEXT NOT NULL REFERENCES recipes(recipe_id), section_name TEXT, section_position INTEGER NOT NULL, position INTEGER NOT NULL, quantity TEXT, unit TEXT, item TEXT NOT NULL, preparation TEXT, optional INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE plan_entries (entry_id TEXT PRIMARY KEY, plan_id TEXT NOT NULL REFERENCES plans(plan_id), source_page INTEGER NOT NULL, sequence_in_plan INTEGER NOT NULL, day_of_week TEXT, original_text TEXT, meal_id TEXT, standard_name TEXT, sides TEXT, entry_type TEXT NOT NULL, review_status TEXT, review_note TEXT);
    CREATE TABLE plan_entry_components (entry_id TEXT NOT NULL REFERENCES plan_entries(entry_id), recipe_id TEXT NOT NULL REFERENCES recipes(recipe_id), role TEXT NOT NULL, position INTEGER NOT NULL);
      INSERT INTO recipes (recipe_id, name, dish_role) VALUES ('R1', 'Tacos', 'main'), ('R2', 'Pasta', 'both'), ('R3', 'New soup', 'both'), ('R4', 'A collection', 'main'), ('R5', 'Salad', 'side'), ('R6', 'Unclassified', NULL), ('R7', 'Dinner out', 'main'), ('R8', 'Side placeholder', 'side'), ('R9', 'New category', 'main');
      INSERT INTO recipe_details (recipe_id, kind, experience_status) VALUES ('R1', 'prepared_dish', 'known'), ('R2', 'simple_preparation', 'known'), ('R3', 'prepared_dish', 'untried'), ('R4', 'collection', 'known'), ('R5', 'simple_preparation', 'known'), ('R6', 'prepared_dish', 'known'), ('R7', 'placeholder', 'known'), ('R8', 'placeholder', 'known'), ('R9', 'placeholder', 'untried');
    INSERT INTO recipe_ingredients (recipe_id,section_position,position,item) VALUES ('R1',1,1,'tortillas'), ('R2',1,1,'noodles'), ('R3',1,1,'broth');
    INSERT INTO plans VALUES ('P1', 'B1', 'archive.pdf', 1, 'Old menu', 'menu', 'same_plan', NULL);
    INSERT INTO plan_entries VALUES ('E1','P1',1,1,'Monday',NULL,NULL,NULL,NULL,'planned_meal',NULL,NULL);
    INSERT INTO plan_entry_components VALUES ('E1','R1','main',1), ('E1','R2','side',1);
  `);
  db.close();
}

beforeEach(async () => { currentDate = "2026-10-10"; directory = mkdtempSync(join(tmpdir(), "planner-")); databasePath = join(directory, "catalog.sqlite"); seed(databasePath); await migratePlannerSchema(databasePath, join(directory, "backups")); await migrateRecipeRoles(databasePath, join(directory, "backups")); catalog = new PlannerCatalog(databasePath, () => currentDate); });
afterEach(() => { catalog.close(); rmSync(directory, { recursive: true, force: true }); });

describe("meal planner", () => {
  it("keeps only current and future plans in chronological order, including plans that began earlier", () => {
    const past = catalog.createPlan("2026-10-10", 1);
    const future = catalog.createPlan("2026-10-20", 2);
    const ongoing = catalog.createPlan("2026-10-10", 3);
    const todayOnly = catalog.createPlan("2026-10-12", 1);
    const open = openPlans(catalog.listPlans(), "2026-10-12");
    expect(open.map((plan) => plan.id)).toEqual([ongoing.id, todayOnly.id, future.id]);
    expect(open[0].endDate).toBe("2026-10-12");
    expect(open.some((plan) => plan.id === past.id || plan.kind === "legacy")).toBe(false);
    expect(openPlans(catalog.listPlans(), "2026-10-21").map((plan) => plan.id)).toEqual([future.id]);
    expect(addDays("2026-10-10", 2)).toBe("2026-10-12");
    expect(localToday(new Date(2026, 9, 12, 23, 59))).toBe("2026-10-12");
  });

  it("requires the inclusive last day of new and reused plans to be today or later", async () => {
    const app = createApp(catalog);
    currentDate = "2026-10-15";
    const before = catalog.listPlans().length;
    await request(app).post("/api/plans").send({ startDate: "2026-10-10", dayCount: 5 }).expect(400);
    const endingToday = await request(app).post("/api/plans").send({ startDate: "2026-10-10", dayCount: 6 }).expect(201);
    expect(endingToday.body.plan.days.at(-1).date).toBe("2026-10-15");
    expect(catalog.listPlans()).toHaveLength(before + 1);
    await request(app).post("/api/plans/P1/reuse").send({ startDate: "2026-10-14" }).expect(400);
    await request(app).post(`/api/plans/${endingToday.body.plan.id}/reuse`).send({ startDate: "2026-10-09" }).expect(400);
    const reused = await request(app).post(`/api/plans/${endingToday.body.plan.id}/reuse`).send({ startDate: "2026-10-10" }).expect(201);
    expect(reused.body.plan.days.at(-1).date).toBe("2026-10-15");
    expect(catalog.listPlans()).toHaveLength(before + 2);
  });

  it("groups matching ingredients across recipes without losing their quantities or preparations", () => {
    const items = shoppingItems([{ recipes: [
      { name: "Tacos", ingredients: [{ item: " Red  onions ", quantity: "2", unit: null, preparation: "diced" }] },
      { name: "Soup", ingredients: [{ item: "red onions", quantity: "1", unit: "cup", preparation: "sliced" }] },
    ] }]);
    expect(items).toEqual([{ key: "red onions", name: "Red  onions", occurrences: [
      { recipeName: "Tacos", ingredient: { item: " Red  onions ", quantity: "2", unit: null, preparation: "diced" } },
      { recipeName: "Soup", ingredient: { item: "red onions", quantity: "1", unit: "cup", preparation: "sliced" } },
    ] }]);
  });

  it("adds the checklist table to an existing planner database", async () => {
    const db = new Database(databasePath);
    db.exec("DROP TABLE planner_shopping_checks");
    db.close();
    const migration = await migratePlannerSchema(databasePath, join(directory, "backups"));
    expect(migration.alreadyMigrated).toBe(true);
    expect(catalog.getPlan("P1").checkedIngredients).toEqual([]);
  });

  it("saves and clears pantry checks per plan, including archived menus", async () => {
    const app = createApp(catalog);
    const plan = catalog.reusePlan("P1", "2026-10-10");
    const other = catalog.reusePlan("P1", "2026-11-10");
    const check = (id: string, itemKey: string, checked: boolean) => request(app)
      .put(`/api/plans/${id}/shopping-check`).send({ itemKey, checked });
    await check(plan.id, "tortillas", true).expect(200);
    await check("P1", "noodles", true).expect(200);
    expect((await request(app).get(`/api/plans/${plan.id}`).expect(200)).body.plan.checkedIngredients).toEqual(["tortillas"]);
    expect((await request(app).get("/api/plans/P1").expect(200)).body.plan.checkedIngredients).toEqual(["noodles"]);
    expect(catalog.getPlan(other.id).checkedIngredients).toEqual([]);
    await check(plan.id, "noodles", true).expect(200);
    expect(catalog.getPlan(plan.id).checkedIngredients).toEqual(["noodles", "tortillas"]);
    await check(plan.id, "tortillas", false).expect(200);
    expect(catalog.getPlan(plan.id).checkedIngredients).toEqual(["noodles"]);
    await check(plan.id, "not in plan", true).expect(400);
    await check("missing", "tortillas", true).expect(404);
    await request(app).delete(`/api/plans/${plan.id}`).expect(204);
    const db = new Database(databasePath);
    expect(db.prepare("SELECT * FROM planner_shopping_checks WHERE plan_id = ?").all(plan.id)).toEqual([]);
    db.close();
  });

  it("offers only main-capable dishes and rejects a side or unclassified dish chosen directly", async () => {
    const app = createApp(catalog);
    const choices = await request(app).get("/api/recipes").expect(200);
    expect(choices.body.recipes.map((recipe: { recipeId: string }) => recipe.recipeId)).toEqual(["R7", "R9", "R3", "R2", "R1"]);
    expect(choices.body.recipes[0]).toMatchObject({ kind: "placeholder", dishRole: "main" });
    expect(choices.body.recipes[3]).toMatchObject({ dishRole: "both" });
    const plan = catalog.createPlan("2026-10-10", 3);
    expect(plan.days.map((day) => day.recipes[0]?.recipeId).filter(Boolean)).toEqual(expect.arrayContaining(["R1", "R2"]));
    await request(app).post(`/api/plans/${plan.id}/days/${plan.days[2].dayId}/recipe`).send({ recipeId: "R5" }).expect(400);
    await request(app).post(`/api/plans/${plan.id}/days/${plan.days[2].dayId}/recipe`).send({ recipeId: "R6" }).expect(400);
    await request(app).post(`/api/plans/${plan.id}/days/${plan.days[2].dayId}/recipe`).send({ recipeId: "R8" }).expect(400);
    await request(app).post(`/api/plans/${plan.id}/days/${plan.days[2].dayId}/recipe`).send({ recipeId: "R4" }).expect(400);
  });

  it("fills specific side slots, swaps and moves them, and leaves the main dish fixed", async () => {
    const app = createApp(catalog);
    const initial = catalog.createPlan("2026-10-10", 1);
    const plan = catalog.addRecipe(initial.id, Number(initial.days[0].dayId), "R7");
    const dayId = plan.days[0].dayId;
    const choices = await request(app).get("/api/recipes?role=side").expect(200);
    expect(choices.body.recipes.map((recipe: { recipeId: string }) => recipe.recipeId)).toEqual(["R3", "R2", "R5"]);
    const add = (recipeId: string, position: number) => request(app).post(`/api/plans/${plan.id}/days/${dayId}/sides`).send({ recipeId, position });
    const move = (from: number, to: number) => request(app).put(`/api/plans/${plan.id}/days/${dayId}/sides/order`).send({ from, to });
    await add("R5", 3).expect(200);
    await add("R2", 1).expect(200);
    const before = catalog.getPlan(plan.id).days[0].recipes.filter((recipe) => recipe.role === "side").map((recipe) => recipe.dayRecipeId);
    await move(3, 1).expect(200);
    expect(catalog.getPlan(plan.id).days[0].recipes.filter((recipe) => recipe.role === "side").map((recipe) => [recipe.recipeId, recipe.position])).toEqual([["R5", 1], ["R2", 3]]);
    expect(catalog.getPlan(plan.id).days[0].recipes.filter((recipe) => recipe.role === "side").map((recipe) => recipe.dayRecipeId)).toEqual(before.reverse());
    await move(3, 2).expect(200);
    const recipes = catalog.getPlan(plan.id).days[0].recipes;
    expect(recipes.filter((recipe) => recipe.role === "side").map((recipe) => [recipe.recipeId, recipe.position])).toEqual([["R5", 1], ["R2", 2]]);
    expect(recipes[0].role).toBe("main");
    await request(app).delete(`/api/plans/${plan.id}/days/${dayId}/sides/1`).expect(200);
    expect(catalog.getPlan(plan.id).days[0].recipes.filter((recipe) => recipe.role === "side").map((recipe) => recipe.position)).toEqual([2]);
    await move(1, 3).expect(404);
  });

  it("allows three sides, retains empty slot positions when a meal moves, and rejects a fourth", async () => {
    const app = createApp(catalog);
    const initial = catalog.createPlan("2026-10-10", 2);
    const plan = catalog.addRecipe(initial.id, Number(initial.days[0].dayId), "R7");
    catalog.clearDay(plan.id, Number(plan.days[1].dayId));
    const dayId = plan.days[0].dayId;
    for (const [position, recipeId] of ["R2", "R3", "R5"].entries()) {
      await request(app).post(`/api/plans/${plan.id}/days/${dayId}/sides`).send({ recipeId, position: position + 1 }).expect(200);
    }
    expect(catalog.getPlan(plan.id).days[0].recipes).toHaveLength(4);
    await request(app).post(`/api/plans/${plan.id}/days/${dayId}/sides`).send({ recipeId: "R5", position: 1 }).expect(400);
    await request(app).delete(`/api/plans/${plan.id}/days/${dayId}/sides/2`).expect(200);
    const response = await request(app).put(`/api/plans/${plan.id}/meal-order`).send({ dayIds: [plan.days[1].dayId, dayId] }).expect(200);
    expect(response.body.plan.days[1].recipes.filter((recipe: { role: string }) => recipe.role === "side").map((recipe: { position: number }) => recipe.position)).toEqual([1, 3]);
  });

  it("rejects invalid side choices, occupied slots, duplicates, and side edits on archives", async () => {
    const app = createApp(catalog);
    const initial = catalog.createPlan("2026-10-10", 2);
    catalog.addRecipe(initial.id, Number(initial.days[0].dayId), "R7");
    const plan = catalog.addRecipe(initial.id, Number(initial.days[1].dayId), "R7");
    const [first, second] = plan.days;
    const add = (dayId: number | string, recipeId: string, position: number) => request(app).post(`/api/plans/${plan.id}/days/${dayId}/sides`).send({ recipeId, position });
    await add(first.dayId, "R5", 1).expect(200);
    await add(first.dayId, "R5", 2).expect(400);
    await add(first.dayId, "R2", 1).expect(400);
    await add(first.dayId, "R5", 4).expect(400);
    await add(first.dayId, "R8", 2).expect(400);
    await add(first.dayId, "R4", 2).expect(400);
    await add(first.dayId, "R6", 2).expect(400);
    await add(second.dayId, "R5", 1).expect(400);
    await request(app).post("/api/plans/P1/days/E1/sides").send({ recipeId: "R5", position: 1 }).expect(404);
    await request(app).delete("/api/plans/P1/days/E1/sides/1").expect(404);
    await request(app).put("/api/plans/P1/days/E1/sides/order").send({ from: 1, to: 2 }).expect(404);
    catalog.clearDay(plan.id, Number(second.dayId));
    await add(second.dayId, "R2", 1).expect(400);
    expect(catalog.getPlan(plan.id).days[0].recipes).toHaveLength(2);
  });

  it("creates a quick main and side with ingredients and immediately fills their slots", async () => {
    const app = createApp(catalog);
    const plan = catalog.createPlan("2026-10-10", 3);
    const empty = plan.days.find((day) => !day.recipes.length)!;
    const path = `/api/plans/${plan.id}/days/${empty.dayId}/quick-recipe`;
    const main = await request(app).post(path).send({ role: "main", position: 1, name: "  Veggie Bake  ", ingredients: [
      { quantity: "2", unit: "cups", item: "  broccoli  " }, { quantity: null, unit: null, item: "cheese" },
    ] }).expect(201);
    const mainRecipe = main.body.plan.days.find((day: { dayId: number }) => day.dayId === empty.dayId).recipes[0];
    expect(mainRecipe).toMatchObject({ name: "Veggie Bake", role: "main", ingredients: [
      { quantity: "2", unit: "cups", item: "broccoli" }, { quantity: null, unit: null, item: "cheese" },
    ] });
    const side = await request(app).post(path).send({ role: "side", position: 3, name: "Quick Greens", ingredients: [
      { quantity: "1", unit: "bunch", item: "kale" },
    ] }).expect(201);
    const recipes = side.body.plan.days.find((day: { dayId: number }) => day.dayId === empty.dayId).recipes;
    expect(recipes.map((recipe: { role: string; position: number }) => [recipe.role, recipe.position])).toEqual([["main", 1], ["side", 3]]);
    const db = new Database(databasePath);
    expect(db.prepare("SELECT normalization_status AS status, dish_role AS role FROM recipes WHERE recipe_id = ?").get(mainRecipe.recipeId)).toEqual({ status: "provisional", role: "main" });
    expect(db.prepare("SELECT kind, content_status AS contentStatus, experience_status AS experienceStatus FROM recipe_details WHERE recipe_id = ?").get(mainRecipe.recipeId)).toEqual({ kind: "prepared_dish", contentStatus: "empty", experienceStatus: "untried" });
    expect(db.prepare("SELECT quantity, unit, item FROM recipe_ingredients WHERE recipe_id = ? ORDER BY position").all(mainRecipe.recipeId)).toEqual([
      { quantity: "2", unit: "cups", item: "broccoli" }, { quantity: null, unit: null, item: "cheese" },
    ]);
    db.close();
    expect(shoppingItems(side.body.plan.days).map((item) => item.name)).toEqual(expect.arrayContaining(["broccoli", "cheese", "kale"]));
    expect(catalog.searchRecipes("Quick Greens", undefined, true, "side")[0]?.recipeId).toBe(recipes[1].recipeId);
  });

  it("does not leave orphan recipes when quick creation fails", async () => {
    const app = createApp(catalog);
    const plan = catalog.createPlan("2026-10-10", 3);
    const empty = plan.days.find((day) => !day.recipes.length)!;
    const filled = plan.days.find((day) => day.recipes.length)!;
    const path = (dayId: number | string) => `/api/plans/${plan.id}/days/${dayId}/quick-recipe`;
    const main = { role: "main", position: 1, name: "Draft", ingredients: [] };
    await request(app).post(path(filled.dayId)).send(main).expect(400);
    await request(app).post(path(empty.dayId)).send({ ...main, name: "  " }).expect(400);
    await request(app).post(path(empty.dayId)).send({ ...main, ingredients: [{ quantity: "1", unit: null, item: " " }] }).expect(400);
    await request(app).post(path(empty.dayId)).send({ ...main, role: "side", position: 1 }).expect(400);
    await request(app).post(path(empty.dayId)).send(main).expect(201);
    await request(app).post(path(empty.dayId)).send({ ...main, name: "Second draft" }).expect(400);
    await request(app).post(path(filled.dayId)).send({ ...main, role: "side", position: 4, name: "Bad slot" }).expect(400);
    await request(app).post(path(filled.dayId)).send({ ...main, role: "side", name: "draft" }).expect(409);
    await request(app).post("/api/plans/P1/days/E1/quick-recipe").send(main).expect(404);
    const db = new Database(databasePath);
    db.exec("CREATE TRIGGER block_quick_recipe BEFORE INSERT ON planner_day_recipes WHEN NEW.recipe_name_snapshot = 'Blocked' BEGIN SELECT RAISE(ABORT, 'blocked insertion'); END");
    expect(() => catalog.createAndAddRecipe(plan.id, Number(filled.dayId), { role: "side", position: 1, name: "Blocked", ingredients: [] })).toThrow("blocked insertion");
    expect(db.prepare("SELECT name FROM recipes WHERE name IN ('Draft', 'Second draft', 'Bad slot', 'Blocked')").all()).toEqual([{ name: "Draft" }]);
    db.close();
  });

  it("allows the same placeholder category on multiple days but keeps dishes unique", async () => {
    const app = createApp(catalog);
    const plan = catalog.createPlan("2026-10-10", 3);
    const [first, second, third] = plan.days;
    const add = (dayId: number | string, recipeId: string) => request(app)
      .post(`/api/plans/${plan.id}/days/${dayId}/recipe`).send({ recipeId });
    await add(first.dayId, "R7").expect(200);
    const twice = await add(second.dayId, "R7").expect(200);
    expect(twice.body.plan.days.slice(0, 2).map((day: { recipes: Array<{ recipeId: string }> }) => day.recipes[0].recipeId))
      .toEqual(["R7", "R7"]);
    await add(third.dayId, "R1").expect(200);
    await add(second.dayId, "R1").expect(400);
    expect(catalog.getPlan(plan.id).days[1].recipes[0].recipeId).toBe("R7");
  });

  it("does not deal placeholders, even when they match the requested experience", async () => {
    const app = createApp(catalog);
    const plan = catalog.createPlan("2026-10-10", 3);
    expect(plan.days.filter((day) => !day.recipes.length)).toHaveLength(1);
    const empty = plan.days.find((day) => !day.recipes.length)!;
    await request(app).post(`/api/plans/${plan.id}/days/${empty.dayId}/deal`)
      .send({ experienceStatus: "known" }).expect(400);
    const dealt = await request(app).post(`/api/plans/${plan.id}/days/${empty.dayId}/deal`)
      .send({ experienceStatus: "untried" }).expect(200);
    expect(dealt.body.plan.days.find((day: { dayId: number }) => day.dayId === empty.dayId).recipes[0].recipeId).toBe("R3");
  });
  it("deals distinct tried recipes and preserves empty days when the pool is exhausted", () => {
    const plan = catalog.createPlan("2026-10-10", 3);
    expect(plan.days).toHaveLength(3);
    expect(plan.days.map((day) => day.recipes[0]?.recipeId).filter(Boolean)).toEqual(expect.arrayContaining(["R1", "R2"]));
    expect(plan.days.filter((day) => !day.recipes.length)).toHaveLength(1);
  });

  it("keeps ratings per planned recipe and marks a rated new recipe as known", () => {
    const plan = catalog.createPlan("2026-10-10", 1);
    const cleared = catalog.clearDay(plan.id, Number(plan.days[0].dayId));
    const filled = catalog.addRecipe(cleared.id, Number(cleared.days[0].dayId), "R3");
    const rated = catalog.rateRecipe(filled.id, Number(filled.days[0].recipes[0].dayRecipeId), 4);
    expect(rated.days[0].recipes[0].rating).toBe(4);
    const db = new Database(databasePath);
    expect(db.prepare("SELECT experience_status AS status FROM recipe_details WHERE recipe_id = 'R3'").get()).toEqual({ status: "known" });
    db.close();
  });

  it("exposes legacy plans read-only and reuses complete meal bundles through the API", async () => {
    const app = createApp(catalog);
    const history = await request(app).get("/api/plans").expect(200);
    expect(history.body.plans).toEqual(expect.arrayContaining([expect.objectContaining({ id: "P1", kind: "legacy" })]));
    const reused = await request(app).post("/api/plans/P1/reuse").send({ startDate: "2026-10-10" }).expect(201);
    expect(reused.body.plan.days[0].recipes.map((recipe: { name: string }) => recipe.name)).toEqual(["Tacos", "Pasta"]);
  });

  it("does not silently drop extra sides when reusing an oversized archived meal", async () => {
    const db = new Database(databasePath);
    db.prepare("INSERT INTO plan_entry_components (entry_id, recipe_id, role, position) VALUES ('E1', 'R5', 'side', 2), ('E1', 'R3', 'side', 3), ('E1', 'R8', 'side', 4)").run();
    db.close();
    expect(catalog.getPlan("P1").days[0].recipes).toHaveLength(5);
    await request(createApp(catalog)).post("/api/plans/P1/reuse").send({ startDate: "2026-12-10" }).expect(400);
  });

  it("reuses generated plans without carrying ratings and preserves empty-day gaps", () => {
    const source = catalog.createPlan("2026-10-10", 3);
    const firstRecipe = source.days[0].recipes[0];
    const rated = catalog.rateRecipe(source.id, Number(firstRecipe.dayRecipeId), 5);
    const withGap = catalog.clearDay(rated.id, Number(rated.days[1].dayId));
    catalog.deleteEmptyDay(withGap.id, Number(withGap.days[1].dayId));
    const reused = catalog.reusePlan(source.id, "2026-11-01");
    expect(reused.days).toHaveLength(2);
    expect(reused.days.map((day) => day.date)).toEqual(["2026-11-01", "2026-11-03"]);
    expect(reused.days[0].recipes[0].rating).toBeNull();
  });

  it("deletes generated plans and rejects deletion of legacy archives", async () => {
    const plan = catalog.createPlan("2026-10-10", 1);
    const app = createApp(catalog);
    await request(app).delete(`/api/plans/${plan.id}`).expect(204);
    await request(app).get(`/api/plans/${plan.id}`).expect(404);
    await request(app).delete("/api/plans/P1").expect(404);
  });

  it("moves rated meal bundles across fixed dates and empty slots without changing recipe instance IDs", async () => {
    const source = catalog.reusePlan("P1", "2026-10-10");
    // Start with a copied main and side meal on the first day, plus two more dated slots.
    const db = new Database(databasePath);
    db.prepare("INSERT INTO planner_days (plan_id, plan_date, position) VALUES (?, ?, ?)").run(source.id, "2026-10-11", 2);
    db.prepare("INSERT INTO planner_days (plan_id, plan_date, position) VALUES (?, ?, ?)").run(source.id, "2026-10-12", 3);
    db.close();
    const before = catalog.getPlan(source.id);
    const [first, empty, last] = before.days;
    const rated = catalog.rateRecipe(source.id, Number(first.recipes[0].dayRecipeId), 4);
    const response = await request(createApp(catalog)).put(`/api/plans/${source.id}/meal-order`)
      .send({ dayIds: [empty.dayId, last.dayId, first.dayId] }).expect(200);
    const reordered = response.body.plan;
    expect(reordered.days.map((day: { date: string }) => day.date)).toEqual(["2026-10-10", "2026-10-11", "2026-10-12"]);
    expect(reordered.days.map((day: { recipes: unknown[] }) => day.recipes.length)).toEqual([0, 0, 2]);
    expect(reordered.days[2].recipes.map((recipe: { name: string }) => recipe.name)).toEqual(["Tacos", "Pasta"]);
    expect(reordered.days[2].recipes[0]).toMatchObject({ dayRecipeId: rated.days[0].recipes[0].dayRecipeId, rating: 4 });
    expect(reordered.days.map((day: { dayId: number }) => day.dayId)).toEqual([first.dayId, empty.dayId, last.dayId]);
  });

  it("rejects invalid reorder payloads, foreign days, and archived plans without changing meals", async () => {
    const plan = catalog.createPlan("2026-10-10", 2);
    const other = catalog.createPlan("2026-10-12", 1);
    const ids = plan.days.map((day) => day.dayId);
    const app = createApp(catalog);
    await request(app).put(`/api/plans/${plan.id}/meal-order`).send({ dayIds: [ids[0], ids[0]] }).expect(400);
    await request(app).put(`/api/plans/${plan.id}/meal-order`).send({ dayIds: [ids[0], other.days[0].dayId] }).expect(400);
    await request(app).put(`/api/plans/${plan.id}/meal-order`).send({ dayIds: [ids[0]] }).expect(400);
    await request(app).put("/api/plans/P1/meal-order").send({ dayIds: [1] }).expect(404);
    expect(catalog.getPlan(plan.id).days.map((day) => day.dayId)).toEqual(ids);
  });

  it("shifts intervening filled meals while preserving their dates", () => {
    const plan = catalog.createPlan("2026-10-10", 2);
    const first = plan.days[0].recipes[0];
    const second = plan.days[1].recipes[0];
    const reordered = catalog.reorderMeals(plan.id, [Number(plan.days[1].dayId), Number(plan.days[0].dayId)]);
    expect(reordered.days.map((day) => day.date)).toEqual(plan.days.map((day) => day.date));
    expect(reordered.days[0].recipes[0].dayRecipeId).toBe(second.dayRecipeId);
    expect(reordered.days[1].recipes[0].dayRecipeId).toBe(first.dayRecipeId);
  });
});
