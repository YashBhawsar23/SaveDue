import { describe, expect, it } from "vitest";
import { EXTRACTION_LIMITS } from "@saved-resources/shared/extraction";
import { parseHtmlIsolated } from "./parser.js";

describe("Stage 09 — parseHtmlIsolated (worker_threads + linkedom + Readability)", () => {
  it("extracts metadata and readable text cleanly without executing scripts or event handlers", async () => {
    const html = `<!doctype html>
      <html lang="en">
        <head>
          <title>Fallback Title</title>
          <meta property="og:title" content="Deep Dive into PostgreSQL Indexing" />
          <meta name="description" content="Practical guide covering B-tree, GIN, and partial indexes." />
          <meta property="og:site_name" content="Engineering Notes" />
          <script>globalThis.__XSS_RAN__ = true; throw new Error("must never execute");</script>
        </head>
        <body onload="globalThis.__ONLOAD_RAN__ = true">
          <nav><a href="/home">Home</a> | <a href="/about">About</a></nav>
          <article>
            <h1>Deep Dive into PostgreSQL Indexing</h1>
            <p>PostgreSQL offers several index types tailored for distinct query workloads. Choosing the right index keeps queries predictable and fast even as multi-user datasets grow.</p>
            <p>Partial indexes let you index only the active subset of rows, dramatically shrinking disk usage and speeding up queue claiming workloads with SKIP LOCKED semantics.</p>
          </article>
          <footer>Copyright 2026</footer>
        </body>
      </html>`;

    const res = await parseHtmlIsolated(html, {
      sourceUrl: "https://example.com/postgres-indexing",
      timeoutMs: EXTRACTION_LIMITS.PARSE_TIMEOUT_MS,
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.result.status).toBe("extracted");
      expect(res.result.title).toBe("Deep Dive into PostgreSQL Indexing");
      expect(res.result.description).toContain("B-tree, GIN");
      expect(res.result.siteName).toBe("Engineering Notes");
      expect(res.result.language).toBe("en");
      expect(res.result.readableText).toContain("Partial indexes");
      expect(res.result.readableText).not.toContain("__XSS_RAN__");
      expect(res.result.wordCount).toBeGreaterThan(25);
    }
    expect((globalThis as Record<string, unknown>).__XSS_RAN__).toBeUndefined();
    expect((globalThis as Record<string, unknown>).__ONLOAD_RAN__).toBeUndefined();
  }, 15_000);

  it("handles missing metadata, malformed HTML, and empty/login-wall pages truthfully", async () => {
    const malformed = await parseHtmlIsolated(
      "<div><p>Unclosed article paragraph with plenty of readable content to extract safely even though HTML tags are messy and missing head metadata.",
      { sourceUrl: "https://example.com/messy" },
    );
    expect(malformed.ok).toBe(true);
    if (malformed.ok) {
      expect(malformed.result.status).toBe("extracted");
      expect(malformed.result.title).toBeNull();
      expect(malformed.result.readableText).toContain("Unclosed article paragraph");
    }

    const loginWall = await parseHtmlIsolated(
      '<html><head><title>Sign In</title></head><body><h1>Sign in to continue</h1><form><input type="password" name="pw"></form></body></html>',
      { sourceUrl: "https://example.com/private" },
    );
    expect(loginWall.ok).toBe(true);
    if (loginWall.ok) {
      expect(loginWall.result.status).toBe("limited");
      expect(loginWall.result.reasonCode).toBe("LOGIN_WALL_DETECTED");
      expect(loginWall.result.readableText).toBeNull();
    }

    const empty = await parseHtmlIsolated(
      "<html><head><title>Blank</title></head><body></body></html>",
      {
        sourceUrl: "https://example.com/blank",
      },
    );
    expect(empty.ok).toBe(true);
    if (empty.ok) {
      expect(empty.result.status).toBe("limited");
      expect(empty.result.reasonCode).toBe("NO_READABLE_CONTENT");
      expect(empty.result.title).toBe("Blank");
    }
  }, 20_000);

  it("enforces strict character and UTF-8 byte output bounds on oversized article text", async () => {
    const longMultibyte = "é".repeat(40_000); // 40k chars, 80k UTF-8 bytes!
    const html = `<html><head><title>${"T".repeat(600)}</title><meta name="description" content="${"D".repeat(1500)}"><meta property="og:site_name" content="${"S".repeat(350)}"></head><body><article><p>${longMultibyte}</p></article></body></html>`;

    const res = await parseHtmlIsolated(html, {
      sourceUrl: "https://example.com/huge-text",
      timeoutMs: EXTRACTION_LIMITS.PARSE_TIMEOUT_MS,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.result.title!.length).toBeLessThanOrEqual(EXTRACTION_LIMITS.MAX_TITLE_CHARS);
      expect(res.result.description!.length).toBeLessThanOrEqual(
        EXTRACTION_LIMITS.MAX_DESCRIPTION_CHARS,
      );
      expect(res.result.siteName!.length).toBeLessThanOrEqual(
        EXTRACTION_LIMITS.MAX_PUBLISHER_CHARS,
      );
      expect(res.result.readableText!.length).toBeLessThanOrEqual(EXTRACTION_LIMITS.MAX_TEXT_CHARS);
      expect(new TextEncoder().encode(res.result.readableText!).byteLength).toBeLessThanOrEqual(
        EXTRACTION_LIMITS.MAX_TEXT_UTF8_BYTES,
      );
    }
  }, 15_000);

  it("handles deeply nested adversarial HTML safely (htmlparser2@12 + domutils@4) and supports cancellation", async () => {
    const depth = 600;
    const nested = `${"<div>".repeat(depth)}<p>Deep readable sentence inside heavily nested markup structure.</p>${"</div>".repeat(depth)}`;
    const res = await parseHtmlIsolated(nested, {
      sourceUrl: "https://example.com/deep",
      timeoutMs: EXTRACTION_LIMITS.PARSE_TIMEOUT_MS,
    });
    // Must complete cleanly without stack overflow or crash (either extracted or safely limited/failed).
    expect(typeof res.ok).toBe("boolean");

    const controller = new AbortController();
    controller.abort();
    const cancelled = await parseHtmlIsolated("<p>never</p>", {
      sourceUrl: "https://example.com/cancel",
      signal: controller.signal,
    });
    expect(cancelled).toMatchObject({ ok: false, code: "EXTRACTION_CANCELLED" });
  }, 15_000);
});
