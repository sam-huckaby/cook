import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { closestCenter, DndContext, DragOverlay, KeyboardSensor, MouseSensor, TouchSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { arrayMove, rectSortingStrategy, SortableContext, sortableKeyboardCoordinates, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { shoppingItems } from "../../shared/shopping";
import { addDays, localToday, openPlans } from "../../shared/open-plans";

type ExperienceStatus = "known" | "untried";
type Ingredient = { quantity: string | null; unit: string | null; item: string; preparation: string | null };
type DayRecipe = { dayRecipeId: number | string; recipeId: string | null; name: string; ingredients: Ingredient[]; role: "main" | "side"; position: number; rating: number | null; experienceStatus: ExperienceStatus | null };
type Day = { dayId: number | string; date: string; position: number; recipes: DayRecipe[] };
type Plan = { id: string; kind: "planner" | "legacy"; createdAt: string; startDate: string | null; sourceLabel: string | null; days: Day[]; checkedIngredients: string[] };
type PlanSummary = Omit<Plan, "days" | "checkedIngredients"> & { endDate: string | null; dayCount: number; mealCount: number };
type RecipeChoice = { recipeId: string; name: string; kind: "prepared_dish" | "simple_preparation" | "placeholder"; dishRole: "main" | "side" | "both"; experienceStatus: ExperienceStatus; ingredients: Ingredient[] };
type QuickRecipeDraft = { name: string; ingredients: Array<{ quantity: string | null; unit: string | null; item: string }> };

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...options, headers: options?.body ? { "Content-Type": "application/json", ...options.headers } : options?.headers });
  if (!response.ok) { const body = await response.json().catch(() => null) as { error?: string } | null; throw new Error(body?.error ?? `Request failed (${response.status}).`); }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}
const displayDate = (value: string) => value.startsWith("archive-") ? `Meal ${Number(value.slice(8))}` : new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" }).format(new Date(`${value}T12:00:00`));

