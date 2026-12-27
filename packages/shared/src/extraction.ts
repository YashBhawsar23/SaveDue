/**
 * Pure, Zod-free, browser-safe Stage 09 webpage extraction contracts, limits,
 * URL eligibility rules, conservative privacy checks, and UTF-8-safe truncation.
 *
 * Security notes:
 * - Zero outbound network requests, zero DNS lookups, zero Node-only imports.
 * - Syntactic eligibility does NOT replace DNS-level and connection-level IP
 *   validation inside `apps/worker/src/extraction/fetcher.ts`.
 * - Heuristic sensitive-URL detection reduces accidental leakage of auth/token
 *   links but does NOT claim to identify every private or sensitive URL.
 */

import { validateAndNormalizeResourceUrl } from "./resource-url.js";

export const EXTRACTION_JOB_TYPE = "resource.extract" as const;

export const EXTRACTION_STATUSES = [
  "not_requested",
  "queued",
  "processing",
  "extracted",
  "limited",
  "failed",
] as const;

export type ExtractionStatus = (typeof EXTRACTION_STATUSES)[number];

export const EXTRACTION_ERROR_CODES = [
  "URL_INELIGIBLE",
  "URL_SENSITIVE",
  "QUERY_CONSENT_REQUIRED",
  "QUOTA_EXCEEDED",
  "QUEUE_FULL",
  "RETRY_COOLDOWN",
  "DNS_VALIDATION_FAILED",
  "DNS_TIMEOUT",
  "DNS_LOOKUP_FAILED",
  "CONNECTION_FAILED",
  "TLS_VALIDATION_FAILED",
  "TIMEOUT",
  "UNSAFE_REDIRECT",
  "TOO_MANY_REDIRECTS",
  "REDIRECT_LOOP",
  "RESPONSE_TOO_LARGE",
  "UNSUPPORTED_CONTENT_TYPE",
  "UNSUPPORTED_CONTENT_ENCODING",
  "UNSUPPORTED_CHARSET",
  "HTTP_ACCESS_RESTRICTED",
  "HTTP_RATE_LIMITED",
  "HTTP_NOT_FOUND",
  "HTTP_SERVER_ERROR",
  "HTTP_CLIENT_ERROR",
  "PARSE_FAILED",
  "PARSE_TIMEOUT",
  "NO_READABLE_CONTENT",
  "LOGIN_WALL_DETECTED",
  "RETRIES_EXHAUSTED",
  "EXTRACTION_CANCELLED",
  "STALE_GENERATION",
] as const;

export type ExtractionErrorCode = (typeof EXTRACTION_ERROR_CODES)[number];

export const EXTRACTION_LIMITS = {
  DNS_TIMEOUT_MS: 2_000,
  CONNECT_TIMEOUT_MS: 3_000,
  FIRST_BYTE_TIMEOUT_MS: 5_000,
  TOTAL_NETWORK_TIMEOUT_MS: 15_000,
  PARSE_TIMEOUT_MS: 5_000,
  MAX_RESPONSE_HEADER_BYTES: 16 * 1024,
  DEFAULT_MAX_BODY_BYTES: 1024 * 1024,
  HARD_MAX_BODY_BYTES: 2 * 1024 * 1024,
  MAX_REDIRECTS: 3,
  MAX_TITLE_CHARS: 300,
  MAX_DESCRIPTION_CHARS: 1_000,
  MAX_PUBLISHER_CHARS: 200,
  MAX_TEXT_CHARS: 50_000,
  MAX_TEXT_UTF8_BYTES: 64 * 1024,
  MAX_LANGUAGE_CHARS: 32,
  MAX_RETRY_AFTER_MS: 300_000,
  MAX_ATTEMPTS: 3,
  // Stay within Node's default UV_THREADPOOL_SIZE=4 so stalled OS DNS lookups
  // cannot starve unrelated file/crypto work on the libuv threadpool.
  MAX_INFLIGHT_DNS: 3,
  EXTRACTION_CONCURRENCY: 1,
  USER_RATE_LIMIT_WINDOW_SECONDS: 60,
  USER_RATE_LIMIT_MAX: 20,
  USER_MAX_PENDING_JOBS: 25,
  GLOBAL_MAX_PENDING_JOBS: 500,
  PER_RESOURCE_RETRY_COOLDOWN_SECONDS: 30,
  PER_HOST_MIN_INTERVAL_MS: 1_000,
  USER_AGENT: "SaveDueBot/0.1 (+https://github.com/YashBhawsar23/SaveDue; resource-extraction)",
} as const;

