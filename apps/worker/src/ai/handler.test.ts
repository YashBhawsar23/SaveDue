import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import type { ClaimedJob } from "@saved-resources/database";
import type { WorkerLogger } from "../logger.js";
import { PermanentJobError, TransientJobError } from "../errors.js";
import type { AiEnrichmentAdapter } from "./types.js";

const dbMocks = vi.hoisted(() => ({
  beginEnrichmentAttempt: vi.fn(),
  persistEnrichmentSuccess: vi.fn(),
  persistEnrichmentTerminalStatus: vi.fn(),
  reserveAiBudget: vi.fn(),
  revalidateEnrichmentBeforeDispatch: vi.fn(),
}));

vi.mock("@saved-resources/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@saved-resources/database")>();
  return {
    ...actual,
    beginEnrichmentAttempt: dbMocks.beginEnrichmentAttempt,
    persistEnrichmentSuccess: dbMocks.persistEnrichmentSuccess,
    persistEnrichmentTerminalStatus: dbMocks.persistEnrichmentTerminalStatus,
    reserveAiBudget: dbMocks.reserveAiBudget,
    revalidateEnrichmentBeforeDispatch: dbMocks.revalidateEnrichmentBeforeDispatch,
  };
});

import { RECOVERABLE_AI_OUTPUT_RETRY_DELAY_MS, createEnrichmentHandler } from "./handler.js";

const RESOURCE_ID = "00000000-0000-4000-8000-000000000001";
const ENRICHMENT_ID = "00000000-0000-4000-8000-000000000002";
const JOB_ID = "00000000-0000-4000-8000-000000000003";
const LEASE_TOKEN = "00000000-0000-4000-8000-000000000004";
const USER_ID = "00000000-0000-4000-8000-000000000005";

const VALID_JSON = JSON.stringify({
  suggestedTitle: "Guide to PostgreSQL Indexes",
  summary: "Overview of B-tree and GIN indexes.",
  purpose: "documentation",
  purposeDetail: "Database reference.",
  categorySuggestions: ["Engineering"],
  tagSuggestions: ["postgres"],
  nextActions: ["Review examples."],
  deadlineCandidates: [],
  uncertaintyNotes: [],
});

function makeLogger() {
  const events: Array<{ level: string; event: string; meta: Record<string, unknown> }> = [];
  const logger: WorkerLogger = {
    debug: (event, meta = {}) => events.push({ level: "debug", event, meta }),
    info: (event, meta = {}) => events.push({ level: "info", event, meta }),
    warn: (event, meta = {}) => events.push({ level: "warn", event, meta }),
    error: (event, meta = {}) => events.push({ level: "error", event, meta }),
  };
  return { logger, events };
}

function makeCtx(overrides: {
  attemptCount?: number;
  maxAttempts?: number;
  leaseLost?: boolean;
  aborted?: boolean;
}) {
  const ac = new AbortController();
  if (overrides.aborted) ac.abort();
  const job: ClaimedJob = {
    id: JOB_ID,
    userId: USER_ID,
    resourceId: RESOURCE_ID,
    jobType: "resource.enrich",
    status: "processing",
    payload: {
      resourceId: RESOURCE_ID,
      generation: 1,
      sourceExtractionGeneration: 1,
      enrichmentId: ENRICHMENT_ID,
    },
    attemptCount: overrides.attemptCount ?? 1,
    maxAttempts: overrides.maxAttempts ?? 3,
    leaseToken: LEASE_TOKEN,
    lockedBy: "w-test",
    leaseExpiresAt: new Date(Date.now() + 60_000),
    availableAt: new Date(),
  };
  return {
    job,
    signal: ac.signal,
    deadlineMs: 60_000,
    nowMs: () => 1_000,
    remainingDeadlineMs: () => 30_000,
    isLeaseLost: () => overrides.leaseLost ?? false,
  };
}

