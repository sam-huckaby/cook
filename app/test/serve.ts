import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Catalog } from "../../server/catalog";
import { PlannerCatalog } from "../../planner/server/catalog";
import { createApp } from "../server/app";
import { fixture } from "./fixture";

const dir = mkdtempSync(join(tmpdir(), "supper-browser-"));
const files = await fixture(dir);
const catalog = new Catalog(files.path, files.backups);
const planner = new PlannerCatalog(files.path);
const recipe = catalog.listRecipes()[0];
catalog.updateRecipeContent(recipe.recipeId, {
  ...catalog.getRecipeDetail(recipe.recipeId), contentStatus: "verified",
  ingredientSections: [{ name: null, ingredients: [{ quantity: "4", unit: null, item: "apples", preparation: null, optional: false }] }],
  instructionSections: [{ name: null, steps: ["Slice apples.", "Bake until tender."] }],
});
for (let index = 0; index < 30; index++) {
  catalog.createRecipe(`Shelf recipe ${String(index + 1).padStart(2, "0")}`, "provisional", null, "main");
}
const server = createApp(catalog, planner, resolve("dist/client")).listen(3109, "127.0.0.1");
function cleanup() {
  server.close(() => { catalog.close(); planner.close(); rmSync(dir, { recursive: true, force: true }); process.exit(0); });
}
process.on("SIGTERM", cleanup);
process.on("SIGINT", cleanup);
