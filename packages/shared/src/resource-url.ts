/**
 * Pure, Zod-free, browser-safe URL validation and conservative normalisation
 * helpers for Stage 04 save-first resource management.
 *
 * Security notes:
 * - Zero outbound network requests, zero DNS lookups, zero redirects.
 * - Syntactic acceptance does NOT classify a URL as safe to fetch; full SSRF,
 *   private-IP, DNS-rebinding, and redirect-hop protections are mandatory in Stage 09.
 * - Uses `TextEncoder` for exact UTF-8 byte-length bounds without Node-only imports.
 */

export const RESOURCE_URL_MAX_BYTES = 2048;
export const RESOURCE_TITLE_MAX_LENGTH = 300;
export const RESOURCE_DESCRIPTION_MAX_LENGTH = 5000;
export const RESOURCE_LIST_DEFAULT_LIMIT = 25;
export const RESOURCE_LIST_MAX_LIMIT = 100;
export const RESOURCE_CURSOR_MAX_LENGTH = 512;

export type ResourceUrlValidationErrorCode =
  | "INVALID_TYPE"
  | "EMPTY"
  | "INVALID_UNICODE"
  | "CONTROL_CHARS"
  | "BACKSLASH"
  | "UNSUPPORTED_SCHEME"
  | "RELATIVE_OR_MISSING_SCHEME"
  | "EMBEDDED_CREDENTIALS"
  | "MALFORMED_URL"
  | "MALFORMED_PERCENT_ENCODING"
  | "AMBIGUOUS_HOST"
  | "TOO_LONG";

export type ResourceUrlValidationResult =
  | {
      valid: true;
      originalUrl: string;
      normalisedUrl: string;
    }
  | {
      valid: false;
      code: ResourceUrlValidationErrorCode;
      error: string;
    };

const utf8Encoder = new TextEncoder();

export function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).byteLength;
}

function hasUnpairedSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        i++;
      } else {
        return true;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function hasControlChars(value: string, allowNewlinesAndTabs = false): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (allowNewlinesAndTabs && (code === 0x09 || code === 0x0a || code === 0x0d)) {
      continue;
    }
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function extractRawAuthority(trimmedUrl: string): string {
  const afterScheme = trimmedUrl.slice(trimmedUrl.indexOf("://") + 3);
  let end = afterScheme.length;
  for (const sep of ["/", "?", "#"]) {
    const idx = afterScheme.indexOf(sep);
    if (idx >= 0 && idx < end) {
      end = idx;
    }
  }
  return afterScheme.slice(0, end);
}

interface ParsedRawAuthority {
  valid: true;
  host: string;
  isIpv6Bracketed: boolean;
}

function parseRawAuthorityHost(
  rawAuthority: string,
): ParsedRawAuthority | { valid: false; code: ResourceUrlValidationErrorCode; error: string } {
  if (!rawAuthority) {
    return { valid: false, code: "MALFORMED_URL", error: "URL is missing a hostname." };
  }
  if (rawAuthority.includes("@")) {
    return {
      valid: false,
      code: "EMBEDDED_CREDENTIALS",
      error: "URLs with embedded usernames or passwords are not permitted.",
    };
  }
  // Reject percent-encoded bytes inside the authority (prevents e.g. `http://%31%32%37.1/`).
  if (rawAuthority.includes("%")) {
    return {
      valid: false,
      code: "AMBIGUOUS_HOST",
      error: "URL host must not contain percent-encoded characters.",
    };
  }

  if (rawAuthority.startsWith("[")) {
    const closeIdx = rawAuthority.indexOf("]");
    if (closeIdx <= 1) {
      return { valid: false, code: "MALFORMED_URL", error: "URL contains an invalid IPv6 host." };
    }
    const afterBracket = rawAuthority.slice(closeIdx + 1);
    if (afterBracket.length > 0) {
      if (!afterBracket.startsWith(":")) {
        return { valid: false, code: "MALFORMED_URL", error: "URL contains an invalid IPv6 host." };
      }
      const portStr = afterBracket.slice(1);
      if (portStr.length === 0) {
        return { valid: false, code: "MALFORMED_URL", error: "URL contains an empty port." };
      }
      if (!/^\d+$/.test(portStr)) {
        return { valid: false, code: "MALFORMED_URL", error: "URL contains an invalid port." };
      }
    }
    return {
      valid: true,
      host: rawAuthority.slice(0, closeIdx + 1),
      isIpv6Bracketed: true,
    };
  }

  if (rawAuthority.includes("[") || rawAuthority.includes("]")) {
    return { valid: false, code: "MALFORMED_URL", error: "URL contains an invalid hostname." };
  }

  const colonIdx = rawAuthority.indexOf(":");
  if (colonIdx >= 0) {
    if (rawAuthority.indexOf(":", colonIdx + 1) >= 0) {
      return { valid: false, code: "MALFORMED_URL", error: "URL contains an invalid port." };
    }
    const portStr = rawAuthority.slice(colonIdx + 1);
    if (portStr.length === 0) {
      return { valid: false, code: "MALFORMED_URL", error: "URL contains an empty port." };
    }
    if (!/^\d+$/.test(portStr)) {
      return { valid: false, code: "MALFORMED_URL", error: "URL contains an invalid port." };
    }
    return {
      valid: true,
      host: rawAuthority.slice(0, colonIdx),
      isIpv6Bracketed: false,
    };
  }

  return { valid: true, host: rawAuthority, isIpv6Bracketed: false };
}

function isCanonicalIpv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d*)$/.test(part)) return false;
    const num = Number(part);
    if (!Number.isInteger(num) || num < 0 || num > 255) return false;
  }
  return true;
}

