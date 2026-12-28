import { spawn, type ChildProcess } from "node:child_process";
import { createHash, timingSafeEqual } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inspectQueueStats, parseEffectiveConnectionTarget } from "@saved-resources/database";

type QueueInspectionStats = Awaited<ReturnType<typeof inspectQueueStats>>;
import {
  AI_ERROR_CODES,
  APPROVED_PROVIDER_MODEL_LIMITS,
  sanitizeAiFinishReason,
  sanitizeAiProviderErrorCode,
  sanitizeAiValidationCategory,
  sanitizeAiValidationField,
  type AiErrorCode,
  type AiFinishReason,
  type AiProviderErrorCode,
  type AiValidationCategory,
  type AiValidationField,
} from "@saved-resources/shared/enrichment";
import { toSafeErrorMeta } from "@saved-resources/shared/logging";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import type { ApiConfig } from "./config.js";
import type { ApiMetricsCollector } from "./metrics.js";

export type DispatchWorkerMode = "batch" | "cleanup";
export type DispatchSource = "scheduled" | "immediate";
export type ImmediateWakeupReason =
  | "resource_created"
  | "resource_url_changed"
  | "extraction_requested"
  | "enrichment_requested"
  | "follow_up";

export type ImmediateWakeupResult =
  | { accepted: true; status: "scheduled" | "coalesced" | "queued_behind_active" }
  | { accepted: false; reason: "disabled" | "closed" };

/** Default legitimate handler timeout (exceeds 15s fetch + 5s parse and 12s AI provider). */
export const DEFAULT_DISPATCH_HANDLER_TIMEOUT_MS = 30_000;
/** Default minimum remaining batch budget required before claiming a job. */
export const DEFAULT_DISPATCH_MIN_CLAIM_BUDGET_MS = 25_000;

const MAX_WORKER_LINE_BYTES = 4_096;
const MAX_WORKER_LINES_PER_RUN = 200;
const MAX_AI_DIAGNOSTIC_LOGS_PER_RUN = 10;

const ALLOWED_AI_PROVIDERS = new Set(["groq", "disabled", "test-deterministic"]);
const ALLOWED_AI_MODELS = new Set<string>([
  ...Object.keys(APPROVED_PROVIDER_MODEL_LIMITS.groq),
  "deterministic-fixture-v1",
  "none",
]);
const ALLOWED_AI_ERROR_CODES = new Set<string>(AI_ERROR_CODES);

export interface AiFailureDiagnostic {
  event: "enrichment.provider_failed" | "enrichment.invalid_output";
  provider: string | null;
  model: string | null;
  errorCode: AiErrorCode | "unknown";
  retryable: boolean | null;
  httpStatus: number | null;
  finishReason: AiFinishReason | null;
  providerErrorCode: AiProviderErrorCode | null;
  validationCategory: AiValidationCategory | null;
  validationField: AiValidationField | null;
  attempt: number | null;
  maxAttempts: number | null;
  isFinalAttempt: boolean | null;
  durationMs: number | null;
  responseBytes: number | null;
  promptTokens: number | null;
  completionTokens: number | null;
  reasoningTokens: number | null;
  totalTokens: number | null;
  estimatedTokens: number | null;
}

export interface AiSuccessDiagnostic {
  event: "enrichment.completed";
  provider: string | null;
  model: string | null;
  isSynthetic: boolean | null;
  finishReason: AiFinishReason | null;
  attempt: number | null;
  durationMs: number | null;
  responseBytes: number | null;
  promptTokens: number | null;
  completionTokens: number | null;
  reasoningTokens: number | null;
  totalTokens: number | null;
  estimatedTokens: number | null;
}

function safeNullableInt(value: unknown, max = 10_000_000): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max
    ? value
    : null;
}

function safeNullableHttpStatus(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 599
    ? value
    : null;
}

function extractAllowlistedAiDiagnostic(
  event: "enrichment.provider_failed" | "enrichment.invalid_output",
  obj: Record<string, unknown>,
): AiFailureDiagnostic {
  const provider =
    typeof obj.provider === "string" && ALLOWED_AI_PROVIDERS.has(obj.provider)
      ? obj.provider
      : null;
  const model =
    typeof obj.model === "string" && ALLOWED_AI_MODELS.has(obj.model) ? obj.model : null;
  const errorCode =
    typeof obj.errorCode === "string" && ALLOWED_AI_ERROR_CODES.has(obj.errorCode)
      ? (obj.errorCode as AiErrorCode)
      : "unknown";
  return {
    event,
    provider,
    model,
    errorCode,
    retryable: typeof obj.retryable === "boolean" ? obj.retryable : null,
    httpStatus: safeNullableHttpStatus(obj.httpStatus),
    finishReason:
      obj.finishReason === null || obj.finishReason === undefined
        ? null
        : sanitizeAiFinishReason(obj.finishReason),
    providerErrorCode:
      obj.providerErrorCode === null || obj.providerErrorCode === undefined
        ? null
        : sanitizeAiProviderErrorCode(obj.providerErrorCode),
    validationCategory: sanitizeAiValidationCategory(obj.validationCategory),
    validationField: sanitizeAiValidationField(obj.validationField),
    attempt: safeNullableInt(obj.attempt, 100),
    maxAttempts: safeNullableInt(obj.maxAttempts, 100),
    isFinalAttempt: typeof obj.isFinalAttempt === "boolean" ? obj.isFinalAttempt : null,
    durationMs: safeNullableInt(obj.durationMs, 300_000),
    responseBytes: safeNullableInt(obj.responseBytes, 10_000_000),
    promptTokens: safeNullableInt(obj.promptTokens),
    completionTokens: safeNullableInt(obj.completionTokens),
    reasoningTokens: safeNullableInt(obj.reasoningTokens),
    totalTokens: safeNullableInt(obj.totalTokens),
    estimatedTokens: safeNullableInt(obj.estimatedTokens),
  };
}

function extractAllowlistedAiSuccessDiagnostic(obj: Record<string, unknown>): AiSuccessDiagnostic {
  const provider =
    typeof obj.provider === "string" && ALLOWED_AI_PROVIDERS.has(obj.provider)
      ? obj.provider
      : null;
  const model =
    typeof obj.model === "string" && ALLOWED_AI_MODELS.has(obj.model) ? obj.model : null;
  return {
    event: "enrichment.completed",
    provider,
    model,
    isSynthetic: typeof obj.isSynthetic === "boolean" ? obj.isSynthetic : null,
    finishReason:
      obj.finishReason === null || obj.finishReason === undefined
        ? null
        : sanitizeAiFinishReason(obj.finishReason),
    attempt: safeNullableInt(obj.attempt, 100),
    durationMs: safeNullableInt(obj.durationMs, 300_000),
    responseBytes: safeNullableInt(obj.responseBytes, 10_000_000),
    promptTokens: safeNullableInt(obj.promptTokens),
    completionTokens: safeNullableInt(obj.completionTokens),
    reasoningTokens: safeNullableInt(obj.reasoningTokens),
    totalTokens: safeNullableInt(obj.totalTokens),
    estimatedTokens: safeNullableInt(obj.estimatedTokens),
  };
}

const dispatchBodySchema = z
  .object({
    mode: z.enum(["batch", "cleanup"]).default("batch"),
  })
  .strict();

const SAFE_OS_ENV_KEYS = [
  "PATH",
  "Path",
  "PATHEXT",
  "SystemRoot",
  "SYSTEMROOT",
  "COMSPEC",
  "ComSpec",
  "WINDIR",
  "TEMP",
  "TMP",
  "TMPDIR",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "LANG",
  "LC_ALL",
  "TZ",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
] as const;

const WORKER_ALLOWED_ENV_KEYS = [
  "NODE_ENV",
  "LOG_LEVEL",
  "DATABASE_WORKER_URL",
  "WORKER_DB_POOL_MAX",
  "WORKER_CONCURRENCY",
  "WORKER_BATCH_SIZE",
  "WORKER_HANDLER_TIMEOUT_MS",
  "WORKER_BATCH_BUDGET_MS",
  "WORKER_MIN_CLAIM_BUDGET_MS",
  "WORKER_DEADLINE_AT_MS",
  "WORKER_LEASE_DURATION_MS",
  "WORKER_HEARTBEAT_INTERVAL_MS",
  "WORKER_SHUTDOWN_GRACE_MS",
  "WORKER_RETENTION_MAX_AGE_MS",
  "WORKER_CLEANUP_BATCH_SIZE",
  "EXTRACTION_CONCURRENCY",
  "AI_PROVIDER",
  "AI_MODEL",
  "AI_API_KEY",
  "AI_REQUEST_TIMEOUT_MS",
  "AI_GLOBAL_RPM_LIMIT",
  "AI_GLOBAL_RPD_LIMIT",
  "AI_GLOBAL_TPM_LIMIT",
  "AI_GLOBAL_TPD_LIMIT",
  "AI_PER_USER_DAILY_LIMIT",
  "REMINDER_EMAIL_TRANSPORT",
  "REMINDER_EMAIL_OUTBOX_DIR",
  "REMINDER_BREVO_API_KEY",
  "REMINDER_EMAIL_FROM_ADDRESS",
  "REMINDER_EMAIL_FROM_NAME",
  "REMINDER_EMAIL_TIMEOUT_MS",
  "REMINDER_APP_PUBLIC_ORIGIN",
  "REMINDER_DISCOVERY_BATCH_SIZE",
  "REMINDER_EMAIL_GLOBAL_HOURLY_LIMIT",
  "REMINDER_EMAIL_GLOBAL_DAILY_LIMIT",
  "REMINDER_EMAIL_PER_USER_DAILY_LIMIT",
  "REMINDER_UNSUBSCRIBE_TTL_DAYS",
  "APP_PUBLIC_ORIGIN",
] as const;

