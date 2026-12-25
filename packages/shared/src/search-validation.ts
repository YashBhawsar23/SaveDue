/**
 * Pure, Zod-free, browser-safe validation and normalisation helpers for
 * Stage 07 server-side search, filters, sorting, and saved-date ranges.
 *
 * Security notes:
 * - Zero Node-only imports; safe to import directly from `apps/web`.
 * - Enforces identical query length, byte, term-count, tag-cardinality, and
 *   calendar-date limits on both frontend and backend.
 * - Uses `Intl.DateTimeFormat` for DST-safe local-midnight to UTC conversion
 *   without external date libraries or SQL timezone string interpolation.
 */

export const SEARCH_QUERY_MAX_CODE_POINTS = 200;
export const SEARCH_QUERY_MAX_BYTES = 800;
export const SEARCH_QUERY_MAX_TERMS = 20;
export const SEARCH_TAG_FILTER_MAX = 20;
export const SEARCH_DATE_MIN_YEAR = 1970;
export const SEARCH_DATE_MAX_YEAR = 2100;
export const SEARCH_DATE_MIN = "1970-01-01";
export const SEARCH_DATE_MAX = "2100-12-31";
export const UNCATEGORISED_FILTER_VALUE = "uncategorised";

export const RESOURCE_SORT_VALUES = [
  "newest",
  "oldest",
  "updated",
  "title-asc",
  "title-desc",
  "reminder-asc",
] as const;

export type ResourceSort = (typeof RESOURCE_SORT_VALUES)[number];

export const DEFAULT_RESOURCE_SORT: ResourceSort = "newest";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const SEARCHABLE_CHAR_RE = /[\p{L}\p{N}]/u;
const URL_LIKE_TERM_RE = /[./:?&=\-_#%@]/;

const utf8Encoder = new TextEncoder();

function countUnicodeCodePoints(value: string): number {
  let count = 0;
  for (const _ of value) {
    void _;
    count += 1;
  }
  return count;
}

function hasUnpairedSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
      } else {
        return true;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export type NormalizedSearchQuery =
  | {
      valid: true;
      /** Empty string means "no search filter applied". */
      normalized: string;
      /** Deduplicated whitespace-separated terms preserving first-seen order. */
      terms: string[];
      /** True iff `normalized` contains at least one Unicode letter or digit. */
      hasSearchableLexemes: boolean;
    }
  | {
      valid: false;
      error: string;
    };

/**
 * Normalises and strictly bounds a user-supplied search string without ever
 * echoing raw search text in validation error messages.
 */
export function normalizeSearchQuery(raw: string): NormalizedSearchQuery {
  if (typeof raw !== "string") {
    return { valid: false, error: "Search query must be text." };
  }
  if (hasUnpairedSurrogate(raw)) {
    return { valid: false, error: "Search query contains invalid Unicode characters." };
  }
  if (hasControlChars(raw)) {
    return { valid: false, error: "Search query must not contain control characters." };
  }

  const normalized = raw.normalize("NFC").trim().replace(/\s+/g, " ");
  if (normalized.length === 0) {
    return { valid: true, normalized: "", terms: [], hasSearchableLexemes: false };
  }

  if (countUnicodeCodePoints(normalized) > SEARCH_QUERY_MAX_CODE_POINTS) {
    return {
      valid: false,
      error: `Search query must be ${SEARCH_QUERY_MAX_CODE_POINTS} characters or fewer.`,
    };
  }
  if (utf8Encoder.encode(normalized).byteLength > SEARCH_QUERY_MAX_BYTES) {
    return {
      valid: false,
      error: `Search query must be ${SEARCH_QUERY_MAX_BYTES} UTF-8 bytes or fewer.`,
    };
  }

  const rawTerms = normalized.split(" ").filter((t) => t.length > 0);
  if (rawTerms.length > SEARCH_QUERY_MAX_TERMS) {
    return {
      valid: false,
      error: `Search query must contain at most ${SEARCH_QUERY_MAX_TERMS} terms.`,
    };
  }

  // Deduplicate case-insensitively while preserving original order for URL fallback matching.
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const term of rawTerms) {
    const key = term.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      terms.push(term);
    }
  }

  return {
    valid: true,
    normalized,
    terms,
    hasSearchableLexemes: SEARCHABLE_CHAR_RE.test(normalized),
  };
}

