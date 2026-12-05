import { useEffect, useMemo, useRef, useState } from "react";

type Summary = {
  recipeId: string;
  name: string;
  kind: "prepared_dish" | "simple_preparation" | "collection" | "placeholder";
  contentStatus: "empty" | "researched_draft" | "verified";
  description: string | null;
  ingredientCount: number;
  stepCount: number;
};
type Detail = Summary & {
  yieldText: string | null;
  prepMinutes: number | null;
  cookMinutes: number | null;
  sourceName: string | null;
  sourceUrl: string | null;
  ingredientSections: Array<{ name: string | null; ingredients: Array<{
    quantity: string | null; unit: string | null; item: string; preparation: string | null; optional: boolean;
  }> }>;
  instructionSections: Array<{ name: string | null; steps: string[] }>;
};

function recipeIdFromPath() {
  const match = /^\/recipes\/([^/]+)\/?$/.exec(window.location.pathname);
  if (!match) return null;
  try { return decodeURIComponent(match[1]); } catch { return null; }
}

async function get<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(path, { signal });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error ?? "Could not load recipes. Please try again.");
  }
  return response.json() as Promise<T>;
}

function recipeLabel(recipe: Summary) {
  if (recipe.kind === "collection") return "Collection";
  if (recipe.kind === "placeholder") return "Placeholder";
  if (!recipe.ingredientCount && !recipe.stepCount) return "No recipe yet";
  if (!recipe.stepCount) return "Ingredients only";
  if (recipe.contentStatus === "verified") return "Verified";
  return "Researched draft";
}

function formatIngredient(ingredient: Detail["ingredientSections"][number]["ingredients"][number]) {
  const amount = [ingredient.quantity, ingredient.unit].filter(Boolean).join(" ");
  return `${amount ? `${amount} ` : ""}${ingredient.item}${ingredient.preparation ? `, ${ingredient.preparation}` : ""}${ingredient.optional ? " (optional)" : ""}`;
}

export function App() {
  const [recipes, setRecipes] = useState<Summary[]>([]);
  const [listError, setListError] = useState<string | null>(null);
  const [listLoading, setListLoading] = useState(true);
  const [selectedId, setSelectedId] = useState(recipeIdFromPath);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [query, setQuery] = useState("");
  const listScroll = useRef(0);
  const readerRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    setListError(null);
    setListLoading(true);
    get<{ recipes: Summary[] }>("/api/recipes", controller.signal)
      .then((data) => setRecipes(data.recipes))
      .catch((error: Error) => { if (!controller.signal.aborted) setListError(error.message); })
      .finally(() => { if (!controller.signal.aborted) setListLoading(false); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const onPopState = () => setSelectedId(recipeIdFromPath());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    if (!selectedId) { setDetail(null); setDetailError(null); setDetailLoading(false); return; }
    const controller = new AbortController();
    setDetail(null);
    setDetailError(null);
    setDetailLoading(true);
    get<{ recipe: Detail }>(`/api/recipes/${encodeURIComponent(selectedId)}`, controller.signal)
      .then((data) => setDetail(data.recipe))
      .catch((error: Error) => { if (!controller.signal.aborted) setDetailError(error.message); })
      .finally(() => { if (!controller.signal.aborted) setDetailLoading(false); });
    return () => controller.abort();
  }, [selectedId]);

  useEffect(() => {
    if (selectedId) { window.scrollTo(0, 0); readerRef.current?.scrollTo(0, 0); }
    else window.scrollTo(0, listScroll.current);
  }, [selectedId]);

  const filtered = useMemo(() => {
    const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    return recipes.filter((recipe) => terms.every((term) =>
      `${recipe.name} ${recipe.description ?? ""}`.toLocaleLowerCase().includes(term)));
  }, [recipes, query]);

  function openRecipe(recipeId: string) {
    if (selectedId === recipeId) return;
    if (!selectedId) listScroll.current = window.scrollY;
    window.history.pushState(null, "", `/recipes/${encodeURIComponent(recipeId)}`);
    setSelectedId(recipeId);
  }
  function backToRecipes() {
    if (!selectedId) return;
    window.history.pushState(null, "", "/");
    setSelectedId(null);
  }

  return <div className={`app ${selectedId ? "has-selection" : ""}`}>
    <header className="app-header">
      <div className="brand"><span className="brand-mark" aria-hidden="true">✳</span><span>Supper <strong>Cookbook</strong></span></div>
      <span className="header-caption">The family recipe shelf</span>
    </header>
    <main className="layout">
      <section className="library" aria-label="Recipe library">
        <div className="library-heading">
          <p className="eyebrow">Your kitchen library</p>
          <h1>Find something<br /><em>good to make.</em></h1>
          <p className="library-count">{listLoading ? "Opening the cookbook…" : `${recipes.length} recipes, collections & ideas`}</p>
          <label className="search-box">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.7"/><path d="m16 16 5 5"/></svg>
            <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search recipes" aria-label="Search recipes" />
          </label>
        </div>
        {listError ? <p className="library-message" role="alert">{listError} <button onClick={() => window.location.reload()}>Try again</button></p>
          : listLoading ? <p className="library-message">Gathering recipes…</p>
          : filtered.length ? <div className="recipe-list" aria-label="Recipes">
              {filtered.map((recipe) => <button key={recipe.recipeId} className={`recipe-row ${selectedId === recipe.recipeId ? "selected" : ""}`} onClick={() => openRecipe(recipe.recipeId)} aria-current={selectedId === recipe.recipeId ? "page" : undefined}>
                <span className="row-text"><strong>{recipe.name}</strong><small>{recipeLabel(recipe)}</small></span>
                <span className="row-arrow" aria-hidden="true">↗</span>
              </button>)}
            </div>
          : <p className="library-message">No matches for “{query}”. Try another search.</p>}
      </section>

      <section className="reader" ref={readerRef} aria-label="Recipe">
        {selectedId ? <>
          <div className="reader-toolbar"><button className="back-button" onClick={backToRecipes}><span aria-hidden="true">←</span> All recipes</button><span className="toolbar-brand">Supper Cookbook</span></div>
          {detailLoading ? <div className="reader-message" role="status">Opening recipe…</div>
            : detailError ? <div className="reader-message" role="alert"><h2>Couldn’t open this recipe.</h2><p>{detailError}</p><button onClick={backToRecipes}>Back to recipes</button></div>
            : detail ? <RecipePage key={detail.recipeId} detail={detail} /> : null}
        </> : <div className="reader-welcome">
          <div className="welcome-illustration" aria-hidden="true"><span>✳</span></div>
          <p className="eyebrow">Welcome to your cookbook</p>
          <h2>A recipe for<br /><em>every day.</em></h2>
          <p>Pick a recipe from the shelf to see what you need and how to make it.</p>
        </div>}
      </section>
    </main>
  </div>;
}

