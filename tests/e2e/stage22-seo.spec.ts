import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { buildApp } from "../../apps/api/dist/app.js";
import { loadApiConfig } from "../../apps/api/dist/config.js";

const WEB_DIST_DIR = path.resolve("apps/web/dist");
const SCREENSHOTS_DIR = path.resolve("docs/stages/stage-22-seo/screenshots");

const VIEWPORTS = [
  { name: "320", width: 320, height: 740 },
  { name: "390", width: 390, height: 844 },
  { name: "480", width: 480, height: 800 },
  { name: "768", width: 768, height: 1024 },
  { name: "1024", width: 1024, height: 768 },
  { name: "1440", width: 1440, height: 900 },
] as const;

let serverPort = 0;
let serverUrl = "";
let closeServer: (() => Promise<void>) | undefined;

function httpGetWithHost(
  reqPath: string,
  hostHeader: string,
  extraHeaders: Record<string, string> = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port: serverPort,
        path: reqPath,
        method: "GET",
        headers: { Host: hostHeader, ...extraHeaders },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

test.describe("Stage 22 / 22-R — Prerendered SEO, canonical-host gate, CSP, accessibility & visual checks", () => {
  test.beforeAll(async () => {
    fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
    const cfg = loadApiConfig({
      NODE_ENV: "production",
      APP_PUBLIC_ORIGIN: "https://savedue.online",
      API_PUBLIC_ORIGIN: "https://savedue.online",
      BETTER_AUTH_SECRET: "stage22-e2e-secret-0123456789abcdefghijklmnopqrstuvwxyz",
      EMAIL_TRANSPORT: "brevo",
      BREVO_API_KEY: "synthetic-stage22-e2e-key-not-real-0123456789",
      EMAIL_FROM_ADDRESS: "noreply@savedue.example.invalid",
      WORKER_DISPATCH_ENABLED: "false",
      SERVE_STATIC_WEB: "true",
      WEB_DIST_DIR,
      API_DOCS_ENABLED: "false",
    });
    const app = await buildApp(cfg);
    await app.listen({ host: "127.0.0.1", port: 0 });
    const addr = app.server.address();
    if (!addr || typeof addr === "string") {
      await app.close();
      throw new Error("Expected ephemeral TCP port address from Fastify server.");
    }
    serverPort = addr.port;
    serverUrl = `http://127.0.0.1:${serverPort}`;
    closeServer = () => app.close();
  });

  test.afterAll(async () => {
    if (closeServer) {
      await closeServer();
    }
  });

  test("serves canonical indexable HTML strictly for Host: savedue.online and noindex on non-canonical hosts", async () => {
    // Canonical production host checks over raw HTTP socket
    const canonicalHome = await httpGetWithHost("/", "savedue.online");
    expect(canonicalHome.status).toBe(200);
    expect(canonicalHome.headers["x-robots-tag"]).toBeUndefined();
    expect(canonicalHome.body).toContain('content="index, follow"');
    expect(canonicalHome.body).toContain('href="https://savedue.online/"');
    expect(canonicalHome.body).toContain("SaveDue – Bookmark Manager with Notes &amp; Reminders");

    const canonicalExt = await httpGetWithHost("/extension", "savedue.online");
    expect(canonicalExt.status).toBe(200);
    expect(canonicalExt.headers["x-robots-tag"]).toBeUndefined();
    expect(canonicalExt.body).toContain('href="https://savedue.online/extension"');

    const canonicalRobots = await httpGetWithHost("/robots.txt", "savedue.online");
    expect(canonicalRobots.status).toBe(200);
    expect(canonicalRobots.body).toContain("Sitemap: https://savedue.online/sitemap.xml");

    const canonicalSitemap = await httpGetWithHost("/sitemap.xml", "savedue.online");
    expect(canonicalSitemap.status).toBe(200);
    expect(canonicalSitemap.headers["content-type"]).toBe("application/xml; charset=utf-8");
    expect(canonicalSitemap.body).toContain("<loc>https://savedue.online/</loc>");
    expect(canonicalSitemap.body).toContain("<loc>https://savedue.online/extension</loc>");

    // Legacy Render host with spoofed X-Forwarded-Host MUST be non-indexable
    const legacyHome = await httpGetWithHost("/", "savedue-private-beta.onrender.com", {
      "X-Forwarded-Host": "savedue.online",
    });
    expect(legacyHome.status).toBe(200);
    expect(legacyHome.headers["x-robots-tag"]).toBe("noindex, nofollow");
    expect(legacyHome.body).toContain('content="noindex, nofollow"');
    expect(legacyHome.body).not.toContain('content="index, follow"');

    const legacySitemap = await httpGetWithHost(
      "/sitemap.xml",
      "savedue-private-beta.onrender.com",
    );
    expect(legacySitemap.status).toBe(404);
    expect(legacySitemap.headers["x-robots-tag"]).toBe("noindex, nofollow");

    // Trailing slash redirect preserves query parameters
    const extRedirect = await httpGetWithHost("/extension/?utm_source=test", "savedue.online");
    expect(extRedirect.status).toBe(301);
    expect(extRedirect.headers["location"]).toBe("/extension?utm_source=test");

    // Duplicate-slash & removed routes return genuine 404 (never homepage HTML)
    for (const p of ["/extension//", "//", "/privacy", "/terms", "/contact", "/missing-page-seo"]) {
      const res = await httpGetWithHost(p, "savedue.online");
      expect(res.status, p).toBe(404);
      expect(res.headers["x-robots-tag"], p).toBe("noindex, nofollow");
      expect(res.body, p).not.toContain("You saved it for a reason");
    }
  });

  test("delivers complete semantic HTML and styling for / and /extension with JavaScript disabled", async ({
    browser,
  }) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    try {
      const page = await context.newPage();

      // Browser connects via 127.0.0.1 (non-canonical host -> server MUST send noindex).
      const homeRes = await page.goto(`${serverUrl}/`, { waitUntil: "domcontentloaded" });
      expect(homeRes?.status()).toBe(200);
      expect(homeRes?.headers()["x-robots-tag"]).toBe("noindex, nofollow");
      expect(await page.title()).toBe("SaveDue – Bookmark Manager with Notes & Reminders");
      await expect(page.locator("h1")).toContainText(/You saved it for a reason/i);
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
        "href",
        "https://savedue.online/",
      );
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
        "content",
        "noindex, nofollow",
      );
      await expect(page.locator('script[type="application/ld+json"]')).toHaveCount(1);
      const homeLd = JSON.parse(
        (await page.locator('script[type="application/ld+json"]').textContent()) ?? "{}",
      ) as { "@graph"?: Array<{ "@type": string }> };
      expect(homeLd["@graph"]?.map((n) => n["@type"])).toEqual(["WebSite", "WebApplication"]);

      await page.screenshot({
        path: path.join(SCREENSHOTS_DIR, "home-no-js-1280.png"),
        fullPage: false,
      });

      const extRes = await page.goto(`${serverUrl}/extension`, { waitUntil: "domcontentloaded" });
      expect(extRes?.status()).toBe(200);
      expect(await page.title()).toContain("SaveDue Browser Extension Guide");
      await expect(page.locator("h1")).toBeVisible();
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
        "href",
        "https://savedue.online/extension",
      );
      await expect(page.locator('script[type="application/ld+json"]')).toHaveCount(1);
    } finally {
      await context.close();
    }
  });

  test("passes strict CSP (zero violations), axe-core, 6-viewport checks, and duplicate-slash 404 consistency", async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const page = await context.newPage();
      await page.route("**/api/me", (route) =>
        route.fulfill({
          status: 401,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "UNAUTHENTICATED", message: "Unauthenticated" } }),
        }),
      );
      const cspViolations: string[] = [];
      const consoleErrors: string[] = [];

      page.on("console", (msg) => {
        if (msg.type() === "error") {
          const text = msg.text();
          // Ignore unauthenticated session-check 401 and intentional /extension// 404 resource log.
          if (text.includes("status of 401") || text.includes("status of 404")) return;
          if (/content security policy|csp/i.test(text)) {
            cspViolations.push(text);
          }
          consoleErrors.push(text);
        }
      });

      for (const route of ["/", "/extension"] as const) {
        const res = await page.goto(`${serverUrl}${route}`, { waitUntil: "networkidle" });
        expect(res?.status(), route).toBe(200);
        await expect(page.locator("h1"), route).toBeVisible();
        await expect(page.locator('script[type="application/ld+json"]'), route).toHaveCount(1);
        // Non-canonical 127.0.0.1 host stays noindex even after client-side JS runs.
        await expect(page.locator('meta[name="robots"]'), route).toHaveAttribute(
          "content",
          "noindex, nofollow",
        );

        await page.setViewportSize({ width: 1440, height: 900 });
        const axe = await new AxeBuilder({ page }).analyze();
        expect(axe.violations, `axe violations on ${route}`).toEqual([]);

        if (route === "/") {
          await page.screenshot({
            path: path.join(SCREENSHOTS_DIR, "home-desktop-1440.png"),
            fullPage: false,
          });
        } else {
          await page.screenshot({
            path: path.join(SCREENSHOTS_DIR, "extension-desktop-1440.png"),
            fullPage: false,
          });
        }

        for (const vp of VIEWPORTS) {
          await page.setViewportSize({ width: vp.width, height: vp.height });
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - window.innerWidth,
          );
          expect(overflow, `horizontal overflow on ${route} at ${vp.name}px`).toBeLessThanOrEqual(
            1,
          );
          if (route === "/" && vp.name === "390") {
            await page.screenshot({
              path: path.join(SCREENSHOTS_DIR, "home-mobile-390.png"),
              fullPage: false,
            });
          }
        }
      }

      // Verify /extension// returns HTTP 404 AND renders React Not Found UI (zero mismatch).
      const dupSlashRes = await page.goto(`${serverUrl}/extension//`, { waitUntil: "networkidle" });
      expect(dupSlashRes?.status()).toBe(404);
      await expect(page.getByText(/Page not found/i)).toBeVisible();
      await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);

      // Client-side navigation to /sign-in updates head cleanly without duplicates.
      await page.goto(`${serverUrl}/`, { waitUntil: "networkidle" });
      await page
        .getByRole("link", { name: /^Sign in$/i })
        .first()
        .click();
      await expect(page).toHaveURL(`${serverUrl}/sign-in`);
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
        "content",
        "noindex, nofollow",
      );
      await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);
      await expect(page.locator('script[type="application/ld+json"]')).toHaveCount(0);

      expect(cspViolations, "CSP violations").toEqual([]);
      expect(consoleErrors, "Console errors").toEqual([]);
    } finally {
      await context.close();
    }
  });
});
