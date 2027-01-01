import { describe, expect, it } from "vitest";
import {
  CAPTURE_INVALID_FRAGMENT,
  CAPTURE_MAX_FRAGMENT_LENGTH,
  DEFAULT_SAVEDUE_ORIGIN,
  buildCaptureHandoffUrl,
  buildInvalidCaptureUrl,
  formatUrlPreview,
  parseCaptureFragment,
  validateCapturableUrl,
} from "./capture-handoff.js";

describe("Stage 21 / 21-R — capture-handoff URL validation & fragment encoding", () => {
  it("accepts valid http and https URLs and builds single-encoded fragment handoffs", () => {
    const target = "https://Example.COM/articles/guide?topic=ts&page=2#section-1";
    const built = buildCaptureHandoffUrl(DEFAULT_SAVEDUE_ORIGIN, target);
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    expect(built.captureUrl.startsWith("https://savedue.online/capture#url=")).toBe(true);
    expect(built.captureUrl).not.toContain("?url=");

    const hash = built.captureUrl.slice(built.captureUrl.indexOf("#"));
    const parsed = parseCaptureFragment(hash, { saveDueOrigin: DEFAULT_SAVEDUE_ORIGIN });
    expect(parsed).toEqual({
      kind: "url",
      url: target,
      normalisedUrl: "https://example.com/articles/guide?topic=ts&page=2#section-1",
      hostname: "example.com",
    });
  });

  it("rejects restricted browser schemes, file links, javascript, data, and blob URLs", () => {
    const blocked = [
      "chrome://extensions",
      "chrome-extension://abcdef/popup.html",
      "edge://settings",
      "brave://flags",
      "about:blank",
      "view-source:https://example.com",
      "file:///C:/Users/test/secret.txt",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "blob:https://example.com/1234",
      "mailto:user@example.com",
      "ftp://example.com/file.zip",
    ];
    for (const candidate of blocked) {
      const res = validateCapturableUrl(candidate, { saveDueOrigin: DEFAULT_SAVEDUE_ORIGIN });
      expect(res.valid, `expected ${candidate} to be rejected`).toBe(false);
    }
  });

  it("rejects embedded credentials, control chars, and excessively long URLs", () => {
    expect(validateCapturableUrl("https://user:pass@example.com/private").valid).toBe(false);
    expect(validateCapturableUrl("https://example.com/\npath").valid).toBe(false);
    expect(validateCapturableUrl(`https://example.com/${"a".repeat(2100)}`).valid).toBe(false);
  });

  it("blocks sensitive SaveDue routes across HTTP/HTTPS, www., trailing-dot, encoded, and legacy Render hosts", () => {
    const sensitive = [
      // Official HTTPS/HTTP
      "https://savedue.online/sign-in",
      "http://savedue.online/sign-in",
      "https://savedue.online/SIGN-IN",
      "https://savedue.online//sign-in/",
      "https://savedue.online/foo/../sign-in",
      "https://savedue.online/./settings",
      // www. and trailing-dot variants
      "https://www.savedue.online/sign-in",
      "http://www.savedue.online/reset-password?token=synthetic-token-1",
      "https://savedue.online./register",
      "https://www.savedue.online./settings/delete-account",
      // Known legacy Render hostname (HTTP/HTTPS + trailing dot)
      "https://savedue-private-beta.onrender.com/sign-in",
      "http://savedue-private-beta.onrender.com/settings/sessions",
      "https://savedue-private-beta.onrender.com./verify-email?token=synthetic-token-2",
      "https://savedue-private-beta.onrender.com/internal/worker/dispatch",
      // Percent-encoded and double-encoded path bypass attempts
      "https://savedue.online/%73ign-in",
      "https://savedue.online/sign%2Din",
      "https://savedue.online/settings/%64elete-account",
      "https://savedue.online/%2e%2e/sign-in",
      "https://savedue.online/%2573ign-in",
      "https://savedue.online/api%2fme",
      // All sensitive categories
      "https://savedue.online/register",
      "https://savedue.online/forgot-password",
      "https://savedue.online/reset-password?token=synthetic-token-3",
      "https://savedue.online/verify-email?token=synthetic-token-4",
      "https://savedue.online/verify-email-pending",
      "https://savedue.online/unsubscribe?token=synthetic-token-5",
      "https://savedue.online/account-deleted",
      "https://savedue.online/settings",
      "https://savedue.online/settings/delete-account",
      "https://savedue.online/app/owner",
      "https://savedue.online/app/owner/users",
      "https://savedue.online/capture",
      "https://savedue.online/api/me",
      "https://savedue.online/internal/ops/metrics",
      "https://savedue.online/docs/static",
      "https://savedue.online/health",
      "https://savedue.online/ready",
      "https://savedue.online/openapi.json",
    ];
    for (const url of sensitive) {
      const res = validateCapturableUrl(url, { saveDueOrigin: DEFAULT_SAVEDUE_ORIGIN });
      expect(res.valid, `expected ${url} to be rejected`).toBe(false);
      if (!res.valid) {
        expect(res.code).toBe("SENSITIVE_SAVEDUE_PAGE");
      }
    }

    // Legitimate external URLs with similar path names MUST remain capturable.
    const externalAllowed = [
      "https://docs.example.com/settings",
      "https://blog.example.org/sign-in",
      "https://example.com/articles/reset-password-best-practices",
      "https://example.com/api/docs",
      "https://other-app.onrender.com/settings",
    ];
    for (const url of externalAllowed) {
      expect(
        validateCapturableUrl(url, { saveDueOrigin: DEFAULT_SAVEDUE_ORIGIN }).valid,
        `expected external URL ${url} to remain allowed`,
      ).toBe(true);
    }
  });

  it("matches loopback dev origins by exact host+port without blocking unrelated local ports", () => {
    expect(
      validateCapturableUrl("http://127.0.0.1:5173/sign-in", {
        saveDueOrigin: "http://127.0.0.1:5173",
      }).valid,
    ).toBe(false);
    expect(
      validateCapturableUrl("http://127.0.0.1:5174/article.html", {
        saveDueOrigin: "http://127.0.0.1:5173",
      }).valid,
    ).toBe(true);
  });

  it("prevents double decoding and rejects malformed, unknown, or oversized fragments", () => {
    expect(parseCaptureFragment("")).toEqual({ kind: "empty" });
    expect(parseCaptureFragment(`#${CAPTURE_INVALID_FRAGMENT}`).kind).toBe("invalid_marker");
    expect(parseCaptureFragment("#other=https%3A%2F%2Fexample.com").kind).toBe("rejected");
    expect(parseCaptureFragment("#url=https%3A%2F%2Fexample.com&extra=1").kind).toBe("rejected");
    expect(parseCaptureFragment("#url=%E0%A4%A").kind).toBe("rejected");
    // Double-encoded javascript: must fail after exactly one decodeURIComponent.
    expect(parseCaptureFragment("#url=javascript%253Aalert(1)").kind).toBe("rejected");
    expect(parseCaptureFragment(`#url=${"a".repeat(CAPTURE_MAX_FRAGMENT_LENGTH + 10)}`).kind).toBe(
      "rejected",
    );
    expect(buildInvalidCaptureUrl(DEFAULT_SAVEDUE_ORIGIN)).toBe(
      "https://savedue.online/capture#invalid=1",
    );
  });

  it("preserves single-encoded legitimate percent escapes inside valid URLs", () => {
    const raw = "https://example.com/search?q=100%25+test";
    const built = buildCaptureHandoffUrl(DEFAULT_SAVEDUE_ORIGIN, raw);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const hash = built.captureUrl.slice(built.captureUrl.indexOf("#"));
    const parsed = parseCaptureFragment(hash, { saveDueOrigin: DEFAULT_SAVEDUE_ORIGIN });
    expect(parsed.kind).toBe("url");
    if (parsed.kind === "url") {
      expect(parsed.url).toBe(raw);
    }
  });

  it("truncates long URL previews safely without modifying short URLs", () => {
    expect(formatUrlPreview("https://example.com/short")).toBe("https://example.com/short");
    const long = `https://example.com/${"x".repeat(200)}`;
    const preview = formatUrlPreview(long, 60);
    expect(preview.length).toBe(60);
    expect(preview.endsWith("…")).toBe(true);
  });

  it("Stage 23: supports optional sanitised title fragment while rejecting unknown keys and error titles", () => {
    const target = "https://example.com/articles/postgresql-indexing";
    const built = buildCaptureHandoffUrl(DEFAULT_SAVEDUE_ORIGIN, target, {
      title: "  Introduction to PostgreSQL <b>Indexing</b>\n  ",
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const hash = built.captureUrl.slice(built.captureUrl.indexOf("#"));
    expect(hash).toContain("&title=");
    const parsed = parseCaptureFragment(hash, { saveDueOrigin: DEFAULT_SAVEDUE_ORIGIN });
    expect(parsed).toEqual({
      kind: "url",
      url: target,
      normalisedUrl: target,
      hostname: "example.com",
      capturedTitle: "Introduction to PostgreSQL Indexing",
    });

    // Error / CAPTCHA / generic titles omitted safely.
    const captchaBuilt = buildCaptureHandoffUrl(DEFAULT_SAVEDUE_ORIGIN, target, {
      title: "Just a moment...",
    });
    expect(captchaBuilt.ok).toBe(true);
    if (captchaBuilt.ok) {
      expect(captchaBuilt.captureUrl).not.toContain("&title=");
    }

    // Duplicate title keys or third parameter rejected.
    expect(
      parseCaptureFragment(`#url=${encodeURIComponent(target)}&title=One&title=Two`).kind,
    ).toBe("rejected");
    expect(parseCaptureFragment(`#url=${encodeURIComponent(target)}&evil=1`).kind).toBe("rejected");
  });
});
