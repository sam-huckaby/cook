import { createRoot } from "react-dom/client";
import { App } from "./App";
import "../../../cookbook/client/src/styles.css";
import "../../../planner/client/src/styles.css";
import "../../../client/src/styles.css";
import "./styles.css";

createRoot(document.getElementById("root")!).render(<App />);
