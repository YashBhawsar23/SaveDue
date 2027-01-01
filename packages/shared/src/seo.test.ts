import { describe, expect, it } from "vitest";
import {
  CANONICAL_SITE_HOST,
  CANONICAL_SITE_ORIGIN,
  DEFAULT_OG_IMAGE_URL,
  INDEXABLE_SEO_ROUTES,
  applyNoindexToPrerenderedHtml,
  buildExtensionJsonLd,
  buildHomeJsonLd,
  buildRobotsTxt,
  buildSitemapXml,
  classifyRouteForSeo,
  getRouteSeoMetadata,
  isProductionCanonicalEnvironment,
  parseStrictCanonicalCandidateHost,
  resolveRequestIndexingMode,
  safeJsonLdStringify,
  stripSeoQueryAndHash,
  validatePrerenderedRouteHtml,
} from "./seo.js";

function makeValidPrerenderHtml(routePath: "/" | "/extension"): string {
  const meta = getRouteSeoMetadata(routePath);
  const escAttr = (v: string) =>
    v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const escText = (v: string) =>
    v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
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
    '<body><div id="root"><main><h1>SaveDue Heading</h1></main></div></body>',
    "</html>",
  ].join("\n");
}

describe("Stage 22 / 22-R — Shared SEO policy, host gate, exact routing, and validation", () => {
  it("strips only query strings and fragments while preserving exact path slashes", () => {
    expect(stripSeoQueryAndHash("/")).toBe("/");
    expect(stripSeoQueryAndHash("/?utm_source=test")).toBe("/");
    expect(stripSeoQueryAndHash("/extension/")).toBe("/extension/");
    expect(stripSeoQueryAndHash("/extension//?ref=x#top")).toBe("/extension//");
    expect(stripSeoQueryAndHash("/app/resources//abc/")).toBe("/app/resources//abc/");
  });

  it("matches routes strictly (1:1 with server and React switch router)", () => {
    expect(INDEXABLE_SEO_ROUTES.map((r) => r.path)).toEqual(["/", "/extension"]);
    expect(classifyRouteForSeo("/")).toBe("indexable");
    expect(classifyRouteForSeo("/?utm_source=newsletter")).toBe("indexable");
    expect(classifyRouteForSeo("/extension")).toBe("indexable");
    expect(classifyRouteForSeo("/extension?ref=docs")).toBe("indexable");

    // Trailing slash & duplicate-slash variants MUST NOT classify as indexable.
    for (const nonExactVariant of [
      "/extension/",
      "/extension//",
      "/extension///",
      "//",
      "//extension",
      "/sign-in/",
      "/app/",
      "/app//dashboard",
      "/settings/",
      "/app/resources/abc/",
      "/app/resources//abc",
    ]) {
      expect(classifyRouteForSeo(nonExactVariant), nonExactVariant).toBe("unknown");
      const meta = getRouteSeoMetadata(nonExactVariant);
      expect(meta.robots, nonExactVariant).toBe("noindex, nofollow");
      expect(meta.canonicalUrl, nonExactVariant).toBeNull();
    }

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

  it("produces complete, accurate, distinct metadata and valid JSON-LD without fabricated claims", () => {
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
    expect(ext.title).toContain("Manual Setup");
    expect(ext.description).toContain("when a release package is approved");
    expect(ext.title).not.toBe(home.title);
    expect(ext.description).not.toBe(home.description);

    const homeLd = buildHomeJsonLd();
    expect(homeLd["@context"]).toBe("https://schema.org");
    expect(JSON.stringify(homeLd)).toContain('"WebSite"');
    expect(JSON.stringify(homeLd)).toContain('"WebApplication"');
    expect(JSON.stringify(homeLd)).not.toMatch(/aggregateRating|review|price|downloadUrl/i);

    const extLd = buildExtensionJsonLd();
    expect(extLd["@type"]).toBe("SoftwareApplication");
    expect(extLd["url"]).toBe(`${CANONICAL_SITE_ORIGIN}/extension`);
    expect(extLd["softwareVersion"]).toBe("1.0.0");
    expect(JSON.stringify(extLd)).not.toMatch(/aggregateRating|review|price|downloadUrl/i);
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

  it("validates mandatory prerendered HTML artifacts and rejects empty, incomplete, or noindex documents", () => {
    expect(validatePrerenderedRouteHtml("/", makeValidPrerenderHtml("/"))).toEqual([]);
    expect(
      validatePrerenderedRouteHtml("/extension", makeValidPrerenderHtml("/extension")),
    ).toEqual([]);

    expect(validatePrerenderedRouteHtml("/", "").length).toBeGreaterThan(0);
    expect(
      validatePrerenderedRouteHtml(
        "/",
        makeValidPrerenderHtml("/").replace("<main><h1>SaveDue Heading</h1></main>", ""),
      ).join(" "),
    ).toContain('Empty <div id="root">');
    expect(
      validatePrerenderedRouteHtml(
        "/extension",
        makeValidPrerenderHtml("/extension").replace("index, follow", "noindex, nofollow"),
      ).join(" "),
    ).toContain("noindex");
    expect(
      validatePrerenderedRouteHtml(
        "/extension",
        makeValidPrerenderHtml("/extension").replace(
          "https://savedue.online/extension",
          "https://savedue.online/",
        ),
      ).join(" "),
    ).toContain("canonical");

    const rewritten = applyNoindexToPrerenderedHtml(makeValidPrerenderHtml("/"));
    expect(rewritten).toContain('<meta name="robots" content="noindex, nofollow" />');
    expect(rewritten).not.toContain("index, follow");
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

  it("enforces strict canonical Host matching for indexing eligibility and distinct robots.txt modes", () => {
    expect(isProductionCanonicalEnvironment("production", "https://savedue.online")).toBe(true);
    expect(isProductionCanonicalEnvironment("production", "https://savedue.online/")).toBe(true);
    expect(
      isProductionCanonicalEnvironment("production", "https://savedue-private-beta.onrender.com"),
    ).toBe(false);

    expect(parseStrictCanonicalCandidateHost("savedue.online")).toBe(CANONICAL_SITE_HOST);
    expect(parseStrictCanonicalCandidateHost("SAVEDUE.ONLINE:443")).toBe(CANONICAL_SITE_HOST);
    expect(parseStrictCanonicalCandidateHost("savedue.online.")).toBe(CANONICAL_SITE_HOST);
    expect(parseStrictCanonicalCandidateHost("savedue.online:8080")).toBeNull();
    expect(parseStrictCanonicalCandidateHost("savedue.online, evil.example")).toBeNull();
    expect(parseStrictCanonicalCandidateHost("evil.example\r\nHost: savedue.online")).toBeNull();
    expect(parseStrictCanonicalCandidateHost(undefined)).toBeNull();

    // Canonical production requires BOTH prod canonical env AND exact canonical Host.
    expect(
      resolveRequestIndexingMode("production", "https://savedue.online", "savedue.online"),
    ).toBe("canonical_production");
    expect(
      resolveRequestIndexingMode("production", "https://savedue.online", "savedue.online:443"),
    ).toBe("canonical_production");
    expect(
      resolveRequestIndexingMode(
        "production",
        "https://savedue.online",
        "savedue-private-beta.onrender.com",
      ),
    ).toBe("non_canonical_production_host");
    expect(
      resolveRequestIndexingMode("production", "https://savedue.online", "www.savedue.online"),
    ).toBe("non_canonical_production_host");
    expect(
      resolveRequestIndexingMode("production", "https://savedue.online", "evil.example.invalid"),
    ).toBe("non_canonical_production_host");
    expect(resolveRequestIndexingMode("production", "https://savedue.online", undefined)).toBe(
      "non_canonical_production_host",
    );
    expect(
      resolveRequestIndexingMode("development", "https://savedue.online", "savedue.online"),
    ).toBe("non_production");

    const prodRobots = buildRobotsTxt({ mode: "canonical_production" });
    expect(prodRobots).toContain("User-agent: *");
    expect(prodRobots).toContain("Allow: /");
    expect(prodRobots).toContain(`Sitemap: ${CANONICAL_SITE_ORIGIN}/sitemap.xml`);
    expect(prodRobots).not.toContain("/app/owner");

    // Non-canonical prod hosts allow crawling (NO sitemap) so crawlers can observe noindex.
    const legacyHostRobots = buildRobotsTxt({ mode: "non_canonical_production_host" });
    expect(legacyHostRobots).toContain("User-agent: *");
    expect(legacyHostRobots).toContain("Allow: /");
    expect(legacyHostRobots).not.toContain("Sitemap:");

    const nonProdRobots = buildRobotsTxt({ mode: "non_production" });
    expect(nonProdRobots).toContain("Disallow: /");
    expect(nonProdRobots).not.toContain("Allow: /");
    expect(nonProdRobots).not.toContain("Sitemap:");
  });
});
