import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { afterEach, beforeEach, expect, it } from "vitest";
import { Catalog } from "../../server/catalog";
import { PlannerCatalog } from "../../planner/server/catalog";
import { createApp } from "../server/app";
import { fixture } from "./fixture";

let dir: string;
let catalog: Catalog;
let planner: PlannerCatalog;
let app: ReturnType<typeof createApp>;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "supper-"));
  const files = await fixture(dir);
  catalog = new Catalog(files.path, files.backups);
  planner = new PlannerCatalog(files.path);
  app = createApp(catalog, planner);
});
afterEach(() => { catalog.close(); planner.close(); rmSync(dir, { recursive: true, force: true }); });

it("reads all recipes and edits existing content through Cook", async () => {
  await request(app).get("/api/health").expect(200, { status: "ok", app: "Cook" });
  const list = await request(app).get("/api/recipes").expect(200);
  const id = list.body.recipes[0].recipeId;
  const detail = await request(app).get(`/api/recipes/${id}`).expect(200);
  const content = { ...detail.body.recipe, contentStatus: "verified",
    ingredientSections: [{ name: null, ingredients: [{ quantity: "2", unit: null, item: "apples", preparation: null, optional: false }] }],
    instructionSections: [{ name: null, steps: ["Slice apples."] }],
  };
  await request(app).put(`/api/recipes/${id}/content`).send(content).expect(200);
  expect(catalog.getRecipeDetail(id).instructionSections[0].steps).toEqual(["Slice apples."]);
  await request(app).put(`/api/recipes/${id}/content`).send({ ...content, contentStatus: "invented" }).expect(400);
});

it("only exposes creation through management and rejects planner quick creation", async () => {
  const body = { name: "New soup", dishRole: "main" };
  await request(app).post("/api/recipes").send(body).expect(404);
  await request(app).post("/api/planner/plans/fake/days/1/quick-recipe").send(body).expect(403);
  const created = await request(app).post("/api/manage/recipes").send(body).expect(201);
  expect(catalog.getRecipeDetail(created.body.recipe.recipeId).name).toBe("New soup");
});

it("saves title and method atomically and rejects invalid or duplicate metadata", async () => {
  const source = catalog.listRecipes()[0];
  const content = catalog.getRecipeDetail(source.recipeId);
  const metadata = { name: "Updated apple pie", notes: "Family notes", dishRole: "both", normalizationStatus: "normalized" };
  await request(app).put(`/api/recipes/${source.recipeId}/edit`).send({ metadata, content }).expect(200);
  expect(catalog.getRecipeDetail(source.recipeId).name).toBe(metadata.name);
  const changedContent = { ...content, description: "Should not be saved" };
  await request(app).put(`/api/recipes/${source.recipeId}/edit`).send({
    metadata: { ...metadata, name: "Pasta" }, content: changedContent,
  }).expect(409);
  expect(catalog.getRecipeDetail(source.recipeId).description).toBe(content.description);
  await request(app).put(`/api/recipes/${source.recipeId}/edit`).send({
    metadata: { ...metadata, name: "" }, content,
  }).expect(400);
});

it("keeps planner recipe searches distinct from the complete Cook catalog", async () => {
  const list = await request(app).get("/api/planner/recipes?query=Pasta").expect(200);
  expect(list.body.recipes.map((r: { name: string }) => r.name)).toEqual(["Pasta"]);
  await request(app).get("/api/planner/plans").expect(200);
});

it("protects used recipes and backs up before deleting unused recipes", async () => {
  const used = catalog.listRecipes()[0];
  await request(app).delete(`/api/manage/recipes/${used.recipeId}`).expect(409);
  const created = await request(app).post("/api/manage/recipes").send({ name: "Unused", dishRole: "side" }).expect(201);
  const before = readdirSync(join(dir, "backups")).length;
  await request(app).delete(`/api/recipes/${created.body.recipe.recipeId}`).expect(404);
  await request(app).delete(`/api/manage/recipes/${created.body.recipe.recipeId}`).expect(204);
  expect(readdirSync(join(dir, "backups")).length).toBe(before + 1);
});

it("merges through management with a backup and retains meal history", async () => {
  const [source, target] = catalog.listRecipes();
  const before = readdirSync(join(dir, "backups")).length;
  await request(app).post("/api/manage/recipes/merge").send({
    sourceRecipeIds: [source.recipeId], targetRecipeId: target.recipeId,
  }).expect(200);
  expect(catalog.listEntries(target.recipeId)).toHaveLength(2);
  expect(readdirSync(join(dir, "backups")).length).toBe(before + 1);
  await request(app).get(`/api/recipes/${source.recipeId}`).expect(404);
});
