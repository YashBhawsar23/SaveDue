import { describe, expect, it } from "vitest";
import {
  RESOURCE_DESCRIPTION_MAX_LENGTH,
  RESOURCE_TITLE_MAX_LENGTH,
  RESOURCE_URL_MAX_BYTES,
  utf8ByteLength,
  validateAndNormalizeResourceUrl,
  validateOptionalResourceText,
} from "./resource-url.js";
import {
  createResourceRequestSchema,
  listResourcesQuerySchema,
  updateResourceRequestSchema,
} from "./resources.js";
import { sanitizeRequestPathForLog } from "./logging.js";

describe("validateAndNormalizeResourceUrl", () => {
  it("normalises scheme, host, IDN, default ports, and root path deterministically and idempotently", () => {
    const cases: Array<[string, string, string]> = [
      ["HTTPS://Example.COM:443", "HTTPS://Example.COM:443", "https://example.com/"],
      ["  http://example.com:80/  ", "http://example.com:80/", "http://example.com/"],
      ["https://example.com", "https://example.com", "https://example.com/"],
      [
        "https://example.com:8443/path",
        "https://example.com:8443/path",
        "https://example.com:8443/path",
      ],
      [
        "http://example.com:8080/path",
        "http://example.com:8080/path",
        "http://example.com:8080/path",
      ],
      ["https://münchen.de/info", "https://münchen.de/info", "https://xn--mnchen-3ya.de/info"],
      ["https://日本語.jp/path", "https://日本語.jp/path", "https://xn--wgv71a119e.jp/path"],
      ["https://192.0.2.1/doc", "https://192.0.2.1/doc", "https://192.0.2.1/doc"],
      [
        "http://127.0.0.1/local-syntax-ok",
        "http://127.0.0.1/local-syntax-ok",
        "http://127.0.0.1/local-syntax-ok",
      ],
      ["https://[::1]/", "https://[::1]/", "https://[::1]/"],
      ["https://[::1]:8443/v6", "https://[::1]:8443/v6", "https://[::1]:8443/v6"],
      ["https://[2001:DB8::1]:443/v6", "https://[2001:DB8::1]:443/v6", "https://[2001:db8::1]/v6"],
      ["https://a.com/x", "https://a.com/x", "https://a.com/x"],
      ["https://example.com./fqdn", "https://example.com./fqdn", "https://example.com./fqdn"],
      ["https://example.com/a/b/../c", "https://example.com/a/b/../c", "https://example.com/a/c"],
      ["https://example.com/😀", "https://example.com/😀", "https://example.com/%F0%9F%98%80"],
      [
        "https://example.com/a%20b?q=1%2F2#s%201",
        "https://example.com/a%20b?q=1%2F2#s%201",
        "https://example.com/a%20b?q=1%2F2#s%201",
      ],
    ];

    for (const [input, expectedOriginal, expectedNormalised] of cases) {
      const res = validateAndNormalizeResourceUrl(input);
      expect(res.valid, `input=${input}`).toBe(true);
      if (res.valid) {
        expect(res.originalUrl).toBe(expectedOriginal);
        expect(res.normalisedUrl).toBe(expectedNormalised);
        // Idempotence: normalising the normalised URL yields the exact same output.
        const second = validateAndNormalizeResourceUrl(res.normalisedUrl);
        expect(second.valid).toBe(true);
        if (second.valid) {
          expect(second.normalisedUrl).toBe(res.normalisedUrl);
        }
      }
    }
  });

  it("preserves meaningful differences under the conservative normalisation policy", () => {
    const norm = (raw: string) => {
      const res = validateAndNormalizeResourceUrl(raw);
      expect(res.valid, raw).toBe(true);
      return res.valid ? res.normalisedUrl : "";
    };

    // Duplicates
    expect(norm("https://example.com")).toBe(norm("https://example.com/"));
    expect(norm("HTTPS://EXAMPLE.COM:443")).toBe(norm("https://example.com/"));

    // Distinct
    expect(norm("http://example.com/")).not.toBe(norm("https://example.com/"));
    expect(norm("https://www.example.com/")).not.toBe(norm("https://example.com/"));
    expect(norm("https://example.com/Article")).not.toBe(norm("https://example.com/article"));
    expect(norm("https://example.com/article")).not.toBe(norm("https://example.com/article/"));
    expect(norm("https://example.com/?id=1")).not.toBe(norm("https://example.com/?id=2"));
    expect(norm("https://example.com/?a=1&b=2")).not.toBe(norm("https://example.com/?b=2&a=1"));
    expect(norm("https://example.com/?tag=a&tag=b")).toBe("https://example.com/?tag=a&tag=b");
    expect(norm("https://example.com/doc#section-one")).not.toBe(
      norm("https://example.com/doc#section-two"),
    );
    expect(norm("https://example.com/a%2Fb")).toBe("https://example.com/a%2Fb");
    expect(norm("https://example.com/100%bad")).toBe("https://example.com/100%bad");
  });

  it("rejects empty, invalid types, unsupported schemes, credentials, relative, control, backslash, ambiguous hosts, and oversized URLs", () => {
    const invalid: Array<[unknown, string]> = [
      [null, "INVALID_TYPE"],
      [123, "INVALID_TYPE"],
      ["", "EMPTY"],
      ["   ", "EMPTY"],
      ["   \t\n  ", "CONTROL_CHARS"],
      ["\nhttps://example.com/", "CONTROL_CHARS"],
      ["\thttps://example.com/", "CONTROL_CHARS"],
      ["https://example.com/\r", "CONTROL_CHARS"],
      ["\u0000https://example.com/", "CONTROL_CHARS"],
      ["https://example.com/bad\u0000path", "CONTROL_CHARS"],
      ["https://example.com/bad\r\npath", "CONTROL_CHARS"],
      ["https://example.com/\uD800", "INVALID_UNICODE"],
      ["https://example.com/\uDC00", "INVALID_UNICODE"],
      ["https://example.com/\uD800abc", "INVALID_UNICODE"],
      ["javascript:alert(1)", "UNSUPPORTED_SCHEME"],
      ["data:text/html,<script>alert(1)</script>", "UNSUPPORTED_SCHEME"],
      ["file:///etc/passwd", "UNSUPPORTED_SCHEME"],
      ["ftp://example.com/file", "UNSUPPORTED_SCHEME"],
      ["blob:https://example.com/abc", "UNSUPPORTED_SCHEME"],
      ["//example.com/article", "RELATIVE_OR_MISSING_SCHEME"],
      ["/relative/path", "RELATIVE_OR_MISSING_SCHEME"],
      ["example.com", "RELATIVE_OR_MISSING_SCHEME"],
      ["https://user:password@example.com", "EMBEDDED_CREDENTIALS"],
      ["https://@example.com/path", "EMBEDDED_CREDENTIALS"],
      ["https://example.com/a\\b", "BACKSLASH"],
      ["https://example.com/has space", "MALFORMED_URL"],
      ["https://example.com:/", "MALFORMED_URL"],
      ["https://192.0.2.1:/", "MALFORMED_URL"],
      ["https://[::1]:/", "MALFORMED_URL"],
      ["https://[::1]:abc/", "MALFORMED_URL"],
      ["https://example.com:99999/", "MALFORMED_URL"],
      ["https://example.com:80:80/", "MALFORMED_URL"],
      ["https://example..com/", "MALFORMED_URL"],
      ["https://.example.com/", "MALFORMED_URL"],
      ["https://example.com../", "MALFORMED_URL"],
      ["https://-example.com/", "MALFORMED_URL"],
      ["https://example-.com/", "MALFORMED_URL"],
      ["https://sub.-bad.example.com/", "MALFORMED_URL"],
      ["https://sub.bad-.example.com/", "MALFORMED_URL"],
      ["https://" + "a".repeat(64) + ".example.com/", "MALFORMED_URL"],
      ["https://example.com/%zz", "MALFORMED_PERCENT_ENCODING"],
      ["https://example.com/abc%", "MALFORMED_PERCENT_ENCODING"],
      ["https://example.com/%2", "MALFORMED_PERCENT_ENCODING"],
      ["https://example.com/?q=%2g", "MALFORMED_PERCENT_ENCODING"],
      ["https://example.com/#%xy", "MALFORMED_PERCENT_ENCODING"],
      // Independently reproduced Stage 04-R numeric host bypasses + neighbours:
      ["http://%31%32%37.1/", "AMBIGUOUS_HOST"],
      ["http://%31%32%37.0.0.1/", "AMBIGUOUS_HOST"],
      ["http://127.1./", "AMBIGUOUS_HOST"],
      ["http://0x7f000001./", "AMBIGUOUS_HOST"],
      ["http://127.0.0.1./", "AMBIGUOUS_HOST"],
      ["http://１２７.１/", "AMBIGUOUS_HOST"],
      ["http://１２７.０.０.１/", "AMBIGUOUS_HOST"],
      ["http://127。0。0。1/", "AMBIGUOUS_HOST"],
      ["http://2130706433/", "AMBIGUOUS_HOST"],
      ["http://0x7f000001/", "AMBIGUOUS_HOST"],
      ["http://0x7f.0.0.1/", "AMBIGUOUS_HOST"],
      ["http://0177.0.0.1/", "AMBIGUOUS_HOST"],
      ["http://127.00.0.1/", "AMBIGUOUS_HOST"],
      ["http://127.1/", "AMBIGUOUS_HOST"],
      ["https://example.com/" + "a".repeat(RESOURCE_URL_MAX_BYTES), "TOO_LONG"],
    ];

    for (const [input, expectedCode] of invalid) {
      const res = validateAndNormalizeResourceUrl(input);
      expect(res.valid, `expected invalid for ${JSON.stringify(input)}`).toBe(false);
      if (!res.valid) {
        expect(res.code, `input=${JSON.stringify(input)}`).toBe(expectedCode);
      }
    }

    // Exact UTF-8 boundary: 2048 bytes accepted, 2049 bytes rejected.
    const prefix = "https://example.com/";
    const exact2048 = prefix + "a".repeat(RESOURCE_URL_MAX_BYTES - utf8ByteLength(prefix));
    expect(utf8ByteLength(exact2048)).toBe(RESOURCE_URL_MAX_BYTES);
    expect(validateAndNormalizeResourceUrl(exact2048).valid).toBe(true);
    expect(validateAndNormalizeResourceUrl(exact2048 + "a").valid).toBe(false);

    // Multibyte UTF-8 exceeding byte budget even when JS char length < 2048.
    const multibyte = prefix + "é".repeat(1025);
    expect(multibyte.length).toBeLessThan(RESOURCE_URL_MAX_BYTES);
    expect(utf8ByteLength(multibyte)).toBeGreaterThan(RESOURCE_URL_MAX_BYTES);
    expect(validateAndNormalizeResourceUrl(multibyte).valid).toBe(false);
  });
});

