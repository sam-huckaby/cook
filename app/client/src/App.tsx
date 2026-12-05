import { useEffect, useRef, useState } from "react";
import { App as Cook } from "./Cook";
import { App as Planner } from "./Planner";
import Manage from "./Manage";

type Mode = "cook" | "plan" | "manage";
const routeMode = (): Mode => location.pathname.startsWith("/manage") ? "manage" : location.pathname === "/plan" ? "plan" : "cook";

export function App() {
  const [mode, setMode] = useState<Mode>(routeMode);
  const [menu, setMenu] = useState(false);
  const [visitedPlan, setVisitedPlan] = useState(mode === "plan");
  const [revision, setRevision] = useState(0);
  const paths = useRef({ cook: mode === "cook" ? location.pathname : "/", plan: "/plan", manage: "/manage" });
  const scroll = useRef<Record<Mode, number>>({ cook: 0, plan: 0, manage: 0 });
  const menuRef = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    const pop = () => {
      const next = routeMode();
      if (next === "plan") setVisitedPlan(true);
      setMode(next);
      setRevision((n) => n + 1);
    };
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, []);
  useEffect(() => { document.title = mode === "manage" ? "Manage recipes · Cook" : mode === "cook" ? "Cook" : "Plan · Cook"; }, [mode]);

  function navigate(next: Mode) {
    setMenu(false);
    if (next === mode) return;
    if (mode === "cook" && document.querySelector(".cook-editor") && next === "manage"
      && !window.confirm("Open management while this recipe has unsaved edits?")) return;
    paths.current[mode] = location.pathname;
    scroll.current[mode] = window.scrollY;
    window.history.pushState(null, "", paths.current[next]);
    if (next === "plan") setVisitedPlan(true);
    if (mode === "manage") setRevision((n) => n + 1);
    setMode(next);
    requestAnimationFrame(() => window.scrollTo(0, scroll.current[next]));
  }

  return <div className="supper-shell">
    <header className="supper-header"><strong><img className="cook-logo" src="/icon.svg" alt="" /> Cook</strong>
      <details ref={menuRef} open={menu} onToggle={(event) => setMenu(event.currentTarget.open)}>
        <summary aria-label="User menu">☰</summary>
        <div className="user-menu"><button onClick={() => navigate("manage")}>Manage recipes</button></div>
      </details>
    </header>
    <div className="cook-panel mode-panel" hidden={mode !== "cook"}><Cook active={mode === "cook"} revision={revision} /></div>
    <div className="planner-panel mode-panel" hidden={mode !== "plan"}>{visitedPlan && <Planner />}<div id="plan-portals" /></div>
    {mode === "manage" && <div className="manage-panel mode-panel"><h1 className="management-title">Manage recipes</h1><Manage /></div>}
    <nav className="bottom-tabs" aria-label="Main navigation">
      <button aria-current={mode === "cook" ? "page" : undefined} onClick={() => navigate("cook")}><img className="cook-tab-icon" src="/icon.svg" alt="" /> Cook</button>
      <button aria-current={mode === "plan" ? "page" : undefined} onClick={() => navigate("plan")}><span aria-hidden="true">▦</span> Plan</button>
    </nav>
  </div>;
}
