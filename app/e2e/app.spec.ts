import { expect, test } from "@playwright/test";

test("cook, edit, plan, and return without losing cooking progress", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle("Cook");
  await expect(page.locator(".supper-header strong")).toHaveText("Cook");
  await expect(page.locator(".supper-header img")).toHaveAttribute("src", "/icon.svg");
  const cook = page.locator(".cook-panel");
  await cook.getByRole("button", { name: /Apple pie/ }).click();
  await expect(cook.getByRole("heading", { name: "Ingredients", exact: true })).toBeVisible();
  await expect(cook.locator(".recipe-details")).not.toHaveAttribute("open");
  await cook.getByRole("checkbox").first().check();
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "Plan" }).click();
  await expect(page.locator(".planner-panel")).toBeVisible();
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "Cook" }).click();
  await expect(cook.getByRole("checkbox").first()).toBeChecked();
  await cook.getByRole("button", { name: "Edit recipe" }).click();
  await expect(cook.locator(".cook-editor .recipe-details")).not.toHaveAttribute("open");
  await cook.getByRole("textbox", { name: "Quantity", exact: true }).fill("5");
  await cook.getByRole("button", { name: "Save recipe", exact: true }).click();
  await expect(cook.getByText("5 apples", { exact: true })).toBeVisible();
  await expect(cook.getByRole("checkbox").first()).toBeChecked();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("management is the only recipe-creation entry point", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: /New recipe|Add Recipe/ })).toHaveCount(0);
  await page.getByLabel("User menu").click();
  await page.getByRole("button", { name: "Manage recipes", exact: true }).click();
  await page.getByRole("button", { name: "+ New recipe", exact: true }).click();
  await page.getByRole("dialog").getByRole("textbox", { name: "Name", exact: true }).fill(`Browser soup ${test.info().project.name}`);
  await page.getByRole("dialog").getByRole("button", { name: "Create recipe", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "Plan" }).click();
  await page.getByRole("button", { name: /Create plan/ }).first().click();
  await page.getByRole("button", { name: "Deal the cards", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: /^Expand .* meal with/ }).first().click();
  await expect(page.locator(".expanded-meal")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole("button", { name: "Collapse meal", exact: true }).click();
  await page.locator(".pile-remove").first().click();
  await page.getByRole("button", { name: /Choose a recipe/ }).first().click();
  await expect(page.getByRole("dialog").getByRole("button", { name: "Add Recipe", exact: true })).toHaveCount(0);
  await page.getByRole("dialog").getByRole("button", { name: "Cancel", exact: true }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("search stays pinned, direct links work, and cancel leaves the recipe unchanged", async ({ page }, testInfo) => {
  await page.goto("/");
  const search = page.locator(".cook-panel").getByRole("searchbox");
  const initial = await search.boundingBox();
  await page.evaluate(() => {
    const library = document.querySelector(".library")!;
    if (getComputedStyle(library).overflowY === "auto") library.scrollTop = 700;
    else window.scrollTo(0, 700);
  });
  const pinned = await search.boundingBox();
  expect(Math.abs(pinned!.y - initial!.y)).toBeLessThan(2);
  await search.fill("Apple pie");
  await expect(page.locator(".library-count")).toHaveText("1 recipes, collections & ideas");
  await page.locator(".cook-panel").getByRole("button", { name: /Apple pie/ }).click();
  const path = new URL(page.url()).pathname;
  await page.reload();
  await expect(page.locator(".recipe-intro h1")).toHaveText("Apple pie");
  expect(new URL(page.url()).pathname).toBe(path);
  await page.getByRole("button", { name: "Edit recipe", exact: true }).click();
  await page.getByRole("textbox", { name: "Recipe name", exact: true }).fill("Unsaved rename");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.locator(".recipe-intro h1")).toHaveText("Apple pie");
  await page.screenshot({ path: testInfo.outputPath("recipe.png"), fullPage: true });
});
