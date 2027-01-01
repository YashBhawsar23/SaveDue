import { afterEach, describe, expect, it } from "vitest";
import { applyDocumentSeo } from "./lib/seo-head.js";

afterEach(() => {
  document.head.innerHTML = "";
  document.title = "";
});

describe("Stage 22 — Client-side SPA <head> SEO synchronisation", () => {
  it("updates metadata, canonical, OG, Twitter, and JSON-LD cleanly with zero duplicate or stale tags", () => {
    applyDocumentSeo("/");
    expect(document.title).toBe("SaveDue – Bookmark Manager with Notes & Reminders");
    expect(document.head.querySelectorAll('link[rel="canonical"]')).toHaveLength(1);
    expect(document.head.querySelector('link[rel="canonical"]')?.getAttribute("href")).toBe(
      "https://savedue.online/",
    );
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe(
      "index, follow",
    );
    expect(document.head.querySelector('meta[property="og:image"]')?.getAttribute("content")).toBe(
      "https://savedue.online/og-image.png",
    );
    expect(
      document.head.querySelectorAll('script[type="application/ld+json"][data-sd-seo="jsonld"]'),
    ).toHaveLength(1);

    // Navigate to /extension — updates in place without duplicating tags
    applyDocumentSeo("/extension");
    expect(document.title).toContain("SaveDue Browser Extension");
    expect(document.head.querySelectorAll('link[rel="canonical"]')).toHaveLength(1);
    expect(document.head.querySelector('link[rel="canonical"]')?.getAttribute("href")).toBe(
      "https://savedue.online/extension",
    );
    expect(document.head.querySelectorAll('meta[property="og:title"]')).toHaveLength(1);
    expect(
      document.head.querySelectorAll('script[type="application/ld+json"][data-sd-seo="jsonld"]'),
    ).toHaveLength(1);
    const extLd = JSON.parse(
      document.head.querySelector('script[type="application/ld+json"]')?.textContent ?? "{}",
    ) as { "@type": string };
    expect(extLd["@type"]).toBe("SoftwareApplication");

    // Navigate to /sign-in — strips canonical, OG, Twitter, and JSON-LD and applies noindex
    applyDocumentSeo("/sign-in");
    expect(document.title).toBe("Sign in · SaveDue");
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe(
      "noindex, nofollow",
    );
    expect(document.head.querySelectorAll('link[rel="canonical"]')).toHaveLength(0);
    expect(document.head.querySelectorAll('meta[property^="og:"]')).toHaveLength(0);
    expect(document.head.querySelectorAll('meta[name^="twitter:"]')).toHaveLength(0);
    expect(document.head.querySelectorAll('script[type="application/ld+json"]')).toHaveLength(0);

    // Navigate to /app and /unknown — stays noindex with zero stale tags
    applyDocumentSeo("/app");
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe(
      "noindex, nofollow",
    );
    expect(document.head.querySelectorAll('link[rel="canonical"]')).toHaveLength(0);

    applyDocumentSeo("/does-not-exist");
    expect(document.title).toBe("Not found · SaveDue");
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe(
      "noindex, nofollow",
    );
  });

  it("deduplicates any pre-existing duplicate canonical or JSON-LD tags", () => {
    document.head.innerHTML = [
      '<link rel="canonical" href="https://stale-1.example/" />',
      '<link rel="canonical" href="https://stale-2.example/" />',
      '<script type="application/ld+json" data-sd-seo="jsonld">{}</script>',
      '<script type="application/ld+json" data-sd-seo="jsonld">{}</script>',
    ].join("");

    applyDocumentSeo("/");
    expect(document.head.querySelectorAll('link[rel="canonical"]')).toHaveLength(1);
    expect(document.head.querySelector('link[rel="canonical"]')?.getAttribute("href")).toBe(
      "https://savedue.online/",
    );
    expect(
      document.head.querySelectorAll('script[type="application/ld+json"][data-sd-seo="jsonld"]'),
    ).toHaveLength(1);
  });
});