/** Default maximum time parent waits after OS exit for stdout/stderr drain. */
export const DEFAULT_STREAM_DRAIN_GRACE_MS = 1_500;
/** Default maximum pool close timeout inside bounded dispatched worker child. */
export const DEFAULT_POOL_CLOSE_TIMEOUT_MS = 1_500;

export interface WorkerTimingHierarchy {
  timeoutMs: number;
  startupAndShutdownReserveMs: number;
  batchBudgetMs: number;
  handlerTimeoutMs: number;
  minClaimBudgetMs: number;
  leaseDurationMs: number;
  heartbeatIntervalMs: number;
  shutdownGraceMs: number;
  poolCloseTimeoutMs: number;
  sigtermEscalationMs: number;
  streamDrainGraceMs: number;
  /** Reconciled hard settle bound: soft timeoutMs + SIGTERM->SIGKILL escalation + output drain. */
  hardDeadlineMs: number;
}

/**
 * Computes a mathematically consistent worker timing hierarchy anchored to the
 * API's outer `WORKER_DISPATCH_TIMEOUT_MS`. Guarantees:
 * - Default `55s` soft dispatch timeout yields `30s` handler budget (> `15s` fetch + `5s` parse
 *   and > `12s` AI provider), `48s` shared end-to-end child deadline, `60s` lease, `15s` heartbeat,
 *   `5s` graceful shutdown + `1.5s` pool close (`6.5s < 7s` reserve), `25s` minimum remaining budget
 *   to claim a job, `6s` `SIGTERM` -> `SIGKILL` escalation, `1.5s` output drain, and `62.5s` hard
 *   dispatch settle bound (comfortably inside the scheduler's `120s` fetch deadline).
 * - Smaller test timeouts clamp coherently while always satisfying `validateQueueTimingPolicy`.
 */
export function computeWorkerTimingHierarchy(
  timeoutMs: number,
  requestedHandlerTimeoutMs?: number,
): WorkerTimingHierarchy {
  const safeTimeout = Math.max(2_000, Math.floor(timeoutMs));
  // Reserve enough tail time for graceful SIGTERM shutdown + bounded pool close
  // while passing the exact end-to-end deadline (`timeoutMs - reserve`) to the child.
  const startupAndShutdownReserveMs = Math.min(
    7_000,
    Math.max(1_000, Math.floor(safeTimeout * 0.15)),
  );
  const batchBudgetMs = Math.max(1_000, safeTimeout - startupAndShutdownReserveMs);
  const desiredHandler =
    requestedHandlerTimeoutMs &&
    Number.isFinite(requestedHandlerTimeoutMs) &&
    requestedHandlerTimeoutMs > 0
      ? Math.floor(requestedHandlerTimeoutMs)
      : DEFAULT_DISPATCH_HANDLER_TIMEOUT_MS;
  const handlerTimeoutMs = Math.max(1_000, Math.min(desiredHandler, batchBudgetMs));
  const leaseDurationMs = Math.max(
    5_000,
    Math.min(300_000, Math.max(30_000, handlerTimeoutMs * 2)),
  );
  const heartbeatIntervalMs = Math.max(1_000, Math.min(Math.floor(leaseDurationMs / 3), 15_000));
  const shutdownGraceMs = Math.max(
    500,
    Math.min(5_000, Math.max(500, startupAndShutdownReserveMs - 1_500)),
  );
  const poolCloseTimeoutMs = Math.max(
    500,
    Math.min(
      DEFAULT_POOL_CLOSE_TIMEOUT_MS,
      Math.max(500, startupAndShutdownReserveMs - shutdownGraceMs),
    ),
  );
  const sigtermEscalationMs = Math.max(1_000, shutdownGraceMs + 1_000);
  const streamDrainGraceMs = DEFAULT_STREAM_DRAIN_GRACE_MS;
  const hardDeadlineMs = safeTimeout + sigtermEscalationMs + streamDrainGraceMs;
  const minClaimBudgetMs = Math.min(handlerTimeoutMs, DEFAULT_DISPATCH_MIN_CLAIM_BUDGET_MS);

  return {
    timeoutMs: safeTimeout,
    startupAndShutdownReserveMs,
    batchBudgetMs,
    handlerTimeoutMs,
    minClaimBudgetMs,
    leaseDurationMs,
    heartbeatIntervalMs,
    shutdownGraceMs,
    poolCloseTimeoutMs,
    sigtermEscalationMs,
    streamDrainGraceMs,
    hardDeadlineMs,
  };
}

/**
 * Constant-time bearer-token verification using SHA-256 digests so comparison
 * duration never leaks token length or prefix matches.
 */
export function verifyBearerSecret(
  authorizationHeader: string | undefined,
  expectedSecret: string | undefined,
): boolean {
  if (!expectedSecret || expectedSecret.length < 32) return false;
  if (!authorizationHeader || typeof authorizationHeader !== "string") return false;
  const match = /^Bearer ([^\s]+)$/.exec(authorizationHeader.trim());
  if (!match || !match[1]) return false;
  const actualHash = createHash("sha256").update(match[1], "utf8").digest();
  const expectedHash = createHash("sha256").update(expectedSecret, "utf8").digest();
  return timingSafeEqual(actualHash, expectedHash);
}

/**
 * Resolves the compiled worker entrypoint relative to this compiled API module.
 */
export function resolveDefaultWorkerEntryPath(): string {
  const thisDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(thisDir, "../../worker/dist/index.js");
}

/**
 * Builds a strictly least-privilege environment for the spawned worker child.
 * Never passes `DATABASE_URL`, `DATABASE_OWNER_URL`, `BETTER_AUTH_SECRET`,
 * `BREVO_API_KEY`, `BETA_ALLOWED_EMAILS`, `WORKER_DISPATCH_SECRET`, or
 * `OPS_METRICS_SECRET` to the worker process.
 */
export function buildSanitizedWorkerDispatchEnv(
  sourceEnv: NodeJS.ProcessEnv,
  mode: DispatchWorkerMode,
  timeoutMs: number,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of SAFE_OS_ENV_KEYS) {
    const val = sourceEnv[key];
    if (typeof val === "string" && val.length > 0) env[key] = val;
  }
  for (const key of WORKER_ALLOWED_ENV_KEYS) {
    const val = sourceEnv[key];
    if (typeof val === "string" && val.length > 0) env[key] = val;
  }
  const parsedRequestedHandler = sourceEnv.WORKER_HANDLER_TIMEOUT_MS
    ? Number(sourceEnv.WORKER_HANDLER_TIMEOUT_MS)
    : undefined;
  const hierarchy = computeWorkerTimingHierarchy(timeoutMs, parsedRequestedHandler);
  env.WORKER_MODE = mode;
  env.WORKER_CONCURRENCY = "1";
  env.EXTRACTION_CONCURRENCY = "1";
  env.WORKER_BATCH_SIZE = sourceEnv.WORKER_BATCH_SIZE || "5";
  env.WORKER_HANDLER_TIMEOUT_MS = String(hierarchy.handlerTimeoutMs);
  env.WORKER_BATCH_BUDGET_MS = String(hierarchy.batchBudgetMs);
  env.WORKER_MIN_CLAIM_BUDGET_MS = String(hierarchy.minClaimBudgetMs);
  // Shared end-to-end deadline: child subtracts DB init + reconciliation + discovery before claiming.
  env.WORKER_DEADLINE_AT_MS = String(Date.now() + hierarchy.batchBudgetMs);
  env.WORKER_LEASE_DURATION_MS = String(hierarchy.leaseDurationMs);
  env.WORKER_HEARTBEAT_INTERVAL_MS = String(hierarchy.heartbeatIntervalMs);
  env.WORKER_SHUTDOWN_GRACE_MS = String(hierarchy.shutdownGraceMs);
  env.WORKER_DB_POOL_MAX = sourceEnv.WORKER_DB_POOL_MAX || "2";
  return env;
}

/**
 * Validates that `DATABASE_WORKER_URL` is configured with a dedicated role
 * distinct from `DATABASE_URL` when scheduled HTTP worker dispatch is enabled.
 */
export function validateWorkerDispatchDbSeparation(
  runtimeDatabaseUrl: string | undefined,
  workerDatabaseUrl: string | undefined,
): void {
  const workerUrl = workerDatabaseUrl?.trim();
  if (!workerUrl) {
    throw new Error(
      "Invalid API configuration: DATABASE_WORKER_URL is required when WORKER_DISPATCH_ENABLED=true.",
    );
  }
  let workerTarget;
  try {
    workerTarget = parseEffectiveConnectionTarget(workerUrl);
  } catch {
    throw new Error("Invalid API configuration: DATABASE_WORKER_URL must be a valid Postgres URL.");
  }
  if (!workerTarget.username) {
    throw new Error(
      "Invalid API configuration: DATABASE_WORKER_URL must include an explicit restricted username.",
    );
  }
  if (runtimeDatabaseUrl?.trim()) {
    const runtimeTarget = parseEffectiveConnectionTarget(runtimeDatabaseUrl.trim());
    if (runtimeTarget.username && runtimeTarget.username === workerTarget.username) {
      throw new Error(
        "Invalid API configuration: DATABASE_WORKER_URL must use a dedicated worker role distinct from DATABASE_URL.",
      );
    }
  }
}

