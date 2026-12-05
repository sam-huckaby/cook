import { FormEvent, useEffect, useState, type ReactNode } from "react";

export type Ingredient = {
  quantity: string | null;
  unit: string | null;
  item: string;
  preparation: string | null;
  optional: boolean;
};

export type IngredientSection = { name: string | null; ingredients: Ingredient[] };
export type InstructionSection = { name: string | null; steps: string[] };

export type RecipeContentDraft = {
  kind: "prepared_dish" | "simple_preparation" | "collection" | "placeholder";
  contentStatus: "empty" | "researched_draft" | "verified";
  description: string | null;
  yieldText: string | null;
  prepMinutes: number | null;
  cookMinutes: number | null;
  sourceName: string | null;
  sourceUrl: string | null;
  sourceAccessedAt: string | null;
  adaptationNotes: string | null;
  tags: string[];
  ingredientSections: IngredientSection[];
  instructionSections: InstructionSection[];
};

export type RecipeDetailData = RecipeContentDraft & {
  recipeId: string;
  name: string;
  experienceStatus: "known" | "untried";
};

const emptyIngredient = (): Ingredient => ({
  quantity: null,
  unit: null,
  item: "",
  preparation: null,
  optional: false,
});

function displayIngredient(ingredient: Ingredient) {
  return [
    ingredient.quantity,
    ingredient.unit,
    ingredient.item,
    ingredient.preparation ? `, ${ingredient.preparation}` : null,
    ingredient.optional ? " (optional)" : null,
  ].filter(Boolean).join(" ").replace(" ,", ",");
}

export function RecipeContent({ detail, loading, busy, onSave }: {
  detail: RecipeDetailData | null;
  loading: boolean;
  busy: boolean;
  onSave: (content: RecipeContentDraft) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);

  useEffect(() => setEditing(false), [detail?.recipeId]);

  if (loading) return <p className="empty-state">Opening recipe details…</p>;
  if (!detail) return <p className="empty-state ruled">Recipe details are unavailable.</p>;
  if (editing) {
    return <RecipeContentEditor detail={detail} busy={busy} onCancel={() => setEditing(false)} onSave={async (draft) => { await onSave(draft); setEditing(false); }} />;
  }

  const totalMinutes = (detail.prepMinutes ?? 0) + (detail.cookMinutes ?? 0);
  const hasMethod = detail.ingredientSections.some((section) => section.ingredients.length > 0)
    || detail.instructionSections.some((section) => section.steps.length > 0);

  return (
    <div className="recipe-content">
      <div className="content-toolbar">
        <div className="content-badges">
          <span className={`content-status ${detail.contentStatus}`}>{detail.contentStatus.replaceAll("_", " ")}</span>
          <span className={`experience-status ${detail.experienceStatus}`}>{detail.experienceStatus}</span>
          <span className="kind-badge">{detail.kind.replaceAll("_", " ")}</span>
        </div>
        <button className="primary" onClick={() => setEditing(true)}>Edit recipe</button>
      </div>

      {detail.description && <p className="recipe-description">{detail.description}</p>}
      {(detail.yieldText || detail.prepMinutes !== null || detail.cookMinutes !== null) && (
        <dl className="recipe-facts">
          {detail.yieldText && <div><dt>Yield</dt><dd>{detail.yieldText}</dd></div>}
          {detail.prepMinutes !== null && <div><dt>Prep</dt><dd>{detail.prepMinutes} min</dd></div>}
          {detail.cookMinutes !== null && <div><dt>Cook</dt><dd>{detail.cookMinutes} min</dd></div>}
          {totalMinutes > 0 && <div><dt>Total</dt><dd>{totalMinutes} min</dd></div>}
        </dl>
      )}

      {!hasMethod ? (
        <div className="content-empty">
          <span>{detail.kind === "collection" ? "Collection" : "No method"}</span>
          <p>{detail.description ?? "This record does not have a standalone recipe yet."}</p>
        </div>
      ) : (
        <div className="recipe-method-grid">
          <section className="ingredients-column">
            <p className="eyebrow">What you need</p>
            <h2>Ingredients</h2>
            {detail.ingredientSections.map((section, sectionIndex) => (
              <div className="method-section" key={sectionIndex}>
                {section.name && <h3>{section.name}</h3>}
                <ul className="ingredient-list">
                  {section.ingredients.map((ingredient, index) => (
                    <li key={index}><label><input type="checkbox" /><span>{displayIngredient(ingredient)}</span></label></li>
                  ))}
                </ul>
              </div>
            ))}
          </section>
          <section className="instructions-column">
            <p className="eyebrow">How to make it</p>
            <h2>Method</h2>
            {detail.instructionSections.map((section, sectionIndex) => (
              <div className="method-section" key={sectionIndex}>
                {section.name && <h3>{section.name}</h3>}
                <ol className="instruction-list">
                  {section.steps.map((step, index) => <li key={index}><span>{step}</span></li>)}
                </ol>
              </div>
            ))}
          </section>
        </div>
      )}

      {detail.tags.length > 0 && <div className="tag-list">{detail.tags.map((tag) => <span key={tag}>{tag}</span>)}</div>}
      {(detail.sourceUrl || detail.adaptationNotes) && (
        <aside className="source-card">
          <p className="eyebrow">Draft provenance</p>
          {detail.sourceUrl && <a href={detail.sourceUrl} target="_blank" rel="noreferrer">{detail.sourceName ?? "Recipe source"} ↗</a>}
          {detail.adaptationNotes && <p>{detail.adaptationNotes}</p>}
          {detail.sourceAccessedAt && <small>Source checked {detail.sourceAccessedAt}</small>}
        </aside>
      )}
    </div>
  );
}

