import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { loadApiConfig } from "./config.js";

const WEB_PUBLIC_DIR = path.resolve(import.meta.dirname, "../../web/public");
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function createTempSeoWebDist(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sr-seo-api-dist-"));
  tempDirs.push(dir);
  fs.cpSync(WEB_PUBLIC_DIR, dir, { recursive: true });
  fs.mkdirSync(path.join(dir, "seo"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "index.html"),
    '<!doctype html><html lang="en-GB"><head><meta name="robots" content="noindex, nofollow" /><title>SaveDue</title></head><body><div id="root"></div></body></html>',
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "seo", "home.html"),
    '<!doctype html><html lang="en-GB"><head><title>SaveDue – Bookmark Manager with Notes &amp; Reminders</title><meta name="robots" content="index, follow" /><link rel="canonical" href="https://savedue.online/" /><script type="application/ld+json" data-sd-seo="jsonld">{"@context":"https://schema.org","@type":"WebSite"}</script></head><body><div id="root"><h1>You saved it for a reason. Do you remember why?</h1></div></body></html>',
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "seo", "extension.html"),
    '<!doctype html><html lang="en-GB"><head><title>SaveDue Browser Extension</title><meta name="robots" content="index, follow" /><link rel="canonical" href="https://savedue.online/extension" /><script type="application/ld+json" data-sd-seo="jsonld">{"@context":"https://schema.org","@type":"SoftwareApplication"}</script></head><body><div id="root"><h1>Save links from your browser</h1></div></body></html>',
    "utf8",
  );
  return dir;
}

