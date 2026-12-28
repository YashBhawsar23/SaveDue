import { describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { PermanentJobError, TransientJobError } from "../errors.js";
import type { JobHandlerContext } from "../registry.js";
import { MemoryReminderEmailAdapter } from "./email-adapter.js";

const mockReserve = vi.fn();
const mockGetEmailContext = vi.fn();
const mockFinalize = vi.fn();

vi.mock("@saved-resources/database", () => ({
  deliverInAppNotification: vi.fn(),
  reserveEmailDelivery: (...args: unknown[]) => mockReserve(...args),
  getReminderEmailContext: (...args: unknown[]) => mockGetEmailContext(...args),
  finalizeEmailDelivery: (...args: unknown[]) => mockFinalize(...args),
}));

import { createEmailNotificationHandler } from "./handler.js";

const SAMPLE_CTX: JobHandlerContext = {
  job: {
    id: "11111111-1111-4111-8111-111111111111",
    userId: "user-1",
    resourceId: "22222222-2222-4222-8222-222222222222",
    jobType: "reminder.send_email",
    status: "running",
    runAt: new Date(),
    requestedRunAt: null,
    requestScheduleKind: "immediate",
    createdAt: new Date(),
    updatedAt: new Date(),
    attemptCount: 1,
    maxAttempts: 5,
    leaseToken: "33333333-3333-4333-8333-333333333333",
    leaseOwner: "w-test",
    leaseExpiresAt: new Date(Date.now() + 30_000),
    lastAttemptAt: new Date(),
    completedAt: null,
    idempotencyKey: "reminder:44444444-4444-4444-8444-444444444444:1800000000000:email",
    lastErrorCode: null,
    payload: {
      reminderId: "44444444-4444-4444-8444-444444444444",
      reminderVersion: 1,
      dueAtEpochMs: 1800000000000,
      channel: "email",
      deliveryId: "55555555-5555-4555-8555-555555555555",
    },
  },
  signal: new AbortController().signal,
  deadlineMs: Date.now() + 10_000,
  nowMs: () => Date.now(),
  remainingDeadlineMs: () => 10_000,
  isLeaseLost: () => false,
  renewLeaseNow: async () => true,
  assertLeaseHeld: () => {},
};

const silentLogger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
};

