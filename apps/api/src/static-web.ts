import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildRobotsTxt,
  buildSitemapXml,
  classifyRouteForSeo,
  getIndexableRouteConfig,
  isProductionCanonicalEnvironment,
} from "@saved-resources/shared/seo";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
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
  /** Configured server environment (`NODE_ENV`) for robots indexing policy. */
  nodeEnv?: string;
  /** Configured trusted public origin (`APP_PUBLIC_ORIGIN`) — never derived from Host header. */
  appPublicOrigin?: string;
}

/**
 * Registers zero-dependency single-origin static serving, SEO endpoints
 * (`/robots.txt`, `/sitemap.xml`), prerendered public HTML delivery, and SPA
 * fallback for compiled `apps/web/dist` assets.
 *
 * Security invariants:
 * - Fails startup immediately if `webDistDir` or `index.html` is missing.
 * - Serves ONLY regular files strictly contained within `realpath(webDistDir)`.
 * - Blocks directory listings, traversal, dot segments, encoded separators, symlinks,
 *   and direct access to internal `/seo/*` template files.
 * - Never serves `index.html` for unknown `/api/*` routes (returns JSON 404).
 * - Never serves `index.html` for missing static assets or `.map` files (returns 404).
 * - Returns genuine HTTP 404 + `X-Robots-Tag: noindex, nofollow` for unknown/removed
 *   routes (preventing soft-404 indexing while still rendering the SPA Not Found UI).
 * - Never derives canonical URLs, sitemap URLs, or robots directives from Host headers.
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

  // Load build-time prerendered HTML for approved indexable public pages if present.
  const prerenderedHtml = new Map<string, Buffer>();
  for (const routePath of ["/", "/extension"] as const) {
    const cfg = getIndexableRouteConfig(routePath);
    if (!cfg) continue;
    const candidate = resolveSafeStaticFile(realRoot, `/${cfg.prerenderFile}`);
    if (candidate) {
      prerenderedHtml.set(routePath, fs.readFileSync(candidate));
    }
  }

  const allowIndexing = isProductionCanonicalEnvironment(options.nodeEnv, options.appPublicOrigin);
  const robotsTxtBuffer = Buffer.from(buildRobotsTxt({ allowIndexing }), "utf8");
  const sitemapXmlBuffer = Buffer.from(buildSitemapXml(), "utf8");

  const sendJsonNotFound = (request: FastifyRequest, reply: FastifyReply) => {
    reply.header("x-robots-tag", "noindex, nofollow");
    return reply.status(404).send({
      error: { code: "NOT_FOUND", message: "Route not found" },
      requestId: request.id,
    });
  };

  const sendHtmlBuffer = (
    request: FastifyRequest,
    reply: FastifyReply,
    statusCode: number,
    buffer: Buffer,
    noindex: boolean,
  ) => {
    reply.header("content-type", "text/html; charset=utf-8");
    reply.header("cache-control", "no-cache");
    if (noindex) {
      reply.header("x-robots-tag", "noindex, nofollow");
    }
    if (request.method === "HEAD") {
      reply.header("content-length", String(buffer.byteLength));
      return reply.status(statusCode).send();
    }
    return reply.status(statusCode).send(buffer);
  };

  app.setNotFoundHandler((request, reply) => {
    const rawUrl = request.raw.url ?? request.url;
    const qIdx = rawUrl.indexOf("?");
    const hIdx = rawUrl.indexOf("#");
    let endIdx = rawUrl.length;
    if (qIdx >= 0 && qIdx < endIdx) endIdx = qIdx;
    if (hIdx >= 0 && hIdx < endIdx) endIdx = hIdx;
    const pathname = rawUrl.slice(0, endIdx) || "/";

    // Unknown API / operational routes ALWAYS return JSON 404 with no-store & noindex.
    if (isApiOrOpsPath(pathname)) {
      reply.header("cache-control", "no-store");
      return sendJsonNotFound(request, reply);
    }

    // Reject unsafe paths immediately.
    if (hasUnsafePathSequence(pathname)) {
      return sendJsonNotFound(request, reply);
    }

    // Do not expose internal prerender template directory directly.
    if (pathname === "/seo" || pathname.startsWith("/seo/")) {
      return sendJsonNotFound(request, reply);
    }

    // Only GET and HEAD may receive static assets, SEO files, or SPA fallback.
    if (request.method !== "GET" && request.method !== "HEAD") {
      reply.header("x-robots-tag", "noindex, nofollow");
      return reply.status(405).send({
        error: { code: "METHOD_NOT_ALLOWED", message: "Method not allowed" },
        requestId: request.id,
      });
    }

    // Environment-aware robots.txt (never derived from untrusted Host headers).
    if (pathname === "/robots.txt") {
      reply.header("content-type", "text/plain; charset=utf-8");
      reply.header("cache-control", allowIndexing ? "public, max-age=3600" : "no-cache");
      if (request.method === "HEAD") {
        reply.header("content-length", String(robotsTxtBuffer.byteLength));
        return reply.status(200).send();
      }
      return reply.status(200).send(robotsTxtBuffer);
    }

    // Standards-compliant XML sitemap listing canonical indexable public URLs only.
    if (pathname === "/sitemap.xml") {
      reply.header("content-type", "application/xml; charset=utf-8");
      reply.header("cache-control", allowIndexing ? "public, max-age=3600" : "no-cache");
      if (!allowIndexing) {
        reply.header("x-robots-tag", "noindex, nofollow");
      }
      if (request.method === "HEAD") {
        reply.header("content-length", String(sitemapXmlBuffer.byteLength));
        return reply.status(200).send();
      }
      return reply.status(200).send(sitemapXmlBuffer);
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
        const isOfflineFallback = pathname === "/offline.html";
        const isRevalidatedPwaFile =
          isServiceWorker ||
          isOfflineFallback ||
          pathname === "/manifest.webmanifest" ||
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
        if (isOfflineFallback || !allowIndexing) {
          reply.header("x-robots-tag", "noindex, nofollow");
        }
        if (request.method === "HEAD") {
          const stat = fs.statSync(filePath);
          reply.header("content-length", String(stat.size));
          return reply.status(200).send();
        }
        return reply.status(200).send(fs.readFileSync(filePath));
      }

      // Missing static asset (e.g. `/assets/missing.js`, `/missing.png`, `*.map`) MUST return 404.
      if (looksLikeAssetPath(pathname)) {
        return sendJsonNotFound(request, reply);
      }
    }

    // Consolidate trailing slash on indexable sub-pages (e.g. `/extension/` -> `/extension`).
    if (pathname === "/extension/") {
      return reply.status(301).header("location", "/extension").send();
    }

    // Route-aware SEO delivery.
    const classification = classifyRouteForSeo(pathname);
    if (classification === "indexable") {
      const normalized = pathname === "/extension" ? "/extension" : "/";
      const html = prerenderedHtml.get(normalized) ?? indexHtmlBuffer;
      return sendHtmlBuffer(request, reply, 200, html, !allowIndexing);
    }

    if (classification === "noindex_known") {
      return sendHtmlBuffer(request, reply, 200, indexHtmlBuffer, true);
    }

    // Unknown or previously removed routes return genuine HTTP 404 with noindex
    // while still serving the SPA shell so humans see the Not Found view.
    return sendHtmlBuffer(request, reply, 404, indexHtmlBuffer, true);
  });
}