export function App() {
  const [plans, setPlans] = useState<PlanSummary[]>([]);
  const [currentDate, setCurrentDate] = useState(localToday);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [reusePlan, setReusePlan] = useState<Plan | null>(null);
  const [deletePlan, setDeletePlan] = useState<PlanSummary | null>(null);
  const [editingDay, setEditingDay] = useState<Day | null>(null);
  const [editingSide, setEditingSide] = useState<{ dayId: number | string; position: number } | null>(null);
  const [openMenu, setOpenMenu] = useState<{ id: string; top: number; left: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [shoppingBusy, setShoppingBusy] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);

  const visiblePlans = openPlans(plans, currentDate);
  async function loadPlans() { const data = await request<{ plans: PlanSummary[] }>("/api/plans"); setCurrentDate(localToday()); setPlans(data.plans); }
  async function selectPlan(id: string) { setOpenMenu(null); try { setError(null); const data = await request<{ plan: Plan }>(`/api/plans/${id}`); setPlan(data.plan); } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not load plan."); } }
  useEffect(() => { void loadPlans().catch((reason) => setError(reason.message)); }, []);
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === "visible") void loadPlans().catch((reason) => setError(reason.message)); };
    const interval = window.setInterval(() => setCurrentDate(localToday()), 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => { window.clearInterval(interval); document.removeEventListener("visibilitychange", refresh); };
  }, []);
  useEffect(() => {
    const open = openPlans(plans, currentDate);
    if (!open.some((item) => item.id === plan?.id)) {
      if (open.length) void selectPlan(open[0].id);
      else setPlan(null);
    }
  }, [plans, currentDate]);
  useEffect(() => {
    if (!openMenu) return;
    menuRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    function closeMenu(event: MouseEvent) {
      if (!menuTriggerRef.current?.contains(event.target as Node) && !menuRef.current?.contains(event.target as Node)) setOpenMenu(null);
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") { setOpenMenu(null); menuTriggerRef.current?.focus(); }
    }
    document.addEventListener("mousedown", closeMenu); document.addEventListener("keydown", closeOnEscape);
    return () => { document.removeEventListener("mousedown", closeMenu); document.removeEventListener("keydown", closeOnEscape); };
  }, [openMenu]);
  function toggleMenu(id: string, trigger: HTMLButtonElement) {
    if (openMenu?.id === id) { setOpenMenu(null); trigger.focus(); return; }
    const rect = trigger.getBoundingClientRect();
    const menuHeight = 100;
    const top = rect.bottom + 6 + menuHeight <= window.innerHeight - 8
      ? rect.bottom + 6 : Math.max(8, rect.top - menuHeight - 6);
    const left = Math.max(8, Math.min(rect.right - 164, window.innerWidth - 172));
    menuTriggerRef.current = trigger;
    setOpenMenu({ id, top, left });
  }
  async function update(action: () => Promise<{ plan: Plan }>, onSuccess?: () => void) {
    if (busy) return;
    try { setBusy(true); setError(null); const data = await action(); setPlan(data.plan); onSuccess?.(); await loadPlans(); setEditingDay(null); setEditingSide(null); setReusePlan(null); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Could not update plan."); }
    finally { setBusy(false); }
  }
  async function createQuickRecipe(dayId: number | string, role: "main" | "side", position: number, draft: QuickRecipeDraft) {
    if (!plan || busy) return;
    setBusy(true); setError(null);
    try {
      const data = await request<{ plan: Plan }>(`/api/plans/${plan.id}/days/${dayId}/quick-recipe`, {
        method: "POST", body: JSON.stringify({ ...draft, role, position }),
      });
      setPlan(data.plan);
      setEditingDay(null); setEditingSide(null);
      await loadPlans();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not add recipe.");
      throw reason;
    } finally { setBusy(false); }
  }
  async function beginReuse(item: PlanSummary) {
    setOpenMenu(null);
    try { setError(null); const data = await request<{ plan: Plan }>(`/api/plans/${item.id}`); setReusePlan(data.plan); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Could not load plan."); }
  }
  async function removePlan(item: PlanSummary) {
    try { setBusy(true); setError(null); await request<void>(`/api/plans/${item.id}`, { method: "DELETE" }); await loadPlans();
      if (plan?.id === item.id && plan.kind === "planner") setPlan(null); setDeletePlan(null); setOpenMenu(null); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Could not delete plan."); }
    finally { setBusy(false); }
  }
  async function reorderMeals(dayIds: number[]) {
    if (!plan || plan.kind !== "planner" || busy) return;
    const mealsByDay = new Map(plan.days.map((day) => [Number(day.dayId), day.recipes]));
    if (dayIds.length !== plan.days.length || new Set(dayIds).size !== plan.days.length || dayIds.some((id) => !mealsByDay.has(id))) return;
    const previous = plan;
    setPlan({ ...plan, days: plan.days.map((day, index) => ({ ...day, recipes: mealsByDay.get(dayIds[index])! })) });
    setBusy(true); setError(null);
    try {
      const data = await request<{ plan: Plan }>(`/api/plans/${plan.id}/meal-order`, { method: "PUT", body: JSON.stringify({ dayIds }) });
      setPlan((current) => current?.id === plan.id ? data.plan : current);
    } catch (reason) {
      setPlan((current) => current?.id === plan.id ? previous : current);
      setError(reason instanceof Error ? reason.message : "Could not reorder meals.");
    } finally { setBusy(false); }
  }
  async function toggleShoppingItem(itemKey: string, checked: boolean) {
    if (!plan || shoppingBusy) return;
    const planId = plan.id;
    setShoppingBusy(true); setError(null);
    try {
      const data = await request<{ checkedIngredients: string[] }>(`/api/plans/${planId}/shopping-check`, {
        method: "PUT", body: JSON.stringify({ itemKey, checked }),
      });
      setPlan((current) => current?.id === planId ? { ...current, checkedIngredients: data.checkedIngredients } : current);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not update shopping list."); }
    finally { setShoppingBusy(false); }
  }
  return <main className="app-shell">
    <div className="masthead">
      <svg className="masthead-logo" viewBox="0 0 32 32" aria-hidden="true" focusable="false">
        <rect x="1" y="1" width="30" height="30" rx="6" fill="currentColor" />
        <circle cx="17" cy="16" r="8" fill="none" stroke="#fffaf0" strokeWidth="1.8" />
        <circle cx="17" cy="16" r="4.5" fill="none" stroke="#fffaf0" strokeWidth="1.3" />
        <path d="M5.5 9v6m2-6v6m2-6v6m-2 0v8" fill="none" stroke="#fffaf0" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
      <h1>Supper Planner</h1>
    </div>
    <div className="open-plan-bar">
      <nav className="open-plan-scroll" aria-label="Open meal plans" onScroll={() => setOpenMenu(null)}>
        {visiblePlans.length ? visiblePlans.map((item) => <div key={item.id} className={`open-plan ${plan?.id === item.id ? "active" : ""}`}>
          <button className="open-plan-select" onClick={() => void selectPlan(item.id)} aria-current={plan?.id === item.id ? "page" : undefined}>
            <strong>{displayDate(item.startDate!)}</strong><span>Through {displayDate(item.endDate!)} · {item.mealCount} meals</span>
          </button>
          <button className="plan-menu-trigger" aria-label={`Options for plan ${item.id}`} aria-haspopup="menu" aria-expanded={openMenu?.id === item.id} aria-controls={openMenu?.id === item.id ? "plan-actions" : undefined} onClick={(event) => toggleMenu(item.id, event.currentTarget)}>
            <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><circle cx="12" cy="5" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="12" cy="19" r="1.8"/></svg>
          </button>
        </div>) : <p className="no-open-plans">No open plans yet.</p>}
      </nav>
      <button className="primary small create-plan-button" onClick={() => setShowCreate(true)}>+ Create plan</button>
    </div>
    {error && <div className="message"><span>{error}</span><button onClick={() => setError(null)} aria-label="Dismiss">x</button></div>}
    <section className="workspace">
      <section className="canvas">
        {!plan ? <div className="start-state"><div className="plate-mark">+</div><h2>Set the table for a new plan.</h2><p>Choose a day, choose a span, and we’ll deal from your tried recipes.</p><button className="primary big" onClick={() => setShowCreate(true)}>Create plan</button></div> : <PlanView key={`${plan.kind}-${plan.id}`} plan={plan} busy={busy} shoppingBusy={shoppingBusy} onToggleShoppingItem={(itemKey, checked) => void toggleShoppingItem(itemKey, checked)} onReorder={(order) => void reorderMeals(order)} onEdit={setEditingDay} onAddSide={(day, position) => setEditingSide({ dayId: day.dayId, position })} onRemoveSide={(day, position) => void update(() => request(`/api/plans/${plan.id}/days/${day.dayId}/sides/${position}`, { method: "DELETE" }))} onMoveSide={(day, from, to) => void update(() => request(`/api/plans/${plan.id}/days/${day.dayId}/sides/order`, { method: "PUT", body: JSON.stringify({ from, to }) }))} onClear={(day) => void update(() => request(`/api/plans/${plan.id}/days/${day.dayId}/recipe`, { method: "DELETE" }))} onDelete={(day) => void update(() => request(`/api/plans/${plan.id}/days/${day.dayId}`, { method: "DELETE" }))} onRate={(recipe, rating) => void update(() => request(`/api/plans/${plan.id}/recipes/${recipe.dayRecipeId}/rating`, { method: "PATCH", body: JSON.stringify({ rating }) }))} />}
      </section>
    </section>
    {openMenu && (() => {
      const item = visiblePlans.find((entry) => entry.id === openMenu.id);
      return item ? createPortal(<div id="plan-actions" ref={menuRef} className="plan-menu" role="menu" aria-label={`Actions for plan ${item.id}`} style={{ top: openMenu.top, left: openMenu.left }} onKeyDown={(event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button"));
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        buttons[(index + (event.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length]?.focus();
      }}>
        <button type="button" role="menuitem" onClick={() => void beginReuse(item)}>Re-use</button>
        <button type="button" className="danger" role="menuitem" onClick={() => { setDeletePlan(item); setOpenMenu(null); }}>Delete</button>
      </div>, document.body) : null;
    })()}
    {showCreate && <CreateModal busy={busy} onClose={() => setShowCreate(false)} onCreate={(startDate, dayCount) => void update(() => request("/api/plans", { method: "POST", body: JSON.stringify({ startDate, dayCount }) }), () => setShowCreate(false))} />}
    {reusePlan && <ReuseModal plan={reusePlan} busy={busy} onClose={() => setReusePlan(null)} onReuse={(startDate) => void update(() => request(`/api/plans/${reusePlan.id}/reuse`, { method: "POST", body: JSON.stringify({ startDate }) }))} />}
    {deletePlan && <DeletePlanModal plan={deletePlan} busy={busy} onClose={() => setDeletePlan(null)} onDelete={() => void removePlan(deletePlan)} />}
    {editingDay && plan && <RecipeModal plan={plan} day={editingDay} busy={busy} onClose={() => setEditingDay(null)} onAdd={(recipeId) => void update(() => request(`/api/plans/${plan.id}/days/${editingDay.dayId}/recipe`, { method: "POST", body: JSON.stringify({ recipeId }) }))} onDeal={(experienceStatus) => void update(() => request(`/api/plans/${plan.id}/days/${editingDay.dayId}/deal`, { method: "POST", body: JSON.stringify({ experienceStatus }) }))} onCreate={(draft) => createQuickRecipe(editingDay.dayId, "main", 1, draft)} />}
    {editingSide && plan && <SideModal key={`${plan.id}-${editingSide.dayId}-${editingSide.position}`} plan={plan} slot={editingSide} busy={busy} onClose={() => setEditingSide(null)} onAdd={(recipeId) => void update(() => request(`/api/plans/${plan.id}/days/${editingSide.dayId}/sides`, { method: "POST", body: JSON.stringify({ recipeId, position: editingSide.position }) }))} onCreate={(draft) => createQuickRecipe(editingSide.dayId, "side", editingSide.position, draft)} />}
  </main>;
}

type MealBundle = { id: string; sourceDayId: number; recipes: DayRecipe[] };
type MealActions = { onEdit: (day: Day) => void; onAddSide: (day: Day, position: number) => void; onRemoveSide: (day: Day, position: number) => void; onMoveSide: (day: Day, from: number, to: number) => void; onClear: (day: Day) => void; onDelete: (day: Day) => void; onRate: (recipe: DayRecipe, rating: number | null) => void };
function initialBundles(plan: Plan): MealBundle[] {
  return plan.days.map((day) => ({ id: `${plan.id}:bundle:${day.dayId}`, sourceDayId: Number(day.dayId), recipes: day.recipes }));
}

function PlanView({ plan, busy, shoppingBusy, onToggleShoppingItem, onReorder, ...actions }: { plan: Plan; busy: boolean; shoppingBusy: boolean; onToggleShoppingItem: (itemKey: string, checked: boolean) => void; onReorder: (dayIds: number[]) => void } & MealActions) {
  const archive = plan.kind === "legacy";
  const [shoppingMode, setShoppingMode] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [bundleState, setBundleState] = useState(() => ({ planId: plan.id, items: initialBundles(plan) }));
  const bundles = bundleState.planId === plan.id && bundleState.items.length === plan.days.length ? bundleState.items : initialBundles(plan);
  const [activeId, setActiveId] = useState<string | null>(null);
  const activeBundle = bundles.find((bundle) => bundle.id === activeId);
  const expandedIndex = bundles.findIndex((bundle) => bundle.id === expandedId && bundle.recipes.length > 0);
  useLayoutEffect(() => {
    setBundleState((current) => ({ planId: plan.id, items: current.planId === plan.id && current.items.length === plan.days.length
      ? current.items.map((bundle, index) => ({ ...bundle, sourceDayId: Number(plan.days[index].dayId), recipes: plan.days[index].recipes }))
      : initialBundles(plan) }));
  }, [plan]);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  function finishDrag(event: DragEndEvent) {
    if (event.over && event.active.id !== event.over.id) {
      const from = bundles.findIndex((bundle) => bundle.id === event.active.id);
      const to = bundles.findIndex((bundle) => bundle.id === event.over!.id);
      if (from !== -1 && to !== -1) {
        const moved = arrayMove(bundles, from, to);
        setBundleState({ planId: plan.id, items: moved });
        onReorder(moved.map((bundle) => bundle.sourceDayId));
      }
    }
    setActiveId(null);
  }
  return <><header className="plan-header"><div><p className="eyebrow">{archive ? "Read-only archive" : "On the menu"}</p><h2>{archive ? plan.sourceLabel ?? "Archived menu" : `Starting ${displayDate(plan.startDate!)}`}</h2><p>{archive ? "This menu came from your Supper Index archives." : `${plan.days.length} dinner days, dealt from your recipe book.`}</p></div><button type="button" className={`shopping-toggle ${shoppingMode ? "active" : ""}`} aria-pressed={shoppingMode} onClick={() => setShoppingMode((current) => !current)}>{shoppingMode ? "← Meal cards" : "Shopping list →"}</button></header>
    {shoppingMode ? <ShoppingList plan={plan} busy={shoppingBusy} onToggle={onToggleShoppingItem} /> : <DndContext sensors={sensors} collisionDetection={closestCenter}
      onDragStart={(event) => setActiveId(String(event.active.id))}
      onDragCancel={() => setActiveId(null)} onDragEnd={finishDrag}>
      <SortableContext items={bundles.map((bundle) => bundle.id)} strategy={rectSortingStrategy}>
        {expandedIndex !== -1 && <div className="expanded-area"><SortableDay key={bundles[expandedIndex].id} day={plan.days[expandedIndex]} bundle={bundles[expandedIndex]} index={expandedIndex} expanded archive={archive} busy={busy} onExpand={() => setExpandedId(null)} {...actions} /></div>}
        <div className={`card-table ${activeId !== null ? "sorting" : ""}`}>{plan.days.map((day, index) => index === expandedIndex
          ? <ExpandedPileShadow key={`${bundles[index].id}:shadow`} day={day} index={index} />
          : <SortableDay key={bundles[index].id} day={day} bundle={bundles[index]} index={index} archive={archive} busy={busy} onExpand={() => setExpandedId(bundles[index].id)} {...actions} />)}</div>
      </SortableContext>
      {createPortal(<DragOverlay dropAnimation={null} adjustScale={false}>
        {activeBundle && <div className="drag-preview" aria-hidden="true" inert>{activeBundle.recipes.length
          ? <PileCard recipes={activeBundle.recipes} preview onExpand={() => {}} />
          : <EmptyDay archive={false} preview onAdd={() => {}} onDelete={() => {}} />}</div>}
      </DragOverlay>, document.body)}
    </DndContext>}</>;
}

function ShoppingList({ plan, busy, onToggle }: { plan: Plan; busy: boolean; onToggle: (itemKey: string, checked: boolean) => void }) {
  const items = shoppingItems(plan.days);
  const checked = new Set(plan.checkedIngredients);
  return <section className="shopping-list" aria-label="Shopping list">
    <div className="shopping-heading"><div><p className="eyebrow">Pantry check</p><h3>What to buy</h3></div><span>{items.length - items.filter((item) => checked.has(item.key)).length} remaining</span></div>
    {items.length === 0 ? <p className="shopping-empty">No ingredients in this plan yet.</p> : <ul className="shopping-items">{items.map((item) => <li key={item.key} className={checked.has(item.key) ? "checked" : ""}>
      <label className="shopping-item-label"><input type="checkbox" checked={checked.has(item.key)} disabled={busy} onChange={(event) => onToggle(item.key, event.target.checked)} /><span>{item.name}</span></label>
      <ul className="shopping-sources">{item.occurrences.map(({ recipeName, ingredient }, index) => <li key={index}>{[ingredient.quantity, ingredient.unit].filter(Boolean).join(" ") || "As needed"}{ingredient.preparation ? `, ${ingredient.preparation}` : ""} · {recipeName}</li>)}</ul>
    </li>)}</ul>}
  </section>;
}

function ExpandedPileShadow({ day, index }: { day: Day; index: number }) {
  return <div className="sortable-day pile-shadow-day" aria-hidden="true">
    <div className="day-wrap" style={{ "--tilt": `${[-1.8, 1.1, -0.7, 1.6, -1.2][index % 5]}deg` } as CSSProperties}>
      <div className="day-label">{displayDate(day.date)}</div>
      <div className="pile-shadow"><span>Expanded above ↑</span></div>
    </div>
  </div>;
}

function SortableDay({ day, bundle, index, expanded = false, archive, busy, onExpand, ...actions }: { day: Day; bundle: MealBundle; index: number; expanded?: boolean; archive: boolean; busy: boolean; onExpand: () => void } & MealActions) {
  return <article className={`sortable-day ${expanded ? "expanded-day" : ""}`}>
    <div className="day-wrap" style={{ "--tilt": `${[-1.8, 1.1, -0.7, 1.6, -1.2][index % 5]}deg` } as CSSProperties}>
      <div className="day-label">{displayDate(day.date)}</div>
      <SortableBundle bundle={bundle} day={day} expanded={expanded} archive={archive} busy={busy} onExpand={onExpand} {...actions} />
    </div>
  </article>;
}

function SortableBundle({ bundle, day, expanded, archive, busy, onExpand, onEdit, onAddSide, onRemoveSide, onMoveSide, onClear, onDelete, onRate }: { bundle: MealBundle; day: Day; expanded: boolean; archive: boolean; busy: boolean; onExpand: () => void } & MealActions) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: bundle.id, disabled: archive || busy });
  const handle = archive ? undefined : { ...attributes, ...listeners, ref: setActivatorNodeRef };
  return <div ref={setNodeRef} className={`sortable-target ${isDragging ? "dragging" : ""}`} style={{ transform: isDragging ? undefined : CSS.Translate.toString(transform), transition }}>
    {bundle.recipes.length
        ? expanded ? <ExpandedMeal day={day} recipes={bundle.recipes} archive={archive} busy={busy} handle={handle} onCollapse={onExpand} onClear={() => onClear(day)} onAddSide={(position) => onAddSide(day, position)} onRemoveSide={(position) => onRemoveSide(day, position)} onMoveSide={(from, to) => onMoveSide(day, from, to)} onRate={onRate} />
          : <PileCard recipes={bundle.recipes} handle={handle} onExpand={onExpand} onClear={() => onClear(day)} archive={archive} />
        : <EmptyDay archive={archive} handle={handle} onAdd={() => onEdit(day)} onDelete={() => onDelete(day)} />}
  </div>;
}

type DragHandle = ReturnType<typeof useSortable>["attributes"] & { ref: ReturnType<typeof useSortable>["setActivatorNodeRef"] };
function PileCard({ recipes, archive = false, preview = false, handle, onExpand, onClear }: { recipes: DayRecipe[]; archive?: boolean; preview?: boolean; handle?: DragHandle; onExpand: () => void; onClear?: () => void }) {
  const main = recipes.find((recipe) => recipe.role === "main") ?? recipes[0];
  const sides = recipes.filter((recipe) => recipe !== main).sort((a, b) => a.position - b.position);
  return <div className="meal-pile">
    {sides.slice(0, 3).map((side, index) => <div className={`pile-under pile-under-${index + 1}`} key={side.dayRecipeId} aria-hidden="true" />)}
    <button type="button" className="pile-face" onClick={onExpand} tabIndex={preview ? -1 : undefined} aria-label={`Expand ${main.name} meal with ${sides.length} side${sides.length === 1 ? "" : "s"}`}>
      <span className="pile-kind">Main dish</span><strong>{main.name}</strong>
      {main.ingredients.length > 0 && <ul>{main.ingredients.slice(0, 5).map((item, index) => <li key={`${item.item}-${index}`}>{[item.quantity, item.unit, item.item, item.preparation].filter(Boolean).join(" ")}</li>)}</ul>}
      <span className="pile-count">{sides.length ? `${sides.length} side${sides.length === 1 ? "" : "s"} · ` : ""}Open meal ↓</span>
    </button>
    {handle && <button type="button" className="pile-drag-handle" {...handle} aria-label={`Drag ${main.name} meal to reorder days`}><span className="grip" aria-hidden="true">⠿</span></button>}
    {!archive && !preview && <button type="button" className="pile-remove" onClick={onClear} aria-label={`Remove ${main.name} meal`}>×</button>}
  </div>;
}
function MealRecipe({ recipe, archive, onRate }: { recipe: DayRecipe; archive: boolean; onRate: (recipe: DayRecipe, rating: number | null) => void }) {
  return <section className="recipe-bit"><h3>{recipe.name}</h3>{recipe.ingredients.length > 0 && <ul>{recipe.ingredients.slice(0, 7).map((item, index) => <li key={`${item.item}-${index}`}>{[item.quantity, item.unit, item.item, item.preparation].filter(Boolean).join(" ")}</li>)}</ul>}{!archive && <Stars rating={recipe.rating} onRate={(rating) => onRate(recipe, rating)} />}</section>;
}
function ExpandedMeal({ day, recipes, archive, busy, handle, onCollapse, onClear, onAddSide, onRemoveSide, onMoveSide, onRate }: { day: Day; recipes: DayRecipe[]; archive: boolean; busy: boolean; handle?: DragHandle; onCollapse: () => void; onClear: () => void; onAddSide: (position: number) => void; onRemoveSide: (position: number) => void; onMoveSide: (from: number, to: number) => void; onRate: (recipe: DayRecipe, rating: number | null) => void }) {
  const main = recipes.find((recipe) => recipe.role === "main") ?? recipes[0];
  const sides = recipes.filter((recipe) => recipe !== main && recipe.role === "side");
  const [dragging, setDragging] = useState<number | null>(null);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 6 } }),
    useSensor(KeyboardSensor),
  );
  return <div className="expanded-meal">
    <div className="expanded-toolbar"><span className="eyebrow">Meal · {displayDate(day.date)}</span><div>
      {handle && <button type="button" className="expanded-drag-handle" {...handle} aria-label={`Drag ${main.name} meal to reorder days`}><span className="grip" aria-hidden="true">⠿</span> Move meal</button>}
      {!archive && <button type="button" className="expanded-remove" onClick={onClear} disabled={busy}>Remove meal</button>}
      <button type="button" className="expanded-close" onClick={onCollapse} aria-label="Collapse meal">Collapse ↑</button>
    </div></div>
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={(event) => setDragging(Number(String(event.active.id).split("-")[1]))} onDragCancel={() => setDragging(null)} onDragEnd={(event) => {
      const from = Number(String(event.active.id).split("-")[1]);
      const to = event.over ? Number(String(event.over.id).split("-")[1]) : null;
      if (to !== null && to !== from && !busy) onMoveSide(from, to);
      setDragging(null);
    }}>
      <div className="meal-slots">
        <div className="meal-slot main-slot"><span className="slot-label">Main</span><MealRecipe recipe={main} archive={archive} onRate={onRate} /></div>
        <div className="slot-divider" aria-hidden="true" />
        {[1, 2, 3].map((position) => <SideSlot key={position} position={position} recipe={sides.find((side) => side.position === position)} archive={archive} busy={busy} onAdd={() => onAddSide(position)} onRemove={() => onRemoveSide(position)} onRate={onRate} />)}
      </div>
      {createPortal(<DragOverlay dropAnimation={null}>{dragging !== null && <div className="side-drag-preview">{sides.find((side) => side.position === dragging)?.name}</div>}</DragOverlay>, document.body)}
    </DndContext>
    {sides.some((side) => side.position > 3) && <div className="archive-extra-sides">Additional archived sides: {sides.filter((side) => side.position > 3).map((side) => side.name).join(", ")}</div>}
  </div>;
}
function SideSlot({ position, recipe, archive, busy, onAdd, onRemove, onRate }: { position: number; recipe?: DayRecipe; archive: boolean; busy: boolean; onAdd: () => void; onRemove: () => void; onRate: (recipe: DayRecipe, rating: number | null) => void }) {
  const { setNodeRef: setDropRef, isOver } = useDroppable({ id: `slot-${position}`, disabled: archive || busy });
  const { setNodeRef: setDragRef, setActivatorNodeRef, attributes, listeners, isDragging } = useDraggable({ id: `side-${position}`, disabled: !recipe || archive || busy });
  return <div ref={setDropRef} className={`meal-slot side-slot ${!recipe ? "vacant" : ""} ${isOver ? "drop-target" : ""}`}>
    {recipe ? <div ref={setDragRef} className={isDragging ? "side-dragging" : ""}>
      <div className="side-slot-toolbar"><span className="slot-label">Side {position}</span><div>
        {!archive && <button type="button" className="side-drag-handle" ref={setActivatorNodeRef} {...attributes} {...listeners} aria-label={`Drag ${recipe.name} to another side slot`}><span aria-hidden="true">⠿</span></button>}
        {!archive && <button type="button" onClick={onRemove} disabled={busy} aria-label={`Remove ${recipe.name} side`}>×</button>}
      </div></div><MealRecipe recipe={recipe} archive={archive} onRate={onRate} />
    </div> : <button type="button" className="add-side-slot" onClick={onAdd} disabled={archive || busy} aria-label={`Add a side to slot ${position}`}><span>+</span><small>Side {position}</small></button>}
  </div>;
}
function Stars({ rating, onRate }: { rating: number | null; onRate: (rating: number | null) => void }) { return <div className="stars" aria-label="Recipe rating">{[1, 2, 3, 4, 5].map((star) => <button key={star} className={star <= (rating ?? 0) ? "filled" : ""} onClick={() => onRate(rating === star ? null : star)} aria-label={`Rate ${star} stars`}>*</button>)}</div>; }
function EmptyDay({ archive, preview = false, handle, onAdd, onDelete }: { archive: boolean; preview?: boolean; handle?: DragHandle; onAdd: () => void; onDelete: () => void }) { return <div className="empty-day">{!archive && <button className="remove-slot" onClick={onDelete} aria-label="Remove this day">x</button>}{handle ? <button type="button" className="empty-drag-handle" {...handle} aria-label="Drag empty slot to reorder meals"><span className="grip" aria-hidden="true">⠿</span>Empty slot</button> : preview && <span className="empty-drag-handle"><span className="grip" aria-hidden="true">⠿</span>Empty slot</span>}<button className="add-slot" onClick={onAdd} disabled={archive}><b>+</b><span>Choose a recipe</span></button></div>; }

