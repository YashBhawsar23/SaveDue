import { randomUUID } from "node:crypto";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import {
  NOTIFICATION_EMAIL_JOB_TYPE,
  NOTIFICATION_IN_APP_JOB_TYPE,
  buildReminderEmailTemplate,
  notificationJobPayloadSchema,
} from "@saved-resources/shared";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createVerifiedTestDbGuard } from "../../../tests/support/verified-test-db.js";
import {
  runPreLockedMigrationsDown,
  runPreLockedMigrationsUp,
} from "../../../tests/support/migration-rollback.js";
import {
  assertSameTestDatabaseTarget,
  checkDatabaseReadiness,
  claimJobs,
  cleanupExpiredUnsubscribeTokens,
  cleanupOldNotificationQuotas,
  cleanupTerminalJobs,
  closeDatabasePool,
  completeJobSucceeded,
  createDatabasePool,
  deliverInAppNotification,
  discoverDueReminders,
  failJobAttempt,
  finalizeEmailDelivery,
  getReminderEmailContext,
  hashUnsubscribeToken,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  loadTestWorkerDatabaseConfig,
  parseEffectiveConnectionTarget,
  QueueOperationDeadlineError,
  reserveEmailDelivery,
  runMigrationsDown,
  runMigrationsUp,
  verifyConnectedDatabaseIdentity,
  withUserTransaction,
} from "@saved-resources/database";
import { buildApp } from "./app.js";
import { loadApiConfig } from "./config.js";
import { createEmailAdapter } from "./email.js";

loadScopedEnvFile(".env.test");
const devEnvCheck: NodeJS.ProcessEnv = {
  ...readScopedEnvFile(".env"),
  ...readScopedEnvFile(".env.migrate"),
  ...readScopedEnvFile(".env.worker"),
  ...process.env,
};
const testDbConfig = loadTestDatabaseConfig(process.env, devEnvCheck);
const testMigrationUrl = loadTestMigrationDatabaseUrl(process.env, devEnvCheck);
const testWorkerConfig = loadTestWorkerDatabaseConfig(process.env, devEnvCheck);
assertSameTestDatabaseTarget(testDbConfig.connectionString, testMigrationUrl);

const expectedRuntime = parseEffectiveConnectionTarget(testDbConfig.connectionString);
const expectedMig = parseEffectiveConnectionTarget(testMigrationUrl);
const expectedWorker = parseEffectiveConnectionTarget(testWorkerConfig.connectionString);

const ORIGIN = "http://127.0.0.1:5173";
const PASS_A = "Stage12_Pass_Alpha_#121";
const PASS_B = "Stage12_Pass_Beta_#122";

function futureLocal(daysAhead = 5, hour = 10, minute = 0) {
  const d = new Date(Date.now() + daysAhead * 86_400_000);
  return {
    localDate: d.toISOString().slice(0, 10),
    localTime: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
    expectedTimezone: "UTC",
  };
}

