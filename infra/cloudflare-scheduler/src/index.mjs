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
export const FETCH_TIMEOUT_MS = 120_000;
export const MAX_RESPONSE_BYTES = 16_384;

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

  let attempts = 0;
  const maxAttempts = 2;

  while (attempts < maxAttempts) {
    attempts += 1;
    const abortController = new AbortController();
    const timer = setTimeout(() => abortController.abort(), fetchTimeoutMs);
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
      if (attempts < maxAttempts) {
        logger.warn(
          JSON.stringify({
            event: "scheduler.network_retry",
            mode,
            attempt: attempts,
            delayMs: TRANSIENT_RETRY_DELAY_MS,
          }),
        );
        await sleepFn(TRANSIENT_RETRY_DELAY_MS);
        continue;
      }
      logger.error(JSON.stringify({ event: "scheduler.network_failed", mode, attempts }));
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
        JSON.stringify({ event: "scheduler.redirect_rejected", mode, httpStatus: status }),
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
      };
      if (validated.outcome === "completed_with_failures") {
        logger.warn(JSON.stringify(summary));
      } else {
        logger.info(JSON.stringify(summary));
      }
      return { ok: true, outcome: validated.outcome, attempts, status };
    }

    const body = parsedBody.ok ? parsedBody.value : null;

    // 409 Conflict: worker is currently running or terminating — NOT a successful execution!
    if (status === 409) {
      const conflictReason = body?.status === "terminating" ? "terminating" : "already_running";
      logger.warn(
        JSON.stringify({
          event: "scheduler.deferred_overlap",
          mode,
          attempt: attempts,
          reason: conflictReason,
        }),
      );
      return { ok: false, outcome: "deferred_overlap", reason: conflictReason, attempts, status };
    }

    // 429 Too Many Requests: honor bounded Retry-After at most once.
    if (status === 429) {
      const retryAfterMs = parseBoundedRetryAfterMs(res.headers.get("retry-after"));
      if (
        attempts < maxAttempts &&
        retryAfterMs !== null &&
        retryAfterMs <= MAX_RETRY_AFTER_SLEEP_MS
      ) {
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
        }),
      );
      return { ok: false, outcome: "deferred_cooldown", retryAfterMs, attempts, status };
    }

    // 502 / 503 / 504: transient cold-start / upstream timeout -> 1 bounded retry.
    if ((status === 502 || status === 503 || status === 504) && attempts < maxAttempts) {
      logger.warn(
        JSON.stringify({
          event: "scheduler.transient_retry",
          mode,
          attempt: attempts,
          httpStatus: status,
          delayMs: TRANSIENT_RETRY_DELAY_MS,
        }),
      );
      await sleepFn(TRANSIENT_RETRY_DELAY_MS);
      continue;
    }

    // 400/401/403/404/500 or exhausted retries -> fail loudly without further retries.
    logger.error(
      JSON.stringify({
        event: mode === "cleanup" ? "scheduler.cleanup_missed" : "scheduler.dispatch_failed",
        mode,
        attempt: attempts,
        httpStatus: status,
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
