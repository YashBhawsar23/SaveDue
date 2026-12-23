import { describe, expect, it } from "vitest";
import { listResourcesQuerySchema } from "./resources.js";
import {
  SEARCH_QUERY_MAX_BYTES,
  SEARCH_QUERY_MAX_CODE_POINTS,
  SEARCH_QUERY_MAX_TERMS,
  SEARCH_TAG_FILTER_MAX,
  escapeLikeLiteral,
  hasSearchableLexeme,
  isUrlLikeSearchTerm,
  isValidCalendarDate,
  localDateExclusiveEndToUtc,
  localDateMidnightToUtc,
  nextCalendarDate,
  normalizeSearchQuery,
  parseTagIdsFilter,
} from "./search-validation.js";

describe("Stage 07 shared search validation", () => {
  it("normalises whitespace, Unicode NFC, deduplicates terms, and handles blank/punctuation-only input", () => {
    expect(normalizeSearchQuery("   ")).toEqual({
      valid: true,
      normalized: "",
      terms: [],
      hasSearchableLexemes: false,
    });
    expect(normalizeSearchQuery("!!! --- ...")).toEqual({
      valid: true,
      normalized: "!!! --- ...",
      terms: ["!!!", "---", "..."],
      hasSearchableLexemes: false,
    });
    expect(normalizeSearchQuery("  OWASP   csrf  owasp  Security  ")).toEqual({
      valid: true,
      normalized: "OWASP csrf owasp Security",
      terms: ["OWASP", "csrf", "Security"],
      hasSearchableLexemes: true,
    });
    // Non-Latin Unicode (Devanagari / Japanese) recognised as searchable lexemes.
    expect(normalizeSearchQuery("सुरक्षा 日本語")).toMatchObject({
      valid: true,
      hasSearchableLexemes: true,
      terms: ["सुरक्षा", "日本語"],
    });
  });

  it("enforces code-point, UTF-8 byte, term-count, and control-character limits without echoing input", () => {
    expect(normalizeSearchQuery("a".repeat(SEARCH_QUERY_MAX_CODE_POINTS)).valid).toBe(true);
    const tooLongChars = normalizeSearchQuery("a".repeat(SEARCH_QUERY_MAX_CODE_POINTS + 1));
    expect(tooLongChars.valid).toBe(false);

    // 4-byte emoji: 201 * 4 > 800 bytes and > 200 code points; 200 emoji = 800 bytes exactly.
    expect(normalizeSearchQuery("😀".repeat(200)).valid).toBe(true);
    const tooLongBytes = normalizeSearchQuery(
      "あ".repeat(Math.floor(SEARCH_QUERY_MAX_BYTES / 3) + 1),
    );
    expect(tooLongBytes.valid).toBe(false);

    const tooManyTerms = normalizeSearchQuery(
      Array.from({ length: SEARCH_QUERY_MAX_TERMS + 1 }, (_, i) => `t${i}`).join(" "),
    );
    expect(tooManyTerms.valid).toBe(false);

    expect(normalizeSearchQuery("hello\x00world").valid).toBe(false);
    expect(normalizeSearchQuery("hello\nworld").valid).toBe(false);
    expect(normalizeSearchQuery("bad\uD800surrogate").valid).toBe(false);
  });

  it("escapes LIKE/ILIKE wildcards and detects URL-like and searchable lexeme terms", () => {
    expect(escapeLikeLiteral("100%_a\\b")).toBe("100\\%\\_a\\\\b");
    expect(isUrlLikeSearchTerm("example.com/docs?a=1")).toBe(true);
    expect(isUrlLikeSearchTerm("security")).toBe(false);
    expect(hasSearchableLexeme("OWASP")).toBe(true);
    expect(hasSearchableLexeme("!")).toBe(false);
    expect(hasSearchableLexeme("---")).toBe(false);
  });

  it("validates Gregorian calendar dates and DST-safe local midnight/end boundaries across edge cases", () => {
    expect(isValidCalendarDate("2024-02-29")).toBe(true);
    expect(isValidCalendarDate("2026-02-29")).toBe(false);
    expect(isValidCalendarDate("2026-13-01")).toBe(false);
    expect(isValidCalendarDate("2026-04-31")).toBe(false);
    expect(isValidCalendarDate("2026-4-1")).toBe(false);
    expect(isValidCalendarDate("1969-12-31")).toBe(false);
    expect(isValidCalendarDate("2100-12-31")).toBe(true);
    expect(isValidCalendarDate("2101-01-01")).toBe(false);
    expect(nextCalendarDate("2026-12-31")).toBe("2027-01-01");
    expect(nextCalendarDate("2100-12-31")).toBe("2101-01-01");

    // UTC midnight
    expect(localDateMidnightToUtc("2026-06-15", "UTC").toISOString()).toBe(
      "2026-06-15T00:00:00.000Z",
    );
    // Asia/Kolkata (UTC+05:30 fixed non-hour offset)
    expect(localDateMidnightToUtc("2026-06-16", "Asia/Kolkata").toISOString()).toBe(
      "2026-06-15T18:30:00.000Z",
    );
    // Asia/Kathmandu (UTC+05:45 fixed non-hour offset)
    expect(localDateMidnightToUtc("2026-06-16", "Asia/Kathmandu").toISOString()).toBe(
      "2026-06-15T18:15:00.000Z",
    );
    // Australia/Lord_Howe (30-minute DST transition)
    expect(localDateMidnightToUtc("2026-04-05", "Australia/Lord_Howe").toISOString()).toBe(
      "2026-04-04T13:00:00.000Z",
    );
    expect(localDateMidnightToUtc("2026-04-06", "Australia/Lord_Howe").toISOString()).toBe(
      "2026-04-05T13:30:00.000Z",
    );
    expect(localDateMidnightToUtc("2026-10-04", "Australia/Lord_Howe").toISOString()).toBe(
      "2026-10-03T13:30:00.000Z",
    );
    expect(localDateMidnightToUtc("2026-10-05", "Australia/Lord_Howe").toISOString()).toBe(
      "2026-10-04T13:00:00.000Z",
    );
    // America/New_York EST (UTC-5) in winter vs EDT (UTC-4) in summer
    expect(localDateMidnightToUtc("2026-01-15", "America/New_York").toISOString()).toBe(
      "2026-01-15T05:00:00.000Z",
    );
    expect(localDateMidnightToUtc("2026-07-15", "America/New_York").toISOString()).toBe(
      "2026-07-15T04:00:00.000Z",
    );
    // Spring-forward day (2026-03-08) midnight is EST (UTC-5), next day (2026-03-09) is EDT (UTC-4)
    expect(localDateMidnightToUtc("2026-03-08", "America/New_York").toISOString()).toBe(
      "2026-03-08T05:00:00.000Z",
    );
    expect(localDateMidnightToUtc("2026-03-09", "America/New_York").toISOString()).toBe(
      "2026-03-09T04:00:00.000Z",
    );
    // Fall-back day (2026-11-01) midnight is EDT (UTC-4), next day (2026-11-02) is EST (UTC-5)
    expect(localDateMidnightToUtc("2026-11-01", "America/New_York").toISOString()).toBe(
      "2026-11-01T04:00:00.000Z",
    );
    expect(localDateMidnightToUtc("2026-11-02", "America/New_York").toISOString()).toBe(
      "2026-11-02T05:00:00.000Z",
    );
    // Skipped midnight (spring-forward at 00:00): resolves to first valid instant of requested day
    expect(localDateMidnightToUtc("2018-11-04", "America/Sao_Paulo").toISOString()).toBe(
      "2018-11-04T03:00:00.000Z",
    );
    expect(localDateMidnightToUtc("2024-09-08", "America/Santiago").toISOString()).toBe(
      "2024-09-08T04:00:00.000Z",
    );
    // Skipped entire calendar day (Pacific/Apia 2011-12-30): [start, end) is empty and never selects Dec 29
    const apiaStart = localDateMidnightToUtc("2011-12-30", "Pacific/Apia");
    const apiaEnd = localDateExclusiveEndToUtc("2011-12-30", "Pacific/Apia");
    expect(apiaStart.toISOString()).toBe("2011-12-30T10:00:00.000Z");
    expect(apiaEnd.toISOString()).toBe("2011-12-30T10:00:00.000Z");
    expect(apiaStart.getTime()).toBe(apiaEnd.getTime());
    expect(localDateMidnightToUtc("2011-12-29", "Pacific/Apia").toISOString()).toBe(
      "2011-12-29T10:00:00.000Z",
    );
    expect(localDateExclusiveEndToUtc("2011-12-31", "Pacific/Apia").toISOString()).toBe(
      "2011-12-31T10:00:00.000Z",
    );
    // Ambiguous midnight (America/Havana 2024-11-03 01:00 -> 00:00): picks earliest instant (04:00Z, not 05:00Z)
    expect(localDateMidnightToUtc("2024-11-03", "America/Havana").toISOString()).toBe(
      "2024-11-03T04:00:00.000Z",
    );
    // Maximum supported API date (2100-12-31) exclusive upper bound succeeds without throwing
    expect(localDateMidnightToUtc("2100-12-31", "UTC").toISOString()).toBe(
      "2100-12-31T00:00:00.000Z",
    );
    expect(localDateExclusiveEndToUtc("2100-12-31", "UTC").toISOString()).toBe(
      "2101-01-01T00:00:00.000Z",
    );
    expect(localDateExclusiveEndToUtc("2100-12-31", "America/New_York").toISOString()).toBe(
      "2101-01-01T05:00:00.000Z",
    );
    expect(() => localDateMidnightToUtc("2101-01-01", "UTC")).toThrow();
  });

  it("canonicalises tagIds and rejects malformed or excessive tag lists", () => {
    const u1 = "11111111-1111-4111-8111-111111111111";
    const u2 = "22222222-2222-4222-8222-222222222222";
    expect(parseTagIdsFilter(`${u2.toUpperCase()}, ${u1}, ${u2}`)).toEqual({
      valid: true,
      tagIds: [u1, u2],
    });
    expect(parseTagIdsFilter("not-a-uuid").valid).toBe(false);
    expect(parseTagIdsFilter("").valid).toBe(false);

    const tooMany = Array.from(
      { length: SEARCH_TAG_FILTER_MAX + 1 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    ).join(",");
    expect(parseTagIdsFilter(tooMany).valid).toBe(false);
  });

  it("validates listResourcesQuerySchema strictly including boolean 'false', unknown params, and reversed dates", () => {
    const ok = listResourcesQuerySchema.parse({
      q: "owasp",
      categoryId: "uncategorised",
      tagIds: "22222222-2222-4222-8222-222222222222,11111111-1111-4111-8111-111111111111",
      status: "active",
      isFavourite: "false",
      processingStatus: "manual",
      savedFrom: "2026-01-01",
      savedTo: "2026-01-31",
      sort: "title-asc",
      limit: "25",
    });
    expect(ok.isFavourite).toBe(false);
    expect(ok.tagIds).toEqual([
      "11111111-1111-4111-8111-111111111111",
      "22222222-2222-4222-8222-222222222222",
    ]);

    expect(listResourcesQuerySchema.safeParse({ unknownParam: "x" }).success).toBe(false);
    expect(listResourcesQuerySchema.safeParse({ isFavourite: "yes" }).success).toBe(false);
    expect(listResourcesQuerySchema.safeParse({ sort: "reminders" }).success).toBe(false);
    expect(listResourcesQuerySchema.safeParse({ processingStatus: "completed" }).success).toBe(
      false,
    );
    expect(listResourcesQuerySchema.safeParse({ limit: "101" }).success).toBe(false);
    expect(listResourcesQuerySchema.safeParse({ limit: "2.5" }).success).toBe(false);
    expect(
      listResourcesQuerySchema.safeParse({ savedFrom: "2026-02-10", savedTo: "2026-02-01" })
        .success,
    ).toBe(false);
  });
});
