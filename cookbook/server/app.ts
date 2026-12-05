import express from "express";
import { CookbookCatalog } from "./catalog";

export function createApp(catalog: CookbookCatalog, productionClientPath?: string) {
  const app = express();
  app.get("/api/recipes", (_request, response) => {
    response.json({ recipes: catalog.listRecipes() });
  });
  app.get("/api/recipes/:recipeId", (request, response) => {
    const recipe = catalog.getRecipe(request.params.recipeId);
    if (!recipe) { response.status(404).json({ error: "Recipe not found." }); return; }
    response.json({ recipe });
  });
  app.use("/api", (_request, response) => response.status(404).json({ error: "API route not found." }));
  if (productionClientPath) {
    app.use(express.static(productionClientPath));
    app.get("/{*path}", (_request, response) => response.sendFile("index.html", { root: productionClientPath }));
  }
  return app;
}
