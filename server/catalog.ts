import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { basename, join } from "node:path";
import { assertRecipeContentSchema } from "./recipe-content-schema";
import { assertRecipeSchema } from "./recipe-schema";
import { assertRecipeRoles, type DishRole } from "./recipe-role-schema";

export type Recipe = {
  recipeId: string;
  name: string;
  normalizationStatus: string | null;
  notes: string | null;
  dishRole: DishRole | null;
  usageCount: number;
  mainUses: number;
  sideUses: number;
  reviewCount: number;
  kind: RecipeKind;
  contentStatus: ContentStatus;
  experienceStatus: "known" | "untried";
};

export type RecipeKind = "prepared_dish" | "simple_preparation" | "collection" | "placeholder";
export type ContentStatus = "empty" | "researched_draft" | "verified";

export type Ingredient = {
  quantity: string | null;
  unit: string | null;
  item: string;
  preparation: string | null;
  optional: boolean;
};

export type IngredientSection = { name: string | null; ingredients: Ingredient[] };
export type InstructionSection = { name: string | null; steps: string[] };

export type RecipeContent = {
  kind: RecipeKind;
  contentStatus: ContentStatus;
  description: string | null;
  yieldText: string | null;
  prepMinutes: number | null;
  cookMinutes: number | null;
  sourceName: string | null;
  sourceUrl: string | null;
  sourceAccessedAt: string | null;
  adaptationNotes: string | null;
  tags: string[];
  ingredientSections: IngredientSection[];
  instructionSections: InstructionSection[];
};

export type RecipeDetail = Recipe & RecipeContent;

export type RecipeRef = Pick<Recipe, "recipeId" | "name">;

export type PlanEntry = {
  entryId: string;
  planId: string;
  sourcePage: number;
  sequenceInPlan: number;
  dayOfWeek: string | null;
  originalText: string | null;
  legacyStandardName: string | null;
  legacySides: string | null;
  entryType: string;
  reviewStatus: string | null;
  reviewNote: string | null;
  sourceFile: string;
  groupLabel: string | null;
  main: RecipeRef | null;
  sides: RecipeRef[];
};

export type EntryUpdate = Pick<
  PlanEntry,
  "dayOfWeek" | "originalText" | "entryType" | "reviewStatus" | "reviewNote"
> & {
  mainRecipeId: string | null;
  sideRecipeIds: string[];
};

type EntryRow = Omit<PlanEntry, "main" | "sides">;

export class CatalogError extends Error {
  constructor(
    message: string,
    public readonly status = 400,
  ) {
    super(message);
  }
}

export class Catalog {
  private readonly db: Database.Database;

  constructor(
    private readonly databasePath: string,
    private readonly backupDirectory: string,
  ) {
    this.db = new Database(databasePath);
    this.db.pragma("foreign_keys = ON");
    this.db.pragma("busy_timeout = 5000");
    assertRecipeSchema(this.db);
    assertRecipeRoles(this.db);
    assertRecipeContentSchema(this.db);
  }

  close() {
    this.db.close();
  }

  listRecipes(): Recipe[] {
    return this.db
      .prepare(
        `SELECT
          r.recipe_id AS recipeId,
          r.name,
          r.normalization_status AS normalizationStatus,
          r.notes,
          r.dish_role AS dishRole,
          d.kind,
          d.content_status AS contentStatus,
          d.experience_status AS experienceStatus,
          COUNT(DISTINCT c.entry_id) AS usageCount,
          COUNT(DISTINCT CASE WHEN c.role = 'main' THEN c.entry_id END) AS mainUses,
          COUNT(DISTINCT CASE WHEN c.role = 'side' THEN c.entry_id END) AS sideUses,
          COUNT(DISTINCT CASE WHEN e.review_status = 'needs_review' THEN e.entry_id END) AS reviewCount
        FROM recipes r
        JOIN recipe_details d ON d.recipe_id = r.recipe_id
        LEFT JOIN plan_entry_components c ON c.recipe_id = r.recipe_id
        LEFT JOIN plan_entries e ON e.entry_id = c.entry_id
        GROUP BY r.recipe_id
        ORDER BY r.name COLLATE NOCASE`,
      )
      .all() as Recipe[];
  }

