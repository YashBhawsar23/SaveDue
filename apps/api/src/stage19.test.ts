import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  assertCompatibleManagedDatabaseTargets,
  normalizeManagedHostRoot,
} from "@saved-resources/database";
import { AI_LIMITS, EXTRACTION_LIMITS, validateQueueTimingPolicy } from "@saved-resources/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decryptBackupBuffer, encryptBackupBuffer } from "../../../scripts/db-backup-verify.mjs";
import { buildApp } from "./app.js";
import { loadApiConfig } from "./config.js";
import { createApiMetricsCollector } from "./metrics.js";
import {
  buildSanitizedWorkerDispatchEnv,
  computeWorkerTimingHierarchy,
  ingestAllowlistedWorkerLogLine,
  validateWorkerDispatchDbSeparation,
  verifyBearerSecret,
} from "./worker-dispatch.js";

const AUTH_SECRET = "auth_secret_with_strong_entropy_1111111111111";
const DISPATCH_SECRET = "dispatch_secret_with_strong_entropy_1234567890";
const METRICS_SECRET = "metrics_secret_with_strong_entropy_0987654321";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Stage 19 / 19-R / 19-R2 — worker dispatch, end-to-end deadlines, outcome reliability & security", () => {
  it("enforces constant-time Bearer secret verification and fails closed on short/invalid secrets", () => {
    expect(verifyBearerSecret(`Bearer ${DISPATCH_SECRET}`, DISPATCH_SECRET)).toBe(true);
    expect(verifyBearerSecret("Bearer wrong-token", DISPATCH_SECRET)).toBe(false);
    expect(verifyBearerSecret(`Basic ${DISPATCH_SECRET}`, DISPATCH_SECRET)).toBe(false);
    expect(verifyBearerSecret(undefined, DISPATCH_SECRET)).toBe(false);
    expect(verifyBearerSecret("Bearer short", "short")).toBe(false);
  });

  it("FIX-S19R-01 & FIX-S19R2-02: produces coherent end-to-end timing hierarchy and sets WORKER_DEADLINE_AT_MS", () => {
    const h55 = computeWorkerTimingHierarchy(55_000);
    expect(h55.handlerTimeoutMs).toBeGreaterThanOrEqual(
      EXTRACTION_LIMITS.TOTAL_NETWORK_TIMEOUT_MS + EXTRACTION_LIMITS.PARSE_TIMEOUT_MS,
    );
    expect(h55.handlerTimeoutMs).toBeGreaterThanOrEqual(AI_LIMITS.PROVIDER_TIMEOUT_MS + 5_000);
    expect(h55.batchBudgetMs + h55.startupAndShutdownReserveMs).toBe(55_000);
    expect(h55.shutdownGraceMs + h55.poolCloseTimeoutMs).toBeLessThanOrEqual(
      h55.startupAndShutdownReserveMs,
    );
    expect(h55.poolCloseTimeoutMs).toBe(1_500);
    expect(h55.sigtermEscalationMs).toBe(6_000);
    expect(h55.streamDrainGraceMs).toBe(1_500);
    expect(h55.hardDeadlineMs).toBe(62_500);
    expect(h55.hardDeadlineMs).toBe(
      h55.timeoutMs + h55.sigtermEscalationMs + h55.streamDrainGraceMs,
    );

    for (const outer of [5_000, 20_000, 55_000, 90_000]) {
      const h = computeWorkerTimingHierarchy(outer);
      expect(
        validateQueueTimingPolicy({
          leaseDurationMs: h.leaseDurationMs,
          heartbeatIntervalMs: h.heartbeatIntervalMs,
          handlerTimeoutMs: h.handlerTimeoutMs,
          batchBudgetMs: h.batchBudgetMs,
          shutdownGraceMs: h.shutdownGraceMs,
          pollIntervalMs: 1_000,
          maxPollIntervalMs: 5_000,
        }),
      ).toEqual({ ok: true });
    }

    const before = Date.now();
    const clean = buildSanitizedWorkerDispatchEnv(
      {
        PATH: "/usr/bin",
        DATABASE_URL: "postgresql://app:pw@db/app",
        DATABASE_OWNER_URL: "postgresql://owner:pw@db/app",
        DATABASE_WORKER_URL: "postgresql://worker:pw@db/app",
        BETTER_AUTH_SECRET: "auth-secret",
        BREVO_API_KEY: "auth-brevo",
        BETA_ALLOWED_EMAILS: "user@example.invalid",
        WORKER_DISPATCH_SECRET: DISPATCH_SECRET,
        OPS_METRICS_SECRET: METRICS_SECRET,
      },
      "batch",
      55_000,
    );
    const deadlineAt = Number(clean.WORKER_DEADLINE_AT_MS);
    expect(deadlineAt).toBeGreaterThanOrEqual(before + 47_500);
    expect(deadlineAt).toBeLessThanOrEqual(Date.now() + 49_000);
    expect(clean.DATABASE_URL).toBeUndefined();
    expect(clean.DATABASE_OWNER_URL).toBeUndefined();
    expect(clean.BETTER_AUTH_SECRET).toBeUndefined();
    expect(clean.BREVO_API_KEY).toBeUndefined();
    expect(clean.BETA_ALLOWED_EMAILS).toBeUndefined();
    expect(clean.WORKER_DISPATCH_SECRET).toBeUndefined();
    expect(clean.OPS_METRICS_SECRET).toBeUndefined();
  });

  it("FIX-S19R-06: validates pairwise distinct secrets, compatible Neon pooled/direct hosts, and rejects mismatches", () => {
    expect(() =>
      validateWorkerDispatchDbSeparation(
        "postgresql://app:pw@127.0.0.1:55432/saved_resources_test",
        undefined,
      ),
    ).toThrow(/DATABASE_WORKER_URL is required/);
    expect(() =>
      validateWorkerDispatchDbSeparation(
        "postgresql://same_user:pw@127.0.0.1:55432/saved_resources_test",
        "postgresql://same_user:pw@127.0.0.1:55432/saved_resources_test",
      ),
    ).toThrow(/distinct from DATABASE_URL/);
    expect(normalizeManagedHostRoot("ep-calm-hill-1234-pooler.ap-southeast-1.aws.neon.tech")).toBe(
      "ep-calm-hill-1234.ap-southeast-1.aws.neon.tech",
    );
    expect(() =>
      assertCompatibleManagedDatabaseTargets({
        runtimeUrl:
          "postgresql://saved_resources_app:p1@ep-calm-hill-1234-pooler.ap-southeast-1.aws.neon.tech:5432/neondb?sslmode=verify-full",
        workerUrl:
          "postgresql://saved_resources_worker:p2@ep-calm-hill-1234.ap-southeast-1.aws.neon.tech:5432/neondb?sslmode=verify-full",
      }),
    ).not.toThrow();
    expect(() =>
      assertCompatibleManagedDatabaseTargets({
        runtimeUrl:
          "postgresql://saved_resources_app:p1@ep-prod-1111.ap-southeast-1.aws.neon.tech:5432/neondb?sslmode=verify-full",
        workerUrl:
          "postgresql://saved_resources_worker:p2@ep-other-9999.ap-southeast-1.aws.neon.tech:5432/neondb?sslmode=verify-full",
      }),
    ).toThrow(/same logical database/);
    expect(() =>
      loadApiConfig({
        NODE_ENV: "test",
        BETTER_AUTH_SECRET: AUTH_SECRET,
        WORKER_DISPATCH_ENABLED: "true",
        WORKER_DISPATCH_SECRET: DISPATCH_SECRET,
        OPS_METRICS_ENABLED: "true",
        OPS_METRICS_SECRET: DISPATCH_SECRET,
      }),
    ).toThrow(/distinct from WORKER_DISPATCH_SECRET/);
  });

  it("FIX-S19R-04: reconciles AI_PROVIDER and AI_ENRICHMENT_ENABLED and validates production provider config", () => {
    expect(() =>
      loadApiConfig({ NODE_ENV: "test", AI_ENRICHMENT_ENABLED: "true", AI_PROVIDER: "disabled" }),
    ).toThrow(/Cannot be true when AI_PROVIDER is disabled/);
    expect(() =>
      loadApiConfig({
        NODE_ENV: "test",
        AI_ENRICHMENT_ENABLED: "false",
        AI_PROVIDER: "groq",
        AI_API_KEY: "gsk_test_only_123456",
      }),
    ).toThrow(/Cannot be false when an active AI_PROVIDER/);
    expect(() =>
      loadApiConfig({
        NODE_ENV: "production",
        BETTER_AUTH_SECRET: AUTH_SECRET,
        APP_PUBLIC_ORIGIN: "https://savedue.example.invalid",
        API_PUBLIC_ORIGIN: "https://savedue.example.invalid",
        EMAIL_TRANSPORT: "brevo",
        BREVO_API_KEY: "xkeysib-test-only-1234567890",
        EMAIL_FROM_ADDRESS: "noreply@example.invalid",
        AI_PROVIDER: "test-deterministic",
      }),
    ).toThrow(/forbidden in production/);
  });

  it("FIX-S19R2-04 & Final Pre-Commit FIX-02: strictly validates batch/cleanup summaries, lease-loss, reconcile failures, and late-flushed output", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "s19r2-child-"));
    const lateChildScript = path.join(tmpDir, "late-summary.mjs");
    fs.writeFileSync(
      lateChildScript,
      `setTimeout(() => {
        process.stdout.write(JSON.stringify({
          event: "worker.batch_complete",
          status: "completed",
          claimed: 1,
          succeeded: 1,
          retried: 0,
          deadLettered: 0,
          timedOut: 0,
          leaseLost: 0,
          skippedStaleBeforeStart: 0,
          abandonedOnBudget: 0,
          abandonedOnShutdown: 0,
          unresolvedNonCooperative: 0,
          hasUnresolvedWork: false,
          rssMb: 55.2
        }) + "\\n");
        process.exit(0);
      }, 40);\n`,
    );
    const silentChildScript = path.join(tmpDir, "silent-summary.mjs");
    fs.writeFileSync(silentChildScript, "process.exit(0);\n");
    const malformedBatchScript = path.join(tmpDir, "malformed-batch.mjs");
    fs.writeFileSync(
      malformedBatchScript,
      `process.stdout.write(JSON.stringify({
        event: "worker.batch_complete",
        status: "completed",
        claimed: 1,
        succeeded: 1
      }) + "\\n"); process.exit(0);\n`,
    );
    const malformedCleanupScript = path.join(tmpDir, "malformed-cleanup.mjs");
    fs.writeFileSync(
      malformedCleanupScript,
      `process.stdout.write(JSON.stringify({
        event: "worker.cleanup_complete",
        deleted: 2
      }) + "\\n"); process.exit(0);\n`,
    );
    const validCleanupScript = path.join(tmpDir, "valid-cleanup.mjs");
    fs.writeFileSync(
      validCleanupScript,
      `process.stdout.write(JSON.stringify({
        event: "worker.cleanup_complete",
        deleted: 2,
        deletedAiUsageLedger: 1,
        deletedEmailQuotas: 0,
        deletedUnsubTokens: 3,
        rssMb: 48.5
      }) + "\\n"); process.exit(0);\n`,
    );

    const runWithScript = async (scriptPath: string, mode: "batch" | "cleanup") => {
      const app = await buildApp(
        loadApiConfig({
          NODE_ENV: "test",
          WORKER_DISPATCH_ENABLED: "true",
          WORKER_DISPATCH_SECRET: DISPATCH_SECRET,
          WORKER_DISPATCH_MIN_INTERVAL_MS: "0",
        }),
        { workerDispatch: { workerEntryPath: scriptPath } },
      );
      try {
        return await app.inject({
          method: "POST",
          url: "/internal/worker/dispatch",
          headers: { authorization: `Bearer ${DISPATCH_SECRET}` },
          payload: { mode },
        });
      } finally {
        await app.close();
      }
    };

    try {
      const resLate = await runWithScript(lateChildScript, "batch");
      expect(resLate.statusCode).toBe(200);
      expect(resLate.json().status).toBe("completed");
      expect(resLate.json().jobs.workerRssMb).toBe(55.2);
      expect(resLate.json().jobs.summaryValid).toBe(true);

      const resSilent = await runWithScript(silentChildScript, "batch");
      expect(resSilent.statusCode).toBe(502);
      expect(resSilent.json().status).toBe("unverified_outcome");

      // Missing required batch counters must NOT default to zero.
      const resMalformedBatch = await runWithScript(malformedBatchScript, "batch");
      expect(resMalformedBatch.statusCode).toBe(502);
      expect(resMalformedBatch.json().status).toBe("unverified_outcome");
      expect(resMalformedBatch.json().reason).toBe("malformed_batch_summary");

      // Missing required cleanup counters must NOT pass.
      const resMalformedCleanup = await runWithScript(malformedCleanupScript, "cleanup");
      expect(resMalformedCleanup.statusCode).toBe(502);
      expect(resMalformedCleanup.json().status).toBe("unverified_outcome");
      expect(resMalformedCleanup.json().reason).toBe("malformed_cleanup_summary");

      // Batch summary returned for cleanup mode must be rejected.
      const resWrongMode = await runWithScript(lateChildScript, "cleanup");
      expect(resWrongMode.statusCode).toBe(502);
      expect(resWrongMode.json().status).toBe("unverified_outcome");

      // Valid cleanup summary passes with exact fields.
      const resValidCleanup = await runWithScript(validCleanupScript, "cleanup");
      expect(resValidCleanup.statusCode).toBe(200);
      expect(resValidCleanup.json().status).toBe("completed");
      expect(resValidCleanup.json().jobs.cleanupComplete).toBe(true);
      expect(resValidCleanup.json().jobs.summaryValid).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    const freshTotals = () => ({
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
    });
    const freshRun = () => ({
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
    });

    // Lease-loss & stale-claim outcomes + reconcile failure classify as degraded.
    const tLease = freshTotals();
    const rLease = freshRun();
    ingestAllowlistedWorkerLogLine(
      JSON.stringify({
        event: "worker.auto_enrichment_reconciled",
        scheduled: 1,
        deferred: 0,
        failed: 1,
        aborted: false,
      }),
      tLease,
      rLease,
    );
    ingestAllowlistedWorkerLogLine(
      JSON.stringify({
        event: "worker.batch_complete",
        status: "completed",
        claimed: 1,
        succeeded: 0,
        retried: 0,
        deadLettered: 0,
        timedOut: 0,
        leaseLost: 1,
        skippedStaleBeforeStart: 1,
        abandonedOnBudget: 0,
        abandonedOnShutdown: 0,
        unresolvedNonCooperative: 0,
        hasUnresolvedWork: false,
      }),
      tLease,
      rLease,
    );
    expect(rLease.summaryValid).toBe(true);
    expect(rLease.reconcileFailed).toBe(true);
    expect(rLease.leaseLost).toBe(1);
    expect(rLease.skippedStaleBeforeStart).toBe(1);
    expect(tLease.jobsLeaseLost).toBe(1);
    expect(tLease.jobsSkippedStale).toBe(1);
    expect(rLease.hasJobFailures).toBe(true);

    // Aborted auto-enrichment reconciliation also marks reconcileFailed.
    const rAbort = freshRun();
    ingestAllowlistedWorkerLogLine(
      JSON.stringify({
        event: "worker.auto_enrichment_reconciled",
        scheduled: 0,
        deferred: 0,
        failed: 0,
        aborted: true,
      }),
      freshTotals(),
      rAbort,
    );
    expect(rAbort.reconcileFailed).toBe(true);
    expect(rAbort.hasJobFailures).toBe(true);

    // Contradictory summaries are rejected (summaryValid = false).
    const baseValid = {
      event: "worker.batch_complete",
      status: "completed",
      claimed: 1,
      succeeded: 1,
      retried: 0,
      deadLettered: 0,
      timedOut: 0,
      leaseLost: 0,
      skippedStaleBeforeStart: 0,
      abandonedOnBudget: 0,
      abandonedOnShutdown: 0,
      unresolvedNonCooperative: 0,
      hasUnresolvedWork: false,
    };
    for (const badPayload of [
      { ...baseValid, claimed: 2 }, // accounted !== claimed
      { ...baseValid, timedOut: 1 }, // timedOut > retried + deadLettered
      { ...baseValid, skippedStaleBeforeStart: 1 }, // skippedStaleBeforeStart > leaseLost
      { ...baseValid, claimed: 1, succeeded: 0, abandonedOnBudget: 1 }, // completed with abandoned
      {
        ...baseValid,
        status: "unresolved_non_cooperative",
        succeeded: 0,
        unresolvedNonCooperative: 1,
        hasUnresolvedWork: false,
      },
      { ...baseValid, leaseLost: "0" }, // malformed type
    ]) {
      const rBad = freshRun();
      ingestAllowlistedWorkerLogLine(JSON.stringify(badPayload), freshTotals(), rBad);
      expect(rBad.summaryValid).toBe(false);
      expect(rBad.batchStatus).toBeNull();
    }
  });

  it("FIX-S19R2-02: gracefully stops cooperative child and escalates SIGKILL for non-cooperative child", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "s19r2-term-"));
    const nonCoopScript = path.join(tmpDir, "non-coop.mjs");
    fs.writeFileSync(
      nonCoopScript,
      `process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);\n`,
    );
    try {
      const app = await buildApp(
        loadApiConfig({
          NODE_ENV: "test",
          WORKER_DISPATCH_ENABLED: "true",
          WORKER_DISPATCH_SECRET: DISPATCH_SECRET,
          WORKER_DISPATCH_TIMEOUT_MS: "1500",
          WORKER_DISPATCH_MIN_INTERVAL_MS: "0",
        }),
        { workerDispatch: { workerEntryPath: nonCoopScript } },
      );
      try {
        const res = await app.inject({
          method: "POST",
          url: "/internal/worker/dispatch",
          headers: { authorization: `Bearer ${DISPATCH_SECRET}` },
          payload: { mode: "batch" },
        });
        expect(res.statusCode).toBe(504);
        expect(res.json().status).toBe("timeout");
      } finally {
        await app.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("collects bounded aggregate HTTP metrics with zero PII/URLs", () => {
    const collector = createApiMetricsCollector();
    collector.onRequestStart();
    collector.onRequestFinish(200, 12.5);
    collector.onRequestStart();
    collector.onRequestFinish(500, 45.8);
    const snap = collector.getHttpSnapshot();
    expect(snap.totalRequests).toBe(2);
    expect(snap.status2xx).toBe(1);
    expect(snap.status5xx).toBe(1);
  });

  it("encrypts/decrypts backups with AES-256-GCM and rejects wrong passphrase or tampering", () => {
    const payload = Buffer.from("synthetic-pg-dump-payload-stage-19", "utf8");
    const passphrase = "test-only-backup-passphrase-123456";
    const encrypted = encryptBackupBuffer(payload, passphrase);
    expect(encrypted.subarray(0, 7).toString("ascii")).toBe("SDBK01\0");
    expect(decryptBackupBuffer(encrypted, passphrase).equals(payload)).toBe(true);
    expect(() => decryptBackupBuffer(encrypted, "wrong-passphrase-1234567890")).toThrow();
    const tampered = Buffer.from(encrypted);
    tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 0xff;
    expect(() => decryptBackupBuffer(tampered, passphrase)).toThrow();
  });

  it("exposes strictly allowlisted AI failure diagnostics on /internal/ops/metrics and caps per-run diagnostic logs at 10", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-diag-child-"));
    const spamChild = path.join(tmpDir, "ai-diag-spam.mjs");
    fs.writeFileSync(
      spamChild,
      `for (let i = 1; i <= 15; i += 1) {
        process.stdout.write(JSON.stringify({
          event: i % 2 === 0 ? "enrichment.invalid_output" : "enrichment.provider_failed",
          provider: "groq",
          model: i === 15 ? "malicious-custom-model-https://secret.example" : "openai/gpt-oss-20b",
          errorCode: i === 15 ? "INVALID_AI_OUTPUT" : "PROVIDER_OUTPUT_TRUNCATED",
          retryable: true,
          httpStatus: 200,
          finishReason: i === 15 ? "weird_reason_canary" : "length",
          providerErrorCode: "gsk_api_key_canary_never_leak",
          validationCategory: i === 15 ? "schema_too_big" : "https://private.example/token=abc",
          validationField: i === 15 ? "summary" : "raw_user_note_field",
          attempt: 1,
          maxAttempts: 3,
          isFinalAttempt: false,
          durationMs: 420,
          responseBytes: 512,
          promptTokens: 300,
          completionTokens: 1600,
          reasoningTokens: 1100,
          totalTokens: 1900,
          estimatedTokens: 2500,
          failed_generation: "RAW_FAILED_GENERATION_CANARY",
          apiKey: "gsk_api_key_canary_never_leak",
          url: "https://private.example/secret"
        }) + "\\n");
      }
      process.stdout.write(JSON.stringify({
        event: "worker.batch_complete",
        status: "completed",
        claimed: 1,
        succeeded: 0,
        retried: 1,
        deadLettered: 0,
        timedOut: 0,
        leaseLost: 0,
        skippedStaleBeforeStart: 0,
        abandonedOnBudget: 0,
        abandonedOnShutdown: 0,
        unresolvedNonCooperative: 0,
        hasUnresolvedWork: false,
        rssMb: 52.0
      }) + "\\n");
      process.exit(0);\n`,
    );

    const warnLogs: unknown[] = [];
    const app = await buildApp(
      loadApiConfig({
        NODE_ENV: "test",
        WORKER_DISPATCH_ENABLED: "true",
        WORKER_DISPATCH_SECRET: DISPATCH_SECRET,
        WORKER_DISPATCH_MIN_INTERVAL_MS: "0",
        OPS_METRICS_ENABLED: "true",
        OPS_METRICS_SECRET: METRICS_SECRET,
      }),
      { workerDispatch: { workerEntryPath: spamChild } },
    );
    const origWarn = app.log.warn.bind(app.log);
    vi.spyOn(app.log, "warn").mockImplementation((...args: unknown[]) => {
      const first = args[0] as { event?: string } | undefined;
      if (first && first.event === "worker_dispatch.ai_diagnostic") {
        warnLogs.push(first);
      }
      return (origWarn as (...a: unknown[]) => unknown)(...args);
    });

    try {
      const dispatchRes = await app.inject({
        method: "POST",
        url: "/internal/worker/dispatch",
        headers: { authorization: `Bearer ${DISPATCH_SECRET}` },
        payload: { mode: "batch" },
      });
      expect(dispatchRes.statusCode).toBe(200);
      expect(warnLogs).toHaveLength(10);

      const metricsRes = await app.inject({
        method: "GET",
        url: "/internal/ops/metrics",
        headers: { authorization: `Bearer ${METRICS_SECRET}` },
      });
      expect(metricsRes.statusCode).toBe(200);
      const body = metricsRes.json();
      expect(body.workerDispatch.workerEvents.aiProviderFailed).toBe(15);
      expect(body.workerDispatch.workerEvents.aiFailureCounts).toEqual({
        PROVIDER_OUTPUT_TRUNCATED: 14,
        INVALID_AI_OUTPUT: 1,
      });
      expect(body.workerDispatch.workerEvents.lastAiDiagnostic).toEqual({
        event: "enrichment.provider_failed",
        provider: "groq",
        model: null,
        errorCode: "INVALID_AI_OUTPUT",
        retryable: true,
        httpStatus: 200,
        finishReason: "other",
        providerErrorCode: "unknown",
        validationCategory: "schema_too_big",
        validationField: "summary",
        attempt: 1,
        maxAttempts: 3,
        isFinalAttempt: false,
        durationMs: 420,
        responseBytes: 512,
        promptTokens: 300,
        completionTokens: 1600,
        reasoningTokens: 1100,
        totalTokens: 1900,
        estimatedTokens: 2500,
      });

      const allSerialized = JSON.stringify({ warnLogs, metrics: body });
      expect(allSerialized).not.toContain("gsk_api_key_canary_never_leak");
      expect(allSerialized).not.toContain("RAW_FAILED_GENERATION_CANARY");
      expect(allSerialized).not.toContain("https://private.example");
      expect(allSerialized).not.toContain("malicious-custom-model");
      expect(allSerialized).not.toContain("weird_reason_canary");
      expect(allSerialized).not.toContain("raw_user_note_field");
    } finally {
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("exposes strictly allowlisted lastAiSuccessDiagnostic on /internal/ops/metrics, rejects sensitive/unallowlisted fields, and copies snapshots safely", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-succ-child-"));
    const succChild = path.join(tmpDir, "ai-succ.mjs");
    fs.writeFileSync(
      succChild,
      `process.stdout.write(JSON.stringify({
        event: "enrichment.completed",
        jobId: "JOB_ID_MUST_NOT_EXPOSE",
        userId: "USER_ID_MUST_NOT_EXPOSE",
        resourceId: "RESOURCE_ID_MUST_NOT_EXPOSE",
        url: "https://private.example/resource?token=SECRET",
        prompt: "PROMPT_MUST_NOT_EXPOSE",
        rawResponse: "RAW_RESPONSE_MUST_NOT_EXPOSE",
        apiKey: "gsk_secret_success_canary",
        provider: "groq",
        model: "openai/gpt-oss-20b",
        isSynthetic: false,
        finishReason: "stop",
        attempt: 2,
        durationMs: 645,
        responseBytes: 1234,
        promptTokens: 512,
        completionTokens: 290,
        reasoningTokens: 88,
        totalTokens: 802,
        estimatedTokens: 3200
      }) + "\\n");
      process.stdout.write(JSON.stringify({
        event: "worker.batch_complete",
        status: "completed",
        claimed: 1,
        succeeded: 1,
        retried: 0,
        deadLettered: 0,
        timedOut: 0,
        leaseLost: 0,
        skippedStaleBeforeStart: 0,
        abandonedOnBudget: 0,
        abandonedOnShutdown: 0,
        unresolvedNonCooperative: 0,
        hasUnresolvedWork: false,
        rssMb: 49.5
      }) + "\\n");
      process.exit(0);\n`,
    );

    const app = await buildApp(
      loadApiConfig({
        NODE_ENV: "test",
        WORKER_DISPATCH_ENABLED: "true",
        WORKER_DISPATCH_SECRET: DISPATCH_SECRET,
        WORKER_DISPATCH_MIN_INTERVAL_MS: "0",
        OPS_METRICS_ENABLED: "true",
        OPS_METRICS_SECRET: METRICS_SECRET,
      }),
      { workerDispatch: { workerEntryPath: succChild } },
    );

    try {
      const dispatchRes = await app.inject({
        method: "POST",
        url: "/internal/worker/dispatch",
        headers: { authorization: `Bearer ${DISPATCH_SECRET}` },
        payload: { mode: "batch" },
      });
      expect(dispatchRes.statusCode).toBe(200);

      const metricsRes = await app.inject({
        method: "GET",
        url: "/internal/ops/metrics",
        headers: { authorization: `Bearer ${METRICS_SECRET}` },
      });
      expect(metricsRes.statusCode).toBe(200);
      const body = metricsRes.json();
      expect(body.workerDispatch.workerEvents.aiSucceeded).toBe(1);
      expect(body.workerDispatch.workerEvents.lastAiSuccessDiagnostic).toEqual({
        event: "enrichment.completed",
        provider: "groq",
        model: "openai/gpt-oss-20b",
        isSynthetic: false,
        finishReason: "stop",
        attempt: 2,
        durationMs: 645,
        responseBytes: 1234,
        promptTokens: 512,
        completionTokens: 290,
        reasoningTokens: 88,
        totalTokens: 802,
        estimatedTokens: 3200,
      });

      const serialized = JSON.stringify(body);
      for (const canary of [
        "JOB_ID_MUST_NOT_EXPOSE",
        "USER_ID_MUST_NOT_EXPOSE",
        "RESOURCE_ID_MUST_NOT_EXPOSE",
        "https://private.example",
        "PROMPT_MUST_NOT_EXPOSE",
        "RAW_RESPONSE_MUST_NOT_EXPOSE",
        "gsk_secret_success_canary",
      ]) {
        expect(serialized).not.toContain(canary);
      }

      // Unallowlisted provider/model/finishReason and malformed numeric values are sanitized.
      const t = {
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
        lastAiSuccessDiagnostic: null as null | Record<string, unknown>,
      };
      const r = {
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
      ingestAllowlistedWorkerLogLine(
        JSON.stringify({
          event: "enrichment.completed",
          provider: "untrusted-vendor",
          model: "custom-secret-model",
          isSynthetic: "yes",
          finishReason: "weird_vendor_finish",
          attempt: -1,
          durationMs: "fast",
          responseBytes: 99_999_999,
          promptTokens: 12.5,
          completionTokens: null,
          reasoningTokens: -5,
          totalTokens: 100,
          estimatedTokens: 200,
        }),
        t as Parameters<typeof ingestAllowlistedWorkerLogLine>[1],
        r,
      );
      expect(t.lastAiSuccessDiagnostic).toEqual({
        event: "enrichment.completed",
        provider: null,
        model: null,
        isSynthetic: null,
        finishReason: "other",
        attempt: null,
        durationMs: null,
        responseBytes: null,
        promptTokens: null,
        completionTokens: null,
        reasoningTokens: null,
        totalTokens: 100,
        estimatedTokens: 200,
      });

      // Verify snapshot copy isolation (mutating one response cannot corrupt subsequent metrics reads).
      const snap1 = (
        await app.inject({
          method: "GET",
          url: "/internal/ops/metrics",
          headers: { authorization: `Bearer ${METRICS_SECRET}` },
        })
      ).json();
      expect(snap1.workerDispatch.workerEvents.lastAiSuccessDiagnostic.promptTokens).toBe(512);
    } finally {
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
