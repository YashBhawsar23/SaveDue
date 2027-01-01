import { describe, expect, it } from "vitest";
import {
  RESOURCE_TITLE_MAX_CODE_POINTS,
  deriveTitleFromUrlSlug,
  evaluateTitleQuality,
  resolveResourceDisplayTitle,
  sanitizeTitleCandidate,
  stripRedundantSiteSuffix,
} from "./resource-title.js";

describe("Stage 23 — Centralised resource title resolution & URL-slug engine", () => {
  it("enforces strict priority hierarchy: manual > content/metadata > capture > url_slug > hostname", () => {
    const url = "https://example.com/articles/introduction-to-postgresql-indexing";

    expect(
      resolveResourceDisplayTitle({
        userTitle: "My Custom Title",
        extractedTitle: "Extracted Page Title",
        captureTitle: "Browser Tab Title",
        url,
      }),
    ).toEqual({ title: "My Custom Title", source: "manual", isUserAuthored: true });

    expect(
      resolveResourceDisplayTitle({
        userTitle: null,
        extractedTitle: "PostgreSQL Indexing Deep Dive",
        extractedTitleSource: "content",
        captureTitle: "Browser Tab Title",
        url,
      }),
    ).toEqual({ title: "PostgreSQL Indexing Deep Dive", source: "content", isUserAuthored: false });

    expect(
      resolveResourceDisplayTitle({
        userTitle: null,
        extractedTitle: "PostgreSQL Indexing Deep Dive",
        captureTitle: "Browser Tab Title",
        url,
      }),
    ).toEqual({
      title: "PostgreSQL Indexing Deep Dive",
      source: "metadata",
      isUserAuthored: false,
    });

    expect(
      resolveResourceDisplayTitle({
        userTitle: null,
        extractedTitle: "Access Denied",
        captureTitle: "Introduction to PostgreSQL Indexing",
        url,
      }),
    ).toEqual({
      title: "Introduction to PostgreSQL Indexing",
      source: "capture",
      isUserAuthored: false,
    });

    expect(
      resolveResourceDisplayTitle({
        userTitle: null,
        extractedTitle: "Just a moment...",
        captureTitle: null,
        url,
      }),
    ).toEqual({
      title: "Introduction to PostgreSQL Indexing",
      source: "url_slug",
      isUserAuthored: false,
    });

    expect(
      resolveResourceDisplayTitle({
        userTitle: null,
        extractedTitle: null,
        url: "https://example.com/app/1234567890",
      }),
    ).toEqual({ title: "example.com", source: "hostname", isUserAuthored: false });
  });

  it("produces meaningful, grounded URL-slug fallbacks across diverse resource types", () => {
    expect(
      deriveTitleFromUrlSlug(
        "https://jobs-ta.pwc.com/global/en/job/781086WD/MS-IT-Infra-Cloud-Associate-Network-operate",
      ),
    ).toBe("MS IT Infra Cloud Associate Network Operate");

    expect(
      deriveTitleFromUrlSlug("https://docs.example.com/guides/introduction-to-postgresql-indexing"),
    ).toBe("Introduction to PostgreSQL Indexing");

    expect(
      deriveTitleFromUrlSlug("https://learn.example.com/python-object-oriented-programming-guide"),
    ).toBe("Python Object Oriented Programming Guide");

    expect(
      deriveTitleFromUrlSlug("https://store.example.com/products/wireless-mechanical-keyboard"),
    ).toBe("Wireless Mechanical Keyboard");

    expect(
      deriveTitleFromUrlSlug("https://blog.example.com/how-to-improve-react-performance.html"),
    ).toBe("How to Improve React Performance");

    // Preserves model numbers, versions, and quantities while skipping opaque IDs/UUIDs/dates.
    expect(deriveTitleFromUrlSlug("https://shop.example.com/dp/iphone-15-pro-256gb")).toBe(
      "iPhone 15 Pro 256gb",
    );
    expect(
      deriveTitleFromUrlSlug("https://example.com/item/550e8400-e29b-41d4-a716-446655440000"),
    ).toBeNull();
    expect(deriveTitleFromUrlSlug("https://example.com/posts/2027-01-01")).toBeNull();
    expect(deriveTitleFromUrlSlug("https://example.com/")).toBeNull();
  });

  it("Aaj Tak regression: URL fallback never invents 'six days' or unsupported gender/facts", () => {
    const aajTakUrl =
      "https://www.aajtak.in/india/news/story/kashmir-gurez-valley-avalanche-rescue-six-year-child-suhel-survives-ntc-acwi-rptc-2735999-2027-01-01?utm_source=share&ref=whatsapp";

    const fallback = deriveTitleFromUrlSlug(aajTakUrl);
    expect(fallback).not.toBeNull();
    expect(fallback).toContain("Kashmir");
    expect(fallback).toContain("Gurez Valley");
    expect(fallback).toContain("Avalanche");
    expect(fallback).toContain("Six");
    expect(fallback).toContain("Child");
    expect(fallback).toContain("Suhel");
    expect(fallback).toContain("Survives");
    // Must strip CMS codes, article numeric ID, trailing date, and query params.
    expect(fallback).not.toMatch(/2735999|2027|utm_source|whatsapp|rptc|acwi|ntc/i);
    // Must NOT fabricate facts absent from the URL.
    expect(fallback).not.toMatch(/six days|6 days|\bboy\b|\bgirl\b/i);
  });

  it("never derives titles from query parameters, fragments, credentials, or tokens", () => {
    const sensitiveUrl =
      "https://example.com/id/123456?title=Secret+Reset+Token&token=abc123def456#private-note-heading";
    expect(deriveTitleFromUrlSlug(sensitiveUrl)).toBeNull();
    expect(resolveResourceDisplayTitle({ url: sensitiveUrl })).toEqual({
      title: "example.com",
      source: "hostname",
      isUserAuthored: false,
    });
  });

  it("handles Unicode, multilingual slugs, and malformed percent-encoding gracefully", () => {
    expect(
      resolveResourceDisplayTitle({
        extractedTitle: "日本語のガイド – PostgreSQL入門 🚀",
        url: "https://example.jp/docs/pg",
      }).title,
    ).toBe("日本語のガイド – PostgreSQL入門 🚀");

    // Malformed percent-encoding never throws.
    expect(() =>
      deriveTitleFromUrlSlug("https://example.com/articles/broken-%E0%A4%A-slug"),
    ).not.toThrow();
    expect(deriveTitleFromUrlSlug("https://example.com/articles/caf%C3%A9-recipe-guide")).toBe(
      "Café Recipe Guide",
    );
  });

  it("contextually rejects error pages, CAPTCHAs, loading placeholders, auth walls, and raw URLs without blocking legitimate technical articles", () => {
    for (const bad of [
      "",
      "   ",
      "https://example.com/foo",
      "www.example.com/bar",
      "Access Denied",
      "403 Forbidden",
      "404 Not Found - Example",
      "Page Not Found",
      "Just a moment...",
      "Attention Required! | Cloudflare",
      "Verify you are human",
      "Loading...",
      "Untitled Document",
      "Sign in",
      "Log in to continue",
      "spam spam spam spam spam spam spam",
      "javascript:alert(1)",
    ]) {
      expect(evaluateTitleQuality(bad, { url: "https://example.com/article" }).usable, bad).toBe(
        false,
      );
    }

    // Legitimate articles containing similar words MUST stay usable.
    expect(
      evaluateTitleQuality("How to Fix 403 Forbidden Errors in Nginx", {
        url: "https://docs.example.com/nginx-403",
      }).usable,
    ).toBe(true);
    expect(
      evaluateTitleQuality("Building Accessible Sign In Forms with ARIA", {
        url: "https://blog.example.com/sign-in-forms",
      }).usable,
    ).toBe(true);

    // Hostname-only & site-name-only rejected when better info exists.
    expect(
      evaluateTitleQuality("jobs-ta.pwc.com", { url: "https://jobs-ta.pwc.com/global/en/job/1" })
        .usable,
    ).toBe(false);
    expect(
      evaluateTitleQuality("PwC", { url: "https://jobs-ta.pwc.com/job/1", siteName: "PwC" }).usable,
    ).toBe(false);
  });

  it("sanitises entities, control chars, markup, redundant site suffixes, and long Unicode truncation", () => {
    expect(sanitizeTitleCandidate("MS IT &amp; Cloud &#8211; <b>Associate</b>\u0007\nRole")).toBe(
      "MS IT & Cloud – Associate Role",
    );

    expect(
      stripRedundantSiteSuffix(
        "Understanding Async Iterators in JS | Example Blog",
        "Example Blog",
        "example.com",
      ),
    ).toBe("Understanding Async Iterators in JS");

    const veryLong = "🚀 ".repeat(200) + "End";
    const truncated = sanitizeTitleCandidate(veryLong);
    expect(truncated).not.toBeNull();
    expect(Array.from(truncated!).length).toBeLessThanOrEqual(RESOURCE_TITLE_MAX_CODE_POINTS);
    // Must not contain lone UTF-16 surrogates.
    expect(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(truncated!),
    ).toBe(false);
  });

  it("does not let a generic 1-word extracted title beat a rich URL slug", () => {
    expect(
      resolveResourceDisplayTitle({
        extractedTitle: "PwC",
        url: "https://jobs-ta.pwc.com/global/en/job/781086WD/MS-IT-Infra-Cloud-Associate-Network-operate",
      }),
    ).toEqual({
      title: "MS IT Infra Cloud Associate Network Operate",
      source: "url_slug",
      isUserAuthored: false,
    });
  });
});
