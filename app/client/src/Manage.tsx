import { FormEvent, startTransition, useDeferredValue, useEffect, useState } from "react";
import { RecipeContent, type RecipeContentDraft, type RecipeDetailData } from "./RecipeContent";
import { useDialog } from "./useDialog";

type DishRole = "main" | "side" | "both";

type Recipe = {
  recipeId: string;
  name: string;
  normalizationStatus: string | null;
  notes: string | null;
  dishRole: DishRole | null;
  usageCount: number;
  mainUses: number;
  sideUses: number;
  reviewCount: number;
  kind: "prepared_dish" | "simple_preparation" | "collection" | "placeholder";
  contentStatus: "empty" | "researched_draft" | "verified";
  experienceStatus: "known" | "untried";
};

type RecipeRef = Pick<Recipe, "recipeId" | "name">;

type PlanEntry = {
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

type EntryDraft = Pick<
  PlanEntry,
  "dayOfWeek" | "originalText" | "entryType" | "reviewStatus" | "reviewNote"
> & {
  mainRecipeId: string | null;
  sideRecipeIds: string[];
};

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url.replace("/api/", "/api/manage/"), {
    ...options,
    headers: options?.body ? { "Content-Type": "application/json", ...options.headers } : options?.headers,
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Request failed (${response.status}).`);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

function nullIfEmpty(value: string) {
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function App() {
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [selectedRecipeId, setSelectedRecipeId] = useState<string | null>(null);
  const [entries, setEntries] = useState<PlanEntry[]>([]);
  const [recipeDetail, setRecipeDetail] = useState<RecipeDetailData | null>(null);
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [statusFilter, setStatusFilter] = useState("all");
  const [roleFilter, setRoleFilter] = useState("all");
  const [dishRoleFilter, setDishRoleFilter] = useState("all");
  const [experienceFilter, setExperienceFilter] = useState("all");
  const [loading, setLoading] = useState(true);
  const [entriesLoading, setEntriesLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [mergeSources, setMergeSources] = useState<Set<string>>(new Set());
  const [showMerge, setShowMerge] = useState(false);
  const [selectedEntries, setSelectedEntries] = useState<Set<string>>(new Set());
  const [showReassign, setShowReassign] = useState(false);
  const [editingEntry, setEditingEntry] = useState<PlanEntry | null>(null);

  const selectedRecipe = recipes.find((recipe) => recipe.recipeId === selectedRecipeId) ?? null;
  const statuses = [...new Set(recipes.map((recipe) => recipe.normalizationStatus).filter(Boolean))] as string[];
  const filteredRecipes = recipes.filter((recipe) => {
    const matchesQuery = recipe.name.toLowerCase().includes(deferredQuery.trim().toLowerCase());
    const matchesStatus = statusFilter === "all" || recipe.normalizationStatus === statusFilter;
    const matchesRole = roleFilter === "all"
      || (roleFilter === "main" && recipe.mainUses > 0)
      || (roleFilter === "side" && recipe.sideUses > 0)
      || (roleFilter === "unused" && recipe.usageCount === 0);
    const matchesDishRole = dishRoleFilter === "all" || recipe.dishRole === dishRoleFilter
      || (dishRoleFilter === "main" && recipe.dishRole === "both")
      || (dishRoleFilter === "side" && recipe.dishRole === "both")
      || (dishRoleFilter === "unclassified" && recipe.dishRole === null);
    const matchesExperience = experienceFilter === "all" || recipe.experienceStatus === experienceFilter;
    return matchesQuery && matchesStatus && matchesRole && matchesDishRole && matchesExperience;
  });

  async function loadRecipes(preferredId?: string) {
    const { recipes: nextRecipes } = await request<{ recipes: Recipe[] }>("/api/recipes");
    setRecipes(nextRecipes);
    setSelectedRecipeId((current) => {
      const routeId = window.location.pathname.match(/^\/manage\/recipes\/(R\d+)$/)?.[1];
      const candidate = preferredId ?? routeId ?? current;
      if (candidate && nextRecipes.some((recipe) => recipe.recipeId === candidate)) return candidate;
      return nextRecipes[0]?.recipeId ?? null;
    });
  }

  async function loadEntries(recipeId: string) {
    const result = await request<{ entries: PlanEntry[] }>(`/api/recipes/${recipeId}/entries`);
    setEntries(result.entries);
  }

  async function loadRecipeDetail(recipeId: string) {
    const result = await request<{ recipe: RecipeDetailData }>(`/api/recipes/${recipeId}`);
    setRecipeDetail(result.recipe);
  }

  useEffect(() => {
    loadRecipes()
      .catch((reason: Error) => setError(reason.message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    const onPopState = () => {
      const routeId = window.location.pathname.match(/^\/manage\/recipes\/(R\d+)$/)?.[1];
      if (routeId && recipes.some((recipe) => recipe.recipeId === routeId)) {
        setSelectedRecipeId(routeId);
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [recipes]);

  useEffect(() => {
    if (!selectedRecipeId) {
      setEntries([]);
      return;
    }
    let active = true;
    setEntriesLoading(true);
    setDetailLoading(true);
    Promise.all([
      request<{ entries: PlanEntry[] }>(`/api/recipes/${selectedRecipeId}/entries`),
      request<{ recipe: RecipeDetailData }>(`/api/recipes/${selectedRecipeId}`),
    ])
      .then(([entryResult, detailResult]) => {
        if (active) {
          setEntries(entryResult.entries);
          setRecipeDetail(detailResult.recipe);
        }
      })
      .catch((reason: Error) => {
        if (active) setError(reason.message);
      })
      .finally(() => {
        if (active) setEntriesLoading(false);
        if (active) setDetailLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selectedRecipeId]);

  async function mutate(action: () => Promise<void>, success: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      setNotice(success);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Something went wrong.");
      throw reason;
    } finally {
      setBusy(false);
    }
  }

  function chooseRecipe(recipeId: string) {
    startTransition(() => {
      setSelectedRecipeId(recipeId);
      setSelectedEntries(new Set());
      window.history.pushState(null, "", `/manage/recipes/${recipeId}`);
    });
  }

  function toggleInSet(setter: React.Dispatch<React.SetStateAction<Set<string>>>, id: string) {
    setter((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function saveRecipe(name: string, normalizationStatus: string, notes: string | null, dishRole: DishRole | null) {
    if (!selectedRecipe) return;
    await mutate(async () => {
      await request(`/api/recipes/${selectedRecipe.recipeId}`, {
        method: "PATCH",
        body: JSON.stringify({ name, normalizationStatus, notes, dishRole }),
      });
      await loadRecipes(selectedRecipe.recipeId);
    }, `Updated ${name}.`);
  }

  async function deleteCurrentRecipe() {
    if (!selectedRecipe || !window.confirm(`Delete “${selectedRecipe.name}”?`)) return;
    await mutate(async () => {
      await request(`/api/recipes/${selectedRecipe.recipeId}`, { method: "DELETE" });
      await loadRecipes();
    }, `Deleted ${selectedRecipe.name}.`);
  }

  async function refreshCurrent() {
    if (selectedRecipeId) {
      await Promise.all([
        loadEntries(selectedRecipeId),
        loadRecipeDetail(selectedRecipeId),
        loadRecipes(selectedRecipeId),
      ]);
    } else {
      await loadRecipes();
    }
  }

  async function deleteEntry(entry: PlanEntry) {
    if (!window.confirm(`Delete the entry “${entry.originalText ?? entry.entryId}”?`)) return;
    await mutate(async () => {
      await request(`/api/entries/${entry.entryId}`, { method: "DELETE" });
      await refreshCurrent();
      setSelectedEntries((current) => {
        const next = new Set(current);
        next.delete(entry.entryId);
        return next;
      });
    }, "Entry deleted.");
  }

  return (
    <div className="app-shell">
      <header className="masthead">
        <div>
          <p className="eyebrow">Family dinner archive</p>
          <h1>Manage recipes</h1>
          <p className="subtitle">Build meals from reusable recipes without losing the original record.</p>
        </div>
        <div className="header-actions">
          <div className="stat"><strong>{recipes.length}</strong><span>recipes</span></div>
          <div className="stat"><strong>{recipes.reduce((sum, recipe) => sum + recipe.usageCount, 0)}</strong><span>uses</span></div>
          <button className="primary" onClick={() => setShowCreate(true)}>+ New recipe</button>
        </div>
      </header>

      {(error || notice) && (
        <div className={`message ${error ? "error" : "success"}`} role="status">
          <span>{error ?? notice}</span>
          <button aria-label="Dismiss message" onClick={() => { setError(null); setNotice(null); }}>×</button>
        </div>
      )}

      <main className="workspace">
        <aside className="catalog-panel">
          <div className="catalog-tools">
            <label className="search-field">
              <span className="sr-only">Search recipes</span>
              <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={`Search ${recipes.length || ""} recipes…`} />
            </label>
            <div className="filter-row">
              <select value={roleFilter} onChange={(event) => setRoleFilter(event.target.value)} aria-label="Filter by meal role">
                <option value="all">All historical uses</option>
                <option value="main">Used as main</option>
                <option value="side">Used as side</option>
                <option value="unused">Unused</option>
              </select>
              <select value={dishRoleFilter} onChange={(event) => setDishRoleFilter(event.target.value)} aria-label="Filter by dish classification">
                <option value="all">All dish types</option>
                <option value="main">Can be a main</option>
                <option value="side">Can be a side</option>
                <option value="both">Main and side</option>
                <option value="unclassified">Unclassified</option>
              </select>
              <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} aria-label="Filter by status">
                <option value="all">All statuses</option>
                {statuses.map((status) => <option key={status}>{status}</option>)}
              </select>
              <select value={experienceFilter} onChange={(event) => setExperienceFilter(event.target.value)} aria-label="Filter by experience">
                <option value="all">Known and untried</option>
                <option value="known">Known recipes</option>
                <option value="untried">Untried ideas</option>
              </select>
            </div>
          </div>

          {mergeSources.size > 0 && (
            <div className="selection-bar">
              <span>{mergeSources.size} recipe{mergeSources.size === 1 ? "" : "s"} selected</span>
              <button onClick={() => setShowMerge(true)}>Merge…</button>
              <button className="quiet" onClick={() => setMergeSources(new Set())}>Clear</button>
            </div>
          )}

          <div className="meal-list" aria-busy={loading}>
            {loading && <p className="empty-state">Opening the recipe catalog…</p>}
            {!loading && filteredRecipes.map((recipe) => (
              <div className={`meal-row ${selectedRecipeId === recipe.recipeId ? "active" : ""}`} key={recipe.recipeId}>
                <label className="check-wrap" title="Select for merging">
                  <input
                    type="checkbox"
                    checked={mergeSources.has(recipe.recipeId)}
                    onChange={() => toggleInSet(setMergeSources, recipe.recipeId)}
                    aria-label={`Select ${recipe.name} for merging`}
                  />
                </label>
                <button className="meal-select" onClick={() => chooseRecipe(recipe.recipeId)}>
                  <span className="meal-name">{recipe.name}</span>
                  <span className="meal-meta">
                    <span>{recipe.dishRole ?? "unclassified"}</span>
                    <span>{recipe.mainUses} main uses</span>
                    <span>{recipe.sideUses} side uses</span>
                    <span className={`recipe-state ${recipe.contentStatus}`}>{recipe.contentStatus === "researched_draft" ? "draft" : recipe.contentStatus}</span>
                    {recipe.experienceStatus === "untried" && <span className="recipe-state untried">untried</span>}
                    {recipe.reviewCount > 0 && <span className="review-dot">{recipe.reviewCount} review</span>}
                  </span>
                </button>
              </div>
            ))}
            {!loading && filteredRecipes.length === 0 && <p className="empty-state">No recipes match those filters.</p>}
          </div>
        </aside>

        <section className="detail-panel">
          {selectedRecipe ? (
            <RecipeDetail
              recipe={selectedRecipe}
              entries={entries}
              detail={recipeDetail}
              loading={entriesLoading}
              detailLoading={detailLoading}
              busy={busy}
              selectedEntries={selectedEntries}
              onSave={saveRecipe}
              onDeleteRecipe={deleteCurrentRecipe}
              onToggleEntry={(id) => toggleInSet(setSelectedEntries, id)}
              onSelectAll={() => setSelectedEntries(
                selectedEntries.size === entries.length ? new Set() : new Set(entries.map((entry) => entry.entryId)),
              )}
              onEditEntry={setEditingEntry}
              onDeleteEntry={deleteEntry}
              onReassign={() => setShowReassign(true)}
              onSaveContent={async (content) => {
                await mutate(async () => {
                  const result = await request<{ recipe: RecipeDetailData }>(`/api/recipes/${selectedRecipe.recipeId}/content`, {
                    method: "PUT",
                    body: JSON.stringify(content),
                  });
                  setRecipeDetail(result.recipe);
                  await loadRecipes(selectedRecipe.recipeId);
                }, "Recipe content saved.");
              }}
            />
          ) : (
            <div className="blank-detail"><span>SI</span><p>Select a recipe to inspect its meal history.</p></div>
          )}
        </section>
      </main>

      {showCreate && (
        <CreateRecipeModal
          recipes={recipes}
          busy={busy}
          onClose={() => setShowCreate(false)}
          onCreate={async (name, normalizationStatus, notes, dishRole) => {
            let createdId = "";
            await mutate(async () => {
              const result = await request<{ recipe: Recipe }>("/api/recipes", {
                method: "POST",
                body: JSON.stringify({ name, normalizationStatus, notes, dishRole }),
              });
              createdId = result.recipe.recipeId;
              await loadRecipes(createdId);
            }, `Created ${name}.`);
            setShowCreate(false);
          }}
        />
      )}

      {showMerge && (
        <ReplaceModal
          title="Merge recipes"
          description="Every main and side occurrence will move to the destination recipe. The selected recipe records will then be removed."
          recipes={recipes}
          excludedIds={mergeSources}
          affectedCount={[...mergeSources].reduce((sum, id) => sum + (recipes.find((recipe) => recipe.recipeId === id)?.usageCount ?? 0), 0)}
          sourceCount={mergeSources.size}
          busy={busy}
          onClose={() => setShowMerge(false)}
          onReplace={async (targetRecipeId) => {
            const target = recipes.find((recipe) => recipe.recipeId === targetRecipeId)!;
            await mutate(async () => {
              await request("/api/recipes/merge", {
                method: "POST",
                body: JSON.stringify({ sourceRecipeIds: [...mergeSources], targetRecipeId }),
              });
              setMergeSources(new Set());
              setShowMerge(false);
              await loadRecipes(targetRecipeId);
            }, `Merged selected recipes into ${target.name}.`);
          }}
        />
      )}

      {showReassign && selectedRecipe && (
        <ReplaceModal
          title="Replace selected occurrences"
          description="Only the checked occurrences of this recipe will change. Its role and position in each meal will be preserved."
          recipes={recipes}
          excludedIds={new Set([selectedRecipe.recipeId])}
          affectedCount={selectedEntries.size}
          sourceCount={0}
          busy={busy}
          onClose={() => setShowReassign(false)}
          onReplace={async (targetRecipeId) => {
            const target = recipes.find((recipe) => recipe.recipeId === targetRecipeId)!;
            await mutate(async () => {
              await request("/api/entries/reassign", {
                method: "POST",
                body: JSON.stringify({
                  entryIds: [...selectedEntries],
                  sourceRecipeId: selectedRecipe.recipeId,
                  targetRecipeId,
                }),
              });
              setSelectedEntries(new Set());
              setShowReassign(false);
              await refreshCurrent();
            }, `Replaced ${selectedEntries.size} occurrences with ${target.name}.`);
          }}
        />
      )}

      {editingEntry && (
        <EntryModal
          entry={editingEntry}
          recipes={recipes}
          busy={busy}
          onClose={() => setEditingEntry(null)}
          onSave={async (draft) => {
            await mutate(async () => {
              await request(`/api/entries/${editingEntry.entryId}`, {
                method: "PATCH",
                body: JSON.stringify(draft),
              });
              setEditingEntry(null);
              await refreshCurrent();
            }, "Meal composition updated.");
          }}
        />
      )}
    </div>
  );
}

function RecipeDetail({
  recipe, detail, entries, loading, detailLoading, busy, selectedEntries, onSave, onDeleteRecipe,
  onToggleEntry, onSelectAll, onEditEntry, onDeleteEntry, onReassign, onSaveContent,
}: {
  recipe: Recipe;
  detail: RecipeDetailData | null;
  entries: PlanEntry[];
  loading: boolean;
  detailLoading: boolean;
  busy: boolean;
  selectedEntries: Set<string>;
  onSave: (name: string, status: string, notes: string | null, dishRole: DishRole | null) => Promise<void>;
  onDeleteRecipe: () => Promise<void>;
  onToggleEntry: (id: string) => void;
  onSelectAll: () => void;
  onEditEntry: (entry: PlanEntry) => void;
  onDeleteEntry: (entry: PlanEntry) => Promise<void>;
  onReassign: () => void;
  onSaveContent: (content: RecipeContentDraft) => Promise<void>;
}) {
  const [name, setName] = useState(recipe.name);
  const [status, setStatus] = useState(recipe.normalizationStatus ?? "provisional");
  const [notes, setNotes] = useState(recipe.notes ?? "");
  const [dishRole, setDishRole] = useState<DishRole | null>(recipe.dishRole);
  const [tab, setTab] = useState<"recipe" | "history">("recipe");

  useEffect(() => {
    setName(recipe.name);
    setStatus(recipe.normalizationStatus ?? "provisional");
    setNotes(recipe.notes ?? "");
    setDishRole(recipe.dishRole);
    setTab("recipe");
  }, [recipe.recipeId, recipe.name, recipe.normalizationStatus, recipe.notes, recipe.dishRole]);

  const changed = name.trim() !== recipe.name
    || status !== recipe.normalizationStatus
    || nullIfEmpty(notes) !== recipe.notes
    || dishRole !== recipe.dishRole;

  return (
    <>
      <div className="detail-header">
        <div className="record-id">Recipe / {recipe.recipeId}</div>
        <div className="meal-editor">
          <input className="title-input" value={name} onChange={(event) => setName(event.target.value)} aria-label="Recipe name" />
          <div className="edit-actions">
            <select value={status} onChange={(event) => setStatus(event.target.value)} aria-label="Normalization status">
              <option value="provisional">Provisional</option>
              <option value="needs_review">Needs review</option>
              <option value="normalized">Normalized</option>
            </select>
            <select value={dishRole ?? ""} onChange={(event) => setDishRole(event.target.value as DishRole || null)} aria-label="Dish classification">
              <option value="">Unclassified</option>
              <option value="main">Main dish</option>
              <option value="side">Side dish</option>
              <option value="both">Main and side</option>
            </select>
            <button className="primary" disabled={!changed || !name.trim() || busy} onClick={() => onSave(name.trim(), status, nullIfEmpty(notes), dishRole)}>Save changes</button>
            <button className="danger-link" disabled={recipe.usageCount > 0 || busy} onClick={onDeleteRecipe} title={recipe.usageCount > 0 ? "Remove or replace all uses before deleting this recipe." : "Delete recipe"}>Delete recipe</button>
          </div>
        </div>
        <textarea className="recipe-notes" value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="Recipe notes (optional)" rows={2} />
        <p className="history-summary">Historical uses: <strong>{recipe.mainUses}</strong> main · <strong>{recipe.sideUses}</strong> side · <strong>{recipe.reviewCount}</strong> needing review</p>
      </div>

      <nav className="detail-tabs" aria-label="Recipe sections">
        <button className={tab === "recipe" ? "active" : ""} onClick={() => setTab("recipe")}>Recipe</button>
        <button className={tab === "history" ? "active" : ""} onClick={() => setTab("history")}>Meal history <span>{recipe.usageCount}</span></button>
      </nav>

      {tab === "recipe" && (
        <RecipeContent detail={detail} loading={detailLoading} busy={busy} onSave={onSaveContent} />
      )}

      {tab === "history" && <div className="entries-section">
        <div className="section-heading">
          <div><p className="eyebrow">Meal history</p><h2>Plan entries</h2></div>
          {entries.length > 0 && (
            <div className="entry-actions">
              <button className="secondary" onClick={onSelectAll}>{selectedEntries.size === entries.length ? "Clear all" : "Select all"}</button>
              <button className="primary" disabled={selectedEntries.size === 0 || busy} onClick={onReassign}>Replace selected ({selectedEntries.size})</button>
            </div>
          )}
        </div>

        {loading && <p className="empty-state">Gathering meal occurrences…</p>}
        {!loading && entries.length === 0 && <p className="empty-state ruled">This recipe is unused and can be safely deleted.</p>}
        {!loading && entries.map((entry) => (
          <article className={`entry-card ${selectedEntries.has(entry.entryId) ? "selected" : ""}`} key={entry.entryId}>
            <label className="entry-check"><input type="checkbox" checked={selectedEntries.has(entry.entryId)} onChange={() => onToggleEntry(entry.entryId)} aria-label={`Select ${entry.originalText ?? entry.entryId}`} /></label>
            <div className="entry-date"><strong>{entry.dayOfWeek ?? "No day"}</strong><span>Page {entry.sourcePage}</span></div>
            <div className="entry-copy">
              <p className="original-text">{entry.originalText || <em>No original text</em>}</p>
              <div className="composition-line">
                <span className="component-main">Main: {entry.main?.name ?? "None"}</span>
                {entry.sides.map((side, index) => <span className="component-side" key={`${side.recipeId}-${index}`}>Side {index + 1}: {side.name}</span>)}
              </div>
              <p className="source-line">{entry.sourceFile} · {entry.planId} · position {entry.sequenceInPlan}</p>
              {(entry.legacySides || entry.reviewNote) && <div className="entry-notes">{entry.legacySides && <span><b>Original sides</b> {entry.legacySides}</span>}{entry.reviewNote && <span><b>Note</b> {entry.reviewNote}</span>}</div>}
            </div>
            <div className="entry-status"><span className={`badge ${entry.reviewStatus === "needs_review" ? "warning" : ""}`}>{entry.reviewStatus ?? "no status"}</span><span className="type-label">{entry.entryType.replaceAll("_", " ")}</span></div>
            <div className="row-actions"><button onClick={() => onEditEntry(entry)}>Compose</button><button className="danger-link" disabled={busy} onClick={() => onDeleteEntry(entry)}>Delete</button></div>
          </article>
        ))}
      </div>}
    </>
  );
}

function CreateRecipeModal({ recipes, busy, onClose, onCreate }: {
  recipes: Recipe[];
  busy: boolean;
  onClose: () => void;
  onCreate: (name: string, status: string, notes: string | null, dishRole: DishRole) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [status, setStatus] = useState("provisional");
  const [notes, setNotes] = useState("");
  const [dishRole, setDishRole] = useState<DishRole>("main");
  const similar = name.trim().length > 2 ? recipes.filter((recipe) => recipe.name.toLowerCase().includes(name.trim().toLowerCase())).slice(0, 4) : [];
  function submit(event: FormEvent) {
    event.preventDefault();
    if (name.trim()) void onCreate(name.trim(), status, nullIfEmpty(notes), dishRole).catch(() => undefined);
  }
  return (
    <Modal title="Add a recipe" onClose={onClose}>
      <form onSubmit={submit}>
        <label className="field"><span>Name</span><input autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder="Green bean casserole" maxLength={160} /></label>
        <label className="field"><span>Status</span><select value={status} onChange={(event) => setStatus(event.target.value)}><option value="provisional">Provisional</option><option value="needs_review">Needs review</option><option value="normalized">Normalized</option></select></label>
        <label className="field"><span>Dish classification</span><select value={dishRole} onChange={(event) => setDishRole(event.target.value as DishRole)}><option value="main">Main dish</option><option value="side">Side dish</option><option value="both">Main and side</option></select></label>
        <label className="field"><span>Notes</span><textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={3} /></label>
        {similar.length > 0 && <div className="similar-warning"><strong>Existing matches</strong>{similar.map((recipe) => <span key={recipe.recipeId}>{recipe.name}</span>)}</div>}
        <div className="modal-actions"><button type="button" className="secondary" onClick={onClose}>Cancel</button><button className="primary" disabled={!name.trim() || busy}>{busy ? "Creating…" : "Create recipe"}</button></div>
      </form>
    </Modal>
  );
}

function ReplaceModal({ title, description, recipes, excludedIds, affectedCount, sourceCount, busy, onClose, onReplace }: {
  title: string;
  description: string;
  recipes: Recipe[];
  excludedIds: Set<string>;
  affectedCount: number;
  sourceCount: number;
  busy: boolean;
  onClose: () => void;
  onReplace: (targetId: string) => Promise<void>;
}) {
  const destinations = recipes.filter((recipe) => !excludedIds.has(recipe.recipeId));
  const [targetId, setTargetId] = useState(destinations[0]?.recipeId ?? "");
  const target = recipes.find((recipe) => recipe.recipeId === targetId);
  return (
    <Modal title={title} onClose={onClose}>
      <p className="modal-description">{description}</p>
      <div className="impact-card"><strong>{affectedCount}</strong><span>meal occurrences affected</span>{sourceCount > 0 && <small>{sourceCount} old recipe record{sourceCount === 1 ? "" : "s"} will be deleted</small>}</div>
      <label className="field"><span>Replace with</span><select value={targetId} onChange={(event) => setTargetId(event.target.value)}>{destinations.map((recipe) => <option value={recipe.recipeId} key={recipe.recipeId}>{recipe.name} ({recipe.usageCount})</option>)}</select></label>
      <p className="backup-note">A timestamped database backup will be created first.</p>
      <div className="modal-actions"><button className="secondary" onClick={onClose}>Cancel</button><button className="primary" disabled={!targetId || busy} onClick={() => void onReplace(targetId).catch(() => undefined)}>{busy ? "Replacing…" : `Replace with ${target?.name ?? "recipe"}`}</button></div>
    </Modal>
  );
}

function EntryModal({ entry, recipes, busy, onClose, onSave }: {
  entry: PlanEntry;
  recipes: Recipe[];
  busy: boolean;
  onClose: () => void;
  onSave: (draft: EntryDraft) => Promise<void>;
}) {
  const [dayOfWeek, setDayOfWeek] = useState(entry.dayOfWeek ?? "");
  const [originalText, setOriginalText] = useState(entry.originalText ?? "");
  const [mainRecipeId, setMainRecipeId] = useState(entry.main?.recipeId ?? "");
  const [sideRecipeIds, setSideRecipeIds] = useState(entry.sides.map((side) => side.recipeId));
  const [entryType, setEntryType] = useState(entry.entryType);
  const [reviewStatus, setReviewStatus] = useState(entry.reviewStatus ?? "");
  const [reviewNote, setReviewNote] = useState(entry.reviewNote ?? "");

  function updateSide(index: number, recipeId: string) {
    setSideRecipeIds((current) => current.map((id, currentIndex) => currentIndex === index ? recipeId : id));
  }

  function moveSide(index: number, direction: -1 | 1) {
    setSideRecipeIds((current) => {
      const destination = index + direction;
      if (destination < 0 || destination >= current.length) return current;
      const next = [...current];
      [next[index], next[destination]] = [next[destination], next[index]];
      return next;
    });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void onSave({
      dayOfWeek: nullIfEmpty(dayOfWeek),
      originalText: nullIfEmpty(originalText),
      mainRecipeId: nullIfEmpty(mainRecipeId),
      sideRecipeIds: sideRecipeIds.filter(Boolean),
      entryType,
      reviewStatus: nullIfEmpty(reviewStatus),
      reviewNote: nullIfEmpty(reviewNote),
    }).catch(() => undefined);
  }

  return (
    <Modal title="Compose meal" onClose={onClose} wide>
      <form onSubmit={submit} className="entry-form">
        <div className="source-banner"><span>{entry.sourceFile} · page {entry.sourcePage}</span><code>{entry.entryId}</code></div>
        <label className="field span-2"><span>Original transcription</span><textarea value={originalText} onChange={(event) => setOriginalText(event.target.value)} rows={3} /></label>
        <label className="field"><span>Main recipe</span><select value={mainRecipeId} onChange={(event) => setMainRecipeId(event.target.value)}><option value="">No main / special entry</option>{recipes.map((recipe) => <option value={recipe.recipeId} key={recipe.recipeId}>{recipe.name}</option>)}</select></label>
        <label className="field"><span>Day</span><input value={dayOfWeek} onChange={(event) => setDayOfWeek(event.target.value)} /></label>
        <div className="field span-2">
          <span>Sides ({sideRecipeIds.length})</span>
          <div className="side-builder">
            {sideRecipeIds.map((recipeId, index) => (
              <div className="side-row" key={`${index}-${recipeId}`}>
                <span className="side-number">{index + 1}</span>
                <select value={recipeId} onChange={(event) => updateSide(index, event.target.value)} aria-label={`Side ${index + 1}`}>
                  <option value="">Choose a recipe</option>
                  {recipes.map((recipe) => <option value={recipe.recipeId} key={recipe.recipeId}>{recipe.name}</option>)}
                </select>
                <button type="button" className="side-control" onClick={() => moveSide(index, -1)} disabled={index === 0} aria-label="Move side up">↑</button>
                <button type="button" className="side-control" onClick={() => moveSide(index, 1)} disabled={index === sideRecipeIds.length - 1} aria-label="Move side down">↓</button>
                <button type="button" className="side-remove" onClick={() => setSideRecipeIds((current) => current.filter((_, currentIndex) => currentIndex !== index))}>Remove</button>
              </div>
            ))}
            <button type="button" className="secondary add-side" onClick={() => setSideRecipeIds((current) => [...current, ""])}>+ Add side</button>
          </div>
        </div>
        {(entry.legacyStandardName || entry.legacySides) && <div className="legacy-reference span-2"><strong>Original normalized fields</strong><span>Main: {entry.legacyStandardName ?? "none"}</span><span>Sides: {entry.legacySides ?? "none"}</span></div>}
        <label className="field"><span>Entry type</span><select value={entryType} onChange={(event) => setEntryType(event.target.value)}><option value="planned_meal">Planned meal</option><option value="alternatives">Alternatives</option><option value="event">Event</option><option value="event_or_blank">Event or blank</option><option value="crossed_out">Crossed out</option></select></label>
        <label className="field"><span>Review status</span><select value={reviewStatus} onChange={(event) => setReviewStatus(event.target.value)}><option value="">No status</option><option value="transcribed">Transcribed</option><option value="needs_review">Needs review</option></select></label>
        <label className="field span-2"><span>Review note</span><textarea value={reviewNote} onChange={(event) => setReviewNote(event.target.value)} rows={2} /></label>
        <div className="modal-actions span-2"><button type="button" className="secondary" onClick={onClose}>Cancel</button><button className="primary" disabled={busy || !entryType}>{busy ? "Saving…" : "Save composition"}</button></div>
      </form>
    </Modal>
  );
}

function Modal({ title, onClose, wide = false, children }: { title: string; onClose: () => void; wide?: boolean; children: React.ReactNode }) {
  const ref = useDialog(onClose);
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section ref={ref} className={`modal ${wide ? "wide" : ""}`} role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <div className="modal-header"><p className="eyebrow">Catalog operation</p><h2 id="modal-title">{title}</h2><button className="close-button" onClick={onClose} aria-label="Close">×</button></div>
        {children}
      </section>
    </div>
  );
}

export default App;
