/**
 * SaveDue Cloudflare Workers Free Cron Scheduler (Stage 19-R2 hardened).
 *
 * Security & reliability invariants:
 * - Zero runtime dependencies; pure ESM suitable for Cloudflare Workers Free (10 ms CPU cap).
 * - Public HTTP `fetch()` requests ALWAYS receive 404 (cron-only worker).
 * - Non-overlapping UTC schedules (uses 3 of 5 free triggers by default):
 *     - `0,20,40 * * * *` -> mode `"batch"` (default)
 *     - `0,30 * * * *`    -> mode `"batch"` (cost-saving fallback, ~33% fewer Neon wakes)
 *     - `10 3 * * *`      -> mode `"cleanup"` (primary daily cleanup)
 *     - `10 15 * * *`     -> mode `"cleanup"` (idempotent recovery window for missed 03:10 run)
 * - Validates `DISPATCH_URL` is strict `https://` ending in `/internal/worker/dispatch`.
 * - Rejects HTTP redirects (`redirect: "manual"`) without forwarding Authorization headers.
 * - Enforces bounded fetch deadline and streaming response-body size limit (`16 KiB`).
 * - Strictly validates HTTP 200 JSON schema, requested `mode`, and non-contradictory `jobs` summary.
 * - Never classifies `409 already_running`, `429 cooldown`, HTML, `{}`, or `{"status":"failed"}` as success.
 * - Limits retries strictly to 1 bounded retry on transient network/502/503/504/short-429.
 * - Never logs secrets, headers, or user data.
 */

export const BATCH_CRON = "0,20,40 * * * *";
export const BATCH_FALLBACK_CRON = "0,30 * * * *";
export const CLEANUP_PRIMARY_CRON = "10 3 * * *";
export const CLEANUP_RECOVERY_CRON = "10 15 * * *";

export const SCHEDULE_MODE_MAP = Object.freeze({
  [BATCH_CRON]: "batch",
  [BATCH_FALLBACK_CRON]: "batch",
  [CLEANUP_PRIMARY_CRON]: "cleanup",
  [CLEANUP_RECOVERY_CRON]: "cleanup",
});

export const MAX_RETRY_AFTER_SLEEP_MS = 15_000;
export const TRANSIENT_RETRY_DELAY_MS = 3_000;
export const TRANSIENT_RETRY_DELAYS_MS = Object.freeze([5_000, 15_000, 25_000]);
export const OVERLAP_RETRY_DELAYS_MS = Object.freeze([10_000, 15_000, 20_000, 25_000]);
export const MAX_TRANSIENT_ATTEMPTS = TRANSIENT_RETRY_DELAYS_MS.length + 1;
export const MAX_OVERLAP_RETRIES = OVERLAP_RETRY_DELAYS_MS.length;
export const FETCH_TIMEOUT_MS = 120_000;
export const MAX_TOTAL_EXECUTION_MS = 150_000;
export const MAX_RESPONSE_BYTES = 16_384;

const SAFE_REASON_PATTERN = /^[a-z0-9_]{1,64}$/;

/**
 * Classifies non-200 HTTP responses so the scheduler distinguishes upstream
 * cold-start/gateway outages (retryable with bounded backoff) from structured
 * SaveDue application failures (fail loudly without blind retry loops).
 */
