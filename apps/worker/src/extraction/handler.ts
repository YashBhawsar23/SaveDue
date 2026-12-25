import { performance } from "node:perf_hooks";
import {
  beginExtractionAttempt,
  persistExtractionResult,
  type LeaseFence,
} from "@saved-resources/database";
import {
  EXTRACTION_JOB_TYPE,
  EXTRACTION_LIMITS,
  evaluateExtractionUrlEligibility,
  extractionJobPayloadSchema,
  type ExtractionErrorCode,
} from "@saved-resources/shared";
import { toSafeErrorMeta } from "@saved-resources/shared/logging";
import type { Pool } from "pg";
import { abortableSleep } from "../engine.js";
import { PermanentJobError, TransientJobError } from "../errors.js";
import type { WorkerLogger } from "../logger.js";
import type { JobHandler, JobHandlerContext } from "../registry.js";
import { secureFetchHtml, type SecureFetchOptions } from "./fetcher.js";
import { parseHtmlIsolated, type ParseHtmlOptions } from "./parser.js";

export interface HostPacer {
  waitTurn(hostname: string, signal?: AbortSignal, deadlineMs?: number): Promise<void>;
}

/**
 * Lightweight, bounded, **process-local** monotonic per-host rate pacer (zero Redis, zero cost).
 * NOTE: Coordinates requests within a single worker process only — NOT globally across replicas.
 */
export function createHostPacer(
  minIntervalMs: number = EXTRACTION_LIMITS.PER_HOST_MIN_INTERVAL_MS,
  maxEntries = 1000,
  nowMs: () => number = () => performance.now(),
): HostPacer {
  const lastAccess = new Map<string, number>();

  return {
    async waitTurn(hostname: string, signal?: AbortSignal, deadlineMs?: number): Promise<void> {
      const key = hostname.toLowerCase();
      const now = nowMs();
      const prev = lastAccess.get(key) ?? -minIntervalMs;
      const waitMs = Math.max(0, Math.ceil(prev + minIntervalMs - now));

      if (deadlineMs !== undefined && now + waitMs >= deadlineMs) {
        throw new TransientJobError("TIMEOUT", "Insufficient deadline budget for host pacing.");
      }

      if (lastAccess.has(key)) {
        lastAccess.delete(key);
      }
      lastAccess.set(key, Math.max(now, prev + minIntervalMs));
      while (lastAccess.size > maxEntries) {
        const oldest = lastAccess.keys().next().value;
        if (oldest !== undefined) lastAccess.delete(oldest);
        else break;
      }

      if (waitMs > 0) {
        await abortableSleep(waitMs, signal);
      }
    },
  };
}

/**
 * Simple extraction-specific semaphore enforcing a safe concurrency ceiling
 * independently of generic `WORKER_CONCURRENCY` (FIX-S9R-06C).
 */
export function createConcurrencyGate(maxConcurrent: number) {
  let active = 0;
  const waiters: Array<() => void> = [];
  const cap = Math.max(1, Math.floor(maxConcurrent));

  return {
    get activeCount() {
      return active;
    },
    async acquire(
      signal?: AbortSignal,
      deadlineMs?: number,
      nowMs = () => performance.now(),
    ): Promise<boolean> {
      if (signal?.aborted) return false;
      if (deadlineMs !== undefined && nowMs() >= deadlineMs) return false;
      if (active < cap) {
        active += 1;
        return true;
      }
      return new Promise<boolean>((resolve) => {
        let done = false;
        let timer: NodeJS.Timeout | undefined;
        const cleanup = () => {
          if (timer) {
            clearTimeout(timer);
            timer = undefined;
          }
          signal?.removeEventListener("abort", onAbort);
          const idx = waiters.indexOf(grant);
          if (idx >= 0) waiters.splice(idx, 1);
        };
        const grant = () => {
          if (done) return;
          done = true;
          cleanup();
          active += 1;
          resolve(true);
        };
        const onAbort = () => {
          if (done) return;
          done = true;
          cleanup();
          resolve(false);
        };
        waiters.push(grant);
        signal?.addEventListener("abort", onAbort, { once: true });
        if (deadlineMs !== undefined) {
          const wait = Math.max(1, Math.floor(deadlineMs - nowMs()));
          timer = setTimeout(onAbort, wait);
        }
      });
    },
    release() {
      active = Math.max(0, active - 1);
      const next = waiters.shift();
      if (next) next();
    },
  };
}

