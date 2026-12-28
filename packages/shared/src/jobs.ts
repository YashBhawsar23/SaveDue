import { z } from "zod";

export const JOB_STATUSES = ["queued", "running", "succeeded", "dead_letter", "cancelled"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const JOB_TERMINAL_STATUSES = ["succeeded", "dead_letter", "cancelled"] as const;
export type JobTerminalStatus = (typeof JOB_TERMINAL_STATUSES)[number];

export const JOB_REQUEST_SCHEDULE_KINDS = ["immediate", "scheduled"] as const;
export type JobRequestScheduleKind = (typeof JOB_REQUEST_SCHEDULE_KINDS)[number];

export const JOB_LIMITS = {
  MAX_JOB_TYPE_LENGTH: 64,
  MAX_IDEMPOTENCY_KEY_LENGTH: 128,
  MAX_IDEMPOTENCY_KEY_BYTES: 256,
  MAX_PAYLOAD_BYTES: 4096,
  MAX_PAYLOAD_DEPTH: 8,
  MAX_PAYLOAD_NODES: 256,
  MAX_PAYLOAD_ARRAY_LENGTH: 64,
  MAX_PAYLOAD_KEY_LENGTH: 64,
  DEFAULT_MAX_ATTEMPTS: 5,
  MIN_MAX_ATTEMPTS: 1,
  MAX_MAX_ATTEMPTS: 20,
  MAX_LEASE_OWNER_LENGTH: 128,
  MAX_ERROR_CODE_LENGTH: 64,
  MAX_BATCH_SIZE: 100,
  DEFAULT_BATCH_SIZE: 10,
  MAX_CONCURRENCY: 10,
  DEFAULT_CONCURRENCY: 1,
  MAX_CLEANUP_BATCH_SIZE: 500,
  DEFAULT_CLEANUP_BATCH_SIZE: 100,
} as const;

export const FORBIDDEN_PAYLOAD_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export const JOB_TYPE_REGEX = /^[a-z][a-z0-9_.:-]{1,63}$/;
export const JOB_ERROR_CODE_REGEX = /^[A-Z0-9_]{2,64}$/;

export const jobStatusSchema = z.enum(JOB_STATUSES);

export const jobTypeSchema = z
  .string()
  .min(2)
  .max(JOB_LIMITS.MAX_JOB_TYPE_LENGTH)
  .regex(
    JOB_TYPE_REGEX,
    "Job type must start with a lowercase letter and contain only a-z, 0-9, '_', '.', ':', or '-'.",
  );

export const idempotencyKeySchema = z
  .string()
  .min(1)
  .max(JOB_LIMITS.MAX_IDEMPOTENCY_KEY_LENGTH)
  .refine(
    (value) => value.trim() === value,
    "Idempotency key must not have leading/trailing whitespace.",
  )
  .refine(
    (value) => new TextEncoder().encode(value).byteLength <= JOB_LIMITS.MAX_IDEMPOTENCY_KEY_BYTES,
    `Idempotency key must not exceed ${JOB_LIMITS.MAX_IDEMPOTENCY_KEY_BYTES} UTF-8 bytes.`,
  );

export const jobErrorCodeSchema = z
  .string()
  .min(2)
  .max(JOB_LIMITS.MAX_ERROR_CODE_LENGTH)
  .regex(JOB_ERROR_CODE_REGEX, "Error code must be uppercase ASCII letters, digits, or '_'.");

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JobPayload = { [key: string]: JsonValue };

const UTF8_ENCODER = new TextEncoder();

interface ValidationStats {
  nodes: number;
}

/**
 * Estimates PostgreSQL `jsonb::text` byte length conservatively (PG inserts a
 * single space after `:` and `,` separators), ensuring accepted payloads never
 * fail PostgreSQL's `CHECK (octet_length(payload::text) <= 4096)`.
 */
function estimatePostgresJsonbBytes(value: JsonValue): number {
  if (value === null || typeof value === "boolean") {
    return value === true ? 4 : value === false ? 5 : 4;
  }
  if (typeof value === "number") {
    return String(value).length;
  }
  if (typeof value === "string") {
    return UTF8_ENCODER.encode(JSON.stringify(value)).byteLength;
  }
  if (Array.isArray(value)) {
    let bytes = 2;
    for (let i = 0; i < value.length; i += 1) {
      if (i > 0) bytes += 2; // ", "
      bytes += estimatePostgresJsonbBytes(value[i]!);
    }
    return bytes;
  }
  const keys = Object.keys(value);
  let bytes = 2;
  for (let i = 0; i < keys.length; i += 1) {
    if (i > 0) bytes += 2; // ", "
    const k = keys[i]!;
    bytes += UTF8_ENCODER.encode(JSON.stringify(k)).byteLength + 2; // ": "
    bytes += estimatePostgresJsonbBytes(value[k]!);
  }
  return bytes;
}

function validateJsonValue(
  value: unknown,
  depth: number,
  seen: WeakSet<object>,
  stats: ValidationStats,
): { ok: true } | { ok: false; message: string } {
  stats.nodes += 1;
  if (stats.nodes > JOB_LIMITS.MAX_PAYLOAD_NODES) {
    return {
      ok: false,
      message: `Job payload exceeds maximum node count (${JOB_LIMITS.MAX_PAYLOAD_NODES}).`,
    };
  }
  if (depth > JOB_LIMITS.MAX_PAYLOAD_DEPTH) {
    return {
      ok: false,
      message: `Job payload exceeds maximum nesting depth (${JOB_LIMITS.MAX_PAYLOAD_DEPTH}).`,
    };
  }
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return { ok: true };
  }
  if (typeof value === "number") {
    return Number.isFinite(value)
      ? { ok: true }
      : { ok: false, message: "Job payload numbers must be finite." };
  }
  if (typeof value !== "object") {
    return { ok: false, message: "Job payload contains a non-JSON value." };
  }
  if (seen.has(value)) {
    return { ok: false, message: "Job payload must not contain circular references." };
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      if (value.length > JOB_LIMITS.MAX_PAYLOAD_ARRAY_LENGTH) {
        return {
          ok: false,
          message: `Job payload array exceeds maximum length (${JOB_LIMITS.MAX_PAYLOAD_ARRAY_LENGTH}).`,
        };
      }
      for (let i = 0; i < value.length; i += 1) {
        if (!(i in value)) {
          return { ok: false, message: "Job payload must not contain sparse arrays." };
        }
        const child = validateJsonValue(value[i], depth + 1, seen, stats);
        if (!child.ok) return child;
      }
      return { ok: true };
    }

    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      return { ok: false, message: "Job payload must contain plain JSON objects only." };
    }

    const keys = Object.keys(value);
    for (const key of keys) {
      if (FORBIDDEN_PAYLOAD_KEYS.has(key)) {
        return { ok: false, message: "Job payload contains a forbidden prototype key." };
      }
      if (key.length === 0 || key.length > JOB_LIMITS.MAX_PAYLOAD_KEY_LENGTH) {
        return {
          ok: false,
          message: `Job payload keys must be between 1 and ${JOB_LIMITS.MAX_PAYLOAD_KEY_LENGTH} characters.`,
        };
      }
      const entry = (value as Record<string, unknown>)[key];
      if (entry === undefined) {
        return { ok: false, message: "Job payload must not contain undefined property values." };
      }
      const child = validateJsonValue(entry, depth + 1, seen, stats);
      if (!child.ok) return child;
    }
    return { ok: true };
  } finally {
    seen.delete(value);
  }
}

