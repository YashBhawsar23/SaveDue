import { describe, expect, it } from "vitest";
import {
  JOB_LIMITS,
  boundedJobPayloadSchema,
  canonicalizeJobPayload,
  computeRetryDelayMs,
  idempotencyKeySchema,
  jobErrorCodeSchema,
  jobTypeSchema,
  sanitizeJobErrorCode,
  serializeCanonicalJobPayload,
  validateQueueTimingPolicy,
} from "./jobs.js";

describe("shared job contracts", () => {
  it("validates job types, idempotency keys, and sanitised error codes", () => {
    expect(jobTypeSchema.parse("test.synthetic_job:v1")).toBe("test.synthetic_job:v1");
    expect(() => jobTypeSchema.parse("INVALID")).toThrow();
    expect(() => jobTypeSchema.parse("a")).toThrow();
    expect(() => jobTypeSchema.parse("../escape")).toThrow();

    expect(idempotencyKeySchema.parse("resource:123:extract:v1")).toBe("resource:123:extract:v1");
    expect(() => idempotencyKeySchema.parse(" leading")).toThrow();
    expect(() =>
      idempotencyKeySchema.parse("x".repeat(JOB_LIMITS.MAX_IDEMPOTENCY_KEY_LENGTH + 1)),
    ).toThrow();

    expect(jobErrorCodeSchema.parse("LEASE_EXPIRED_MAX_ATTEMPTS")).toBe(
      "LEASE_EXPIRED_MAX_ATTEMPTS",
    );
    expect(() => jobErrorCodeSchema.parse("lowercase_bad")).toThrow();
    expect(sanitizeJobErrorCode("http-503 timeout!!")).toBe("HTTP_503_TIMEOUT");
    expect(sanitizeJobErrorCode("!!!", "FALLBACK_ERR")).toBe("FALLBACK_ERR");
  });

  it("enforces bounded JSON object payloads, canonical ordering, and adversarial shape rejection", () => {
    expect(boundedJobPayloadSchema.parse({ ok: true, count: 1 })).toEqual({ ok: true, count: 1 });
    expect(() =>
      boundedJobPayloadSchema.parse({ big: "x".repeat(JOB_LIMITS.MAX_PAYLOAD_BYTES) }),
    ).toThrow(/4096/);
    expect(serializeCanonicalJobPayload({ b: 2, a: { z: 1, y: 2 } })).toBe(
      serializeCanonicalJobPayload({ a: { y: 2, z: 1 }, b: 2 }),
    );
    expect(canonicalizeJobPayload([1, { b: 2, a: 1 }])).toEqual([1, { a: 1, b: 2 }]);

    // Reject circular references safely.
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(boundedJobPayloadSchema.safeParse(cyclic).success).toBe(false);
    expect(() => canonicalizeJobPayload(cyclic as never)).toThrow(/circular/i);

    // Reject excessive nesting depth.
    let deep: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i < JOB_LIMITS.MAX_PAYLOAD_DEPTH + 2; i += 1) {
      deep = { child: deep };
    }
    expect(boundedJobPayloadSchema.safeParse(deep).success).toBe(false);
    expect(() => canonicalizeJobPayload(deep as never)).toThrow(/depth/i);

    // Reject prototype-sensitive keys cleanly.
    const protoObj = Object.create(null) as Record<string, unknown>;
    protoObj.__proto__ = { polluted: true };
    expect(boundedJobPayloadSchema.safeParse(protoObj).success).toBe(false);
    expect(boundedJobPayloadSchema.safeParse({ constructor: "x" }).success).toBe(false);
    expect(boundedJobPayloadSchema.safeParse({ prototype: "x" }).success).toBe(false);
    expect(() => canonicalizeJobPayload(protoObj as never)).toThrow(/prototype/i);

    // Reject undefined property values, sparse arrays, non-finite numbers, and oversized arrays.
    expect(boundedJobPayloadSchema.safeParse({ missing: undefined }).success).toBe(false);
    const sparse = new Array(2);
    sparse[1] = "ok";
    expect(boundedJobPayloadSchema.safeParse({ arr: sparse }).success).toBe(false);
    expect(boundedJobPayloadSchema.safeParse({ n: Number.POSITIVE_INFINITY }).success).toBe(false);
    expect(
      boundedJobPayloadSchema.safeParse({
        arr: Array.from({ length: JOB_LIMITS.MAX_PAYLOAD_ARRAY_LENGTH + 1 }, (_, i) => i),
      }).success,
    ).toBe(false);
    expect(
      boundedJobPayloadSchema.safeParse({
        ["k".repeat(JOB_LIMITS.MAX_PAYLOAD_KEY_LENGTH + 1)]: 1,
      }).success,
    ).toBe(false);

    // Reject payloads that fit compact JSON (<4096) but exceed PostgreSQL jsonb::text formatting (>4096).
    const pgExpand: Record<string, number> = {};
    for (let i = 0; i < 200; i += 1) pgExpand[`k${i}`] = i;
    // Construct compact near-boundary object using nested short keys.
    const compactOnly: Record<string, unknown> = {};
    let idx = 0;
    while (JSON.stringify(compactOnly).length < 3850 && idx < 250) {
      compactOnly[`a${idx}`] = idx;
      idx += 1;
    }
    const bigArr: Record<string, number[]> = { x: Array.from({ length: 64 }, () => 1234567890) };
    // Ensure a genuinely compact-but-PG-overflowing payload is rejected.
    const obj: Record<string, string> = {};
    for (let i = 0; i < 120; i += 1) {
      obj[`p${String(i).padStart(3, "0")}`] = "123456789012345678901234";
    }
    const compactBytes = new TextEncoder().encode(JSON.stringify(obj)).byteLength;
    expect(compactBytes).toBeLessThanOrEqual(4096);
    expect(bigArr.x.length).toBe(64);
    expect(boundedJobPayloadSchema.safeParse(obj).success).toBe(false);
  });

  it("computes bounded exponential retry backoff with deterministic jitter", () => {
    const policy = { baseDelayMs: 1000, maxDelayMs: 10_000, jitterRatio: 0.2 };
    expect(computeRetryDelayMs(1, policy, () => 0.5)).toBe(1000);
    expect(computeRetryDelayMs(2, policy, () => 0.5)).toBe(2000);
    expect(computeRetryDelayMs(3, policy, () => 0.5)).toBe(4000);
    expect(computeRetryDelayMs(10, policy, () => 0.5)).toBe(10_000);
    expect(computeRetryDelayMs(1, policy, () => 0)).toBe(800);
    expect(computeRetryDelayMs(1, policy, () => 1)).toBe(1200);
  });

  it("validates safe timing policy hierarchy", () => {
    expect(
      validateQueueTimingPolicy({
        leaseDurationMs: 30_000,
        heartbeatIntervalMs: 10_000,
        handlerTimeoutMs: 20_000,
        batchBudgetMs: 60_000,
        shutdownGraceMs: 5_000,
        pollIntervalMs: 1_000,
        maxPollIntervalMs: 30_000,
      }),
    ).toEqual({ ok: true });

    const bad = validateQueueTimingPolicy({
      leaseDurationMs: 10_000,
      heartbeatIntervalMs: 5_000,
      handlerTimeoutMs: 30_000,
      batchBudgetMs: 10_000,
      shutdownGraceMs: 0,
      pollIntervalMs: 5_000,
      maxPollIntervalMs: 1_000,
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.issues.length).toBe(4);
    }
  });
});
