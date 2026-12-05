import Database from "better-sqlite3";
import { assertPlannerSchema } from "./schema";
import { shoppingItems } from "../shared/shopping";
import { addDays, localToday } from "../shared/open-plans";

export type ExperienceStatus = "known" | "untried";
export type Ingredient = { quantity: string | null; unit: string | null; item: string; preparation: string | null };
export type DayRecipe = {
  dayRecipeId: number | string;
  recipeId: string | null;
  name: string;
  ingredients: Ingredient[];
  role: "main" | "side";
  position: number;
  rating: number | null;
  experienceStatus: ExperienceStatus | null;
};
export type PlannerDay = { dayId: number | string; date: string; position: number; recipes: DayRecipe[] };
export type Plan = {
  id: string;
  kind: "planner" | "legacy";
  createdAt: string;
  startDate: string | null;
  sourceLabel: string | null;
  days: PlannerDay[];
  checkedIngredients: string[];
};
export type PlanSummary = Pick<Plan, "id" | "kind" | "createdAt" | "startDate" | "sourceLabel"> & { endDate: string | null; dayCount: number; mealCount: number };
export type RecipeChoice = { recipeId: string; name: string; kind: "prepared_dish" | "simple_preparation" | "placeholder"; dishRole: "main" | "side" | "both"; experienceStatus: ExperienceStatus; ingredients: Ingredient[] };
export type QuickRecipe = { role: "main" | "side"; position: number; name: string; ingredients: Array<{ quantity: string | null; unit: string | null; item: string }> };

export class PlannerError extends Error { constructor(message: string, public status = 400) { super(message); } }

export class PlannerCatalog {
  private db: Database.Database;
  constructor(databasePath: string, private readonly today: () => string = localToday) {
    this.db = new Database(databasePath);
    this.db.pragma("foreign_keys = ON");
    this.db.pragma("busy_timeout = 5000");
    assertPlannerSchema(this.db);
  }
  close() { this.db.close(); }

  listPlans(): PlanSummary[] {
    const planner = this.db.prepare(`SELECT p.plan_id AS id, 'planner' AS kind, p.created_at AS createdAt,
      p.start_date AS startDate, COALESCE(MAX(d.plan_date), p.start_date) AS endDate,
      NULL AS sourceLabel, COUNT(DISTINCT d.day_id) AS dayCount,
      COUNT(DISTINCT CASE WHEN r.day_recipe_id IS NOT NULL THEN d.day_id END) AS mealCount
      FROM planner_plans p LEFT JOIN planner_days d ON d.plan_id = p.plan_id
      LEFT JOIN planner_day_recipes r ON r.day_id = d.day_id GROUP BY p.plan_id`).all() as PlanSummary[];
    const legacy = this.db.prepare(`SELECT p.plan_id AS id, 'legacy' AS kind, m.created_at AS createdAt,
      NULL AS startDate, NULL AS endDate, COALESCE(p.group_label, p.source_file) AS sourceLabel,
      COUNT(DISTINCT e.entry_id) AS dayCount, COUNT(DISTINCT CASE WHEN c.recipe_id IS NOT NULL THEN e.entry_id END) AS mealCount
      FROM plans p JOIN planner_legacy_plan_metadata m ON m.plan_id = p.plan_id
      LEFT JOIN plan_entries e ON e.plan_id = p.plan_id LEFT JOIN plan_entry_components c ON c.entry_id = e.entry_id
      GROUP BY p.plan_id`).all() as PlanSummary[];
    return [...planner, ...legacy].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  }

  getPlan(id: string): Plan {
    return this.db.prepare("SELECT 1 FROM planner_plans WHERE plan_id = ?").get(id)
      ? this.getPlannerPlan(id)
      : this.getLegacyPlan(id);
  }

  private checkedIngredients(id: string, days: PlannerDay[]): string[] {
    const available = new Set(shoppingItems(days).map((item) => item.key));
    return (this.db.prepare("SELECT item_key AS itemKey FROM planner_shopping_checks WHERE plan_id = ?").all(id) as Array<{ itemKey: string }>)
      .map((row) => row.itemKey).filter((key) => available.has(key));
  }