describe("Stage 22 — Fastify SEO routes, prerendered delivery, and HTTP status integrity", () => {
  it("serves prerendered public HTML, robots.txt, sitemap.xml, redirects, social assets, and real 404s in production canonical mode", async () => {
    const webDist = createTempSeoWebDist();
    const cfg = loadApiConfig({
      NODE_ENV: "production",
      APP_PUBLIC_ORIGIN: "https://savedue.online",
      API_PUBLIC_ORIGIN: "https://savedue.online",
      BETTER_AUTH_SECRET: "stage22-test-secret-0123456789abcdefghijklmnopqrstuvwxyz",
      EMAIL_TRANSPORT: "brevo",
      BREVO_API_KEY: "synthetic-stage22-test-key-not-real-0123456789",
      EMAIL_FROM_ADDRESS: "noreply@savedue.example.invalid",
      WORKER_DISPATCH_ENABLED: "false",
      SERVE_STATIC_WEB: "true",
      WEB_DIST_DIR: webDist,
      API_DOCS_ENABLED: "false",
    });
    const app = await buildApp(cfg);
    try {
      // Indexable prerendered homepage
      const homeRes = await app.inject({
        method: "GET",
        url: "/",
        headers: { host: "evil.example.invalid" },
      });
      expect(homeRes.statusCode).toBe(200);
      expect(homeRes.headers["content-type"]).toBe("text/html; charset=utf-8");
      expect(homeRes.headers["x-robots-tag"]).toBeUndefined();
      expect(homeRes.body).toContain("<h1>You saved it for a reason. Do you remember why?</h1>");
      expect(homeRes.body).toContain('href="https://savedue.online/"');
      expect(homeRes.body).toContain("application/ld+json");
      expect(homeRes.body).not.toContain("evil.example.invalid");

      // Strict CSP preserved (no unsafe-inline / unsafe-eval)
      const csp = String(homeRes.headers["content-security-policy"]);
      expect(csp).toContain("script-src 'self'");
      expect(csp).not.toContain("unsafe-inline");
      expect(csp).not.toContain("unsafe-eval");

      // Indexable prerendered extension page + trailing slash 301
      const extSlashRes = await app.inject({ method: "GET", url: "/extension/" });
      expect(extSlashRes.statusCode).toBe(301);
      expect(extSlashRes.headers["location"]).toBe("/extension");

      const extRes = await app.inject({ method: "GET", url: "/extension" });
      expect(extRes.statusCode).toBe(200);
      expect(extRes.headers["x-robots-tag"]).toBeUndefined();
      expect(extRes.body).toContain("<h1>Save links from your browser</h1>");
      expect(extRes.body).toContain('href="https://savedue.online/extension"');

      // robots.txt & sitemap.xml immune to Host header spoofing
      const robotsRes = await app.inject({
        method: "GET",
        url: "/robots.txt",
        headers: { host: "evil.example.invalid" },
      });
      expect(robotsRes.statusCode).toBe(200);
      expect(robotsRes.headers["content-type"]).toBe("text/plain; charset=utf-8");
      expect(robotsRes.body).toContain("Allow: /");
      expect(robotsRes.body).toContain("Sitemap: https://savedue.online/sitemap.xml");
      expect(robotsRes.body).not.toContain("evil.example.invalid");

      const sitemapRes = await app.inject({
        method: "GET",
        url: "/sitemap.xml",
        headers: { host: "evil.example.invalid" },
      });
      expect(sitemapRes.statusCode).toBe(200);
      expect(sitemapRes.headers["content-type"]).toBe("application/xml; charset=utf-8");
      expect(sitemapRes.headers["x-robots-tag"]).toBeUndefined();
      expect(sitemapRes.body).toContain("<loc>https://savedue.online/</loc>");
      expect(sitemapRes.body).toContain("<loc>https://savedue.online/extension</loc>");
      expect(sitemapRes.body).not.toContain("evil.example.invalid");

      // HEAD support for robots.txt and sitemap.xml
      const robotsHead = await app.inject({ method: "HEAD", url: "/robots.txt" });
      expect(robotsHead.statusCode).toBe(200);
      expect(robotsHead.body).toBe("");
      expect(Number(robotsHead.headers["content-length"])).toBeGreaterThan(20);

      const sitemapHead = await app.inject({ method: "HEAD", url: "/sitemap.xml" });
      expect(sitemapHead.statusCode).toBe(200);
      expect(sitemapHead.body).toBe("");
      expect(Number(sitemapHead.headers["content-length"])).toBeGreaterThan(50);

      // Social sharing image & crawlable favicons
      const ogRes = await app.inject({ method: "GET", url: "/og-image.png" });
      expect(ogRes.statusCode).toBe(200);
      expect(ogRes.headers["content-type"]).toBe("image/png");
      expect(ogRes.rawPayload.byteLength).toBeGreaterThan(5_000);

      const favSvgRes = await app.inject({ method: "GET", url: "/favicon.svg" });
      expect(favSvgRes.statusCode).toBe(200);
      expect(favSvgRes.headers["content-type"]).toBe("image/svg+xml");

      const favIcoRes = await app.inject({ method: "GET", url: "/favicon.ico" });
      expect(favIcoRes.statusCode).toBe(200);
      expect(favIcoRes.headers["content-type"]).toBe("image/x-icon");

      // Internal prerender templates blocked directly
      const seoInternalRes = await app.inject({ method: "GET", url: "/seo/home.html" });
      expect(seoInternalRes.statusCode).toBe(404);
      expect(seoInternalRes.headers["x-robots-tag"]).toBe("noindex, nofollow");

      // Known non-indexable SPA routes: HTTP 200 with noindex header & noindex HTML fallback
      for (const route of [
        "/sign-in",
        "/register",
        "/app",
        "/settings",
        "/capture",
        "/unsubscribe",
      ]) {
        const res = await app.inject({ method: "GET", url: route });
        expect(res.statusCode, route).toBe(200);
        expect(res.headers["x-robots-tag"], route).toBe("noindex, nofollow");
        expect(res.body, route).toContain('content="noindex, nofollow"');
        expect(res.body, route).not.toContain('rel="canonical"');
      }

      // Unknown & removed routes return genuine HTTP 404 (no soft-404s) + noindex
      for (const missingRoute of ["/privacy", "/terms", "/contact", "/nonexistent-seo-check"]) {
        const res = await app.inject({ method: "GET", url: missingRoute });
        expect(res.statusCode, missingRoute).toBe(404);
        expect(res.headers["content-type"], missingRoute).toBe("text/html; charset=utf-8");
        expect(res.headers["x-robots-tag"], missingRoute).toBe("noindex, nofollow");
        expect(res.body, missingRoute).toContain('content="noindex, nofollow"');
      }

      // API, internal, health, ready, and offline.html all return X-Robots-Tag: noindex, nofollow
      const apiRes = await app.inject({ method: "GET", url: "/api/does-not-exist" });
      expect(apiRes.statusCode).toBe(404);
      expect(apiRes.headers["x-robots-tag"]).toBe("noindex, nofollow");

      const internalRes = await app.inject({ method: "GET", url: "/internal/does-not-exist" });
      expect(internalRes.statusCode).toBe(404);
      expect(internalRes.headers["x-robots-tag"]).toBe("noindex, nofollow");

      const healthRes = await app.inject({ method: "GET", url: "/health" });
      expect(healthRes.statusCode).toBe(200);
      expect(healthRes.headers["x-robots-tag"]).toBe("noindex, nofollow");

      const offlineRes = await app.inject({ method: "GET", url: "/offline.html" });
      expect(offlineRes.statusCode).toBe(200);
      expect(offlineRes.headers["x-robots-tag"]).toBe("noindex, nofollow");
    } finally {
      await app.close();
    }
  });

  it("blocks indexing via robots.txt and X-Robots-Tag on non-canonical origins (e.g. Render preview subdomain)", async () => {
    const webDist = createTempSeoWebDist();
    const cfg = loadApiConfig({
      NODE_ENV: "production",
      APP_PUBLIC_ORIGIN: "https://savedue-private-beta.onrender.com",
      API_PUBLIC_ORIGIN: "https://savedue-private-beta.onrender.com",
      BETTER_AUTH_SECRET: "stage22-test-secret-0123456789abcdefghijklmnopqrstuvwxyz",
      EMAIL_TRANSPORT: "brevo",
      BREVO_API_KEY: "synthetic-stage22-test-key-not-real-0123456789",
      EMAIL_FROM_ADDRESS: "noreply@savedue.example.invalid",
      WORKER_DISPATCH_ENABLED: "false",
      SERVE_STATIC_WEB: "true",
      WEB_DIST_DIR: webDist,
      API_DOCS_ENABLED: "false",
    });
    const app = await buildApp(cfg);
    try {
      const robotsRes = await app.inject({ method: "GET", url: "/robots.txt" });
      expect(robotsRes.statusCode).toBe(200);
      expect(robotsRes.body).toContain("Disallow: /");
      expect(robotsRes.body).not.toContain("Allow: /");
      expect(robotsRes.body).not.toContain("Sitemap:");

      const homeRes = await app.inject({ method: "GET", url: "/" });
      expect(homeRes.statusCode).toBe(200);
      expect(homeRes.headers["x-robots-tag"]).toBe("noindex, nofollow");

      const sitemapRes = await app.inject({ method: "GET", url: "/sitemap.xml" });
      expect(sitemapRes.statusCode).toBe(200);
      expect(sitemapRes.headers["x-robots-tag"]).toBe("noindex, nofollow");
    } finally {
      await app.close();
    }
  });
});