export function classifyErrorResponse(status, parsedBody, expectedMode) {
  const body = parsedBody?.ok ? parsedBody.value : null;
  const bodyStatus = typeof body?.status === "string" ? body.status : null;
  const bodyMode = typeof body?.mode === "string" ? body.mode : null;
  const rawReason =
    typeof body?.reason === "string" && SAFE_REASON_PATTERN.test(body.reason) ? body.reason : null;

  if (status === 401 || status === 403) {
    return { retryable: false, failureClass: "auth_error", reason: "unauthorized" };
  }
  if (status === 400 || status === 404) {
    return { retryable: false, failureClass: "config_error", reason: `http_${status}` };
  }
  if (status === 502 || status === 503 || status === 504) {
    // Distinguish SaveDue structured application responses from upstream proxy errors.
    if (bodyStatus === "unverified_outcome") {
      return {
        retryable: false,
        failureClass: "application_unverified_outcome",
        reason: rawReason ?? "unverified_outcome",
      };
    }
    if (bodyStatus === "timeout" && (bodyMode === expectedMode || bodyMode === null)) {
      return {
        retryable: false,
        failureClass: "application_timeout",
        reason: "worker_timeout",
      };
    }
    if (bodyStatus === "failed" && bodyMode === expectedMode) {
      return {
        retryable: false,
        failureClass: "application_failed",
        reason: rawReason ?? "worker_failed",
      };
    }
    return {
      retryable: true,
      failureClass: "upstream_gateway",
      reason: parsedBody?.ok ? "unrecognized_error_body" : (parsedBody?.reason ?? "upstream_error"),
    };
  }
  if (status >= 500) {
    if (bodyStatus === "failed") {
      return {
        retryable: false,
        failureClass: "application_failed",
        reason: rawReason ?? "worker_failed",
      };
    }
    return {
      retryable: false,
      failureClass: "application_error",
      reason: `http_${status}`,
    };
  }
  return { retryable: false, failureClass: "http_error", reason: `http_${status}` };
}

const ALLOWED_BATCH_STATUSES = new Set([
  "completed",
  "aborted",
  "budget_exhausted",
  "shutdown_grace_exceeded",
  "unresolved_non_cooperative",
  "unknown",
]);

/**
 * Resolves the authorized worker dispatch mode for a configured UTC cron expression.
 * Returns `null` for unexpected/unconfigured cron strings (fail closed).
 */
export function resolveModeForCron(cron) {
  if (typeof cron !== "string") return null;
  const trimmed = cron.trim();
  return Object.hasOwn(SCHEDULE_MODE_MAP, trimmed) ? SCHEDULE_MODE_MAP[trimmed] : null;
}

/**
 * Validates that `DISPATCH_URL` is a strict HTTPS endpoint targeting `/internal/worker/dispatch`
 * with no embedded credentials, query string, or fragment.
 */
export function validateDispatchUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    throw new Error("SCHEDULER_MISSING_DISPATCH_URL");
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error("SCHEDULER_INVALID_DISPATCH_URL");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("SCHEDULER_INSECURE_DISPATCH_URL");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("SCHEDULER_UNSAFE_DISPATCH_URL");
  }
  if (parsed.pathname !== "/internal/worker/dispatch") {
    throw new Error("SCHEDULER_INVALID_DISPATCH_PATH");
  }
  return parsed.toString();
}

function parseBoundedRetryAfterMs(headerVal) {
  if (!headerVal) return null;
  const trimmed = String(headerVal).trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.ceil(seconds * 1000);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return null;
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isNonNegInt(val) {
  return typeof val === "number" && Number.isInteger(val) && val >= 0;
}

/**
 * Reads up to `MAX_RESPONSE_BYTES` from a Fetch Response stream so oversized
 * HTML/error pages cannot consume unbounded memory inside a 128 MB isolate.
 */
async function readBoundedJson(res) {
  const contentType = res.headers?.get?.("content-type") ?? "";
  if (!contentType.toLowerCase().includes("application/json")) {
    try {
      await res.body?.cancel?.();
    } catch {
      // Best-effort cancel.
    }
    return { ok: false, reason: "non_json_content_type" };
  }

  let text = "";
  if (res.body && typeof res.body.getReader === "function") {
    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunkLen = value?.byteLength ?? 0;
        totalBytes += chunkLen;
        if (totalBytes > MAX_RESPONSE_BYTES) {
          await reader.cancel().catch(() => {});
          return { ok: false, reason: "response_too_large" };
        }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    } catch {
      return { ok: false, reason: "body_read_error" };
    }
  } else {
    try {
      const raw = await res.text();
      if (new TextEncoder().encode(raw).byteLength > MAX_RESPONSE_BYTES) {
        return { ok: false, reason: "response_too_large" };
      }
      text = raw;
    } catch {
      return { ok: false, reason: "body_read_error" };
    }
  }

  if (!text) return { ok: false, reason: "empty_body" };
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, reason: "json_not_object" };
    }
    return { ok: true, value: parsed };
  } catch {
    return { ok: false, reason: "invalid_json" };
  }
}