export interface CreateExtractionHandlerOptions {
  pool: Pool;
  workerId: string;
  logger: WorkerLogger;
  hostPacer?: HostPacer;
  maxConcurrentExtractions?: number;
  /** Test-only injection seams; never exposed via env vars or production config. */
  fetchFn?: (url: string, opts: SecureFetchOptions) => ReturnType<typeof secureFetchHtml>;
  parseFn?: (html: string, opts: ParseHtmlOptions) => ReturnType<typeof parseHtmlIsolated>;
  maxBodyBytes?: number;
  /** Optional post-persistence hook used to schedule automatic enrichment without invalidating extraction. */
  onExtractionPersisted?: (info: {
    resourceId: string;
    generation: number;
    status: "extracted" | "limited";
    readableText: string | null;
    deadlineMs: number;
    nowMs: () => number;
    signal?: AbortSignal;
  }) => Promise<void>;
}

/**
 * Builds the production `resource.extract` worker handler (Stage 09-R hardened).
 *
 * Guarantees:
 * - Zero DB locks held during network fetch, host pacing, or HTML parsing.
 * - Propagates authoritative monotonic `ctx.deadlineMs`, `ctx.nowMs`, and `ctx.signal`
 *   to EVERY DB call, pacing wait, network fetch, and isolated parse (FIX-S9R-03).
 * - Enforces extraction-specific concurrency cap (default 1) independently of
 *   `WORKER_CONCURRENCY` (FIX-S9R-06C).
 * - Preserves prior durable extraction results on failed same-URL retries (FIX-S9R-04).
 */
