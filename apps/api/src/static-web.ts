import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

const API_OR_OPS_PREFIXES = [
  "/api/",
  "/api",
  "/internal/",
  "/internal",
  "/health",
  "/ready",
  "/docs",
  "/docs/",
  "/openapi.json",
];

/**
 * Resolves the compiled `apps/web/dist` directory reliably regardless of
 * `process.cwd()` or operating system.
 */
export function resolveDefaultWebDistDir(): string {
  const thisDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(thisDir, "../../web/dist");
}

function isApiOrOpsPath(pathname: string): boolean {
  if (pathname === "/api" || pathname.startsWith("/api/")) return true;
  if (pathname === "/internal" || pathname.startsWith("/internal/")) return true;
  if (pathname === "/health" || pathname === "/ready" || pathname === "/openapi.json") return true;
  if (pathname === "/docs" || pathname.startsWith("/docs/")) return true;
  return API_OR_OPS_PREFIXES.includes(pathname);
}

function hasUnsafePathSequence(rawPath: string): boolean {
  if (rawPath.includes("\0") || rawPath.includes("\\")) return true;
  if (/%2f|%5c|%2e|%00/i.test(rawPath)) return true;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return true;
  }
  if (decoded.includes("\0") || decoded.includes("\\")) return true;
  const segments = decoded.split("/");
  return segments.some((seg) => seg === "." || seg === "..");
}

/**
 * Validates that a candidate resolved file strictly resides inside `realRoot`
 * (preventing path traversal and symlink escapes).
 */
export function resolveSafeStaticFile(realRoot: string, pathname: string): string | null {
  if (!pathname.startsWith("/") || hasUnsafePathSequence(pathname)) {
    return null;
  }
  const relative = pathname.slice(1);
  if (!relative) return null;
  const candidate = path.resolve(realRoot, relative);
  if (candidate === realRoot || !candidate.startsWith(realRoot + path.sep)) {
    return null;
  }
  try {
    const stat = fs.lstatSync(candidate);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    const realCandidate = fs.realpathSync(candidate);
    if (!realCandidate.startsWith(realRoot + path.sep)) {
      return null;
    }
    return realCandidate;
  } catch {
    return null;
  }
}

function looksLikeAssetPath(pathname: string): boolean {
  if (pathname.startsWith("/assets/")) return true;
  const base = path.posix.basename(pathname);
  return base.includes(".") && !base.startsWith(".");
}

export interface RegisterStaticWebOptions {
  webDistDir: string;
}

/**
 * Registers zero-dependency single-origin static serving and SPA fallback for
 * compiled `apps/web/dist` assets.
 *
 * Security invariants:
 * - Fails startup immediately if `webDistDir` or `index.html` is missing.
 * - Serves ONLY regular files strictly contained within `realpath(webDistDir)`.
 * - Blocks directory listings, traversal, dot segments, encoded separators, and symlinks.
 * - Never serves `index.html` for unknown `/api/*` routes (returns JSON 404).
 * - Never serves `index.html` for missing static assets or `.map` files (returns 404).
 * - Unsupported HTTP methods on non-API routes receive JSON 405/404, never `index.html`.
 * - Content-hashed `/assets/*` files are cached immutable; `index.html` uses `no-cache`.
 */
export function registerStaticWeb(app: FastifyInstance, options: RegisterStaticWebOptions): void {
  const resolved = path.resolve(options.webDistDir);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error(
      `Invalid static web configuration: compiled frontend directory not found at "${resolved}". Run "npm run build" first.`,
    );
  }
  const realRoot = fs.realpathSync(resolved);
  const indexHtmlPath = path.join(realRoot, "index.html");
  if (!fs.existsSync(indexHtmlPath) || !fs.statSync(indexHtmlPath).isFile()) {
    throw new Error(
      `Invalid static web configuration: missing "index.html" inside "${realRoot}". Run "npm run build" first.`,
    );
  }
  const indexHtmlBuffer = fs.readFileSync(indexHtmlPath);

  const sendJsonNotFound = (request: FastifyRequest, reply: FastifyReply) =>
    reply.status(404).send({
      error: { code: "NOT_FOUND", message: "Route not found" },
      requestId: request.id,
    });

  app.setNotFoundHandler((request, reply) => {
    const rawUrl = request.raw.url ?? request.url;
    const qIdx = rawUrl.indexOf("?");
    const hIdx = rawUrl.indexOf("#");
    let endIdx = rawUrl.length;
    if (qIdx >= 0 && qIdx < endIdx) endIdx = qIdx;
    if (hIdx >= 0 && hIdx < endIdx) endIdx = hIdx;
    const pathname = rawUrl.slice(0, endIdx) || "/";

    // Unknown API / operational routes ALWAYS return JSON 404 with no-store, never HTML.
    if (isApiOrOpsPath(pathname)) {
      reply.header("cache-control", "no-store");
      return sendJsonNotFound(request, reply);
    }

    // Reject unsafe paths immediately.
    if (hasUnsafePathSequence(pathname)) {
      return sendJsonNotFound(request, reply);
    }

    // Only GET and HEAD may receive static assets or SPA fallback.
    if (request.method !== "GET" && request.method !== "HEAD") {
      return reply.status(405).send({
        error: { code: "METHOD_NOT_ALLOWED", message: "Method not allowed" },
        requestId: request.id,
      });
    }

    // Try exact static file match inside `apps/web/dist`.
    if (pathname !== "/" && pathname !== "/index.html") {
      const filePath = resolveSafeStaticFile(realRoot, pathname);
      if (filePath) {
        const ext = path.extname(filePath).toLowerCase();
        const contentType = MIME_TYPES[ext];
        if (!contentType) {
          return sendJsonNotFound(request, reply);
        }
        const isImmutableAsset = pathname.startsWith("/assets/");
        const isServiceWorker = pathname === "/sw.js";
        const isRevalidatedPwaFile =
          isServiceWorker ||
          pathname === "/manifest.webmanifest" ||
          pathname === "/offline.html" ||
          pathname === "/offline.css";
        reply.header("content-type", contentType);
        reply.header(
          "cache-control",
          isImmutableAsset && !isRevalidatedPwaFile
            ? "public, max-age=31536000, immutable"
            : "no-cache",
        );
        if (isServiceWorker) {
          reply.header("service-worker-allowed", "/");
        }
        if (request.method === "HEAD") {
          const stat = fs.statSync(filePath);
          reply.header("content-length", String(stat.size));
          return reply.status(200).send();
        }
        return reply.status(200).send(fs.readFileSync(filePath));
      }

      // Missing static asset (e.g. `/assets/missing.js`, `/favicon.ico`, `*.map`) MUST return 404.
      if (looksLikeAssetPath(pathname)) {
        return sendJsonNotFound(request, reply);
      }
    }

    // SPA navigation fallback (`GET`/`HEAD` extensionless non-API routes).
    reply.header("content-type", "text/html; charset=utf-8");
    reply.header("cache-control", "no-cache");
    if (request.method === "HEAD") {
      reply.header("content-length", String(indexHtmlBuffer.byteLength));
      return reply.status(200).send();
    }
    return reply.status(200).send(indexHtmlBuffer);
  });
}