function CreateModal({ busy, onClose, onCreate }: { busy: boolean; onClose: () => void; onCreate: (date: string, days: number) => void }) {
  const [startDate, setStartDate] = useState(localToday);
  const [days, setDays] = useState(7);
  const minimumStart = addDays(localToday(), 1 - days);
  const endDate = startDate ? addDays(startDate, days - 1) : null;
  const valid = Boolean(startDate && endDate && endDate >= localToday());
  return <Modal title="Make a meal plan" onClose={onClose}><form onSubmit={(event) => { event.preventDefault(); if (valid) onCreate(startDate, days); }}>
    <label>What day should we start?<input type="date" value={startDate} min={minimumStart} onChange={(event) => setStartDate(event.target.value)} required /></label>
    <label>How many days are we planning for?<span className="stepper"><button type="button" onClick={() => setDays(Math.max(1, days - 1))}>‹</button><input type="number" min="1" max="31" value={days} onChange={(event) => setDays(Math.max(1, Math.min(31, Number(event.target.value) || 1)))} /><button type="button" onClick={() => setDays(Math.min(31, days + 1))}>›</button></span></label>
    <p className="modal-copy">The last day must be today or later.{endDate && ` Last day: ${displayDate(endDate)}.`}</p>
    <footer><button type="button" className="secondary" onClick={onClose}>Cancel</button><button className="primary" disabled={busy || !valid}>Deal the cards</button></footer>
  </form></Modal>;
}
function ReuseModal({ plan, busy, onClose, onReuse }: { plan: Plan; busy: boolean; onClose: () => void; onReuse: (date: string) => void }) {
  const [startDate, setStartDate] = useState(localToday);
  const lastOffset = plan.days.reduce((latest, day) => Math.max(latest, plan.startDate && !day.date.startsWith("archive-")
    ? Math.round((new Date(`${day.date}T12:00:00Z`).getTime() - new Date(`${plan.startDate}T12:00:00Z`).getTime()) / 86_400_000)
    : day.position - 1), 0);
  const minimumStart = addDays(localToday(), -lastOffset);
  const valid = Boolean(startDate && addDays(startDate, lastOffset) >= localToday());
  return <Modal title="Re-use this menu" onClose={onClose}><form onSubmit={(event) => { event.preventDefault(); if (valid) onReuse(startDate); }}><p className="modal-copy">This creates an editable new plan with the same main dishes and sides.</p><label>Start the new plan on<input type="date" min={minimumStart} value={startDate} onChange={(event) => setStartDate(event.target.value)} required /></label><footer><button type="button" className="secondary" onClick={onClose}>Cancel</button><button className="primary" disabled={busy || !valid}>Re-use menu</button></footer></form></Modal>;
}
function DeletePlanModal({ plan, busy, onClose, onDelete }: { plan: PlanSummary; busy: boolean; onClose: () => void; onDelete: () => void }) { return <Modal title="Delete this plan?" onClose={onClose}><p className="modal-copy">This permanently deletes the plan starting {plan.startDate ? displayDate(plan.startDate) : "on its scheduled day"}, including its meals and ratings.</p><footer><button className="secondary" onClick={onClose} disabled={busy}>Keep plan</button><button className="danger-button" onClick={onDelete} disabled={busy}>Delete plan</button></footer></Modal>; }
function RecipeModal({ plan, day, busy, onClose, onAdd, onDeal, onCreate }: { plan: Plan; day: Day; busy: boolean; onClose: () => void; onAdd: (id: string) => void; onDeal: (status: ExperienceStatus) => void; onCreate: (draft: QuickRecipeDraft) => Promise<void> }) {
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState(""); const [recipes, setRecipes] = useState<RecipeChoice[]>([]); const [selected, setSelected] = useState<string | null>(null); const used = new Set(plan.days.flatMap((item) => item.recipes.map((recipe) => recipe.recipeId)));
  useEffect(() => { const timer = window.setTimeout(() => { void request<{ recipes: RecipeChoice[] }>(`/api/recipes?query=${encodeURIComponent(query)}`).then((data) => setRecipes(data.recipes.filter((recipe) => recipe.kind === "placeholder" || !used.has(recipe.recipeId)))); }, 150); return () => window.clearTimeout(timer); }, [query, plan.id]);
  return <Modal title={creating ? "Add a main recipe" : `Fill ${displayDate(day.date)}`} onClose={onClose}>{creating
    ? <QuickRecipeForm role="main" busy={busy} onBack={() => setCreating(false)} onCreate={onCreate} />
    : <><div className="deal-buttons"><button className="secondary" onClick={() => onDeal("known")} disabled={busy}>Surprise me</button><button className="secondary" onClick={() => onDeal("untried")} disabled={busy}>Something new</button></div><label>Search your recipe book<input autoFocus placeholder="Start typing a recipe or category..." value={query} onChange={(event) => setQuery(event.target.value)} /></label><div className="recipe-results">{recipes.map((recipe) => <button key={recipe.recipeId} className={selected === recipe.recipeId ? "selected" : ""} onClick={() => setSelected(recipe.recipeId)}><strong>{recipe.name}</strong><span>{recipe.kind === "placeholder" ? "repeatable category" : recipe.experienceStatus === "known" ? "tried" : "new"}</span></button>)}</div><footer><button className="secondary" onClick={onClose}>Cancel</button><button className="secondary" onClick={() => setCreating(true)} disabled={busy}>Add Recipe</button><button className="primary" disabled={!selected || busy} onClick={() => selected && onAdd(selected)}>Add</button></footer></>}
  </Modal>;
}
function SideModal({ plan, slot, busy, onClose, onAdd, onCreate }: { plan: Plan; slot: { dayId: number | string; position: number }; busy: boolean; onClose: () => void; onAdd: (id: string) => void; onCreate: (draft: QuickRecipeDraft) => Promise<void> }) {
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState("");
  const [recipes, setRecipes] = useState<RecipeChoice[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const used = new Set(plan.days.flatMap((day) => day.recipes.map((recipe) => recipe.recipeId)));
  const day = plan.days.find((item) => item.dayId === slot.dayId);
  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      void request<{ recipes: RecipeChoice[] }>(`/api/recipes?role=side&query=${encodeURIComponent(query)}`)
        .then((data) => { if (active) setRecipes(data.recipes.filter((recipe) => !used.has(recipe.recipeId))); });
    }, 150);
    return () => { active = false; window.clearTimeout(timer); };
  }, [query, plan.id]);
  return <Modal title={creating ? "Add a side recipe" : `Add side ${slot.position}${day ? ` · ${displayDate(day.date)}` : ""}`} onClose={onClose}>
    {creating ? <QuickRecipeForm role="side" busy={busy} onBack={() => setCreating(false)} onCreate={onCreate} /> : <>
      <label>Search side dishes<input autoFocus placeholder="Find a side dish..." value={query} onChange={(event) => { setQuery(event.target.value); setSelected(null); }} /></label>
      <div className="recipe-results">{recipes.map((recipe) => <button key={recipe.recipeId} type="button" className={selected === recipe.recipeId ? "selected" : ""} onClick={() => setSelected(recipe.recipeId)}><strong>{recipe.name}</strong><span>{recipe.experienceStatus === "known" ? "tried" : "new"}</span></button>)}</div>
      <footer><button className="secondary" onClick={onClose}>Cancel</button><button className="secondary" onClick={() => setCreating(true)} disabled={busy}>Add Recipe</button><button className="primary" disabled={!selected || busy} onClick={() => selected && onAdd(selected)}>Add side</button></footer>
    </>}
  </Modal>;
}
function QuickRecipeForm({ role, busy, onBack, onCreate }: { role: "main" | "side"; busy: boolean; onBack: () => void; onCreate: (draft: QuickRecipeDraft) => Promise<void> }) {
  type Row = { quantity: string; unit: string; item: string };
  const [name, setName] = useState("");
  const [rows, setRows] = useState<Row[]>([{ quantity: "", unit: "", item: "" }]);
  const [formError, setFormError] = useState<string | null>(null);
  function updateRow(index: number, field: keyof Row, value: string) {
    setRows((current) => current.map((row, position) => position === index ? { ...row, [field]: value } : row));
  }
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    try {
      await onCreate({ name: name.trim(), ingredients: rows.filter((row) => row.item.trim()).map((row) => ({
        quantity: row.quantity.trim() || null, unit: row.unit.trim() || null, item: row.item.trim(),
      })) });
    } catch (reason) { setFormError(reason instanceof Error ? reason.message : "Could not add recipe."); }
  }
  return <form className="quick-recipe-form" onSubmit={(event) => void submit(event)}>
    <p className="modal-copy">Save a draft {role === "main" ? "main dish" : "side dish"} and add it to this meal. You can complete the recipe later.</p>
    <label>Recipe name<input autoFocus required maxLength={160} value={name} onChange={(event) => setName(event.target.value)} placeholder={role === "main" ? "Veggie bake" : "Roasted carrots"} /></label>
    <div className="quick-ingredients-heading"><strong>Ingredients</strong><button type="button" className="secondary" onClick={() => setRows((current) => [...current, { quantity: "", unit: "", item: "" }])} disabled={busy || rows.length >= 100}>+ Ingredient</button></div>
    <div className="quick-ingredients">{rows.map((row, index) => <div className="quick-ingredient-row" key={index}>
      <label>Quantity<input maxLength={80} placeholder="2" value={row.quantity} onChange={(event) => updateRow(index, "quantity", event.target.value)} /></label>
      <label>Unit<input maxLength={80} placeholder="cups" value={row.unit} onChange={(event) => updateRow(index, "unit", event.target.value)} /></label>
      <label>Ingredient<input maxLength={500} placeholder="broccoli" value={row.item} required={Boolean(row.quantity.trim() || row.unit.trim() || row.item.trim())} onChange={(event) => updateRow(index, "item", event.target.value)} /></label>
      <button type="button" onClick={() => setRows((current) => current.filter((_, position) => position !== index))} disabled={busy} aria-label={`Remove ingredient ${index + 1}`}>×</button>
    </div>)}</div>
    {formError && <p className="quick-recipe-error" role="alert">{formError}</p>}
    <footer><button type="button" className="secondary" onClick={onBack} disabled={busy}>Back</button><button className="primary" disabled={busy || !name.trim()}>{busy ? "Saving…" : "Save and add"}</button></footer>
  </form>;
}
function Modal({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) { return <div className="modal-backdrop" onMouseDown={onClose}><section className="modal" role="dialog" aria-modal="true" aria-label={title} onMouseDown={(event) => event.stopPropagation()}><header><h2>{title}</h2><button onClick={onClose} aria-label="Close">x</button></header>{children}</section></div>; }
