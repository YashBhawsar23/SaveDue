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
  });
});
