import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "test/ui",
  workers: 1,
  timeout: 60000,
  reporter: "list",
  use: { trace: "retain-on-failure" },
});