export interface WorkerEventCounters {
  extractionSucceeded: number;
  extractionFailed: number;
  aiSucceeded: number;
  aiProviderFailed: number;
  aiQuotaExhausted: number;
  emailSent: number;
  emailFailed: number;
  emailQuotaDeferred: number;
  emailExhausted: number;
  remindersDiscoveredInApp: number;
  remindersDiscoveredEmail: number;
  remindersReopenedSuppressed: number;
  jobsClaimed: number;
  jobsSucceeded: number;
  jobsRetried: number;
  jobsDeadLettered: number;
  jobsTimedOut: number;
  jobsLeaseLost: number;
  jobsSkippedStale: number;
  jobsInterrupted: number;
  cleanupDeletedJobs: number;
  droppedLogLines: number;
  lastWorkerRssMb: number | null;
  peakWorkerRssMb: number | null;
  aiFailureCounts?: Record<string, number>;
  lastAiDiagnostic?: AiFailureDiagnostic | null;
  lastAiSuccessDiagnostic?: AiSuccessDiagnostic | null;
}

export interface WorkerBatchRunSummary {
  batchStatus: string | null;
  cleanupComplete: boolean;
  summaryValid: boolean;
  invalidSummaryReason: string | null;
  discoveryFailed: boolean;
  reconcileFailed: boolean;
  claimed: number;
  succeeded: number;
  retried: number;
  deadLettered: number;
  timedOut: number;
  leaseLost: number;
  skippedStaleBeforeStart: number;
  interrupted: number;
  workerRssMb: number | null;
  hasJobFailures: boolean;
  drainIncomplete: boolean;
}

function emptyEventCounters(): WorkerEventCounters {
  return {
    extractionSucceeded: 0,
    extractionFailed: 0,
    aiSucceeded: 0,
    aiProviderFailed: 0,
    aiQuotaExhausted: 0,
    emailSent: 0,
    emailFailed: 0,
    emailQuotaDeferred: 0,
    emailExhausted: 0,
    remindersDiscoveredInApp: 0,
    remindersDiscoveredEmail: 0,
    remindersReopenedSuppressed: 0,
    jobsClaimed: 0,
    jobsSucceeded: 0,
    jobsRetried: 0,
    jobsDeadLettered: 0,
    jobsTimedOut: 0,
    jobsLeaseLost: 0,
    jobsSkippedStale: 0,
    jobsInterrupted: 0,
    cleanupDeletedJobs: 0,
    droppedLogLines: 0,
    lastWorkerRssMb: null,
    peakWorkerRssMb: null,
  };
}

function isStrictNonNegInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function safeNonNegInt(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

function safePositiveMb(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value < 65_536
    ? Number(value.toFixed(2))
    : null;
}

const ALLOWED_BATCH_STATUSES = new Set([
  "completed",
  "aborted",
  "budget_exhausted",
  "shutdown_grace_exceeded",
  "unresolved_non_cooperative",
]);

/**
 * Strictly allowlisted parser for structured JSON lines emitted by the worker.
 * Never retains raw strings, URLs, emails, user IDs, credentials, or error messages.
 */
export function ingestAllowlistedWorkerLogLine(
  line: string,
  totals: WorkerEventCounters,
  run: WorkerBatchRunSummary,
  onAiDiagnostic?: (diag: AiFailureDiagnostic) => void,
): boolean {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{") || trimmed.length > MAX_WORKER_LINE_BYTES) return false;
  let obj: Record<string, unknown>;
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    obj = parsed as Record<string, unknown>;
  } catch {
    return false;
  }

  const event = typeof obj.event === "string" ? obj.event : "";
  switch (event) {
    case "extraction.completed":
      totals.extractionSucceeded += 1;
      return true;
    case "extraction.fetch_failed":
    case "extraction.parse_failed":
    case "extraction.terminal_record_error":
      totals.extractionFailed += 1;
      return true;
    case "enrichment.completed":
      totals.aiSucceeded += 1;
      totals.lastAiSuccessDiagnostic = extractAllowlistedAiSuccessDiagnostic(obj);
      return true;
    case "enrichment.budget_denied":
      totals.aiQuotaExhausted += 1;
      return true;
    case "enrichment.provider_failed":
    case "enrichment.invalid_output": {
      totals.aiProviderFailed += 1;
      const diag = extractAllowlistedAiDiagnostic(event, obj);
      if (!totals.aiFailureCounts) totals.aiFailureCounts = {};
      totals.aiFailureCounts[diag.errorCode] = (totals.aiFailureCounts[diag.errorCode] ?? 0) + 1;
      totals.lastAiDiagnostic = diag;
      onAiDiagnostic?.(diag);
      return true;
    }
    case "enrichment.terminal_record_error":
      totals.aiProviderFailed += 1;
      return true;
    case "notification.email_accepted":
      totals.emailSent += 1;
      return true;
    case "notification.email_quota_deferred":
      totals.emailQuotaDeferred += 1;
      return true;
    case "notification.email_max_attempts_exhausted":
      totals.emailExhausted += 1;
      return true;
    case "notification.email_retryable_failure":
    case "notification.email_permanent_failure":
    case "notification.email_ambiguous":
    case "notification.email_ambiguous_halted":
      totals.emailFailed += 1;
      return true;
    case "worker.reminders_discovered":
      totals.remindersDiscoveredInApp += safeNonNegInt(obj.discoveredInApp);
      totals.remindersDiscoveredEmail += safeNonNegInt(obj.discoveredEmail);
      totals.remindersReopenedSuppressed += safeNonNegInt(obj.reopenedSuppressed);
      return true;
    case "worker.reminder_discovery_error":
    case "worker.reminder_discovery_skipped_budget":
      run.discoveryFailed = true;
      run.hasJobFailures = true;
      return true;
    case "worker.auto_enrichment_reconciled": {
      if (!isStrictNonNegInt(obj.failed) || typeof obj.aborted !== "boolean") {
        run.reconcileFailed = true;
        run.hasJobFailures = true;
        return true;
      }
      if (obj.failed > 0 || obj.aborted) {
        run.reconcileFailed = true;
        run.hasJobFailures = true;
      }
      return true;
    }
    case "worker.auto_enrichment_reconcile_error":
    case "worker.auto_enrichment_reconcile_skipped_budget":
      run.reconcileFailed = true;
      run.discoveryFailed = true;
      run.hasJobFailures = true;
      return true;
    case "worker.batch_complete": {
      if (run.cleanupComplete || run.batchStatus !== null || run.invalidSummaryReason !== null) {
        run.summaryValid = false;
        run.batchStatus = null;
        run.invalidSummaryReason = run.cleanupComplete
          ? "mixed_mode_summary"
          : "duplicate_or_invalid_batch_summary";
        return true;
      }
      const status = typeof obj.status === "string" ? obj.status : "";
      if (!ALLOWED_BATCH_STATUSES.has(status)) {
        run.summaryValid = false;
        run.batchStatus = null;
        run.invalidSummaryReason = "invalid_batch_status";
        return true;
      }
      const {
        claimed,
        succeeded,
        retried,
        deadLettered,
        timedOut,
        leaseLost,
        skippedStaleBeforeStart,
        abandonedOnBudget,
        abandonedOnShutdown,
        unresolvedNonCooperative,
        hasUnresolvedWork,
        drainIncomplete,
      } = obj;
      if (
        !isStrictNonNegInt(claimed) ||
        !isStrictNonNegInt(succeeded) ||
        !isStrictNonNegInt(retried) ||
        !isStrictNonNegInt(deadLettered) ||
        !isStrictNonNegInt(timedOut) ||
        !isStrictNonNegInt(leaseLost) ||
        !isStrictNonNegInt(skippedStaleBeforeStart) ||
        !isStrictNonNegInt(abandonedOnBudget) ||
        !isStrictNonNegInt(abandonedOnShutdown) ||
        !isStrictNonNegInt(unresolvedNonCooperative) ||
        (hasUnresolvedWork !== undefined && typeof hasUnresolvedWork !== "boolean") ||
        (drainIncomplete !== undefined && typeof drainIncomplete !== "boolean")
      ) {
        run.summaryValid = false;
        run.batchStatus = null;
        run.invalidSummaryReason = "malformed_batch_summary";
        return true;
      }

      const interrupted = abandonedOnBudget + abandonedOnShutdown + unresolvedNonCooperative;
      const accounted = succeeded + retried + deadLettered + leaseLost + interrupted;
      const isContradictory =
        accounted !== claimed ||
        timedOut > retried + deadLettered ||
        skippedStaleBeforeStart > leaseLost ||
        (unresolvedNonCooperative > 0 && hasUnresolvedWork === false) ||
        (status === "completed" &&
          (abandonedOnBudget > 0 ||
            abandonedOnShutdown > 0 ||
            unresolvedNonCooperative > 0 ||
            hasUnresolvedWork === true));

      if (isContradictory) {
        run.summaryValid = false;
        run.batchStatus = null;
        run.invalidSummaryReason = "contradictory_batch_summary";
        return true;
      }

      run.batchStatus = status;
      run.summaryValid = true;
      run.invalidSummaryReason = null;
      run.claimed = claimed;
      run.succeeded = succeeded;
      run.retried = retried;
      run.deadLettered = deadLettered;
      run.timedOut = timedOut;
      run.leaseLost = leaseLost;
      run.skippedStaleBeforeStart = skippedStaleBeforeStart;
      run.interrupted = interrupted;
      run.drainIncomplete = drainIncomplete === true;
      run.hasJobFailures =
        run.discoveryFailed ||
        run.reconcileFailed ||
        retried > 0 ||
        deadLettered > 0 ||
        timedOut > 0 ||
        leaseLost > 0 ||
        skippedStaleBeforeStart > 0 ||
        interrupted > 0 ||
        status !== "completed";

      totals.jobsClaimed += claimed;
      totals.jobsSucceeded += succeeded;
      totals.jobsRetried += retried;
      totals.jobsDeadLettered += deadLettered;
      totals.jobsTimedOut += timedOut;
      totals.jobsLeaseLost += leaseLost;
      totals.jobsSkippedStale += skippedStaleBeforeStart;
      totals.jobsInterrupted += interrupted;

      const rssMb = safePositiveMb(obj.rssMb);
      if (rssMb !== null) {
        run.workerRssMb = rssMb;
        totals.lastWorkerRssMb = rssMb;
        totals.peakWorkerRssMb =
          totals.peakWorkerRssMb === null ? rssMb : Math.max(totals.peakWorkerRssMb, rssMb);
      }
      return true;
    }
    case "worker.cleanup_complete": {
      if (run.batchStatus !== null || run.cleanupComplete || run.invalidSummaryReason !== null) {
        run.summaryValid = false;
        run.cleanupComplete = false;
        run.invalidSummaryReason =
          run.batchStatus !== null ? "mixed_mode_summary" : "duplicate_or_invalid_cleanup_summary";
        return true;
      }
      const { deleted, deletedAiUsageLedger, deletedEmailQuotas, deletedUnsubTokens } = obj;
      if (
        !isStrictNonNegInt(deleted) ||
        !isStrictNonNegInt(deletedAiUsageLedger) ||
        !isStrictNonNegInt(deletedEmailQuotas) ||
        !isStrictNonNegInt(deletedUnsubTokens)
      ) {
        run.summaryValid = false;
        run.cleanupComplete = false;
        run.invalidSummaryReason = "malformed_cleanup_summary";
        return true;
      }
      run.cleanupComplete = true;
      run.summaryValid = true;
      run.invalidSummaryReason = null;
      totals.cleanupDeletedJobs += deleted;
      const rssMb = safePositiveMb(obj.rssMb);
      if (rssMb !== null) {
        run.workerRssMb = rssMb;
        totals.lastWorkerRssMb = rssMb;
        totals.peakWorkerRssMb =
          totals.peakWorkerRssMb === null ? rssMb : Math.max(totals.peakWorkerRssMb, rssMb);
      }
      return true;
    }
    default:
      return false;
  }
}

function attachBoundedJsonLineConsumer(
  stream: NodeJS.ReadableStream | null,
  onLine: (line: string) => void,
  onDropped: () => void,
): void {
  if (!stream) return;
  let buffer = "";
  let lineCount = 0;
  let discardingLine = false;

  stream.on("data", (chunk: Buffer | string) => {
    const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
    let start = 0;
    for (let i = 0; i < text.length; i += 1) {
      if (text[i] === "\n") {
        const segment = text.slice(start, i);
        start = i + 1;
        if (discardingLine || lineCount >= MAX_WORKER_LINES_PER_RUN) {
          onDropped();
          buffer = "";
          discardingLine = false;
          continue;
        }
        const complete = buffer + segment;
        buffer = "";
        lineCount += 1;
        if (complete.length <= MAX_WORKER_LINE_BYTES) {
          onLine(complete);
        } else {
          onDropped();
        }
      }
    }
    const tail = text.slice(start);
    if (tail.length > 0 && !discardingLine) {
      if (buffer.length + tail.length > MAX_WORKER_LINE_BYTES) {
        buffer = "";
        discardingLine = true;
      } else {
        buffer += tail;
      }
    }
  });
  stream.once("end", () => {
    if (buffer.length > 0 && !discardingLine && lineCount < MAX_WORKER_LINES_PER_RUN) {
      onLine(buffer);
    }
    buffer = "";
  });
}

export interface WorkerDispatchOutcome {
  exitCode: number;
  durationMs: number;
  timedOut: boolean;
  batchSummary?: WorkerBatchRunSummary;
  /** Optional promise settling only after the OS child process has actually exited. */
  exitedPromise?: Promise<void>;
  /** True once the OS child process has exited; false while timed-out child may still be alive. */
  childExited?: boolean;
}

export interface WorkerSourceMetrics {
  runs: number;
  failures: number;
  degradedRuns: number;
  lastOutcome: WorkerDispatchOutcomeLabel | null;
  lastDurationMs: number | null;
}

export type WorkerDispatchOutcomeLabel =
  "completed" | "completed_with_failures" | "unverified_outcome" | "failed" | "timeout";

export type ImmediateDeferredReason = "follow_up_limit" | "failure_cooldown" | "scheduled_priority";

/** Default bounded window a scheduled caller reserves the next worker slot after hitting 409. */
export const DEFAULT_SCHEDULED_PRIORITY_HOLD_MS = 90_000;
/** Default Retry-After seconds returned on 409 overlap with priority reserved. */
export const DEFAULT_OVERLAP_RETRY_AFTER_SECONDS = 10;

export interface ImmediateDispatchMetrics extends WorkerSourceMetrics {
  wakeupRequests: number;
  coalescedWakeups: number;
  wakeupsDroppedDisabled: number;
  wakeupsDeferredBusy: number;
  wakeupsDeferredCooldown: number;
  wakeupsDeferredToSchedule: number;
  lastDeferredReason: ImmediateDeferredReason | null;
  followUpRuns: number;
  pendingWakeup: boolean;
  timerScheduled: boolean;
  followUpChainCount: number;
}

export interface ScheduledDispatchMetrics extends WorkerSourceMetrics {
  rejectedOverlap: number;
  rejectedCooldown: number;
  priorityReservations: number;
  priorityReservationsFulfilled: number;
  priorityReservationsExpired: number;
  priorityYieldedBatch: number;
  pendingPriorityMode: DispatchWorkerMode | null;
}

export interface CleanupDispatchMetrics {
  totalRuns: number;
  totalSucceeded: number;
  totalFailed: number;
  lastRunAt: string | null;
  lastOutcome: WorkerDispatchOutcomeLabel | null;
  lastDurationMs: number | null;
}

export interface WorkerDispatchStats {
  running: boolean;
  terminating: boolean;
  totalRuns: number;
  totalFailures: number;
  totalDegradedRuns: number;
  totalRejectedOverlap: number;
  totalRejectedCooldown: number;
  infrastructureFailures: number;
  applicationFailures: number;
  interruptedRuns: number;
  totalDurationMs: number;
  avgDurationMs: number | null;
  maxDurationMs: number | null;
  lastSource: DispatchSource | null;
  lastMode: DispatchWorkerMode | null;
  lastOutcome: WorkerDispatchOutcomeLabel | null;
  lastStartedAt: string | null;
  lastCompletedAt: string | null;
  lastDurationMs: number | null;
  bySource: {
    scheduled: ScheduledDispatchMetrics;
    immediate: ImmediateDispatchMetrics;
  };
  cleanup: CleanupDispatchMetrics;
  workerEvents: WorkerEventCounters;
}

export interface WorkerDispatchController {
  getStats: () => WorkerDispatchStats;
  requestImmediateWakeup: (reason: ImmediateWakeupReason) => ImmediateWakeupResult;
}

export interface RegisterWorkerDispatchOptions {
  config: ApiConfig;
  metrics: ApiMetricsCollector;
  databasePool?: Pool;
  workerPool?: Pool;
  sourceEnv?: NodeJS.ProcessEnv;
  workerEntryPath?: string;
  runWorkerFn?: (params: {
    mode: DispatchWorkerMode;
    timeoutMs: number;
    maxOldSpaceMb: number;
    signal: AbortSignal;
    onEventLine?: (line: string) => void;
  }) => Promise<WorkerDispatchOutcome>;
  inspectQueueFn?: () => Promise<QueueInspectionStats>;
  nowMs?: () => number;
  scheduledPriorityHoldMs?: number;
}

function emptyRunSummary(): WorkerBatchRunSummary {
  return {
    batchStatus: null,
    cleanupComplete: false,
    summaryValid: false,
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
    workerRssMb: null,
    hasJobFailures: false,
    drainIncomplete: false,
  };
}

function defaultRunWorkerChild(params: {
  workerEntryPath: string;
  sourceEnv: NodeJS.ProcessEnv;
  mode: DispatchWorkerMode;
  timeoutMs: number;
  maxOldSpaceMb: number;
  signal: AbortSignal;
  eventTotals: WorkerEventCounters;
  onAiDiagnostic?: (diag: AiFailureDiagnostic) => void;
}): Promise<WorkerDispatchOutcome> {
  const startedAt = Date.now();
  const env = buildSanitizedWorkerDispatchEnv(params.sourceEnv, params.mode, params.timeoutMs);
  const hierarchy = computeWorkerTimingHierarchy(
    params.timeoutMs,
    params.sourceEnv.WORKER_HANDLER_TIMEOUT_MS
      ? Number(params.sourceEnv.WORKER_HANDLER_TIMEOUT_MS)
      : undefined,
  );
  const sigtermGraceMs = hierarchy.sigtermEscalationMs;
  const streamDrainGraceMs = hierarchy.streamDrainGraceMs;
  const args = [
    `--max-old-space-size=${params.maxOldSpaceMb}`,
    params.workerEntryPath,
    `--mode=${params.mode}`,
  ];
  const runSummary = emptyRunSummary();

  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let terminating = false;
    let childExited = false;
    let streamsClosed = false;
    let proc: ChildProcess;
    let killTimer: NodeJS.Timeout | undefined;
    let fallbackTimer: NodeJS.Timeout | undefined;
    let streamDrainTimer: NodeJS.Timeout | undefined;
    let resolveExited!: () => void;
    const exitedPromise = new Promise<void>((r) => {
      resolveExited = r;
    });

    try {
      proc = spawn(process.execPath, args, {
        cwd: process.cwd(),
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      childExited = true;
      resolveExited();
      resolve({
        exitCode: 1,
        durationMs: Date.now() - startedAt,
        timedOut: false,
        batchSummary: runSummary,
        exitedPromise,
        childExited: true,
      });
      return;
    }

    const terminateProc = () => {
      if (terminating) return;
      terminating = true;
      if (proc.exitCode !== null || proc.signalCode !== null) return;
      try {
        proc.kill("SIGTERM");
      } catch {
        // Already exited.
      }
      killTimer = setTimeout(() => {
        if (proc.exitCode === null && proc.signalCode === null) {
          try {
            proc.kill("SIGKILL");
          } catch {
            // Already exited.
          }
        }
      }, sigtermGraceMs);
      killTimer.unref();
    };

    const onAbort = () => {
      timedOut = true;
      terminateProc();
      fallbackTimer = setTimeout(() => finish(124), sigtermGraceMs + streamDrainGraceMs);
      fallbackTimer.unref();
    };
    params.signal.addEventListener("abort", onAbort, { once: true });

    const deadlineTimer = setTimeout(() => {
      timedOut = true;
      terminateProc();
      fallbackTimer = setTimeout(() => finish(124), sigtermGraceMs + streamDrainGraceMs);
      fallbackTimer.unref();
    }, params.timeoutMs);
    deadlineTimer.unref();

    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      if (killTimer) clearTimeout(killTimer);
      if (fallbackTimer) clearTimeout(fallbackTimer);
      if (streamDrainTimer) clearTimeout(streamDrainTimer);
      params.signal.removeEventListener("abort", onAbort);
      resolve({
        exitCode: timedOut ? 124 : code,
        durationMs: Date.now() - startedAt,
        timedOut,
        batchSummary: runSummary,
        exitedPromise,
        childExited,
      });
    };

    let aiDiagLogged = 0;
    const handleLine = (line: string) => {
      ingestAllowlistedWorkerLogLine(line, params.eventTotals, runSummary, (diag) => {
        if (aiDiagLogged < MAX_AI_DIAGNOSTIC_LOGS_PER_RUN) {
          aiDiagLogged += 1;
          params.onAiDiagnostic?.(diag);
        }
      });
    };
    const handleDropped = () => {
      params.eventTotals.droppedLogLines += 1;
    };
    attachBoundedJsonLineConsumer(proc.stdout, handleLine, handleDropped);
    attachBoundedJsonLineConsumer(proc.stderr, handleLine, handleDropped);

    let recordedExitCode = 1;
    proc.once("error", () => {
      childExited = true;
      resolveExited();
      finish(1);
    });
    // Separate OS exit from stream close so late-arriving completion summaries flush first.
    proc.once("exit", (code) => {
      recordedExitCode = code ?? 1;
      childExited = true;
      resolveExited();
      if (streamsClosed) {
        finish(recordedExitCode);
        return;
      }
      streamDrainTimer = setTimeout(() => finish(recordedExitCode), streamDrainGraceMs);
      streamDrainTimer.unref();
    });
    proc.once("close", (code) => {
      streamsClosed = true;
      if (!childExited) {
        childExited = true;
        resolveExited();
      }
      finish(code ?? recordedExitCode);
    });
  });
}

