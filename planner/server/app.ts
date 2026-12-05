import express from "express";
import { z } from "zod";
import { PlannerCatalog, PlannerError } from "./catalog";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a YYYY-MM-DD date.");
const status = z.enum(["known", "untried"]);
const quickRecipeBody = z.object({
  role: z.enum(["main", "side"]),
  position: z.number().int().min(1).max(3),
  name: z.string().trim().min(1).max(160),
  ingredients: z.array(z.object({
    quantity: z.string().trim().max(80).nullable(),
    unit: z.string().trim().max(80).nullable(),
    item: z.string().trim().min(1).max(500),
  })).max(100),
}).refine((body) => body.role !== "main" || body.position === 1, "The main dish belongs in slot 1.");
export function createApp(catalog: PlannerCatalog) {
  const app = express(); app.use(express.json());
  app.get("/api/plans", (_req, res) => res.json({ plans: catalog.listPlans() }));
  app.get("/api/plans/:id", (req, res) => res.json({ plan: catalog.getPlan(req.params.id) }));
  app.put("/api/plans/:id/shopping-check", (req, res) => {
    const body = z.object({ itemKey: z.string().min(1).max(500), checked: z.boolean() }).parse(req.body);
    res.json({ checkedIngredients: catalog.setShoppingCheck(req.params.id, body.itemKey, body.checked) });
  });
  app.get("/api/recipes", (req, res) => {
    const parsed = z.object({ query: z.string().optional(), experience: status.optional(), role: z.enum(["main", "side"]).optional() }).parse(req.query);
    res.json({ recipes: catalog.searchRecipes(parsed.query ?? "", parsed.experience, true, parsed.role ?? "main") });
  });
  app.post("/api/plans", (req, res) => { const body = z.object({ startDate: date, dayCount: z.number().int().min(1).max(31) }).parse(req.body); res.status(201).json({ plan: catalog.createPlan(body.startDate, body.dayCount) }); });
  app.post("/api/plans/:id/reuse", (req, res) => { const body = z.object({ startDate: date }).parse(req.body); res.status(201).json({ plan: catalog.reusePlan(req.params.id, body.startDate) }); });
  app.delete("/api/plans/:id", (req, res) => { catalog.deletePlan(req.params.id); res.status(204).end(); });
  app.put("/api/plans/:id/meal-order", (req, res) => { const body = z.object({ dayIds: z.array(z.number().int().positive()) }).parse(req.body); res.json({ plan: catalog.reorderMeals(req.params.id, body.dayIds) }); });
  app.post("/api/plans/:id/days/:dayId/recipe", (req, res) => { const body = z.object({ recipeId: z.string().min(1) }).parse(req.body); res.json({ plan: catalog.addRecipe(req.params.id, Number(req.params.dayId), body.recipeId) }); });
  app.post("/api/plans/:id/days/:dayId/quick-recipe", (req, res) => {
    const body = quickRecipeBody.parse(req.body);
    res.status(201).json({ plan: catalog.createAndAddRecipe(req.params.id, Number(req.params.dayId), body) });
  });
  app.post("/api/plans/:id/days/:dayId/sides", (req, res) => { const body = z.object({ recipeId: z.string().min(1), position: z.number().int().min(1).max(3) }).parse(req.body); res.json({ plan: catalog.addSide(req.params.id, Number(req.params.dayId), body.recipeId, body.position) }); });
  app.delete("/api/plans/:id/days/:dayId/sides/:position", (req, res) => res.json({ plan: catalog.removeSide(req.params.id, Number(req.params.dayId), Number(req.params.position)) }));
  app.put("/api/plans/:id/days/:dayId/sides/order", (req, res) => { const body = z.object({ from: z.number().int().min(1).max(3), to: z.number().int().min(1).max(3) }).parse(req.body); res.json({ plan: catalog.moveSide(req.params.id, Number(req.params.dayId), body.from, body.to) }); });
  app.post("/api/plans/:id/days/:dayId/deal", (req, res) => { const body = z.object({ experienceStatus: status }).parse(req.body); res.json({ plan: catalog.dealRecipe(req.params.id, Number(req.params.dayId), body.experienceStatus) }); });
  app.delete("/api/plans/:id/days/:dayId/recipe", (req, res) => res.json({ plan: catalog.clearDay(req.params.id, Number(req.params.dayId)) }));
  app.delete("/api/plans/:id/days/:dayId", (req, res) => res.json({ plan: catalog.deleteEmptyDay(req.params.id, Number(req.params.dayId)) }));
  app.patch("/api/plans/:id/recipes/:dayRecipeId/rating", (req, res) => { const body = z.object({ rating: z.number().int().min(1).max(5).nullable() }).parse(req.body); res.json({ plan: catalog.rateRecipe(req.params.id, Number(req.params.dayRecipeId), body.rating) }); });
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (error instanceof PlannerError) return res.status(error.status).json({ error: error.message });
    if (error instanceof z.ZodError) return res.status(400).json({ error: error.issues[0]?.message ?? "Invalid request." });
    console.error(error); return res.status(500).json({ error: "Unexpected server error." });
  });
  return app;
}
