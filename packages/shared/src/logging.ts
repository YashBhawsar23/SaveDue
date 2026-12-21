const SAFE_CODE_PATTERN = /^[A-Z0-9_.:-]{1,64}$/i;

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
 * Extracts strictly allowlisted, non-sensitive error metadata for logging.
 * Intentionally omits arbitrary exception messages, stack traces, custom
 * enumerable properties, and nested `cause` payloads.
 */
export function toSafeErrorMeta(error: unknown, fallbackStatusCode?: number): SafeErrorMeta {
  const isObject = typeof error === "object" && error !== null;
  const rawName =
    isObject && "name" in error && typeof error.name === "string" && error.name.length > 0
      ? error.name
      : error instanceof Error
        ? error.constructor.name
        : typeof error;

  const errorType = SAFE_CODE_PATTERN.test(rawName) ? rawName : "Error";

  const meta: SafeErrorMeta = {
    errorType,
    hasCause: isObject && "cause" in error && error.cause !== undefined,
  };

  if (
    isObject &&
    "code" in error &&
    typeof error.code === "string" &&
    SAFE_CODE_PATTERN.test(error.code)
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
