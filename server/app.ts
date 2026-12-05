import express, { type ErrorRequestHandler } from "express";
import { z } from "zod";
import { Catalog, CatalogError } from "./catalog";

const nullableText = (maximum: number) => z.string().trim().max(maximum).nullable();

const recipeBody = z.object({
  name: z.string().trim().min(1).max(160),
  normalizationStatus: z.string().trim().min(1).max(80).default("provisional"),
  notes: nullableText(2000).default(null),
  dishRole: z.enum(["main", "side", "both"]),
});
export const recipeUpdateBody = recipeBody.extend({ dishRole: z.enum(["main", "side", "both"]).nullable() });

export const recipeContentBody = z.object({
  kind: z.enum(["prepared_dish", "simple_preparation", "collection", "placeholder"]),
  contentStatus: z.enum(["empty", "researched_draft", "verified"]),
  description: nullableText(5000),
  yieldText: nullableText(160),
  prepMinutes: z.number().int().min(0).max(100000).nullable(),
  cookMinutes: z.number().int().min(0).max(100000).nullable(),
  sourceName: nullableText(300),
  sourceUrl: z.string().trim().url().max(2000).nullable(),
  sourceAccessedAt: nullableText(40),
  adaptationNotes: nullableText(5000),
  tags: z.array(z.string().trim().min(1).max(80)).max(100)
    .transform((tags) => [...new Set(tags)]),
  ingredientSections: z.array(z.object({
    name: nullableText(160),
    ingredients: z.array(z.object({
      quantity: nullableText(80),
      unit: nullableText(80),
      item: z.string().trim().min(1).max(500),
      preparation: nullableText(500),
      optional: z.boolean(),
    })).max(500),
  })).max(100),
  instructionSections: z.array(z.object({
    name: nullableText(160),
    steps: z.array(z.string().trim().min(1).max(5000)).max(500),
  })).max(100),
});

const mergeBody = z.object({
  sourceRecipeIds: z.array(z.string().min(1)).min(1).max(500),
  targetRecipeId: z.string().min(1),
});

const entryBody = z.object({
  dayOfWeek: nullableText(40),
  originalText: nullableText(1000),
  mainRecipeId: z.string().min(1).nullable(),
  sideRecipeIds: z.array(z.string().min(1)).max(1000),
  entryType: z.string().trim().min(1).max(80),
  reviewStatus: nullableText(80),
  reviewNote: nullableText(1000),
});

const reassignBody = z.object({
  entryIds: z.array(z.string().min(1)).min(1).max(1000),
  sourceRecipeId: z.string().min(1),
  targetRecipeId: z.string().min(1),
});

export function createApp(catalog: Catalog, productionClientPath?: string) {
  const app = express();
  app.use(express.json({ limit: "250kb" }));

  app.get("/api/recipes", (_request, response) => {
    response.json({ recipes: catalog.listRecipes() });
  });

  app.get("/api/recipes/:recipeId/entries", (request, response) => {
    response.json({ entries: catalog.listEntries(request.params.recipeId) });
  });

  app.get("/api/recipes/:recipeId", (request, response) => {
    response.json({ recipe: catalog.getRecipeDetail(request.params.recipeId) });
  });

  app.post("/api/recipes", (request, response) => {
    const body = recipeBody.parse(request.body);
    response.status(201).json({
      recipe: catalog.createRecipe(body.name, body.normalizationStatus, body.notes, body.dishRole),
    });
  });

  app.patch("/api/recipes/:recipeId", (request, response) => {
    const body = recipeUpdateBody.parse(request.body);
    response.json({
      recipe: catalog.updateRecipe(
        request.params.recipeId,
        body.name,
        body.normalizationStatus,
        body.notes,
        body.dishRole,
      ),
    });
  });

  app.put("/api/recipes/:recipeId/content", (request, response) => {
    const body = recipeContentBody.parse(request.body);
    response.json({ recipe: catalog.updateRecipeContent(request.params.recipeId, body) });
  });

  app.post("/api/recipes/merge", async (request, response) => {
    const body = mergeBody.parse(request.body);
    response.json(await catalog.mergeRecipes(body.sourceRecipeIds, body.targetRecipeId));
  });

  app.delete("/api/recipes/:recipeId", async (request, response) => {
    await catalog.deleteRecipe(request.params.recipeId);
    response.status(204).send();
  });

  app.patch("/api/entries/:entryId", (request, response) => {
    const body = entryBody.parse(request.body);
    response.json({ entry: catalog.updateEntry(request.params.entryId, body) });
  });

  app.post("/api/entries/reassign", async (request, response) => {
    const body = reassignBody.parse(request.body);
    response.json(
      await catalog.reassignRecipeInEntries(
        body.entryIds,
        body.sourceRecipeId,
        body.targetRecipeId,
      ),
    );
  });

  app.delete("/api/entries/:entryId", async (request, response) => {
    await catalog.deleteEntry(request.params.entryId);
    response.status(204).send();
  });

  if (productionClientPath) {
    app.use("/api", (_request, response) => {
      response.status(404).json({ error: "API route not found." });
    });
    app.use(express.static(productionClientPath));
    app.use((_request, response) => response.sendFile("index.html", { root: productionClientPath }));
  }

  const errorHandler: ErrorRequestHandler = (error, _request, response, _next) => {
    if (error instanceof z.ZodError) {
      response.status(400).json({ error: error.issues[0]?.message ?? "Invalid request." });
      return;
    }
    if (error instanceof CatalogError) {
      response.status(error.status).json({ error: error.message });
      return;
    }
    console.error(error);
    response.status(500).json({ error: "An unexpected database error occurred." });
  };
  app.use(errorHandler);

  return app;
}