describe("Stage 12 — Notifications, email delivery, concurrency, quotas & unsubscribe (real PostgreSQL 18.6)", () => {
  let pool: Pool;
  let workerPool: Pool;
  let migPool: Pool;
  let app: FastifyInstance;
  const dbGuard = createVerifiedTestDbGuard();
  const capturedAuthEmails: Array<{ to: string; actionUrl?: string | undefined }> = [];

  const clearData = async () => {
    dbGuard.assertVerified();
    await pool.query("DELETE FROM app.users WHERE email LIKE 's12-%@example.invalid'");
    await pool.query("DELETE FROM app.users WHERE id LIKE 's12-fair-%'");
    await migPool.query("DELETE FROM app.email_delivery_quotas");
  };

  const getSetCookie = (res: { headers: Record<string, unknown> }): string => {
    const raw = res.headers["set-cookie"];
    if (Array.isArray(raw)) return raw.map((c) => String(c).split(";")[0]).join("; ");
    return raw ? (String(raw).split(";")[0] ?? "") : "";
  };

  async function registerVerifySignIn(name: string, email: string, password: string) {
    const signUp = await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: ORIGIN },
      payload: { name, email, password, callbackURL: "/verify-email?verified=true" },
    });
    expect(signUp.statusCode).toBe(200);
    const verifyMsg = [...capturedAuthEmails].reverse().find((m) => m.to === email);
    const token = new URL(verifyMsg!.actionUrl!).searchParams.get("token");
    await app.inject({
      method: "GET",
      url: `/api/auth/verify-email?token=${encodeURIComponent(token!)}&callbackURL=/verify-email?verified=true`,
    });
    const signIn = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: ORIGIN },
      payload: { email, password },
    });
    expect(signIn.statusCode).toBe(200);
    const cookie = getSetCookie(signIn);
    const me = await app.inject({ method: "GET", url: "/api/me", headers: { cookie } });
    expect(me.statusCode).toBe(200);
    return { cookie, userId: (me.json() as { user: { id: string } }).user.id };
  }

  async function makeDue(userId: string, reminderId: string, secondsAgo = 120) {
    await withUserTransaction(pool, userId, (tx) =>
      tx.query(
        `UPDATE app.reminders
         SET due_at = date_trunc('milliseconds', clock_timestamp()) - make_interval(secs => $2)
         WHERE user_id = $1 AND id = $3`,
        [userId, secondsAgo, reminderId],
      ),
    );
  }

  beforeAll(async () => {
    const acquired = await dbGuard.verifyAndAcquire({
      createRuntimePool: () =>
        createDatabasePool(testDbConfig, { applicationName: "sr-s12-api-test" }),
      createMigrationPool: () =>
        createDatabasePool(
          { ...testDbConfig, connectionString: testMigrationUrl },
          { applicationName: "sr-s12-mig-test" },
        ),
      expectedRuntime,
      expectedMigration: expectedMig,
      verifyIdentity: verifyConnectedDatabaseIdentity,
      closePool: closeDatabasePool,
    });
    pool = acquired.runtimePool;
    await runMigrationsUp({ databaseUrl: testMigrationUrl });

    migPool = createDatabasePool(
      { ...testDbConfig, connectionString: testMigrationUrl },
      { applicationName: "sr-s12-mig-query" },
    );
    await verifyConnectedDatabaseIdentity(migPool, {
      expectedDatabase: expectedMig.database,
      expectedRole: expectedMig.username,
      requireRestricted: true,
    });

    workerPool = createDatabasePool(testWorkerConfig, { applicationName: "sr-s12-worker-test" });
    await verifyConnectedDatabaseIdentity(workerPool, {
      expectedDatabase: expectedWorker.database,
      expectedRole: expectedWorker.username,
      requireRestricted: true,
    });

    const baseEmail = createEmailAdapter({ nodeEnv: "test", mode: "memory" });
    app = await buildApp(
      loadApiConfig({
        NODE_ENV: "test",
        API_HOST: "127.0.0.1",
        API_PORT: "3001",
        LOG_LEVEL: "silent",
        DATABASE_URL: testDbConfig.connectionString,
        BETTER_AUTH_SECRET: "stage12_integration_secret_value_0123456789abcdef",
        APP_PUBLIC_ORIGIN: ORIGIN,
        API_PUBLIC_ORIGIN: ORIGIN,
        AUTH_RATE_LIMIT_ENABLED: "false",
        EMAIL_TRANSPORT: "memory",
        RESOURCE_RATE_LIMIT_WRITE_MAX: "500",
        RESOURCE_RATE_LIMIT_READ_MAX: "500",
      }),
      {
        databasePool: pool,
        emailAdapter: {
          ...baseEmail,
          async send(message) {
            capturedAuthEmails.push({
              to: message.to,
              ...(message.actionUrl ? { actionUrl: message.actionUrl } : {}),
            });
            return { delivered: true, transport: "test-capture" };
          },
        },
      },
    );
    await clearData();
  });

  afterAll(async () => {
    await dbGuard.cleanup({
      closeResources: async () => {
        if (app) await app.close();
        if (workerPool) await closeDatabasePool(workerPool);
      },
      destructiveCleanup: clearData,
    });
    if (migPool) await closeDatabasePool(migPool);
  });

  it("handles basic lifecycle, email opt-in default, read state, unread count, and reminder independence", async () => {
    await clearData();
    const alice = await registerVerifySignIn("Alice Basic", "s12-basic@example.invalid", PASS_A);

    // Default prefs: in-app ON, email OPT-IN OFF.
    const prefs = (
      await app.inject({
        method: "GET",
        url: "/api/notifications/preferences",
        headers: { cookie: alice.cookie },
      })
    ).json();
    expect(prefs.inAppRemindersEnabled).toBe(true);
    expect(prefs.emailRemindersEnabled).toBe(false);

    const created = (
      await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: {
          url: "https://example.com/s12-basic?secret=do_not_leak",
          title: "Important Spec",
          note: "Super secret private note",
          reminder: futureLocal(3),
        },
      })
    ).json();

    // Future reminder MUST NOT dispatch prematurely.
    const futureDisc = await discoverDueReminders(workerPool, {
      batchSize: 10,
      emailEnabled: true,
    });
    expect(futureDisc.discoveredInApp).toBe(0);
    expect(futureDisc.discoveredEmail).toBe(0);

    // Move reminder due & discover -> 1 in-app job, 0 email jobs (email opted out!).
    await makeDue(alice.userId, created.activeReminder.id);
    const dueDisc = await discoverDueReminders(workerPool, { batchSize: 10, emailEnabled: true });
    expect(dueDisc.discoveredInApp).toBe(1);
    expect(dueDisc.discoveredEmail).toBe(0);

    // Verify queue payload leaks ZERO private notes, saved URLs, or emails.
    const jobs = await claimJobs(workerPool, {
      workerId: "s12-w1",
      batchSize: 10,
      leaseDurationMs: 30_000,
      supportedJobTypes: [NOTIFICATION_IN_APP_JOB_TYPE],
    });
    expect(jobs).toHaveLength(1);
    const job = jobs[0]!;
    const rawPayloadStr = JSON.stringify(job.payload);
    expect(rawPayloadStr).not.toContain("do_not_leak");
    expect(rawPayloadStr).not.toContain("Super secret");
    expect(rawPayloadStr).not.toContain("s12-basic@example.invalid");

    const payload = notificationJobPayloadSchema.parse(job.payload);
    const fence = { jobId: job.id, leaseToken: job.leaseToken, workerId: "s12-w1" };
    const delivered = await deliverInAppNotification(workerPool, fence, payload);
    expect(delivered.outcome).toBe("accepted");
    expect(await completeJobSucceeded(workerPool, fence)).toBe(true);

    // API shows 1 unread notification & accurate unread count.
    const list = (
      await app.inject({
        method: "GET",
        url: "/api/notifications?view=unread",
        headers: { cookie: alice.cookie },
      })
    ).json();
    expect(list.unreadCount).toBe(1);
    expect(list.items).toHaveLength(1);
    expect(list.items[0].title).toBe("Important Spec");

    // Mark notification read -> unreadCount = 0, AND reminder remains 'scheduled'!
    const marked = (
      await app.inject({
        method: "POST",
        url: `/api/notifications/${list.items[0].id}/read`,
        headers: { cookie: alice.cookie, origin: ORIGIN },
      })
    ).json();
    expect(marked.unreadCount).toBe(0);
    expect(marked.notification.readAt).not.toBeNull();

    const remCheck = (
      await app.inject({
        method: "GET",
        url: `/api/resources/${created.id}/reminder`,
        headers: { cookie: alice.cookie },
      })
    ).json();
    expect(remCheck.reminder.status).toBe("scheduled");
  });

  it("enforces concurrent discovery/claims, survives job cleanup, prevents starvation, and halts crash-after-reserve as ambiguous", async () => {
    await clearData();
    const alice = await registerVerifySignIn("Alice Conc", "s12-conc@example.invalid", PASS_A);
    await app.inject({
      method: "PATCH",
      url: "/api/notifications/preferences",
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: { emailRemindersEnabled: true },
    });

    // Create 3 due reminders (oldest first).
    const r1 = (
      await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { url: "https://example.com/s12-c1", title: "Oldest", reminder: futureLocal(2) },
      })
    ).json();
    const r2 = (
      await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { url: "https://example.com/s12-c2", title: "Middle", reminder: futureLocal(3) },
      })
    ).json();
    const r3 = (
      await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { url: "https://example.com/s12-c3", title: "Newest", reminder: futureLocal(4) },
      })
    ).json();
    await makeDue(alice.userId, r1.activeReminder.id, 600);
    await makeDue(alice.userId, r2.activeReminder.id, 300);
    await makeDue(alice.userId, r3.activeReminder.id, 60);

    // Concurrent discovery with batchSize=1 across three reminders owned by the same user:
    // Phase 1 reads candidates without locks, then Phase 2 acquires FOR UPDATE SKIP LOCKED on
    // app.users in canonical lock order. Overlapping calls can both pick r1 and let the second
    // skip cleanly (combined total 1), or serialize and pick r1 then r2 (combined total 2).
    const [d1, d2] = await Promise.all([
      discoverDueReminders(workerPool, { batchSize: 1, emailEnabled: true }),
      discoverDueReminders(workerPool, { batchSize: 1, emailEnabled: true }),
    ]);
    for (const d of [d1, d2]) {
      expect(d.discoveredInApp).toBeGreaterThanOrEqual(0);
      expect(d.discoveredInApp).toBeLessThanOrEqual(1);
      expect(d.discoveredEmail).toBeGreaterThanOrEqual(0);
      expect(d.discoveredEmail).toBeLessThanOrEqual(1);
      expect(d.discoveredEmail).toBe(d.discoveredInApp);
    }
    const firstTotal = d1.discoveredInApp + d2.discoveredInApp;
    expect(firstTotal).toBeGreaterThanOrEqual(1);
    expect(firstTotal).toBeLessThanOrEqual(2);
    expect(d1.discoveredEmail + d2.discoveredEmail).toBe(firstTotal);

    // Next batch discovers the exact remaining reminders without starving behind already-discovered ones.
    const d3 = await discoverDueReminders(workerPool, { batchSize: 10, emailEnabled: true });
    expect(d3.discoveredInApp).toBe(3 - firstTotal);
    expect(d3.discoveredEmail).toBe(3 - firstTotal);

    // Repeated discovery finds 0 new work.
    const d4 = await discoverDueReminders(workerPool, { batchSize: 10, emailEnabled: true });
    expect(d4.discoveredInApp).toBe(0);
    expect(d4.discoveredEmail).toBe(0);

    // All 3 reminder occurrences must produce exactly 1 delivery and 1 job per eligible channel.
    const deliveryCounts = await migPool.query<{
      reminder_id: string;
      channel: string;
      cnt: string;
    }>(
      `SELECT reminder_id, channel, count(*)::text AS cnt
       FROM app.notification_deliveries
       WHERE user_id = $1
       GROUP BY reminder_id, channel`,
      [alice.userId],
    );
    expect(deliveryCounts.rows).toHaveLength(6);
    for (const remId of [r1.activeReminder.id, r2.activeReminder.id, r3.activeReminder.id]) {
      for (const channel of ["in_app", "email"]) {
        const row = deliveryCounts.rows.find(
          (x) => x.reminder_id === remId && x.channel === channel,
        );
        expect(row?.cnt).toBe("1");
      }
    }
    const jobCounts = await migPool.query<{
      resource_id: string;
      job_type: string;
      cnt: string;
    }>(
      `SELECT resource_id, job_type, count(*)::text AS cnt
       FROM app.background_jobs
       WHERE user_id = $1
         AND job_type IN ($2, $3)
       GROUP BY resource_id, job_type`,
      [alice.userId, NOTIFICATION_IN_APP_JOB_TYPE, NOTIFICATION_EMAIL_JOB_TYPE],
    );
    expect(jobCounts.rows).toHaveLength(6);
    for (const resId of [r1.id, r2.id, r3.id]) {
      for (const jobType of [NOTIFICATION_IN_APP_JOB_TYPE, NOTIFICATION_EMAIL_JOB_TYPE]) {
        const row = jobCounts.rows.find((x) => x.resource_id === resId && x.job_type === jobType);
        expect(row?.cnt).toBe("1");
      }
    }

    // Concurrent worker claims never double-claim the same job.
    const [c1, c2] = await Promise.all([
      claimJobs(workerPool, {
        workerId: "wA",
        batchSize: 10,
        leaseDurationMs: 30_000,
        supportedJobTypes: [NOTIFICATION_IN_APP_JOB_TYPE],
      }),
      claimJobs(workerPool, {
        workerId: "wB",
        batchSize: 10,
        leaseDurationMs: 30_000,
        supportedJobTypes: [NOTIFICATION_IN_APP_JOB_TYPE],
      }),
    ]);
    const claimedIds = [...c1, ...c2].map((j) => j.id);
    expect(claimedIds).toHaveLength(3);
    expect(new Set(claimedIds).size).toBe(3);

    // Deliver all 3 in-app jobs & complete them.
    for (const j of [...c1, ...c2]) {
      const f = { jobId: j.id, leaseToken: j.leaseToken, workerId: j.leaseOwner ?? "wA" };
      const p = notificationJobPayloadSchema.parse(j.payload);
      expect((await deliverInAppNotification(workerPool, f, p)).outcome).toBe("accepted");
      expect(await completeJobSucceeded(workerPool, f)).toBe(true);
    }

    // Age & clean up succeeded background_jobs rows, then re-run discovery -> ZERO duplicates!
    await migPool.query(
      `UPDATE app.background_jobs SET completed_at = now() - interval '30 days' WHERE status = 'succeeded'`,
    );
    expect(
      await cleanupTerminalJobs(workerPool, { olderThanMs: 7 * 86_400_000, batchSize: 50 }),
    ).toBe(3);
    const afterCleanupDisc = await discoverDueReminders(workerPool, {
      batchSize: 10,
      emailEnabled: true,
    });
    expect(afterCleanupDisc.discoveredInApp).toBe(0);

    // Simulate worker crash AFTER reserve_email_delivery -> second attempt MUST halt as ambiguous!
    const emailJobs = await claimJobs(workerPool, {
      workerId: "wCrash",
      batchSize: 1,
      leaseDurationMs: 30_000,
      supportedJobTypes: [NOTIFICATION_EMAIL_JOB_TYPE],
    });
    expect(emailJobs).toHaveLength(1);
    const ej = emailJobs[0]!;
    const ef = { jobId: ej.id, leaseToken: ej.leaseToken, workerId: "wCrash" };
    const ep = notificationJobPayloadSchema.parse(ej.payload);
    const firstRes = await reserveEmailDelivery(workerPool, ef, ep, {
      globalHourlyLimit: 100,
      globalDailyLimit: 100,
      perUserDailyLimit: 50,
      providerName: "memory",
      unsubTokenHash: hashUnsubscribeToken("A".repeat(43)),
    });
    expect(firstRes.outcome).toBe("reserved");

    // Stale/wrong fence token cannot finalise.
    expect(
      await finalizeEmailDelivery(workerPool, ef, {
        deliveryId: ep.deliveryId,
        fenceToken: randomUUID(),
        outcome: "accepted",
      }),
    ).toBe(false);

    // Re-entering reserve while delivery is stuck in `processing` marks it `ambiguous` and halts!
    const afterCrash = await reserveEmailDelivery(workerPool, ef, ep, {
      globalHourlyLimit: 100,
      globalDailyLimit: 100,
      perUserDailyLimit: 50,
      providerName: "memory",
      unsubTokenHash: hashUnsubscribeToken("B".repeat(43)),
    });
    expect(afterCrash).toEqual({
      outcome: "ambiguous_halted",
      reasonCode: "WORKER_CRASH_AFTER_RESERVE",
    });

    // Mark-all-read cutoff semantics: notification created after cutoff stays unread!
    const listBefore = (
      await app.inject({
        method: "GET",
        url: "/api/notifications?view=all",
        headers: { cookie: alice.cookie },
      })
    ).json();
    expect(listBefore.items).toHaveLength(3);
    const oldestCreatedAt = listBefore.items[2].createdAt;
    const markRes = (
      await app.inject({
        method: "POST",
        url: "/api/notifications/read-all",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { cutoffAt: oldestCreatedAt },
      })
    ).json();
    expect(markRes.updatedCount).toBe(1);
    expect(markRes.unreadCount).toBe(2);
  });

  it("skips a canonically locked user row without blocking during reminder discovery and discovers oldest-first after lock release", async () => {
    await clearData();
    const alice = await registerVerifySignIn("Alice Lock", "s12-lock@example.invalid", PASS_A);
    await app.inject({
      method: "PATCH",
      url: "/api/notifications/preferences",
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: { emailRemindersEnabled: true },
    });

    const r1 = (
      await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { url: "https://example.com/s12-l1", title: "Oldest", reminder: futureLocal(2) },
      })
    ).json();
    const r2 = (
      await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { url: "https://example.com/s12-l2", title: "Middle", reminder: futureLocal(3) },
      })
    ).json();
    const r3 = (
      await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { url: "https://example.com/s12-l3", title: "Newest", reminder: futureLocal(4) },
      })
    ).json();
    await makeDue(alice.userId, r1.activeReminder.id, 600);
    await makeDue(alice.userId, r2.activeReminder.id, 300);
    await makeDue(alice.userId, r3.activeReminder.id, 60);

    const listDiscoveredDeliveries = async () => {
      const res = await migPool.query<{ reminder_id: string; channel: string }>(
        `SELECT reminder_id, channel
         FROM app.notification_deliveries
         WHERE user_id = $1
         ORDER BY reminder_id ASC, channel ASC`,
        [alice.userId],
      );
      return res.rows;
    };

    // Hold a real FOR UPDATE lock on Alice's app.users row (the canonical lock root
    // acquired with FOR UPDATE SKIP LOCKED in app.discover_due_reminders Phase 2).
    const lockClient = await pool.connect();
    try {
      await lockClient.query("BEGIN");
      await lockClient.query("SELECT set_config('app.current_user_id', $1, true)", [alice.userId]);
      const locked = await lockClient.query(`SELECT id FROM app.users WHERE id = $1 FOR UPDATE`, [
        alice.userId,
      ]);
      expect(locked.rowCount).toBe(1);

      // Must skip cleanly without blocking, timing out, or creating partial rows.
      const skipped = await discoverDueReminders(workerPool, {
        batchSize: 1,
        emailEnabled: true,
        timeoutMs: 2_000,
      });
      expect(skipped).toEqual({
        discoveredInApp: 0,
        discoveredEmail: 0,
        reopenedSuppressed: 0,
      });
      expect(await listDiscoveredDeliveries()).toHaveLength(0);
    } finally {
      await lockClient.query("ROLLBACK").catch(() => undefined);
      lockClient.release();
    }

    // After lock release, batchSize=1 must discover strictly oldest-first (r1 -> r2 -> r3)
    // with exactly one in-app and one email delivery per reminder occurrence.
    const expectedByStep = [
      [r1.activeReminder.id],
      [r1.activeReminder.id, r2.activeReminder.id],
      [r1.activeReminder.id, r2.activeReminder.id, r3.activeReminder.id],
    ];
    for (const expectedReminderIds of expectedByStep) {
      const step = await discoverDueReminders(workerPool, { batchSize: 1, emailEnabled: true });
      expect(step).toEqual({
        discoveredInApp: 1,
        discoveredEmail: 1,
        reopenedSuppressed: 0,
      });
      const rows = await listDiscoveredDeliveries();
      const expectedRows = expectedReminderIds
        .flatMap((id) => [
          { reminder_id: id, channel: "email" },
          { reminder_id: id, channel: "in_app" },
        ])
        .sort(
          (a, b) =>
            a.reminder_id.localeCompare(b.reminder_id) || a.channel.localeCompare(b.channel),
        );
      expect(rows).toEqual(expectedRows);
    }

    // Final sweep creates zero duplicates; background_jobs matches 1 per (resource, job_type).
    const repeat = await discoverDueReminders(workerPool, { batchSize: 10, emailEnabled: true });
    expect(repeat).toEqual({
      discoveredInApp: 0,
      discoveredEmail: 0,
      reopenedSuppressed: 0,
    });
    const jobRes = await migPool.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt
       FROM app.background_jobs
       WHERE user_id = $1
         AND job_type IN ($2, $3)`,
      [alice.userId, NOTIFICATION_IN_APP_JOB_TYPE, NOTIFICATION_EMAIL_JOB_TYPE],
    );
    expect(Number(jobRes.rows[0]!.cnt)).toBe(6);
  });

  it("enforces stale suppression, opt-out unsubscribe security, quotas, least-privilege DB roles, and cross-account isolation", async () => {
    await clearData();
    const alice = await registerVerifySignIn("Alice Sec", "s12-sec-a@example.invalid", PASS_A);
    const bob = await registerVerifySignIn("Bob Sec", "s12-sec-b@example.invalid", PASS_B);

    await app.inject({
      method: "PATCH",
      url: "/api/notifications/preferences",
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: { emailRemindersEnabled: true },
    });

    const res1 = (
      await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: {
          url: "https://example.com/s12-sec-1",
          title: "Alice Private",
          reminder: futureLocal(3),
        },
      })
    ).json();
    await makeDue(alice.userId, res1.activeReminder.id);
    await discoverDueReminders(workerPool, { batchSize: 10, emailEnabled: true });

    // Deliver Alice's in-app notification.
    const inAppJobs = await claimJobs(workerPool, {
      workerId: "wSec",
      batchSize: 5,
      leaseDurationMs: 30_000,
      supportedJobTypes: [NOTIFICATION_IN_APP_JOB_TYPE],
    });
    const ij = inAppJobs[0]!;
    const iFence = { jobId: ij.id, leaseToken: ij.leaseToken, workerId: "wSec" };
    await deliverInAppNotification(
      workerPool,
      iFence,
      notificationJobPayloadSchema.parse(ij.payload),
    );
    await completeJobSucceeded(workerPool, iFence);

    const aliceNotifs = (
      await app.inject({
        method: "GET",
        url: "/api/notifications?view=all",
        headers: { cookie: alice.cookie },
      })
    ).json();
    const notifId = aliceNotifs.items[0].id as string;

    // Cross-account isolation: Bob gets 404 on Alice's notification GET & mark-read!
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/notifications/${notifId}`,
          headers: { cookie: bob.cookie },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/notifications/${notifId}/read`,
          headers: { cookie: bob.cookie, origin: ORIGIN },
        })
      ).statusCode,
    ).toBe(404);

    // Reserve Alice's email with per-user daily limit = 1 and fresh unsubscribe token.
    const rawUnsub = "u".repeat(43);
    const unsubHash = hashUnsubscribeToken(rawUnsub);
    const emailJobs = await claimJobs(workerPool, {
      workerId: "wSec",
      batchSize: 5,
      leaseDurationMs: 30_000,
      supportedJobTypes: [NOTIFICATION_EMAIL_JOB_TYPE],
    });
    const ej = emailJobs[0]!;
    const ef = { jobId: ej.id, leaseToken: ej.leaseToken, workerId: "wSec" };
    const ep = notificationJobPayloadSchema.parse(ej.payload);

    // Quota exhaustion test: perUserDailyLimit = 1 succeeds on res1, blocks a second email!
    const rsv = await reserveEmailDelivery(workerPool, ef, ep, {
      globalHourlyLimit: 10,
      globalDailyLimit: 10,
      perUserDailyLimit: 1,
      providerName: "memory",
      unsubTokenHash: unsubHash,
    });
    expect(rsv.outcome).toBe("reserved");
    if (rsv.outcome === "reserved") {
      expect(
        await finalizeEmailDelivery(workerPool, ef, {
          deliveryId: ep.deliveryId,
          fenceToken: rsv.fenceToken,
          outcome: "retryable_failure",
          errorCode: "PROVIDER_RATE_LIMITED",
          retryDelayMs: 1000,
        }),
      ).toBe(true);
    }

    // Advance retry window past now (fixture-controlled timestamp, zero sleep) so reservation reaches durable quota check!
    await migPool.query(
      `UPDATE app.notification_deliveries SET next_attempt_at = clock_timestamp() - interval '1 second' WHERE id = $1`,
      [ep.deliveryId],
    );

    // Second reservation hits durable quota limit!
    const quotaHit = await reserveEmailDelivery(workerPool, ef, ep, {
      globalHourlyLimit: 10,
      globalDailyLimit: 10,
      perUserDailyLimit: 1,
      providerName: "memory",
      unsubTokenHash: hashUnsubscribeToken("v".repeat(43)),
    });
    expect(quotaHit).toMatchObject({
      outcome: "quota_limited",
      reasonCode: "USER_DAILY_QUOTA_EXCEEDED",
      retryAfterMs: expect.any(Number),
    });

    // Unsubscribe GET NEVER mutates preferences!
    const lookupRes = (
      await app.inject({
        method: "GET",
        url: `/api/notifications/unsubscribe?token=${rawUnsub}`,
      })
    ).json();
    expect(lookupRes).toEqual({ valid: true });
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/notifications/preferences",
          headers: { cookie: alice.cookie },
        })
      ).json().emailRemindersEnabled,
    ).toBe(true);

    // Unsubscribe POST confirms opt-out idempotently; invalid token returns 400 with zero enumeration.
    const unsub1 = await app.inject({
      method: "POST",
      url: "/api/notifications/unsubscribe",
      headers: { origin: ORIGIN },
      payload: { token: rawUnsub },
    });
    expect(unsub1.statusCode).toBe(200);
    const unsub2 = await app.inject({
      method: "POST",
      url: "/api/notifications/unsubscribe",
      headers: { origin: ORIGIN },
      payload: { token: rawUnsub },
    });
    expect(unsub2.statusCode).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/notifications/unsubscribe",
          headers: { origin: ORIGIN },
          payload: { token: "z".repeat(43) },
        })
      ).statusCode,
    ).toBe(400);

    // Pending retry respects newly disabled email preference!
    const suppressedAfterOptOut = await reserveEmailDelivery(workerPool, ef, ep, {
      globalHourlyLimit: 100,
      globalDailyLimit: 100,
      perUserDailyLimit: 100,
      providerName: "memory",
      unsubTokenHash: hashUnsubscribeToken("w".repeat(43)),
    });
    expect(suppressedAfterOptOut).toEqual({
      outcome: "suppressed",
      reasonCode: "PREFERENCE_DISABLED",
    });

    // Cleanup quota RPC works safely.
    expect(await cleanupOldNotificationQuotas(workerPool, 10)).toBeGreaterThanOrEqual(0);

    // Least-privilege DB role checks:
    // - app role CANNOT INSERT notifications or mutate notification_deliveries or execute worker RPCs.
    await expect(
      withUserTransaction(pool, alice.userId, (tx) =>
        tx.query(
          `INSERT INTO app.notifications (id, user_id, resource_id, reminder_id, occurrence_key, title, due_at, scheduled_timezone, reminder_version)
           VALUES ($1, $2, $3, $4, 'forge', 'Forged', now(), 'UTC', 1)`,
          [randomUUID(), alice.userId, res1.id, res1.activeReminder.id],
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      withUserTransaction(pool, alice.userId, (tx) =>
        tx.query(`UPDATE app.notification_deliveries SET status = 'accepted'`),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      pool.query(`SELECT * FROM app.discover_due_reminders(1, false, 5, 5)`),
    ).rejects.toMatchObject({
      code: "42501",
    });

    // - worker role has ZERO direct access to domain/private tables or unsubscribe RPCs.
    for (const tbl of [
      "app.notifications",
      "app.notification_deliveries",
      "app.email_delivery_quotas",
      "app.email_unsubscribe_tokens",
      "app.reminders",
      "app.users",
      "app.personal_notes",
    ]) {
      await expect(workerPool.query(`SELECT 1 FROM ${tbl} LIMIT 1`)).rejects.toMatchObject({
        code: "42501",
      });
    }
    await expect(
      workerPool.query(`SELECT app.confirm_email_unsubscribe_token($1)`, [unsubHash]),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      workerPool.query(`SELECT app.revoke_user_unsubscribe_tokens($1)`, [alice.userId]),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      pool.query(`SELECT app.cleanup_expired_unsubscribe_tokens(10)`),
    ).rejects.toMatchObject({ code: "42501" });
    expect(await cleanupExpiredUnsubscribeTokens(workerPool, 10)).toBeGreaterThanOrEqual(0);

    // Deleting resource removes notifications cleanly.
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/api/resources/${res1.id}`,
          headers: { cookie: alice.cookie, origin: ORIGIN },
        })
      ).statusCode,
    ).toBe(204);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/notifications/unread-count",
          headers: { cookie: alice.cookie },
        })
      ).json().unreadCount,
    ).toBe(0);
  });

  it("FIX-S12R-01: concurrent discovery vs reschedule, cancel, archive, and multi-worker never deadlocks (40P01)", async () => {
    await clearData();
    const alice = await registerVerifySignIn("Alice Lock", "s12-lock@example.invalid", PASS_A);
    await app.inject({
      method: "PATCH",
      url: "/api/notifications/preferences",
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: { emailRemindersEnabled: true },
    });

    const resources: Array<{ id: string; reminderId: string }> = [];
    for (let i = 0; i < 6; i += 1) {
      const r = (
        await app.inject({
          method: "POST",
          url: "/api/resources",
          headers: { cookie: alice.cookie, origin: ORIGIN },
          payload: {
            url: `https://example.com/s12-lock-${i}`,
            title: `Lock Item ${i}`,
            reminder: futureLocal(3 + i),
          },
        })
      ).json();
      resources.push({ id: r.id, reminderId: r.activeReminder.id });
      await makeDue(alice.userId, r.activeReminder.id, 120 + i * 10);
    }

    // Run concurrent discovery alongside reschedule, cancel, and archive mutations.
    const ops = [
      discoverDueReminders(workerPool, { batchSize: 10, emailEnabled: true }),
      discoverDueReminders(workerPool, { batchSize: 10, emailEnabled: true }),
      app.inject({
        method: "PATCH",
        url: `/api/resources/${resources[0]!.id}/reminder`,
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { ...futureLocal(10), expectedVersion: 1 },
      }),
      app.inject({
        method: "DELETE",
        url: `/api/resources/${resources[1]!.id}/reminder`,
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { expectedVersion: 1 },
      }),
      app.inject({
        method: "PATCH",
        url: `/api/resources/${resources[2]!.id}`,
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { status: "archived", expectedVersion: 1 },
      }),
    ];
    const results = await Promise.all(ops);
    // Final sweep ensures any skipped rows settle cleanly with zero duplicates.
    await discoverDueReminders(workerPool, { batchSize: 20, emailEnabled: true });

    const disc1 = results[0] as { discoveredInApp: number };
    const disc2 = results[1] as { discoveredInApp: number };
    expect(disc1.discoveredInApp + disc2.discoveredInApp).toBeGreaterThanOrEqual(0);

    const dupCheck = await migPool.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt
       FROM (
         SELECT user_id, occurrence_key FROM app.notification_deliveries
         GROUP BY user_id, occurrence_key HAVING count(*) > 1
       ) dups`,
    );
    expect(Number(dupCheck.rows[0]!.cnt)).toBe(0);
  });

  it("FIX-S12R-02: enforces exact identity binding, post-wait lease revalidation, and pre-expired monotonic deadlines", async () => {
    await clearData();
    const alice = await registerVerifySignIn("Alice Fence", "s12-fence@example.invalid", PASS_A);
    await app.inject({
      method: "PATCH",
      url: "/api/notifications/preferences",
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: { emailRemindersEnabled: true },
    });

    const r1 = (
      await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { url: "https://example.com/s12-f1", title: "Fence 1", reminder: futureLocal(3) },
      })
    ).json();
    const r2 = (
      await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { url: "https://example.com/s12-f2", title: "Fence 2", reminder: futureLocal(4) },
      })
    ).json();
    await makeDue(alice.userId, r1.activeReminder.id, 180);
    await makeDue(alice.userId, r2.activeReminder.id, 120);
    await discoverDueReminders(workerPool, { batchSize: 10, emailEnabled: true });

    const inAppJobs = await claimJobs(workerPool, {
      workerId: "wFence",
      batchSize: 5,
      leaseDurationMs: 30_000,
      supportedJobTypes: [NOTIFICATION_IN_APP_JOB_TYPE],
    });
    expect(inAppJobs).toHaveLength(2);
    const j1 = inAppJobs[0]!;
    const p1 = notificationJobPayloadSchema.parse(j1.payload);
    const p2 = notificationJobPayloadSchema.parse(inAppJobs[1]!.payload);
    const f1 = { jobId: j1.id, leaseToken: j1.leaseToken, workerId: "wFence" };

    // Mismatched deliveryId / reminderId / version / dueAtEpochMs MUST return identity_mismatch.
    expect(
      await deliverInAppNotification(workerPool, f1, { ...p1, deliveryId: p2.deliveryId }),
    ).toMatchObject({ outcome: "identity_mismatch" });
    expect(
      await deliverInAppNotification(workerPool, f1, { ...p1, reminderId: p2.reminderId }),
    ).toMatchObject({ outcome: "identity_mismatch" });
    expect(
      await deliverInAppNotification(workerPool, f1, {
        ...p1,
        reminderVersion: p1.reminderVersion + 1,
      }),
    ).toMatchObject({ outcome: "identity_mismatch" });
    expect(
      await deliverInAppNotification(workerPool, f1, { ...p1, dueAtEpochMs: p1.dueAtEpochMs + 1 }),
    ).toMatchObject({ outcome: "identity_mismatch" });

    // Pre-expired monotonic deadline executes zero SQL and throws QueueOperationDeadlineError.
    await expect(
      deliverInAppNotification(workerPool, f1, p1, {
        deadlineMs: 10,
        nowMs: () => 50,
      }),
    ).rejects.toBeInstanceOf(QueueOperationDeadlineError);

    // Aborted signal executes zero SQL and throws QueueOperationDeadlineError.
    const ac = new AbortController();
    ac.abort();
    await expect(discoverDueReminders(workerPool, { signal: ac.signal })).rejects.toBeInstanceOf(
      QueueOperationDeadlineError,
    );

    // Email lease expired BEFORE finalize_email_delivery MUST return false!
    const emailJobs = await claimJobs(workerPool, {
      workerId: "wFence",
      batchSize: 1,
      leaseDurationMs: 30_000,
      supportedJobTypes: [NOTIFICATION_EMAIL_JOB_TYPE],
    });
    const ej = emailJobs[0]!;
    const ef = { jobId: ej.id, leaseToken: ej.leaseToken, workerId: "wFence" };
    const ep = notificationJobPayloadSchema.parse(ej.payload);

    // Mismatched deliveryId rejected on reserve_email_delivery.
    expect(
      await reserveEmailDelivery(
        workerPool,
        ef,
        { ...ep, deliveryId: randomUUID() },
        {
          globalHourlyLimit: 10,
          globalDailyLimit: 10,
          perUserDailyLimit: 10,
          providerName: "memory",
          unsubTokenHash: hashUnsubscribeToken("m".repeat(43)),
        },
      ),
    ).toMatchObject({ outcome: "identity_mismatch" });

    const rsv = await reserveEmailDelivery(workerPool, ef, ep, {
      globalHourlyLimit: 10,
      globalDailyLimit: 10,
      perUserDailyLimit: 10,
      providerName: "memory",
      unsubTokenHash: hashUnsubscribeToken("n".repeat(43)),
    });
    expect(rsv.outcome).toBe("reserved");
    if (rsv.outcome !== "reserved") return;

    // Expire job lease in PostgreSQL, then finalize -> MUST return false!
    await migPool.query(
      `UPDATE app.background_jobs SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE id = $1`,
      [ej.id],
    );
    expect(
      await finalizeEmailDelivery(workerPool, ef, {
        deliveryId: ep.deliveryId,
        fenceToken: rsv.fenceToken,
        outcome: "accepted",
        providerReference: "late-msg-1",
      }),
    ).toBe(false);

    // Discovery reconciles the abandoned processing delivery to ambiguous (even without retry!).
    await discoverDueReminders(workerPool, { batchSize: 10, emailEnabled: true });
    const dRow = await migPool.query<{ status: string }>(
      `SELECT status FROM app.notification_deliveries WHERE id = $1`,
      [ep.deliveryId],
    );
    expect(dRow.rows[0]!.status).toBe("ambiguous");
  });

  it("FIX-S12R-03: quota deferral preserves attempt_count=0, reconciles replacement job after window rollover, preserves transport-disabled rows, and recovers stranded jobs", async () => {
    await clearData();
    const alice = await registerVerifySignIn("Alice Quota", "s12-quota@example.invalid", PASS_A);
    await app.inject({
      method: "PATCH",
      url: "/api/notifications/preferences",
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: { emailRemindersEnabled: true },
    });

    const r1 = (
      await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { url: "https://example.com/s12-q1", title: "Quota 1", reminder: futureLocal(3) },
      })
    ).json();
    const r2 = (
      await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { url: "https://example.com/s12-q2", title: "Quota 2", reminder: futureLocal(4) },
      })
    ).json();
    await makeDue(alice.userId, r1.activeReminder.id, 300);
    await makeDue(alice.userId, r2.activeReminder.id, 200);
    await discoverDueReminders(workerPool, { batchSize: 10, emailEnabled: true });

    const emailJobs = await claimJobs(workerPool, {
      workerId: "wQ",
      batchSize: 5,
      leaseDurationMs: 30_000,
      supportedJobTypes: [NOTIFICATION_EMAIL_JOB_TYPE],
    });
    expect(emailJobs).toHaveLength(2);

    // Email 1 consumes the single daily quota slot (perUserDailyLimit=1) and succeeds.
    const j1 = emailJobs[0]!;
    const f1 = { jobId: j1.id, leaseToken: j1.leaseToken, workerId: "wQ" };
    const p1 = notificationJobPayloadSchema.parse(j1.payload);
    const rsv1 = await reserveEmailDelivery(workerPool, f1, p1, {
      globalHourlyLimit: 10,
      globalDailyLimit: 10,
      perUserDailyLimit: 1,
      providerName: "memory",
      unsubTokenHash: hashUnsubscribeToken("1".repeat(43)),
    });
    expect(rsv1.outcome).toBe("reserved");
    if (rsv1.outcome === "reserved") {
      expect(
        await finalizeEmailDelivery(workerPool, f1, {
          deliveryId: p1.deliveryId,
          fenceToken: rsv1.fenceToken,
          outcome: "accepted",
          providerReference: "q1-ok",
        }),
      ).toBe(true);
    }
    expect(await completeJobSucceeded(workerPool, f1)).toBe(true);

    // Email 2 hits quota -> status becomes quota_deferred and attempt_count stays 0!
    const j2 = emailJobs[1]!;
    const f2 = { jobId: j2.id, leaseToken: j2.leaseToken, workerId: "wQ" };
    const p2 = notificationJobPayloadSchema.parse(j2.payload);
    const rsv2 = await reserveEmailDelivery(workerPool, f2, p2, {
      globalHourlyLimit: 10,
      globalDailyLimit: 10,
      perUserDailyLimit: 1,
      providerName: "memory",
      unsubTokenHash: hashUnsubscribeToken("2".repeat(43)),
    });
    expect(rsv2).toMatchObject({
      outcome: "quota_limited",
      reasonCode: "USER_DAILY_QUOTA_EXCEEDED",
    });
    // Handler returns cleanly on quota_limited so queue job finishes without burning retries.
    expect(await completeJobSucceeded(workerPool, f2)).toBe(true);

    const deferredRow = await migPool.query<{ status: string; attempt_count: number }>(
      `SELECT status, attempt_count FROM app.notification_deliveries WHERE id = $1`,
      [p2.deliveryId],
    );
    expect(deferredRow.rows[0]).toEqual({ status: "quota_deferred", attempt_count: 0 });

    // Advance next_attempt_at to due & reset quota bucket -> disabled transport preserves row!
    await migPool.query(
      `UPDATE app.notification_deliveries SET next_attempt_at = clock_timestamp() - interval '1 second' WHERE id = $1`,
      [p2.deliveryId],
    );
    await migPool.query(`DELETE FROM app.email_delivery_quotas`);
    const disabledSweep = await discoverDueReminders(workerPool, {
      batchSize: 10,
      emailEnabled: false,
    });
    expect(disabledSweep.discoveredEmail).toBe(0);
    const stillDeferred = await migPool.query<{ status: string }>(
      `SELECT status FROM app.notification_deliveries WHERE id = $1`,
      [p2.deliveryId],
    );
    expect(stillDeferred.rows[0]!.status).toBe("quota_deferred");

    // Re-enable email transport -> discoverDueReminders creates replacement job cleanly!
    const enabledSweep = await discoverDueReminders(workerPool, {
      batchSize: 10,
      emailEnabled: true,
    });
    expect(enabledSweep.discoveredEmail).toBe(1);

    const replacementJobs = await claimJobs(workerPool, {
      workerId: "wQ2",
      batchSize: 5,
      leaseDurationMs: 30_000,
      supportedJobTypes: [NOTIFICATION_EMAIL_JOB_TYPE],
    });
    expect(replacementJobs).toHaveLength(1);
    const rj = replacementJobs[0]!;
    const rf = { jobId: rj.id, leaseToken: rj.leaseToken, workerId: "wQ2" };
    const rp = notificationJobPayloadSchema.parse(rj.payload);
    const rsv2b = await reserveEmailDelivery(workerPool, rf, rp, {
      globalHourlyLimit: 10,
      globalDailyLimit: 10,
      perUserDailyLimit: 1,
      providerName: "memory",
      unsubTokenHash: hashUnsubscribeToken("3".repeat(43)),
    });
    expect(rsv2b.outcome).toBe("reserved");
    if (rsv2b.outcome === "reserved") {
      expect(rsv2b.attemptCount).toBe(1);
      expect(
        await finalizeEmailDelivery(workerPool, rf, {
          deliveryId: rp.deliveryId,
          fenceToken: rsv2b.fenceToken,
          outcome: "accepted",
          providerReference: "q2-ok",
        }),
      ).toBe(true);
    }
    expect(await completeJobSucceeded(workerPool, rf)).toBe(true);

    // Repeating discovery after terminal job cleanup produces zero duplicates.
    await migPool.query(
      `UPDATE app.background_jobs SET completed_at = now() - interval '30 days' WHERE status = 'succeeded'`,
    );
    await cleanupTerminalJobs(workerPool, { olderThanMs: 7 * 86_400_000, batchSize: 50 });
    const postSweep = await discoverDueReminders(workerPool, { batchSize: 10, emailEnabled: true });
    expect(postSweep.discoveredEmail).toBe(0);
  });

  it("FIX-S12R-05: supports multiple simultaneously valid unsubscribe tokens and revokes prior tokens on renewed opt-in", async () => {
    await clearData();
    const alice = await registerVerifySignIn("Alice Unsub", "s12-unsub@example.invalid", PASS_A);
    await app.inject({
      method: "PATCH",
      url: "/api/notifications/preferences",
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: { emailRemindersEnabled: true },
    });

    const r1 = (
      await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { url: "https://example.com/s12-u1", title: "Unsub 1", reminder: futureLocal(3) },
      })
    ).json();
    const r2 = (
      await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { url: "https://example.com/s12-u2", title: "Unsub 2", reminder: futureLocal(4) },
      })
    ).json();
    await makeDue(alice.userId, r1.activeReminder.id, 180);
    await makeDue(alice.userId, r2.activeReminder.id, 120);
    await discoverDueReminders(workerPool, { batchSize: 10, emailEnabled: true });

    const emailJobs = await claimJobs(workerPool, {
      workerId: "wUnsub",
      batchSize: 5,
      leaseDurationMs: 30_000,
      supportedJobTypes: [NOTIFICATION_EMAIL_JOB_TYPE],
    });
    expect(emailJobs).toHaveLength(2);

    const tok1 = "a".repeat(43);
    const tok2 = "b".repeat(43);
    const tokens = [tok1, tok2];
    for (let i = 0; i < 2; i += 1) {
      const ej = emailJobs[i]!;
      const ef = { jobId: ej.id, leaseToken: ej.leaseToken, workerId: "wUnsub" };
      const ep = notificationJobPayloadSchema.parse(ej.payload);
      const rsv = await reserveEmailDelivery(workerPool, ef, ep, {
        globalHourlyLimit: 100,
        globalDailyLimit: 100,
        perUserDailyLimit: 100,
        providerName: "memory",
        unsubTokenHash: hashUnsubscribeToken(tokens[i]!),
      });
      expect(rsv.outcome).toBe("reserved");
      if (rsv.outcome === "reserved") {
        await finalizeEmailDelivery(workerPool, ef, {
          deliveryId: ep.deliveryId,
          fenceToken: rsv.fenceToken,
          outcome: "accepted",
          providerReference: `u-${i}`,
        });
      }
      await completeJobSucceeded(workerPool, ef);
    }

    // BOTH links from Email 1 and Email 2 remain valid simultaneously!
    expect(
      (
        await app.inject({ method: "GET", url: `/api/notifications/unsubscribe?token=${tok1}` })
      ).json(),
    ).toEqual({ valid: true });
    expect(
      (
        await app.inject({ method: "GET", url: `/api/notifications/unsubscribe?token=${tok2}` })
      ).json(),
    ).toEqual({ valid: true });

    // Confirming tok1 disables emails; repeating tok1 before re-opt-in stays idempotent!
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/notifications/unsubscribe",
          headers: { origin: ORIGIN },
          payload: { token: tok1 },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/notifications/unsubscribe",
          headers: { origin: ORIGIN },
          payload: { token: tok1 },
        })
      ).statusCode,
    ).toBe(200);

    // Explicitly re-opting in via Settings revokes ALL prior tokens (tok1 AND tok2)!
    const reOptIn = await app.inject({
      method: "PATCH",
      url: "/api/notifications/preferences",
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: { emailRemindersEnabled: true },
    });
    expect(reOptIn.statusCode).toBe(200);

    for (const oldTok of [tok1, tok2]) {
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/notifications/unsubscribe",
            headers: { origin: ORIGIN },
            payload: { token: oldTok },
          })
        ).statusCode,
      ).toBe(400);
    }

    // Subscription remains ON despite old unsubscribe links being clicked!
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/notifications/preferences",
          headers: { cookie: alice.cookie },
        })
      ).json().emailRemindersEnabled,
    ).toBe(true);
  });

  it("Enhanced reminder email: keeps subject generic, excludes private notes & URL query tokens, and fences getReminderEmailContext strictly", async () => {
    await clearData();
    const alice = await registerVerifySignIn("Alice Priv", "s12-priv@example.invalid", PASS_A);
    await app.inject({
      method: "PATCH",
      url: "/api/notifications/preferences",
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: { emailRemindersEnabled: true },
    });

    const urlQueryCanary = "CANARY_S12R_PRIVATE_QUERY_TOKEN";
    const noteCanary = "CANARY_S12R_PRIVATE_NOTE_SECRET";
    const titleWithContext = "Quarterly Architecture Review";
    const res = (
      await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: {
          url: `https://private.example.invalid/doc?token=${urlQueryCanary}#frag`,
          title: titleWithContext,
          description: "Compare deployment options and memory limits.",
          note: noteCanary,
          reminder: futureLocal(3),
        },
      })
    ).json();
    await makeDue(alice.userId, res.activeReminder.id, 120);
    await discoverDueReminders(workerPool, { batchSize: 10, emailEnabled: true });

    // Deliver in-app notification -> authenticated inbox preserves title!
    const inAppJobs = await claimJobs(workerPool, {
      workerId: "wPriv",
      batchSize: 5,
      leaseDurationMs: 30_000,
      supportedJobTypes: [NOTIFICATION_IN_APP_JOB_TYPE],
    });
    const ij = inAppJobs[0]!;
    const iFence = { jobId: ij.id, leaseToken: ij.leaseToken, workerId: "wPriv" };
    await deliverInAppNotification(
      workerPool,
      iFence,
      notificationJobPayloadSchema.parse(ij.payload),
    );
    await completeJobSucceeded(workerPool, iFence);

    const list = (
      await app.inject({
        method: "GET",
        url: "/api/notifications?view=all",
        headers: { cookie: alice.cookie },
      })
    ).json();
    expect(list.items[0].title).toBe(titleWithContext);

    // Email reservation keeps its exact backwards-compatible shape.
    const emailJobs = await claimJobs(workerPool, {
      workerId: "wPriv",
      batchSize: 5,
      leaseDurationMs: 30_000,
      supportedJobTypes: [NOTIFICATION_EMAIL_JOB_TYPE],
    });
    const ej = emailJobs[0]!;
    const ef = { jobId: ej.id, leaseToken: ej.leaseToken, workerId: "wPriv" };
    const ep = notificationJobPayloadSchema.parse(ej.payload);
    const rsv = await reserveEmailDelivery(workerPool, ef, ep, {
      globalHourlyLimit: 100,
      globalDailyLimit: 100,
      perUserDailyLimit: 100,
      providerName: "memory",
      unsubTokenHash: hashUnsubscribeToken("p".repeat(43)),
    });
    expect(rsv.outcome).toBe("reserved");
    if (rsv.outcome === "reserved") {
      expect("displayTitle" in rsv).toBe(false);

      // Worker retrieves ONLY authorized public/saved display fields via narrow lease+fence-verified RPC.
      const wrongFence = await getReminderEmailContext(workerPool, ef, {
        deliveryId: ep.deliveryId,
        fenceToken: randomUUID(),
        expectedRecipientEmail: rsv.recipientEmail,
      });
      expect(wrongFence).toEqual({ found: false });

      const wrongRecipient = await getReminderEmailContext(workerPool, ef, {
        deliveryId: ep.deliveryId,
        fenceToken: rsv.fenceToken,
        expectedRecipientEmail: "other@example.invalid",
      });
      expect(wrongRecipient).toEqual({ found: false });

      const emailCtx = await getReminderEmailContext(workerPool, ef, {
        deliveryId: ep.deliveryId,
        fenceToken: rsv.fenceToken,
        expectedRecipientEmail: rsv.recipientEmail,
      });
      expect(emailCtx.found).toBe(true);
      if (emailCtx.found) {
        // Private notes are strictly excluded from the RPC result.
        expect("note" in emailCtx.context).toBe(false);
        const tpl = buildReminderEmailTemplate({
          resourceId: emailCtx.context.resourceId,
          userTitle: emailCtx.context.userTitle,
          userDescription: emailCtx.context.userDescription,
          normalisedUrl: emailCtx.context.normalisedUrl,
          sourceHost: emailCtx.context.sourceHost,
          extractedTitle: emailCtx.context.extractedTitle,
          extractedDescription: emailCtx.context.extractedDescription,
          dueAtIso: rsv.dueAt.toISOString(),
          scheduledTimezone: rsv.scheduledTimezone,
          appPublicOrigin: ORIGIN,
          unsubscribeUrl: `${ORIGIN}/unsubscribe?token=${"p".repeat(43)}`,
        });
        expect(tpl.subject).toBe("[SaveDue] You have a reminder due");
        expect(tpl.subject).not.toContain(titleWithContext);
        expect(tpl.subject).not.toContain(urlQueryCanary);
        expect(tpl.subject).not.toContain(noteCanary);
        expect(tpl.text).toContain(titleWithContext);
        expect(tpl.text).toContain("private.example.invalid");
        expect(tpl.text).toContain("Compare deployment options and memory limits.");
        expect(tpl.html).toContain(titleWithContext);
        expect(tpl.html).toContain("private.example.invalid");
        expect(tpl.html).toContain("Compare deployment options and memory limits.");
        // Unsubscribe token URL must be visible text only (never inside href or navigable attributes).
        expect(tpl.html).not.toMatch(
          /(?:href|src|action|formaction)\s*=\s*["'][^"']*\/unsubscribe/i,
        );
        expect(tpl.html).toContain(`${ORIGIN}/unsubscribe?token=${"p".repeat(43)}`);
        // Neither URL query secrets nor private notes ever appear in HTML or plain text.
        expect(tpl.text).not.toContain(urlQueryCanary);
        expect(tpl.html).not.toContain(urlQueryCanary);
        expect(tpl.text).not.toContain(noteCanary);
        expect(tpl.html).not.toContain(noteCanary);
        expect(tpl.text).not.toContain("#frag");
        expect(tpl.html).not.toContain("#frag");
      }

      // Cross-delivery isolation & app-role least-privilege check.
      const crossDelivery = await getReminderEmailContext(workerPool, ef, {
        deliveryId: randomUUID(),
        fenceToken: rsv.fenceToken,
        expectedRecipientEmail: rsv.recipientEmail,
      });
      expect(crossDelivery).toEqual({ found: false });

      await expect(
        pool.query("SELECT * FROM app.get_reminder_email_context($1, $2, $3, $4, $5, $6)", [
          ef.jobId,
          ef.leaseToken,
          ef.workerId,
          ep.deliveryId,
          rsv.fenceToken,
          rsv.recipientEmail,
        ]),
      ).rejects.toThrow(/permission denied/i);

      // Disabling email reminders between reserve and context lookup suppresses immediately.
      await app.inject({
        method: "PATCH",
        url: "/api/notifications/preferences",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { emailRemindersEnabled: false },
      });
      const afterDisablePref = await getReminderEmailContext(workerPool, ef, {
        deliveryId: ep.deliveryId,
        fenceToken: rsv.fenceToken,
        expectedRecipientEmail: rsv.recipientEmail,
      });
      expect(afterDisablePref).toEqual({ found: false });

      // Re-enable preference, then verify POST unsubscribe confirmation between reserve and lookup suppresses.
      await app.inject({
        method: "PATCH",
        url: "/api/notifications/preferences",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { emailRemindersEnabled: true },
      });
      const freshUnsubToken = "q".repeat(43);
      await migPool.query(
        `INSERT INTO app.email_unsubscribe_tokens (id, user_id, token_hash, issued_at, expires_at)
         VALUES ($1, $2, $3, now(), now() + interval '7 days')`,
        [randomUUID(), alice.userId, hashUnsubscribeToken(freshUnsubToken)],
      );
      const unsubPost = await app.inject({
        method: "POST",
        url: "/api/notifications/unsubscribe",
        headers: { origin: ORIGIN },
        payload: { token: freshUnsubToken },
      });
      expect(unsubPost.statusCode).toBe(200);
      const afterUnsub = await getReminderEmailContext(workerPool, ef, {
        deliveryId: ep.deliveryId,
        fenceToken: rsv.fenceToken,
        expectedRecipientEmail: rsv.recipientEmail,
      });
      expect(afterUnsub).toEqual({ found: false });

      // Re-enable preference, then verify unverified email suppresses immediately.
      await app.inject({
        method: "PATCH",
        url: "/api/notifications/preferences",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { emailRemindersEnabled: true },
      });
      await migPool.query(`UPDATE app.users SET email_verified = false WHERE id = $1`, [
        alice.userId,
      ]);
      const afterUnverified = await getReminderEmailContext(workerPool, ef, {
        deliveryId: ep.deliveryId,
        fenceToken: rsv.fenceToken,
        expectedRecipientEmail: rsv.recipientEmail,
      });
      expect(afterUnverified).toEqual({ found: false });
      await migPool.query(`UPDATE app.users SET email_verified = true WHERE id = $1`, [
        alice.userId,
      ]);

      // Archived resource immediately suppresses context lookup even before finalize.
      await app.inject({
        method: "PATCH",
        url: `/api/resources/${res.id}`,
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { expectedVersion: res.version, status: "archived" },
      });
      const afterArchive = await getReminderEmailContext(workerPool, ef, {
        deliveryId: ep.deliveryId,
        fenceToken: rsv.fenceToken,
        expectedRecipientEmail: rsv.recipientEmail,
      });
      expect(afterArchive).toEqual({ found: false });
    }
  });

  it("FIX-S12R2-01: fails closed on missing, empty, whitespace, and cross-user context in revoke_user_unsubscribe_tokens", async () => {
    await clearData();
    const alice = await registerVerifySignIn("Alice Rev", "s12-rev-a@example.invalid", PASS_A);
    const bob = await registerVerifySignIn("Bob Rev", "s12-rev-b@example.invalid", PASS_B);

    const tokA = hashUnsubscribeToken("r".repeat(43));
    const tokB = hashUnsubscribeToken("s".repeat(43));
    await migPool.query(
      `INSERT INTO app.email_unsubscribe_tokens (id, user_id, token_hash, issued_at, expires_at)
       VALUES ($1, $2, $3, now(), now() + interval '30 days'),
              ($4, $5, $6, now(), now() + interval '30 days')`,
      [randomUUID(), alice.userId, tokA, randomUUID(), bob.userId, tokB],
    );

    // 1. Missing app.current_user_id -> 42501
    const cMiss = await pool.connect();
    try {
      await expect(
        cMiss.query(`SELECT app.revoke_user_unsubscribe_tokens($1)`, [alice.userId]),
      ).rejects.toMatchObject({ code: "42501" });
    } finally {
      cMiss.release();
    }

    // 2. Empty and whitespace app.current_user_id -> 42501
    for (const badCtx of ["", "   "]) {
      const cBad = await pool.connect();
      try {
        await cBad.query("BEGIN");
        await cBad.query(`SELECT set_config('app.current_user_id', $1, true)`, [badCtx]);
        await expect(
          cBad.query(`SELECT app.revoke_user_unsubscribe_tokens($1)`, [bob.userId]),
        ).rejects.toMatchObject({ code: "42501" });
        await cBad.query("ROLLBACK");
      } finally {
        cBad.release();
      }
    }

    // 3. User A cannot revoke User B's tokens (or pass NULL / empty) -> 42501
    await expect(
      withUserTransaction(pool, alice.userId, (tx) =>
        tx.query(`SELECT app.revoke_user_unsubscribe_tokens($1)`, [bob.userId]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      withUserTransaction(pool, alice.userId, (tx) =>
        tx.query(`SELECT app.revoke_user_unsubscribe_tokens(NULL)`),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      withUserTransaction(pool, alice.userId, (tx) =>
        tx.query(`SELECT app.revoke_user_unsubscribe_tokens('')`),
      ),
    ).rejects.toMatchObject({ code: "42501" });

    // 5. Rejected operations leave ALL target tokens unchanged (revoked_at IS NULL)
    const untouched = await migPool.query<{ token_hash: string; revoked_at: Date | null }>(
      `SELECT token_hash, revoked_at FROM app.email_unsubscribe_tokens WHERE token_hash = ANY($1) ORDER BY token_hash`,
      [[tokA, tokB]],
    );
    expect(untouched.rows).toHaveLength(2);
    expect(untouched.rows.every((r) => r.revoked_at === null)).toBe(true);

    // 4. User A CAN revoke strictly their own tokens; Bob's remains unrevoked
    const revokedCount = await withUserTransaction(pool, alice.userId, (tx) =>
      tx.query<{ cnt: number }>(`SELECT app.revoke_user_unsubscribe_tokens($1) AS cnt`, [
        alice.userId,
      ]),
    );
    expect(revokedCount.rows[0]!.cnt).toBe(1);
    const afterOwn = await migPool.query<{ user_id: string; revoked_at: Date | null }>(
      `SELECT user_id, revoked_at FROM app.email_unsubscribe_tokens WHERE token_hash = ANY($1)`,
      [[tokA, tokB]],
    );
    expect(afterOwn.rows.find((r) => r.user_id === alice.userId)?.revoked_at).not.toBeNull();
    expect(afterOwn.rows.find((r) => r.user_id === bob.userId)?.revoked_at).toBeNull();

    // 6. Worker and PUBLIC execution permissions remain denied
    await expect(
      workerPool.query(`SELECT app.revoke_user_unsubscribe_tokens($1)`, [bob.userId]),
    ).rejects.toMatchObject({ code: "42501" });
    const pubExec = await migPool.query<{ ok: boolean }>(
      `SELECT has_function_privilege('public', 'app.revoke_user_unsubscribe_tokens(text)', 'EXECUTE') AS ok`,
    );
    expect(pubExec.rows[0]!.ok).toBe(false);
  });

  it("FIX-S12R2-02: enforces cumulative email attempt cap and next_attempt_at across job replacement and lease reclaim", async () => {
    await clearData();
    const alice = await registerVerifySignIn("Alice Cap", "s12-cap@example.invalid", PASS_A);
    await app.inject({
      method: "PATCH",
      url: "/api/notifications/preferences",
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: { emailRemindersEnabled: true },
    });

    const res = (
      await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: {
          url: "https://example.com/s12-cap",
          title: "Cap Item",
          reminder: futureLocal(3),
        },
      })
    ).json();
    await makeDue(alice.userId, res.activeReminder.id, 300);
    await discoverDueReminders(workerPool, {
      batchSize: 10,
      emailEnabled: true,
      emailMaxAttempts: 2,
    });

    // Attempt 1: reserve + finalize retryable_failure with 60s delay, WITHOUT completing queue job (simulates crash before queue finalisation)
    const j1 = (
      await claimJobs(workerPool, {
        workerId: "wCap1",
        batchSize: 1,
        leaseDurationMs: 30_000,
        supportedJobTypes: [NOTIFICATION_EMAIL_JOB_TYPE],
      })
    )[0]!;
    const f1 = { jobId: j1.id, leaseToken: j1.leaseToken, workerId: "wCap1" };
    const p1 = notificationJobPayloadSchema.parse(j1.payload);
    const rsv1 = await reserveEmailDelivery(workerPool, f1, p1, {
      globalHourlyLimit: 100,
      globalDailyLimit: 100,
      perUserDailyLimit: 100,
      providerName: "memory",
      unsubTokenHash: hashUnsubscribeToken("c".repeat(43)),
    });
    expect(rsv1.outcome).toBe("reserved");
    if (rsv1.outcome !== "reserved") return;
    expect(rsv1.attemptCount).toBe(1);
    expect(
      await finalizeEmailDelivery(workerPool, f1, {
        deliveryId: p1.deliveryId,
        fenceToken: rsv1.fenceToken,
        outcome: "retryable_failure",
        errorCode: "PROVIDER_RATE_LIMITED",
        retryDelayMs: 60_000,
      }),
    ).toBe(true);

    // Count quotas and tokens after attempt 1
    const quotaAfter1 = Number(
      (
        await migPool.query<{ sent_count: number }>(
          `SELECT sent_count FROM app.email_delivery_quotas WHERE bucket_key LIKE 'u:%'`,
        )
      ).rows[0]!.sent_count,
    );
    const toksAfter1 = Number(
      (
        await migPool.query<{ cnt: string }>(
          `SELECT count(*)::text AS cnt FROM app.email_unsubscribe_tokens WHERE user_id = $1`,
          [alice.userId],
        )
      ).rows[0]!.cnt,
    );

    // Simulate queue reclaim immediately while next_attempt_at is still ~60s in the future!
    const premature = await reserveEmailDelivery(workerPool, f1, p1, {
      globalHourlyLimit: 100,
      globalDailyLimit: 100,
      perUserDailyLimit: 100,
      providerName: "memory",
      unsubTokenHash: hashUnsubscribeToken("d".repeat(43)),
    });
    expect(premature).toMatchObject({
      outcome: "retry_not_due",
      reasonCode: "RETRY_NOT_DUE_YET",
      retryAfterMs: expect.any(Number),
    });

    // Zero quota consumed, zero token created, attempt_count stayed at 1!
    const quotaAfterPremature = Number(
      (
        await migPool.query<{ sent_count: number }>(
          `SELECT sent_count FROM app.email_delivery_quotas WHERE bucket_key LIKE 'u:%'`,
        )
      ).rows[0]!.sent_count,
    );
    const toksAfterPremature = Number(
      (
        await migPool.query<{ cnt: string }>(
          `SELECT count(*)::text AS cnt FROM app.email_unsubscribe_tokens WHERE user_id = $1`,
          [alice.userId],
        )
      ).rows[0]!.cnt,
    );
    expect(quotaAfterPremature).toBe(quotaAfter1);
    expect(toksAfterPremature).toBe(toksAfter1);

    // Advance next_attempt_at past now AND mark job dead_letter via queue API to force replacement job (attempt_count stays 1!)
    await migPool.query(
      `UPDATE app.notification_deliveries SET next_attempt_at = clock_timestamp() - interval '1 second' WHERE id = $1`,
      [p1.deliveryId],
    );
    expect(
      await failJobAttempt(workerPool, {
        ...f1,
        errorCode: "SIMULATED_QUEUE_TERMINAL",
        permanent: true,
        retryDelayMs: 0,
      }),
    ).toEqual({ updated: true, nextStatus: "dead_letter" });
    const rec = await discoverDueReminders(workerPool, {
      batchSize: 10,
      emailEnabled: true,
      emailMaxAttempts: 5,
    });
    expect(rec.discoveredEmail).toBe(1);

    // Replacement job has fresh queue attempt_count=0, but delivery retains attempt_count=1/max_attempts=2!
    const j2 = (
      await claimJobs(workerPool, {
        workerId: "wCap2",
        batchSize: 1,
        leaseDurationMs: 30_000,
        supportedJobTypes: [NOTIFICATION_EMAIL_JOB_TYPE],
      })
    )[0]!;
    const f2 = { jobId: j2.id, leaseToken: j2.leaseToken, workerId: "wCap2" };
    const p2 = notificationJobPayloadSchema.parse(j2.payload);
    const rsv2 = await reserveEmailDelivery(workerPool, f2, p2, {
      globalHourlyLimit: 100,
      globalDailyLimit: 100,
      perUserDailyLimit: 100,
      providerName: "memory",
      unsubTokenHash: hashUnsubscribeToken("e".repeat(43)),
    });
    expect(rsv2.outcome).toBe("reserved");
    if (rsv2.outcome !== "reserved") return;
    expect(rsv2.attemptCount).toBe(2);
    expect(rsv2.maxAttempts).toBe(2);

    // Final definitive retryable_failure transitions IMMEDIATELY to terminal permanent_failure!
    expect(
      await finalizeEmailDelivery(workerPool, f2, {
        deliveryId: p2.deliveryId,
        fenceToken: rsv2.fenceToken,
        outcome: "retryable_failure",
        errorCode: "PROVIDER_RATE_LIMITED",
        retryDelayMs: 5_000,
      }),
    ).toBe(true);
    const termRow = (
      await migPool.query<{ status: string; attempt_count: number; next_attempt_at: Date | null }>(
        `SELECT status, attempt_count, next_attempt_at FROM app.notification_deliveries WHERE id = $1`,
        [p2.deliveryId],
      )
    ).rows[0]!;
    expect(termRow).toEqual({
      status: "permanent_failure",
      attempt_count: 2,
      next_attempt_at: null,
    });

    // Even if a buggy/stale caller forces status back to retryable_failure at attempt_count=2/2, reserve_email_delivery STILL blocks it!
    await migPool.query(
      `UPDATE app.notification_deliveries SET status = 'retryable_failure', next_attempt_at = clock_timestamp() - interval '1 second' WHERE id = $1`,
      [p2.deliveryId],
    );
    const quotaBeforeExhausted = Number(
      (
        await migPool.query<{ sent_count: number }>(
          `SELECT sent_count FROM app.email_delivery_quotas WHERE bucket_key LIKE 'u:%'`,
        )
      ).rows[0]!.sent_count,
    );
    const toksBeforeExhausted = Number(
      (
        await migPool.query<{ cnt: string }>(
          `SELECT count(*)::text AS cnt FROM app.email_unsubscribe_tokens WHERE user_id = $1`,
          [alice.userId],
        )
      ).rows[0]!.cnt,
    );
    const blocked = await reserveEmailDelivery(workerPool, f2, p2, {
      globalHourlyLimit: 100,
      globalDailyLimit: 100,
      perUserDailyLimit: 100,
      providerName: "memory",
      unsubTokenHash: hashUnsubscribeToken("f".repeat(43)),
    });
    expect(blocked).toEqual({
      outcome: "max_attempts_exhausted",
      reasonCode: "MAX_ATTEMPTS_EXHAUSTED",
    });
    expect(
      Number(
        (
          await migPool.query<{ sent_count: number }>(
            `SELECT sent_count FROM app.email_delivery_quotas WHERE bucket_key LIKE 'u:%'`,
          )
        ).rows[0]!.sent_count,
      ),
    ).toBe(quotaBeforeExhausted);
    expect(
      Number(
        (
          await migPool.query<{ cnt: string }>(
            `SELECT count(*)::text AS cnt FROM app.email_unsubscribe_tokens WHERE user_id = $1`,
            [alice.userId],
          )
        ).rows[0]!.cnt,
      ),
    ).toBe(toksBeforeExhausted);

    // Repeated reconciliation cannot enqueue further sends for the exhausted delivery
    expect(
      await failJobAttempt(workerPool, {
        ...f2,
        errorCode: "SIMULATED_QUEUE_TERMINAL",
        permanent: true,
        retryDelayMs: 0,
      }),
    ).toEqual({ updated: true, nextStatus: "dead_letter" });
    const recAfterExhaust = await discoverDueReminders(workerPool, {
      batchSize: 10,
      emailEnabled: true,
    });
    expect(recAfterExhaust.discoveredEmail).toBe(0);
  });

  it("FIX-S12R2-03: prevents disabled stranded email deliveries from starving stranded in-app recovery while still reconciling abandoned processing emails", async () => {
    await clearData();
    // Create users whose IDs sort deterministically: email owners < in-app owner
    const uidEmail1 = "s12-fair-0-email1";
    const uidEmail2 = "s12-fair-1-email2";
    const uidEmailProc = "s12-fair-2-proc";
    const uidInApp = "s12-fair-3-inapp";
    for (const uid of [uidEmail1, uidEmail2, uidEmailProc, uidInApp]) {
      await pool.query(
        `INSERT INTO app.users (id, name, email, email_verified, created_at, updated_at)
         VALUES ($1, $1, $2, true, now(), now())`,
        [uid, `${uid}@example.invalid`],
      );
      await withUserTransaction(pool, uid, (tx) =>
        tx.query(
          `INSERT INTO app.user_preferences (user_id, timezone, in_app_reminders_enabled, email_reminders_enabled)
           VALUES ($1, 'UTC', $2, $3)`,
          [uid, uid === uidInApp, uid !== uidInApp],
        ),
      );
    }

    const seedStranded = async (
      uid: string,
      channel: "email" | "in_app",
      status: "pending" | "processing",
    ) => {
      const rid = randomUUID();
      const mid = randomUUID();
      const did = randomUUID();
      const deadJobId = randomUUID();
      await withUserTransaction(pool, uid, async (tx) => {
        await tx.query(
          `INSERT INTO app.resources (id, user_id, original_url, normalised_url, user_title, status)
           VALUES ($1, $2, $3, $3, $4, 'active')`,
          [rid, uid, `https://example.invalid/${uid}`, uid],
        );
        await tx.query(
          `INSERT INTO app.reminders (id, user_id, resource_id, due_at, scheduled_timezone, status, version, source)
           VALUES ($1, $2, $3, clock_timestamp() - interval '10 minutes', 'UTC', 'scheduled', 1, 'manual')`,
          [mid, uid, rid],
        );
      });
      await migPool.query(
        `INSERT INTO app.notification_deliveries (
           id, user_id, resource_id, reminder_id, reminder_version, due_at, channel,
           occurrence_key, status, attempt_count, max_attempts, requeue_seq, next_attempt_at,
           active_job_id, processing_fence_token
         )
         SELECT $1::uuid, $2, $3::uuid, $4::uuid, 1, r.due_at, $5,
                'reminder:' || $4::text || ':' || (round(extract(epoch FROM r.due_at) * 1000))::bigint::text || ':' || $5,
                $6, 0, 5, 0, clock_timestamp() - interval '1 minute', $7::uuid,
                CASE WHEN $6 = 'processing' THEN gen_random_uuid() ELSE NULL END
         FROM app.reminders r WHERE r.id = $4::uuid`,
        [did, uid, rid, mid, channel, status, deadJobId],
      );
      return did;
    };

    const e1 = await seedStranded(uidEmail1, "email", "pending");
    const e2 = await seedStranded(uidEmail2, "email", "pending");
    const eProc = await seedStranded(uidEmailProc, "email", "processing");
    const ia = await seedStranded(uidInApp, "in_app", "pending");

    // Sweep 1 with batchSize=1 and emailEnabled=false:
    // Abandoned processing email reconciles to ambiguous (must NOT wait for emailEnabled=true).
    await discoverDueReminders(workerPool, { batchSize: 1, emailEnabled: false });
    expect(
      (
        await migPool.query<{ status: string }>(
          `SELECT status FROM app.notification_deliveries WHERE id = $1`,
          [eProc],
        )
      ).rows[0]!.status,
    ).toBe("ambiguous");

    // Sweep 2 with batchSize=1 and emailEnabled=false:
    // Non-actionable email rows e1 & e2 MUST be skipped before LIMIT so in-app row `ia` recovers immediately!
    const sweep2 = await discoverDueReminders(workerPool, { batchSize: 1, emailEnabled: false });
    expect(sweep2.discoveredInApp).toBe(1);
    expect(sweep2.discoveredEmail).toBe(0);

    const iaAfter = (
      await migPool.query<{ requeue_seq: number }>(
        `SELECT requeue_seq FROM app.notification_deliveries WHERE id = $1`,
        [ia],
      )
    ).rows[0]!;
    expect(iaAfter.requeue_seq).toBe(1);

    // Disabled email rows remain preserved (not lost, not retried).
    const eDisabled = await migPool.query<{ status: string; requeue_seq: number }>(
      `SELECT status, requeue_seq FROM app.notification_deliveries WHERE id = ANY($1)`,
      [[e1, e2]],
    );
    expect(eDisabled.rows.every((r) => r.status === "pending" && r.requeue_seq === 0)).toBe(true);

    // Re-enabling email transport recovers e1 & e2 cleanly.
    const reEnabled = await discoverDueReminders(workerPool, { batchSize: 10, emailEnabled: true });
    expect(reEnabled.discoveredEmail).toBe(2);

    // Repeated discovery produces zero duplicates.
    const repeatSweep = await discoverDueReminders(workerPool, {
      batchSize: 10,
      emailEnabled: true,
    });
    expect(repeatSweep.discoveredInApp).toBe(0);
    expect(repeatSweep.discoveredEmail).toBe(0);

    // Cleanup synthetic fair-* users (do not match s12-%@example.invalid email wildcard? Wait — they DO match s12-fair-*@example.invalid!)
    await pool.query("DELETE FROM app.users WHERE id LIKE 's12-fair-%'");
  });

  it("verifies stage-12 readiness marker and forward-only 0016 rollback refusal", async () => {
    expect(await checkDatabaseReadiness(pool, { requiredStageVersion: "stage-12" })).toEqual({
      ready: true,
    });
    await runPreLockedMigrationsDown({ databaseUrl: testMigrationUrl }, 3);
    try {
      await expect(runMigrationsDown({ databaseUrl: testMigrationUrl }, 1)).rejects.toThrow(
        /forward-only/i,
      );
    } finally {
      await runPreLockedMigrationsUp({ databaseUrl: testMigrationUrl });
    }
    expect(await checkDatabaseReadiness(pool, { requiredStageVersion: "stage-12" })).toEqual({
      ready: true,
    });
    expect(await checkDatabaseReadiness(pool, { requiredStageVersion: "stage-11" })).toEqual({
      ready: false,
      reason: "migrations_missing",
    });
    await runMigrationsUp({ databaseUrl: testMigrationUrl });
    expect(await checkDatabaseReadiness(pool, { requiredStageVersion: "stage-12" })).toEqual({
      ready: true,
    });
  });
});
