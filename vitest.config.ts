import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      reportsDirectory: "./coverage",
      include: [
        "packages/shared/src/**/*.ts",
        "packages/database/src/**/*.ts",
        "apps/api/src/**/*.ts",
        "apps/worker/src/**/*.ts",
        "apps/web/src/**/*.{ts,tsx}",
      ],
      exclude: [
        "**/*.test.{ts,tsx}",
        "**/*.integration.test.{ts,tsx}",
        "**/src/test-setup.ts",
        "apps/web/src/main.tsx",
        "apps/api/src/index.ts",
        "apps/worker/src/index.ts",
      ],
    },
    projects: [
      {
        test: {
          name: "shared",
          environment: "node",
          include: ["packages/shared/src/**/*.test.ts"],
        },
      },
      {
        test: {
          name: "database",
          environment: "node",
          include: ["packages/database/src/**/*.test.ts"],
          exclude: ["packages/database/src/**/*.integration.test.ts"],
        },
      },
      {
        test: {
          name: "api",
          environment: "node",
          include: ["apps/api/src/**/*.test.ts"],
          exclude: ["apps/api/src/**/*.integration.test.ts"],
          // First Fastify + Swagger UI registration can exceed 5s under parallel suite contention on Windows.
          testTimeout: 15000,
        },
      },
      {
        test: {
          name: "worker",
          environment: "node",
          include: ["apps/worker/src/**/*.test.ts"],
          exclude: ["apps/worker/src/**/*.integration.test.ts"],
        },
      },
      {
        test: {
          name: "web",
          environment: "jsdom",
          include: ["apps/web/src/**/*.test.{ts,tsx}"],
          setupFiles: ["apps/web/src/test-setup.ts"],
        },
      },
      {
        test: {
          name: "extension",
          environment: "jsdom",
          include: ["apps/extension/tests/**/*.test.ts"],
        },
      },
      {
        test: {
          name: "scripts",
          environment: "node",
          include: ["scripts/**/*.test.ts", "infra/**/*.test.mjs"],
        },
      },
    ],
  },
});