/**
 * Escapes `\`, `%`, and `_` for safe parameterised PostgreSQL `ILIKE ... ESCAPE '\'`.
 */
export function escapeLikeLiteral(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

/**
 * True when a search term contains at least one Unicode letter or digit.
 */
export function hasSearchableLexeme(term: string): boolean {
  return SEARCHABLE_CHAR_RE.test(term);
}

/**
 * True when a search term contains URL-significant punctuation (dot, slash, colon, etc.)
 * that benefits from the bounded escaped literal URL substring fallback.
 */
export function isUrlLikeSearchTerm(term: string): boolean {
  return URL_LIKE_TERM_RE.test(term);
}

function parseGregorianDateParts(
  ymd: string,
  minYear: number,
  maxYear: number,
): { year: number; month: number; day: number } | null {
  const match = YMD_RE.exec(ymd);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < minYear || year > maxYear) return null;
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > 31) return null;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

/**
 * Validates a strict user-facing Gregorian calendar date in `YYYY-MM-DD` format
 * within the supported inclusive range `1970-01-01`..`2100-12-31`.
 * Rejects impossible dates such as `2026-02-29`, `2026-02-30`, or `2026-13-01`.
 */
export function isValidCalendarDate(ymd: string): boolean {
  return parseGregorianDateParts(ymd, SEARCH_DATE_MIN_YEAR, SEARCH_DATE_MAX_YEAR) !== null;
}

/**
 * Returns the next calendar day (`YYYY-MM-DD`) for exclusive upper date bounds.
 */
export function nextCalendarDate(ymd: string): string {
  const match = YMD_RE.exec(ymd);
  if (!match) throw new Error("Invalid calendar date.");
  const d = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + 1));
  const y = String(d.getUTCFullYear()).padStart(4, "0");
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

const DATE_FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();
const MAX_DATE_FORMATTER_CACHE = 64;

function getLocalDateFormatter(timeZone: string): Intl.DateTimeFormat {
  const cached = DATE_FORMATTER_CACHE.get(timeZone);
  if (cached) return cached;
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  if (DATE_FORMATTER_CACHE.size >= MAX_DATE_FORMATTER_CACHE) {
    const oldestKey = DATE_FORMATTER_CACHE.keys().next().value;
    if (oldestKey !== undefined) DATE_FORMATTER_CACHE.delete(oldestKey);
  }
  DATE_FORMATTER_CACHE.set(timeZone, formatter);
  return formatter;
}

