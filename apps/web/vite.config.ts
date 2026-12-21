import path from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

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

export default defineConfig(({ mode }) => {
  // Load root `.env` values while letting explicit process.env variables win.
  // Only `VITE_*` variables are ever exposed to browser bundles by Vite.
  const fileEnv = loadEnv(mode, repoRoot, "");
  const effectiveEnv: Record<string, string | undefined> = {
    ...fileEnv,
    API_HOST: process.env.API_HOST || fileEnv.API_HOST,
    API_PORT: process.env.API_PORT || fileEnv.API_PORT,
  };

  return {
    envDir: repoRoot,
    plugins: [react(), tailwindcss()],
    server: {
      host: "127.0.0.1",
      port: 5173,
      proxy: {
        "/api": {
          target: resolveProxyTarget(effectiveEnv),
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
