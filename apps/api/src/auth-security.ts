import { sanitizeReturnPath } from "@saved-resources/shared";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { ApiConfig } from "./config.js";
import { hashPassword, needsPasswordRehash, verifyPassword } from "./password-hash.js";
import { normalizeIpAddress, resolveTrustedClientIp } from "./proxy-ip.js";

export { hashPassword, needsPasswordRehash, verifyPassword };

const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export type CanonicalAuthRoute =
  | "/sign-up/email"
  | "/sign-in/email"
  | "/sign-out"
  | "/verify-email"
  | "/send-verification-email"
  | "/request-password-reset"
  | "/reset-password/:token"
  | "/reset-password";

const ALLOWED_AUTH_METHODS = new Map<CanonicalAuthRoute, ReadonlySet<string>>([
  ["/sign-up/email", new Set(["POST"])],
  ["/sign-in/email", new Set(["POST"])],
  ["/sign-out", new Set(["POST"])],
  ["/verify-email", new Set(["GET"])],
  ["/send-verification-email", new Set(["POST"])],
  ["/request-password-reset", new Set(["POST"])],
  ["/reset-password/:token", new Set(["GET"])],
  ["/reset-password", new Set(["POST"])],
]);

const RESET_TOKEN_SEGMENT_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

export type AuthRouteMatch =
  | { kind: "matched"; route: CanonicalAuthRoute; method: string; resetToken?: string }
  | { kind: "method_not_allowed"; route: CanonicalAuthRoute; allow: string }
  | { kind: "denied"; reason: string };

/**
 * Strictly validates and canonicalises `/api/auth/*` requests against an
 * explicit default-deny endpoint + method allowlist BEFORE reaching Better Auth.
 *
 * Rejects:
 * - Unknown endpoints & disabled native endpoints
 * - Wrong HTTP methods (returns `405`)
 * - Repeated slashes (`//`), backslashes (`\`), trailing slashes
 * - Dot segments (`.`, `..`) and encoded path/null tricks (`%2f`, `%5c`, `%2e`, `%00`)
 * - Malformed percent-escape sequences
 * - Invalid reset callback token segments
 */
export function matchCanonicalAuthRoute(method: string, rawUrl: string): AuthRouteMatch {
  const upperMethod = method.toUpperCase();
  const queryIndex = rawUrl.indexOf("?");
  const hashIndex = rawUrl.indexOf("#");
  let endIndex = rawUrl.length;
  if (queryIndex >= 0 && queryIndex < endIndex) endIndex = queryIndex;
  if (hashIndex >= 0 && hashIndex < endIndex) endIndex = hashIndex;
  const rawPath = rawUrl.slice(0, endIndex);

  if (!rawPath.startsWith("/api/auth/")) {
    return { kind: "denied", reason: "outside_auth_namespace" };
  }
  if (rawPath.includes("\\") || rawPath.includes("//") || rawPath.endsWith("/")) {
    return { kind: "denied", reason: "noncanonical_separator" };
  }
  if (/%2f|%5c|%2e|%00/i.test(rawPath)) {
    return { kind: "denied", reason: "encoded_path_forbidden" };
  }
  try {
    const decoded = decodeURIComponent(rawPath);
    if (decoded !== rawPath) {
      // Reject any encoded characters inside the auth path segment itself.
      return { kind: "denied", reason: "encoded_segment_forbidden" };
    }
  } catch {
    return { kind: "denied", reason: "malformed_encoding" };
  }

  const segments = rawPath.split("/").slice(1);
  if (segments.some((seg) => seg === "" || seg === "." || seg === "..")) {
    return { kind: "denied", reason: "dot_or_empty_segment" };
  }

  const subPath = rawPath.slice("/api/auth".length);

  if (ALLOWED_AUTH_METHODS.has(subPath as CanonicalAuthRoute)) {
    const route = subPath as CanonicalAuthRoute;
    const allowed = ALLOWED_AUTH_METHODS.get(route)!;
    if (!allowed.has(upperMethod)) {
      return { kind: "method_not_allowed", route, allow: [...allowed].join(", ") };
    }
    return { kind: "matched", route, method: upperMethod };
  }

  if (subPath.startsWith("/reset-password/")) {
    const tokenPart = subPath.slice("/reset-password/".length);
    if (!RESET_TOKEN_SEGMENT_PATTERN.test(tokenPart)) {
      return { kind: "denied", reason: "invalid_reset_token_segment" };
    }
    if (upperMethod !== "GET") {
      return { kind: "method_not_allowed", route: "/reset-password/:token", allow: "GET" };
    }
    return {
      kind: "matched",
      route: "/reset-password/:token",
      method: upperMethod,
      resetToken: tokenPart,
    };
  }

  return { kind: "denied", reason: "unknown_or_disabled_route" };
}

/**
 * Validates that a browser-originated state-changing request originates from
 * an explicitly configured trusted origin (never wildcard, never arbitrary Host reflection).
 */
