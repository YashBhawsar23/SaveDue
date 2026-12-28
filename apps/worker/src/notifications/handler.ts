import { createHash, randomBytes } from "node:crypto";
import {
  NOTIFICATION_EMAIL_JOB_TYPE,
  NOTIFICATION_IN_APP_JOB_TYPE,
  NOTIFICATION_LIMITS,
  buildReminderEmailTemplate,
  computeRetryDelayMs,
  notificationJobPayloadSchema,
} from "@saved-resources/shared";
import {
  deliverInAppNotification,
  finalizeEmailDelivery,
  getReminderEmailContext,
  reserveEmailDelivery,
} from "@saved-resources/database";
import type { Pool } from "pg";
import { PermanentJobError, TransientJobError } from "../errors.js";
import type { WorkerLogger } from "../logger.js";
import type { JobHandler } from "../registry.js";
import type { ReminderEmailAdapter } from "./email-adapter.js";

export { NOTIFICATION_EMAIL_JOB_TYPE, NOTIFICATION_IN_APP_JOB_TYPE };

export function createInAppNotificationHandler(deps: {
  pool: Pool;
  workerId: string;
  logger: WorkerLogger;
}): JobHandler {
  return async (ctx) => {
    const job = ctx.job;
    const parsed = notificationJobPayloadSchema.safeParse(job.payload);
    if (!parsed.success || parsed.data.channel !== "in_app") {
      throw new PermanentJobError("INVALID_NOTIFICATION_PAYLOAD");
    }

    const res = await deliverInAppNotification(
      deps.pool,
      { jobId: job.id, leaseToken: job.leaseToken, workerId: deps.workerId },
      {
        deliveryId: parsed.data.deliveryId,
        reminderId: parsed.data.reminderId,
        reminderVersion: parsed.data.reminderVersion,
        dueAtEpochMs: parsed.data.dueAtEpochMs,
      },
      { deadlineMs: ctx.deadlineMs, nowMs: () => ctx.nowMs(), signal: ctx.signal },
    );

    if (res.outcome === "lease_lost") {
      throw new TransientJobError("LEASE_LOST");
    }
    if (res.outcome === "identity_mismatch") {
      throw new PermanentJobError(res.reasonCode);
    }
    if (res.outcome === "not_due") {
      throw new TransientJobError("NOT_DUE_YET");
    }
    if (res.outcome === "accepted") {
      deps.logger.info("notification.in_app_created", {
        jobId: job.id,
        notificationId: res.notificationId,
      });
      return;
    }
    if (res.outcome === "already_accepted") {
      deps.logger.info("notification.in_app_deduplicated", { jobId: job.id });
      return;
    }
    deps.logger.info("notification.in_app_suppressed", {
      jobId: job.id,
      reasonCode: res.reasonCode,
    });
  };
}

export interface EmailNotificationHandlerDeps {
  pool: Pool;
  workerId: string;
  logger: WorkerLogger;
  adapter: ReminderEmailAdapter;
  appPublicOrigin: string;
  globalHourlyLimit: number;
  globalDailyLimit: number;
  perUserDailyLimit: number;
  unsubscribeTtlDays?: number;
  retryBaseDelayMs?: number;
  retryMaxDelayMs?: number;
  retryJitterRatio?: number;
}

const PERMANENT_PG_ERROR_CODES = new Set([
  "22P02", // invalid_text_representation
  "42501", // insufficient_privilege
  "42601", // syntax_error
  "42703", // undefined_column
  "42883", // undefined_function
  "42P01", // undefined_table
]);

function extractSafeErrorCode(error: unknown): string | undefined {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && /^[0-9A-Z_]{1,16}$/.test(code)) {
      return code;
    }
  }
  return undefined;
}