describe("validateOptionalResourceText", () => {
  it("handles null, trimming, empty-to-null, multiline control rules, and length caps", () => {
    expect(
      validateOptionalResourceText(null, RESOURCE_TITLE_MAX_LENGTH, {
        allowMultiline: false,
        fieldLabel: "Title",
      }),
    ).toEqual({ valid: true, value: null });
    expect(
      validateOptionalResourceText("   ", RESOURCE_TITLE_MAX_LENGTH, {
        allowMultiline: false,
        fieldLabel: "Title",
      }),
    ).toEqual({ valid: true, value: null });
    expect(
      validateOptionalResourceText("  Hello \nWorld  ", RESOURCE_TITLE_MAX_LENGTH, {
        allowMultiline: false,
        fieldLabel: "Title",
      }).valid,
    ).toBe(false);
    expect(
      validateOptionalResourceText("Line 1\nLine 2\tindented", RESOURCE_DESCRIPTION_MAX_LENGTH, {
        allowMultiline: true,
        fieldLabel: "Description",
      }),
    ).toEqual({ valid: true, value: "Line 1\nLine 2\tindented" });
    expect(
      validateOptionalResourceText("Bad\u0007desc", RESOURCE_DESCRIPTION_MAX_LENGTH, {
        allowMultiline: true,
        fieldLabel: "Description",
      }).valid,
    ).toBe(false);
    expect(
      validateOptionalResourceText("Bad\uD800surrogate", RESOURCE_TITLE_MAX_LENGTH, {
        allowMultiline: false,
        fieldLabel: "Title",
      }).valid,
    ).toBe(false);
    expect(
      validateOptionalResourceText(
        "a".repeat(RESOURCE_TITLE_MAX_LENGTH + 1),
        RESOURCE_TITLE_MAX_LENGTH,
        {
          allowMultiline: false,
          fieldLabel: "Title",
        },
      ).valid,
    ).toBe(false);
  });
});