export function validateRequestOrigin(
  request: FastifyRequest,
  trustedOrigins: readonly string[],
): { ok: true } | { ok: false; reason: string } {
  if (!STATE_CHANGING_METHODS.has(request.method.toUpperCase())) {
    return { ok: true };
  }

  const originHeader = request.headers.origin;
  if (typeof originHeader === "string" && originHeader.trim() !== "") {
    if (originHeader === "null") {
      return { ok: false, reason: "origin_null" };
    }
    let parsedOrigin: string;
    try {
      parsedOrigin = new URL(originHeader).origin;
    } catch {
      return { ok: false, reason: "origin_malformed" };
    }
    if (!trustedOrigins.includes(parsedOrigin)) {
      return { ok: false, reason: "origin_untrusted" };
    }
    return { ok: true };
  }

  const refererHeader = request.headers.referer;
  if (typeof refererHeader === "string" && refererHeader.trim() !== "") {
    let parsedRefererOrigin: string;
    try {
      parsedRefererOrigin = new URL(refererHeader).origin;
    } catch {
      return { ok: false, reason: "referer_malformed" };
    }
    if (!trustedOrigins.includes(parsedRefererOrigin)) {
      return { ok: false, reason: "referer_untrusted" };
    }
    return { ok: true };
  }

  const hasCookie =
    typeof request.headers.cookie === "string" && request.headers.cookie.trim() !== "";
  if (hasCookie) {
    return { ok: false, reason: "origin_missing" };
  }

  const secFetchSite = request.headers["sec-fetch-site"];
  if (
    typeof secFetchSite === "string" &&
    secFetchSite !== "same-origin" &&
    secFetchSite !== "none"
  ) {
    return { ok: false, reason: "sec_fetch_site_untrusted" };
  }

  return { ok: true };
}

/**
 * Returns the validated effective client IP using strict socket peer + optional
 * right-to-left CIDR-verified proxy hopping.
 *
 * When `config.AUTH_TRUST_PROXY` is `false`, configured CIDRs are ALWAYS ignored
 * and forwarded headers can never influence client identity.
 */
export function getTrustedClientIp(request: FastifyRequest, config: ApiConfig): string {
  const socketIp = request.socket?.remoteAddress ?? request.ip;
  if (!config.AUTH_TRUST_PROXY || config.TRUSTED_PROXY_CIDRS.length === 0) {
    return normalizeIpAddress(socketIp) ?? "unknown";
  }
  return resolveTrustedClientIp(
    socketIp,
    request.headers["x-forwarded-for"],
    config.TRUSTED_PROXY_CIDRS,
  );
}

function containsControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Validates that a downstream redirect `Location` header targets only one of
 * the explicitly configured trusted origins (or a strictly validated relative
 * path that remains on `fallbackOrigin` after full URL parsing).
 *
 * Rejects control characters, backslashes, userinfo, protocol-relative URLs,
 * dot-segment bypasses producing `//host`, and untrusted origins/schemes.
 */
