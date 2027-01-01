import {
  beginEnrichmentAttempt,
  persistEnrichmentSuccess,
  persistEnrichmentTerminalStatus,
  reserveAiBudget,
  revalidateEnrichmentBeforeDispatch,
  type LeaseFence,
} from "@saved-resources/database";
import {
  AI_LIMITS,
  ENRICHMENT_JOB_TYPE,
  buildAllowlistedAiInput,
  enrichmentJobPayloadSchema,
  estimateMaxEnrichmentTokens,
  evaluateTitleQuality,
  hasPotentialSensitiveContent,
  type AiErrorCode,
} from "@saved-resources/shared";
import { toSafeErrorMeta } from "@saved-resources/shared/logging";
import type { Pool } from "pg";
import { PermanentJobError, TransientJobError } from "../errors.js";
import { createConcurrencyGate } from "../extraction/handler.js";
import type { WorkerLogger } from "../logger.js";
import type { JobHandler, JobHandlerContext } from "../registry.js";
import { buildBoundedEnrichmentUserPrompt } from "./prompt.js";
import type { AiEnrichmentAdapter } from "./types.js";
import { validateAndNormalizeAiOutput } from "./validate.js";

/**
 * Minimum retry delay applied to recoverable AI output-generation failures
 * (truncation, empty output, malformed JSON/schema, HTTP 400 `json_validate_failed`)
 * so the next attempt aligns with the 60-second TPM quota window instead of
 * burning a fresh full-budget reservation immediately inside the same minute.
 * Competing jobs may still consume quota in the next window, and existing
 * `maxAttempts` limits remain strictly enforced.
 */
export const RECOVERABLE_AI_OUTPUT_RETRY_DELAY_MS = 60_000;

export interface CreateEnrichmentHandlerOptions {
  pool: Pool;
  workerId: string;
  logger: WorkerLogger;
  adapter: AiEnrichmentAdapter;
  globalRpmLimit?: number;
  globalRpdLimit?: number;
  globalTpmLimit?: number;
  globalTpdLimit?: number;
  perUserDailyLimit?: number;
  providerTimeoutMs?: number;
  maxConcurrentEnrichments?: number;
  /** Optional clock override for deterministic deadline/expiry testing. */
  todayUtcIso?: () => string;
  /** Test-only barrier hook executed immediately after budget reservation and before final pre-dispatch revalidation. */
  afterBudgetReserveHook?: () => Promise<void>;
}

/**
 * Production `resource.enrich` worker handler (Stage 10-R hardened).
 *
 * Guarantees:
 * - Zero DB locks held during external AI network requests.
 * - Screens ALL SIX raw extracted fields before redaction or transmission.
 * - Enforces hard UTF-8 serialized JSON payload byte bounds before dispatch.
 * - Reserves durable global + per-user request AND token budgets via PostgreSQL
 *   BEFORE provider dispatch (never refunded on uncertain external outcomes).
 * - Performs a final atomic pre-dispatch revalidation AFTER budget reservation
 *   and ALL potentially blocking steps, immediately before initiating transport.
 *   (An unavoidable micro-window remains between DB commit and socket send;
 *   already-transmitted requests cannot be recalled.)
 * - Never repeats a provider call if results were already durably persisted.
 */
