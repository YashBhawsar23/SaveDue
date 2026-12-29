import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ALLOWED_ASSET_EXTENSIONS = new Set([".js", ".mjs", ".css", ".woff", ".woff2"]);
const ALLOWED_ICON_EXTENSIONS = new Set([".png", ".svg"]);
const NETWORK_FIRST_PATHS = ["/manifest.webmanifest", "/offline.html", "/offline.css"];
const CACHE_PREFIX = "savedue-static-";
const MAX_ALLOWLIST_ENTRIES = 100;
const MAX_SINGLE_ASSET_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_PRECACHE_BYTES = 10 * 1024 * 1024;
const OFFLINE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

const DEFAULT_TEMPLATE_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "sw-template.js",
);

function collectFilesRecursively(rootDir, subdir, allowedExtensions) {
  const target = path.join(rootDir, subdir);
  if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
    return [];
  }
  const results = [];
  const stack = [target];
  while (stack.length > 0) {
    const current = stack.pop();
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!allowedExtensions.has(ext)) continue;
        const rel = path.relative(rootDir, fullPath).split(path.sep).join("/");
        results.push("/" + rel);
      }
    }
  }
  return results;
}

/**
 * Discovers exact public cacheable static asset paths inside a built Vite `dist`
 * directory and computes a deterministic SHA-256 build version hash covering:
 * - all allowlisted static asset paths and byte contents
 * - the service worker template source bytes
 * - cache policy limits, cache prefix, network-first paths, and offline CSP
 *
 * Explicitly excludes `index.html`, `/`, source maps, and unknown files.
 */
export function collectServiceWorkerManifest(distDir, templatePath = DEFAULT_TEMPLATE_PATH) {
  const resolvedDist = path.resolve(distDir);
  if (!fs.existsSync(resolvedDist) || !fs.statSync(resolvedDist).isDirectory()) {
    throw new Error(`Service worker build failed: dist directory not found at "${resolvedDist}".`);
  }

  const resolvedTemplate = path.resolve(templatePath);
  if (!fs.existsSync(resolvedTemplate) || !fs.statSync(resolvedTemplate).isFile()) {
    throw new Error(`Service worker build failed: template not found at "${resolvedTemplate}".`);
  }
  const templateBuffer = fs.readFileSync(resolvedTemplate);

  const paths = new Set();
  for (const rel of NETWORK_FIRST_PATHS) {
    const filePath = path.join(resolvedDist, rel.slice(1));
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      throw new Error(`Service worker build failed: required static file "${rel}" is missing.`);
    }
    paths.add(rel);
  }

  for (const assetPath of collectFilesRecursively(
    resolvedDist,
    "assets",
    ALLOWED_ASSET_EXTENSIONS,
  )) {
    paths.add(assetPath);
  }

  for (const iconPath of collectFilesRecursively(resolvedDist, "icons", ALLOWED_ICON_EXTENSIONS)) {
    paths.add(iconPath);
  }

  const sortedPaths = Array.from(paths).sort();
  const sortedNetworkFirst = [...NETWORK_FIRST_PATHS].sort();
  if (sortedPaths.length > MAX_ALLOWLIST_ENTRIES) {
    throw new Error(
      `Service worker allowlist exceeds limit (${sortedPaths.length} > ${MAX_ALLOWLIST_ENTRIES}).`,
    );
  }

  const policyInputs = {
    cachePrefix: CACHE_PREFIX,
    maxCacheEntries: MAX_ALLOWLIST_ENTRIES,
    maxAssetBytes: MAX_SINGLE_ASSET_BYTES,
    maxTotalCacheBytes: MAX_TOTAL_PRECACHE_BYTES,
    networkFirstPaths: sortedNetworkFirst,
    offlineCsp: OFFLINE_CSP,
  };

  const hash = crypto.createHash("sha256");
  hash.update("policy\0");
  hash.update(JSON.stringify(policyInputs));
  hash.update("\0template\0");
  hash.update(templateBuffer);
  hash.update("\0assets\0");

  let totalBytes = 0;

  for (const relPath of sortedPaths) {
    const fullPath = path.join(resolvedDist, relPath.slice(1));
    const buf = fs.readFileSync(fullPath);
    if (buf.byteLength > MAX_SINGLE_ASSET_BYTES) {
      throw new Error(
        `Service worker asset "${relPath}" exceeds ${MAX_SINGLE_ASSET_BYTES} bytes (${buf.byteLength}).`,
      );
    }
    totalBytes += buf.byteLength;
    hash.update(relPath);
    hash.update("\0");
    hash.update(buf);
    hash.update("\0");
  }

  if (totalBytes > MAX_TOTAL_PRECACHE_BYTES) {
    throw new Error(
      `Service worker total precache size exceeds ${MAX_TOTAL_PRECACHE_BYTES} bytes (${totalBytes}).`,
    );
  }

  const buildVersion = hash.digest("hex").slice(0, 16);
  return {
    buildVersion,
    cachePrefix: CACHE_PREFIX,
    allowedPaths: sortedPaths,
    networkFirstPaths: sortedNetworkFirst,
    maxCacheEntries: MAX_ALLOWLIST_ENTRIES,
    maxAssetBytes: MAX_SINGLE_ASSET_BYTES,
    maxTotalCacheBytes: MAX_TOTAL_PRECACHE_BYTES,
    offlineCsp: OFFLINE_CSP,
    totalBytes,
  };
}

/**
 * Generates and writes `dist/sw.js` from `sw-template.js`.
 */
export function emitServiceWorker(distDir, templatePath = DEFAULT_TEMPLATE_PATH) {
  const manifest = collectServiceWorkerManifest(distDir, templatePath);
  const template = fs.readFileSync(templatePath, "utf8");
  const source = template
    .replace("__SAVEDUE_BUILD_VERSION__", JSON.stringify(manifest.buildVersion))
    .replace("__SAVEDUE_CACHE_PREFIX__", JSON.stringify(manifest.cachePrefix))
    .replace("__SAVEDUE_ALLOWED_PATHS__", JSON.stringify(manifest.allowedPaths, null, 2))
    .replace("__SAVEDUE_NETWORK_FIRST_PATHS__", JSON.stringify(manifest.networkFirstPaths))
    .replace("__SAVEDUE_MAX_CACHE_ENTRIES__", JSON.stringify(manifest.maxCacheEntries))
    .replace("__SAVEDUE_MAX_ASSET_BYTES__", JSON.stringify(manifest.maxAssetBytes))
    .replace("__SAVEDUE_MAX_TOTAL_CACHE_BYTES__", JSON.stringify(manifest.maxTotalCacheBytes))
    .replace("__SAVEDUE_OFFLINE_CSP__", JSON.stringify(manifest.offlineCsp));

  if (source.includes("__SAVEDUE_")) {
    throw new Error("Service worker template substitution left unresolved placeholder tokens.");
  }

  const outPath = path.join(path.resolve(distDir), "sw.js");
  fs.writeFileSync(outPath, source, "utf8");
  return {
    ...manifest,
    outPath,
    swBytes: Buffer.byteLength(source, "utf8"),
  };
}
