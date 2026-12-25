import { describe, expect, it } from "vitest";
import {
  describeExtractionErrorCode,
  evaluateExtractionUrlEligibility,
  truncateTextBounded,
} from "./extraction.js";

describe("Stage 09 — evaluateExtractionUrlEligibility", () => {
  it("accepts clean public HTTP/HTTPS URLs and strips fragments without modifying paths", () => {
    const res = evaluateExtractionUrlEligibility("https://Example.COM/articles/guide#section-2");
    expect(res).toEqual({
      eligible: true,
      fetchUrl: "https://example.com/articles/guide",
      hostname: "example.com",
      protocol: "https:",
      port: 443,
      hasQueryParams: false,
    });

    const httpDefault = evaluateExtractionUrlEligibility("http://example.com:80/read");
    expect(httpDefault).toEqual({
      eligible: true,
      fetchUrl: "http://example.com/read",
      hostname: "example.com",
      protocol: "http:",
      port: 80,
      hasQueryParams: false,
    });

    // IDN converted safely to ASCII punycode.
    const idn = evaluateExtractionUrlEligibility("https://bücher.example/info");
    expect(idn.eligible).toBe(true);
    if (idn.eligible) {
      expect(idn.hostname).toBe("xn--bcher-kva.example");
    }
  });

  it("rejects non-standard ports, direct IP literals, obfuscated IPv4, credentials, and bad schemes", () => {
    const rejected = [
      "https://example.com:8443/a",
      "http://example.com:8080/a",
      "http://127.0.0.1/",
      "https://93.184.216.34/",
      "http://[::1]/",
      "http://[::ffff:127.0.0.1]/",
      "http://2130706433/",
      "http://0x7f000001/",
      "http://0177.0.0.1/",
      "http://127.1/",
      "https://user:pass@example.com/",
      "ftp://example.com/file",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "https://example.com\\path",
      "https://example.com/a\nb",
      "https://%31%32%37.0.0.1/",
    ];
    for (const url of rejected) {
      const res = evaluateExtractionUrlEligibility(url);
      expect(res.eligible, `Expected rejected: ${url}`).toBe(false);
    }
  });

  it("rejects localhost, single-label, cloud metadata, and reserved/internal suffixes", () => {
    const internal = [
      "http://localhost/admin",
      "http://localhost./admin",
      "http://api.localhost/v1",
      "http://intranet/dashboard",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://metadata.goog/",
      "http://service.local/status",
      "http://db.internal/health",
      "http://router.home.arpa/",
      "http://printer.lan/",
      "http://127-0-0-1.nip.io/",
      "http://127-0-0-1.sslip.io/",
      "http://hidden.onion/",
      "http://reverse.in-addr.arpa/",
    ];
    for (const url of internal) {
      const res = evaluateExtractionUrlEligibility(url);
      expect(res.eligible, `Expected internal host rejected: ${url}`).toBe(false);
      if (!res.eligible) {
        expect(res.code).toBe("URL_INELIGIBLE");
      }
    }
  });

  it("enforces conservative query-parameter consent and blocks recognisably sensitive URLs", () => {
    // Ordinary query-bearing link requires explicit owner consent.
    const qDefault = evaluateExtractionUrlEligibility("https://example.com/search?q=postgres");
    expect(qDefault.eligible).toBe(false);
    if (!qDefault.eligible) {
      expect(qDefault.code).toBe("QUERY_CONSENT_REQUIRED");
      expect(qDefault.requiresQueryConsent).toBe(true);
      expect(qDefault.hasQueryParams).toBe(true);
    }

    const qAllowed = evaluateExtractionUrlEligibility("https://example.com/search?q=postgres#top", {
      allowQueryParams: true,
    });
    expect(qAllowed).toEqual({
      eligible: true,
      fetchUrl: "https://example.com/search?q=postgres",
      hostname: "example.com",
      protocol: "https:",
      port: 443,
      hasQueryParams: true,
    });

    // Sensitive links are rejected EVEN when allowQueryParams is true!
    const sensitiveUrls = [
      "https://example.com/reset-password?email=a",
      "https://example.com/verify-email",
      "https://example.com/auth/callback?foo=bar",
      "https://example.com/oauth2/authorize?client_id=1",
      "https://example.com/doc?token=abc123456",
      "https://example.com/file.pdf?X-Amz-Signature=deadbeef",
      "https://example.com/share?my_api_key=secret123",
      "https://example.com/view?payload=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456",
      "https://example.com/check?x=Bearer%20secret123456789",
    ];
    for (const url of sensitiveUrls) {
      const res = evaluateExtractionUrlEligibility(url, { allowQueryParams: true });
      expect(res.eligible, `Expected sensitive URL rejected: ${url}`).toBe(false);
      if (!res.eligible) {
        expect(res.code).toBe("URL_SENSITIVE");
        expect(res.requiresQueryConsent).toBe(false);
      }
    }
  });

  it("truncates text safely without splitting UTF-8 bytes or surrogate pairs", () => {
    const emoji = "😀".repeat(20); // each is 2 UTF-16 code units, 1 code point, 4 UTF-8 bytes
    const byChars = truncateTextBounded(emoji, 5);
    expect([...byChars].length).toBe(5);

    const byBytes = truncateTextBounded(emoji, 50, 10);
    expect(new TextEncoder().encode(byBytes).byteLength).toBeLessThanOrEqual(10);
    expect([...byBytes].length).toBe(2);

    expect(describeExtractionErrorCode("DNS_VALIDATION_FAILED")).toContain("safe public");
    expect(describeExtractionErrorCode(null)).toBeNull();
  });
});
