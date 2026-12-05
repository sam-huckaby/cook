import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import type { Plugin } from "postcss";

// Keep the proven mini-app styles isolated in the unified shell.
const scopeStyles: Plugin = {
  postcssPlugin: "supper-scope",
  Rule(rule) {
    const file = rule.source?.input.file?.replaceAll("\\", "/") ?? "";
    const scope = file.endsWith("/planner/client/src/styles.css") ? ".planner-panel"
      : file.endsWith("/client/src/styles.css") && !file.includes("/app/") && !file.includes("/cookbook/") ? ".manage-panel"
      : file.endsWith("/cookbook/client/src/styles.css") ? ".cook-panel" : null;
    if (!scope || rule.parent?.type === "atrule" && rule.parent.name.includes("keyframes")) return;
    rule.selector = rule.selector.split(",").map((selector) =>
      `${scope} ${selector.trim()}`.replace(/ (:root|body|html)(?=[\s.:#[]|$)/g, "")).join(", ");
  },
};

export default defineConfig({
  root: "client",
  plugins: [react()],
  resolve: { dedupe: ["react", "react-dom"] },
  css: { postcss: { plugins: [scopeStyles] } },
  server: { host: "0.0.0.0", port: 5177, strictPort: true, proxy: { "/api": "http://127.0.0.1:3104" } },
  build: { outDir: "../dist/client", emptyOutDir: true },
});