describe("AI enrichment handler retry, quota, and privacy guarantees", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbMocks.beginEnrichmentAttempt.mockResolvedValue({
      status: "ready",
      userId: USER_ID,
      enrichmentId: ENRICHMENT_ID,
      sourceHost: "docs.example.invalid",
      extractedTitle: "PostgreSQL Guide",
      extractedDescription: "Database guide",
      siteName: "Example Docs",
      language: "en",
      readableText: "PRIVATE_PAGE_TEXT_CANARY_DO_NOT_LOG indexing overview.",
    });
    dbMocks.reserveAiBudget.mockResolvedValue("admitted");
    dbMocks.revalidateEnrichmentBeforeDispatch.mockResolvedValue("authorized");
    dbMocks.persistEnrichmentSuccess.mockResolvedValue(true);
    dbMocks.persistEnrichmentTerminalStatus.mockResolvedValue(undefined);
  });

  it("retries recoverable INVALID_AI_OUTPUT within maxAttempts with fresh consent, lease, and quota reservation on every attempt", async () => {
    const { logger, events } = makeLogger();
    const adapter: AiEnrichmentAdapter = {
      provider: "groq",
      model: "openai/gpt-oss-20b",
      isEnabled: true,
      isSynthetic: false,
      enrich: vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          provider: "groq",
          model: "openai/gpt-oss-20b",
          isSynthetic: false,
          rawJsonText: '{"summary":"cut',
          finishReason: "stop",
          responseBytes: 15,
          usage: { promptTokens: 400, completionTokens: 20, reasoningTokens: 5, totalTokens: 420 },
          durationMs: 210,
        })
        .mockResolvedValueOnce({
          ok: true,
          provider: "groq",
          model: "openai/gpt-oss-20b",
          isSynthetic: false,
          rawJsonText: VALID_JSON,
          finishReason: "stop",
          responseBytes: Buffer.byteLength(VALID_JSON, "utf8"),
          usage: {
            promptTokens: 400,
            completionTokens: 180,
            reasoningTokens: 40,
            totalTokens: 580,
          },
          durationMs: 320,
        }),
    };

    const handler = createEnrichmentHandler({
      pool: {} as Pool,
      workerId: "w-test",
      logger,
      adapter,
      todayUtcIso: () => "2026-12-29",
    });

    // Attempt 1 fails validation -> TransientJobError with >= 60s retry delay (NOT dead-lettered yet!)
    let caughtErr: unknown;
    try {
      await handler(makeCtx({ attemptCount: 1, maxAttempts: 3 }));
    } catch (err) {
      caughtErr = err;
    }
    expect(caughtErr).toBeInstanceOf(TransientJobError);
    expect((caughtErr as TransientJobError).code).toBe("INVALID_AI_OUTPUT");
    expect((caughtErr as TransientJobError).retryAfterMs).toBe(
      RECOVERABLE_AI_OUTPUT_RETRY_DELAY_MS,
    );
    expect(dbMocks.beginEnrichmentAttempt).toHaveBeenCalledTimes(1);
    expect(dbMocks.reserveAiBudget).toHaveBeenCalledTimes(1);
    expect(dbMocks.revalidateEnrichmentBeforeDispatch).toHaveBeenCalledTimes(1);
    expect(dbMocks.persistEnrichmentTerminalStatus).not.toHaveBeenCalled();

    const failEvt = events.find((e) => e.event === "enrichment.invalid_output");
    expect(failEvt).toBeDefined();
    expect(failEvt?.meta).toMatchObject({
      provider: "groq",
      model: "openai/gpt-oss-20b",
      errorCode: "INVALID_AI_OUTPUT",
      retryable: true,
      httpStatus: 200,
      finishReason: "stop",
      validationCategory: "invalid_json",
      validationField: "root",
      attempt: 1,
      maxAttempts: 3,
      isFinalAttempt: false,
      promptTokens: 400,
      completionTokens: 20,
      reasoningTokens: 5,
      totalTokens: 420,
    });
    const logJson = JSON.stringify(failEvt?.meta);
    expect(logJson).not.toContain("PRIVATE_PAGE_TEXT_CANARY_DO_NOT_LOG");
    expect(logJson).not.toContain("docs.example.invalid");

    // Attempt 2 succeeds after fresh consent, lease, and quota reservation
    await expect(handler(makeCtx({ attemptCount: 2, maxAttempts: 3 }))).resolves.toBeUndefined();
    expect(dbMocks.beginEnrichmentAttempt).toHaveBeenCalledTimes(2);
    expect(dbMocks.reserveAiBudget).toHaveBeenCalledTimes(2);
    expect(dbMocks.revalidateEnrichmentBeforeDispatch).toHaveBeenCalledTimes(2);
    expect(dbMocks.persistEnrichmentSuccess).toHaveBeenCalledTimes(1);
    const doneEvt = events.find((e) => e.event === "enrichment.completed");
    expect(doneEvt?.meta).toMatchObject({
      provider: "groq",
      model: "openai/gpt-oss-20b",
      finishReason: "stop",
      attempt: 2,
      promptTokens: 400,
      completionTokens: 180,
      reasoningTokens: 40,
      totalTokens: 580,
    });
  });

  it("marks final retryable attempt as RETRIES_EXHAUSTED and dead-letters permanent errors immediately", async () => {
    const { logger, events } = makeLogger();
    const adapterTruncated: AiEnrichmentAdapter = {
      provider: "groq",
      model: "openai/gpt-oss-20b",
      isEnabled: true,
      isSynthetic: false,
      enrich: vi.fn().mockResolvedValue({
        ok: false,
        code: "PROVIDER_OUTPUT_TRUNCATED",
        retryable: true,
        httpStatus: 200,
        finishReason: "length",
        responseBytes: 512,
        usage: {
          promptTokens: 300,
          completionTokens: 1600,
          reasoningTokens: 1200,
          totalTokens: 1900,
        },
        durationMs: 950,
      }),
    };

    const handlerTrunc = createEnrichmentHandler({
      pool: {} as Pool,
      workerId: "w-test",
      logger,
      adapter: adapterTruncated,
    });
    await expect(handlerTrunc(makeCtx({ attemptCount: 3, maxAttempts: 3 }))).rejects.toBeInstanceOf(
      TransientJobError,
    );
    expect(dbMocks.persistEnrichmentTerminalStatus).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      RESOURCE_ID,
      1,
      "failed",
      "RETRIES_EXHAUSTED",
      expect.anything(),
    );
    expect(events.find((e) => e.event === "enrichment.provider_failed")?.meta).toMatchObject({
      errorCode: "PROVIDER_OUTPUT_TRUNCATED",
      retryable: true,
      finishReason: "length",
      attempt: 3,
      maxAttempts: 3,
      isFinalAttempt: true,
      reasoningTokens: 1200,
    });

    // Permanent failures dead-letter immediately on attempt 1.
    for (const [label, callRes, expectedCode] of [
      [
        "PROVIDER_REQUEST_FAILED",
        {
          ok: false as const,
          code: "PROVIDER_REQUEST_FAILED" as const,
          retryable: false,
          httpStatus: 400,
          providerErrorCode: "invalid_request_error" as const,
          durationMs: 120,
        },
        "PROVIDER_REQUEST_FAILED",
      ],
      [
        "PROVIDER_AUTH_ERROR",
        {
          ok: false as const,
          code: "PROVIDER_AUTH_ERROR" as const,
          retryable: false,
          httpStatus: 401,
          durationMs: 80,
        },
        "PROVIDER_AUTH_ERROR",
      ],
      [
        "PROVIDER_CONTENT_FILTERED",
        {
          ok: false as const,
          code: "PROVIDER_CONTENT_FILTERED" as const,
          retryable: false,
          httpStatus: 200,
          finishReason: "content_filter" as const,
          durationMs: 140,
        },
        "PROVIDER_CONTENT_FILTERED",
      ],
    ] as const) {
      vi.clearAllMocks();
      dbMocks.beginEnrichmentAttempt.mockResolvedValue({
        status: "ready",
        userId: USER_ID,
        enrichmentId: ENRICHMENT_ID,
        sourceHost: "docs.example.invalid",
        extractedTitle: "PostgreSQL Guide",
        extractedDescription: "Database guide",
        siteName: "Example Docs",
        language: "en",
        readableText: "Indexing overview.",
      });
      dbMocks.reserveAiBudget.mockResolvedValue("admitted");
      dbMocks.revalidateEnrichmentBeforeDispatch.mockResolvedValue("authorized");
      const permHandler = createEnrichmentHandler({
        pool: {} as Pool,
        workerId: "w-test",
        logger: makeLogger().logger,
        adapter: {
          provider: "groq",
          model: "openai/gpt-oss-20b",
          isEnabled: true,
          isSynthetic: false,
          enrich: vi.fn().mockResolvedValue(callRes),
        },
      });
      await expect(
        permHandler(makeCtx({ attemptCount: 1, maxAttempts: 3 })),
        label,
      ).rejects.toBeInstanceOf(PermanentJobError);
      expect(dbMocks.persistEnrichmentTerminalStatus, label).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        RESOURCE_ID,
        1,
        "failed",
        expectedCode,
        expect.anything(),
      );
    }

    // RESPONSE_TOO_LARGE stays permanent on attempt 1.
    vi.clearAllMocks();
    dbMocks.beginEnrichmentAttempt.mockResolvedValue({
      status: "ready",
      userId: USER_ID,
      enrichmentId: ENRICHMENT_ID,
      sourceHost: "docs.example.invalid",
      extractedTitle: "PostgreSQL Guide",
      extractedDescription: "Database guide",
      siteName: "Example Docs",
      language: "en",
      readableText: "Indexing overview.",
    });
    dbMocks.reserveAiBudget.mockResolvedValue("admitted");
    dbMocks.revalidateEnrichmentBeforeDispatch.mockResolvedValue("authorized");
    const bigHandler = createEnrichmentHandler({
      pool: {} as Pool,
      workerId: "w-test",
      logger: makeLogger().logger,
      adapter: {
        provider: "groq",
        model: "openai/gpt-oss-20b",
        isEnabled: true,
        isSynthetic: false,
        enrich: vi.fn().mockResolvedValue({
          ok: true,
          provider: "groq",
          model: "openai/gpt-oss-20b",
          isSynthetic: false,
          rawJsonText: "x".repeat(40_000),
          finishReason: "stop",
          responseBytes: 40_000,
          durationMs: 200,
        }),
      },
    });
    await expect(bigHandler(makeCtx({ attemptCount: 1, maxAttempts: 3 }))).rejects.toBeInstanceOf(
      PermanentJobError,
    );
    expect(dbMocks.persistEnrichmentTerminalStatus).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      RESOURCE_ID,
      1,
      "failed",
      "RESPONSE_TOO_LARGE",
      expect.anything(),
    );
  });

  it("does not persist or retry unsafely when lease is lost or signal is aborted", async () => {
    const adapter: AiEnrichmentAdapter = {
      provider: "groq",
      model: "openai/gpt-oss-20b",
      isEnabled: true,
      isSynthetic: false,
      enrich: vi.fn().mockResolvedValue({
        ok: true,
        provider: "groq",
        model: "openai/gpt-oss-20b",
        isSynthetic: false,
        rawJsonText: VALID_JSON,
        finishReason: "stop",
        durationMs: 100,
      }),
    };
    const handler = createEnrichmentHandler({
      pool: {} as Pool,
      workerId: "w-test",
      logger: makeLogger().logger,
      adapter,
    });

    await expect(
      handler(makeCtx({ attemptCount: 1, maxAttempts: 3, aborted: true })),
    ).rejects.toBeInstanceOf(TransientJobError);
    expect(adapter.enrich).not.toHaveBeenCalled();
    expect(dbMocks.persistEnrichmentSuccess).not.toHaveBeenCalled();
    expect(dbMocks.persistEnrichmentTerminalStatus).not.toHaveBeenCalled();

    await expect(
      handler(makeCtx({ attemptCount: 1, maxAttempts: 3, leaseLost: true })),
    ).rejects.toBeInstanceOf(TransientJobError);
    expect(adapter.enrich).not.toHaveBeenCalled();
    expect(dbMocks.persistEnrichmentSuccess).not.toHaveBeenCalled();
    expect(dbMocks.persistEnrichmentTerminalStatus).not.toHaveBeenCalled();
  });

  it("aligns recoverable output failures with the 60s TPM window, preserves longer Retry-After, and blocks unbudgeted retries inside the exhausted window", async () => {
    const TPM_CAP = 6_400;
    let windowTokensUsed = 0;
    let nowSec = 0;
    const resetWindowIfNeeded = () => {
      if (nowSec >= 60) {
        windowTokensUsed = 0;
        nowSec = 0;
      }
    };

    dbMocks.reserveAiBudget.mockImplementation(async (_pool, _userId, limits) => {
      resetWindowIfNeeded();
      const needed = limits.estimatedTokens as number;
      if (windowTokensUsed + needed > TPM_CAP) return "global_tpm_limit";
      windowTokensUsed += needed;
      return "admitted";
    });

    const adapter: AiEnrichmentAdapter = {
      provider: "groq",
      model: "openai/gpt-oss-20b",
      isEnabled: true,
      isSynthetic: false,
      enrich: vi
        .fn()
        .mockResolvedValueOnce({
          ok: false,
          code: "PROVIDER_OUTPUT_TRUNCATED",
          retryable: true,
          httpStatus: 200,
          finishReason: "length",
          durationMs: 400,
        })
        .mockResolvedValueOnce({
          ok: false,
          code: "INVALID_AI_OUTPUT",
          retryable: true,
          retryAfterMs: 120_000,
          httpStatus: 400,
          providerErrorCode: "json_validate_failed",
          validationCategory: "provider_json_validate_failed",
          durationMs: 300,
        })
        .mockResolvedValueOnce({
          ok: true,
          provider: "groq",
          model: "openai/gpt-oss-20b",
          isSynthetic: false,
          rawJsonText: VALID_JSON,
          finishReason: "stop",
          responseBytes: Buffer.byteLength(VALID_JSON, "utf8"),
          usage: {
            promptTokens: 400,
            completionTokens: 160,
            reasoningTokens: 30,
            totalTokens: 560,
          },
          durationMs: 310,
        }),
    };

    const handler = createEnrichmentHandler({
      pool: {} as Pool,
      workerId: "w-test",
      logger: makeLogger().logger,
      adapter,
      globalTpmLimit: TPM_CAP,
      todayUtcIso: () => "2026-12-29",
    });

    // Simulate competing usage filling remaining window so attempt 1 exhausts the 6,400 TPM cap
    windowTokensUsed = 3_400;

    // Attempt 1 hits recoverable PROVIDER_OUTPUT_TRUNCATED -> must schedule >= 60,000 ms retry delay
    let err1: unknown;
    try {
      await handler(makeCtx({ attemptCount: 1, maxAttempts: 3 }));
    } catch (e) {
      err1 = e;
    }
    expect(err1).toBeInstanceOf(TransientJobError);
    expect((err1 as TransientJobError).code).toBe("PROVIDER_OUTPUT_TRUNCATED");
    expect((err1 as TransientJobError).retryAfterMs).toBe(60_000);
    expect(adapter.enrich).toHaveBeenCalledTimes(1);

    // Immediate retry inside the same 60s window MUST be denied by quota with ZERO provider calls
    let errDenied: unknown;
    try {
      await handler(makeCtx({ attemptCount: 2, maxAttempts: 3 }));
    } catch (e) {
      errDenied = e;
    }
    expect(errDenied).toBeInstanceOf(TransientJobError);
    expect((errDenied as TransientJobError).code).toBe("GLOBAL_TPM_LIMIT");
    expect(adapter.enrich).toHaveBeenCalledTimes(1);

    // Advance into the next 60s TPM window: longer provider Retry-After (120s) is preserved
    nowSec = 60;
    let err2: unknown;
    try {
      await handler(makeCtx({ attemptCount: 2, maxAttempts: 3 }));
    } catch (e) {
      err2 = e;
    }
    expect(err2).toBeInstanceOf(TransientJobError);
    expect((err2 as TransientJobError).code).toBe("INVALID_AI_OUTPUT");
    expect((err2 as TransientJobError).retryAfterMs).toBe(120_000);
    expect(adapter.enrich).toHaveBeenCalledTimes(2);

    // Next window retry succeeds cleanly with fresh reservation
    nowSec = 120;
    await expect(handler(makeCtx({ attemptCount: 3, maxAttempts: 3 }))).resolves.toBeUndefined();
    expect(adapter.enrich).toHaveBeenCalledTimes(3);
    expect(dbMocks.reserveAiBudget).toHaveBeenCalledTimes(4);
    expect(dbMocks.persistEnrichmentSuccess).toHaveBeenCalledTimes(1);
  });
});
