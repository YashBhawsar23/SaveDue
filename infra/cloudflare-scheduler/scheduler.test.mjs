import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import scheduler, {
  BATCH_CRON,
  BATCH_FALLBACK_CRON,
  CLEANUP_PRIMARY_CRON,
  CLEANUP_RECOVERY_CRON,
  classifyErrorResponse,
  MAX_OVERLAP_RETRIES,
  MAX_RESPONSE_BYTES,
  MAX_RETRY_AFTER_SLEEP_MS,
  MAX_TRANSIENT_ATTEMPTS,
  OVERLAP_RETRY_DELAYS_MS,
  resolveModeForCron,
  runScheduledDispatch,
  TRANSIENT_RETRY_DELAYS_MS,
  validateDispatchUrl,
} from "./src/index.mjs";

const VALID_URL = "https://savedue-private-beta.onrender.com/internal/worker/dispatch";
const VALID_SECRET = "scheduler_secret_value_with_entropy_1234567890";

function makeLogger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

function makeResponse(status, body, headers = {}) {
  return new Response(body !== undefined ? JSON.stringify(body) : "", {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function validBatchBody(overrides = {}) {
  return {
    status: "completed",
    mode: "batch",
    durationMs: 1200,
    jobs: {
      batchStatus: "completed",
      cleanupComplete: false,
      summaryValid: true,
      invalidSummaryReason: null,
      discoveryFailed: false,
      reconcileFailed: false,
      claimed: 1,
      succeeded: 1,
      retried: 0,
      deadLettered: 0,
      timedOut: 0,
      leaseLost: 0,
      skippedStaleBeforeStart: 0,
      interrupted: 0,
      workerRssMb: 79.2,
      hasJobFailures: false,
    },
    ...overrides,
  };
}

function validCleanupBody(overrides = {}) {
  return {
    status: "completed",
    mode: "cleanup",
    durationMs: 450,
    jobs: {
      batchStatus: null,
      cleanupComplete: true,
      summaryValid: true,
      invalidSummaryReason: null,
      discoveryFailed: false,
      reconcileFailed: false,
      claimed: 0,
      succeeded: 0,
      retried: 0,
      deadLettered: 0,
      timedOut: 0,
      leaseLost: 0,
      skippedStaleBeforeStart: 0,
      interrupted: 0,
      workerRssMb: 68.1,
      hasJobFailures: false,
    },
    ...overrides,
  };
}

describe("Cloudflare Worker Scheduler (FIX-S19R-03 & FIX-S19R2-03)", () => {
  it("uses non-overlapping UTC cron schedules including functional 0,30 fallback and rejects unknown expressions", () => {
    expect(resolveModeForCron(BATCH_CRON)).toBe("batch");
    expect(resolveModeForCron(BATCH_FALLBACK_CRON)).toBe("batch");
    expect(resolveModeForCron(CLEANUP_PRIMARY_CRON)).toBe("cleanup");
    expect(resolveModeForCron(CLEANUP_RECOVERY_CRON)).toBe("cleanup");
    expect(resolveModeForCron("0 3 * * *")).toBeNull();
    expect(resolveModeForCron("*/20 * * * *")).toBeNull();

    for (const batchExpr of [BATCH_CRON, BATCH_FALLBACK_CRON]) {
      const batchMinutes = new Set(
        batchExpr
          .split(" ")[0]
          .split(",")
          .map((m) => Number(m)),
      );
      expect(batchMinutes.has(Number(CLEANUP_PRIMARY_CRON.split(" ")[0]))).toBe(false);
      expect(batchMinutes.has(Number(CLEANUP_RECOVERY_CRON.split(" ")[0]))).toBe(false);
    }
  });

  it("validates strict HTTPS dispatch endpoint URL and rejects HTTP/query/credentials", () => {
    expect(validateDispatchUrl(VALID_URL)).toBe(VALID_URL);
    expect(() => validateDispatchUrl("http://example.com/internal/worker/dispatch")).toThrow(
      /INSECURE/,
    );
    expect(() => validateDispatchUrl(`${VALID_URL}?foo=1`)).toThrow(/UNSAFE/);
    expect(() => validateDispatchUrl("https://u:p@example.com/internal/worker/dispatch")).toThrow(
      /UNSAFE/,
    );
    expect(() => validateDispatchUrl("https://example.com/wrong/path")).toThrow(
      /INVALID_DISPATCH_PATH/,
    );
  });

  it("rejects direct HTTP fetch requests with 404 no-store", async () => {
    const res = await scheduler.fetch();
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("FIX-S19R2-03: rejects HTTP 200 HTML, empty {}, failed status, mode mismatch, contradictory status, and oversized bodies", async () => {
    const env = { DISPATCH_URL: VALID_URL, WORKER_DISPATCH_SECRET: VALID_SECRET };

    // HTML page with 200 OK
    await expect(
      runScheduledDispatch({ cron: BATCH_CRON }, env, {
        fetchFn: vi.fn().mockResolvedValue(
          new Response("<html><body>Warming up</body></html>", {
            status: 200,
            headers: { "content-type": "text/html" },
          }),
        ),
        logger: makeLogger(),
      }),
    ).rejects.toThrow(/NON_JSON_CONTENT_TYPE/);

    // Empty `{}` JSON with 200 OK
    await expect(
      runScheduledDispatch({ cron: BATCH_CRON }, env, {
        fetchFn: vi.fn().mockResolvedValue(makeResponse(200, {})),
        logger: makeLogger(),
      }),
    ).rejects.toThrow(/UNEXPECTED_STATUS/);

    // `{"status":"failed"}` with 200 OK
    await expect(
      runScheduledDispatch({ cron: BATCH_CRON }, env, {
        fetchFn: vi.fn().mockResolvedValue(makeResponse(200, { status: "failed" })),
        logger: makeLogger(),
      }),
    ).rejects.toThrow(/UNEXPECTED_STATUS/);

    // Mode mismatch
    await expect(
      runScheduledDispatch({ cron: BATCH_CRON }, env, {
        fetchFn: vi.fn().mockResolvedValue(makeResponse(200, validCleanupBody())),
        logger: makeLogger(),
      }),
    ).rejects.toThrow(/MODE_MISMATCH/);

    // Contradictory completed status with deadLettered > 0 (arithmetically consistent counts)
    await expect(
      runScheduledDispatch({ cron: BATCH_CRON }, env, {
        fetchFn: vi.fn().mockResolvedValue(
          makeResponse(
            200,
            validBatchBody({
              status: "completed",
              jobs: { ...validBatchBody().jobs, claimed: 1, succeeded: 0, deadLettered: 1 },
            }),
          ),
        ),
        logger: makeLogger(),
      }),
    ).rejects.toThrow(/CONTRADICTORY_COMPLETED_STATUS/);

    // Contradictory job counts (succeeded + deadLettered > claimed)
    await expect(
      runScheduledDispatch({ cron: BATCH_CRON }, env, {
        fetchFn: vi.fn().mockResolvedValue(
          makeResponse(
            200,
            validBatchBody({
              status: "completed_with_failures",
              jobs: {
                ...validBatchBody().jobs,
                claimed: 1,
                succeeded: 1,
                deadLettered: 1,
                hasJobFailures: true,
              },
            }),
          ),
        ),
        logger: makeLogger(),
      }),
    ).rejects.toThrow(/CONTRADICTORY_JOB_COUNTS/);

    // Oversized response body rejected without unbounded allocation
    await expect(
      runScheduledDispatch({ cron: BATCH_CRON }, env, {
        fetchFn: vi.fn().mockResolvedValue(
          new Response(JSON.stringify({ padding: "x".repeat(MAX_RESPONSE_BYTES + 200) }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
        logger: makeLogger(),
      }),
    ).rejects.toThrow(/RESPONSE_TOO_LARGE/);

    // Missing leaseLost / summaryValid / reconcileFailed rejected
    const missingLease = validBatchBody();
    delete missingLease.jobs.leaseLost;
    await expect(
      runScheduledDispatch({ cron: BATCH_CRON }, env, {
        fetchFn: vi.fn().mockResolvedValue(makeResponse(200, missingLease)),
        logger: makeLogger(),
      }),
    ).rejects.toThrow(/INVALID_JOBS_LEASELOST/);

    // Contradictory leaseLost + claimed counts rejected
    await expect(
      runScheduledDispatch({ cron: BATCH_CRON }, env, {
        fetchFn: vi.fn().mockResolvedValue(
          makeResponse(
            200,
            validBatchBody({
              jobs: { ...validBatchBody().jobs, leaseLost: 1, skippedStaleBeforeStart: 2 },
            }),
          ),
        ),
        logger: makeLogger(),
      }),
    ).rejects.toThrow(/CONTRADICTORY_LEASE_COUNTERS/);

    // Contradictory completed_with_failures without any failure flag rejected
    await expect(
      runScheduledDispatch({ cron: BATCH_CRON }, env, {
        fetchFn: vi
          .fn()
          .mockResolvedValue(
            makeResponse(200, validBatchBody({ status: "completed_with_failures" })),
          ),
        logger: makeLogger(),
      }),
    ).rejects.toThrow(/CONTRADICTORY_DEGRADED_STATUS/);

    // Reconcile failure cannot report status=completed
    await expect(
      runScheduledDispatch({ cron: BATCH_CRON }, env, {
        fetchFn: vi
          .fn()
          .mockResolvedValue(
            makeResponse(
              200,
              validBatchBody({ jobs: { ...validBatchBody().jobs, reconcileFailed: true } }),
            ),
          ),
        logger: makeLogger(),
      }),
    ).rejects.toThrow(/CONTRADICTORY_COMPLETED_STATUS/);
  });

  it("FIX-S19R2-03: rejects redirects without forwarding Authorization headers and enforces fetch deadline", async () => {
    const fetchRedirect = vi
      .fn()
      .mockResolvedValue(
        new Response("", { status: 302, headers: { location: "https://evil.example.invalid/" } }),
      );
    await expect(
      runScheduledDispatch(
        { cron: BATCH_FALLBACK_CRON },
        { DISPATCH_URL: VALID_URL, WORKER_DISPATCH_SECRET: VALID_SECRET },
        { fetchFn: fetchRedirect, logger: makeLogger() },
      ),
    ).rejects.toThrow("SCHEDULER_REDIRECT_REJECTED");
    expect(fetchRedirect).toHaveBeenCalledTimes(1);
    expect(fetchRedirect.mock.calls[0][1].redirect).toBe("manual");

    const fetchHang = vi.fn().mockImplementation(
      (_url, opts) =>
        new Promise((_resolve, reject) => {
          opts.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        }),
    );
    const sleepFn = vi.fn().mockResolvedValue(undefined);
    await expect(
      runScheduledDispatch(
        { cron: BATCH_FALLBACK_CRON },
        { DISPATCH_URL: VALID_URL, WORKER_DISPATCH_SECRET: VALID_SECRET },
        { fetchFn: fetchHang, sleepFn, fetchTimeoutMs: 25, logger: makeLogger() },
      ),
    ).rejects.toThrow("SCHEDULER_NETWORK_FAILURE");
    expect(fetchHang).toHaveBeenCalledTimes(MAX_TRANSIENT_ATTEMPTS);
    expect(sleepFn.mock.calls.map((c) => c[0])).toEqual([...TRANSIENT_RETRY_DELAYS_MS]);
  });

  it("distinguishes 200 completed from 200 completed_with_failures and supports 0,30 fallback", async () => {
    const logger = makeLogger();
    const okRes = await runScheduledDispatch(
      { cron: BATCH_FALLBACK_CRON },
      { DISPATCH_URL: VALID_URL, WORKER_DISPATCH_SECRET: VALID_SECRET },
      { fetchFn: vi.fn().mockResolvedValue(makeResponse(200, validBatchBody())), logger },
    );
    expect(okRes).toEqual({ ok: true, outcome: "completed", attempts: 1, status: 200 });

    const degradedRes = await runScheduledDispatch(
      { cron: BATCH_CRON },
      { DISPATCH_URL: VALID_URL, WORKER_DISPATCH_SECRET: VALID_SECRET },
      {
        fetchFn: vi.fn().mockResolvedValue(
          makeResponse(
            200,
            validBatchBody({
              status: "completed_with_failures",
              jobs: {
                ...validBatchBody().jobs,
                claimed: 2,
                succeeded: 1,
                deadLettered: 1,
                hasJobFailures: true,
              },
            }),
          ),
        ),
        logger,
      },
    );
    expect(degradedRes.outcome).toBe("completed_with_failures");
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it("retries bounded 409 overlap to avoid starving cleanup, never lets short Retry-After shrink floor, and never reports persistent 409 as success", async () => {
    // Short Retry-After: 3 MUST NOT shrink the 10s first overlap backoff floor.
    const sleepRecover = vi.fn().mockResolvedValue(undefined);
    const fetchRecover = vi
      .fn()
      .mockResolvedValueOnce(
        makeResponse(
          409,
          { status: "already_running", mode: "cleanup", priorityReserved: true },
          { "retry-after": "3" },
        ),
      )
      .mockResolvedValueOnce(makeResponse(200, validCleanupBody()));
    const recovered = await runScheduledDispatch(
      { cron: CLEANUP_PRIMARY_CRON },
      { DISPATCH_URL: VALID_URL, WORKER_DISPATCH_SECRET: VALID_SECRET },
      { fetchFn: fetchRecover, sleepFn: sleepRecover, logger: makeLogger() },
    );
    expect(recovered).toEqual({ ok: true, outcome: "completed", attempts: 2, status: 200 });
    expect(sleepRecover.mock.calls.map((c) => c[0])).toEqual([10_000]);

    // Persistent 409 (e.g. terminating worker or old API without priorityReserved) exhausts bounded retries,
    // emits scheduler.cleanup_missed, and NEVER classifies as success.
    const sleepPersist = vi.fn().mockResolvedValue(undefined);
    const logger = makeLogger();
    const fetchFn = vi.fn(() => Promise.resolve(makeResponse(409, { status: "terminating" })));
    const result = await runScheduledDispatch(
      { cron: CLEANUP_PRIMARY_CRON },
      { DISPATCH_URL: VALID_URL, WORKER_DISPATCH_SECRET: VALID_SECRET },
      { fetchFn, sleepFn: sleepPersist, logger },
    );
    expect(result.ok).toBe(false);
    expect(result.outcome).toBe("deferred_overlap");
    expect(result.reason).toBe("terminating");
    expect(result.attempts).toBe(MAX_OVERLAP_RETRIES + 1);
    expect(fetchFn).toHaveBeenCalledTimes(MAX_OVERLAP_RETRIES + 1);
    expect(sleepPersist.mock.calls.map((c) => c[0])).toEqual([...OVERLAP_RETRY_DELAYS_MS]);
    const missedLog = JSON.parse(logger.error.mock.calls[0][0]);
    expect(missedLog.event).toBe("scheduler.cleanup_missed");
    expect(missedLog.failureClass).toBe("active_worker_overlap");
  });

  it("recovers scheduled cleanup with fake clock across 40s, 55s, and 62.5s active workers even when API sends Retry-After: 5", async () => {
    for (const activeDurationMs of [40_000, 55_000, 62_500]) {
      let clock = 0;
      const delays = [];
      const sleepFn = vi.fn(async (ms) => {
        delays.push(ms);
        clock += ms;
      });
      const fetchFn = vi.fn(async () => {
        if (clock < activeDurationMs) {
          return makeResponse(
            409,
            { status: "already_running", mode: "cleanup", priorityReserved: true },
            { "retry-after": "5" },
          );
        }
        return makeResponse(200, validCleanupBody());
      });
      const res = await runScheduledDispatch(
        { cron: CLEANUP_PRIMARY_CRON },
        { DISPATCH_URL: VALID_URL, WORKER_DISPATCH_SECRET: VALID_SECRET },
        { fetchFn, sleepFn, logger: makeLogger(), nowFn: () => clock },
      );
      expect(res.ok).toBe(true);
      expect(res.outcome).toBe("completed");
      // Strictly leaves at least 80s inside the 150s budget for the cleanup execution itself.
      expect(clock).toBeLessThanOrEqual(70_000);
      expect(150_000 - clock).toBeGreaterThanOrEqual(80_000);
      // Every wait honors the intended backoff floor (never shrunk to 5s).
      expect(delays.every((d, i) => d >= OVERLAP_RETRY_DELAYS_MS[i])).toBe(true);
    }
  });

  it("handles mixed transient gateway 502 and 409 overlap retries within bounded total budget", async () => {
    let clock = 0;
    const delays = [];
    const sleepFn = vi.fn(async (ms) => {
      delays.push(ms);
      clock += ms;
    });
    const fetchMixed = vi
      .fn()
      .mockImplementationOnce(
        async () =>
          new Response("<html>Bad Gateway</html>", {
            status: 502,
            headers: { "content-type": "text/html" },
          }),
      )
      .mockImplementationOnce(async () =>
        makeResponse(
          409,
          { status: "already_running", mode: "cleanup", priorityReserved: true },
          { "retry-after": "5" },
        ),
      )
      .mockImplementationOnce(async () =>
        makeResponse(
          409,
          { status: "cleanup_priority_reserved", mode: "batch", priorityReserved: true },
          { "retry-after": "10" },
        ),
      )
      .mockImplementationOnce(async () => makeResponse(200, validCleanupBody()));

    const res = await runScheduledDispatch(
      { cron: CLEANUP_PRIMARY_CRON },
      { DISPATCH_URL: VALID_URL, WORKER_DISPATCH_SECRET: VALID_SECRET },
      { fetchFn: fetchMixed, sleepFn, logger: makeLogger(), nowFn: () => clock },
    );
    expect(res).toEqual({ ok: true, outcome: "completed", attempts: 4, status: 200 });
    // Transient 502 -> 5s; Overlap #1 -> 10s (not shrunk to 5s); Overlap #2 -> 15s (not shrunk to 10s).
    expect(delays).toEqual([5_000, 10_000, 15_000]);
    expect(clock).toBe(30_000);
  });

  it("honors bounded 429 Retry-After with at most 1 retry and defers when wait is too long", async () => {
    const sleepFn = vi.fn().mockResolvedValue(undefined);
    const fetchShort = vi
      .fn()
      .mockResolvedValueOnce(makeResponse(429, { status: "cooldown" }, { "retry-after": "5" }))
      .mockResolvedValueOnce(makeResponse(200, validBatchBody()));

    const shortRes = await runScheduledDispatch(
      { cron: BATCH_CRON },
      { DISPATCH_URL: VALID_URL, WORKER_DISPATCH_SECRET: VALID_SECRET },
      { fetchFn: fetchShort, sleepFn, logger: makeLogger() },
    );
    expect(shortRes.outcome).toBe("completed");
    expect(shortRes.attempts).toBe(2);
    expect(sleepFn).toHaveBeenCalledWith(5_000);

    const sleepLong = vi.fn().mockResolvedValue(undefined);
    const fetchLong = vi
      .fn()
      .mockResolvedValue(
        makeResponse(
          429,
          { status: "cooldown" },
          { "retry-after": String(Math.ceil((MAX_RETRY_AFTER_SLEEP_MS + 10_000) / 1000)) },
        ),
      );
    const longRes = await runScheduledDispatch(
      { cron: BATCH_CRON },
      { DISPATCH_URL: VALID_URL, WORKER_DISPATCH_SECRET: VALID_SECRET },
      { fetchFn: fetchLong, sleepFn: sleepLong, logger: makeLogger() },
    );
    expect(longRes.ok).toBe(false);
    expect(longRes.outcome).toBe("deferred_cooldown");
    expect(sleepLong).not.toHaveBeenCalled();
  });

  it("uses bounded cold-start backoff on upstream 502/503/504/network errors, respects 503 Retry-After, and skips retries on structured app errors and 401", async () => {
    const sleepFn = vi.fn().mockResolvedValue(undefined);
    const fetchColdStart = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("<html>Bad Gateway</html>", {
          status: 502,
          headers: { "content-type": "text/html" },
        }),
      )
      .mockResolvedValueOnce(
        new Response("Service Unavailable", {
          status: 503,
          headers: { "content-type": "text/plain", "retry-after": "8" },
        }),
      )
      .mockResolvedValueOnce(makeResponse(200, validCleanupBody()));

    const recovered = await runScheduledDispatch(
      { cron: CLEANUP_PRIMARY_CRON },
      { DISPATCH_URL: VALID_URL, WORKER_DISPATCH_SECRET: VALID_SECRET },
      { fetchFn: fetchColdStart, sleepFn, logger: makeLogger() },
    );
    expect(recovered.outcome).toBe("completed");
    expect(recovered.attempts).toBe(3);
    // Attempt 1 -> 5s base backoff; attempt 2 -> max(15s base, 8s Retry-After) = 15s.
    expect(sleepFn.mock.calls.map((c) => c[0])).toEqual([5_000, 15_000]);

    // Structured SaveDue 502 unverified_outcome MUST NOT be retried blindly.
    const app502Logger = makeLogger();
    const fetchApp502 = vi.fn().mockResolvedValue(
      makeResponse(502, {
        status: "unverified_outcome",
        reason: "missing_summary",
        mode: "cleanup",
      }),
    );
    await expect(
      runScheduledDispatch(
        { cron: CLEANUP_PRIMARY_CRON },
        { DISPATCH_URL: VALID_URL, WORKER_DISPATCH_SECRET: VALID_SECRET },
        { fetchFn: fetchApp502, sleepFn: vi.fn(), logger: app502Logger },
      ),
    ).rejects.toThrow("SCHEDULER_HTTP_502");
    expect(fetchApp502).toHaveBeenCalledTimes(1);
    const app502Event = JSON.parse(app502Logger.error.mock.calls[0][0]);
    expect(app502Event.event).toBe("scheduler.cleanup_missed");
    expect(app502Event.failureClass).toBe("application_unverified_outcome");
    expect(app502Event.reason).toBe("missing_summary");

    // Structured SaveDue 504 timeout MUST NOT be retried blindly.
    const fetchApp504 = vi
      .fn()
      .mockResolvedValue(makeResponse(504, { status: "timeout", mode: "batch" }));
    await expect(
      runScheduledDispatch(
        { cron: BATCH_CRON },
        { DISPATCH_URL: VALID_URL, WORKER_DISPATCH_SECRET: VALID_SECRET },
        { fetchFn: fetchApp504, sleepFn: vi.fn(), logger: makeLogger() },
      ),
    ).rejects.toThrow("SCHEDULER_HTTP_504");
    expect(fetchApp504).toHaveBeenCalledTimes(1);

    // 401 auth failure -> 0 retries.
    const fetchAuthFail = vi.fn().mockResolvedValue(makeResponse(401, { error: "unauthorized" }));
    await expect(
      runScheduledDispatch(
        { cron: CLEANUP_PRIMARY_CRON },
        { DISPATCH_URL: VALID_URL, WORKER_DISPATCH_SECRET: VALID_SECRET },
        { fetchFn: fetchAuthFail, sleepFn: vi.fn(), logger: makeLogger() },
      ),
    ).rejects.toThrow("SCHEDULER_HTTP_401");
    expect(fetchAuthFail).toHaveBeenCalledTimes(1);

    // Exhausted network retries emit cleanup_missed on cleanup recovery cron without leaking secret.
    const netSleep = vi.fn().mockResolvedValue(undefined);
    const logger = makeLogger();
    const fetchNetFail = vi.fn().mockRejectedValue(new Error("ECONNRESET"));
    await expect(
      runScheduledDispatch(
        { cron: CLEANUP_RECOVERY_CRON },
        { DISPATCH_URL: VALID_URL, WORKER_DISPATCH_SECRET: VALID_SECRET },
        { fetchFn: fetchNetFail, sleepFn: netSleep, logger },
      ),
    ).rejects.toThrow("SCHEDULER_NETWORK_FAILURE");
    expect(fetchNetFail).toHaveBeenCalledTimes(MAX_TRANSIENT_ATTEMPTS);
    expect(netSleep.mock.calls.map((c) => c[0])).toEqual([...TRANSIENT_RETRY_DELAYS_MS]);
    const netEvent = JSON.parse(logger.error.mock.calls[0][0]);
    expect(netEvent.event).toBe("scheduler.cleanup_missed");
    expect(netEvent.failureClass).toBe("network_or_timeout");
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain(VALID_SECRET);
  });

  it("enforces bounded total execution budget and stops retrying when budget cannot fit backoff", async () => {
    let clock = 1_000;
    const sleepFn = vi.fn().mockImplementation(async (ms) => {
      clock += ms;
    });
    const fetchGateway = vi.fn().mockImplementation(async () => {
      clock += 2_000;
      return new Response("Bad Gateway", {
        status: 502,
        headers: { "content-type": "text/html" },
      });
    });
    const logger = makeLogger();
    await expect(
      runScheduledDispatch(
        { cron: BATCH_CRON },
        { DISPATCH_URL: VALID_URL, WORKER_DISPATCH_SECRET: VALID_SECRET },
        {
          fetchFn: fetchGateway,
          sleepFn,
          logger,
          maxTotalExecutionMs: 20_000,
          nowFn: () => clock,
        },
      ),
    ).rejects.toThrow("SCHEDULER_HTTP_502");
    // Attempt 1 (2s elapsed, 18s left) sleeps 5s (7s elapsed).
    // Attempt 2 (9s elapsed, 11s left) cannot fit 15s + 1s -> stops loudly!
    expect(fetchGateway).toHaveBeenCalledTimes(2);
    expect(sleepFn).toHaveBeenCalledTimes(1);
    expect(
      classifyErrorResponse(502, { ok: false, reason: "non_json_content_type" }, "batch"),
    ).toEqual({
      retryable: true,
      failureClass: "upstream_gateway",
      reason: "non_json_content_type",
    });
  });

  it("enforces remaining total budget across 429 Retry-After, 503 Retry-After, and per-attempt fetch timeouts", async () => {
    // 429 Retry-After exceeding remaining total budget defers without sleeping.
    let clock429 = 0;
    const sleep429 = vi.fn();
    const fetch429 = vi
      .fn()
      .mockResolvedValue(makeResponse(429, { status: "cooldown" }, { "retry-after": "10" }));
    const res429 = await runScheduledDispatch(
      { cron: BATCH_CRON },
      { DISPATCH_URL: VALID_URL, WORKER_DISPATCH_SECRET: VALID_SECRET },
      {
        fetchFn: fetch429,
        sleepFn: sleep429,
        logger: makeLogger(),
        maxTotalExecutionMs: 8_000,
        nowFn: () => clock429,
      },
    );
    expect(res429.ok).toBe(false);
    expect(res429.outcome).toBe("deferred_cooldown");
    expect(sleep429).not.toHaveBeenCalled();

    // 503 Retry-After exceeding remaining total budget stops loudly without sleeping.
    let clock503 = 0;
    const sleep503 = vi.fn();
    const fetch503 = vi.fn().mockResolvedValue(
      new Response("Service Unavailable", {
        status: 503,
        headers: { "content-type": "text/plain", "retry-after": "12" },
      }),
    );
    await expect(
      runScheduledDispatch(
        { cron: BATCH_CRON },
        { DISPATCH_URL: VALID_URL, WORKER_DISPATCH_SECRET: VALID_SECRET },
        {
          fetchFn: fetch503,
          sleepFn: sleep503,
          logger: makeLogger(),
          maxTotalExecutionMs: 10_000,
          nowFn: () => clock503,
        },
      ),
    ).rejects.toThrow("SCHEDULER_HTTP_503");
    expect(fetch503).toHaveBeenCalledTimes(1);
    expect(sleep503).not.toHaveBeenCalled();

    // Per-attempt timeout is clamped to remainingBudgetMs when smaller than fetchTimeoutMs.
    const started = Date.now();
    const fetchClamped = vi.fn().mockImplementation(
      (_url, opts) =>
        new Promise((_resolve, reject) => {
          opts.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        }),
    );
    await expect(
      runScheduledDispatch(
        { cron: BATCH_CRON },
        { DISPATCH_URL: VALID_URL, WORKER_DISPATCH_SECRET: VALID_SECRET },
        {
          fetchFn: fetchClamped,
          sleepFn: vi.fn().mockResolvedValue(undefined),
          logger: makeLogger(),
          fetchTimeoutMs: 120_000,
          maxTotalExecutionMs: 60,
          retryDelaysMs: [],
        },
      ),
    ).rejects.toThrow("SCHEDULER_NETWORK_FAILURE");
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(fetchClamped).toHaveBeenCalledTimes(1);
  });

  it("remains backwards compatible with old API responses lacking new optional fields", async () => {
    const oldApiBody = validBatchBody();
    delete oldApiBody.jobs.drainIncomplete;
    const res = await runScheduledDispatch(
      { cron: BATCH_CRON },
      { DISPATCH_URL: VALID_URL, WORKER_DISPATCH_SECRET: VALID_SECRET },
      {
        fetchFn: vi.fn().mockResolvedValue(makeResponse(200, oldApiBody)),
        logger: makeLogger(),
      },
    );
    expect(res).toEqual({ ok: true, outcome: "completed", attempts: 1, status: 200 });

    const old502 = vi.fn().mockResolvedValue(
      makeResponse(502, {
        status: "unverified_outcome",
        reason: "missing_summary",
        mode: "batch",
      }),
    );
    await expect(
      runScheduledDispatch(
        { cron: BATCH_CRON },
        { DISPATCH_URL: VALID_URL, WORKER_DISPATCH_SECRET: VALID_SECRET },
        { fetchFn: old502, sleepFn: vi.fn(), logger: makeLogger() },
      ),
    ).rejects.toThrow("SCHEDULER_HTTP_502");
    expect(old502).toHaveBeenCalledTimes(1);
  });

  it("disables unnecessary public workers.dev and preview URL exposure in wrangler.toml", () => {
    const wranglerPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "wrangler.toml");
    const contents = fs.readFileSync(wranglerPath, "utf8");
    expect(contents).toMatch(/^workers_dev\s*=\s*false$/m);
    expect(contents).toMatch(/^preview_urls\s*=\s*false$/m);
  });
});
