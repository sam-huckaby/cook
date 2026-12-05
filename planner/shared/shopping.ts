export type ShoppingIngredient = { quantity: string | null; unit: string | null; item: string; preparation: string | null };
export type ShoppingOccurrence = { recipeName: string; ingredient: ShoppingIngredient };
export type ShoppingItem = { key: string; name: string; occurrences: ShoppingOccurrence[] };

export function ingredientKey(item: string): string {
  return item.trim().replace(/\s+/g, " ").toLowerCase();
}

export function shoppingItems(days: Array<{ recipes: Array<{ name: string; ingredients: ShoppingIngredient[] }> }>): ShoppingItem[] {
  const items = new Map<string, ShoppingItem>();
  for (const day of days) for (const recipe of day.recipes) for (const ingredient of recipe.ingredients) {
    const key = ingredientKey(ingredient.item);
    if (!key) continue;
    if (!items.has(key)) items.set(key, { key, name: ingredient.item.trim(), occurrences: [] });
    items.get(key)!.occurrences.push({ recipeName: recipe.name, ingredient });
  }
  return [...items.values()].sort((a, b) => a.name.localeCompare(b.name));
}
