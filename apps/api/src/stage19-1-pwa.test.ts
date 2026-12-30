import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { emitServiceWorker } from "../../web/pwa/build-sw.mjs";
import { buildApp } from "./app.js";
import { loadApiConfig } from "./config.js";

const WEB_PUBLIC_DIR = path.resolve(import.meta.dirname, "../../web/public");
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function createTempPwaWebDist(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sr-pwa-api-dist-"));
  tempDirs.push(dir);
  fs.cpSync(WEB_PUBLIC_DIR, dir, { recursive: true });
  fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "index.html"),
    "<!doctype html><html><body><div id='root'>SPA_OK</div></body></html>",
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "assets", "index-ci-test123.js"),
    "console.log('savedue-pwa-ci-test');",
    "utf8",
  );
  emitServiceWorker(dir);
  return dir;
}

describe("Stage 19.1 — Fastify production PWA static serving and CSP", () => {
  it("serves manifest, service worker, offline page, icons, and hashed assets with exact MIME, caching, scope, and strict CSP", async () => {
    const webDist = createTempPwaWebDist();
    const cfg = loadApiConfig({
      NODE_ENV: "test",
      SERVE_STATIC_WEB: "true",
      WEB_DIST_DIR: webDist,
      API_DOCS_ENABLED: "false",
    });
    const app = await buildApp(cfg);
    try {
      // Manifest
      const manifestRes = await app.inject({ method: "GET", url: "/manifest.webmanifest" });
      expect(manifestRes.statusCode).toBe(200);
      expect(manifestRes.headers["content-type"]).toBe("application/manifest+json; charset=utf-8");
      expect(manifestRes.headers["cache-control"]).toBe("no-cache");
      const manifest = JSON.parse(manifestRes.body) as {
        id: string;
        name: string;
        icons: Array<{ src: string }>;
        shortcuts: Array<{ url: string; icons?: Array<{ src: string }> }>;
      };
      expect(manifest.id).toBe("/");
      expect(manifest.name).toBe("SaveDue");

      // Service worker
      const swRes = await app.inject({ method: "GET", url: "/sw.js" });
      expect(swRes.statusCode).toBe(200);
      expect(swRes.headers["content-type"]).toBe("text/javascript; charset=utf-8");
      expect(swRes.headers["cache-control"]).toBe("no-cache");
      expect(swRes.headers["service-worker-allowed"]).toBe("/");
      expect(swRes.body).not.toContain("__SAVEDUE_");
      const swCodeOnly = swRes.body.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      expect(swCodeOnly).not.toContain("clients.claim");
      // skipWaiting must appear exactly once, strictly inside the explicit activation protocol handler.
      expect(swCodeOnly.match(/skipWaiting\(/g) ?? []).toHaveLength(1);
      expect(swCodeOnly).toContain("SAVEDUE_ACTIVATE_UPDATE");
      expect(swCodeOnly).toContain("SAVEDUE_UPDATE_SAFETY_PROBE");

      // Offline page + external stylesheet (zero inline script/style under strict CSP)
      const offlineHtmlRes = await app.inject({ method: "GET", url: "/offline.html" });
      expect(offlineHtmlRes.statusCode).toBe(200);
      expect(offlineHtmlRes.headers["content-type"]).toBe("text/html; charset=utf-8");
      expect(offlineHtmlRes.headers["cache-control"]).toBe("no-cache");
      expect(offlineHtmlRes.body).not.toMatch(/<script\b|<style\b/i);
      const csp = String(offlineHtmlRes.headers["content-security-policy"]);
      expect(csp).toContain("worker-src 'self'");
      expect(csp).toContain("manifest-src 'self'");
      expect(csp).not.toContain("unsafe-inline");
      expect(csp).not.toContain("unsafe-eval");
      expect(csp).not.toContain("*");

      const offlineCssRes = await app.inject({ method: "GET", url: "/offline.css" });
      expect(offlineCssRes.statusCode).toBe(200);
      expect(offlineCssRes.headers["content-type"]).toBe("text/css; charset=utf-8");
      expect(offlineCssRes.headers["cache-control"]).toBe("no-cache");

      // Every icon referenced by manifest + apple touch icon
      const iconPaths = new Set<string>(["/icons/apple-touch-icon.png"]);
      for (const icon of manifest.icons) iconPaths.add(icon.src);
      for (const sc of manifest.shortcuts) {
        for (const icon of sc.icons ?? []) iconPaths.add(icon.src);
      }
      for (const iconPath of iconPaths) {
        const iconRes = await app.inject({ method: "GET", url: iconPath });
        expect(iconRes.statusCode, iconPath).toBe(200);
        expect(iconRes.headers["content-type"], iconPath).toBe("image/png");
        expect(iconRes.rawPayload.byteLength, iconPath).toBeGreaterThan(500);
      }

      // Hashed asset stays immutable
      const jsFile = fs.readdirSync(path.join(webDist, "assets")).find((f) => f.endsWith(".js"));
      expect(jsFile).toBeDefined();
      const assetRes = await app.inject({ method: "GET", url: `/assets/${jsFile}` });
      expect(assetRes.statusCode).toBe(200);
      expect(assetRes.headers["cache-control"]).toBe("public, max-age=31536000, immutable");

      // API / operational routes remain strictly JSON/no-store and never return offline/SPA HTML
      const missingApi = await app.inject({ method: "GET", url: "/api/missing-pwa-check" });
      expect(missingApi.statusCode).toBe(404);
      expect(missingApi.headers["content-type"]).toContain("application/json");
      expect(missingApi.headers["cache-control"]).toBe("no-store");

      const postSw = await app.inject({ method: "POST", url: "/sw.js" });
      expect(postSw.statusCode).toBe(405);

      const missingIcon = await app.inject({ method: "GET", url: "/icons/nonexistent.png" });
      expect(missingIcon.statusCode).toBe(404);
      expect(missingIcon.headers["content-type"]).toContain("application/json");
    } finally {
      await app.close();
    }
  });
});