function formatLocalYmd(formatter: Intl.DateTimeFormat, utcMs: number): string {
  const parts = formatter.formatToParts(new Date(utcMs));
  let y = 0;
  let m = 0;
  let d = 0;
  for (const part of parts) {
    if (part.type === "year") y = Number(part.value);
    else if (part.type === "month") m = Number(part.value);
    else if (part.type === "day") d = Number(part.value);
  }
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function resolveLocalDayStartUtc(
  ymd: string,
  timeZone: string,
  allowExclusiveSentinel: boolean,
): Date {
  const isSentinel = allowExclusiveSentinel && ymd === "2101-01-01";
  const parts = isSentinel
    ? { year: 2101, month: 1, day: 1 }
    : parseGregorianDateParts(ymd, SEARCH_DATE_MIN_YEAR, SEARCH_DATE_MAX_YEAR);
  if (!parts) {
    throw new Error("Invalid calendar date.");
  }

  const formatter = getLocalDateFormatter(timeZone);
  const centerUtcSec = Math.floor(Date.UTC(parts.year, parts.month - 1, parts.day) / 1000);
  // Wide +/-26h window covers every IANA UTC offset (including historical extremes and DST).
  const windowStartSec = centerUtcSec - 26 * 3600;
  const windowEndSec = centerUtcSec + 26 * 3600;
  const stepSec = 15 * 60; // 15-minute coarse scan handles non-hour and non-monotonic fall-backs.

  let bracketStart = windowStartSec;
  let bracketEnd = windowEndSec;
  let found = false;

  for (let sec = windowStartSec + stepSec; sec <= windowEndSec; sec += stepSec) {
    const localYmd = formatLocalYmd(formatter, sec * 1000);
    if (localYmd >= ymd) {
      bracketStart = sec - stepSec;
      bracketEnd = sec;
      found = true;
      break;
    }
  }

  if (!found) {
    // Fallback if a timezone ever exceeded +/-26h (should not occur for IANA zones).
    return new Date(centerUtcSec * 1000);
  }

  // Binary search within the single 15-minute bracket to find the exact earliest second
  // whose local calendar date in `timeZone` is >= `ymd`.
  let lo = bracketStart;
  let hi = bracketEnd;
  while (lo + 1 < hi) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (formatLocalYmd(formatter, mid * 1000) >= ymd) {
      hi = mid;
    } else {
      lo = mid;
    }
  }

  return new Date(hi * 1000);
}

/**
 * Converts a local wall-clock calendar date (`YYYY-MM-DD`) in an IANA timezone into
 * the earliest UTC `Date` instant whose local calendar date is `>= ymd`.
 *
 * Semantics:
 * - Ordinary dates resolve to exact local midnight (`00:00:00`).
 * - Ambiguous midnight (fall-back repeated hour) resolves to the earliest occurrence.
 * - Skipped midnight (spring-forward gap at `00:00`, e.g. Sao Paulo 2018-11-04 or
 *   Santiago 2024-09-08) resolves to the first valid instant of the requested local day.
 * - A completely skipped calendar day (e.g. Pacific/Apia 2011-12-30) resolves to the
 *   start of the next existing local day so `[start(d), start(d+1))` is empty and never
 *   selects the previous local calendar day.
 */
export function localDateMidnightToUtc(ymd: string, timeZone: string): Date {
  return resolveLocalDayStartUtc(ymd, timeZone, false);
}

/**
 * Converts an inclusive user-supplied `savedTo` calendar date (`1970-01-01`..`2100-12-31`)
 * into its exclusive UTC upper bound (`start of next local day`), cleanly supporting
 * the maximum allowed API date `2100-12-31` (`2101-01-01` exclusive boundary).
 */
export function localDateExclusiveEndToUtc(ymd: string, timeZone: string): Date {
  if (!isValidCalendarDate(ymd)) {
    throw new Error("Invalid calendar date.");
  }
  return resolveLocalDayStartUtc(nextCalendarDate(ymd), timeZone, true);
}

/**
 * Parses and canonicalises a comma-separated `tagIds` query parameter.
 * Deduplicates, lowercases, sorts ascending, and enforces `SEARCH_TAG_FILTER_MAX`.
 */
export function parseTagIdsFilter(
  raw: string,
): { valid: true; tagIds: string[] } | { valid: false; error: string } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { valid: false, error: "tagIds must not be empty." };
  }
  const parts = trimmed.split(",").map((p) => p.trim());
  const unique = new Set<string>();
  for (const part of parts) {
    if (!UUID_RE.test(part)) {
      return { valid: false, error: "Each tagId must be a valid UUID." };
    }
    unique.add(part.toLowerCase());
  }
  if (unique.size > SEARCH_TAG_FILTER_MAX) {
    return {
      valid: false,
      error: `At most ${SEARCH_TAG_FILTER_MAX} tags may be filtered at once.`,
    };
  }
  return { valid: true, tagIds: Array.from(unique).sort() };
}

export function isValidResourceSort(value: string): value is ResourceSort {
  return (RESOURCE_SORT_VALUES as readonly string[]).includes(value);
}

export function isValidUuid(value: string): boolean {
  return UUID_RE.test(value);
}