/**
 * Strict, bounded, cycle-safe, prototype-safe JSON object schema for job payloads.
 * Error messages never echo raw payload values.
 */
export const boundedJobPayloadSchema: z.ZodType<JobPayload> = z.custom<JobPayload>(
  (raw) => {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      return false;
    }
    const proto = Object.getPrototypeOf(raw);
    if (proto !== Object.prototype && proto !== null) {
      return false;
    }
    const seen = new WeakSet<object>();
    const res = validateJsonValue(raw, 0, seen, { nodes: 0 });
    if (!res.ok) return false;
    const compactBytes = UTF8_ENCODER.encode(JSON.stringify(raw)).byteLength;
    if (compactBytes > JOB_LIMITS.MAX_PAYLOAD_BYTES) return false;
    return estimatePostgresJsonbBytes(raw as JsonValue) <= JOB_LIMITS.MAX_PAYLOAD_BYTES;
  },
  {
    error: (issue) => {
      const raw = issue.input;
      if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
        return "Job payload must be a plain JSON object.";
      }
      const res = validateJsonValue(raw, 0, new WeakSet<object>(), { nodes: 0 });
      if (!res.ok) return res.message;
      return `Job payload must not exceed ${JOB_LIMITS.MAX_PAYLOAD_BYTES} UTF-8 bytes (including PostgreSQL jsonb formatting).`;
    },
  },
);

/**
 * Normalises a JSON value deterministically (sorted object keys recursively),
 * rejecting cycles, excessive depth, undefined properties, and prototype keys
 * instead of silently dropping data.
 */
