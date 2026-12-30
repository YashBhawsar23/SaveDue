import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const CANONICAL_PRODUCTION_ORIGIN = "https://savedue.online";

function resolveValidatedTargetOrigin(): string {
  const raw = (process.env.VITE_SAVEDUE_ORIGIN ?? "").trim();
  const allowDevOrigin = process.env.SAVEDUE_ALLOW_DEV_ORIGIN === "1";

  if (!raw) {
    return CANONICAL_PRODUCTION_ORIGIN;
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid VITE_SAVEDUE_ORIGIN "${raw}". Expected an HTTP(S) origin.`);
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("VITE_SAVEDUE_ORIGIN must not contain credentials.");
  }
  if (parsed.pathname !== "/" || parsed.search !== "" || parsed.hash !== "") {
    throw new Error("VITE_SAVEDUE_ORIGIN must be an origin without path, query, or fragment.");
  }

  // Exact canonical production origin is always allowed.
  if (parsed.origin === CANONICAL_PRODUCTION_ORIGIN) {
    return CANONICAL_PRODUCTION_ORIGIN;
  }

  // Non-canonical origins are strictly forbidden unless explicitly building an
  // isolated loopback dev/test copy with SAVEDUE_ALLOW_DEV_ORIGIN=1.
  const isLoopback =
    parsed.hostname === "127.0.0.1" ||
    parsed.hostname === "localhost" ||
    parsed.hostname === "[::1]";
  if (
    allowDevOrigin &&
    isLoopback &&
    (parsed.protocol === "http:" || parsed.protocol === "https:")
  ) {
    return parsed.origin;
  }

  throw new Error(
    `Non-canonical VITE_SAVEDUE_ORIGIN "${raw}" is forbidden for SaveDue extension builds. ` +
      `Production builds must target ${CANONICAL_PRODUCTION_ORIGIN} exclusively.`,
  );
}

const extensionRoot = path.dirname(fileURLToPath(import.meta.url));
const targetOrigin = resolveValidatedTargetOrigin();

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