/**
 * Strictly validates HTTP 200 dispatch responses against the API contract.
 * Rejects `{}`, `{"status":"failed"}`, wrong `mode`, missing `jobs`, and
 * contradictory `status === "completed"` responses.
 */
export function validateSuccessResponseBody(body, expectedMode) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, reason: "invalid_body" };
  }
  const { status, mode, durationMs, jobs } = body;
  if (status !== "completed" && status !== "completed_with_failures") {
    return { ok: false, reason: "unexpected_status" };
  }
  if (mode !== expectedMode) {
    return { ok: false, reason: "mode_mismatch" };
  }
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0) {
    return { ok: false, reason: "invalid_duration" };
  }
  if (!jobs || typeof jobs !== "object" || Array.isArray(jobs)) {
    return { ok: false, reason: "missing_jobs_summary" };
  }
  const intFields = [
    "claimed",
    "succeeded",
    "retried",
    "deadLettered",
    "timedOut",
    "leaseLost",
    "skippedStaleBeforeStart",
    "interrupted",
  ];
  for (const field of intFields) {
    if (!isNonNegInt(jobs[field])) {
      return { ok: false, reason: `invalid_jobs_${field}` };
    }
  }
  for (const boolField of [
    "hasJobFailures",
    "discoveryFailed",
    "reconcileFailed",
    "cleanupComplete",
  ]) {
    if (typeof jobs[boolField] !== "boolean") {
      return { ok: false, reason: `invalid_jobs_${boolField}` };
    }
  }
  if (jobs.summaryValid !== true) {
    return { ok: false, reason: "invalid_jobs_summaryValid" };
  }
  if (expectedMode === "batch") {
    if (typeof jobs.batchStatus !== "string" || !ALLOWED_BATCH_STATUSES.has(jobs.batchStatus)) {
      return { ok: false, reason: "missing_or_invalid_batchStatus" };
    }
    if (jobs.cleanupComplete !== false) {
      return { ok: false, reason: "contradictory_cleanup_flag" };
    }
  } else {
    if (jobs.cleanupComplete !== true) {
      return { ok: false, reason: "missing_cleanupComplete" };
    }
    if (jobs.batchStatus !== null) {
      return { ok: false, reason: "contradictory_batch_status" };
    }
  }

  // Reject contradictory job counters.
  if (jobs.timedOut > jobs.retried + jobs.deadLettered) {
    return { ok: false, reason: "contradictory_timeout_counters" };
  }
  if (jobs.skippedStaleBeforeStart > jobs.leaseLost) {
    return { ok: false, reason: "contradictory_lease_counters" };
  }
  if (
    jobs.succeeded + jobs.retried + jobs.deadLettered + jobs.leaseLost + jobs.interrupted !==
    jobs.claimed
  ) {
    return { ok: false, reason: "contradictory_job_counts" };
  }

  const hasFailures =
    jobs.hasJobFailures ||
    jobs.retried > 0 ||
    jobs.deadLettered > 0 ||
    jobs.timedOut > 0 ||
    jobs.leaseLost > 0 ||
    jobs.skippedStaleBeforeStart > 0 ||
    jobs.interrupted > 0 ||
    jobs.discoveryFailed === true ||
    jobs.reconcileFailed === true ||
    (expectedMode === "batch" && jobs.batchStatus !== "completed");

  if (status === "completed" && hasFailures) {
    return { ok: false, reason: "contradictory_completed_status" };
  }
  if (status === "completed_with_failures" && !hasFailures) {
    return { ok: false, reason: "contradictory_degraded_status" };
  }

  return {
    ok: true,
    outcome: status,
    claimed: jobs.claimed,
    succeeded: jobs.succeeded,
    deadLettered: jobs.deadLettered,
    leaseLost: jobs.leaseLost,
  };
}