  getRecipeDetail(recipeId: string): RecipeDetail {
    const recipe = this.getRecipe(recipeId);
    const detail = this.db
      .prepare(
        `SELECT kind, content_status AS contentStatus, experience_status AS experienceStatus, description,
                yield_text AS yieldText, prep_minutes AS prepMinutes,
                cook_minutes AS cookMinutes, source_name AS sourceName,
                source_url AS sourceUrl, source_accessed_at AS sourceAccessedAt,
                adaptation_notes AS adaptationNotes
         FROM recipe_details WHERE recipe_id = ?`,
      )
      .get(recipeId) as Omit<RecipeContent, "tags" | "ingredientSections" | "instructionSections">;
    const ingredientRows = this.db
      .prepare(
        `SELECT section_name AS sectionName, section_position AS sectionPosition,
                quantity, unit, item, preparation, optional
         FROM recipe_ingredients WHERE recipe_id = ?
         ORDER BY section_position, position`,
      )
      .all(recipeId) as Array<Omit<Ingredient, "optional"> & {
        sectionName: string | null;
        sectionPosition: number;
        optional: 0 | 1;
      }>;
    const instructionRows = this.db
      .prepare(
        `SELECT section_name AS sectionName, section_position AS sectionPosition, instruction
         FROM recipe_instructions WHERE recipe_id = ?
         ORDER BY section_position, position`,
      )
      .all(recipeId) as Array<{ sectionName: string | null; sectionPosition: number; instruction: string }>;
    const tags = this.db
      .prepare("SELECT tag FROM recipe_tags WHERE recipe_id = ? ORDER BY position")
      .all(recipeId) as Array<{ tag: string }>;

    const ingredientSections = new Map<number, IngredientSection>();
    for (const row of ingredientRows) {
      const section = ingredientSections.get(row.sectionPosition) ?? {
        name: row.sectionName,
        ingredients: [],
      };
      section.ingredients.push({
        quantity: row.quantity,
        unit: row.unit,
        item: row.item,
        preparation: row.preparation,
        optional: Boolean(row.optional),
      });
      ingredientSections.set(row.sectionPosition, section);
    }
    const instructionSections = new Map<number, InstructionSection>();
    for (const row of instructionRows) {
      const section = instructionSections.get(row.sectionPosition) ?? {
        name: row.sectionName,
        steps: [],
      };
      section.steps.push(row.instruction);
      instructionSections.set(row.sectionPosition, section);
    }

    return {
      ...recipe,
      ...detail,
      tags: tags.map((row) => row.tag),
      ingredientSections: [...ingredientSections.values()],
      instructionSections: [...instructionSections.values()],
    };
  }