export function createEnrichmentHandler(options: CreateEnrichmentHandlerOptions): JobHandler {
  const gate = createConcurrencyGate(options.maxConcurrentEnrichments ?? AI_LIMITS.CONCURRENCY);
  const rpmLimit = options.globalRpmLimit ?? AI_LIMITS.GLOBAL_RPM_LIMIT;
  const rpdLimit = options.globalRpdLimit ?? AI_LIMITS.GLOBAL_RPD_LIMIT;
  const tpmLimit = options.globalTpmLimit ?? AI_LIMITS.GLOBAL_TPM_LIMIT;
  const tpdLimit = options.globalTpdLimit ?? AI_LIMITS.GLOBAL_TPD_LIMIT;
  const userRpdLimit = options.perUserDailyLimit ?? AI_LIMITS.PER_USER_DAILY_LIMIT;
  const providerTimeoutMs = options.providerTimeoutMs ?? AI_LIMITS.PROVIDER_TIMEOUT_MS;

  return async (ctx: JobHandlerContext): Promise<void> => {
    const parsedPayload = enrichmentJobPayloadSchema.safeParse(ctx.job.payload);
    if (!parsedPayload.success || ctx.job.resourceId !== parsedPayload.data.resourceId) {
      throw new PermanentJobError("INVALID_ENRICHMENT_PAYLOAD", "Malformed enrichment payload.");
    }

    const {
      resourceId,
      generation,
      sourceExtractionGeneration,
      enrichmentId: payloadEnrichmentId,
    } = parsedPayload.data;
    const fence: LeaseFence = {
      jobId: ctx.job.id,
      leaseToken: ctx.job.leaseToken,
      workerId: options.workerId,
    };
    const isFinalAttempt = ctx.job.attemptCount >= ctx.job.maxAttempts;
    const deadlineOpts = () => ({
      deadlineMs: ctx.deadlineMs,
      nowMs: ctx.nowMs,
      signal: ctx.signal,
    });

    const recordTerminalAndThrow = async (
      status: "disabled" | "failed" | "quota_limited",
      errorCode: AiErrorCode,
      permanent: boolean,
      retryAfterMs?: number,
    ): Promise<never> => {
      if (
        !ctx.isLeaseLost() &&
        !ctx.signal.aborted &&
        ctx.remainingDeadlineMs() > 0 &&
        (permanent || isFinalAttempt || status === "quota_limited" || status === "disabled")
      ) {
        try {
          await persistEnrichmentTerminalStatus(
            options.pool,
            fence,
            resourceId,
            generation,
            status,
            isFinalAttempt && !permanent && status === "failed" ? "RETRIES_EXHAUSTED" : errorCode,
            {
              ...deadlineOpts(),
              ...(payloadEnrichmentId ? { expectedEnrichmentId: payloadEnrichmentId } : {}),
            },
          );
        } catch (err) {
          options.logger.warn("enrichment.terminal_record_error", {
            jobId: ctx.job.id,
            errorCode,
            ...toSafeErrorMeta(err),
          });
        }
      }
      if (permanent) {
        throw new PermanentJobError(errorCode, "Enrichment failed permanently.");
      }
      throw new TransientJobError(errorCode, "Enrichment temporarily failed.", retryAfterMs);
    };

    const acquired = await gate.acquire(ctx.signal, ctx.deadlineMs, ctx.nowMs);
    if (!acquired) {
      throw new TransientJobError("ENRICHMENT_CANCELLED", "Cancelled waiting for enrichment slot.");
    }

    try {
      // 1. If server AI adapter is disabled, mark honestly as `disabled` and finish cleanly (zero budget consumed).
      if (!options.adapter.isEnabled) {
        await persistEnrichmentTerminalStatus(
          options.pool,
          fence,
          resourceId,
          generation,
          "disabled",
          "AI_DISABLED",
          {
            ...deadlineOpts(),
            ...(payloadEnrichmentId ? { expectedEnrichmentId: payloadEnrichmentId } : {}),
          },
        );
        options.logger.info("enrichment.skipped_disabled", { jobId: ctx.job.id });
        return;
      }

      if (ctx.remainingDeadlineMs() <= 0 || ctx.signal.aborted) {
        throw new TransientJobError(
          "PROVIDER_TIMEOUT",
          "Deadline expired before starting enrichment.",
        );
      }

      // 2. Short fenced DB transaction: verify lease, generation, enrichmentId, idempotency, consent & extraction eligibility.
      const start = await beginEnrichmentAttempt(
        options.pool,
        fence,
        resourceId,
        generation,
        sourceExtractionGeneration,
        {
          ...deadlineOpts(),
          ...(payloadEnrichmentId ? { expectedEnrichmentId: payloadEnrichmentId } : {}),
        },
      );
      if (start.status === "already_completed" || start.status === "stale") {
        options.logger.info("enrichment.skipped", {
          jobId: ctx.job.id,
          reason: start.status,
        });
        return;
      }
      if (start.status === "consent_revoked") {
        await persistEnrichmentTerminalStatus(
          options.pool,
          fence,
          resourceId,
          generation,
          "disabled",
          "AI_CONSENT_REQUIRED",
          {
            ...deadlineOpts(),
            ...(payloadEnrichmentId ? { expectedEnrichmentId: payloadEnrichmentId } : {}),
          },
        );
        options.logger.info("enrichment.skipped_consent_revoked", { jobId: ctx.job.id });
        return;
      }
      if (start.status === "extraction_ineligible") {
        await recordTerminalAndThrow("failed", "EXTRACTION_EMPTY", true);
      }

      const ready = start as Extract<typeof start, { status: "ready" }>;

      // 3. Screen ALL SIX raw transmitted fields before redaction/truncation.
      const rawSource = {
        sourceHost: ready.sourceHost,
        extractedTitle: ready.extractedTitle,
        extractedDescription: ready.extractedDescription,
        siteName: ready.siteName,
        language: ready.language,
        readableText: ready.readableText,
      };
      if (hasPotentialSensitiveContent(rawSource)) {
        await recordTerminalAndThrow("failed", "SENSITIVE_CONTENT_SKIPPED", true);
      }

      const safeInput = buildAllowlistedAiInput(rawSource);
      if (hasPotentialSensitiveContent(safeInput)) {
        await recordTerminalAndThrow("failed", "SENSITIVE_CONTENT_SKIPPED", true);
      }

      // 4. Construct and validate final UTF-8 bounded serialized payload BEFORE budget reservation.
      const boundedPrompt = buildBoundedEnrichmentUserPrompt(safeInput);
      if (!boundedPrompt.ok || boundedPrompt.serializedBytes > AI_LIMITS.MAX_INPUT_PAYLOAD_BYTES) {
        await recordTerminalAndThrow("failed", "INPUT_TOO_LARGE", true);
      }
      const validPrompt = boundedPrompt as Extract<typeof boundedPrompt, { ok: true }>;
      const estimatedTokens = estimateMaxEnrichmentTokens(
        validPrompt.serializedBytes,
        AI_LIMITS.MAX_COMPLETION_TOKENS,
      );

      if (ctx.signal.aborted || ctx.isLeaseLost() || ctx.remainingDeadlineMs() <= 0) {
        throw new TransientJobError("ENRICHMENT_CANCELLED", "Cancelled before budget reservation.");
      }

      // 5. Atomically reserve global + per-user request AND global token budgets BEFORE dispatch.
      const budgetDecision = await reserveAiBudget(
        options.pool,
        ready.userId,
        {
          globalRpm: rpmLimit,
          globalRpd: rpdLimit,
          userRpd: userRpdLimit,
          globalTpm: tpmLimit,
          globalTpd: tpdLimit,
          estimatedTokens,
        },
        deadlineOpts(),
      );
      if (budgetDecision !== "admitted") {
        const errCode: AiErrorCode =
          budgetDecision === "global_rpm_limit"
            ? "GLOBAL_RPM_LIMIT"
            : budgetDecision === "global_rpd_limit"
              ? "GLOBAL_RPD_LIMIT"
              : budgetDecision === "global_tpm_limit"
                ? "GLOBAL_TPM_LIMIT"
                : budgetDecision === "global_tpd_limit"
                  ? "GLOBAL_TPD_LIMIT"
                  : "USER_DAILY_LIMIT";
        options.logger.warn("enrichment.budget_denied", {
          jobId: ctx.job.id,
          errorCode: errCode,
        });
        if (budgetDecision === "global_rpm_limit" || budgetDecision === "global_tpm_limit") {
          await recordTerminalAndThrow("quota_limited", errCode, false, 60_000);
        }
        await recordTerminalAndThrow("quota_limited", errCode, true);
      }

      if (options.afterBudgetReserveHook) {
        await options.afterBudgetReserveHook();
      }

      if (ctx.signal.aborted || ctx.isLeaseLost() || ctx.remainingDeadlineMs() <= 0) {
        throw new TransientJobError("ENRICHMENT_CANCELLED", "Cancelled before final revalidation.");
      }

      // 6. FINAL PRE-DISPATCH AUTHORIZATION BOUNDARY (FIX-S10R-03):
      // Revalidate live consent, enrichmentId, active job, lease, extraction generation,
      // and resource existence AFTER budget reservation and immediately before socket send.
      const preDispatch = await revalidateEnrichmentBeforeDispatch(
        options.pool,
        fence,
        resourceId,
        ready.enrichmentId,
        generation,
        sourceExtractionGeneration,
        deadlineOpts(),
      );
      if (preDispatch === "consent_revoked") {
        await persistEnrichmentTerminalStatus(
          options.pool,
          fence,
          resourceId,
          generation,
          "disabled",
          "AI_CONSENT_REQUIRED",
          {
            ...deadlineOpts(),
            expectedEnrichmentId: ready.enrichmentId,
          },
        );
        options.logger.info("enrichment.aborted_consent_revoked_pre_dispatch", {
          jobId: ctx.job.id,
        });
        return;
      }
      if (preDispatch !== "authorized") {
        options.logger.info("enrichment.aborted_stale_pre_dispatch", { jobId: ctx.job.id });
        return;
      }

      if (ctx.signal.aborted || ctx.isLeaseLost() || ctx.remainingDeadlineMs() <= 0) {
        throw new TransientJobError("ENRICHMENT_CANCELLED", "Cancelled before provider call.");
      }

      // 7. External AI call (zero DB locks held, bounded timeout & cancellation).
      // Budget reservation is intentionally NOT refunded if transport outcome is uncertain.
      const callTimeoutMs = Math.min(providerTimeoutMs, Math.max(250, ctx.remainingDeadlineMs()));
      const callRes = await options.adapter.enrich(safeInput, {
        signal: ctx.signal,
        timeoutMs: callTimeoutMs,
        nowMs: ctx.nowMs,
      });

      if (!callRes.ok) {
        options.logger.warn("enrichment.provider_failed", {
          jobId: ctx.job.id,
          provider: options.adapter.provider,
          model: options.adapter.model,
          errorCode: callRes.code,
          retryable: callRes.retryable,
          httpStatus: callRes.httpStatus ?? null,
          finishReason: callRes.finishReason ?? null,
          providerErrorCode: callRes.providerErrorCode ?? null,
          validationCategory: callRes.validationCategory ?? null,
          validationField: null,
          attempt: ctx.job.attemptCount,
          maxAttempts: ctx.job.maxAttempts,
          isFinalAttempt,
          durationMs: callRes.durationMs,
          responseBytes: callRes.responseBytes ?? null,
          promptTokens: callRes.usage?.promptTokens ?? null,
          completionTokens: callRes.usage?.completionTokens ?? null,
          reasoningTokens: callRes.usage?.reasoningTokens ?? null,
          totalTokens: callRes.usage?.totalTokens ?? null,
          estimatedTokens,
        });
        const terminalStatus =
          callRes.code === "PROVIDER_RATE_LIMITED" || callRes.code === "PROVIDER_QUOTA_EXHAUSTED"
            ? "quota_limited"
            : "failed";
        const isRecoverableOutputFailure =
          callRes.retryable &&
          (callRes.code === "INVALID_AI_OUTPUT" || callRes.code === "PROVIDER_OUTPUT_TRUNCATED");
        const retryAfterMs = isRecoverableOutputFailure
          ? Math.max(callRes.retryAfterMs ?? 0, RECOVERABLE_AI_OUTPUT_RETRY_DELAY_MS)
          : callRes.retryAfterMs;
        await recordTerminalAndThrow(
          terminalStatus,
          callRes.code,
          !callRes.retryable,
          retryAfterMs,
        );
      }

      const okCall = callRes as Extract<typeof callRes, { ok: true }>;

      // 8. Strict Zod + byte-cap + date validation before touching PostgreSQL.
      const todayUtc = options.todayUtcIso
        ? options.todayUtcIso()
        : new Date().toISOString().slice(0, 10);
      const validated = validateAndNormalizeAiOutput(okCall.rawJsonText, todayUtc);
      if (!validated.ok) {
        // Recoverable schema/JSON generation glitches retry within maxAttempts (3)
        // with fresh consent, lease, and quota checks on every attempt.
        const isPermanentInvalid = validated.code === "RESPONSE_TOO_LARGE";
        options.logger.warn("enrichment.invalid_output", {
          jobId: ctx.job.id,
          provider: okCall.provider,
          model: okCall.model,
          errorCode: validated.code,
          retryable: !isPermanentInvalid,
          httpStatus: 200,
          finishReason: okCall.finishReason ?? null,
          providerErrorCode: null,
          validationCategory: validated.validationCategory ?? null,
          validationField: validated.validationField ?? null,
          attempt: ctx.job.attemptCount,
          maxAttempts: ctx.job.maxAttempts,
          isFinalAttempt,
          durationMs: okCall.durationMs,
          responseBytes: okCall.responseBytes ?? null,
          promptTokens: okCall.usage?.promptTokens ?? null,
          completionTokens: okCall.usage?.completionTokens ?? null,
          reasoningTokens: okCall.usage?.reasoningTokens ?? null,
          totalTokens: okCall.usage?.totalTokens ?? null,
          estimatedTokens,
        });
        await recordTerminalAndThrow(
          "failed",
          validated.code,
          isPermanentInvalid,
          isPermanentInvalid ? undefined : RECOVERABLE_AI_OUTPUT_RETRY_DELAY_MS,
        );
      }
      const validOutput = validated as Extract<typeof validated, { ok: true }>;

      // Reject obviously invalid/error/CAPTCHA/URL-only AI suggested titles
      // without discarding the rest of a valid enrichment result.
      let sanitizedSuggestedTitle: string | null = validOutput.value.suggestedTitle;
      if (sanitizedSuggestedTitle !== null) {
        const titleQuality = evaluateTitleQuality(sanitizedSuggestedTitle);
        if (!titleQuality.usable || !titleQuality.sanitized) {
          sanitizedSuggestedTitle = null;
        } else {
          sanitizedSuggestedTitle = titleQuality.sanitized;
        }
      }
      const persistedOutput = {
        ...validOutput.value,
        suggestedTitle: sanitizedSuggestedTitle,
      };

      if (ctx.signal.aborted || ctx.isLeaseLost() || ctx.remainingDeadlineMs() <= 0) {
        throw new TransientJobError("ENRICHMENT_CANCELLED", "Cancelled before persist.");
      }

      // 9. Short fenced persistence transaction verifying lease, generation, enrichmentId, extraction generation & consent.
      const persisted = await persistEnrichmentSuccess(
        options.pool,
        fence,
        resourceId,
        generation,
        sourceExtractionGeneration,
        {
          provider: okCall.provider,
          model: okCall.model,
          isSynthetic: okCall.isSynthetic,
          output: persistedOutput,
          expectedEnrichmentId: ready.enrichmentId,
        },
        deadlineOpts(),
      );
      if (!persisted) {
        options.logger.info("enrichment.persist_skipped_stale", {
          jobId: ctx.job.id,
          generation,
        });
        return;
      }

      options.logger.info("enrichment.completed", {
        jobId: ctx.job.id,
        provider: okCall.provider,
        model: okCall.model,
        isSynthetic: okCall.isSynthetic,
        finishReason: okCall.finishReason ?? null,
        attempt: ctx.job.attemptCount,
        durationMs: okCall.durationMs,
        responseBytes: okCall.responseBytes ?? null,
        promptTokens: okCall.usage?.promptTokens ?? null,
        completionTokens: okCall.usage?.completionTokens ?? null,
        reasoningTokens: okCall.usage?.reasoningTokens ?? null,
        totalTokens: okCall.usage?.totalTokens ?? null,
        estimatedTokens,
        categoryCount: validOutput.value.categorySuggestions.length,
        tagCount: validOutput.value.tagSuggestions.length,
        deadlineCount: validOutput.value.deadlineCandidates.length,
      });
    } finally {
      gate.release();
    }
  };
}

export { ENRICHMENT_JOB_TYPE };
