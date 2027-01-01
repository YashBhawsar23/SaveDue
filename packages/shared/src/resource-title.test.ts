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

    // Preserves model numbers, versions, years, dates, and quantities while skipping opaque IDs/UUIDs/dates.
    expect(deriveTitleFromUrlSlug("https://shop.example.com/dp/iphone-15-pro-256gb")).toBe(
      "iPhone 15 Pro 256GB",
    );
    expect(deriveTitleFromUrlSlug("https://news.example.com/sports/2027-world-cup")).toBe(
      "2027 World Cup",
    );
    expect(deriveTitleFromUrlSlug("https://guides.example.com/2025-tax-return-guide")).toBe(
      "2025 Tax Return Guide",
    );
    expect(
      deriveTitleFromUrlSlug("https://events.example.com/2026-12-31-conference-schedule"),
    ).toBe("2026-12-31 Conference Schedule");
    expect(
      deriveTitleFromUrlSlug("https://releases.example.com/postgresql-v18.1-release-notes"),
    ).toBe("PostgreSQL v18.1 Release Notes");
    expect(
      deriveTitleFromUrlSlug("https://careers.example.com/engineering/senior-l6-backend-engineer"),
    ).toBe("Senior L6 Backend Engineer");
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
      "Sign in to your account",
      "Sign in to your account | Workday",
      "Your session has expired",
      "Your session has expired - Portal",
      "This job is no longer available",
      "This job is no longer available | LinkedIn",
      "The job you are looking for has been filled",
      "Job not found",
      "This position has been closed",
      "This content is no longer available",
      "Checking your browser before accessing example.com",
      "Access to this page has been denied",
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
    expect(
      evaluateTitleQuality("How to Fix Job Not Found Errors in a Recruitment Portal", {
        url: "https://blog.example.com/job-not-found-ats",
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

  it("FIX-S23R-01: refuses sensitive URL paths, tokens, UUIDs, encoded emails, credentials, and malformed URLs", () => {
    const sensitiveCases = [
      { url: "https://app.example.com/reset-password/canary-reset-secret-99", canary: "canary" },
      { url: "https://app.example.com/verify-email/canary-verify-token-42", canary: "canary" },
      { url: "https://app.example.com/invite/private-team-alpha-canary", canary: "canary" },
      { url: "https://app.example.com/share/doc-canary-sharing-code", canary: "canary" },
      { url: "https://app.example.com/auth/session-canary-value", canary: "canary" },
      { url: "https://app.example.com/api/token=canarySecretValue12345", canary: "canarySecret" },
      {
        url: "https://app.example.com/docs/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJjYW5hcnkifQ.signature123",
        canary: "eyJ",
      },
      {
        url: "https://app.example.com/files/aB3dE5fG7hJ9kL1mN3pQ5rS7==",
        canary: "aB3dE5",
      },
      {
        url: "https://app.example.com/items/0123456789abcdef0123456789abcdef",
        canary: "0123456789",
      },
      {
        url: "https://app.example.com/profile/jane.canary%40example.invalid/settings",
        canary: "jane",
      },
      {
        url: "https://app.example.com/files/guide-550e8400-e29b-41d4-a716-446655440000",
        canary: "550e8400",
      },
      { url: "https://app.example.com/bad/%E0%A4%A", canary: "%E0" },
      { url: "https://app.example.com/double/user%2540example.invalid", canary: "user" },
      {
        url: "https://canaryuser:canarypass@app.example.com/articles/private-doc",
        canary: "canary",
      },
      // Stage 23-R2 exact independently reproduced bypass cases:
      { url: "https://app.example.com/blog/share/RoseGardenAccessCode", canary: "rosegarden" },
      { url: "https://app.example.com/docs/invite/TeamAlphaCode", canary: "teamalpha" },
      {
        url: "https://app.example.com/private%2Fshare%2FRoseGardenAccessCode",
        canary: "rosegarden",
      },
      { url: "https://app.example.com/reset-password%2frose-garden-code", canary: "rose" },
      { url: "https://app.example.com/auth%5creset%5cRoseGardenAccessCode", canary: "rosegarden" },
      { url: "https://app.example.com/s/TeamAlphaCode", canary: "teamalpha" },
      { url: "https://app.example.com/login/TeamAlphaCode", canary: "teamalpha" },
      { url: "https://app.example.com/share;code=RoseGardenAccessCode", canary: "rosegarden" },
      {
        url: "https://app.example.com/docs/engineering-guide/verify-email/TeamAlphaCode",
        canary: "teamalpha",
      },
    ];

    for (const tc of sensitiveCases) {
      expect(deriveTitleFromUrlSlug(tc.url), tc.url).toBeNull();
      const resolved = resolveResourceDisplayTitle({ url: tc.url });
      expect(resolved.source, tc.url).toBe("hostname");
      expect(resolved.title, tc.url).toBe("app.example.com");
      expect(resolved.title.toLowerCase(), tc.url).not.toContain(tc.canary.toLowerCase());
    }

    // Malformed raw URLs must NEVER leak into hostname fallback.
    const malformed = resolveResourceDisplayTitle({
      url: "not-a-url://canaryuser:canarysecret@bad-path?token=canary99",
    });
    expect(malformed.title).toBe("Saved link");
    expect(malformed.title).not.toContain("canary");

    // Legitimate educational URLs containing security keywords MUST still work.
    expect(
      deriveTitleFromUrlSlug(
        "https://docs.example.com/blog/how-to-implement-password-reset-in-react",
      ),
    ).toBe("How to Implement Password Reset in React");
    expect(
      deriveTitleFromUrlSlug("https://learn.example.com/docs/understanding-oauth-session-tokens"),
    ).toBe("Understanding OAuth Session Tokens");
  });

  it("FIX-S23R3: supports recognised Medium public author-handle article URLs while keeping privacy checks strict", () => {
    // 1. Exact supplied production Medium article URL.
    const mediumUrl =
      "https://medium.com/@bharatkalra244/complete-computer-networking-guide-for-software-engineers-everything-to-crack-your-next-interview-a3879cce4cd9";
    const expectedTitle =
      "Complete Computer Networking Guide for Software Engineers Everything to Crack Your Next Interview";
    expect(deriveTitleFromUrlSlug(mediumUrl)).toBe(expectedTitle);
    expect(resolveResourceDisplayTitle({ url: mediumUrl })).toEqual({
      title: expectedTitle,
      source: "url_slug",
      isUserAuthored: false,
    });
    expect(expectedTitle.toLowerCase()).not.toContain("bharatkalra");
    expect(expectedTitle.toLowerCase()).not.toContain("a3879cce4cd9");

    // 2. Valid www.medium.com public author-handle article URL.
    expect(
      deriveTitleFromUrlSlug(
        "https://www.medium.com/@jane_doe/understanding-postgresql-indexes-in-2027-abcdef123456",
      ),
    ).toBe("Understanding PostgreSQL Indexes in 2027");

    // 3. Author profile URL without descriptive article slug falls back safely to hostname.
    expect(deriveTitleFromUrlSlug("https://medium.com/@bharatkalra244")).toBeNull();
    expect(deriveTitleFromUrlSlug("https://medium.com/@bharatkalra244/")).toBeNull();
    expect(resolveResourceDisplayTitle({ url: "https://medium.com/@bharatkalra244" })).toEqual({
      title: "medium.com",
      source: "hostname",
      isUserAuthored: false,
    });

    // 4. Actual email addresses embedded in Medium or other URL paths stay rejected.
    expect(
      deriveTitleFromUrlSlug("https://medium.com/@bharatkalra244/contact-jane@example.com"),
    ).toBeNull();
    expect(
      deriveTitleFromUrlSlug("https://medium.com/user@example.com/some-article-slug"),
    ).toBeNull();
    expect(
      deriveTitleFromUrlSlug("https://medium.com/@jane@example.com/some-article-slug"),
    ).toBeNull();

    // 5. Malformed or percent-encoded author segments stay rejected.
    expect(
      deriveTitleFromUrlSlug("https://medium.com/%40bharatkalra244/some-article-slug"),
    ).toBeNull();
    expect(deriveTitleFromUrlSlug("https://medium.com/@bad%2fhandle/some-article-slug")).toBeNull();
    expect(deriveTitleFromUrlSlug("https://medium.com/@bad..handle/some-article-slug")).toBeNull();

    // 6. Sensitive routes following an author segment stay rejected.
    expect(
      deriveTitleFromUrlSlug("https://medium.com/@bharatkalra244/reset-password/RoseGardenCode"),
    ).toBeNull();
    expect(
      deriveTitleFromUrlSlug("https://medium.com/@bharatkalra244/invite/TeamAlphaCode"),
    ).toBeNull();
    expect(
      deriveTitleFromUrlSlug("https://medium.com/@bharatkalra244/share/RoseGardenAccessCode"),
    ).toBeNull();

    // 7. Lookalike or spoofed Medium hostnames stay rejected.
    expect(
      deriveTitleFromUrlSlug("https://medium.com.evil.example/@alice/some-article-title"),
    ).toBeNull();
    expect(deriveTitleFromUrlSlug("https://notmedium.com/@alice/some-article-title")).toBeNull();
    expect(deriveTitleFromUrlSlug("https://evil-medium.com/@alice/some-article-title")).toBeNull();

    // 8. Manual titles and reliable extracted titles still take precedence over URL slug.
    expect(
      resolveResourceDisplayTitle({ userTitle: "My Networking Notes", url: mediumUrl }),
    ).toEqual({ title: "My Networking Notes", source: "manual", isUserAuthored: true });
    expect(
      resolveResourceDisplayTitle({
        extractedTitle: "Official Extracted Networking Title",
        url: mediumUrl,
      }),
    ).toEqual({
      title: "Official Extracted Networking Title",
      source: "metadata",
      isUserAuthored: false,
    });
  });
});