export function createEmailNotificationHandler(deps: EmailNotificationHandlerDeps): JobHandler {
  return async (ctx) => {
    const job = ctx.job;
    const parsed = notificationJobPayloadSchema.safeParse(job.payload);
    if (!parsed.success || parsed.data.channel !== "email") {
      throw new PermanentJobError("INVALID_NOTIFICATION_PAYLOAD");
    }

    if (!deps.adapter.isEnabled) {
      // Never claim email sent when provider transport is disabled.
      deps.logger.info("notification.email_skipped_disabled", { jobId: job.id });
      throw new PermanentJobError("REMINDER_EMAIL_DISABLED");
    }

    // Generate cryptographically random unsubscribe token in worker memory only;
    // database stores strictly its SHA-256 hex hash.
    const rawUnsubToken = randomBytes(NOTIFICATION_LIMITS.UNSUBSCRIBE_TOKEN_BYTES).toString(
      "base64url",
    );
    const unsubTokenHash = createHash("sha256").update(rawUnsubToken, "utf8").digest("hex");

    // Step 1: Reserve delivery & durable quotas in a short transaction (commits BEFORE HTTP I/O).
    const reservation = await reserveEmailDelivery(
      deps.pool,
      { jobId: job.id, leaseToken: job.leaseToken, workerId: deps.workerId },
      {
        deliveryId: parsed.data.deliveryId,
        reminderId: parsed.data.reminderId,
        reminderVersion: parsed.data.reminderVersion,
        dueAtEpochMs: parsed.data.dueAtEpochMs,
      },
      {
        globalHourlyLimit: deps.globalHourlyLimit,
        globalDailyLimit: deps.globalDailyLimit,
        perUserDailyLimit: deps.perUserDailyLimit,
        providerName: deps.adapter.providerName,
        unsubTokenHash,
        unsubTtlDays: deps.unsubscribeTtlDays ?? NOTIFICATION_LIMITS.UNSUBSCRIBE_TOKEN_TTL_DAYS,
      },
      { deadlineMs: ctx.deadlineMs, nowMs: () => ctx.nowMs(), signal: ctx.signal },
    );

    if (reservation.outcome === "lease_lost") {
      throw new TransientJobError("LEASE_LOST");
    }
    if (reservation.outcome === "identity_mismatch") {
      throw new PermanentJobError(reservation.reasonCode);
    }
    if (reservation.outcome === "already_accepted") {
      deps.logger.info("notification.email_deduplicated", { jobId: job.id });
      return;
    }
    if (reservation.outcome === "ambiguous_halted") {
      deps.logger.warn("notification.email_ambiguous_halted", {
        jobId: job.id,
        reasonCode: reservation.reasonCode,
      });
      throw new PermanentJobError(reservation.reasonCode);
    }
    if (reservation.outcome === "suppressed") {
      deps.logger.info("notification.email_suppressed", {
        jobId: job.id,
        reasonCode: reservation.reasonCode,
      });
      return;
    }
    if (reservation.outcome === "not_due") {
      throw new TransientJobError("NOT_DUE_YET");
    }
    if (reservation.outcome === "max_attempts_exhausted") {
      deps.logger.warn("notification.email_max_attempts_exhausted", {
        jobId: job.id,
        reasonCode: reservation.reasonCode,
      });
      throw new PermanentJobError(reservation.reasonCode);
    }
    if (reservation.outcome === "retry_not_due") {
      if (reservation.reasonCode === "QUOTA_DEFERRED_NOT_DUE") {
        deps.logger.info("notification.email_quota_deferred_not_due", {
          jobId: job.id,
          retryAfterMs: reservation.retryAfterMs,
        });
        return;
      }
      deps.logger.info("notification.email_retry_not_due", {
        jobId: job.id,
        reasonCode: reservation.reasonCode,
        retryAfterMs: reservation.retryAfterMs,
      });
      throw new TransientJobError(
        reservation.reasonCode,
        reservation.reasonCode,
        reservation.retryAfterMs ?? undefined,
      );
    }
    if (reservation.outcome === "quota_limited") {
      // Return cleanly so the queue job finishes WITHOUT burning retry attempts!
      // Delivery stays durably `quota_deferred` until `next_attempt_at`, when
      // `discover_due_reminders()` enqueues a fresh replacement job.
      deps.logger.warn("notification.email_quota_deferred", {
        jobId: job.id,
        reasonCode: reservation.reasonCode,
        retryAfterMs: reservation.retryAfterMs,
      });
      return;
    }

    const finalizeBeforeSendFailure = async (
      outcome: "retryable_failure" | "permanent_failure",
      errorCode: string,
      retryDelayMs: number | null,
    ): Promise<never> => {
      let finalized: boolean;
      try {
        finalized = await finalizeEmailDelivery(
          deps.pool,
          { jobId: job.id, leaseToken: job.leaseToken, workerId: deps.workerId },
          {
            deliveryId: parsed.data.deliveryId,
            fenceToken: reservation.fenceToken,
            outcome,
            errorCode,
            retryDelayMs,
          },
          // Do not propagate an already-aborted signal into pre-send finalization cleanup.
          { deadlineMs: ctx.deadlineMs, nowMs: () => ctx.nowMs() },
        );
      } catch {
        deps.logger.warn("notification.email_pre_send_finalize_failed", {
          jobId: job.id,
          errorCode,
        });
        throw new TransientJobError("FINALIZE_FENCE_LOST");
      }

      if (!finalized) {
        deps.logger.warn("notification.email_pre_send_fence_lost", {
          jobId: job.id,
          errorCode,
        });
        throw new TransientJobError("FINALIZE_FENCE_LOST");
      }

      if (outcome === "permanent_failure" || reservation.attemptCount >= reservation.maxAttempts) {
        deps.logger.warn("notification.email_pre_send_permanent_failure", {
          jobId: job.id,
          errorCode,
          attempt: reservation.attemptCount,
        });
        throw new PermanentJobError(errorCode);
      }

      deps.logger.warn("notification.email_pre_send_retryable_failure", {
        jobId: job.id,
        errorCode,
        attempt: reservation.attemptCount,
      });
      throw new TransientJobError(errorCode, errorCode, retryDelayMs ?? undefined);
    };

    const computePreSendRetryDelayMs = () =>
      computeRetryDelayMs(reservation.attemptCount, {
        baseDelayMs: deps.retryBaseDelayMs ?? 5_000,
        maxDelayMs: deps.retryMaxDelayMs ?? 300_000,
        jitterRatio: deps.retryJitterRatio ?? 0.2,
      });

    // Revalidate cancellation and lease ownership immediately before context lookup.
    if (ctx.signal.aborted) {
      await finalizeBeforeSendFailure("retryable_failure", "ABORTED_BEFORE_SEND", 5_000);
    }
    ctx.assertLeaseHeld();

    // Step 2: Fetch current authorized public/saved display fields for composition
    // under the active lease and processing fence token (zero private notes or raw text).
    // The RPC also revalidates recipient email verification, email match, and opt-in state.
    let emailContextRes: Awaited<ReturnType<typeof getReminderEmailContext>>;
    try {
      emailContextRes = await getReminderEmailContext(
        deps.pool,
        { jobId: job.id, leaseToken: job.leaseToken, workerId: deps.workerId },
        {
          deliveryId: parsed.data.deliveryId,
          fenceToken: reservation.fenceToken,
          expectedRecipientEmail: reservation.recipientEmail,
        },
        { deadlineMs: ctx.deadlineMs, nowMs: () => ctx.nowMs(), signal: ctx.signal },
      );
    } catch (error) {
      if (ctx.signal.aborted) {
        await finalizeBeforeSendFailure("retryable_failure", "ABORTED_BEFORE_SEND", 5_000);
      }
      const pgCode = extractSafeErrorCode(error);
      if (pgCode && PERMANENT_PG_ERROR_CODES.has(pgCode)) {
        await finalizeBeforeSendFailure(
          "permanent_failure",
          "CONTEXT_LOOKUP_PERMANENT_ERROR",
          null,
        );
      }
      await finalizeBeforeSendFailure(
        "retryable_failure",
        "CONTEXT_LOOKUP_FAILED",
        computePreSendRetryDelayMs(),
      );
      throw new TransientJobError("CONTEXT_LOOKUP_FAILED");
    }

    if (!emailContextRes.found) {
      const finalizedUnavailable = await finalizeEmailDelivery(
        deps.pool,
        { jobId: job.id, leaseToken: job.leaseToken, workerId: deps.workerId },
        {
          deliveryId: parsed.data.deliveryId,
          fenceToken: reservation.fenceToken,
          outcome: "suppressed",
          errorCode: "RESOURCE_CONTEXT_UNAVAILABLE",
        },
        { deadlineMs: ctx.deadlineMs, nowMs: () => ctx.nowMs(), signal: ctx.signal },
      );
      if (!finalizedUnavailable) {
        deps.logger.warn("notification.email_context_fence_lost", { jobId: job.id });
        throw new TransientJobError("FINALIZE_FENCE_LOST");
      }
      deps.logger.info("notification.email_suppressed", {
        jobId: job.id,
        reasonCode: "RESOURCE_CONTEXT_UNAVAILABLE",
      });
      return;
    }

    // Revalidate cancellation and lease ownership immediately before outbound HTTP I/O.
    if (ctx.signal.aborted) {
      await finalizeBeforeSendFailure("retryable_failure", "ABORTED_BEFORE_SEND", 5_000);
    }
    ctx.assertLeaseHeld();

    // Step 3: Compose single canonical enhanced template before outbound HTTPS send.
    // Never logs titles, descriptions, URLs, or unsubscribe tokens.
    let unsubscribeUrl: string;
    let template: ReturnType<typeof buildReminderEmailTemplate>;
    try {
      const baseOrigin = new URL(deps.appPublicOrigin).origin;
      unsubscribeUrl = `${baseOrigin}/unsubscribe?token=${encodeURIComponent(rawUnsubToken)}`;
      template = buildReminderEmailTemplate({
        resourceId: emailContextRes.context.resourceId,
        userTitle: emailContextRes.context.userTitle,
        userDescription: emailContextRes.context.userDescription,
        normalisedUrl: emailContextRes.context.normalisedUrl,
        sourceHost: emailContextRes.context.sourceHost,
        extractedTitle: emailContextRes.context.extractedTitle,
        extractedDescription: emailContextRes.context.extractedDescription,
        dueAtIso: reservation.dueAt.toISOString(),
        scheduledTimezone: reservation.scheduledTimezone,
        appPublicOrigin: baseOrigin,
        unsubscribeUrl,
      });
    } catch {
      await finalizeBeforeSendFailure("permanent_failure", "TEMPLATE_COMPOSITION_FAILED", null);
      throw new PermanentJobError("TEMPLATE_COMPOSITION_FAILED");
    }

    // Outbound HTTPS send with ZERO database locks held.
    const sendResult = await deps.adapter.send(
      {
        to: reservation.recipientEmail,
        subject: template.subject,
        text: template.text,
        html: template.html,
        occurrenceKey: reservation.occurrenceKey,
        unsubscribeUrl,
      },
      ctx.signal,
    );

    // Step 4: Finalise delivery outcome under lease + processing_fence_token.
    const retryDelayMs =
      sendResult.outcome === "retryable_failure"
        ? (sendResult.retryAfterMs ??
          computeRetryDelayMs(reservation.attemptCount, {
            baseDelayMs: deps.retryBaseDelayMs ?? 5_000,
            maxDelayMs: deps.retryMaxDelayMs ?? 300_000,
            jitterRatio: deps.retryJitterRatio ?? 0.2,
          }))
        : null;

    const finalized = await finalizeEmailDelivery(
      deps.pool,
      { jobId: job.id, leaseToken: job.leaseToken, workerId: deps.workerId },
      {
        deliveryId: parsed.data.deliveryId,
        fenceToken: reservation.fenceToken,
        outcome: sendResult.outcome,
        errorCode: sendResult.outcome === "accepted" ? null : sendResult.errorCode,
        providerReference: sendResult.outcome === "accepted" ? sendResult.providerReference : null,
        retryDelayMs,
      },
      { deadlineMs: ctx.deadlineMs, nowMs: () => ctx.nowMs(), signal: ctx.signal },
    );

    if (!finalized) {
      deps.logger.warn("notification.email_finalize_fence_lost", {
        jobId: job.id,
        sendOutcome: sendResult.outcome,
      });
      throw new TransientJobError("FINALIZE_FENCE_LOST");
    }

    if (sendResult.outcome === "accepted") {
      deps.logger.info("notification.email_accepted", {
        jobId: job.id,
        provider: deps.adapter.providerName,
        attempt: reservation.attemptCount,
      });
      return;
    }

    if (sendResult.outcome === "suppressed") {
      deps.logger.info("notification.email_suppressed", {
        jobId: job.id,
        reasonCode: sendResult.errorCode,
      });
      return;
    }

    if (sendResult.outcome === "ambiguous") {
      // Never blindly retry an ambiguous external acceptance!
      deps.logger.warn("notification.email_ambiguous", {
        jobId: job.id,
        provider: deps.adapter.providerName,
        errorCode: sendResult.errorCode,
      });
      throw new PermanentJobError(sendResult.errorCode);
    }

    if (sendResult.outcome === "permanent_failure") {
      deps.logger.warn("notification.email_permanent_failure", {
        jobId: job.id,
        provider: deps.adapter.providerName,
        errorCode: sendResult.errorCode,
      });
      throw new PermanentJobError(sendResult.errorCode);
    }

    if (reservation.attemptCount >= reservation.maxAttempts) {
      deps.logger.warn("notification.email_max_attempts_exhausted", {
        jobId: job.id,
        provider: deps.adapter.providerName,
        errorCode: sendResult.errorCode,
        attempt: reservation.attemptCount,
      });
      throw new PermanentJobError(sendResult.errorCode);
    }

    deps.logger.warn("notification.email_retryable_failure", {
      jobId: job.id,
      provider: deps.adapter.providerName,
      errorCode: sendResult.errorCode,
      attempt: reservation.attemptCount,
    });
    throw new TransientJobError(
      sendResult.errorCode,
      sendResult.errorCode,
      retryDelayMs ?? undefined,
    );
  };
}