function sendUnauthorized(request: FastifyRequest, reply: FastifyReply) {
  reply.header("cache-control", "no-store");
  reply.header("www-authenticate", 'Bearer realm="savedue-internal"');
  return reply.status(401).send({
    error: { code: "UNAUTHORIZED", message: "Authentication required" },
    requestId: request.id,
  });
}

function sendNotFound(request: FastifyRequest, reply: FastifyReply) {
  reply.header("cache-control", "no-store");
  return reply.status(404).send({
    error: { code: "NOT_FOUND", message: "Route not found" },
    requestId: request.id,
  });
}

/**
 * Registers authenticated, bounded, overlap-protected scheduled worker dispatch
 * (`POST /internal/worker/dispatch`) and aggregate-only operational metrics
 * (`GET /internal/ops/metrics`).
 */
export function registerWorkerDispatchRoutes(
  app: FastifyInstance,
  options: RegisterWorkerDispatchOptions,
): WorkerDispatchController {
  const { config, metrics } = options;
  const nowMs = options.nowMs ?? (() => Date.now());
  const sourceEnv = options.sourceEnv ?? process.env;
  const workerEntryPath = options.workerEntryPath ?? resolveDefaultWorkerEntryPath();

  const eventTotals = emptyEventCounters();
  const scheduledPriorityHoldMs = Math.max(
    100,
    Math.min(
      120_000,
      Math.floor(options.scheduledPriorityHoldMs ?? DEFAULT_SCHEDULED_PRIORITY_HOLD_MS),
    ),
  );
  const scheduledMetrics: ScheduledDispatchMetrics = {
    runs: 0,
    failures: 0,
    degradedRuns: 0,
    rejectedOverlap: 0,
    rejectedCooldown: 0,
    priorityReservations: 0,
    priorityReservationsFulfilled: 0,
    priorityReservationsExpired: 0,
    priorityYieldedBatch: 0,
    pendingPriorityMode: null,
    lastOutcome: null,
    lastDurationMs: null,
  };
  const immediateMetrics: ImmediateDispatchMetrics = {
    wakeupRequests: 0,
    coalescedWakeups: 0,
    wakeupsDroppedDisabled: 0,
    wakeupsDeferredBusy: 0,
    wakeupsDeferredCooldown: 0,
    wakeupsDeferredToSchedule: 0,
    lastDeferredReason: null,
    followUpRuns: 0,
    pendingWakeup: false,
    timerScheduled: false,
    followUpChainCount: 0,
    runs: 0,
    failures: 0,
    degradedRuns: 0,
    lastOutcome: null,
    lastDurationMs: null,
  };
  const cleanupMetrics: CleanupDispatchMetrics = {
    totalRuns: 0,
    totalSucceeded: 0,
    totalFailed: 0,
    lastRunAt: null,
    lastOutcome: null,
    lastDurationMs: null,
  };
  const stats: WorkerDispatchStats = {
    running: false,
    terminating: false,
    totalRuns: 0,
    totalFailures: 0,
    totalDegradedRuns: 0,
    totalRejectedOverlap: 0,
    totalRejectedCooldown: 0,
    infrastructureFailures: 0,
    applicationFailures: 0,
    interruptedRuns: 0,
    totalDurationMs: 0,
    avgDurationMs: null,
    maxDurationMs: null,
    lastSource: null,
    lastMode: null,
    lastOutcome: null,
    lastStartedAt: null,
    lastCompletedAt: null,
    lastDurationMs: null,
    bySource: {
      scheduled: scheduledMetrics,
      immediate: immediateMetrics,
    },
    cleanup: cleanupMetrics,
    workerEvents: eventTotals,
  };

  let activeAbort: AbortController | null = null;
  let lastScheduledAcceptedAtMs = 0;
  let lastImmediateAcceptedAtMs = 0;
  let lastImmediateFailedAtMs = 0;
  let pendingImmediateWakeup = false;
  let immediateTimer: NodeJS.Timeout | null = null;
  let immediateFollowUpCount = 0;
  let pendingScheduledMode: DispatchWorkerMode | null = null;
  let scheduledReservationExpiresAtMs = 0;
  let scheduledReservationTimer: NodeJS.Timeout | null = null;
  let closed = false;

  const isScheduledPriorityActive = (): boolean => {
    if (pendingScheduledMode === null) return false;
    if (nowMs() >= scheduledReservationExpiresAtMs) {
      return false;
    }
    return true;
  };

  const snapshotStats = (): WorkerDispatchStats => ({
    ...stats,
    bySource: {
      scheduled: {
        ...scheduledMetrics,
        pendingPriorityMode: isScheduledPriorityActive() ? pendingScheduledMode : null,
      },
      immediate: {
        ...immediateMetrics,
        pendingWakeup: pendingImmediateWakeup,
        timerScheduled: immediateTimer !== null,
        followUpChainCount: immediateFollowUpCount,
      },
    },
    cleanup: { ...cleanupMetrics },
    workerEvents: {
      ...eventTotals,
      ...(eventTotals.aiFailureCounts
        ? { aiFailureCounts: { ...eventTotals.aiFailureCounts } }
        : {}),
      ...(eventTotals.lastAiDiagnostic
        ? { lastAiDiagnostic: { ...eventTotals.lastAiDiagnostic } }
        : {}),
      ...(eventTotals.lastAiSuccessDiagnostic
        ? { lastAiSuccessDiagnostic: { ...eventTotals.lastAiSuccessDiagnostic } }
        : {}),
    },
  });

  const recordRunDuration = (durationMs: number | undefined): void => {
    if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0) return;
    stats.totalDurationMs += durationMs;
    stats.avgDurationMs =
      stats.totalRuns > 0 ? Number((stats.totalDurationMs / stats.totalRuns).toFixed(2)) : null;
    stats.maxDurationMs =
      stats.maxDurationMs === null ? durationMs : Math.max(stats.maxDurationMs, durationMs);
  };

  const clearImmediateTimer = (): void => {
    if (immediateTimer !== null) {
      clearTimeout(immediateTimer);
      immediateTimer = null;
    }
    immediateMetrics.timerScheduled = false;
  };

  const clearScheduledReservationTimer = (): void => {
    if (scheduledReservationTimer !== null) {
      clearTimeout(scheduledReservationTimer);
      scheduledReservationTimer = null;
    }
  };

  const clearScheduledPriority = (fulfilled: boolean): void => {
    clearScheduledReservationTimer();
    if (pendingScheduledMode !== null && fulfilled) {
      scheduledMetrics.priorityReservationsFulfilled += 1;
    }
    pendingScheduledMode = null;
    scheduledReservationExpiresAtMs = 0;
    scheduledMetrics.pendingPriorityMode = null;
  };

  const reserveScheduledPriority = (mode: DispatchWorkerMode): void => {
    // Cleanup strictly outranks batch if both contend for the reserved slot.
    const nextMode: DispatchWorkerMode =
      pendingScheduledMode === "cleanup" || mode === "cleanup" ? "cleanup" : "batch";
    const wasActive = pendingScheduledMode !== null;
    pendingScheduledMode = nextMode;
    scheduledMetrics.pendingPriorityMode = nextMode;
    scheduledReservationExpiresAtMs = nowMs() + scheduledPriorityHoldMs;
    if (!wasActive) {
      scheduledMetrics.priorityReservations += 1;
    }
    // Pause any pending immediate timer so follow-ups cannot cut ahead of maintenance.
    if (immediateTimer !== null) {
      clearImmediateTimer();
      pendingImmediateWakeup = true;
      immediateMetrics.pendingWakeup = true;
      immediateMetrics.lastDeferredReason = "scheduled_priority";
    }
    clearScheduledReservationTimer();
    scheduledReservationTimer = setTimeout(() => {
      scheduledReservationTimer = null;
      if (closed || pendingScheduledMode === null) return;
      const expiredMode = pendingScheduledMode;
      pendingScheduledMode = null;
      scheduledReservationExpiresAtMs = 0;
      scheduledMetrics.pendingPriorityMode = null;
      scheduledMetrics.priorityReservationsExpired += 1;
      app.log.warn(
        {
          event: "worker_dispatch.scheduled_priority_expired",
          mode: expiredMode,
          holdMs: scheduledPriorityHoldMs,
        },
        "Scheduled worker priority reservation expired without caller retry",
      );
      if (!stats.running && !stats.terminating && pendingImmediateWakeup) {
        pendingImmediateWakeup = false;
        immediateMetrics.pendingWakeup = false;
        scheduleImmediateTimer("follow_up", false);
      }
    }, scheduledPriorityHoldMs);
    scheduledReservationTimer.unref();
    app.log.info(
      {
        event: "worker_dispatch.scheduled_priority_reserved",
        mode: nextMode,
        holdMs: scheduledPriorityHoldMs,
      },
      "Reserved next worker slot for scheduled maintenance",
    );
  };

  const computeImmediateDelayMs = (isFollowUp: boolean): number => {
    const now = nowMs();
    const coalesceMs = Math.max(0, config.WORKER_IMMEDIATE_COALESCE_MS);
    const minIntervalMs = isFollowUp
      ? Math.min(Math.max(0, config.WORKER_IMMEDIATE_MIN_INTERVAL_MS), 2_000)
      : Math.max(0, config.WORKER_IMMEDIATE_MIN_INTERVAL_MS);
    const failureCooldownMs = Math.max(0, config.WORKER_IMMEDIATE_FAILURE_COOLDOWN_MS);

    let delay = coalesceMs;
    if (lastImmediateAcceptedAtMs > 0 && minIntervalMs > 0) {
      const remainingMin = minIntervalMs - (now - lastImmediateAcceptedAtMs);
      if (remainingMin > delay) delay = remainingMin;
    }
    if (lastImmediateFailedAtMs > 0 && failureCooldownMs > 0) {
      const remainingFailure = failureCooldownMs - (now - lastImmediateFailedAtMs);
      if (remainingFailure > delay) delay = remainingFailure;
    }
    return Math.max(0, Math.ceil(delay));
  };

  const scheduleImmediateTimer = (reason: ImmediateWakeupReason, isFollowUp: boolean): void => {
    if (closed || !config.WORKER_DISPATCH_ENABLED || !config.IMMEDIATE_WORKER_DISPATCH_ENABLED) {
      return;
    }
    if (isScheduledPriorityActive()) {
      // Hold wake-up safely until scheduled maintenance finishes or reservation expires.
      pendingImmediateWakeup = true;
      immediateMetrics.pendingWakeup = true;
      immediateMetrics.lastDeferredReason = "scheduled_priority";
      return;
    }
    if (immediateTimer !== null) {
      return;
    }
    const delayMs = computeImmediateDelayMs(isFollowUp);
    if (delayMs > config.WORKER_IMMEDIATE_COALESCE_MS) {
      immediateMetrics.wakeupsDeferredCooldown += 1;
    }
    immediateMetrics.timerScheduled = true;
    immediateTimer = setTimeout(() => {
      immediateTimer = null;
      immediateMetrics.timerScheduled = false;
      void runImmediateBatch(reason, isFollowUp);
    }, delayMs);
    immediateTimer.unref();
  };

  const maybeScheduleAfterRelease = (
    source: DispatchSource,
    mode: DispatchWorkerMode,
    runLabel: WorkerDispatchOutcomeLabel,
    summary: WorkerBatchRunSummary,
  ): void => {
    if (closed || !config.WORKER_DISPATCH_ENABLED || !config.IMMEDIATE_WORKER_DISPATCH_ENABLED) {
      pendingImmediateWakeup = false;
      immediateMetrics.pendingWakeup = false;
      return;
    }
    const isFailedOrDegradedZero =
      runLabel === "failed" ||
      runLabel === "timeout" ||
      runLabel === "unverified_outcome" ||
      (runLabel === "completed_with_failures" && summary.succeeded === 0);

    if (source === "immediate" && isFailedOrDegradedZero) {
      lastImmediateFailedAtMs = nowMs();
      // Never loop immediately on failing/degraded runs; leave retries to PostgreSQL backoff
      // or the Cloudflare recovery schedule — explicitly record deferral when work was waiting.
      if (pendingImmediateWakeup) {
        immediateMetrics.wakeupsDeferredToSchedule += 1;
        immediateMetrics.lastDeferredReason = "failure_cooldown";
        app.log.warn(
          {
            event: "worker_dispatch.immediate_deferred_failure_cooldown",
            runOutcome: runLabel,
            cooldownMs: config.WORKER_IMMEDIATE_FAILURE_COOLDOWN_MS,
          },
          "Deferred pending immediate wake-up after failed run; durable queue remains recoverable",
        );
      }
      pendingImmediateWakeup = false;
      immediateMetrics.pendingWakeup = false;
      immediateFollowUpCount = 0;
      immediateMetrics.followUpChainCount = 0;
      return;
    }

    // Scheduled maintenance priority: keep pending immediate wake-up intact while waiting
    // for the reserved scheduled retry to claim the newly released slot.
    if (isScheduledPriorityActive()) {
      if (summary.drainIncomplete) {
        pendingImmediateWakeup = true;
      }
      if (pendingImmediateWakeup) {
        immediateMetrics.pendingWakeup = true;
        immediateMetrics.lastDeferredReason = "scheduled_priority";
      }
      immediateFollowUpCount = 0;
      immediateMetrics.followUpChainCount = 0;
      app.log.info(
        {
          event: "worker_dispatch.immediate_yielded_to_scheduled",
          reservedMode: pendingScheduledMode,
          hasPendingImmediate: pendingImmediateWakeup,
        },
        "Yielded released worker slot to pending scheduled maintenance",
      );
      return;
    }

    const maxFollowUps = config.WORKER_IMMEDIATE_MAX_FOLLOW_UPS;
    if (pendingImmediateWakeup) {
      pendingImmediateWakeup = false;
      immediateMetrics.pendingWakeup = false;
      if (source === "immediate") {
        if (immediateFollowUpCount >= maxFollowUps) {
          // Deliberately cap chained immediate execution to preserve fairness and leave
          // durable queued jobs for scheduled recovery or the next fresh save.
          immediateMetrics.wakeupsDeferredToSchedule += 1;
          immediateMetrics.lastDeferredReason = "follow_up_limit";
          immediateFollowUpCount = 0;
          immediateMetrics.followUpChainCount = 0;
          app.log.warn(
            {
              event: "worker_dispatch.immediate_deferred_followup_limit",
              followUpLimit: maxFollowUps,
            },
            "Reached immediate follow-up limit; deferred remaining work to scheduled recovery",
          );
          return;
        }
        immediateFollowUpCount += 1;
        immediateMetrics.followUpRuns += 1;
        immediateMetrics.followUpChainCount = immediateFollowUpCount;
        scheduleImmediateTimer("follow_up", true);
      } else {
        immediateFollowUpCount = 0;
        immediateMetrics.followUpChainCount = 0;
        scheduleImmediateTimer("follow_up", false);
      }
      return;
    }

    if (
      source === "immediate" &&
      mode === "batch" &&
      runLabel === "completed" &&
      summary.drainIncomplete &&
      immediateFollowUpCount < maxFollowUps
    ) {
      immediateFollowUpCount += 1;
      immediateMetrics.followUpRuns += 1;
      immediateMetrics.followUpChainCount = immediateFollowUpCount;
      scheduleImmediateTimer("follow_up", true);
      return;
    }

    if (source === "immediate") {
      if (mode === "batch" && runLabel === "completed" && summary.drainIncomplete) {
        immediateMetrics.wakeupsDeferredToSchedule += 1;
        immediateMetrics.lastDeferredReason = "follow_up_limit";
        app.log.warn(
          {
            event: "worker_dispatch.immediate_deferred_followup_limit",
            followUpLimit: maxFollowUps,
          },
          "Reached immediate follow-up limit with incomplete drain; deferred to scheduled recovery",
        );
      }
      immediateFollowUpCount = 0;
      immediateMetrics.followUpChainCount = 0;
    }
  };

  const executeWorkerRun = async (params: {
    source: DispatchSource;
    mode: DispatchWorkerMode;
    reason?: ImmediateWakeupReason;
    log: FastifyInstance["log"] | FastifyRequest["log"];
    requestId?: string;
  }): Promise<{
    outcome: WorkerDispatchOutcome;
    summary: WorkerBatchRunSummary;
    label: WorkerDispatchOutcomeLabel;
    unverifiedReason: string | null;
    holdUntilChildExits: Promise<void> | undefined;
  }> => {
    const { source, mode, log } = params;
    const now = nowMs();
    if (source === "scheduled") {
      lastScheduledAcceptedAtMs = now;
      scheduledMetrics.runs += 1;
    } else {
      lastImmediateAcceptedAtMs = now;
      immediateMetrics.runs += 1;
    }
    stats.running = true;
    stats.terminating = false;
    stats.totalRuns += 1;
    stats.lastSource = source;
    stats.lastMode = mode;
    stats.lastStartedAt = new Date(now).toISOString();
    if (mode === "cleanup") {
      cleanupMetrics.totalRuns += 1;
      cleanupMetrics.lastRunAt = stats.lastStartedAt;
    }

    const controller = new AbortController();
    activeAbort = controller;

    let holdUntilChildExits: Promise<void> | undefined;
    let finalLabel: WorkerDispatchOutcomeLabel = "failed";
    let finalSummary = emptyRunSummary();

    try {
      const customRunSummary = emptyRunSummary();
      const outcome = options.runWorkerFn
        ? await options.runWorkerFn({
            mode,
            timeoutMs: config.WORKER_DISPATCH_TIMEOUT_MS,
            maxOldSpaceMb: config.WORKER_MAX_OLD_SPACE_MB,
            signal: controller.signal,
            onEventLine: (line) => {
              ingestAllowlistedWorkerLogLine(line, eventTotals, customRunSummary);
            },
          })
        : await defaultRunWorkerChild({
            workerEntryPath,
            sourceEnv,
            mode,
            timeoutMs: config.WORKER_DISPATCH_TIMEOUT_MS,
            maxOldSpaceMb: config.WORKER_MAX_OLD_SPACE_MB,
            signal: controller.signal,
            eventTotals,
            onAiDiagnostic: (diag) => {
              const { event: sourceEvent, ...diagFields } = diag;
              app.log.warn(
                {
                  ...(params.requestId ? { requestId: params.requestId } : {}),
                  event: "worker_dispatch.ai_diagnostic",
                  sourceEvent,
                  ...diagFields,
                },
                "Sanitised AI enrichment failure diagnostic",
              );
            },
          });

      holdUntilChildExits = outcome.childExited === false ? outcome.exitedPromise : undefined;
      finalSummary = outcome.batchSummary ?? customRunSummary;
      stats.lastCompletedAt = new Date(nowMs()).toISOString();
      stats.lastDurationMs = outcome.durationMs;
      recordRunDuration(outcome.durationMs);

      const srcMetrics = source === "scheduled" ? scheduledMetrics : immediateMetrics;
      srcMetrics.lastDurationMs = outcome.durationMs;

      if (finalSummary.interrupted > 0) {
        stats.interruptedRuns += 1;
      }

      if (outcome.timedOut) {
        finalLabel = "timeout";
        stats.totalFailures += 1;
        stats.infrastructureFailures += 1;
        stats.interruptedRuns += finalSummary.interrupted > 0 ? 0 : 1;
        srcMetrics.failures += 1;
        stats.lastOutcome = finalLabel;
        srcMetrics.lastOutcome = finalLabel;
        stats.terminating = Boolean(holdUntilChildExits);
        if (mode === "cleanup") {
          cleanupMetrics.totalFailed += 1;
          cleanupMetrics.lastOutcome = finalLabel;
          cleanupMetrics.lastDurationMs = outcome.durationMs;
        }
        log.warn(
          { event: "worker_dispatch.timeout", source, mode, durationMs: outcome.durationMs },
          "Worker batch timed out",
        );
        return {
          outcome,
          summary: finalSummary,
          label: finalLabel,
          unverifiedReason: null,
          holdUntilChildExits,
        };
      }

      if (outcome.exitCode !== 0) {
        finalLabel = "failed";
        stats.totalFailures += 1;
        stats.infrastructureFailures += 1;
        srcMetrics.failures += 1;
        stats.lastOutcome = finalLabel;
        srcMetrics.lastOutcome = finalLabel;
        if (mode === "cleanup") {
          cleanupMetrics.totalFailed += 1;
          cleanupMetrics.lastOutcome = finalLabel;
          cleanupMetrics.lastDurationMs = outcome.durationMs;
        }
        log.warn(
          {
            event: "worker_dispatch.failed",
            source,
            mode,
            exitCode: outcome.exitCode,
            durationMs: outcome.durationMs,
          },
          "Worker batch exited non-zero",
        );
        return {
          outcome,
          summary: finalSummary,
          label: finalLabel,
          unverifiedReason: null,
          holdUntilChildExits,
        };
      }

      const hasRequiredSummary =
        mode === "batch"
          ? finalSummary.summaryValid &&
            finalSummary.batchStatus !== null &&
            !finalSummary.cleanupComplete
          : finalSummary.summaryValid &&
            finalSummary.cleanupComplete &&
            finalSummary.batchStatus === null;
      if (!hasRequiredSummary) {
        finalLabel = "unverified_outcome";
        stats.totalFailures += 1;
        stats.applicationFailures += 1;
        srcMetrics.failures += 1;
        stats.lastOutcome = finalLabel;
        srcMetrics.lastOutcome = finalLabel;
        if (mode === "cleanup") {
          cleanupMetrics.totalFailed += 1;
          cleanupMetrics.lastOutcome = finalLabel;
          cleanupMetrics.lastDurationMs = outcome.durationMs;
        }
        const reason = finalSummary.invalidSummaryReason ?? "missing_summary";
        log.warn(
          {
            event: "worker_dispatch.unverified_outcome",
            source,
            mode,
            durationMs: outcome.durationMs,
            reason,
          },
          "Worker exited 0 without valid required completion summary",
        );
        return {
          outcome,
          summary: finalSummary,
          label: finalLabel,
          unverifiedReason: reason,
          holdUntilChildExits,
        };
      }

      if (finalSummary.hasJobFailures) {
        finalLabel = "completed_with_failures";
        stats.totalDegradedRuns += 1;
        stats.applicationFailures += 1;
        srcMetrics.degradedRuns += 1;
      } else {
        finalLabel = "completed";
      }
      stats.lastOutcome = finalLabel;
      srcMetrics.lastOutcome = finalLabel;
      if (mode === "cleanup") {
        cleanupMetrics.totalSucceeded += 1;
        cleanupMetrics.lastOutcome = finalLabel;
        cleanupMetrics.lastDurationMs = outcome.durationMs;
      }
      if (finalLabel === "completed") {
        lastImmediateFailedAtMs = 0;
      }

      log.info(
        {
          event:
            source === "immediate"
              ? "worker_dispatch.immediate_completed"
              : "worker_dispatch.completed",
          source,
          mode,
          ...(params.reason ? { reason: params.reason } : {}),
          durationMs: outcome.durationMs,
          batchStatus: finalSummary.batchStatus,
          claimed: finalSummary.claimed,
          succeeded: finalSummary.succeeded,
          retried: finalSummary.retried,
          deadLettered: finalSummary.deadLettered,
          timedOut: finalSummary.timedOut,
          leaseLost: finalSummary.leaseLost,
          skippedStaleBeforeStart: finalSummary.skippedStaleBeforeStart,
          interrupted: finalSummary.interrupted,
          drainIncomplete: finalSummary.drainIncomplete,
          reconcileFailed: finalSummary.reconcileFailed,
        },
        source === "immediate"
          ? "Immediate worker batch completed"
          : "Scheduled worker batch completed",
      );
      return {
        outcome,
        summary: finalSummary,
        label: finalLabel,
        unverifiedReason: null,
        holdUntilChildExits,
      };
    } catch (err) {
      finalLabel = "failed";
      stats.totalFailures += 1;
      stats.infrastructureFailures += 1;
      const srcMetrics = source === "scheduled" ? scheduledMetrics : immediateMetrics;
      srcMetrics.failures += 1;
      stats.lastOutcome = finalLabel;
      srcMetrics.lastOutcome = finalLabel;
      stats.lastCompletedAt = new Date(nowMs()).toISOString();
      if (mode === "cleanup") {
        cleanupMetrics.totalFailed += 1;
        cleanupMetrics.lastOutcome = finalLabel;
      }
      log.error(
        { event: "worker_dispatch.error", source, mode, ...toSafeErrorMeta(err) },
        "Worker dispatch failed unexpectedly",
      );
      throw err;
    } finally {
      const releaseSlot = () => {
        stats.running = false;
        stats.terminating = false;
        if (activeAbort === controller) activeAbort = null;
        maybeScheduleAfterRelease(source, mode, finalLabel, finalSummary);
      };
      if (holdUntilChildExits) {
        // Never permit another worker spawn until the OS child process actually exits.
        void holdUntilChildExits.finally(releaseSlot);
      } else {
        releaseSlot();
      }
    }
  };

  const runImmediateBatch = async (
    reason: ImmediateWakeupReason,
    _isFollowUp: boolean,
  ): Promise<void> => {
    if (closed || !config.WORKER_DISPATCH_ENABLED || !config.IMMEDIATE_WORKER_DISPATCH_ENABLED) {
      return;
    }
    if (stats.running || stats.terminating) {
      pendingImmediateWakeup = true;
      immediateMetrics.pendingWakeup = true;
      immediateMetrics.wakeupsDeferredBusy += 1;
      immediateMetrics.coalescedWakeups += 1;
      return;
    }
    if (isScheduledPriorityActive()) {
      pendingImmediateWakeup = true;
      immediateMetrics.pendingWakeup = true;
      immediateMetrics.lastDeferredReason = "scheduled_priority";
      return;
    }
    try {
      await executeWorkerRun({
        source: "immediate",
        mode: "batch",
        reason,
        log: app.log,
      });
    } catch {
      // Best-effort: database queue remains durable source of truth for scheduled recovery.
    }
  };

  const requestImmediateWakeup = (reason: ImmediateWakeupReason): ImmediateWakeupResult => {
    if (closed) {
      immediateMetrics.wakeupsDroppedDisabled += 1;
      return { accepted: false, reason: "closed" };
    }
    if (!config.WORKER_DISPATCH_ENABLED || !config.IMMEDIATE_WORKER_DISPATCH_ENABLED) {
      immediateMetrics.wakeupsDroppedDisabled += 1;
      return { accepted: false, reason: "disabled" };
    }
    immediateMetrics.wakeupRequests += 1;
    if (stats.running || stats.terminating) {
      pendingImmediateWakeup = true;
      immediateMetrics.pendingWakeup = true;
      immediateMetrics.wakeupsDeferredBusy += 1;
      immediateMetrics.coalescedWakeups += 1;
      return { accepted: true, status: "queued_behind_active" };
    }
    if (isScheduledPriorityActive()) {
      pendingImmediateWakeup = true;
      immediateMetrics.pendingWakeup = true;
      immediateMetrics.wakeupsDeferredBusy += 1;
      immediateMetrics.lastDeferredReason = "scheduled_priority";
      return { accepted: true, status: "queued_behind_active" };
    }
    if (immediateTimer !== null) {
      immediateMetrics.coalescedWakeups += 1;
      return { accepted: true, status: "coalesced" };
    }
    scheduleImmediateTimer(reason, false);
    return { accepted: true, status: "scheduled" };
  };

  app.addHook("onClose", async () => {
    closed = true;
    pendingImmediateWakeup = false;
    immediateMetrics.pendingWakeup = false;
    clearImmediateTimer();
    clearScheduledPriority(false);
    if (activeAbort && !activeAbort.signal.aborted) {
      activeAbort.abort();
    }
  });

  app.post("/internal/worker/dispatch", { schema: { hide: true } }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    if (!config.WORKER_DISPATCH_ENABLED) {
      return sendNotFound(request, reply);
    }
    if (!verifyBearerSecret(request.headers.authorization, config.WORKER_DISPATCH_SECRET)) {
      request.log.warn({ event: "worker_dispatch.unauthorized" }, "Rejected worker dispatch call");
      return sendUnauthorized(request, reply);
    }

    const parsedBody = dispatchBodySchema.safeParse(request.body ?? {});
    if (!parsedBody.success) {
      return reply.status(400).send({
        error: { code: "INVALID_INPUT", message: "Invalid worker dispatch payload" },
        requestId: request.id,
      });
    }

    const mode = parsedBody.data.mode;
    if (stats.running || stats.terminating) {
      stats.totalRejectedOverlap += 1;
      scheduledMetrics.rejectedOverlap += 1;
      reserveScheduledPriority(mode);
      reply.header("retry-after", String(DEFAULT_OVERLAP_RETRY_AFTER_SECONDS));
      return reply.status(409).send({
        status: stats.terminating ? "terminating" : "already_running",
        mode,
        priorityReserved: true,
        retryAfterSeconds: DEFAULT_OVERLAP_RETRY_AFTER_SECONDS,
        requestId: request.id,
      });
    }

    const now = nowMs();
    const minIntervalMs = config.WORKER_DISPATCH_MIN_INTERVAL_MS;
    if (
      lastScheduledAcceptedAtMs > 0 &&
      minIntervalMs > 0 &&
      now - lastScheduledAcceptedAtMs < minIntervalMs
    ) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((minIntervalMs - (now - lastScheduledAcceptedAtMs)) / 1000),
      );
      stats.totalRejectedCooldown += 1;
      scheduledMetrics.rejectedCooldown += 1;
      reply.header("retry-after", String(retryAfterSeconds));
      return reply.status(429).send({
        status: "cooldown",
        retryAfterSeconds,
        requestId: request.id,
      });
    }

    // Enforce mode-aware scheduled priority: a lower-priority scheduled batch
    // MUST NOT consume an active cleanup reservation even when the slot is free.
    if (isScheduledPriorityActive() && pendingScheduledMode === "cleanup" && mode !== "cleanup") {
      stats.totalRejectedOverlap += 1;
      scheduledMetrics.rejectedOverlap += 1;
      scheduledMetrics.priorityYieldedBatch += 1;
      reply.header("retry-after", String(DEFAULT_OVERLAP_RETRY_AFTER_SECONDS));
      request.log.info(
        {
          event: "worker_dispatch.batch_yielded_to_cleanup_priority",
          mode,
          reservedMode: "cleanup",
        },
        "Rejected scheduled batch to preserve active cleanup priority reservation",
      );
      return reply.status(409).send({
        status: "cleanup_priority_reserved",
        mode,
        reservedMode: "cleanup",
        priorityReserved: true,
        retryAfterSeconds: DEFAULT_OVERLAP_RETRY_AFTER_SECONDS,
        requestId: request.id,
      });
    }

    // Scheduled caller matches the reserved mode (or cleanup outranks a batch reservation).
    if (pendingScheduledMode !== null) {
      if (isScheduledPriorityActive() && (pendingScheduledMode === mode || mode === "cleanup")) {
        clearScheduledPriority(true);
      } else if (!isScheduledPriorityActive()) {
        clearScheduledPriority(false);
      }
    }
    try {
      const res = await executeWorkerRun({
        source: "scheduled",
        mode,
        log: request.log,
        requestId: request.id,
      });

      if (res.label === "timeout") {
        return reply.status(504).send({
          status: "timeout",
          mode,
          durationMs: res.outcome.durationMs,
          jobs: res.summary,
          requestId: request.id,
        });
      }
      if (res.label === "failed") {
        return reply.status(500).send({
          status: "failed",
          mode,
          durationMs: res.outcome.durationMs,
          jobs: res.summary,
          requestId: request.id,
        });
      }
      if (res.label === "unverified_outcome") {
        return reply.status(502).send({
          status: "unverified_outcome",
          reason: res.unverifiedReason ?? "missing_summary",
          mode,
          durationMs: res.outcome.durationMs,
          jobs: res.summary,
          requestId: request.id,
        });
      }
      return reply.status(200).send({
        status: res.label,
        mode,
        durationMs: res.outcome.durationMs,
        jobs: res.summary,
        requestId: request.id,
      });
    } catch {
      return reply.status(500).send({
        status: "failed",
        mode,
        requestId: request.id,
      });
    }
  });

  app.get("/internal/ops/metrics", { schema: { hide: true } }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    if (!config.OPS_METRICS_ENABLED) {
      return sendNotFound(request, reply);
    }
    if (!verifyBearerSecret(request.headers.authorization, config.OPS_METRICS_SECRET)) {
      return sendUnauthorized(request, reply);
    }

    let queue: QueueInspectionStats | null = null;
    if (options.inspectQueueFn) {
      try {
        queue = await options.inspectQueueFn();
      } catch {
        queue = null;
      }
    } else if (options.workerPool) {
      try {
        queue = await inspectQueueStats(options.workerPool);
      } catch {
        queue = null;
      }
    }

    return reply.status(200).send({
      timestamp: new Date(nowMs()).toISOString(),
      process: metrics.getProcessSnapshot(),
      http: metrics.getHttpSnapshot(),
      databasePool: metrics.getPoolSnapshot(options.databasePool),
      workerDispatch: snapshotStats(),
      queue,
    });
  });

  return {
    getStats: snapshotStats,
    requestImmediateWakeup,
  };
}
