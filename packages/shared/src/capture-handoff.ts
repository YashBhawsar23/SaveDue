/**
 * Pure, Zod-free, browser-safe URL validation and capture-handoff helpers
 * shared between the SaveDue MV3 browser extension (`apps/extension`) and
 * the first-party web capture route (`apps/web`).
 *
 * Security notes:
 * - Zero outbound network requests, zero storage, zero logging.
 * - Accepts strictly `http:` and `https:` URLs validated by
 *   `validateAndNormalizeResourceUrl()`.
 * - Rejects internal browser schemes, credentials, control characters,
 *   excessively long payloads, malformed encoding, and sensitive SaveDue
 *   authentication / account-management / admin / internal API routes across
 *   official, `www.`, trailing-dot, HTTP/HTTPS, and known legacy Render hosts.
 * - Performs at most ONE `decodeURIComponent()` call when parsing fragments
 *   (no double-decoding ambiguity).
 * - Never mutates legitimate external resource URLs.
 */

import { evaluateTitleQuality } from "./resource-title.js";
import {
  RESOURCE_URL_MAX_BYTES,
  utf8ByteLength,
  validateAndNormalizeResourceUrl,
  type ResourceUrlValidationErrorCode,
} from "./resource-url.js";

export const DEFAULT_SAVEDUE_ORIGIN = "https://savedue.online";
export const CAPTURE_ROUTE_PATH = "/capture";
export const CAPTURE_FRAGMENT_KEY = "url";
export const CAPTURE_TITLE_FRAGMENT_KEY = "title";
export const CAPTURE_INVALID_FRAGMENT = "invalid=1";
export const CAPTURE_MAX_FRAGMENT_LENGTH = 6144;
export const EXTENSION_DISPLAY_MAX_URL_LENGTH = 140;

/**
 * Known SaveDue production, apex/www, and legacy Render hostnames (normalised:
 * lowercase, no trailing root dot). Checked across both HTTP and HTTPS.
 */
export const CANONICAL_SAVEDUE_HOSTNAMES = new Set([
  "savedue.online",
  "www.savedue.online",
  "savedue-private-beta.onrender.com",
]);

const SENSITIVE_SAVEDUE_EXACT_PATHS = new Set([
  "/sign-in",
  "/register",
  "/forgot-password",
  "/reset-password",
  "/verify-email",
  "/verify-email-pending",
  "/account-deleted",
  "/unsubscribe",
  "/settings",
  "/capture",
  "/app/owner",
  "/api",
  "/internal",
  "/docs",
  "/health",
  "/ready",
  "/openapi.json",
]);

const SENSITIVE_SAVEDUE_PREFIXES = [
  "/sign-in/",
  "/register/",
  "/forgot-password/",
  "/reset-password/",
  "/verify-email/",
  "/verify-email-pending/",
  "/account-deleted/",
  "/unsubscribe/",
  "/settings/",
  "/capture/",
  "/app/owner/",
  "/api/",
  "/internal/",
  "/docs/",
];

export type CaptureUrlErrorCode =
  | ResourceUrlValidationErrorCode
  | "RESTRICTED_BROWSER_PAGE"
  | "SENSITIVE_SAVEDUE_PAGE"
  | "MISSING_FRAGMENT"
  | "MALFORMED_FRAGMENT"
  | "INVALID_HANDOFF_MARKER"
  | "FRAGMENT_TOO_LONG";

export type CaptureUrlValidationResult =
  | {
      valid: true;
      originalUrl: string;
      normalisedUrl: string;
      hostname: string;
    }
  | {
      valid: false;
      code: CaptureUrlErrorCode;
      error: string;
    };

export type CaptureFragmentParseResult =
  | { kind: "empty" }
  | { kind: "invalid_marker"; error: string }
  | {
      kind: "url";
      url: string;
      normalisedUrl: string;
      hostname: string;
      capturedTitle?: string;
    }
  | { kind: "rejected"; code: CaptureUrlErrorCode; error: string };

const RESTRICTED_SCHEME_PREFIXES = [
  "chrome:",
  "chrome-extension:",
  "chrome-search:",
  "chrome-devtools:",
  "edge:",
  "extension:",
  "brave:",
  "vivaldi:",
  "opera:",
  "about:",
  "view-source:",
  "devtools:",
  "file:",
  "javascript:",
  "data:",
  "blob:",
  "filesystem:",
  "mailto:",
  "tel:",
];