export function sanitizeRedirectLocationHeader(
  rawLocation: string | null | undefined,
  trustedOrigins: readonly string[],
  fallbackOrigin: string,
): string | null {
  if (!rawLocation || typeof rawLocation !== "string") {
    return null;
  }
  const trimmed = rawLocation.trim();
  if (!trimmed || trimmed.includes("\\") || containsControlChars(trimmed)) {
    return null;
  }

  let expectedFallbackOrigin: string;
  try {
    const fb = new URL(fallbackOrigin);
    if (fb.protocol !== "http:" && fb.protocol !== "https:") {
      return null;
    }
    expectedFallbackOrigin = fb.origin;
  } catch {
    return null;
  }

  if (trimmed.startsWith("/")) {
    if (
      trimmed.startsWith("//") ||
      /^\/(?:%2f|%5c|%2e)/i.test(trimmed) ||
      /%5c|%00/i.test(trimmed)
    ) {
      return null;
    }
    try {
      const parsed = new URL(trimmed, expectedFallbackOrigin);
      if (
        (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
        parsed.origin !== expectedFallbackOrigin ||
        !trustedOrigins.includes(parsed.origin) ||
        parsed.username !== "" ||
        parsed.password !== "" ||
        !parsed.pathname.startsWith("/") ||
        parsed.pathname.startsWith("//") ||
        parsed.pathname.includes("\\")
      ) {
        return null;
      }
      return parsed.toString();
    } catch {
      return null;
    }
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    if (parsed.username !== "" || parsed.password !== "") {
      return null;
    }
    if (!trustedOrigins.includes(parsed.origin)) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Constructs a Fetch `Request` URL strictly from the configured trusted
 * `API_PUBLIC_ORIGIN`, never from untrusted client `Host` or `X-Forwarded-Host` headers.
 */
export function buildTrustedAuthUrl(rawRequestUrl: string, trustedApiOrigin: string): URL {
  const safePath = rawRequestUrl.startsWith("/") ? rawRequestUrl : `/${rawRequestUrl}`;
  const url = new URL(safePath, trustedApiOrigin);
  const trusted = new URL(trustedApiOrigin);
  url.protocol = trusted.protocol;
  url.host = trusted.host;
  return url;
}

/**
 * Sanitises callbackURL / redirectTo parameters strictly onto `appPublicOrigin`,
 * independently validating the final parsed URL's protocol, origin, userinfo,
 * and normalized pathname.
 */
export function sanitizeAuthCallbackUrl(
  rawCallback: string | null | undefined,
  appPublicOrigin: string,
  fallbackPath: string,
): string {
  const originUrl = new URL(appPublicOrigin);
  if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") {
    throw new Error("Invalid appPublicOrigin protocol.");
  }
  const expectedOrigin = originUrl.origin;
  const safeFallback = sanitizeReturnPath(fallbackPath, "/");
  const safePath = sanitizeReturnPath(rawCallback, safeFallback);

  const validateFinal = (path: string): string | null => {
    try {
      const candidate = new URL(path, expectedOrigin);
      if (
        (candidate.protocol !== "http:" && candidate.protocol !== "https:") ||
        candidate.origin !== expectedOrigin ||
        candidate.username !== "" ||
        candidate.password !== "" ||
        !candidate.pathname.startsWith("/") ||
        candidate.pathname.startsWith("//") ||
        candidate.pathname.includes("\\") ||
        containsControlChars(candidate.toString())
      ) {
        return null;
      }
      return candidate.toString();
    } catch {
      return null;
    }
  };

  return validateFinal(safePath) ?? validateFinal(safeFallback) ?? `${expectedOrigin}/`;
}

/**
 * Clears Better Auth session cookies (both HTTP dev and `__Secure-` prod names).
 */
export function clearAuthCookies(reply: FastifyReply, isProduction: boolean): void {
  const attrs = [
    "Path=/",
    "Max-Age=0",
    "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
    "HttpOnly",
    "SameSite=Lax",
    ...(isProduction ? ["Secure"] : []),
  ].join("; ");

  reply.header("set-cookie", [
    `better-auth.session_token=; ${attrs}`,
    `__Secure-better-auth.session_token=; ${attrs}`,
  ]);
}

/**
 * Applies privacy-conscious security headers to authentication and account responses.
 */
export function applyAuthSecurityHeaders(reply: FastifyReply): void {
  reply.header("x-content-type-options", "nosniff");
  reply.header("x-frame-options", "DENY");
  reply.header("referrer-policy", "no-referrer");
  reply.header("cache-control", "no-store");
  reply.header("pragma", "no-cache");
}

/**
 * Strips any raw session `token` property from JSON auth response bodies.
 */
export function stripTokenFromAuthBody(rawBody: string): string {
  try {
    const parsed = JSON.parse(rawBody) as Record<string, unknown>;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && "token" in parsed) {
      delete parsed.token;
      return JSON.stringify(parsed);
    }
    return rawBody;
  } catch {
    return rawBody;
  }
}

/**
 * Endpoint-specific explicit response projection so unknown/internal fields
 * or raw bearer session secrets can never pass through from Better Auth JSON.
 */
export function projectSafeAuthResponse(
  route: CanonicalAuthRoute,
  status: number,
  rawBody: string,
): unknown {
  if (route === "/sign-in/email" && status === 200) {
    try {
      const parsed = JSON.parse(rawBody) as {
        user?: { id?: unknown; name?: unknown; email?: unknown; emailVerified?: unknown };
      };
      if (parsed.user && typeof parsed.user.id === "string") {
        return {
          status: true,
          user: {
            id: parsed.user.id,
            name: typeof parsed.user.name === "string" ? parsed.user.name : "",
            email: typeof parsed.user.email === "string" ? parsed.user.email : "",
            emailVerified: parsed.user.emailVerified === true,
          },
        };
      }
    } catch {
      // Fall through to safe generic object.
    }
    return { status: true };
  }
  if (route === "/sign-out" && status >= 200 && status < 300) {
    return { success: true };
  }
  if (route === "/send-verification-email" && status >= 200 && status < 300) {
    return { status: true };
  }
  if (route === "/reset-password" && status >= 200 && status < 300) {
    return { status: true };
  }
  if (status === 401) {
    return {
      error: {
        code: "INVALID_CREDENTIALS",
        message: "Invalid email address or password.",
      },
    };
  }
  if (status === 403) {
    return {
      error: {
        code: "EMAIL_NOT_VERIFIED",
        message: "Please verify your email address before signing in.",
      },
    };
  }
  if (status === 429) {
    return {
      error: {
        code: "RATE_LIMITED",
        message: "Too many requests. Please try again later.",
      },
    };
  }
  if (status >= 400 && status < 500) {
    return {
      error: {
        code: "REQUEST_ERROR",
        message: "The authentication request could not be completed.",
      },
    };
  }
  if (status === 503) {
    return {
      error: {
        code: "SERVICE_UNAVAILABLE",
        message: "The authentication service is temporarily unavailable.",
      },
    };
  }
  if (status >= 500) {
    return {
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "Authentication failed due to an unexpected server error.",
      },
    };
  }
  return { status: true };
}