export const ALLOWED_EXTRACTION_CONTENT_TYPES = ["text/html", "application/xhtml+xml"] as const;

const INTERNAL_HOST_EXACT = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
  "ip6-localhost",
  "ip6-loopback",
  "broadcasthost",
  "localdomain",
  "wpad",
]);

const INTERNAL_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".home.arpa",
  ".lan",
  ".localdomain",
  ".arpa",
  ".onion",
  ".nip.io",
  ".sslip.io",
  ".xip.io",
] as const;

const SENSITIVE_QUERY_KEYS = new Set([
  "token",
  "access_token",
  "id_token",
  "refresh_token",
  "auth",
  "auth_token",
  "apikey",
  "api_key",
  "key",
  "secret",
  "client_secret",
  "sig",
  "signature",
  "x-amz-signature",
  "x-amz-credential",
  "x-amz-security-token",
  "x-goog-signature",
  "x-goog-credential",
  "password",
  "passwd",
  "pwd",
  "reset",
  "reset_token",
  "verify",
  "verification_token",
  "magic",
  "invite",
  "invite_token",
  "session",
  "sessionid",
  "session_id",
  "sid",
  "jwt",
  "bearer",
  "oauth",
  "credential",
  "private",
  "private_key",
  "code",
  "state",
  "nonce",
  "se",
  "sp",
  "sr",
  "sv",
  "st",
]);

const SENSITIVE_PATH_PATTERNS = [
  /\/(?:reset[-_]?password|forgot[-_]?password|change[-_]?password)(?:\/|$)/i,
  /\/(?:verify[-_]?email|email[-_]?verification|confirm[-_]?email)(?:\/|$)/i,
  /\/(?:magic[-_]?link|one[-_]?time[-_]?login|sso\/callback|oauth2?\/(?:authorize|callback|token))(?:\/|$)/i,
  /\/(?:auth\/(?:callback|token|verify|reset|magic|invite))(?:\/|$)/i,
  /\/(?:sign[-_]?in|log[-_]?in)\/token(?:\/|$)/i,
  /\/(?:unsubscribe|preferences\/token)(?:\/|$)/i,
] as const;

const IPV4_LITERAL_RE = /^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/;

export function isDirectIpLiteralHost(hostname: string): boolean {
  const bare = hostname.toLowerCase().replace(/\.$/, "");
  if (!bare) return true;
  if (bare.startsWith("[") || bare.includes(":")) return true;
  if (IPV4_LITERAL_RE.test(bare)) return true;
  return false;
}

export function isInternalOrReservedHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/\.+$/, "");
  if (!normalized) return true;
  // Single-label hostnames (e.g. "localhost", "intranet", "db", "metadata") are forbidden.
  if (!normalized.includes(".")) return true;
  if (INTERNAL_HOST_EXACT.has(normalized)) return true;
  for (const suffix of INTERNAL_HOST_SUFFIXES) {
    if (normalized.endsWith(suffix)) return true;
  }
  return false;
}

export function hasSensitiveUrlIndicators(parsed: URL): boolean {
  // Check raw and decoded pathname conservatively for auth/recovery/signed paths.
  const pathCandidates = [parsed.pathname];
  try {
    const decoded = decodeURIComponent(parsed.pathname);
    if (decoded !== parsed.pathname) pathCandidates.push(decoded);
  } catch {
    // Malformed encoding already blocked by validateAndNormalizeResourceUrl.
    return true;
  }
  for (const candidate of pathCandidates) {
    for (const pattern of SENSITIVE_PATH_PATTERNS) {
      if (pattern.test(candidate)) return true;
    }
  }

  for (const [rawKey, rawValue] of parsed.searchParams.entries()) {
    const key = rawKey.trim().toLowerCase();
    if (SENSITIVE_QUERY_KEYS.has(key)) return true;
    if (
      key.endsWith("_token") ||
      key.endsWith("_secret") ||
      key.endsWith("_signature") ||
      key.endsWith("_apikey") ||
      key.endsWith("_api_key") ||
      key.startsWith("x-amz-") ||
      key.startsWith("x-goog-")
    ) {
      return true;
    }
    // Obvious JWT / bearer value heuristic inside arbitrary parameter names.
    const val = rawValue.trim();
    if (/^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/.test(val)) {
      return true;
    }
    if (/^bearer\s+\S{8,}/i.test(val)) {
      return true;
    }
  }

  return false;
}

