import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  use: { baseURL: "http://127.0.0.1:3109" },
  projects: [
    { name: "iPhone 12", use: { ...devices["iPhone 12"] } },
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
  ],
  webServer: { command: "npx tsx test/serve.ts", url: "http://127.0.0.1:3109/api/recipes", reuseExistingServer: false },
});
