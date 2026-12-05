import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  root: "client",
  plugins: [react()],
  resolve: { dedupe: ["react", "react-dom"] },
  server: { port: 5176, proxy: { "/api": "http://127.0.0.1:3103" } },
  build: { outDir: "../dist/client", emptyOutDir: true },
});