export function canonicalizeJobPayload(
  value: JsonValue,
  depth = 0,
  seen: WeakSet<object> = new WeakSet(),
): JsonValue {
  if (depth > JOB_LIMITS.MAX_PAYLOAD_DEPTH) {
    throw new Error(`Job payload exceeds maximum nesting depth (${JOB_LIMITS.MAX_PAYLOAD_DEPTH}).`);
  }
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error("Job payload numbers must be finite.");
    }
    return value;
  }
  if (typeof value !== "object") {
    throw new Error("Job payload contains a non-JSON value.");
  }
  if (seen.has(value)) {
    throw new Error("Job payload must not contain circular references.");
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => canonicalizeJobPayload(item, depth + 1, seen));
    }
    const sorted: { [key: string]: JsonValue } = {};
    for (const key of Object.keys(value).sort()) {
      if (FORBIDDEN_PAYLOAD_KEYS.has(key)) {
        throw new Error("Job payload contains a forbidden prototype key.");
      }
      const entry = value[key];
      if (entry === undefined) {
        throw new Error("Job payload must not contain undefined property values.");
      }
      Object.defineProperty(sorted, key, {
        value: canonicalizeJobPayload(entry, depth + 1, seen),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return sorted;
  } finally {
    seen.delete(value);
  }
}

export function serializeCanonicalJobPayload(payload: JobPayload): string {
  return JSON.stringify(canonicalizeJobPayload(payload));
}

export interface RetryBackoffPolicy {
  baseDelayMs: number;
  maxDelayMs: number;
  jitterRatio: number;
}

/**
 * Computes bounded exponential backoff delay with optional bounded jitter.
 * `attemptCount` is the 1-based number of attempts already made (>= 1).
 */
export function computeRetryDelayMs(
  attemptCount: number,
  policy: RetryBackoffPolicy,
  randomUnit: () => number = Math.random,
): number {
  const safeAttempt = Math.max(1, Math.floor(attemptCount));
  const base = Math.max(0, policy.baseDelayMs);
  const max = Math.max(base, policy.maxDelayMs);
  const raw = Math.min(max, base * 2 ** (safeAttempt - 1));
  const ratio = Math.min(0.5, Math.max(0, policy.jitterRatio));
  if (ratio === 0 || raw === 0) {
    return Math.round(raw);
  }
  const r = Math.min(1, Math.max(0, randomUnit()));
  const spread = raw * ratio;
  const jittered = raw + (r * 2 - 1) * spread;
  return Math.round(Math.min(max, Math.max(0, jittered)));
}

export interface QueueTimingPolicy {
  leaseDurationMs: number;
  heartbeatIntervalMs: number;
  handlerTimeoutMs: number;
  batchBudgetMs: number;
  shutdownGraceMs: number;
  pollIntervalMs: number;
  maxPollIntervalMs: number;
}

/**
 * Validates that worker timing parameters form a safe hierarchy so heartbeats
 * fire well before lease expiry and polling/backoff remain bounded.
 */
export function validateQueueTimingPolicy(
  policy: QueueTimingPolicy,
): { ok: true } | { ok: false; issues: string[] } {
  const issues: string[] = [];

  if (policy.heartbeatIntervalMs >= policy.leaseDurationMs / 2) {
    issues.push("heartbeatIntervalMs must be strictly less than half of leaseDurationMs.");
  }
  if (policy.maxPollIntervalMs < policy.pollIntervalMs) {
    issues.push("maxPollIntervalMs must be greater than or equal to pollIntervalMs.");
  }
  if (policy.shutdownGraceMs <= 0) {
    issues.push("shutdownGraceMs must be positive.");
  }
  if (policy.handlerTimeoutMs <= 0) {
    issues.push("handlerTimeoutMs must be positive.");
  }
  if (policy.batchBudgetMs < policy.handlerTimeoutMs) {
    issues.push("batchBudgetMs must be greater than or equal to handlerTimeoutMs.");
  }

  return issues.length === 0 ? { ok: true } : { ok: false, issues };
}

export interface QueueInspectionStats {
  queued: number;
  due: number;
  running: number;
  expiredLeases: number;
  succeeded: number;
  deadLetter: number;
  cancelled: number;
  oldestDueAgeSeconds: number | null;
  dueByType?: Record<string, number>;
}

export function sanitizeJobErrorCode(raw: string | undefined, fallback = "JOB_FAILED"): string {
  if (!raw) return fallback;
  const normalized = raw
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, JOB_LIMITS.MAX_ERROR_CODE_LENGTH);
  return JOB_ERROR_CODE_REGEX.test(normalized) ? normalized : fallback;
}