export function RecipeContentEditor({ detail, busy, onCancel, onSave, titleField, extraDetails }: {
  detail: RecipeDetailData;
  busy: boolean;
  onCancel: () => void;
  onSave: (draft: RecipeContentDraft) => Promise<void>;
  titleField?: ReactNode;
  extraDetails?: ReactNode;
}) {
  const [draft, setDraft] = useState<RecipeContentDraft>(() => structuredClone({
    kind: detail.kind,
    contentStatus: detail.contentStatus,
    description: detail.description,
    yieldText: detail.yieldText,
    prepMinutes: detail.prepMinutes,
    cookMinutes: detail.cookMinutes,
    sourceName: detail.sourceName,
    sourceUrl: detail.sourceUrl,
    sourceAccessedAt: detail.sourceAccessedAt,
    adaptationNotes: detail.adaptationNotes,
    tags: detail.tags,
    ingredientSections: detail.ingredientSections,
    instructionSections: detail.instructionSections,
  }));

  function set<K extends keyof RecipeContentDraft>(key: K, value: RecipeContentDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function updateIngredient(sectionIndex: number, ingredientIndex: number, patch: Partial<Ingredient>) {
    setDraft((current) => ({
      ...current,
      ingredientSections: current.ingredientSections.map((section, currentSection) => currentSection === sectionIndex ? {
        ...section,
        ingredients: section.ingredients.map((ingredient, currentIngredient) => currentIngredient === ingredientIndex ? { ...ingredient, ...patch } : ingredient),
      } : section),
    }));
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const cleaned: RecipeContentDraft = {
      ...draft,
      tags: draft.tags.map((tag) => tag.trim()).filter(Boolean),
      ingredientSections: draft.ingredientSections.map((section) => ({
        ...section,
        ingredients: section.ingredients.filter((ingredient) => ingredient.item.trim()),
      })).filter((section) => section.ingredients.length > 0),
      instructionSections: draft.instructionSections.map((section) => ({
        ...section,
        steps: section.steps.map((step) => step.trim()).filter(Boolean),
      })).filter((section) => section.steps.length > 0),
    };
    void onSave(cleaned).catch(() => undefined);
  }

  return (
    <form className="content-editor" onSubmit={submit}>
      <fieldset disabled={busy} className="editor-fields">
      {titleField}
      <EditorHeading title="Ingredients" onAdd={() => setDraft((current) => ({ ...current, ingredientSections: [...current.ingredientSections, { name: null, ingredients: [emptyIngredient()] }] }))} />
      {draft.ingredientSections.map((section, sectionIndex) => (
        <div className="editor-section" key={sectionIndex}>
          <div className="editor-section-title"><input aria-label={`Ingredient section ${sectionIndex + 1} name`} value={section.name ?? ""} onChange={(event) => setDraft((current) => ({ ...current, ingredientSections: current.ingredientSections.map((item, index) => index === sectionIndex ? { ...item, name: event.target.value || null } : item) }))} placeholder="Section name (optional)" /><button type="button" className="danger-link" onClick={() => setDraft((current) => ({ ...current, ingredientSections: current.ingredientSections.filter((_, index) => index !== sectionIndex) }))}>Remove section</button></div>
          {section.ingredients.map((ingredient, ingredientIndex) => (
            <div className="ingredient-editor-row" key={ingredientIndex}>
              <input value={ingredient.quantity ?? ""} onChange={(event) => updateIngredient(sectionIndex, ingredientIndex, { quantity: event.target.value || null })} placeholder="Qty" aria-label="Quantity" />
              <input value={ingredient.unit ?? ""} onChange={(event) => updateIngredient(sectionIndex, ingredientIndex, { unit: event.target.value || null })} placeholder="Unit" aria-label="Unit" />
              <input value={ingredient.item} onChange={(event) => updateIngredient(sectionIndex, ingredientIndex, { item: event.target.value })} placeholder="Ingredient" aria-label="Ingredient" />
              <input value={ingredient.preparation ?? ""} onChange={(event) => updateIngredient(sectionIndex, ingredientIndex, { preparation: event.target.value || null })} placeholder="Preparation" aria-label="Preparation" />
              <label className="optional-check"><input type="checkbox" checked={ingredient.optional} onChange={(event) => updateIngredient(sectionIndex, ingredientIndex, { optional: event.target.checked })} />Optional</label>
              <button type="button" className="danger-link" onClick={() => setDraft((current) => ({ ...current, ingredientSections: current.ingredientSections.map((item, index) => index === sectionIndex ? { ...item, ingredients: item.ingredients.filter((_, row) => row !== ingredientIndex) } : item) }))}>Remove</button>
            </div>
          ))}
          <button type="button" className="secondary add-row" onClick={() => setDraft((current) => ({ ...current, ingredientSections: current.ingredientSections.map((item, index) => index === sectionIndex ? { ...item, ingredients: [...item.ingredients, emptyIngredient()] } : item) }))}>+ Ingredient</button>
        </div>
      ))}

      <EditorHeading title="Instructions" onAdd={() => setDraft((current) => ({ ...current, instructionSections: [...current.instructionSections, { name: null, steps: [""] }] }))} />
      {draft.instructionSections.map((section, sectionIndex) => (
        <div className="editor-section" key={sectionIndex}>
          <div className="editor-section-title"><input aria-label={`Instruction section ${sectionIndex + 1} name`} value={section.name ?? ""} onChange={(event) => setDraft((current) => ({ ...current, instructionSections: current.instructionSections.map((item, index) => index === sectionIndex ? { ...item, name: event.target.value || null } : item) }))} placeholder="Section name (optional)" /><button type="button" className="danger-link" onClick={() => setDraft((current) => ({ ...current, instructionSections: current.instructionSections.filter((_, index) => index !== sectionIndex) }))}>Remove section</button></div>
          {section.steps.map((step, stepIndex) => (
            <div className="step-editor-row" key={stepIndex}><span>{stepIndex + 1}</span><textarea aria-label={`Section ${sectionIndex + 1}, step ${stepIndex + 1}`} rows={2} value={step} onChange={(event) => setDraft((current) => ({ ...current, instructionSections: current.instructionSections.map((item, index) => index === sectionIndex ? { ...item, steps: item.steps.map((value, row) => row === stepIndex ? event.target.value : value) } : item) }))} /><button type="button" className="danger-link" onClick={() => setDraft((current) => ({ ...current, instructionSections: current.instructionSections.map((item, index) => index === sectionIndex ? { ...item, steps: item.steps.filter((_, row) => row !== stepIndex) } : item) }))}>Remove</button></div>
          ))}
          <button type="button" className="secondary add-row" onClick={() => setDraft((current) => ({ ...current, instructionSections: current.instructionSections.map((item, index) => index === sectionIndex ? { ...item, steps: [...item.steps, ""] } : item) }))}>+ Step</button>
        </div>
      ))}

      <details className="recipe-details">
      <summary>Recipe details</summary>
      <div className="content-editor-grid">
        {extraDetails}
        <label className="field"><span>Kind</span><select value={draft.kind} onChange={(event) => set("kind", event.target.value as RecipeContentDraft["kind"])}><option value="prepared_dish">Prepared dish</option><option value="simple_preparation">Simple preparation</option><option value="collection">Collection</option><option value="placeholder">Placeholder</option></select></label>
        <label className="field"><span>Content status</span><select value={draft.contentStatus} onChange={(event) => set("contentStatus", event.target.value as RecipeContentDraft["contentStatus"])}><option value="empty">Empty</option><option value="researched_draft">Researched draft</option><option value="verified">Verified</option></select></label>
        <label className="field"><span>Description</span><textarea rows={3} value={draft.description ?? ""} onChange={(event) => set("description", event.target.value || null)} /></label>
        <label className="field"><span>Yield</span><input value={draft.yieldText ?? ""} onChange={(event) => set("yieldText", event.target.value || null)} /></label>
        <label className="field"><span>Tags, comma separated</span><input value={draft.tags.join(", ")} onChange={(event) => set("tags", event.target.value.split(","))} /></label>
        <label className="field"><span>Prep minutes</span><input type="number" min="0" value={draft.prepMinutes ?? ""} onChange={(event) => set("prepMinutes", event.target.value ? Number(event.target.value) : null)} /></label>
        <label className="field"><span>Cook minutes</span><input type="number" min="0" value={draft.cookMinutes ?? ""} onChange={(event) => set("cookMinutes", event.target.value ? Number(event.target.value) : null)} /></label>
        <label className="field"><span>Source name</span><input value={draft.sourceName ?? ""} onChange={(event) => set("sourceName", event.target.value || null)} /></label>
        <label className="field"><span>Source URL</span><input type="url" value={draft.sourceUrl ?? ""} onChange={(event) => set("sourceUrl", event.target.value || null)} /></label>
        <label className="field"><span>Source accessed</span><input type="date" value={draft.sourceAccessedAt ?? ""} onChange={(event) => set("sourceAccessedAt", event.target.value || null)} /></label>
        <label className="field span-2"><span>Adaptation notes</span><textarea rows={3} value={draft.adaptationNotes ?? ""} onChange={(event) => set("adaptationNotes", event.target.value || null)} /></label>
      </div>
      </details>
      </fieldset>
      <div className="modal-actions"><button type="button" className="secondary" disabled={busy} onClick={onCancel}>Cancel</button><button className="primary" disabled={busy}>{busy ? "Saving…" : "Save recipe"}</button></div>
    </form>
  );
}

function EditorHeading({ title, onAdd }: { title: string; onAdd: () => void }) {
  return <div className="editor-heading-row"><h3>{title}</h3><button type="button" className="secondary" onClick={onAdd}>+ Section</button></div>;
}
