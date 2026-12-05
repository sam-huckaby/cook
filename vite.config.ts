import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  root: "client",
  plugins: [react()],
  server: {
    port: 5174,
    proxy: {
      "/api": "http://127.0.0.1:3101",
    },
  },
  build: {
    outDir: "../dist/client",
    emptyOutDir: true,
  },
});
