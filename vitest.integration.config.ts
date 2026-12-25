import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: [
      "packages/database/src/**/*.integration.test.ts",
      "apps/api/src/**/*.integration.test.ts",
      "apps/worker/src/**/*.integration.test.ts",
    ],
    // Integration suites share a single isolated test database, so run files sequentially.
    fileParallelism: false,
    testTimeout: 20000,
    hookTimeout: 20000,
  },
});