/**
 * Executes a single bounded scheduled dispatch with explicit outcome classification.
 */
export async function runScheduledDispatch(
  controller,
  env,
  {
    fetchFn = fetch,
    sleepFn = defaultSleep,
    logger = console,
    fetchTimeoutMs = FETCH_TIMEOUT_MS,
    maxTotalExecutionMs = MAX_TOTAL_EXECUTION_MS,
    retryDelaysMs = TRANSIENT_RETRY_DELAYS_MS,
    overlapRetryDelaysMs = OVERLAP_RETRY_DELAYS_MS,
    nowFn = () => Date.now(),
  } = {},
) {
  const mode = resolveModeForCron(controller?.cron);
  if (!mode) {
    logger.error(JSON.stringify({ event: "scheduler.unknown_cron" }));
    throw new Error("SCHEDULER_UNKNOWN_CRON");
  }

  const dispatchUrl = validateDispatchUrl(env?.DISPATCH_URL);
  const secret = typeof env?.WORKER_DISPATCH_SECRET === "string" ? env.WORKER_DISPATCH_SECRET : "";
  if (secret.length < 32) {
    logger.error(JSON.stringify({ event: "scheduler.missing_secret", mode }));
    throw new Error("SCHEDULER_INVALID_SECRET");
  }

  const startedAtMs = nowFn();
  const maxTransientAttempts = Math.max(1, retryDelaysMs.length + 1);
  const maxTotalAttempts = maxTransientAttempts + Math.max(0, overlapRetryDelaysMs.length);
  const minAttemptBudgetMs = Math.min(1_000, Math.max(1, fetchTimeoutMs));
  let attempts = 0;
  let transientFailures = 0;
  let overlapRetries = 0;
  let cooldownRetried = false;

  const remainingBudgetMs = () => maxTotalExecutionMs - (nowFn() - startedAtMs);

  while (attempts < maxTotalAttempts) {
    const remainingBeforeAttempt = remainingBudgetMs();
    if (attempts > 0 && remainingBeforeAttempt < minAttemptBudgetMs) {
      logger.error(
        JSON.stringify({
          event: mode === "cleanup" ? "scheduler.cleanup_missed" : "scheduler.dispatch_failed",
          mode,
          attempts,
          failureClass: "execution_budget_exhausted",
          totalDurationMs: Math.max(0, nowFn() - startedAtMs),
        }),
      );
      throw new Error("SCHEDULER_BUDGET_EXHAUSTED");
    }

    attempts += 1;
    const perAttemptTimeoutMs = Math.max(
      1,
      Math.min(
        fetchTimeoutMs,
        remainingBeforeAttempt > 0 ? remainingBeforeAttempt : fetchTimeoutMs,
      ),
    );
    const abortController = new AbortController();
    const timer = setTimeout(() => abortController.abort(), perAttemptTimeoutMs);
    let res;
    try {
      res = await fetchFn(dispatchUrl, {
        method: "POST",
        redirect: "manual",
        signal: abortController.signal,
        headers: {
          authorization: `Bearer ${secret}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ mode }),
      });
    } catch {
      clearTimeout(timer);
      const delayMs = retryDelaysMs[transientFailures] ?? TRANSIENT_RETRY_DELAY_MS;
      transientFailures += 1;
      const canRetry =
        transientFailures < maxTransientAttempts &&
        attempts < maxTotalAttempts &&
        remainingBudgetMs() >= delayMs + minAttemptBudgetMs;
      if (canRetry) {
        logger.warn(
          JSON.stringify({
            event: "scheduler.network_retry",
            mode,
            attempt: attempts,
            failureClass: "network_or_timeout",
            delayMs,
          }),
        );
        await sleepFn(delayMs);
        continue;
      }
      logger.error(
        JSON.stringify({
          event: mode === "cleanup" ? "scheduler.cleanup_missed" : "scheduler.network_failed",
          mode,
          attempts,
          failureClass: "network_or_timeout",
          totalDurationMs: Math.max(0, nowFn() - startedAtMs),
        }),
      );
      throw new Error("SCHEDULER_NETWORK_FAILURE");
    }

    const status = res.status;

    // Never follow redirects or forward Authorization Bearer tokens to another destination.
    if (status >= 300 && status < 400) {
      clearTimeout(timer);
      try {
        await res.body?.cancel?.();
      } catch {
        // Best-effort cancel.
      }
      logger.error(
        JSON.stringify({
          event: "scheduler.redirect_rejected",
          mode,
          httpStatus: status,
          failureClass: "redirect_rejected",
        }),
      );
      throw new Error("SCHEDULER_REDIRECT_REJECTED");
    }

    const parsedBody = await readBoundedJson(res);
    clearTimeout(timer);

    if (status === 200) {
      if (!parsedBody.ok) {
        logger.error(
          JSON.stringify({
            event: "scheduler.invalid_success_response",
            mode,
            attempt: attempts,
            failureClass: "application_invalid_response",
            reason: parsedBody.reason,
          }),
        );
        throw new Error(`SCHEDULER_INVALID_RESPONSE_${parsedBody.reason.toUpperCase()}`);
      }
      const validated = validateSuccessResponseBody(parsedBody.value, mode);
      if (!validated.ok) {
        logger.error(
          JSON.stringify({
            event: "scheduler.invalid_success_response",
            mode,
            attempt: attempts,
            failureClass: "application_invalid_response",
            reason: validated.reason,
          }),
        );
        throw new Error(`SCHEDULER_INVALID_RESPONSE_${validated.reason.toUpperCase()}`);
      }

      const summary = {
        event:
          validated.outcome === "completed_with_failures"
            ? "scheduler.completed_with_job_failures"
            : "scheduler.completed",
        mode,
        attempt: attempts,
        outcome: validated.outcome,
        claimed: validated.claimed,
        succeeded: validated.succeeded,
        deadLettered: validated.deadLettered,
        totalDurationMs: Math.max(0, nowFn() - startedAtMs),
      };
      if (validated.outcome === "completed_with_failures") {
        logger.warn(JSON.stringify(summary));
      } else {
        logger.info(JSON.stringify(summary));
      }
      return { ok: true, outcome: validated.outcome, attempts, status };
    }

    const body = parsedBody.ok ? parsedBody.value : null;

    // 409 Conflict: active worker is running/terminating, or slot is reserved for cleanup.
    // Perform bounded overlap retries aligned with the 55s soft / 62.5s hard worker budget
    // (cumulative waits: 10s, 25s, 45s, 70s inside 150s total budget) so immediate processing
    // cannot starve scheduled cleanup/maintenance. A short Retry-After header never shrinks
    // the intended backoff floor. NEVER classifies unresolved 409 as successful execution!
    if (status === 409) {
      const conflictReason =
        body?.status === "terminating"
          ? "terminating"
          : body?.status === "cleanup_priority_reserved"
            ? "cleanup_priority_reserved"
            : "already_running";
      const priorityReserved = body?.priorityReserved === true;
      const retryAfterMs = parseBoundedRetryAfterMs(res.headers.get("retry-after"));
      if (overlapRetries < overlapRetryDelaysMs.length && attempts < maxTotalAttempts) {
        const baseDelayMs = overlapRetryDelaysMs[overlapRetries] ?? 10_000;
        const chosenDelayMs =
          retryAfterMs !== null && retryAfterMs > 0
            ? Math.max(baseDelayMs, Math.min(retryAfterMs, MAX_RETRY_AFTER_SLEEP_MS))
            : baseDelayMs;
        if (remainingBudgetMs() >= chosenDelayMs + minAttemptBudgetMs) {
          overlapRetries += 1;
          logger.warn(
            JSON.stringify({
              event: "scheduler.overlap_retry",
              mode,
              attempt: attempts,
              overlapRetry: overlapRetries,
              reason: conflictReason,
              priorityReserved,
              delayMs: chosenDelayMs,
            }),
          );
          await sleepFn(chosenDelayMs);
          continue;
        }
      }
      const eventName =
        mode === "cleanup" ? "scheduler.cleanup_missed" : "scheduler.deferred_overlap";
      const logFn = mode === "cleanup" ? logger.error : logger.warn;
      logFn(
        JSON.stringify({
          event: eventName,
          mode,
          attempt: attempts,
          overlapRetries,
          failureClass: "active_worker_overlap",
          reason: conflictReason,
          priorityReserved,
          totalDurationMs: Math.max(0, nowFn() - startedAtMs),
        }),
      );
      return {
        ok: false,
        outcome: "deferred_overlap",
        reason: conflictReason,
        priorityReserved,
        attempts,
        status,
      };
    }

    // 429 Too Many Requests: honor bounded Retry-After at most once within total budget.
    if (status === 429) {
      const retryAfterMs = parseBoundedRetryAfterMs(res.headers.get("retry-after"));
      const canRetryCooldown =
        !cooldownRetried &&
        attempts < maxTotalAttempts &&
        retryAfterMs !== null &&
        retryAfterMs <= MAX_RETRY_AFTER_SLEEP_MS &&
        remainingBudgetMs() >= retryAfterMs + minAttemptBudgetMs;
      if (canRetryCooldown) {
        cooldownRetried = true;
        logger.warn(
          JSON.stringify({
            event: "scheduler.cooldown_retry",
            mode,
            attempt: attempts,
            retryAfterMs,
          }),
        );
        await sleepFn(retryAfterMs);
        continue;
      }
      logger.warn(
        JSON.stringify({
          event: "scheduler.deferred_cooldown",
          mode,
          attempt: attempts,
          retryAfterMs,
          totalDurationMs: Math.max(0, nowFn() - startedAtMs),
        }),
      );
      return { ok: false, outcome: "deferred_cooldown", retryAfterMs, attempts, status };
    }

    const classified = classifyErrorResponse(status, parsedBody, mode);

    // Retry ONLY transient upstream infrastructure failures with bounded backoff.
    if (
      classified.retryable &&
      transientFailures + 1 < maxTransientAttempts &&
      attempts < maxTotalAttempts
    ) {
      const baseDelayMs = retryDelaysMs[transientFailures] ?? TRANSIENT_RETRY_DELAY_MS;
      transientFailures += 1;
      const retryAfterMs =
        status === 503 ? parseBoundedRetryAfterMs(res.headers.get("retry-after")) : null;
      const chosenDelayMs =
        retryAfterMs !== null && retryAfterMs > 0
          ? Math.min(Math.max(baseDelayMs, retryAfterMs), MAX_RETRY_AFTER_SLEEP_MS)
          : baseDelayMs;
      if (remainingBudgetMs() >= chosenDelayMs + minAttemptBudgetMs) {
        logger.warn(
          JSON.stringify({
            event: "scheduler.transient_retry",
            mode,
            attempt: attempts,
            httpStatus: status,
            failureClass: classified.failureClass,
            reason: classified.reason,
            delayMs: chosenDelayMs,
          }),
        );
        await sleepFn(chosenDelayMs);
        continue;
      }
    }

    // Permanent errors, structured application failures, or exhausted retries -> fail loudly.
    logger.error(
      JSON.stringify({
        event: mode === "cleanup" ? "scheduler.cleanup_missed" : "scheduler.dispatch_failed",
        mode,
        attempt: attempts,
        httpStatus: status,
        failureClass: classified.failureClass,
        reason: classified.reason,
        totalDurationMs: Math.max(0, nowFn() - startedAtMs),
      }),
    );
    throw new Error(`SCHEDULER_HTTP_${status}`);
  }

  throw new Error("SCHEDULER_EXHAUSTED");
}

export default {
  async fetch() {
    return new Response("Not Found", {
      status: 404,
      headers: { "cache-control": "no-store" },
    });
  },

  async scheduled(controller, env) {
    await runScheduledDispatch(controller, env);
  },
};