export interface ExtractionUrlEligibilityOptions {
  /** Explicit owner confirmation allowing non-sensitive query parameters to be fetched. */
  allowQueryParams?: boolean;
}

export type ExtractionUrlEligibilityResult =
  | {
      eligible: true;
      /** Fragment-stripped canonical URL safe for DNS/connection validation. */
      fetchUrl: string;
      /** Canonical ASCII hostname (no trailing root dot). */
      hostname: string;
      protocol: "http:" | "https:";
      port: 80 | 443;
      hasQueryParams: boolean;
    }
  | {
      eligible: false;
      code: "URL_INELIGIBLE" | "URL_SENSITIVE" | "QUERY_CONSENT_REQUIRED";
      reason: string;
      hostname: string | null;
      hasQueryParams: boolean;
      requiresQueryConsent: boolean;
    };

/**
 * Determines whether a saved resource URL (or redirect destination) is eligible
 * for automated server-side extraction.
 *
 * Distinct from `validateAndNormalizeResourceUrl`: a URL may be valid to save
 * manually while remaining ineligible for outbound fetching.
 */
export function evaluateExtractionUrlEligibility(
  rawUrl: unknown,
  options: ExtractionUrlEligibilityOptions = {},
): ExtractionUrlEligibilityResult {
  const baseCheck = validateAndNormalizeResourceUrl(rawUrl);
  if (!baseCheck.valid) {
    return {
      eligible: false,
      code: "URL_INELIGIBLE",
      reason: "This URL format is not eligible for automatic webpage extraction.",
      hostname: null,
      hasQueryParams: false,
      requiresQueryConsent: false,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(baseCheck.normalisedUrl);
  } catch {
    return {
      eligible: false,
      code: "URL_INELIGIBLE",
      reason: "This URL format is not eligible for automatic webpage extraction.",
      hostname: null,
      hasQueryParams: false,
      requiresQueryConsent: false,
    };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      eligible: false,
      code: "URL_INELIGIBLE",
      reason: "Only standard HTTP and HTTPS webpages can be extracted.",
      hostname: null,
      hasQueryParams: false,
      requiresQueryConsent: false,
    };
  }

  if (parsed.username !== "" || parsed.password !== "") {
    return {
      eligible: false,
      code: "URL_INELIGIBLE",
      reason: "URLs containing embedded credentials cannot be extracted.",
      hostname: null,
      hasQueryParams: false,
      requiresQueryConsent: false,
    };
  }

  // Standard ports only (WHATWG omits default ports, so non-empty means non-standard).
  if (parsed.port !== "") {
    return {
      eligible: false,
      code: "URL_INELIGIBLE",
      reason: "Only standard HTTP (80) and HTTPS (443) ports are eligible for extraction.",
      hostname: parsed.hostname.toLowerCase().replace(/\.$/, "") || null,
      hasQueryParams: parsed.search.length > 0,
      requiresQueryConsent: false,
    };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (isDirectIpLiteralHost(hostname)) {
    return {
      eligible: false,
      code: "URL_INELIGIBLE",
      reason: "Direct IP-address URLs cannot be extracted automatically.",
      hostname: null,
      hasQueryParams: parsed.search.length > 0,
      requiresQueryConsent: false,
    };
  }

  if (isInternalOrReservedHostname(hostname)) {
    return {
      eligible: false,
      code: "URL_INELIGIBLE",
      reason: "Local, single-label, or internal network hostnames cannot be extracted.",
      hostname: null,
      hasQueryParams: parsed.search.length > 0,
      requiresQueryConsent: false,
    };
  }

  const hasQueryParams = parsed.search.length > 0;

  if (hasSensitiveUrlIndicators(parsed)) {
    return {
      eligible: false,
      code: "URL_SENSITIVE",
      reason:
        "This link appears to contain authentication, recovery, or signed access parameters and will not be fetched automatically.",
      hostname,
      hasQueryParams,
      requiresQueryConsent: false,
    };
  }

  if (hasQueryParams && options.allowQueryParams !== true) {
    return {
      eligible: false,
      code: "QUERY_CONSENT_REQUIRED",
      reason:
        "This link includes query parameters that may contain private information. Confirm explicitly if you want SaveDue to extract it.",
      hostname,
      hasQueryParams: true,
      requiresQueryConsent: true,
    };
  }

  // Never transmit URL fragments (#...).
  parsed.hash = "";
  const fetchUrl = parsed.toString();

  return {
    eligible: true,
    fetchUrl,
    hostname,
    protocol: parsed.protocol,
    port: parsed.protocol === "https:" ? 443 : 80,
    hasQueryParams,
  };
}

/**
 * Truncates text strictly to both Unicode code-point count AND UTF-8 byte count
 * without splitting surrogate pairs or multi-byte UTF-8 sequences.
 */
export function truncateTextBounded(
  input: string,
  maxChars: number,
  maxUtf8Bytes?: number,
): string {
  let chars = 0;
  let bytes = 0;
  let idx = 0;

  while (idx < input.length && chars < maxChars) {
    const cp = input.codePointAt(idx)!;
    const chBytes = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
    if (maxUtf8Bytes !== undefined && bytes + chBytes > maxUtf8Bytes) break;
    chars += 1;
    bytes += chBytes;
    idx += cp > 0xffff ? 2 : 1;
  }

  return input.slice(0, idx).trim();
}

export function describeExtractionErrorCode(code: string | null | undefined): string | null {
  if (!code) return null;
  switch (code) {
    case "URL_INELIGIBLE":
      return "This link is saved safely, but its format or destination is not eligible for automatic extraction.";
    case "URL_SENSITIVE":
      return "This link appears to contain sensitive or access-granting parameters, so it was not fetched automatically.";
    case "QUERY_CONSENT_REQUIRED":
      return "This link contains query parameters. Review the privacy notice and request extraction manually if it is safe to share.";
    case "QUOTA_EXCEEDED":
      return "You have reached your pending extraction limit. Try again after current links finish processing.";
    case "QUEUE_FULL":
      return "Automatic extraction is busy right now. Your link is saved and you can retry later.";
    case "RETRY_COOLDOWN":
      return "Please wait a moment before requesting extraction for this link again.";
    case "DNS_VALIDATION_FAILED":
      return "This destination did not resolve to a safe public web address.";
    case "DNS_TIMEOUT":
    case "DNS_LOOKUP_FAILED":
      return "The website address could not be resolved right now. You can retry later or edit details manually.";
    case "CONNECTION_FAILED":
      return "Could not connect to the website. You can retry later or add details manually.";
    case "TLS_VALIDATION_FAILED":
      return "The website's security certificate could not be verified, so extraction was stopped.";
    case "TIMEOUT":
      return "The website took too long to respond. You can retry later or edit details manually.";
    case "UNSAFE_REDIRECT":
      return "The website redirected to an ineligible or restricted destination, so extraction was stopped.";
    case "TOO_MANY_REDIRECTS":
    case "REDIRECT_LOOP":
      return "The website redirected too many times or looped. Add details manually if needed.";
    case "RESPONSE_TOO_LARGE":
      return "The webpage exceeded the maximum allowed size for safe extraction.";
    case "UNSUPPORTED_CONTENT_TYPE":
      return "This link does not serve a supported HTML webpage (for example, it may be a PDF, image, or download).";
    case "UNSUPPORTED_CONTENT_ENCODING":
    case "UNSUPPORTED_CHARSET":
      return "The webpage used an unsupported encoding format and could not be extracted safely.";
    case "HTTP_ACCESS_RESTRICTED":
    case "LOGIN_WALL_DETECTED":
      return "This page appears to require signing in or restricts automated access. Add details manually instead.";
    case "HTTP_RATE_LIMITED":
      return "The website temporarily limited requests. Try again later or add details manually.";
    case "HTTP_NOT_FOUND":
      return "The webpage was not found at this address (404/410).";
    case "HTTP_SERVER_ERROR":
    case "HTTP_CLIENT_ERROR":
      return "The website returned an error and could not be extracted.";
    case "PARSE_FAILED":
    case "PARSE_TIMEOUT":
      return "The webpage content could not be parsed safely. You can edit details manually.";
    case "NO_READABLE_CONTENT":
      return "The page loaded, but no meaningful readable article text was found.";
    case "RETRIES_EXHAUSTED":
      return "Extraction failed after multiple attempts. You can retry later or edit details manually.";
    case "STALE_GENERATION":
      return "This extraction request was superseded by a newer link update.";
    case "EXTRACTION_CANCELLED":
      return "Extraction was cancelled before completing.";
    default:
      return "Automatic extraction was unavailable. Your link is saved and editable manually.";
  }
}