function normalizeOriginSafe(rawOrigin: string | undefined): URL | null {
  if (!rawOrigin || typeof rawOrigin !== "string") return null;
  try {
    const parsed = new URL(rawOrigin.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    if (parsed.username !== "" || parsed.password !== "") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function normalizeHostname(rawHostname: string): string {
  return rawHostname.toLowerCase().replace(/\.+$/, "");
}

/**
 * Returns true if `parsedUrl` targets an official SaveDue hostname (apex,
 * `www.`, trailing-dot variants, or known legacy Render service host) over
 * either HTTP or HTTPS, OR targets the explicitly configured `saveDueOrigin`
 * host (including loopback ports during isolated local testing).
 */
export function isSaveDueUrlTarget(parsedUrl: URL, saveDueOrigin?: string): boolean {
  const candidateHost = normalizeHostname(parsedUrl.hostname);
  if (CANONICAL_SAVEDUE_HOSTNAMES.has(candidateHost)) {
    return true;
  }
  const trusted = normalizeOriginSafe(saveDueOrigin ?? DEFAULT_SAVEDUE_ORIGIN);
  if (!trusted) return false;
  const trustedHost = normalizeHostname(trusted.hostname);
  if (CANONICAL_SAVEDUE_HOSTNAMES.has(trustedHost) && candidateHost === trustedHost) {
    return true;
  }
  // For non-production (e.g. loopback) origins, match exact host+port across HTTP/HTTPS
  // so unrelated local servers on different ports remain capturable.
  const candidatePort = parsedUrl.port || (parsedUrl.protocol === "https:" ? "443" : "80");
  const trustedPort = trusted.port || (trusted.protocol === "https:" ? "443" : "80");
  return candidateHost === trustedHost && candidatePort === trustedPort;
}

function matchesSensitivePath(pathname: string): boolean {
  // Collapse repeated slashes FIRST so `//sign-in/` is never parsed as a
  // protocol-relative URL (`https://sign-in/`) by `new URL(pathname, base)`.
  const preCollapsed = pathname.replace(/\/{2,}/g, "/");
  const rootedPath = preCollapsed.startsWith("/") ? preCollapsed : `/${preCollapsed}`;
  let resolvedPath: string;
  try {
    const parsed = new URL(rootedPath, "https://savedue.invalid");
    if (parsed.origin !== "https://savedue.invalid") {
      return true;
    }
    resolvedPath = parsed.pathname;
  } catch {
    return true;
  }
  const collapsed = resolvedPath.replace(/\/{2,}/g, "/").toLowerCase();
  const normalized = collapsed.replace(/\/+$/, "") || "/";
  if (SENSITIVE_SAVEDUE_EXACT_PATHS.has(normalized)) {
    return true;
  }
  return SENSITIVE_SAVEDUE_PREFIXES.some((prefix) => collapsed.startsWith(prefix));
}

/**
 * Conservatively checks whether a SaveDue pathname references a sensitive
 * authentication, token-bearing, account, settings, admin, capture, or API route.
 * Handles case variations, repeated/trailing slashes, dot segments, and
 * percent-encoded / double-encoded path characters strictly for rejection.
 */
export function isRestrictedSaveDuePath(rawPathname: string): boolean {
  if (matchesSensitivePath(rawPathname)) {
    return true;
  }
  // Reject encoded separators, backslashes, NUL bytes, or double-encoded escapes
  // inside SaveDue paths (never applied to unrelated external URLs).
  if (/%2f|%5c|%00|%25[0-9a-f]{2}/i.test(rawPathname)) {
    return true;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPathname);
  } catch {
    return true;
  }
  if (decoded.includes("\\") || decoded.includes("\0")) {
    return true;
  }
  return matchesSensitivePath(decoded);
}

export interface ValidateCapturableUrlOptions {
  /** Trusted SaveDue origin (defaults to `https://savedue.online`). */
  saveDueOrigin?: string;
}

/**
 * Validates whether a raw URL captured from a browser tab, hyperlink, fragment,
 * or manual capture-form edit is eligible to be saved via SaveDue.
 */
export function validateCapturableUrl(
  rawUrl: unknown,
  options: ValidateCapturableUrlOptions = {},
): CaptureUrlValidationResult {
  if (typeof rawUrl !== "string") {
    return {
      valid: false,
      code: "INVALID_TYPE",
      error: "This page does not provide a valid web address to save.",
    };
  }

  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return {
      valid: false,
      code: "EMPTY",
      error: "This page does not have a web address that can be saved.",
    };
  }

  const lower = trimmed.toLowerCase();
  if (RESTRICTED_SCHEME_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    return {
      valid: false,
      code: "RESTRICTED_BROWSER_PAGE",
      error: "Browser system pages and special links cannot be saved to SaveDue.",
    };
  }

  if (utf8ByteLength(trimmed) > RESOURCE_URL_MAX_BYTES) {
    return {
      valid: false,
      code: "TOO_LONG",
      error: `This link is longer than the ${RESOURCE_URL_MAX_BYTES}-byte limit supported by SaveDue.`,
    };
  }

  const baseCheck = validateAndNormalizeResourceUrl(trimmed);
  if (!baseCheck.valid) {
    if (baseCheck.code === "UNSUPPORTED_SCHEME") {
      return {
        valid: false,
        code: "UNSUPPORTED_SCHEME",
        error: "Only standard http and https webpages can be saved to SaveDue.",
      };
    }
    return baseCheck;
  }

  let parsed: URL;
  try {
    parsed = new URL(baseCheck.normalisedUrl);
  } catch {
    return {
      valid: false,
      code: "MALFORMED_URL",
      error: "This link does not appear to be a valid web address.",
    };
  }

  if (isSaveDueUrlTarget(parsed, options.saveDueOrigin)) {
    if (isRestrictedSaveDuePath(parsed.pathname)) {
      return {
        valid: false,
        code: "SENSITIVE_SAVEDUE_PAGE",
        error: "SaveDue authentication and account pages cannot be saved as links.",
      };
    }
  }

  return {
    valid: true,
    originalUrl: baseCheck.originalUrl,
    normalisedUrl: baseCheck.normalisedUrl,
    hostname: parsed.hostname,
  };
}

/**
 * Builds the first-party `/capture#url=...` (and optional `&title=...`) handoff
 * URL for a validated webpage or hyperlink. Only current-page captures should
 * supply `options.title` — never pass a surrounding page's title for an
 * unrelated hyperlink capture.
 */
export function buildCaptureHandoffUrl(
  saveDueOrigin: string,
  rawUrl: unknown,
  options: { title?: string | null | undefined } = {},
):
  | {
      ok: true;
      captureUrl: string;
      validation: Extract<CaptureUrlValidationResult, { valid: true }>;
    }
  | { ok: false; code: CaptureUrlErrorCode; error: string } {
  const parsedOrigin = normalizeOriginSafe(saveDueOrigin);
  if (!parsedOrigin) {
    return {
      ok: false,
      code: "MALFORMED_URL",
      error: "SaveDue destination origin is invalid.",
    };
  }
  const origin = parsedOrigin.origin;

  const validation = validateCapturableUrl(rawUrl, { saveDueOrigin: origin });
  if (!validation.valid) {
    return { ok: false, code: validation.code, error: validation.error };
  }

  const encoded = encodeURIComponent(validation.originalUrl);
  let fragment = `${CAPTURE_FRAGMENT_KEY}=${encoded}`;
  if (fragment.length > CAPTURE_MAX_FRAGMENT_LENGTH) {
    return {
      ok: false,
      code: "FRAGMENT_TOO_LONG",
      error: "This link is too long to pass safely to SaveDue.",
    };
  }

  if (typeof options.title === "string") {
    const quality = evaluateTitleQuality(options.title, { url: validation.originalUrl });
    if (quality.usable && quality.sanitized && !quality.isGeneric) {
      const candidateFragment = `${fragment}&${CAPTURE_TITLE_FRAGMENT_KEY}=${encodeURIComponent(quality.sanitized)}`;
      if (candidateFragment.length <= CAPTURE_MAX_FRAGMENT_LENGTH) {
        fragment = candidateFragment;
      }
    }
  }

  return {
    ok: true,
    captureUrl: `${origin}${CAPTURE_ROUTE_PATH}#${fragment}`,
    validation,
  };
}

/**
 * Builds the safe marker URL used when a context-menu action rejects an
 * ineligible target link (never transmits the rejected raw URL).
 */
export function buildInvalidCaptureUrl(saveDueOrigin: string): string {
  const parsedOrigin = normalizeOriginSafe(saveDueOrigin);
  const origin = parsedOrigin ? parsedOrigin.origin : DEFAULT_SAVEDUE_ORIGIN;
  return `${origin}${CAPTURE_ROUTE_PATH}#${CAPTURE_INVALID_FRAGMENT}`;
}

/**
 * Safely parses `window.location.hash` on the `/capture` route.
 * - Accepts only `#url=<single-percent-encoded-value>` or `#invalid=1`.
 * - Rejects unknown keys, duplicate keys, extra parameters, and oversized payloads.
 * - Performs EXACTLY ONE `decodeURIComponent()` call to prevent double-decoding attacks.
 */
export function parseCaptureFragment(
  rawHash: string | null | undefined,
  options: ValidateCapturableUrlOptions = {},
): CaptureFragmentParseResult {
  if (typeof rawHash !== "string") {
    return { kind: "empty" };
  }
  const stripped = rawHash.startsWith("#") ? rawHash.slice(1) : rawHash;
  if (stripped.length === 0) {
    return { kind: "empty" };
  }
  if (stripped.length > CAPTURE_MAX_FRAGMENT_LENGTH) {
    return {
      kind: "rejected",
      code: "FRAGMENT_TOO_LONG",
      error: "The captured link exceeded the maximum safe length and was discarded.",
    };
  }
  if (stripped === CAPTURE_INVALID_FRAGMENT) {
    return {
      kind: "invalid_marker",
      error:
        "That page or link cannot be saved to SaveDue. Only standard http and https links are supported.",
    };
  }
  // Accept strictly `url=<value>` or `url=<value>&title=<value>` (no unknown/duplicate keys).
  if (stripped.includes("#")) {
    return {
      kind: "rejected",
      code: "MALFORMED_FRAGMENT",
      error: "The capture request contained unexpected parameters and was safely ignored.",
    };
  }
  const parts = stripped.split("&");
  if (parts.length > 2) {
    return {
      kind: "rejected",
      code: "MALFORMED_FRAGMENT",
      error: "The capture request contained unexpected parameters and was safely ignored.",
    };
  }

  const urlPart = parts[0]!;
  const prefix = `${CAPTURE_FRAGMENT_KEY}=`;
  if (!urlPart.startsWith(prefix)) {
    return {
      kind: "rejected",
      code: "MALFORMED_FRAGMENT",
      error: "The capture request format was invalid and was safely ignored.",
    };
  }
  const encodedValue = urlPart.slice(prefix.length);
  if (!encodedValue) {
    return {
      kind: "rejected",
      code: "MALFORMED_FRAGMENT",
      error: "The capture request contained unexpected parameters and was safely ignored.",
    };
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(encodedValue);
  } catch {
    return {
      kind: "rejected",
      code: "MALFORMED_PERCENT_ENCODING",
      error: "The captured link contained invalid encoding and was safely ignored.",
    };
  }

  const check = validateCapturableUrl(decoded, options);
  if (!check.valid) {
    return {
      kind: "rejected",
      code: check.code,
      error: check.error,
    };
  }

  let capturedTitle: string | undefined;
  if (parts.length === 2) {
    const titlePart = parts[1]!;
    const titlePrefix = `${CAPTURE_TITLE_FRAGMENT_KEY}=`;
    if (!titlePart.startsWith(titlePrefix)) {
      return {
        kind: "rejected",
        code: "MALFORMED_FRAGMENT",
        error: "The capture request contained unexpected parameters and was safely ignored.",
      };
    }
    const encodedTitle = titlePart.slice(titlePrefix.length);
    if (encodedTitle.length > 0) {
      try {
        const decodedTitle = decodeURIComponent(encodedTitle);
        const quality = evaluateTitleQuality(decodedTitle, { url: check.originalUrl });
        if (quality.usable && quality.sanitized && !quality.isGeneric) {
          capturedTitle = quality.sanitized;
        }
      } catch {
        // Ignore malformed optional title without discarding a valid captured URL.
        capturedTitle = undefined;
      }
    }
  }

  return {
    kind: "url",
    url: check.originalUrl,
    normalisedUrl: check.normalisedUrl,
    hostname: check.hostname,
    ...(capturedTitle ? { capturedTitle } : {}),
  };
}

/**
 * Formats a safe, readable shortened URL preview for compact popups without
 * modifying the actual URL passed to SaveDue.
 */
export function formatUrlPreview(
  rawUrl: string,
  maxLength = EXTENSION_DISPLAY_MAX_URL_LENGTH,
): string {
  const trimmed = rawUrl.trim();
  if (trimmed.length <= maxLength) return trimmed;
  return `${trimmed.slice(0, Math.max(16, maxLength - 1))}…`;
}
