import { sanitizeJobErrorCode } from "@saved-resources/shared";

/**
 * Typed error signalling a transient failure eligible for bounded exponential
 * retry until `max_attempts` is exhausted.
 */
export class TransientJobError extends Error {
  readonly code: string;
  readonly retryable = true;
  readonly retryAfterMs: number | undefined;

  constructor(code: string, message?: string, retryAfterMs?: number) {
    super(message ?? code);
    this.name = "TransientJobError";
    this.code = sanitizeJobErrorCode(code, "TRANSIENT_FAILURE");
    this.retryAfterMs =
      retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs >= 0
        ? Math.min(300_000, Math.round(retryAfterMs))
        : undefined;
  }
}

/**
 * Typed error signalling a permanent failure that must transition immediately
 * to `dead_letter` without further automatic retries.
 */
export class PermanentJobError extends Error {
  readonly code: string;
  readonly retryable = false;

  constructor(code: string, message?: string) {
    super(message ?? code);
    this.name = "PermanentJobError";
    this.code = sanitizeJobErrorCode(code, "PERMANENT_FAILURE");
  }
}

export interface ClassifiedJobError {
  code: string;
  permanent: boolean;
  retryAfterMs?: number;
}

/**
 * Classifies any thrown handler error into a safe, bounded uppercase code
 * and retryability flag without exposing raw exception messages, stacks,
 * URLs, payloads, or secrets.
 */
export function classifyJobError(error: unknown): ClassifiedJobError {
  if (error instanceof PermanentJobError) {
    return { code: error.code, permanent: true };
  }
  if (error instanceof TransientJobError) {
    return {
      code: error.code,
      permanent: false,
      ...(error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : {}),
    };
  }
  if (error instanceof Error && error.name === "AbortError") {
    return { code: "HANDLER_TIMEOUT", permanent: false };
  }
  return { code: "UNHANDLED_JOB_ERROR", permanent: false };
}
