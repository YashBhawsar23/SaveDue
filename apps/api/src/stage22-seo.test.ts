import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getRouteSeoMetadata, safeJsonLdStringify } from "@saved-resources/shared/seo";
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

function escAttr(v: string): string {
  return v
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escText(v: string): string {
  return v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function renderFixturePrerenderHtml(routePath: "/" | "/extension", heading: string): string {
  const meta = getRouteSeoMetadata(routePath);
  return [
    "<!doctype html>",
    '<html lang="en-GB">',
    "<head>",
    `<title>${escText(meta.title)}</title>`,
    `<meta name="description" content="${escAttr(meta.description)}" />`,
    '<meta name="robots" content="index, follow" />',
    `<link rel="canonical" href="${escAttr(meta.canonicalUrl!)}" />`,
    `<script type="application/ld+json" data-sd-seo="jsonld">${safeJsonLdStringify(meta.jsonLd!)}</script>`,
    "</head>",
    `<body><div id="root"><h1>${escText(heading)}</h1></div></body>`,
    "</html>",
  ].join("\n");
}

function createTempSeoWebDist(options?: {
  omit?: "home" | "extension";
  corrupt?: "home" | "extension";
}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sr-seo-api-dist-"));
  tempDirs.push(dir);
  fs.cpSync(WEB_PUBLIC_DIR, dir, { recursive: true });
  fs.mkdirSync(path.join(dir, "seo"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "index.html"),
    '<!doctype html><html lang="en-GB"><head><meta name="robots" content="noindex, nofollow" /><title>SaveDue</title></head><body><div id="root"></div></body></html>',
    "utf8",
  );
  if (options?.omit !== "home") {
    fs.writeFileSync(
      path.join(dir, "seo", "home.html"),
      options?.corrupt === "home"
        ? '<!doctype html><html><head><title>Broken</title></head><body><div id="root"></div></body></html>'
        : renderFixturePrerenderHtml("/", "You saved it for a reason. Do you remember why?"),
      "utf8",
    );
  }
  if (options?.omit !== "extension") {
    fs.writeFileSync(
      path.join(dir, "seo", "extension.html"),
      options?.corrupt === "extension"
        ? ""
        : renderFixturePrerenderHtml("/extension", "SaveDue Browser Extension"),
      "utf8",
    );
  }
  return dir;
}

function createCanonicalProdConfig(webDist: string) {
  return loadApiConfig({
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
}

describe("Stage 22 / 22-R — Fastify SEO routes, canonical-host policy, exact routing & fail-closed startup", () => {
  it("allows indexing strictly on Host: savedue.online and blocks legacy Render, unexpected, and spoofed X-Forwarded-Host requests", async () => {
    const webDist = createTempSeoWebDist();
    const app = await buildApp(createCanonicalProdConfig(webDist));
    try {
      // 1. Canonical production host -> indexable (with spoofed X-Forwarded-Host ignored)
      const homeRes = await app.inject({
        method: "GET",
        url: "/",
        headers: {
          host: "savedue.online",
          "x-forwarded-host": "evil.example.invalid",
        },
      });
      expect(homeRes.statusCode).toBe(200);
      expect(homeRes.headers["content-type"]).toBe("text/html; charset=utf-8");
      expect(homeRes.headers["x-robots-tag"]).toBeUndefined();
      expect(homeRes.body).toContain("<h1>You saved it for a reason. Do you remember why?</h1>");
      expect(homeRes.body).toContain('content="index, follow"');
      expect(homeRes.body).toContain('href="https://savedue.online/"');
      expect(homeRes.body).toContain("application/ld+json");
      expect(homeRes.body).not.toContain("evil.example.invalid");

      // Strict CSP preserved
      const csp = String(homeRes.headers["content-security-policy"]);
      expect(csp).toContain("script-src 'self'");
      expect(csp).not.toContain("unsafe-inline");
      expect(csp).not.toContain("unsafe-eval");

      // Canonical /robots.txt & /sitemap.xml (Host: savedue.online)
      const robotsRes = await app.inject({
        method: "GET",
        url: "/robots.txt",
        headers: { host: "savedue.online", "x-forwarded-host": "evil.example.invalid" },
      });
      expect(robotsRes.statusCode).toBe(200);
      expect(robotsRes.headers["content-type"]).toBe("text/plain; charset=utf-8");
      expect(robotsRes.headers["x-robots-tag"]).toBeUndefined();
      expect(robotsRes.body).toContain("Allow: /");
      expect(robotsRes.body).toContain("Sitemap: https://savedue.online/sitemap.xml");
      expect(robotsRes.body).not.toContain("evil.example.invalid");

      const sitemapRes = await app.inject({
        method: "GET",
        url: "/sitemap.xml",
        headers: { host: "savedue.online", "x-forwarded-host": "evil.example.invalid" },
      });
      expect(sitemapRes.statusCode).toBe(200);
      expect(sitemapRes.headers["content-type"]).toBe("application/xml; charset=utf-8");
      expect(sitemapRes.headers["x-robots-tag"]).toBeUndefined();
      expect(sitemapRes.body).toContain("<loc>https://savedue.online/</loc>");
      expect(sitemapRes.body).toContain("<loc>https://savedue.online/extension</loc>");

      // HEAD support for robots.txt and sitemap.xml on canonical host
      const robotsHead = await app.inject({
        method: "HEAD",
        url: "/robots.txt",
        headers: { host: "savedue.online" },
      });
      expect(robotsHead.statusCode).toBe(200);
      expect(robotsHead.body).toBe("");
      expect(Number(robotsHead.headers["content-length"])).toBeGreaterThan(20);

      const sitemapHead = await app.inject({
        method: "HEAD",
        url: "/sitemap.xml",
        headers: { host: "savedue.online" },
      });
      expect(sitemapHead.statusCode).toBe(200);
      expect(sitemapHead.body).toBe("");
      expect(Number(sitemapHead.headers["content-length"])).toBeGreaterThan(50);

      // 2. Legacy Render hostname & spoofed X-Forwarded-Host: savedue.online -> MUST be noindex!
      for (const nonCanonicalHost of [
        "savedue-private-beta.onrender.com",
        "www.savedue.online",
        "evil.example.invalid",
        "savedue.online:8080",
      ]) {
        const legacyHome = await app.inject({
          method: "GET",
          url: "/",
          headers: {
            host: nonCanonicalHost,
            "x-forwarded-host": "savedue.online",
          },
        });
        expect(legacyHome.statusCode, nonCanonicalHost).toBe(200);
        expect(legacyHome.headers["x-robots-tag"], nonCanonicalHost).toBe("noindex, nofollow");
        expect(legacyHome.body, nonCanonicalHost).toContain('content="noindex, nofollow"');
        expect(legacyHome.body, nonCanonicalHost).not.toContain('content="index, follow"');
        expect(legacyHome.body, nonCanonicalHost).toContain('href="https://savedue.online/"');

        const legacyExt = await app.inject({
          method: "GET",
          url: "/extension",
          headers: {
            host: nonCanonicalHost,
            "x-forwarded-host": "savedue.online",
          },
        });
        expect(legacyExt.statusCode, nonCanonicalHost).toBe(200);
        expect(legacyExt.headers["x-robots-tag"], nonCanonicalHost).toBe("noindex, nofollow");
        expect(legacyExt.body, nonCanonicalHost).toContain('content="noindex, nofollow"');

        // robots.txt on non-canonical prod host allows crawling WITHOUT sitemap so noindex is observable.
        const legacyRobots = await app.inject({
          method: "GET",
          url: "/robots.txt",
          headers: { host: nonCanonicalHost, "x-forwarded-host": "savedue.online" },
        });
        expect(legacyRobots.statusCode, nonCanonicalHost).toBe(200);
        expect(legacyRobots.headers["x-robots-tag"], nonCanonicalHost).toBe("noindex, nofollow");
        expect(legacyRobots.body, nonCanonicalHost).toContain("Allow: /");
        expect(legacyRobots.body, nonCanonicalHost).not.toContain("Sitemap:");

        // sitemap.xml is NOT served on non-canonical hosts.
        const legacySitemap = await app.inject({
          method: "GET",
          url: "/sitemap.xml",
          headers: { host: nonCanonicalHost, "x-forwarded-host": "savedue.online" },
        });
        expect(legacySitemap.statusCode, nonCanonicalHost).toBe(404);
        expect(legacySitemap.headers["x-robots-tag"], nonCanonicalHost).toBe("noindex, nofollow");
      }

      // 3. Exact routing, /extension/ redirect preserving query string, and duplicate-slash 404s
      const extRes = await app.inject({
        method: "GET",
        url: "/extension",
        headers: { host: "savedue.online" },
      });
      expect(extRes.statusCode).toBe(200);
      expect(extRes.headers["x-robots-tag"]).toBeUndefined();
      expect(extRes.body).toContain("<h1>SaveDue Browser Extension</h1>");
      expect(extRes.body).toContain('href="https://savedue.online/extension"');

      const extSlashRes = await app.inject({
        method: "GET",
        url: "/extension/?utm_source=docs&ref=guide",
        headers: { host: "savedue.online" },
      });
      expect(extSlashRes.statusCode).toBe(301);
      expect(extSlashRes.headers["location"]).toBe("/extension?utm_source=docs&ref=guide");

      // Duplicate-slash variants MUST return genuine 404 (never homepage HTML!).
      for (const badPath of [
        "/extension//",
        "/extension///",
        "//",
        "//extension",
        "/sign-in/",
        "/app/",
        "/privacy",
        "/terms",
        "/contact",
        "/index.html",
        "/nonexistent-seo-check",
      ]) {
        const res = await app.inject({
          method: "GET",
          url: badPath,
          headers: { host: "savedue.online" },
        });
        expect(res.statusCode, badPath).toBe(404);
        expect(res.headers["content-type"], badPath).toBe("text/html; charset=utf-8");
        expect(res.headers["x-robots-tag"], badPath).toBe("noindex, nofollow");
        expect(res.body, badPath).toContain('content="noindex, nofollow"');
        expect(res.body, badPath).not.toContain("You saved it for a reason");
      }

      // Known auth/private routes stay HTTP 200 + noindex without touching tokens
      for (const route of [
        "/sign-in",
        "/register",
        "/reset-password?token=keep-me-intact",
        "/verify-email?token=verify-me",
        "/capture#url=https%3A%2F%2Fexample.com",
        "/unsubscribe?token=unsub-me",
        "/app",
        "/settings",
      ]) {
        const res = await app.inject({
          method: "GET",
          url: route,
          headers: { host: "savedue.online" },
        });
        expect(res.statusCode, route).toBe(200);
        expect(res.headers["x-robots-tag"], route).toBe("noindex, nofollow");
        expect(res.body, route).toContain('content="noindex, nofollow"');
        expect(res.body, route).not.toContain('rel="canonical"');
      }

      // Social sharing image, favicons, internal /seo guard, API/internal/ops/offline headers
      expect(
        (
          await app.inject({
            method: "GET",
            url: "/og-image.png",
            headers: { host: "savedue.online" },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await app.inject({
            method: "GET",
            url: "/favicon.svg",
            headers: { host: "savedue.online" },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await app.inject({
            method: "GET",
            url: "/favicon.ico",
            headers: { host: "savedue.online" },
          })
        ).statusCode,
      ).toBe(200);

      const seoInternalRes = await app.inject({ method: "GET", url: "/seo/home.html" });
      expect(seoInternalRes.statusCode).toBe(404);
      expect(seoInternalRes.headers["x-robots-tag"]).toBe("noindex, nofollow");

      for (const opsUrl of [
        "/api/does-not-exist",
        "/internal/does-not-exist",
        "/health",
        "/offline.html",
      ]) {
        const res = await app.inject({
          method: "GET",
          url: opsUrl,
          headers: { host: "savedue.online" },
        });
        expect(res.headers["x-robots-tag"], opsUrl).toBe("noindex, nofollow");
      }
    } finally {
      await app.close();
    }
  });

  it("blocks indexing completely in non-canonical APP_PUBLIC_ORIGIN environments", async () => {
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
      const robotsRes = await app.inject({
        method: "GET",
        url: "/robots.txt",
        headers: { host: "savedue.online" },
      });
      expect(robotsRes.statusCode).toBe(200);
      expect(robotsRes.headers["x-robots-tag"]).toBe("noindex, nofollow");
      expect(robotsRes.body).toContain("Disallow: /");
      expect(robotsRes.body).not.toContain("Sitemap:");

      const sitemapRes = await app.inject({
        method: "GET",
        url: "/sitemap.xml",
        headers: { host: "savedue.online" },
      });
      expect(sitemapRes.statusCode).toBe(404);
      expect(sitemapRes.headers["x-robots-tag"]).toBe("noindex, nofollow");
    } finally {
      await app.close();
    }
  });

  it("fails closed on startup when mandatory prerendered SEO HTML artifacts are missing or malformed in canonical production mode", async () => {
    const missingHomeDist = createTempSeoWebDist({ omit: "home" });
    await expect(buildApp(createCanonicalProdConfig(missingHomeDist))).rejects.toThrow(
      /missing mandatory prerendered artifact "seo\/home\.html"/i,
    );

    const missingExtDist = createTempSeoWebDist({ omit: "extension" });
    await expect(buildApp(createCanonicalProdConfig(missingExtDist))).rejects.toThrow(
      /missing mandatory prerendered artifact "seo\/extension\.html"/i,
    );

    const corruptHomeDist = createTempSeoWebDist({ corrupt: "home" });
    await expect(buildApp(createCanonicalProdConfig(corruptHomeDist))).rejects.toThrow(
      /malformed prerendered artifact "seo\/home\.html"/i,
    );

    const emptyExtDist = createTempSeoWebDist({ corrupt: "extension" });
    await expect(buildApp(createCanonicalProdConfig(emptyExtDist))).rejects.toThrow(
      /malformed prerendered artifact "seo\/extension\.html"/i,
    );
  });
});
