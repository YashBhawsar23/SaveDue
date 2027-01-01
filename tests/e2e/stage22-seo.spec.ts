import fs from "node:fs";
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

let serverUrl = "";
let closeServer: (() => Promise<void>) | undefined;

test.describe("Stage 22 — Prerendered SEO, CSP, accessibility, and responsive checks", () => {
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
    serverUrl = `http://127.0.0.1:${addr.port}`;
    closeServer = () => app.close();
  });

  test.afterAll(async () => {
    if (closeServer) {
      await closeServer();
    }
  });

  test("delivers complete semantic HTML and metadata for / and /extension with JavaScript disabled", async ({
    browser,
  }) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    try {
      const page = await context.newPage();

      // Homepage with JS disabled
      const homeRes = await page.goto(`${serverUrl}/`, { waitUntil: "domcontentloaded" });
      expect(homeRes?.status()).toBe(200);
      expect(await page.title()).toBe("SaveDue – Bookmark Manager with Notes & Reminders");
      await expect(page.locator("h1")).toContainText(/You saved it for a reason/i);
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
        "href",
        "https://savedue.online/",
      );
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "index, follow");
      await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
        "content",
        "https://savedue.online/og-image.png",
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

      // Extension guide with JS disabled
      const extRes = await page.goto(`${serverUrl}/extension`, { waitUntil: "domcontentloaded" });
      expect(extRes?.status()).toBe(200);
      expect(await page.title()).toContain("SaveDue Browser Extension");
      await expect(page.locator("h1")).toBeVisible();
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
        "href",
        "https://savedue.online/extension",
      );
      await expect(page.locator('script[type="application/ld+json"]')).toHaveCount(1);
      const extLd = JSON.parse(
        (await page.locator('script[type="application/ld+json"]').textContent()) ?? "{}",
      ) as { "@type": string };
      expect(extLd["@type"]).toBe("SoftwareApplication");

      // Robots & sitemap direct check
      const robotsRes = await page.request.get(`${serverUrl}/robots.txt`);
      expect(robotsRes.status()).toBe(200);
      expect(robotsRes.headers()["content-type"]).toBe("text/plain; charset=utf-8");
      expect(await robotsRes.text()).toContain("Sitemap: https://savedue.online/sitemap.xml");

      const sitemapRes = await page.request.get(`${serverUrl}/sitemap.xml`);
      expect(sitemapRes.status()).toBe(200);
      expect(sitemapRes.headers()["content-type"]).toBe("application/xml; charset=utf-8");
      const sitemapBody = await sitemapRes.text();
      expect(sitemapBody).toContain("<loc>https://savedue.online/</loc>");
      expect(sitemapBody).toContain("<loc>https://savedue.online/extension</loc>");

      // Unknown / removed routes return genuine HTTP 404
      for (const p of ["/privacy", "/terms", "/contact", "/missing-page-seo"]) {
        const res = await page.request.get(`${serverUrl}${p}`);
        expect(res.status(), p).toBe(404);
        expect(res.headers()["x-robots-tag"], p).toBe("noindex, nofollow");
      }
    } finally {
      await context.close();
    }
  });

  test("passes strict CSP (zero violations), axe-core, and 6-viewport responsive checks on / and /extension", async ({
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
          // Ignore unauthenticated session-check 401 noise on public pages.
          if (text.includes("status of 401")) return;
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

        // Axe-core accessibility check on desktop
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

      // Client-side navigation to /sign-in updates head to noindex without duplicate tags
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
