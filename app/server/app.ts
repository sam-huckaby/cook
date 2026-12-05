import express from "express";
import { createApp as indexApp, recipeUpdateBody, recipeContentBody } from "../../server/app";
import { createApp as plannerApp } from "../../planner/server/app";
import { Catalog } from "../../server/catalog";
import { PlannerCatalog } from "../../planner/server/catalog";

export function createApp(catalog: Catalog, planner: PlannerCatalog, clientPath?: string) {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "250kb" }));
  app.get("/api/health", (_req, res) => {
    // Exercise both catalogs, not just the HTTP listener.
    catalog.listRecipes();
    planner.listPlans();
    res.json({ status: "ok", app: "Cook" });
  });
  // Separate API surfaces: creation and destructive recipe operations only exist in management.
  const management = indexApp(catalog);
  const plans = plannerApp(planner);
  app.use("/api/manage", (req, res, next) => { req.url = `/api${req.url}`; management(req, res, next); });
  app.use("/api/planner", (req, res, next) => {
    if (req.path.endsWith("/quick-recipe")) { res.status(403).json({ error: "Create recipes in Manage recipes." }); return; }
    req.url = `/api${req.url}`;
    plans(req, res, next);
  });
  app.get("/api/recipes", (_req, res) => res.json({ recipes: catalog.listRecipes() }));
  app.get("/api/recipes/:id", (req, res) => res.json({ recipe: catalog.getRecipeDetail(req.params.id) }));
  app.put("/api/recipes/:id/edit", (req, res, next) => {
    const metadata = recipeUpdateBody.safeParse(req.body?.metadata);
    const content = recipeContentBody.safeParse(req.body?.content);
    if (!metadata.success || !content.success) {
      res.status(400).json({ error: (!metadata.success ? metadata.error : !content.success ? content.error : null)?.issues[0]?.message ?? "Invalid recipe." });
      return;
    }
    try { res.json({ recipe: catalog.updateRecipeAndContent(req.params.id, metadata.data, content.data) }); }
    catch (error) { next(error); }
  });
  // Reuse content validation without exposing creation, merge or delete in Cook.
  app.put("/api/recipes/:id/content", management);
  app.patch("/api/recipes/:id", management);
  app.use("/api", (_req, res) => res.status(404).json({ error: "API route not found." }));
  if (clientPath) {
    app.use(express.static(clientPath));
    app.get("/{*path}", (_req, res) => res.sendFile("index.html", { root: clientPath }));
  }
  const errors: express.ErrorRequestHandler = (error, _req, res, _next) => {
    console.error(error);
    res.status(typeof error.status === "number" ? error.status : 500).json({
      error: error.status ? error.message : "Unexpected server error.",
    });
  };
  app.use(errors);
  return app;
}