function RecipePage({ detail }: { detail: Detail }) {
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const hasIngredients = detail.ingredientCount > 0;
  const hasSteps = detail.stepCount > 0;
  let stepNumber = 0;

  function toggleIngredient(key: string) {
    setChecked((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }

  return <article className="recipe-page">
    <div className="recipe-intro">
      <p className="eyebrow">From the recipe shelf <span className="intro-star">✳</span> {detail.recipeId}</p>
      <h1>{detail.name}</h1>
      <div className="recipe-badges">
        <span className="recipe-badge">{recipeLabel(detail)}</span>
        {detail.contentStatus !== "empty" && recipeLabel(detail) !== (detail.contentStatus === "verified" ? "Verified" : "Researched draft") &&
          <span className="recipe-badge subtle">{detail.contentStatus === "verified" ? "Verified" : "Researched draft"}</span>}
      </div>
      {detail.description && <p className="recipe-description">{detail.description}</p>}
      {(detail.yieldText || detail.prepMinutes !== null || detail.cookMinutes !== null) && <dl className="recipe-facts">
        {detail.yieldText && <div><dt>Makes</dt><dd>{detail.yieldText}</dd></div>}
        {detail.prepMinutes !== null && <div><dt>Prep</dt><dd>{detail.prepMinutes} min</dd></div>}
        {detail.cookMinutes !== null && <div><dt>Cook</dt><dd>{detail.cookMinutes} min</dd></div>}
      </dl>}
    </div>

    {hasIngredients ? <section className="recipe-section" aria-labelledby="ingredients-heading">
      <div className="section-heading"><span className="section-number">01 / WHAT YOU NEED</span><h2 id="ingredients-heading">Ingredients</h2><p>Tap ingredients to check them off as you go.</p></div>
      {detail.ingredientSections.map((section, sectionIndex) => <div className="ingredient-section" key={sectionIndex}>
        {section.name && <h3>{section.name}</h3>}
        <ul className="ingredient-list">{section.ingredients.map((ingredient, index) => {
          const key = `${sectionIndex}-${index}`;
          return <li key={key}><label className={checked.has(key) ? "is-checked" : ""}>
            <input type="checkbox" checked={checked.has(key)} onChange={() => toggleIngredient(key)} />
            <span className="check-icon" aria-hidden="true">✓</span><span>{formatIngredient(ingredient)}</span>
          </label></li>;
        })}</ul>
      </div>)}
    </section> : <section className="recipe-section empty-section"><span className="section-number">01 / WHAT YOU NEED</span><h2>Ingredients</h2><p>Ingredients haven’t been added to this record yet.</p></section>}

    {hasSteps ? <section className="recipe-section steps-section" aria-labelledby="steps-heading">
      <div className="section-heading"><span className="section-number">02 / HOW TO MAKE IT</span><h2 id="steps-heading">The steps</h2></div>
      {detail.instructionSections.map((section, sectionIndex) => {
        const firstStep = stepNumber + 1;
        stepNumber += section.steps.length;
        return <div className="instruction-section" key={sectionIndex}>
          {section.name && <h3>{section.name}</h3>}
          <ol className="step-list" start={firstStep}>{section.steps.map((step, index) => <li key={index}><span className="step-number" aria-hidden="true">{String(firstStep + index).padStart(2, "0")}</span><p>{step}</p></li>)}</ol>
        </div>;
      })}
    </section> : <section className="recipe-section empty-section steps-section"><span className="section-number">02 / HOW TO MAKE IT</span><h2>The steps</h2><p>{detail.kind === "collection" ? "This is a collection, rather than a standalone recipe." : detail.kind === "placeholder" ? "This is a meal idea, rather than a standalone recipe." : "Instructions haven’t been added to this record yet."}</p></section>}

    {(detail.sourceName || detail.sourceUrl) && <footer className="recipe-source"><span className="section-number">RECIPE SOURCE</span>{detail.sourceUrl ? <a href={detail.sourceUrl} target="_blank" rel="noopener noreferrer">{detail.sourceName || "View original recipe"} <span aria-hidden="true">↗</span></a> : <p>{detail.sourceName}</p>}</footer>}
  </article>;
}