export function createExtractionHandler(options: CreateExtractionHandlerOptions): JobHandler {
  const hostPacer = options.hostPacer ?? createHostPacer();
  const fetchFn = options.fetchFn ?? secureFetchHtml;
  const parseFn = options.parseFn ?? parseHtmlIsolated;
  const gate = createConcurrencyGate(
    options.maxConcurrentExtractions ?? EXTRACTION_LIMITS.EXTRACTION_CONCURRENCY,
  );

  return async (ctx: JobHandlerContext): Promise<void> => {
    const parsedPayload = extractionJobPayloadSchema.safeParse(ctx.job.payload);
    if (!parsedPayload.success || ctx.job.resourceId !== parsedPayload.data.resourceId) {
      throw new PermanentJobError("INVALID_EXTRACTION_PAYLOAD", "Malformed extraction payload.");
    }

    const { resourceId, generation } = parsedPayload.data;
    const fence: LeaseFence = {
      jobId: ctx.job.id,
      leaseToken: ctx.job.leaseToken,
      workerId: options.workerId,
    };

    const acquired = await gate.acquire(ctx.signal, ctx.deadlineMs, ctx.nowMs);
    if (!acquired) {
      throw new TransientJobError(
        "EXTRACTION_CANCELLED",
        "Extraction cancelled or deadline expired waiting for slot.",
      );
    }

    try {
      const isFinalAttempt = ctx.job.attemptCount >= ctx.job.maxAttempts;
      let hasPriorDurableResult = false;

      const deadlineOpts = () => ({
        deadlineMs: ctx.deadlineMs,
        nowMs: ctx.nowMs,
        signal: ctx.signal,
      });

      const recordTerminalAndThrow = async (
        errorCode: ExtractionErrorCode,
        httpStatus: number | null,
        sourceHost: string | null,
        permanent: boolean,
        statusOverride?: "failed" | "limited",
        retryAfterMs?: number | null,
      ): Promise<never> => {
        if (
          !ctx.isLeaseLost() &&
          !ctx.signal.aborted &&
          ctx.remainingDeadlineMs() > 0 &&
          (permanent || isFinalAttempt)
        ) {
          try {
            await persistExtractionResult(
              options.pool,
              fence,
              resourceId,
              generation,
              {
                status: statusOverride ?? "failed",
                errorCode: isFinalAttempt && !permanent ? "RETRIES_EXHAUSTED" : errorCode,
                sourceHost,
                httpStatus,
                contentLengthBytes: null,
                title: null,
                description: null,
                siteName: null,
                language: null,
                readableText: null,
                wordCount: null,
                preservePriorOnFailure: hasPriorDurableResult,
              },
              deadlineOpts(),
            );
          } catch (err) {
            options.logger.warn("extraction.terminal_record_error", {
              jobId: ctx.job.id,
              errorCode,
              ...toSafeErrorMeta(err),
            });
          }
        }
        if (permanent) {
          throw new PermanentJobError(errorCode, "Extraction permanently failed.");
        }
        throw new TransientJobError(
          errorCode,
          "Extraction temporarily failed.",
          retryAfterMs ?? undefined,
        );
      };

      // 1. Short fenced DB transaction bounded by remaining authoritative worker deadline.
      if (ctx.remainingDeadlineMs() <= 0 || ctx.signal.aborted) {
        throw new TransientJobError("TIMEOUT", "Deadline expired before starting extraction.");
      }
      const start = await beginExtractionAttempt(
        options.pool,
        fence,
        resourceId,
        generation,
        deadlineOpts(),
      );
      if (start.status === "stale") {
        options.logger.info("extraction.skipped_stale", {
          jobId: ctx.job.id,
          generation,
        });
        return;
      }
      hasPriorDurableResult = start.hasPriorDurableResult;

      // 2. Re-validate URL eligibility + privacy policy before any network request.
      const eligibility = evaluateExtractionUrlEligibility(start.normalisedUrl, {
        allowQueryParams: start.allowQueryParams,
      });
      if (!eligibility.eligible) {
        await recordTerminalAndThrow(eligibility.code, null, eligibility.hostname, true);
      }
      const validEligibility = eligibility as Extract<typeof eligibility, { eligible: true }>;

      if (ctx.signal.aborted || ctx.isLeaseLost() || ctx.remainingDeadlineMs() <= 0) {
        throw new TransientJobError("EXTRACTION_CANCELLED", "Extraction cancelled before fetch.");
      }

      // 3. Polite process-local per-host spacing (also applied on redirect hops inside fetcher).
      await hostPacer.waitTurn(validEligibility.hostname, ctx.signal, ctx.deadlineMs);
      if (ctx.signal.aborted || ctx.isLeaseLost() || ctx.remainingDeadlineMs() <= 0) {
        throw new TransientJobError("EXTRACTION_CANCELLED", "Extraction cancelled during pacing.");
      }

      // 4. SSRF-safe, IP-pinned, bounded HTTP/HTTPS fetch (bounded by remaining worker deadline).
      const remainingForFetch = ctx.remainingDeadlineMs();
      const fetchTotalTimeoutMs = Math.min(
        EXTRACTION_LIMITS.TOTAL_NETWORK_TIMEOUT_MS,
        Math.max(50, remainingForFetch),
      );
      const fetchResult = await fetchFn(validEligibility.fetchUrl, {
        allowQueryParams: start.allowQueryParams,
        signal: ctx.signal,
        nowMs: ctx.nowMs,
        hostPacer,
        limits: {
          totalTimeoutMs: fetchTotalTimeoutMs,
          ...(options.maxBodyBytes !== undefined ? { maxBodyBytes: options.maxBodyBytes } : {}),
        },
      });

      if (!fetchResult.ok) {
        options.logger.warn("extraction.fetch_failed", {
          jobId: ctx.job.id,
          errorCode: fetchResult.code,
          retryable: fetchResult.retryable,
          httpStatus: fetchResult.httpStatus,
          durationMs: fetchResult.durationMs,
        });
        await recordTerminalAndThrow(
          fetchResult.code,
          fetchResult.httpStatus,
          validEligibility.hostname,
          !fetchResult.retryable,
          undefined,
          fetchResult.retryAfterMs,
        );
      }
      const okFetch = fetchResult as Extract<typeof fetchResult, { ok: true }>;

      if (ctx.signal.aborted || ctx.isLeaseLost() || ctx.remainingDeadlineMs() <= 0) {
        throw new TransientJobError("EXTRACTION_CANCELLED", "Extraction cancelled before parse.");
      }

      // 5. Isolated worker-thread HTML parsing (bounded by min(PARSE_TIMEOUT_MS, remaining deadline)).
      const remainingForParse = ctx.remainingDeadlineMs();
      const parseTimeoutMs = Math.min(
        EXTRACTION_LIMITS.PARSE_TIMEOUT_MS,
        Math.max(50, remainingForParse),
      );
      const parseResult = await parseFn(okFetch.html, {
        sourceUrl: okFetch.finalUrl,
        timeoutMs: parseTimeoutMs,
        signal: ctx.signal,
      });

      if (!parseResult.ok) {
        options.logger.warn("extraction.parse_failed", {
          jobId: ctx.job.id,
          errorCode: parseResult.code,
          durationMs: parseResult.durationMs,
        });
        await recordTerminalAndThrow(
          parseResult.code,
          okFetch.httpStatus,
          okFetch.finalHost,
          parseResult.code !== "EXTRACTION_CANCELLED",
        );
      }
      const okParse = parseResult as Extract<typeof parseResult, { ok: true }>;

      // 6. Final lease/deadline/cancellation check before persistence tx.
      if (ctx.signal.aborted || ctx.isLeaseLost() || ctx.remainingDeadlineMs() <= 0) {
        throw new TransientJobError("EXTRACTION_CANCELLED", "Extraction cancelled before persist.");
      }

      const persisted = await persistExtractionResult(
        options.pool,
        fence,
        resourceId,
        generation,
        {
          status: okParse.result.status,
          errorCode: okParse.result.reasonCode,
          sourceHost: okFetch.finalHost,
          httpStatus: okFetch.httpStatus,
          contentLengthBytes: okFetch.bodyBytes,
          title: okParse.result.title,
          description: okParse.result.description,
          siteName: okParse.result.siteName,
          language: okParse.result.language,
          readableText: okParse.result.readableText,
          wordCount: okParse.result.wordCount,
        },
        deadlineOpts(),
      );

      if (!persisted) {
        options.logger.info("extraction.persist_skipped_stale", {
          jobId: ctx.job.id,
          generation,
        });
        return;
      }

      // Schedule automatic enrichment ONLY in its own non-fatal transaction AFTER extraction commits.
      // Any admission failure or transient error is logged and recovered via `auto_enrichment_pending`;
      // it never rolls back or invalidates a successful extraction.
      if (
        options.onExtractionPersisted &&
        (okParse.result.status === "extracted" || okParse.result.status === "limited")
      ) {
        try {
          await options.onExtractionPersisted({
            resourceId,
            generation,
            status: okParse.result.status,
            readableText: okParse.result.readableText,
            deadlineMs: ctx.deadlineMs,
            nowMs: ctx.nowMs,
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          });
        } catch (err) {
          options.logger.warn("extraction.auto_enrichment_schedule_error", {
            jobId: ctx.job.id,
            generation,
            ...toSafeErrorMeta(err),
          });
        }
      }

      options.logger.info("extraction.completed", {
        jobId: ctx.job.id,
        status: okParse.result.status,
        reasonCode: okParse.result.reasonCode,
        httpStatus: okFetch.httpStatus,
        bodyBytes: okFetch.bodyBytes,
        wordCount: okParse.result.wordCount,
        fetchMs: okFetch.durationMs,
        parseMs: okParse.durationMs,
        redirects: okFetch.redirectCount,
      });
    } finally {
      gate.release();
    }
  };
}

export { EXTRACTION_JOB_TYPE };