describe("resource Zod contracts & log path sanitizer", () => {
  it("accepts URL-only creation and rejects mass-assignment & deferred fields", () => {
    expect(createResourceRequestSchema.safeParse({ url: "https://example.com" }).success).toBe(
      true,
    );
    for (const forbiddenKey of [
      "userId",
      "id",
      "version",
      "processingStatus",
      "archivedAt",
      "createdAt",
      "updatedAt",
      "aiTitle",
      "notes",
      "reminders",
      "tags",
      "categories",
    ]) {
      const parsed = createResourceRequestSchema.safeParse({
        url: "https://example.com",
        [forbiddenKey]: "injected",
      });
      expect(parsed.success, `should reject ${forbiddenKey}`).toBe(false);
    }
  });

  it("enforces PATCH expectedVersion, non-empty updates, strict status enum, and pagination bounds", () => {
    expect(updateResourceRequestSchema.safeParse({ expectedVersion: 1 }).success).toBe(false);
    expect(
      updateResourceRequestSchema.safeParse({ expectedVersion: 0, isFavourite: true }).success,
    ).toBe(false);
    expect(
      updateResourceRequestSchema.safeParse({ expectedVersion: 1, status: "completed" }).success,
    ).toBe(false);
    expect(updateResourceRequestSchema.safeParse({ expectedVersion: 1, title: null }).success).toBe(
      true,
    );
    expect(
      updateResourceRequestSchema.safeParse({ expectedVersion: 1, userId: "evil" }).success,
    ).toBe(false);

    expect(listResourcesQuerySchema.parse({})).toEqual({ sort: "newest", limit: 25 });
    expect(listResourcesQuerySchema.safeParse({ limit: 0 }).success).toBe(false);
    expect(listResourcesQuerySchema.safeParse({ limit: 101 }).success).toBe(false);
    expect(listResourcesQuerySchema.safeParse({ sort: "asc" }).success).toBe(false);
  });

  it("sanitizes resource routes strictly to static templates in logs", () => {
    expect(sanitizeRequestPathForLog("/api/resources?limit=10&cursor=SECRET_CURSOR")).toBe(
      "/api/resources",
    );
    expect(sanitizeRequestPathForLog("/api/resources/123e4567-e89b-12d3-a456-426614174000")).toBe(
      "/api/resources/:resourceId",
    );
    expect(sanitizeRequestPathForLog("/api/resources/bulk")).toBe("/api/resources/bulk");
    expect(sanitizeRequestPathForLog("/api/categories?limit=10")).toBe("/api/categories");
    expect(sanitizeRequestPathForLog("/api/categories/123e4567-e89b-12d3-a456-426614174000")).toBe(
      "/api/categories/:categoryId",
    );
    expect(sanitizeRequestPathForLog("/api/tags?limit=10")).toBe("/api/tags");
    expect(sanitizeRequestPathForLog("/api/tags/123e4567-e89b-12d3-a456-426614174000")).toBe(
      "/api/tags/:tagId",
    );
  });
});