  updateRecipeContent(recipeId: string, content: RecipeContent): RecipeDetail {
    this.getRecipe(recipeId);
    const save = this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE recipe_details SET kind = ?, content_status = ?, description = ?,
             yield_text = ?, prep_minutes = ?, cook_minutes = ?, source_name = ?,
             source_url = ?, source_accessed_at = ?, adaptation_notes = ?,
             updated_at = CURRENT_TIMESTAMP
           WHERE recipe_id = ?`,
        )
        .run(
          content.kind,
          content.contentStatus,
          content.description,
          content.yieldText,
          content.prepMinutes,
          content.cookMinutes,
          content.sourceName,
          content.sourceUrl,
          content.sourceAccessedAt,
          content.adaptationNotes,
          recipeId,
        );
      this.db.prepare("DELETE FROM recipe_ingredients WHERE recipe_id = ?").run(recipeId);
      this.db.prepare("DELETE FROM recipe_instructions WHERE recipe_id = ?").run(recipeId);
      this.db.prepare("DELETE FROM recipe_tags WHERE recipe_id = ?").run(recipeId);

      const insertIngredient = this.db.prepare(
        `INSERT INTO recipe_ingredients
          (recipe_id, section_name, section_position, position, quantity, unit, item, preparation, optional)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      content.ingredientSections.forEach((section, sectionIndex) => {
        section.ingredients.forEach((ingredient, index) => {
          insertIngredient.run(
            recipeId,
            section.name,
            sectionIndex + 1,
            index + 1,
            ingredient.quantity,
            ingredient.unit,
            ingredient.item,
            ingredient.preparation,
            Number(ingredient.optional),
          );
        });
      });
      const insertInstruction = this.db.prepare(
        `INSERT INTO recipe_instructions
          (recipe_id, section_name, section_position, position, instruction)
         VALUES (?, ?, ?, ?, ?)`,
      );
      content.instructionSections.forEach((section, sectionIndex) => {
        section.steps.forEach((instruction, index) => {
          insertInstruction.run(recipeId, section.name, sectionIndex + 1, index + 1, instruction);
        });
      });
      const insertTag = this.db.prepare(
        "INSERT INTO recipe_tags (recipe_id, tag, position) VALUES (?, ?, ?)",
      );
      content.tags.forEach((tag, index) => insertTag.run(recipeId, tag, index + 1));
    });
    save();
    return this.getRecipeDetail(recipeId);
  }

  /** Save the unified editor's title/details and method as a single transaction. */
  updateRecipeAndContent(
    recipeId: string,
    metadata: { name: string; normalizationStatus: string; notes: string | null; dishRole: DishRole | null },
    content: RecipeContent,
  ): RecipeDetail {
    return this.db.transaction(() => {
      this.updateRecipe(recipeId, metadata.name, metadata.normalizationStatus, metadata.notes, metadata.dishRole);
      return this.updateRecipeContent(recipeId, content);
    })();
  }

  listEntries(recipeId: string): PlanEntry[] {
    this.getRecipe(recipeId);
    const rows = this.db
      .prepare(
        `${this.entrySelect()}
         WHERE EXISTS (
           SELECT 1 FROM plan_entry_components c
           WHERE c.entry_id = e.entry_id AND c.recipe_id = ?
         )
         ORDER BY p.source_file, e.source_page, e.sequence_in_plan`,
      )
      .all(recipeId) as EntryRow[];
    return this.hydrateEntries(rows);
  }

  createRecipe(name: string, normalizationStatus: string, notes: string | null, dishRole: DishRole): Recipe {
    const create = this.db.transaction(() => {
      this.assertUniqueName(name);
      const row = this.db
        .prepare(
          `SELECT COALESCE(MAX(CAST(SUBSTR(recipe_id, 2) AS INTEGER)), 0) AS maxId
           FROM recipes WHERE recipe_id GLOB 'R[0-9]*'`,
        )
        .get() as { maxId: number };
      const recipeId = `R${String(row.maxId + 1).padStart(4, "0")}`;
      this.db
        .prepare(
          "INSERT INTO recipes (recipe_id, name, normalization_status, notes, dish_role) VALUES (?, ?, ?, ?, ?)",
        )
        .run(recipeId, name, normalizationStatus, notes, dishRole);
      this.db.prepare("INSERT INTO recipe_details (recipe_id) VALUES (?)").run(recipeId);
      return recipeId;
    });
    return this.getRecipe(create());
  }

  updateRecipe(
    recipeId: string,
    name: string,
    normalizationStatus: string,
    notes: string | null,
    dishRole: DishRole | null,
  ): Recipe {
    this.getRecipe(recipeId);
    this.assertUniqueName(name, recipeId);
    this.db
      .prepare(
        "UPDATE recipes SET name = ?, normalization_status = ?, notes = ?, dish_role = ? WHERE recipe_id = ?",
      )
      .run(name, normalizationStatus, notes, dishRole, recipeId);
    return this.getRecipe(recipeId);
  }

  async mergeRecipes(sourceRecipeIds: string[], targetRecipeId: string) {
    const sources = [...new Set(sourceRecipeIds)].filter((id) => id !== targetRecipeId);
    if (sources.length === 0) {
      throw new CatalogError("Choose at least one different recipe to replace.");
    }
    const target = this.getRecipe(targetRecipeId);
    this.assertRecipesExist(sources);
    const sourceRoles = this.db.prepare(
      `SELECT dish_role AS dishRole FROM recipes WHERE recipe_id IN (${sources.map(() => "?").join(", ")})`,
    ).all(...sources) as Array<{ dishRole: DishRole | null }>;
    const roles = [target.dishRole, ...sourceRoles.map((row) => row.dishRole)].filter(Boolean) as DishRole[];
    const mergedRole: DishRole | null = roles.includes("both") || (roles.includes("main") && roles.includes("side"))
      ? "both" : roles[0] ?? null;
    const populated = this.db
      .prepare(
        `SELECT recipe_id AS recipeId FROM recipe_details
         WHERE recipe_id IN (${sources.map(() => "?").join(", ")})
           AND content_status <> 'empty'`,
      )
      .all(...sources) as Array<{ recipeId: string }>;
    if (target.contentStatus !== "empty" && populated.length > 0) {
      throw new CatalogError("Both the destination and a selected recipe have content. Resolve their recipe details before merging.", 409);
    }
    if (target.contentStatus === "empty" && populated.length > 1) {
      throw new CatalogError("More than one selected recipe has content. Merge them individually after choosing which recipe details to keep.", 409);
    }
    await this.backup();

    const merge = this.db.transaction(() => {
      this.db.prepare("UPDATE recipes SET dish_role = ? WHERE recipe_id = ?").run(mergedRole, targetRecipeId);
      const placeholders = sources.map(() => "?").join(", ");
      const components = this.db
        .prepare(
          `SELECT entry_id AS entryId, recipe_id AS recipeId, role, position
           FROM plan_entry_components WHERE recipe_id IN (${placeholders})
           ORDER BY entry_id, CASE role WHEN 'main' THEN 0 ELSE 1 END, position`,
        )
        .all(...sources) as Array<{
          entryId: string;
          recipeId: string;
          role: "main" | "side";
          position: number;
        }>;
      const affectedEntries = new Set<string>();
      for (const component of components) {
        this.replaceComponent(component, targetRecipeId);
        affectedEntries.add(component.entryId);
      }
      for (const entryId of affectedEntries) this.reorderSides(entryId);
      if (target.contentStatus === "empty" && populated.length === 1) {
        this.transferRecipeContent(populated[0].recipeId, targetRecipeId);
      }
      this.db.prepare(`DELETE FROM recipes WHERE recipe_id IN (${placeholders})`).run(...sources);
      return affectedEntries.size;
    });

    const updatedEntryCount = merge();
    return {
      target: this.getRecipe(targetRecipeId),
      replacedRecipeCount: sources.length,
      updatedEntryCount,
    };
  }

  async deleteRecipe(recipeId: string) {
    const recipe = this.getRecipe(recipeId);
    if (recipe.usageCount > 0) {
      throw new CatalogError(
        `${recipe.name} is used by ${recipe.usageCount} entries. Replace or remove those components first.`,
        409,
      );
    }
    await this.backup();
    this.db.prepare("DELETE FROM recipes WHERE recipe_id = ?").run(recipeId);
  }

  updateEntry(entryId: string, update: EntryUpdate): PlanEntry {
    this.getEntry(entryId);
    const sideRecipeIds = [...new Set(update.sideRecipeIds)];
    if (sideRecipeIds.length !== update.sideRecipeIds.length) {
      throw new CatalogError("A side recipe can only appear once in a meal.");
    }
    if (update.mainRecipeId && sideRecipeIds.includes(update.mainRecipeId)) {
      throw new CatalogError("The main recipe cannot also be a side in the same meal.");
    }
    const recipeIds = [update.mainRecipeId, ...sideRecipeIds].filter(Boolean) as string[];
    this.assertRecipesExist(recipeIds);

    const save = this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE plan_entries SET
            day_of_week = ?, original_text = ?, entry_type = ?, review_status = ?, review_note = ?
           WHERE entry_id = ?`,
        )
        .run(
          update.dayOfWeek,
          update.originalText,
          update.entryType,
          update.reviewStatus,
          update.reviewNote,
          entryId,
        );
      this.db.prepare("DELETE FROM plan_entry_components WHERE entry_id = ?").run(entryId);
      const insert = this.db.prepare(
        `INSERT INTO plan_entry_components (entry_id, recipe_id, role, position)
         VALUES (?, ?, ?, ?)`,
      );
      if (update.mainRecipeId) insert.run(entryId, update.mainRecipeId, "main", 1);
      sideRecipeIds.forEach((recipeId, index) => insert.run(entryId, recipeId, "side", index + 1));
    });
    save();
    return this.getEntry(entryId);
  }

  async reassignRecipeInEntries(
    entryIds: string[],
    sourceRecipeId: string,
    targetRecipeId: string,
  ) {
    const ids = [...new Set(entryIds)];
    if (ids.length === 0) throw new CatalogError("Choose at least one entry to replace.");
    if (sourceRecipeId === targetRecipeId) {
      throw new CatalogError("Choose a different destination recipe.");
    }
    this.getRecipe(sourceRecipeId);
    const target = this.getRecipe(targetRecipeId);
    const placeholders = ids.map(() => "?").join(", ");
    const components = this.db
      .prepare(
        `SELECT entry_id AS entryId, recipe_id AS recipeId, role, position
         FROM plan_entry_components
         WHERE recipe_id = ? AND entry_id IN (${placeholders})`,
      )
      .all(sourceRecipeId, ...ids) as Array<{
        entryId: string;
        recipeId: string;
        role: "main" | "side";
        position: number;
      }>;
    if (components.length !== ids.length) {
      throw new CatalogError("One or more selected entries no longer use this recipe.", 409);
    }
    await this.backup();
    const replace = this.db.transaction(() => {
      for (const component of components) this.replaceComponent(component, targetRecipeId);
      for (const entryId of ids) this.reorderSides(entryId);
    });
    replace();
    return { target, updatedEntryCount: ids.length };
  }

  async deleteEntry(entryId: string) {
    this.getEntry(entryId);
    await this.backup();
    this.db.prepare("DELETE FROM plan_entries WHERE entry_id = ?").run(entryId);
  }

  private getRecipe(recipeId: string): Recipe {
    const recipe = this.db
      .prepare(
        `SELECT
          r.recipe_id AS recipeId, r.name, r.normalization_status AS normalizationStatus,
           r.notes, r.dish_role AS dishRole, d.kind, d.content_status AS contentStatus,
          d.experience_status AS experienceStatus,
          COUNT(DISTINCT c.entry_id) AS usageCount,
          COUNT(DISTINCT CASE WHEN c.role = 'main' THEN c.entry_id END) AS mainUses,
          COUNT(DISTINCT CASE WHEN c.role = 'side' THEN c.entry_id END) AS sideUses,
          COUNT(DISTINCT CASE WHEN e.review_status = 'needs_review' THEN e.entry_id END) AS reviewCount
         FROM recipes r
         JOIN recipe_details d ON d.recipe_id = r.recipe_id
         LEFT JOIN plan_entry_components c ON c.recipe_id = r.recipe_id
         LEFT JOIN plan_entries e ON e.entry_id = c.entry_id
         WHERE r.recipe_id = ? GROUP BY r.recipe_id`,
      )
      .get(recipeId) as Recipe | undefined;
    if (!recipe) throw new CatalogError("Recipe not found.", 404);
    return recipe;
  }

  private getEntry(entryId: string): PlanEntry {
    const row = this.db
      .prepare(`${this.entrySelect()} WHERE e.entry_id = ?`)
      .get(entryId) as EntryRow | undefined;
    if (!row) throw new CatalogError("Plan entry not found.", 404);
    return this.hydrateEntries([row])[0];
  }

  private hydrateEntries(rows: EntryRow[]): PlanEntry[] {
    if (rows.length === 0) return [];
    const placeholders = rows.map(() => "?").join(", ");
    const components = this.db
      .prepare(
        `SELECT c.entry_id AS entryId, c.role, c.position,
                r.recipe_id AS recipeId, r.name
         FROM plan_entry_components c
         JOIN recipes r ON r.recipe_id = c.recipe_id
         WHERE c.entry_id IN (${placeholders})
         ORDER BY c.entry_id, CASE c.role WHEN 'main' THEN 0 ELSE 1 END, c.position`,
      )
      .all(...rows.map((row) => row.entryId)) as Array<{
        entryId: string;
        role: "main" | "side";
        position: number;
        recipeId: string;
        name: string;
      }>;
    const byEntry = new Map<string, typeof components>();
    for (const component of components) {
      const list = byEntry.get(component.entryId) ?? [];
      list.push(component);
      byEntry.set(component.entryId, list);
    }
    return rows.map((row) => {
      const entryComponents = byEntry.get(row.entryId) ?? [];
      const main = entryComponents.find((component) => component.role === "main") ?? null;
      return {
        ...row,
        main: main ? { recipeId: main.recipeId, name: main.name } : null,
        sides: entryComponents
          .filter((component) => component.role === "side")
          .map(({ recipeId, name }) => ({ recipeId, name })),
      };
    });
  }

  private entrySelect() {
    return `SELECT
      e.entry_id AS entryId, e.plan_id AS planId, e.source_page AS sourcePage,
      e.sequence_in_plan AS sequenceInPlan, e.day_of_week AS dayOfWeek,
      e.original_text AS originalText, e.standard_name AS legacyStandardName,
      e.sides AS legacySides, e.entry_type AS entryType,
      e.review_status AS reviewStatus, e.review_note AS reviewNote,
      p.source_file AS sourceFile, p.group_label AS groupLabel
    FROM plan_entries e JOIN plans p ON p.plan_id = e.plan_id`;
  }

  private replaceComponent(
    component: {
      entryId: string;
      recipeId: string;
      role: "main" | "side";
      position: number;
    },
    targetRecipeId: string,
  ) {
    const existingTarget = this.db
      .prepare(
        `SELECT role, position FROM plan_entry_components
         WHERE entry_id = ? AND recipe_id = ?`,
      )
      .get(component.entryId, targetRecipeId) as
      | { role: "main" | "side"; position: number }
      | undefined;

    if (!existingTarget) {
      this.db
        .prepare(
          `UPDATE plan_entry_components SET recipe_id = ?
           WHERE entry_id = ? AND recipe_id = ? AND role = ? AND position = ?`,
        )
        .run(
          targetRecipeId,
          component.entryId,
          component.recipeId,
          component.role,
          component.position,
        );
      return;
    }

    if (component.role === "main" && existingTarget.role === "side") {
      this.db
        .prepare(
          "DELETE FROM plan_entry_components WHERE entry_id = ? AND recipe_id = ? AND role = 'side'",
        )
        .run(component.entryId, targetRecipeId);
      this.db
        .prepare(
          `UPDATE plan_entry_components SET recipe_id = ?
           WHERE entry_id = ? AND recipe_id = ? AND role = 'main'`,
        )
        .run(targetRecipeId, component.entryId, component.recipeId);
      return;
    }

    this.db
      .prepare(
        `DELETE FROM plan_entry_components
         WHERE entry_id = ? AND recipe_id = ? AND role = ? AND position = ?`,
      )
      .run(component.entryId, component.recipeId, component.role, component.position);
  }

  private reorderSides(entryId: string) {
    const sides = this.db
      .prepare(
        "SELECT recipe_id AS recipeId FROM plan_entry_components WHERE entry_id = ? AND role = 'side' ORDER BY position",
      )
      .all(entryId) as Array<{ recipeId: string }>;
    this.db
      .prepare("DELETE FROM plan_entry_components WHERE entry_id = ? AND role = 'side'")
      .run(entryId);
    const insert = this.db.prepare(
      "INSERT INTO plan_entry_components (entry_id, recipe_id, role, position) VALUES (?, ?, 'side', ?)",
    );
    sides.forEach((side, index) => insert.run(entryId, side.recipeId, index + 1));
  }

  private transferRecipeContent(sourceRecipeId: string, targetRecipeId: string) {
    this.db
      .prepare(
        `UPDATE recipe_details SET
           kind = source.kind, content_status = source.content_status,
           description = source.description, yield_text = source.yield_text,
           prep_minutes = source.prep_minutes, cook_minutes = source.cook_minutes,
           source_name = source.source_name, source_url = source.source_url,
           source_accessed_at = source.source_accessed_at,
           adaptation_notes = source.adaptation_notes, updated_at = CURRENT_TIMESTAMP
         FROM recipe_details AS source
         WHERE recipe_details.recipe_id = ? AND source.recipe_id = ?`,
      )
      .run(targetRecipeId, sourceRecipeId);
    this.db
      .prepare("UPDATE recipe_ingredients SET recipe_id = ? WHERE recipe_id = ?")
      .run(targetRecipeId, sourceRecipeId);
    this.db
      .prepare("UPDATE recipe_instructions SET recipe_id = ? WHERE recipe_id = ?")
      .run(targetRecipeId, sourceRecipeId);
    this.db
      .prepare("UPDATE recipe_tags SET recipe_id = ? WHERE recipe_id = ?")
      .run(targetRecipeId, sourceRecipeId);
  }

  private assertUniqueName(name: string, exceptRecipeId?: string) {
    const duplicate = this.db
      .prepare(
        `SELECT recipe_id AS recipeId FROM recipes
         WHERE name = ? COLLATE NOCASE AND (? IS NULL OR recipe_id <> ?)`,
      )
      .get(name, exceptRecipeId ?? null, exceptRecipeId ?? null) as
      | { recipeId: string }
      | undefined;
    if (duplicate) throw new CatalogError("A recipe with that name already exists.", 409);
  }

  private assertRecipesExist(recipeIds: string[]) {
    const ids = [...new Set(recipeIds)];
    if (ids.length === 0) return;
    const placeholders = ids.map(() => "?").join(", ");
    const row = this.db
      .prepare(`SELECT COUNT(*) AS count FROM recipes WHERE recipe_id IN (${placeholders})`)
      .get(...ids) as { count: number };
    if (row.count !== ids.length) throw new CatalogError("One or more recipes no longer exist.", 404);
  }

  private async backup() {
    mkdirSync(this.backupDirectory, { recursive: true });
    const stamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
    const random = Math.random().toString(36).slice(2, 8);
    const filename = `${basename(this.databasePath, ".sqlite")}-${stamp}-${random}.sqlite`;
    await this.db.backup(join(this.backupDirectory, filename));
  }
}
