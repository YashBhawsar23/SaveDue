import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const DEFAULT_ORIGIN = "https://savedue.online";

function resolveValidatedTargetOrigin(raw: string | undefined): string {
  const candidate = (raw ?? "").trim() || DEFAULT_ORIGIN;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(`Invalid VITE_SAVEDUE_ORIGIN "${candidate}". Expected an HTTP(S) origin.`);
  }
  const isLoopback =
    parsed.hostname === "127.0.0.1" ||
    parsed.hostname === "localhost" ||
    parsed.hostname === "[::1]";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopback)) {
    throw new Error(
      `Invalid VITE_SAVEDUE_ORIGIN "${candidate}". Only HTTPS origins (or loopback HTTP for local testing) are allowed.`,
    );
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("VITE_SAVEDUE_ORIGIN must not contain credentials.");
  }
  if (parsed.pathname !== "/" || parsed.search !== "" || parsed.hash !== "") {
    throw new Error("VITE_SAVEDUE_ORIGIN must be an origin without path, query, or fragment.");
  }
  return parsed.origin;
}

const extensionRoot = path.dirname(fileURLToPath(import.meta.url));
const targetOrigin = resolveValidatedTargetOrigin(process.env.VITE_SAVEDUE_ORIGIN);

export default defineConfig({
  root: extensionRoot,
  envDir: false,
  publicDir: "public",
  define: {
    __SAVEDUE_TARGET_ORIGIN__: JSON.stringify(targetOrigin),
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    minify: true,
    target: "es2022",
    rollupOptions: {
      input: {
        popup: path.resolve(extensionRoot, "popup.html"),
        background: path.resolve(extensionRoot, "src/background/service-worker.ts"),
      },
      output: {
        format: "es",
        entryFileNames: (chunkInfo) =>
          chunkInfo.name === "background" ? "background.js" : "assets/[name].js",
        chunkFileNames: "assets/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]",
      },
    },
  },
});