describe("Stage 12-R2 email notification handler guardrails", () => {
  it("FIX-S12R2-02: never sends outbound email on max_attempts_exhausted or retry_not_due", async () => {
    const adapter = new MemoryReminderEmailAdapter();
    const handler = createEmailNotificationHandler({
      pool: {} as Pool,
      workerId: "w-test",
      logger: silentLogger,
      adapter,
      appPublicOrigin: "https://savedue.example.invalid",
      globalHourlyLimit: 100,
      globalDailyLimit: 100,
      perUserDailyLimit: 100,
    });

    // 1. Exhausted delivery -> PermanentJobError, zero outbound emails
    mockReserve.mockResolvedValueOnce({
      outcome: "max_attempts_exhausted",
      reasonCode: "MAX_ATTEMPTS_EXHAUSTED",
    });
    await expect(handler(SAMPLE_CTX)).rejects.toBeInstanceOf(PermanentJobError);
    expect(adapter.messages).toHaveLength(0);

    // 2. Premature retry -> TransientJobError carrying retryAfterMs, zero outbound emails
    mockReserve.mockResolvedValueOnce({
      outcome: "retry_not_due",
      reasonCode: "RETRY_NOT_DUE_YET",
      retryAfterMs: 45_000,
    });
    await expect(handler(SAMPLE_CTX)).rejects.toMatchObject({
      name: "TransientJobError",
      code: "RETRY_NOT_DUE_YET",
      retryAfterMs: 45_000,
    });
    expect(adapter.messages).toHaveLength(0);

    // 3. Premature quota deferral -> returns cleanly (no queue retry burned), zero outbound emails
    mockReserve.mockResolvedValueOnce({
      outcome: "retry_not_due",
      reasonCode: "QUOTA_DEFERRED_NOT_DUE",
      retryAfterMs: 60_000,
    });
    await expect(handler(SAMPLE_CTX)).resolves.toBeUndefined();
    expect(adapter.messages).toHaveLength(0);
    expect(TransientJobError).toBeDefined();
  });

  it("FIX-S12R2-02: throws PermanentJobError when final definitive retryable_failure reaches maxAttempts", async () => {
    const spyAdapter = {
      providerName: "spy",
      isEnabled: true,
      send: vi.fn(async () => ({
        outcome: "retryable_failure" as const,
        errorCode: "PROVIDER_RATE_LIMITED",
        retryAfterMs: 5_000,
      })),
    };
    const handler = createEmailNotificationHandler({
      pool: {} as Pool,
      workerId: "w-test",
      logger: silentLogger,
      adapter: spyAdapter,
      appPublicOrigin: "https://savedue.example.invalid",
      globalHourlyLimit: 100,
      globalDailyLimit: 100,
      perUserDailyLimit: 100,
    });

    mockReserve.mockResolvedValueOnce({
      outcome: "reserved",
      fenceToken: "66666666-6666-4666-8666-666666666666",
      recipientEmail: "alice@example.invalid",
      dueAt: new Date("2027-01-01T00:00:00.000Z"),
      scheduledTimezone: "UTC",
      attemptCount: 2,
      maxAttempts: 2,
      occurrenceKey: "reminder:44444444-4444-4444-8444-444444444444:1800000000000:email",
    });
    mockGetEmailContext.mockResolvedValueOnce({
      found: true,
      context: {
        resourceId: "22222222-2222-4222-8222-222222222222",
        userTitle: "Saved Accessibility Guide",
        userDescription: "Key checklist items for WCAG 2.2 AA.",
        normalisedUrl: "https://example.org/wcag?secret=CANARY_QUERY",
        sourceHost: "example.org",
        extractedTitle: null,
        extractedDescription: null,
      },
    });
    mockFinalize.mockResolvedValueOnce(true);

    await expect(handler(SAMPLE_CTX)).rejects.toBeInstanceOf(PermanentJobError);
    expect(spyAdapter.send).toHaveBeenCalledTimes(1);
    const sentArg = spyAdapter.send.mock.calls[0]?.[0] as {
      subject: string;
      text: string;
      html: string;
    };
    expect(sentArg.subject).toBe("[SaveDue] You have a reminder due");
    expect(sentArg.text).toContain("Saved Accessibility Guide");
    expect(sentArg.text).not.toContain("CANARY_QUERY");
    expect(sentArg.html).toContain("Saved Accessibility Guide");
    expect(sentArg.html).not.toContain("CANARY_QUERY");
    expect(mockFinalize).toHaveBeenCalledTimes(1);
  });

  it("suppresses without sending when resource context is unavailable and never logs sensitive content", async () => {
    const adapter = new MemoryReminderEmailAdapter();
    const logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    const handler = createEmailNotificationHandler({
      pool: {} as Pool,
      workerId: "w-test",
      logger,
      adapter,
      appPublicOrigin: "https://savedue.example.invalid",
      globalHourlyLimit: 100,
      globalDailyLimit: 100,
      perUserDailyLimit: 100,
    });

    mockReserve.mockResolvedValueOnce({
      outcome: "reserved",
      fenceToken: "77777777-7777-4777-8777-777777777777",
      recipientEmail: "alice@example.invalid",
      dueAt: new Date("2027-01-01T00:00:00.000Z"),
      scheduledTimezone: "UTC",
      attemptCount: 1,
      maxAttempts: 5,
      occurrenceKey: "reminder:44444444-4444-4444-8444-444444444444:1800000000000:email",
    });
    mockGetEmailContext.mockResolvedValueOnce({ found: false });
    mockFinalize.mockResolvedValueOnce(true);

    await expect(handler(SAMPLE_CTX)).resolves.toBeUndefined();
    expect(adapter.messages).toHaveLength(0);
    expect(mockFinalize).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        outcome: "suppressed",
        errorCode: "RESOURCE_CONTEXT_UNAVAILABLE",
      }),
      expect.anything(),
    );

    // Ensure logs never emit unsubscribe tokens or saved titles/descriptions.
    mockReserve.mockResolvedValueOnce({
      outcome: "reserved",
      fenceToken: "88888888-8888-4888-8888-888888888888",
      recipientEmail: "alice@example.invalid",
      dueAt: new Date("2027-01-01T00:00:00.000Z"),
      scheduledTimezone: "UTC",
      attemptCount: 1,
      maxAttempts: 5,
      occurrenceKey: "reminder:44444444-4444-4444-8444-444444444444:1800000000000:email",
    });
    mockGetEmailContext.mockResolvedValueOnce({
      found: true,
      context: {
        resourceId: "22222222-2222-4222-8222-222222222222",
        userTitle: "LOG_CANARY_TITLE_XYZ",
        userDescription: "LOG_CANARY_DESC_XYZ",
        normalisedUrl: "https://example.org/secret?k=LOG_CANARY_QUERY_XYZ",
        sourceHost: "example.org",
        extractedTitle: null,
        extractedDescription: null,
      },
    });
    mockFinalize.mockResolvedValueOnce(true);
    logger.info.mockClear();

    await expect(handler(SAMPLE_CTX)).resolves.toBeUndefined();
    expect(adapter.messages).toHaveLength(1);
    const allLogs = JSON.stringify([
      ...logger.debug.mock.calls,
      ...logger.info.mock.calls,
      ...logger.warn.mock.calls,
      ...logger.error.mock.calls,
    ]);
    expect(allLogs).not.toContain("LOG_CANARY_TITLE_XYZ");
    expect(allLogs).not.toContain("LOG_CANARY_DESC_XYZ");
    expect(allLogs).not.toContain("LOG_CANARY_QUERY_XYZ");
    const sentToken = new URL(adapter.messages[0]!.unsubscribeUrl).searchParams.get("token")!;
    expect(allLogs).not.toContain(sentToken);
    expect(mockGetEmailContext).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        expectedRecipientEmail: "alice@example.invalid",
      }),
      expect.anything(),
    );
  });

  it("finalizes transient context lookup failure, retries cleanly, and handles exhausted attempts", async () => {
    const adapter = new MemoryReminderEmailAdapter();
    const logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    const handler = createEmailNotificationHandler({
      pool: {} as Pool,
      workerId: "w-test",
      logger,
      adapter,
      appPublicOrigin: "https://savedue.example.invalid",
      globalHourlyLimit: 100,
      globalDailyLimit: 100,
      perUserDailyLimit: 100,
      retryBaseDelayMs: 5_000,
      retryJitterRatio: 0,
    });

    const baseReservation = {
      outcome: "reserved" as const,
      fenceToken: "99999999-9999-4999-8999-999999999999",
      recipientEmail: "alice@example.invalid",
      dueAt: new Date("2027-01-01T00:00:00.000Z"),
      scheduledTimezone: "UTC",
      attemptCount: 1,
      maxAttempts: 3,
      occurrenceKey: "reminder:44444444-4444-4444-8444-444444444444:1800000000000:email",
    };

    // 1. Transient lookup error -> finalized as retryable_failure with backoff, zero sends, no secret leaked.
    mockReserve.mockResolvedValueOnce(baseReservation);
    mockGetEmailContext.mockRejectedValueOnce(
      Object.assign(new Error("DB_CANARY_SECRET_TITLE connection reset"), { code: "08006" }),
    );
    mockFinalize.mockResolvedValueOnce(true);

    await expect(handler(SAMPLE_CTX)).rejects.toMatchObject({
      name: "TransientJobError",
      code: "CONTEXT_LOOKUP_FAILED",
      retryAfterMs: 5_000,
    });
    expect(adapter.messages).toHaveLength(0);
    expect(mockFinalize).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        fenceToken: baseReservation.fenceToken,
        outcome: "retryable_failure",
        errorCode: "CONTEXT_LOOKUP_FAILED",
        retryDelayMs: 5_000,
      }),
      expect.anything(),
    );
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain("DB_CANARY_SECRET_TITLE");

    // 2. Subsequent retry succeeds cleanly with exactly one email sent.
    mockReserve.mockResolvedValueOnce({ ...baseReservation, attemptCount: 2 });
    mockGetEmailContext.mockResolvedValueOnce({
      found: true,
      context: {
        resourceId: "22222222-2222-4222-8222-222222222222",
        userTitle: "Recovered Guide",
        userDescription: "Retry succeeded.",
        normalisedUrl: "https://example.org/recovered",
        sourceHost: "example.org",
        extractedTitle: null,
        extractedDescription: null,
      },
    });
    mockFinalize.mockResolvedValueOnce(true);

    await expect(handler(SAMPLE_CTX)).resolves.toBeUndefined();
    expect(adapter.messages).toHaveLength(1);

    // 3. Transient lookup error on final attempt -> PermanentJobError, still finalized cleanly.
    mockReserve.mockResolvedValueOnce({ ...baseReservation, attemptCount: 3, maxAttempts: 3 });
    mockGetEmailContext.mockRejectedValueOnce(new Error("timeout"));
    mockFinalize.mockResolvedValueOnce(true);

    await expect(handler(SAMPLE_CTX)).rejects.toBeInstanceOf(PermanentJobError);
    expect(adapter.messages).toHaveLength(1);
    expect(mockFinalize).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        outcome: "retryable_failure",
        errorCode: "CONTEXT_LOOKUP_FAILED",
      }),
      expect.anything(),
    );
  });

  it("finalizes permanent lookup error, template composition failure, cancellation, lost fences, and ambiguous sends safely", async () => {
    const adapter = new MemoryReminderEmailAdapter();
    const baseDeps = {
      pool: {} as Pool,
      workerId: "w-test",
      logger: silentLogger,
      adapter,
      appPublicOrigin: "https://savedue.example.invalid",
      globalHourlyLimit: 100,
      globalDailyLimit: 100,
      perUserDailyLimit: 100,
    };
    const handler = createEmailNotificationHandler(baseDeps);
    const makeReservation = (fenceToken: string) => ({
      outcome: "reserved" as const,
      fenceToken,
      recipientEmail: "alice@example.invalid",
      dueAt: new Date("2027-01-01T00:00:00.000Z"),
      scheduledTimezone: "UTC",
      attemptCount: 1,
      maxAttempts: 5,
      occurrenceKey: "reminder:44444444-4444-4444-8444-444444444444:1800000000000:email",
    });

    // 1. Permanent PostgreSQL error during context lookup (42501 permission denied).
    mockReserve.mockResolvedValueOnce(makeReservation("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"));
    mockGetEmailContext.mockRejectedValueOnce(
      Object.assign(new Error("permission denied"), { code: "42501" }),
    );
    mockFinalize.mockResolvedValueOnce(true);
    await expect(handler(SAMPLE_CTX)).rejects.toMatchObject({
      name: "PermanentJobError",
      code: "CONTEXT_LOOKUP_PERMANENT_ERROR",
    });
    expect(mockFinalize).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        outcome: "permanent_failure",
        errorCode: "CONTEXT_LOOKUP_PERMANENT_ERROR",
      }),
      expect.anything(),
    );

    // 2. Deterministic template composition failure (invalid resourceId/origin before send).
    const badOriginHandler = createEmailNotificationHandler({
      ...baseDeps,
      appPublicOrigin: "not-a-valid-url",
    });
    mockReserve.mockResolvedValueOnce(makeReservation("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"));
    mockGetEmailContext.mockResolvedValueOnce({
      found: true,
      context: {
        resourceId: "22222222-2222-4222-8222-222222222222",
        userTitle: "Test",
        userDescription: null,
        normalisedUrl: "https://example.org",
        sourceHost: "example.org",
        extractedTitle: null,
        extractedDescription: null,
      },
    });
    mockFinalize.mockResolvedValueOnce(true);
    await expect(badOriginHandler(SAMPLE_CTX)).rejects.toMatchObject({
      name: "PermanentJobError",
      code: "TEMPLATE_COMPOSITION_FAILED",
    });
    expect(mockFinalize).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        outcome: "permanent_failure",
        errorCode: "TEMPLATE_COMPOSITION_FAILED",
      }),
      expect.anything(),
    );

    // 3. Cancellation during lookup -> ABORTED_BEFORE_SEND without passing aborted signal to finalize.
    const abortCtrl = new AbortController();
    mockReserve.mockResolvedValueOnce(makeReservation("cccccccc-cccc-4ccc-8ccc-cccccccccccc"));
    mockGetEmailContext.mockImplementationOnce(async () => {
      abortCtrl.abort();
      throw new Error("aborted");
    });
    mockFinalize.mockResolvedValueOnce(true);
    await expect(handler({ ...SAMPLE_CTX, signal: abortCtrl.signal })).rejects.toMatchObject({
      name: "TransientJobError",
      code: "ABORTED_BEFORE_SEND",
    });
    const finalizeOpts = mockFinalize.mock.calls.at(-1)?.[3] as
      { signal?: AbortSignal } | undefined;
    expect(finalizeOpts?.signal).toBeUndefined();

    // 4. Lost fence during pre-send failure finalization -> FINALIZE_FENCE_LOST, zero sends.
    mockReserve.mockResolvedValueOnce(makeReservation("dddddddd-dddd-4ddd-8ddd-dddddddddddd"));
    mockGetEmailContext.mockRejectedValueOnce(new Error("db hiccup"));
    mockFinalize.mockResolvedValueOnce(false);
    await expect(handler(SAMPLE_CTX)).rejects.toMatchObject({
      name: "TransientJobError",
      code: "FINALIZE_FENCE_LOST",
    });

    // 5. Ambiguous provider send outcome stays halted as PermanentJobError.
    const ambiguousAdapter = {
      providerName: "spy",
      isEnabled: true,
      send: vi.fn(async () => ({
        outcome: "ambiguous" as const,
        errorCode: "PROVIDER_TIMEOUT_AFTER_SUBMIT",
      })),
    };
    const ambiguousHandler = createEmailNotificationHandler({
      ...baseDeps,
      adapter: ambiguousAdapter,
    });
    mockReserve.mockResolvedValueOnce(makeReservation("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"));
    mockGetEmailContext.mockResolvedValueOnce({
      found: true,
      context: {
        resourceId: "22222222-2222-4222-8222-222222222222",
        userTitle: "Test",
        userDescription: null,
        normalisedUrl: "https://example.org",
        sourceHost: "example.org",
        extractedTitle: null,
        extractedDescription: null,
      },
    });
    mockFinalize.mockResolvedValueOnce(true);
    await expect(ambiguousHandler(SAMPLE_CTX)).rejects.toMatchObject({
      name: "PermanentJobError",
      code: "PROVIDER_TIMEOUT_AFTER_SUBMIT",
    });
    expect(adapter.messages).toHaveLength(0);
    expect(ambiguousAdapter.send).toHaveBeenCalledTimes(1);
    expect(mockFinalize).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        outcome: "ambiguous",
        errorCode: "PROVIDER_TIMEOUT_AFTER_SUBMIT",
      }),
      expect.anything(),
    );
  });
});
