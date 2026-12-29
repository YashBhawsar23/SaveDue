import path from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { emitServiceWorker } from "./pwa/build-sw.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function saveDueServiceWorkerPlugin(): Plugin {
  let outDir = "dist";
  let rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
  return {
    name: "savedue-service-worker",
    apply: "build",
    configResolved(config) {
      outDir = config.build.outDir;
      rootDir = config.root;
    },
    closeBundle() {
      const distDir = path.resolve(rootDir, outDir);
      emitServiceWorker(distDir);
    },
  };
}

function resolveProxyTarget(env: Record<string, string | undefined>): string {
  const rawHost = (env.API_HOST ?? "").trim() || "127.0.0.1";
  const rawPort = (env.API_PORT ?? "").trim() || "3001";

  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(
      "Invalid API_PORT for Vite dev proxy: expected an integer between 1 and 65535.",
    );
  }

  // Wildcard bind addresses cannot be dialed directly as proxy targets.
  const dialHost = rawHost === "0.0.0.0" || rawHost === "::" ? "127.0.0.1" : rawHost;
  const formattedHost =
    dialHost.includes(":") && !dialHost.startsWith("[") ? `[${dialHost}]` : dialHost;

  return `http://${formattedHost}:${port}`;
}

export default defineConfig(({ command, mode }) => {
  // Only load root API_HOST/API_PORT for the dev proxy (`serve`).
  // Skipping loadEnv("", ...) during `build` prevents `.env`'s `NODE_ENV=development`
  // from switching React into development mode inside production bundles.
  let proxyTarget = "http://127.0.0.1:3001";
  if (command === "serve") {
    const fileEnv = loadEnv(mode, repoRoot, "API_");
    proxyTarget = resolveProxyTarget({
      API_HOST: process.env.API_HOST || fileEnv.API_HOST,
      API_PORT: process.env.API_PORT || fileEnv.API_PORT,
    });
  }

  return {
    // Only read root `.env` during `vite serve` (dev). During `vite build`,
    // root `.env` contains `NODE_ENV=development` (plus backend vars) which
    // causes Vite 8 / Oxc JSX transform to emit `react/jsx-dev-runtime`
    // (`jsxDEV`) and absolute source file paths into production bundles.
    ...(command === "serve" ? { envDir: repoRoot } : { envDir: false }),
    // Force production React runtime semantics in `vite build` bundles.
    ...(command === "build"
      ? {
          define: { "process.env.NODE_ENV": JSON.stringify("production") },
          build: { sourcemap: false },
        }
      : {}),
    plugins: [react(), tailwindcss(), saveDueServiceWorkerPlugin()],
    server: {
      host: "127.0.0.1",
      port: 5173,
      proxy: {
        // Keep `/api` prefix intact for auth, account, dashboard, resource, category, tag, AI, reminder, notification, and owner routes.
        "^/api/(auth|me|sessions|account|dashboard|resources|categories|tags|ai|reminders|notifications|owner)(/|$|\\?)":
          {
            target: proxyTarget,
            changeOrigin: true,
          },
        // Operational endpoints remain mounted at `/health` and `/ready` on the API server.
        "/api": {
          target: proxyTarget,
          changeOrigin: true,
          rewrite: (p) => p.replace(/^\/api/, ""),
        },
      },
    },
    preview: {
      host: "127.0.0.1",
      port: 4173,
    },
  };
});