function isAmbiguousNumericIpv4Host(rawHost: string): boolean {
  // Normalise fullwidth/compatibility characters and dot separators only for detection.
  const candidate = rawHost
    .normalize("NFKC")
    .replace(/[\u3002\uFF0E\uFF61]/g, ".")
    .replace(/\.+$/, "");

  if (!candidate) return true;

  // Reject single-integer decimal (e.g. `2130706433`) or hex (`0x7f000001`).
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(candidate)) {
    return true;
  }
  const labels = candidate.split(".");
  if (
    labels.length >= 2 &&
    labels.length <= 4 &&
    labels.every((label) => /^(?:0x[0-9a-f]+|\d+)$/i.test(label))
  ) {
    if (labels.length < 4) {
      return true;
    }
    for (const label of labels) {
      if (/^0x/i.test(label) || (label.length > 1 && label.startsWith("0"))) {
        return true;
      }
    }
    // Reject trailing dots on IPv4 literals (e.g. `127.0.0.1.`).
    if (rawHost.endsWith(".")) {
      return true;
    }
  }
  return false;
}

function hasValidDomainLabels(asciiHostname: string): boolean {
  if (!asciiHostname) return false;
  // Allow a single trailing root dot on non-numeric DNS FQDNs; reject multiple trailing dots or leading dots.
  if (asciiHostname.startsWith(".") || asciiHostname.endsWith("..")) {
    return false;
  }
  const hostWithoutRootDot = asciiHostname.endsWith(".")
    ? asciiHostname.slice(0, -1)
    : asciiHostname;
  if (!hostWithoutRootDot || hostWithoutRootDot.length > 253) {
    return false;
  }
  const labels = hostWithoutRootDot.split(".");
  for (const label of labels) {
    if (label.length === 0 || label.length > 63) {
      return false;
    }
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)) {
      return false;
    }
  }
  return true;
}

const MALFORMED_PERCENT_ESCAPE_RE = /%(?![0-9a-fA-F]{2})/;

/**
 * Validates and conservatively normalises a user-submitted resource URL.
 *
 * Normalises (via WHATWG `URL`):
 * - Scheme casing (`HTTPS://` -> `https://`)
 * - Host casing (`Example.COM` -> `example.com`)
 * - IDN hostname Punycode representation
 * - Default ports (`:80` for `http:`, `:443` for `https:`)
 * - Empty path to root slash (`https://example.com` -> `https://example.com/`)
 * - Standard WHATWG dot-segment resolution (`/a/b/../c` -> `/a/c`)
 *
 * Preserves intentionally to avoid false duplicate detection:
 * - HTTP vs HTTPS
 * - `www.` subdomain
 * - Non-default ports
 * - Case-sensitive paths
 * - Trailing slashes on non-root paths (`/article` vs `/article/`)
 * - Query parameter order, values, and repeated keys
 * - Encoded reserved characters
 * - Meaningful non-empty fragments (`#section-one` vs `#section-two`)
 */
