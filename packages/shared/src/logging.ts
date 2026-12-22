const SAFE_TYPE_NAMES = new Set([
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "ReferenceError",
  "URIError",
  "DatabaseError",
  "AggregateError",
  "FastifyError",
  "ZodError",
]);

// Explicitly allowlisted error-code families only:
// - PostgreSQL 5-character SQLSTATE codes (e.g. 28P01, 42501, 57014)
// - Node.js ERR_* codes (e.g. ERR_INVALID_ARG_TYPE)
// - Fastify FST_* codes (e.g. FST_ERR_VALIDATION)
// - Common POSIX socket/OS codes (e.g. EADDRINUSE, ECONNREFUSED, ETIMEDOUT)
const ALLOWED_ERROR_CODE_PATTERN =
  /^(?:[0-9A-Z]{5}|ERR_[A-Z0-9_]{1,48}|FST_[A-Z0-9_]{1,48}|E(?:ADDRINUSE|ADDRNOTAVAIL|CONNABORTED|CONNREFUSED|CONNRESET|HOSTUNREACH|NETUNREACH|NOENT|NOTFOUND|PERM|PIPE|SRCH|TIMEDOUT))$/;

// Strict allowlist of static application routes safe to emit verbatim in logs.
const ALLOWED_STATIC_LOG_PATHS = new Set([
  "/",
  "/health",
  "/ready",
  "/openapi.json",
  "/docs",
  "/docs/",
  "/api/me",
  "/api/sessions",
  "/api/sessions/revoke-others",
  "/api/account/password",
  "/api/account/delete",
  "/api/resources",
  "/api/resources/bulk",
  "/api/categories",
  "/api/tags",
  "/api/auth/sign-up/email",
  "/api/auth/sign-in/email",
  "/api/auth/sign-out",
  "/api/auth/verify-email",
  "/api/auth/send-verification-email",
  "/api/auth/request-password-reset",
  "/api/auth/reset-password",
]);

const RESET_CALLBACK_LOG_PATTERN = /^\/api\/auth\/reset-password\/[^/]+$/;
const SESSION_REVOKE_LOG_PATTERN = /^\/api\/sessions\/[^/]+$/;
const RESOURCE_ITEM_LOG_PATTERN = /^\/api\/resources\/[^/]+$/;
const CATEGORY_ITEM_LOG_PATTERN = /^\/api\/categories\/[^/]+$/;
const TAG_ITEM_LOG_PATTERN = /^\/api\/tags\/[^/]+$/;

export interface SafeErrorMeta {
  errorType: string;
  errorCode?: string;
  statusCode?: number;
  hasCause: boolean;
}

/**
 * Strips query parameters and fragments from a URL or request path so
 * sensitive query tokens never enter structured logs.
 */
export function stripUrlQuery(rawUrl: string): string {
  const hashIndex = rawUrl.indexOf("#");
  const queryIndex = rawUrl.indexOf("?");
  let endIndex = rawUrl.length;
  if (queryIndex >= 0 && queryIndex < endIndex) {
    endIndex = queryIndex;
  }
  if (hashIndex >= 0 && hashIndex < endIndex) {
    endIndex = hashIndex;
  }
  return rawUrl.slice(0, endIndex) || "/";
}

/**
 * Produces a strictly allowlisted route template safe for structured logs.
 * Prevents secret path segments (e.g. password reset tokens in
 * `/api/auth/reset-password/<token>`), malformed encoded paths, and arbitrary
 * probe URLs from leaking sensitive values into application logs.
 */
export function sanitizeRequestPathForLog(rawUrl: string): string {
  const pathname = stripUrlQuery(rawUrl);
  if (ALLOWED_STATIC_LOG_PATHS.has(pathname)) {
    return pathname;
  }
  if (RESET_CALLBACK_LOG_PATTERN.test(pathname)) {
    return "/api/auth/reset-password/:token";
  }
  if (SESSION_REVOKE_LOG_PATTERN.test(pathname)) {
    return "/api/sessions/:sessionId";
  }
  if (RESOURCE_ITEM_LOG_PATTERN.test(pathname)) {
    return "/api/resources/:resourceId";
  }
  if (CATEGORY_ITEM_LOG_PATTERN.test(pathname)) {
    return "/api/categories/:categoryId";
  }
  if (TAG_ITEM_LOG_PATTERN.test(pathname)) {
    return "/api/tags/:tagId";
  }
  if (pathname.startsWith("/docs/")) {
    return "/docs/:asset";
  }
  if (pathname.startsWith("/api/auth/")) {
    return "/api/auth/[redacted]";
  }
  return "/[redacted]";
}

/**
 * Extracts strictly allowlisted, non-sensitive error metadata for logging.
 * Intentionally omits arbitrary exception messages, stack traces, SQL text,
 * parameters, custom enumerable properties, and nested `cause` payloads.
 */
export function toSafeErrorMeta(error: unknown, fallbackStatusCode?: number): SafeErrorMeta {
  const isObject = typeof error === "object" && error !== null;
  const rawName =
    isObject && "name" in error && typeof error.name === "string" && error.name.length > 0
      ? error.name
      : error instanceof Error
        ? error.constructor.name
        : typeof error;

  const errorType = SAFE_TYPE_NAMES.has(rawName) ? rawName : "Error";

  const meta: SafeErrorMeta = {
    errorType,
    hasCause: isObject && "cause" in error && error.cause !== undefined,
  };

  if (
    isObject &&
    "code" in error &&
    typeof error.code === "string" &&
    ALLOWED_ERROR_CODE_PATTERN.test(error.code)
  ) {
    meta.errorCode = error.code;
  }

  const candidateStatus =
    isObject &&
    "statusCode" in error &&
    typeof error.statusCode === "number" &&
    error.statusCode >= 400 &&
    error.statusCode < 600
      ? error.statusCode
      : fallbackStatusCode;

  if (candidateStatus !== undefined) {
    meta.statusCode = candidateStatus;
  }

  return meta;
}