  setShoppingCheck(id: string, itemKey: string, checked: boolean): string[] {
    const plan = this.getPlan(id);
    if (!shoppingItems(plan.days).some((item) => item.key === itemKey)) throw new PlannerError("Ingredient is not in this plan.", 400);
    if (checked) this.db.prepare("INSERT OR IGNORE INTO planner_shopping_checks (plan_id, item_key) VALUES (?, ?)").run(id, itemKey);
    else this.db.prepare("DELETE FROM planner_shopping_checks WHERE plan_id = ? AND item_key = ?").run(id, itemKey);
    return this.checkedIngredients(id, plan.days);
  }

  private getPlannerPlan(id: string): Plan {
    const base = this.db.prepare("SELECT plan_id AS id, created_at AS createdAt, start_date AS startDate FROM planner_plans WHERE plan_id = ?").get(id) as Omit<Plan, "kind" | "sourceLabel" | "days" | "checkedIngredients"> | undefined;
    if (!base) throw new PlannerError("Plan not found.", 404);
    const rows = this.db.prepare(`SELECT d.day_id AS dayId, d.plan_date AS date, d.position AS dayPosition,
      r.day_recipe_id AS dayRecipeId, r.recipe_id AS recipeId, r.recipe_name_snapshot AS name,
      r.ingredients_snapshot AS ingredients, r.role, r.position AS recipePosition, r.rating,
      r.dealt_experience_status AS experienceStatus
      FROM planner_days d LEFT JOIN planner_day_recipes r ON r.day_id = d.day_id
      WHERE d.plan_id = ? ORDER BY d.position, CASE r.role WHEN 'main' THEN 0 ELSE 1 END, r.position`).all(id) as Array<Record<string, unknown>>;
    const days = this.hydrateDays(rows);
    return { ...base, kind: "planner", sourceLabel: null, days, checkedIngredients: this.checkedIngredients(id, days) };
  }

  private getLegacyPlan(id: string): Plan {
    const base = this.db.prepare(`SELECT p.plan_id AS id, m.created_at AS createdAt, COALESCE(p.group_label, p.source_file) AS sourceLabel
       FROM plans p JOIN planner_legacy_plan_metadata m ON m.plan_id = p.plan_id WHERE p.plan_id = ?`).get(id) as Omit<Plan, "kind" | "startDate" | "days" | "checkedIngredients"> | undefined;
    if (!base) throw new PlannerError("Plan not found.", 404);
    const rows = this.db.prepare(`SELECT e.entry_id AS dayId, printf('archive-%04d', e.sequence_in_plan) AS date,
      e.sequence_in_plan AS dayPosition, printf('%s-%s-%d', e.entry_id, c.role, c.position) AS dayRecipeId,
      r.recipe_id AS recipeId, r.name, c.role, c.position AS recipePosition,
      NULL AS rating, d.experience_status AS experienceStatus
      FROM plan_entries e LEFT JOIN plan_entry_components c ON c.entry_id = e.entry_id
      LEFT JOIN recipes r ON r.recipe_id = c.recipe_id LEFT JOIN recipe_details d ON d.recipe_id = r.recipe_id
      WHERE e.plan_id = ? ORDER BY e.sequence_in_plan, CASE c.role WHEN 'main' THEN 0 ELSE 1 END, c.position`).all(id) as Array<Record<string, unknown>>;
    const days = this.hydrateDays(rows, true);
    return { ...base, kind: "legacy", startDate: null, days, checkedIngredients: this.checkedIngredients(id, days) };
  }

  private hydrateDays(rows: Array<Record<string, unknown>>, legacy = false): PlannerDay[] {
    const days = new Map<string | number, PlannerDay>();
    for (const row of rows) {
      const dayId = row.dayId as string | number;
      const day = days.get(dayId) ?? { dayId, date: row.date as string, position: Number(row.dayPosition), recipes: [] };
      if (row.dayRecipeId && row.name) {
        const recipeId = row.recipeId as string | null;
        day.recipes.push({ dayRecipeId: row.dayRecipeId as string | number, recipeId, name: row.name as string,
          ingredients: legacy
            ? (recipeId ? this.ingredients(recipeId) : [])
            : JSON.parse(row.ingredients as string) as Ingredient[], role: row.role as "main" | "side", position: Number(row.recipePosition),
          rating: row.rating as number | null, experienceStatus: row.experienceStatus as ExperienceStatus | null });
      }
      days.set(dayId, day);
    }
    return [...days.values()];
  }

  private ingredients(recipeId: string): Ingredient[] {
    return this.db.prepare(`SELECT quantity, unit, item, preparation FROM recipe_ingredients WHERE recipe_id = ? ORDER BY section_position, position`).all(recipeId) as Ingredient[];
  }

