import { describe, expect, it } from "vitest";
import {
  CANONICAL_SITE_ORIGIN,
  DEFAULT_OG_IMAGE_URL,
  INDEXABLE_SEO_ROUTES,
  buildExtensionJsonLd,
  buildHomeJsonLd,
  buildRobotsTxt,
  buildSitemapXml,
  classifyRouteForSeo,
  getRouteSeoMetadata,
  isProductionCanonicalEnvironment,
  normalizeSeoPathname,
  safeJsonLdStringify,
} from "./seo.js";

describe("Stage 22 — Shared SEO policy and metadata", () => {
  it("normalises pathnames cleanly without altering root", () => {
    expect(normalizeSeoPathname("/")).toBe("/");
    expect(normalizeSeoPathname("/?utm_source=test")).toBe("/");
    expect(normalizeSeoPathname("/extension/")).toBe("/extension");
    expect(normalizeSeoPathname("/extension///?ref=x#top")).toBe("/extension");
    expect(normalizeSeoPathname("/app/resources//abc/")).toBe("/app/resources/abc");
  });

  it("classifies ONLY / and /extension as indexable, auth/app/settings/capture as noindex_known, and removed/unknown routes as unknown", () => {
    expect(INDEXABLE_SEO_ROUTES.map((r) => r.path)).toEqual(["/", "/extension"]);
    expect(classifyRouteForSeo("/")).toBe("indexable");
    expect(classifyRouteForSeo("/extension")).toBe("indexable");
    expect(classifyRouteForSeo("/extension/")).toBe("indexable");

    for (const noindexRoute of [
      "/register",
      "/sign-in",
      "/forgot-password",
      "/reset-password",
      "/verify-email-pending",
      "/verify-email",
      "/account-deleted",
      "/unsubscribe",
      "/capture",
      "/app",
      "/app/dashboard",
      "/app/owner",
      "/app/reminders",
      "/app/notifications",
      "/app/resources/new",
      "/app/resources/123e4567-e89b-12d3-a456-426614174000",
      "/app/resources/123e4567-e89b-12d3-a456-426614174000/edit",
      "/app/categories",
      "/app/tags",
      "/settings",
      "/settings/profile",
      "/settings/password",
      "/settings/sessions",
      "/settings/delete-account",
    ]) {
      expect(classifyRouteForSeo(noindexRoute), noindexRoute).toBe("noindex_known");
      const meta = getRouteSeoMetadata(noindexRoute);
      expect(meta.robots, noindexRoute).toBe("noindex, nofollow");
      expect(meta.canonicalUrl, noindexRoute).toBeNull();
      expect(meta.og, noindexRoute).toBeNull();
      expect(meta.twitter, noindexRoute).toBeNull();
      expect(meta.jsonLd, noindexRoute).toBeNull();
    }

    for (const unknownRoute of [
      "/privacy",
      "/terms",
      "/contact",
      "/does-not-exist",
      "/admin",
      "/api/resources",
      "/internal/worker",
      "/health",
      "/ready",
      "/docs",
      "/openapi.json",
      "/offline.html",
      "/index.html",
      "/app/resources/a/b/c",
    ]) {
      expect(classifyRouteForSeo(unknownRoute), unknownRoute).toBe("unknown");
      const meta = getRouteSeoMetadata(unknownRoute);
      expect(meta.robots, unknownRoute).toBe("noindex, nofollow");
      expect(meta.canonicalUrl, unknownRoute).toBeNull();
      expect(meta.jsonLd, unknownRoute).toBeNull();
    }
  });

  it("produces complete, distinct metadata and valid JSON-LD for / and /extension", () => {
    const home = getRouteSeoMetadata("/");
    const ext = getRouteSeoMetadata("/extension");

    expect(home.robots).toBe("index, follow");
    expect(home.title).toBe("SaveDue – Bookmark Manager with Notes & Reminders");
    expect(home.description).toBe(
      "Save useful links, organise bookmarks, add private notes and set revisit reminders. Discover a smarter way to manage links with optional AI assistance.",
    );
    expect(home.canonicalUrl).toBe(`${CANONICAL_SITE_ORIGIN}/`);
    expect(home.og?.imageUrl).toBe(DEFAULT_OG_IMAGE_URL);
    expect(home.og?.imageWidth).toBe(1200);
    expect(home.og?.imageHeight).toBe(630);
    expect(home.twitter?.card).toBe("summary_large_image");

    expect(ext.robots).toBe("index, follow");
    expect(ext.canonicalUrl).toBe(`${CANONICAL_SITE_ORIGIN}/extension`);
    expect(ext.title).not.toBe(home.title);
    expect(ext.description).not.toBe(home.description);

    const homeLd = buildHomeJsonLd();
    expect(homeLd["@context"]).toBe("https://schema.org");
    expect(JSON.stringify(homeLd)).toContain('"WebSite"');
    expect(JSON.stringify(homeLd)).toContain('"WebApplication"');

    const extLd = buildExtensionJsonLd();
    expect(extLd["@type"]).toBe("SoftwareApplication");
    expect(extLd["url"]).toBe(`${CANONICAL_SITE_ORIGIN}/extension`);
    expect(extLd["softwareVersion"]).toBe("1.0.0");
  });

  it("escapes HTML-significant characters inside JSON-LD script serialization", () => {
    const escaped = safeJsonLdStringify({
      text: "</script><script>alert('xss')</script>&\u2028\u2029",
    });
    expect(escaped).not.toContain("<");
    expect(escaped).not.toContain(">");
    expect(escaped).not.toContain("&");
    expect(escaped).not.toContain("\u2028");
    expect(escaped).not.toContain("\u2029");
    expect(JSON.parse(escaped)).toEqual({
      text: "</script><script>alert('xss')</script>&\u2028\u2029",
    });
  });

  it("generates minimal standards-compliant sitemap XML with only canonical public URLs", () => {
    const xml = buildSitemapXml();
    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml).toContain("<loc>https://savedue.online/</loc>");
    expect(xml).toContain("<loc>https://savedue.online/extension</loc>");
    expect(xml).not.toContain("<lastmod>");
    expect(xml).not.toContain("<priority>");
    expect(xml).not.toContain("<changefreq>");
    for (const forbidden of [
      "/app",
      "/settings",
      "/sign-in",
      "/register",
      "/capture",
      "/unsubscribe",
      "/api",
      "/internal",
      "/privacy",
      "/terms",
      "/contact",
      "onrender.com",
    ]) {
      expect(xml, forbidden).not.toContain(forbidden);
    }
  });

  it("allows indexing ONLY when NODE_ENV=production and APP_PUBLIC_ORIGIN matches canonical origin", () => {
    expect(isProductionCanonicalEnvironment("production", "https://savedue.online")).toBe(true);
    expect(isProductionCanonicalEnvironment("production", "https://savedue.online/")).toBe(true);
    expect(
      isProductionCanonicalEnvironment("production", "https://savedue-private-beta.onrender.com"),
    ).toBe(false);
    expect(isProductionCanonicalEnvironment("production", "http://savedue.online")).toBe(false);
    expect(isProductionCanonicalEnvironment("production", "https://www.savedue.online")).toBe(
      false,
    );
    expect(isProductionCanonicalEnvironment("production", undefined)).toBe(false);
    expect(isProductionCanonicalEnvironment("development", "https://savedue.online")).toBe(false);
    expect(isProductionCanonicalEnvironment("test", "https://savedue.online")).toBe(false);

    const prodRobots = buildRobotsTxt({ allowIndexing: true });
    expect(prodRobots).toContain("User-agent: *");
    expect(prodRobots).toContain("Allow: /");
    expect(prodRobots).toContain(`Sitemap: ${CANONICAL_SITE_ORIGIN}/sitemap.xml`);
    // Do not leak private route paths in public robots.txt; X-Robots-Tag handles noindex.
    expect(prodRobots).not.toContain("/app/owner");
    expect(prodRobots).not.toContain("/internal/");
    expect(prodRobots).not.toContain("/settings/");

    const nonProdRobots = buildRobotsTxt({ allowIndexing: false });
    expect(nonProdRobots).toContain("Disallow: /");
    expect(nonProdRobots).not.toContain("Allow: /");
    expect(nonProdRobots).not.toContain("Sitemap:");
  });
});