export function validateAndNormalizeResourceUrl(raw: unknown): ResourceUrlValidationResult {
  if (typeof raw !== "string") {
    return { valid: false, code: "INVALID_TYPE", error: "URL must be a string." };
  }

  // Reject unpaired UTF-16 surrogates before any encoding/parsing so invalid
  // Unicode sequences never silently become replacement characters (U+FFFD).
  if (hasUnpairedSurrogate(raw)) {
    return {
      valid: false,
      code: "INVALID_UNICODE",
      error: "URL must contain only valid Unicode characters.",
    };
  }

  // Reject forbidden control characters (including leading/trailing CR, LF, TAB, NUL)
  // BEFORE trimming ordinary surrounding ASCII spaces.
  if (hasControlChars(raw, false)) {
    return {
      valid: false,
      code: "CONTROL_CHARS",
      error: "URL must not contain control characters or null bytes.",
    };
  }

  // Trim only ordinary surrounding ASCII space characters (U+0020).
  const originalUrl = raw.replace(/^ +| +$/g, "");
  if (originalUrl.length === 0) {
    return { valid: false, code: "EMPTY", error: "URL is required." };
  }

  if (utf8ByteLength(originalUrl) > RESOURCE_URL_MAX_BYTES) {
    return {
      valid: false,
      code: "TOO_LONG",
      error: `URL must not exceed ${RESOURCE_URL_MAX_BYTES} UTF-8 bytes.`,
    };
  }

  if (originalUrl.includes("\\")) {
    return {
      valid: false,
      code: "BACKSLASH",
      error: "URL must not contain backslash characters.",
    };
  }

  // Reject protocol-relative (`//example.com`), relative (`/path`), or missing scheme (`example.com`).
  if (originalUrl.startsWith("//") || !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(originalUrl)) {
    return {
      valid: false,
      code: "RELATIVE_OR_MISSING_SCHEME",
      error: "URL must be an absolute http:// or https:// URL.",
    };
  }

  if (!/^https?:\/\//i.test(originalUrl)) {
    return {
      valid: false,
      code: "UNSUPPORTED_SCHEME",
      error: "Only http:// and https:// URLs are supported.",
    };
  }

  // Reject embedded whitespace inside the URL to prevent parser reinterpretation.
  if (/\s/.test(originalUrl)) {
    return {
      valid: false,
      code: "MALFORMED_URL",
      error: "URL must not contain embedded whitespace.",
    };
  }

  // Parse and strictly validate the raw authority before invoking WHATWG URL.
  const rawAuthority = extractRawAuthority(originalUrl);
  const authorityCheck = parseRawAuthorityHost(rawAuthority);
  if (!authorityCheck.valid) {
    return authorityCheck;
  }

  // Reject ambiguous decimal/hex/octal/shorthand/fullwidth/trailing-dot IPv4 hosts.
  if (!authorityCheck.isIpv6Bracketed && isAmbiguousNumericIpv4Host(authorityCheck.host)) {
    return {
      valid: false,
      code: "AMBIGUOUS_HOST",
      error: "URL contains an ambiguous numeric hostname format.",
    };
  }

  // Reject malformed percent-escape sequences (`%zz`, trailing `%`, truncated `%2`)
  // across path, query, and fragment while preserving valid `%XX` escapes verbatim.
  if (MALFORMED_PERCENT_ESCAPE_RE.test(originalUrl)) {
    return {
      valid: false,
      code: "MALFORMED_PERCENT_ENCODING",
      error: "URL contains a malformed percent-encoded sequence.",
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(originalUrl);
  } catch {
    return { valid: false, code: "MALFORMED_URL", error: "Please enter a valid URL." };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      valid: false,
      code: "UNSUPPORTED_SCHEME",
      error: "Only http:// and https:// URLs are supported.",
    };
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return {
      valid: false,
      code: "EMBEDDED_CREDENTIALS",
      error: "URLs with embedded usernames or passwords are not permitted.",
    };
  }
  if (!parsed.hostname) {
    return { valid: false, code: "MALFORMED_URL", error: "URL is missing a hostname." };
  }

  // Post-parse canonical invariant: if WHATWG normalised the host to an IPv4
  // address, the raw submitted host must ALREADY have been that exact canonical
  // dotted-decimal IPv4 literal (blocks percent-encoding, Unicode digit folding,
  // ideographic dots, trailing dots, hex, octal, and shorthand IPv4 bypasses).
  if (!authorityCheck.isIpv6Bracketed) {
    if (isCanonicalIpv4(parsed.hostname)) {
      if (authorityCheck.host !== parsed.hostname) {
        return {
          valid: false,
          code: "AMBIGUOUS_HOST",
          error: "URL contains an ambiguous numeric hostname format.",
        };
      }
    } else if (!hasValidDomainLabels(parsed.hostname)) {
      return {
        valid: false,
        code: "MALFORMED_URL",
        error: "URL contains an invalid domain name.",
      };
    }
  }

  const normalisedUrl = parsed.toString();
  if (utf8ByteLength(normalisedUrl) > RESOURCE_URL_MAX_BYTES) {
    return {
      valid: false,
      code: "TOO_LONG",
      error: `Normalised URL must not exceed ${RESOURCE_URL_MAX_BYTES} UTF-8 bytes.`,
    };
  }

  return {
    valid: true,
    originalUrl,
    normalisedUrl,
  };
}

/**
 * Validates optional user-authored title or description fields.
 * - `null` explicitly clears the field.
 * - Empty/whitespace-only strings normalise to `null`.
 * - Rejects unpaired UTF-16 surrogates and control characters
 *   (allowing `\t`, `\r`, `\n` only for multiline descriptions).
 */
export function validateOptionalResourceText(
  raw: string | null,
  maxLength: number,
  options: { allowMultiline: boolean; fieldLabel: string },
): { valid: true; value: string | null } | { valid: false; error: string } {
  if (raw === null) {
    return { valid: true, value: null };
  }
  if (typeof raw !== "string") {
    return { valid: false, error: `${options.fieldLabel} must be a string or null.` };
  }
  if (hasUnpairedSurrogate(raw)) {
    return {
      valid: false,
      error: `${options.fieldLabel} must contain only valid Unicode characters.`,
    };
  }
  const normalized = raw.normalize("NFC").trim();
  if (normalized.length === 0) {
    return { valid: true, value: null };
  }
  if (normalized.length > maxLength) {
    return {
      valid: false,
      error: `${options.fieldLabel} must not exceed ${maxLength} characters.`,
    };
  }
  if (hasControlChars(normalized, options.allowMultiline)) {
    return {
      valid: false,
      error: `${options.fieldLabel} contains invalid control characters.`,
    };
  }
  return { valid: true, value: normalized };
}