  searchRecipes(query: string, experience?: ExperienceStatus, includePlaceholders = true, role: "main" | "side" = "main"): RecipeChoice[] {
    const term = `%${query.trim()}%`;
    const rows = this.db.prepare(`SELECT r.recipe_id AS recipeId, r.name, r.dish_role AS dishRole, d.kind, d.experience_status AS experienceStatus
       FROM recipes r JOIN recipe_details d ON d.recipe_id = r.recipe_id
        WHERE r.name LIKE ? AND (d.kind IN ('prepared_dish', 'simple_preparation') OR (? AND d.kind = 'placeholder' AND ? = 'main'))
          AND r.dish_role IN (?, 'both')
        ${experience ? "AND d.experience_status = ?" : ""} ORDER BY r.name COLLATE NOCASE LIMIT 80`)
        .all(...(experience ? [term, Number(includePlaceholders), role, role, experience] : [term, Number(includePlaceholders), role, role])) as Array<Omit<RecipeChoice, "ingredients">>;
    return rows.map((row) => ({ ...row, ingredients: this.ingredients(row.recipeId) }));
  }

  createPlan(startDate: string, dayCount: number): Plan {
    if (addDays(startDate, dayCount - 1) < this.today()) throw new PlannerError("The last day of the plan must be today or later.");
    const create = this.db.transaction(() => {
      const max = this.db.prepare("SELECT MAX(CAST(SUBSTR(plan_id, 3) AS INTEGER)) AS maxId FROM planner_plans").get() as { maxId: number | null };
      const id = `MP${String((max.maxId ?? 0) + 1).padStart(4, "0")}`;
      this.db.prepare("INSERT INTO planner_plans (plan_id, start_date) VALUES (?, ?)").run(id, startDate);
      const addDay = this.db.prepare("INSERT INTO planner_days (plan_id, plan_date, position) VALUES (?, ?, ?)");
      for (let position = 1; position <= dayCount; position += 1) addDay.run(id, addDays(startDate, position - 1), position);
      const days = this.db.prepare("SELECT day_id AS dayId FROM planner_days WHERE plan_id = ? ORDER BY position").all(id) as Array<{ dayId: number }>;
      const candidates = this.eligible("known");
      for (const day of days) {
        const index = Math.floor(Math.random() * candidates.length);
        const recipe = candidates.splice(index, 1)[0];
        if (recipe) this.insertRecipe(day.dayId, recipe, "main", 1);
      }
      return id;
    });
    return this.getPlannerPlan(create());
  }

  reusePlan(sourceId: string, startDate: string): Plan {
    const source = this.getPlan(sourceId);
    if (source.days.some((day) => day.recipes.length > 4 || day.recipes.some((recipe) => recipe.role === "side" && (recipe.position < 1 || recipe.position > 3)))) {
      throw new PlannerError("This menu has more than three sides for a meal and cannot fit in four slots.");
    }
    const offsets = source.days.map((day) => source.startDate && !day.date.startsWith("archive-")
      ? Math.round((new Date(`${day.date}T12:00:00Z`).getTime() - new Date(`${source.startDate}T12:00:00Z`).getTime()) / 86_400_000)
      : day.position - 1);
    if (addDays(startDate, offsets.reduce((latest, offset) => Math.max(latest, offset), 0)) < this.today()) throw new PlannerError("The last day of the plan must be today or later.");
    const create = this.db.transaction(() => {
      const max = this.db.prepare("SELECT MAX(CAST(SUBSTR(plan_id, 3) AS INTEGER)) AS maxId FROM planner_plans").get() as { maxId: number | null };
      const id = `MP${String((max.maxId ?? 0) + 1).padStart(4, "0")}`;
      this.db.prepare("INSERT INTO planner_plans (plan_id, start_date, reused_legacy_plan_id) VALUES (?, ?, ?)").run(id, startDate, source.kind === "legacy" ? sourceId : null);
      const addDay = this.db.prepare("INSERT INTO planner_days (plan_id, plan_date, position) VALUES (?, ?, ?)");
      for (const [index, day] of source.days.entries()) {
        const result = addDay.run(id, addDays(startDate, offsets[index]), day.position);
        const dayId = Number(result.lastInsertRowid);
        for (const recipe of day.recipes) this.insertRecipeSnapshot(dayId, recipe);
      }
      return id;
    });
    return this.getPlannerPlan(create());
  }

