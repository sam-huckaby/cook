import Database from "better-sqlite3";

export type RecipeSummary = {
  recipeId: string;
  name: string;
  kind: "prepared_dish" | "simple_preparation" | "collection" | "placeholder";
  contentStatus: "empty" | "researched_draft" | "verified";
  description: string | null;
  ingredientCount: number;
  stepCount: number;
};

export type RecipeDetail = RecipeSummary & {
  yieldText: string | null;
  prepMinutes: number | null;
  cookMinutes: number | null;
  sourceName: string | null;
  sourceUrl: string | null;
  ingredientSections: Array<{
    name: string | null;
    ingredients: Array<{
      quantity: string | null;
      unit: string | null;
      item: string;
      preparation: string | null;
      optional: boolean;
    }>;
  }>;
  instructionSections: Array<{ name: string | null; steps: string[] }>;
};

export class CookbookCatalog {
  private readonly db: Database.Database;

  constructor(databasePath: string) {
    this.db = new Database(databasePath, { readonly: true, fileMustExist: true });
    this.db.pragma("busy_timeout = 5000");
  }

  close() { this.db.close(); }

  listRecipes(): RecipeSummary[] {
    return this.db.prepare(`
      SELECT r.recipe_id AS recipeId, r.name, d.kind, d.content_status AS contentStatus,
             d.description, COALESCE(i.ingredientCount, 0) AS ingredientCount,
             COALESCE(s.stepCount, 0) AS stepCount
      FROM recipes r
      JOIN recipe_details d ON d.recipe_id = r.recipe_id
      LEFT JOIN (SELECT recipe_id, COUNT(*) AS ingredientCount FROM recipe_ingredients GROUP BY recipe_id) i
        ON i.recipe_id = r.recipe_id
      LEFT JOIN (SELECT recipe_id, COUNT(*) AS stepCount FROM recipe_instructions GROUP BY recipe_id) s
        ON s.recipe_id = r.recipe_id
      ORDER BY r.name COLLATE NOCASE, r.recipe_id
    `).all() as RecipeSummary[];
  }

  getRecipe(recipeId: string): RecipeDetail | null {
    const recipe = this.db.prepare(`
      SELECT r.recipe_id AS recipeId, r.name, d.kind, d.content_status AS contentStatus,
             d.description, d.yield_text AS yieldText, d.prep_minutes AS prepMinutes,
             d.cook_minutes AS cookMinutes, d.source_name AS sourceName, d.source_url AS sourceUrl
      FROM recipes r JOIN recipe_details d ON d.recipe_id = r.recipe_id
      WHERE r.recipe_id = ?
    `).get(recipeId) as Omit<RecipeDetail, "ingredientSections" | "instructionSections" | "ingredientCount" | "stepCount"> | undefined;
    if (!recipe) return null;

    const ingredientRows = this.db.prepare(`
      SELECT section_name AS sectionName, section_position AS sectionPosition,
             quantity, unit, item, preparation, optional
      FROM recipe_ingredients WHERE recipe_id = ? ORDER BY section_position, position
    `).all(recipeId) as Array<{
      sectionName: string | null; sectionPosition: number; quantity: string | null;
      unit: string | null; item: string; preparation: string | null; optional: number;
    }>;
    const instructionRows = this.db.prepare(`
      SELECT section_name AS sectionName, section_position AS sectionPosition, instruction
      FROM recipe_instructions WHERE recipe_id = ? ORDER BY section_position, position
    `).all(recipeId) as Array<{ sectionName: string | null; sectionPosition: number; instruction: string }>;

    const ingredients = new Map<number, RecipeDetail["ingredientSections"][number]>();
    for (const row of ingredientRows) {
      const section = ingredients.get(row.sectionPosition) ?? { name: row.sectionName, ingredients: [] };
      section.ingredients.push({ quantity: row.quantity, unit: row.unit, item: row.item,
        preparation: row.preparation, optional: Boolean(row.optional) });
      ingredients.set(row.sectionPosition, section);
    }
    const instructions = new Map<number, RecipeDetail["instructionSections"][number]>();
    for (const row of instructionRows) {
      const section = instructions.get(row.sectionPosition) ?? { name: row.sectionName, steps: [] };
      section.steps.push(row.instruction);
      instructions.set(row.sectionPosition, section);
    }
    return { ...recipe, ingredientCount: ingredientRows.length, stepCount: instructionRows.length,
      ingredientSections: [...ingredients.values()], instructionSections: [...instructions.values()] };
  }
}