  deletePlan(planId: string) {
    this.db.transaction(() => {
      const result = this.db.prepare("DELETE FROM planner_plans WHERE plan_id = ?").run(planId);
      if (!result.changes) throw new PlannerError("Plan not found.", 404);
      this.db.prepare("DELETE FROM planner_shopping_checks WHERE plan_id = ?").run(planId);
    })();
  }

  private choice(recipeId: string, role: "main" | "side" = "main"): RecipeChoice {
    const row = this.db.prepare(`SELECT r.recipe_id AS recipeId, r.name, r.dish_role AS dishRole, d.kind, d.experience_status AS experienceStatus FROM recipes r JOIN recipe_details d ON d.recipe_id = r.recipe_id WHERE r.recipe_id = ? AND r.dish_role IN (?, 'both') AND d.kind IN ('prepared_dish', 'simple_preparation'${role === "main" ? ", 'placeholder'" : ""})`).get(recipeId, role) as Omit<RecipeChoice, "ingredients"> | undefined;
    if (!row) throw new PlannerError(role === "side" ? "Choose a recipe classified as a side dish or both." : "Choose a recipe classified as a main dish or both.");
    return { ...row, ingredients: this.ingredients(recipeId) };
  }
  private eligible(status: ExperienceStatus): RecipeChoice[] { return this.searchRecipes("", status, false); }
  private insertRecipe(dayId: number, recipe: RecipeChoice, role: "main" | "side", position: number) {
    this.db.prepare(`INSERT INTO planner_day_recipes (day_id, recipe_id, role, position, recipe_name_snapshot, ingredients_snapshot, dealt_experience_status)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(dayId, recipe.recipeId, role, position, recipe.name, JSON.stringify(recipe.ingredients), recipe.experienceStatus);
  }
  private insertRecipeSnapshot(dayId: number, recipe: DayRecipe) {
    this.db.prepare(`INSERT INTO planner_day_recipes (day_id, recipe_id, role, position, recipe_name_snapshot, ingredients_snapshot, dealt_experience_status)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(dayId, recipe.recipeId, recipe.role, recipe.position, recipe.name, JSON.stringify(recipe.ingredients), recipe.experienceStatus);
  }
  private assertPlannerDay(planId: string, dayId: number) {
    const day = this.db.prepare("SELECT 1 FROM planner_days WHERE day_id = ? AND plan_id = ?").get(dayId, planId);
    if (!day) throw new PlannerError("Plan day not found.", 404);
  }
  private planRecipeIds(planId: string) {
    return new Set((this.db.prepare(`SELECT r.recipe_id AS recipeId FROM planner_day_recipes r JOIN planner_days d ON d.day_id = r.day_id WHERE d.plan_id = ? AND r.recipe_id IS NOT NULL`).all(planId) as Array<{ recipeId: string }>).map((row) => row.recipeId));
  }
  addRecipe(planId: string, dayId: number, recipeId: string) {
    this.assertPlannerDay(planId, dayId);
    const recipe = this.choice(recipeId);
    const ids = this.planRecipeIds(planId);
    if (recipe.kind !== "placeholder" && ids.has(recipeId)) throw new PlannerError("That recipe is already in this plan.");
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM planner_day_recipes WHERE day_id = ?").run(dayId);
      this.insertRecipe(dayId, recipe, "main", 1);
    })();
    return this.getPlannerPlan(planId);
  }
  createAndAddRecipe(planId: string, dayId: number, draft: QuickRecipe): Plan {
    return this.db.transaction(() => {
      this.assertPlannerDay(planId, dayId);
      if (draft.role === "main") {
        if (draft.position !== 1 || this.db.prepare("SELECT 1 FROM planner_day_recipes WHERE day_id = ?").get(dayId)) {
          throw new PlannerError("Choose an empty meal slot for the main dish.");
        }
      } else {
        if (draft.position < 1 || draft.position > 3 || !Number.isInteger(draft.position)) throw new PlannerError("Choose a side slot from 1 to 3.");
        if (!this.db.prepare("SELECT 1 FROM planner_day_recipes WHERE day_id = ? AND role = 'main'").get(dayId)) throw new PlannerError("Choose a main dish first.");
        const count = this.db.prepare("SELECT COUNT(*) AS count FROM planner_day_recipes WHERE day_id = ? AND role = 'side'").get(dayId) as { count: number };
        if (count.count >= 3 || this.db.prepare("SELECT 1 FROM planner_day_recipes WHERE day_id = ? AND role = 'side' AND position = ?").get(dayId, draft.position)) {
          throw new PlannerError("That side slot is unavailable.");
        }
      }
      if (this.db.prepare("SELECT 1 FROM recipes WHERE name = ? COLLATE NOCASE").get(draft.name)) throw new PlannerError("A recipe with that name already exists.", 409);
      const row = this.db.prepare("SELECT COALESCE(MAX(CAST(SUBSTR(recipe_id, 2) AS INTEGER)), 0) AS maxId FROM recipes WHERE recipe_id GLOB 'R[0-9]*'").get() as { maxId: number };
      const recipeId = `R${String(row.maxId + 1).padStart(4, "0")}`;
      this.db.prepare("INSERT INTO recipes (recipe_id, name, normalization_status, dish_role) VALUES (?, ?, 'provisional', ?)").run(recipeId, draft.name, draft.role);
      this.db.prepare("INSERT INTO recipe_details (recipe_id, kind, content_status, experience_status) VALUES (?, 'prepared_dish', 'empty', 'untried')").run(recipeId);
      const insertIngredient = this.db.prepare("INSERT INTO recipe_ingredients (recipe_id, section_position, position, quantity, unit, item) VALUES (?, 1, ?, ?, ?, ?)");
      draft.ingredients.forEach((ingredient, index) => insertIngredient.run(recipeId, index + 1, ingredient.quantity, ingredient.unit, ingredient.item));
      this.insertRecipe(dayId, this.choice(recipeId, draft.role), draft.role, draft.position);
      return this.getPlannerPlan(planId);
    })();
  }
  addSide(planId: string, dayId: number, recipeId: string, position: number): Plan {
    this.assertPlannerDay(planId, dayId);
    if (!Number.isInteger(position) || position < 1 || position > 3) throw new PlannerError("Choose a side slot from 1 to 3.");
    const recipe = this.choice(recipeId, "side");
    if (!this.db.prepare("SELECT 1 FROM planner_day_recipes WHERE day_id = ? AND role = 'main'").get(dayId)) throw new PlannerError("Choose a main dish first.");
    const count = this.db.prepare("SELECT COUNT(*) AS count FROM planner_day_recipes WHERE day_id = ? AND role = 'side'").get(dayId) as { count: number };
    if (count.count >= 3) throw new PlannerError("A meal can have no more than three sides.");
    if (this.db.prepare("SELECT 1 FROM planner_day_recipes WHERE day_id = ? AND role = 'side' AND position = ?").get(dayId, position)) throw new PlannerError("That side slot is already filled.");
    if (this.planRecipeIds(planId).has(recipeId)) throw new PlannerError("That recipe is already in this plan.");
    this.insertRecipe(dayId, recipe, "side", position);
    return this.getPlannerPlan(planId);
  }
  removeSide(planId: string, dayId: number, position: number): Plan {
    this.assertPlannerDay(planId, dayId);
    const result = this.db.prepare("DELETE FROM planner_day_recipes WHERE day_id = ? AND role = 'side' AND position = ?").run(dayId, position);
    if (!result.changes) throw new PlannerError("Side dish not found.", 404);
    return this.getPlannerPlan(planId);
  }
  moveSide(planId: string, dayId: number, from: number, to: number): Plan {
    this.assertPlannerDay(planId, dayId);
    if (![from, to].every((position) => Number.isInteger(position) && position >= 1 && position <= 3) || from === to) throw new PlannerError("Choose two different side slots from 1 to 3.");
    this.db.transaction(() => {
      if (!this.db.prepare("SELECT 1 FROM planner_day_recipes WHERE day_id = ? AND role = 'side' AND position = ?").get(dayId, from)) throw new PlannerError("Side dish not found.", 404);
      const occupied = this.db.prepare("SELECT 1 FROM planner_day_recipes WHERE day_id = ? AND role = 'side' AND position = ?").get(dayId, to);
      const move = this.db.prepare("UPDATE planner_day_recipes SET position = ? WHERE day_id = ? AND role = 'side' AND position = ?");
      move.run(4, dayId, from);
      if (occupied) move.run(from, dayId, to);
      move.run(to, dayId, 4);
    })();
    return this.getPlannerPlan(planId);
  }
  dealRecipe(planId: string, dayId: number, status: ExperienceStatus) {
    this.assertPlannerDay(planId, dayId);
    const used = this.planRecipeIds(planId);
    const candidates = this.eligible(status).filter((candidate) => !used.has(candidate.recipeId));
    if (!candidates.length) throw new PlannerError("There are no eligible recipes left for this plan.");
    return this.addRecipe(planId, dayId, candidates[Math.floor(Math.random() * candidates.length)].recipeId);
  }
  clearDay(planId: string, dayId: number) { this.assertPlannerDay(planId, dayId); this.db.prepare("DELETE FROM planner_day_recipes WHERE day_id = ?").run(dayId); return this.getPlannerPlan(planId); }
  deleteEmptyDay(planId: string, dayId: number) {
    this.assertPlannerDay(planId, dayId);
    if (this.db.prepare("SELECT 1 FROM planner_day_recipes WHERE day_id = ?").get(dayId)) throw new PlannerError("Clear the meal before removing its day.");
    this.db.prepare("DELETE FROM planner_days WHERE day_id = ?").run(dayId); return this.getPlannerPlan(planId);
  }
  reorderMeals(planId: string, dayIds: number[]): Plan {
    if (!this.db.prepare("SELECT 1 FROM planner_plans WHERE plan_id = ?").get(planId)) throw new PlannerError("Plan not found.", 404);
    const days = this.db.prepare("SELECT day_id AS dayId FROM planner_days WHERE plan_id = ? ORDER BY position").all(planId) as Array<{ dayId: number }>;
    const destinations = days.map((day) => day.dayId);
    if (dayIds.length !== destinations.length || new Set(dayIds).size !== destinations.length ||
      dayIds.some((id) => !destinations.includes(id))) throw new PlannerError("Meal order must include each plan day exactly once.");

    type RecipeRow = { dayRecipeId: number; dayId: number; recipeId: string | null; role: string; position: number;
      name: string; ingredients: string; rating: number | null; experienceStatus: ExperienceStatus | null };
    this.db.transaction(() => {
      const recipes = this.db.prepare(`SELECT r.day_recipe_id AS dayRecipeId, r.day_id AS dayId, r.recipe_id AS recipeId,
        r.role, r.position, r.recipe_name_snapshot AS name, r.ingredients_snapshot AS ingredients,
        r.rating, r.dealt_experience_status AS experienceStatus FROM planner_day_recipes r
        JOIN planner_days d ON d.day_id = r.day_id WHERE d.plan_id = ?`).all(planId) as RecipeRow[];
      this.db.prepare("DELETE FROM planner_day_recipes WHERE day_id IN (SELECT day_id FROM planner_days WHERE plan_id = ?)").run(planId);
      const insert = this.db.prepare(`INSERT INTO planner_day_recipes
        (day_recipe_id, day_id, recipe_id, role, position, recipe_name_snapshot, ingredients_snapshot, rating, dealt_experience_status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const [index, sourceId] of dayIds.entries()) {
        for (const recipe of recipes.filter((row) => row.dayId === sourceId)) {
          insert.run(recipe.dayRecipeId, destinations[index], recipe.recipeId, recipe.role, recipe.position,
            recipe.name, recipe.ingredients, recipe.rating, recipe.experienceStatus);
        }
      }
    })();
    return this.getPlannerPlan(planId);
  }
  rateRecipe(planId: string, dayRecipeId: number, rating: number | null) {
    const row = this.db.prepare(`SELECT r.recipe_id AS recipeId, r.dealt_experience_status AS experienceStatus FROM planner_day_recipes r JOIN planner_days d ON d.day_id = r.day_id WHERE r.day_recipe_id = ? AND d.plan_id = ?`).get(dayRecipeId, planId) as { recipeId: string | null; experienceStatus: ExperienceStatus | null } | undefined;
    if (!row) throw new PlannerError("Planned recipe not found.", 404);
    this.db.transaction(() => {
      this.db.prepare("UPDATE planner_day_recipes SET rating = ? WHERE day_recipe_id = ?").run(rating, dayRecipeId);
      if (rating && row.recipeId && row.experienceStatus === "untried") this.db.prepare("UPDATE recipe_details SET experience_status = 'known' WHERE recipe_id = ?").run(row.recipeId);
    })();
    return this.getPlannerPlan(planId);
  }
}
