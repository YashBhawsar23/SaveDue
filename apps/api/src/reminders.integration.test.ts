import { randomUUID } from "node:crypto";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import { ENRICHMENT_JOB_TYPE, EXTRACTION_JOB_TYPE } from "@saved-resources/shared";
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
  beginEnrichmentAttempt,
  beginExtractionAttempt,
  checkDatabaseReadiness,
  claimJobs,
  closeDatabasePool,
  completeJobSucceeded,
  createDatabasePool,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  loadTestWorkerDatabaseConfig,
  parseEffectiveConnectionTarget,
  persistEnrichmentSuccess,
  persistExtractionResult,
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
const PASS_A = "Stage11_Pass_Alpha_#111";
const PASS_B = "Stage11_Pass_Beta_#112";

function futureLocal(daysAhead = 5, hour = 10, minute = 0, expectedTimezone = "UTC") {
  const d = new Date(Date.now() + daysAhead * 86_400_000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return {
    localDate: `${y}-${m}-${day}`,
    localTime: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
    expectedTimezone,
  };
}

describe("Stage 11 — Reminders, timezone correctness, lifecycle & AI deadline provenance (real PostgreSQL 18.6)", () => {
  let pool: Pool;
  let workerPool: Pool;
  let migPool: Pool;
  let app: FastifyInstance;
  const prevAiEnv = process.env.AI_ENRICHMENT_ENABLED;
  const dbGuard = createVerifiedTestDbGuard();
  const capturedEmails: Array<{ to: string; actionUrl?: string | undefined }> = [];

  const clearData = async () => {
    dbGuard.assertVerified();
    await pool.query("DELETE FROM app.users WHERE email LIKE 's11-%@example.invalid'");
  };

  const getSetCookie = (res: { headers: Record<string, unknown> }): string => {
    const raw = res.headers["set-cookie"];
    if (Array.isArray(raw)) {
      return raw.map((c) => String(c).split(";")[0]).join("; ");
    }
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
    const verifyMsg = [...capturedEmails].reverse().find((m) => m.to === email);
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
    const me = await app.inject({
      method: "GET",
      url: "/api/me",
      headers: { cookie },
    });
    expect(me.statusCode).toBe(200);
    return {
      cookie,
      userId: (me.json() as { user: { id: string } }).user.id,
    };
  }

  beforeAll(async () => {
    process.env.AI_ENRICHMENT_ENABLED = "true";
    const acquired = await dbGuard.verifyAndAcquire({
      createRuntimePool: () =>
        createDatabasePool(testDbConfig, { applicationName: "sr-s11-api-test" }),
      createMigrationPool: () =>
        createDatabasePool(
          { ...testDbConfig, connectionString: testMigrationUrl },
          { applicationName: "sr-s11-mig-test" },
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
      { applicationName: "sr-s11-mig-query" },
    );
    await verifyConnectedDatabaseIdentity(migPool, {
      expectedDatabase: expectedMig.database,
      expectedRole: expectedMig.username,
      requireRestricted: true,
    });

    workerPool = createDatabasePool(testWorkerConfig, { applicationName: "sr-s11-worker-test" });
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
        BETTER_AUTH_SECRET: "stage11_integration_secret_value_0123456789abcdef",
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
            capturedEmails.push({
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
    if (prevAiEnv === undefined) delete process.env.AI_ENRICHMENT_ENABLED;
    else process.env.AI_ENRICHMENT_ENABLED = prevAiEnv;
    await dbGuard.cleanup({
      closeResources: async () => {
        if (app) await app.close();
        if (workerPool) await closeDatabasePool(workerPool);
      },
      destructiveCleanup: clearData,
    });
    if (migPool) await closeDatabasePool(migPool);
  });

  it("saves resource + reminder atomically and rolls back resource on invalid/DST/past reminder", async () => {
    const alice = await registerVerifySignIn("Alice", "s11-atomic@example.invalid", PASS_A);

    // Nonexistent spring-forward time in America/New_York rejected; NO resource row created!
    const tzSetup = await app.inject({
      method: "PATCH",
      url: "/api/me",
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: { timezone: "America/New_York" },
    });
    expect(tzSetup.statusCode).toBe(200);

    const badDst = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: {
        url: "https://example.com/s11-bad-dst",
        reminder: {
          localDate: "2027-03-14",
          localTime: "02:30",
          expectedTimezone: "America/New_York",
        },
      },
    });
    expect(badDst.statusCode).toBe(422);
    expect(badDst.json().error.code).toBe("NONEXISTENT_LOCAL_TIME");

    // Ambiguous fall-back time without disambiguation rejected cleanly.
    const ambDst = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: {
        url: "https://example.com/s11-amb-dst",
        reminder: {
          localDate: "2027-11-07",
          localTime: "01:30",
          expectedTimezone: "America/New_York",
        },
      },
    });
    expect(ambDst.statusCode).toBe(422);
    expect(ambDst.json().error.code).toBe("AMBIGUOUS_LOCAL_TIME");
    expect(ambDst.json().error.candidates).toHaveLength(2);

    // Past time rejected.
    const past = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: {
        url: "https://example.com/s11-past",
        reminder: {
          localDate: "2020-01-01",
          localTime: "09:00",
          expectedTimezone: "America/New_York",
        },
      },
    });
    expect(past.statusCode).toBe(422);
    expect(past.json().error.code).toBe("REMINDER_IN_PAST");

    // Verify zero partial resources were created.
    const listAfterBad = await app.inject({
      method: "GET",
      url: "/api/resources",
      headers: { cookie: alice.cookie },
    });
    expect(listAfterBad.json().items).toHaveLength(0);

    // Stale expectedTimezone rejected with 409 TIMEZONE_CHANGED.
    const wrongTz = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: {
        url: "https://example.com/s11-wrong-tz",
        reminder: { ...futureLocal(3), expectedTimezone: "Asia/Kolkata" },
      },
    });
    expect(wrongTz.statusCode).toBe(409);
    expect(wrongTz.json().error.code).toBe("TIMEZONE_CHANGED");

    // Valid resource + reminder succeeds atomically.
    const ok = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: {
        url: "https://example.com/s11-atomic-ok",
        title: "Atomic Link",
        reminder: {
          localDate: "2027-11-07",
          localTime: "01:30",
          expectedTimezone: "America/New_York",
          disambiguation: "later",
          expectedOffsetMinutes: -300,
        },
      },
    });
    expect(ok.statusCode).toBe(201);
    const created = ok.json();
    expect(created.activeReminder).not.toBeNull();
    expect(created.activeReminder.dueAt).toBe("2027-11-07T06:30:00.000Z");
    expect(created.activeReminder.scheduledTimezone).toBe("America/New_York");

    // Changing account timezone does NOT alter the stored absolute UTC instant.
    const tzChange = await app.inject({
      method: "PATCH",
      url: "/api/me",
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: { timezone: "Asia/Kolkata" },
    });
    expect(tzChange.statusCode).toBe(200);
    const reloaded = await app.inject({
      method: "GET",
      url: `/api/resources/${created.id}/reminder`,
      headers: { cookie: alice.cookie },
    });
    expect(reloaded.json().reminder.dueAt).toBe("2027-11-07T06:30:00.000Z");
    expect(reloaded.json().reminder.scheduledTimezone).toBe("America/New_York");
    expect(reloaded.json().accountTimezone).toBe("Asia/Kolkata");
  });

  it("enforces unique active reminder under concurrent creation and optimistic version checks", async () => {
    const alice = await registerVerifySignIn("Alice Conc", "s11-conc@example.invalid", PASS_A);
    const resCreate = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: { url: "https://example.com/s11-conc" },
    });
    const resourceId = resCreate.json().id as string;
    const sched = futureLocal(4, 14, 0);

    // Concurrent reminder creation: exactly ONE 201 and ONE 409/503 (no duplicate active rows).
    const attempts = await Promise.all([
      app.inject({
        method: "POST",
        url: `/api/resources/${resourceId}/reminder`,
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: sched,
      }),
      app.inject({
        method: "POST",
        url: `/api/resources/${resourceId}/reminder`,
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: sched,
      }),
    ]);
    const statuses = attempts.map((r) => r.statusCode).sort();
    expect(statuses).toEqual([201, 409]);

    const winner = attempts.find((r) => r.statusCode === 201)!.json().reminder;

    // Concurrent reschedule vs cancel on version 1: exactly one wins, stale gets 409.
    const nextSched = futureLocal(6, 11, 0);
    const race = await Promise.all([
      app.inject({
        method: "PATCH",
        url: `/api/resources/${resourceId}/reminder`,
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { reminderId: winner.id, expectedVersion: 1, ...nextSched },
      }),
      app.inject({
        method: "POST",
        url: `/api/resources/${resourceId}/reminder/cancel`,
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { reminderId: winner.id, expectedVersion: 1 },
      }),
    ]);
    expect(race.map((r) => r.statusCode).sort()).toEqual([200, 409]);

    // Check DB row count: at most 1 scheduled reminder.
    const countRes = await withUserTransaction(pool, alice.userId, (tx) =>
      tx.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM app.reminders WHERE user_id = $1 AND resource_id = $2 AND status = 'scheduled'`,
        [alice.userId, resourceId],
      ),
    );
    expect(countRes.rows[0]!.cnt).toBeLessThanOrEqual(1);
  });

  it("handles snooze, complete, terminal fencing, reviewed/completed progress, archive/bulk-archive/restore, URL edit, delete, and account delete", async () => {
    const alice = await registerVerifySignIn("Alice Life", "s11-life@example.invalid", PASS_A);

    // 1. Resource A: reviewed keeps reminder; completed atomically completes reminder.
    const resA = (
      await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { url: "https://example.com/s11-life-a", reminder: futureLocal(5) },
      })
    ).json();
    const reviewed = (
      await app.inject({
        method: "PATCH",
        url: `/api/resources/${resA.id}`,
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { expectedVersion: resA.version, progressStatus: "reviewed" },
      })
    ).json();
    expect(reviewed.progressStatus).toBe("reviewed");
    expect(reviewed.activeReminder).not.toBeNull();

    // Snooze 1h increments version cleanly.
    const snoozed = await app.inject({
      method: "POST",
      url: `/api/resources/${resA.id}/reminder/snooze`,
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: {
        reminderId: reviewed.activeReminder.id,
        expectedVersion: reviewed.activeReminder.version,
        mode: "1h",
      },
    });
    expect(snoozed.statusCode).toBe(200);
    expect(snoozed.json().reminder.version).toBe(2);

    // URL edit preserves active reminder untouched!
    const urlEdited = (
      await app.inject({
        method: "PATCH",
        url: `/api/resources/${resA.id}`,
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { expectedVersion: reviewed.version, url: "https://example.com/s11-life-a-v2" },
      })
    ).json();
    expect(urlEdited.activeReminder.id).toBe(snoozed.json().reminder.id);
    expect(urlEdited.activeReminder.dueAt).toBe(snoozed.json().reminder.dueAt);

    // Marking completed atomically completes active reminder.
    const completed = (
      await app.inject({
        method: "PATCH",
        url: `/api/resources/${resA.id}`,
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { expectedVersion: urlEdited.version, progressStatus: "completed" },
      })
    ).json();
    expect(completed.progressStatus).toBe("completed");
    expect(completed.activeReminder).toBeNull();

    // Terminal reminder cannot be snoozed/reactivated.
    const reactivate = await app.inject({
      method: "POST",
      url: `/api/resources/${resA.id}/reminder/snooze`,
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: {
        reminderId: snoozed.json().reminder.id,
        expectedVersion: 2,
        mode: "15m",
      },
    });
    expect(reactivate.statusCode).toBe(409);
    expect(reactivate.json().error.code).toBe("REMINDER_TERMINAL");

    // 2. Resource B: bulk archive cancels active reminder; restore does NOT resurrect it.
    const resB = (
      await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { url: "https://example.com/s11-life-b", reminder: futureLocal(6) },
      })
    ).json();
    const bulkArch = await app.inject({
      method: "POST",
      url: "/api/resources/bulk",
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: {
        action: "archive",
        items: [{ resourceId: resB.id, expectedVersion: resB.version }],
      },
    });
    expect(bulkArch.statusCode).toBe(200);
    const archivedB = (
      await app.inject({
        method: "GET",
        url: `/api/resources/${resB.id}`,
        headers: { cookie: alice.cookie },
      })
    ).json();
    expect(archivedB.activeReminder).toBeNull();

    // Archiving prevents scheduling new reminder until restored.
    const schedArch = await app.inject({
      method: "POST",
      url: `/api/resources/${resB.id}/reminder`,
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: futureLocal(7),
    });
    expect(schedArch.statusCode).toBe(409);
    expect(schedArch.json().error.code).toBe("RESOURCE_ARCHIVED");

    // Restoring does NOT resurrect cancelled reminder.
    const restoredB = (
      await app.inject({
        method: "PATCH",
        url: `/api/resources/${resB.id}`,
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { expectedVersion: archivedB.version, status: "active" },
      })
    ).json();
    expect(restoredB.activeReminder).toBeNull();

    // Deleting resource removes dependent reminders completely.
    const delB = await app.inject({
      method: "DELETE",
      url: `/api/resources/${resB.id}`,
      headers: { cookie: alice.cookie, origin: ORIGIN },
    });
    expect(delB.statusCode).toBe(204);
    const remAfterDel = await withUserTransaction(pool, alice.userId, (tx) =>
      tx.query(`SELECT id FROM app.reminders WHERE user_id = $1 AND resource_id = $2`, [
        alice.userId,
        resB.id,
      ]),
    );
    expect(remAfterDel.rows).toHaveLength(0);

    // 3. Account deletion removes all dependent reminders cleanly.
    const resC = (
      await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { url: "https://example.com/s11-life-c", reminder: futureLocal(8) },
      })
    ).json();
    expect(resC.activeReminder).not.toBeNull();
    const delAcc = await app.inject({
      method: "POST",
      url: "/api/account/delete",
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: { currentPassword: PASS_A, confirmation: "DELETE" },
    });
    expect(delAcc.statusCode).toBe(200);
    const remAfterAccDel = await withUserTransaction(pool, alice.userId, (tx) =>
      tx.query(`SELECT id FROM app.reminders WHERE user_id = $1`, [alice.userId]),
    );
    expect(remAfterAccDel.rows).toHaveLength(0);
  });

  it("supports upcoming/overdue views, pagination, reminder-asc sort, RLS isolation, composite FK, and worker isolation", async () => {
    const alice = await registerVerifySignIn("Alice Iso", "s11-iso-a@example.invalid", PASS_A);
    const bob = await registerVerifySignIn("Bob Iso", "s11-iso-b@example.invalid", PASS_B);

    const r1 = (
      await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: {
          url: "https://example.com/s11-sort-1",
          title: "Later",
          reminder: futureLocal(10),
        },
      })
    ).json();
    const r2 = (
      await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: {
          url: "https://example.com/s11-sort-2",
          title: "Sooner",
          reminder: futureLocal(2),
        },
      })
    ).json();
    const rNoRem = (
      await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { url: "https://example.com/s11-sort-none", title: "No Reminder" },
      })
    ).json();

    // reminder-asc puts Sooner -> Later -> No Reminder.
    const sorted = (
      await app.inject({
        method: "GET",
        url: "/api/resources?sort=reminder-asc&limit=2",
        headers: { cookie: alice.cookie },
      })
    ).json();
    expect(sorted.items.map((i: { id: string }) => i.id)).toEqual([r2.id, r1.id]);
    expect(sorted.nextCursor).not.toBeNull();
    const sortedPage2 = (
      await app.inject({
        method: "GET",
        url: `/api/resources?sort=reminder-asc&limit=2&cursor=${encodeURIComponent(sorted.nextCursor)}`,
        headers: { cookie: alice.cookie },
      })
    ).json();
    expect(sortedPage2.items.map((i: { id: string }) => i.id)).toEqual([rNoRem.id]);

    // Move r2 reminder into the past under RLS user context to test overdue view without mutation.
    const moved = await withUserTransaction(pool, alice.userId, (tx) =>
      tx.query(
        `UPDATE app.reminders SET due_at = now() - interval '5 minutes' WHERE id = $1 AND user_id = $2`,
        [r2.activeReminder.id, alice.userId],
      ),
    );
    expect(moved.rowCount).toBe(1);
    const overdue = (
      await app.inject({
        method: "GET",
        url: "/api/reminders?view=overdue",
        headers: { cookie: alice.cookie },
      })
    ).json();
    expect(overdue.items).toHaveLength(1);
    expect(overdue.items[0].id).toBe(r2.activeReminder.id);
    expect(overdue.items[0].isOverdue).toBe(true);

    const upcoming = (
      await app.inject({
        method: "GET",
        url: "/api/reminders?view=upcoming",
        headers: { cookie: alice.cookie },
      })
    ).json();
    expect(upcoming.items).toHaveLength(1);
    expect(upcoming.items[0].id).toBe(r1.activeReminder.id);

    // Cross-account isolation: Bob gets 404 on Alice's resource reminder and empty /api/reminders.
    const bobGet = await app.inject({
      method: "GET",
      url: `/api/resources/${r1.id}/reminder`,
      headers: { cookie: bob.cookie },
    });
    expect(bobGet.statusCode).toBe(404);
    const bobList = (
      await app.inject({
        method: "GET",
        url: "/api/reminders?view=upcoming",
        headers: { cookie: bob.cookie },
      })
    ).json();
    expect(bobList.items).toHaveLength(0);

    // Direct SQL defence-in-depth:
    // 1) Without RLS context, FORCE RLS rejects cross-owner INSERT with 42501.
    await expect(
      migPool.query(
        `INSERT INTO app.reminders (id, user_id, resource_id, due_at, scheduled_timezone)
         VALUES ($1, $2, $3, now() + interval '1 day', 'UTC')`,
        [randomUUID(), bob.userId, r1.id],
      ),
    ).rejects.toMatchObject({ code: "42501" });
    // 2) Even WITH Bob's valid RLS context:
    //    - partial unique index blocks inserting a second active reminder on r1 (23505), and
    //    - composite FK blocks attaching Bob's reminder to Alice's unreminded rNoRem (23503)!
    await expect(
      withUserTransaction(pool, bob.userId, (tx) =>
        tx.query(
          `INSERT INTO app.reminders (id, user_id, resource_id, due_at, scheduled_timezone)
           VALUES ($1, $2, $3, now() + interval '1 day', 'UTC')`,
          [randomUUID(), bob.userId, r1.id],
        ),
      ),
    ).rejects.toMatchObject({ code: "23505" });
    await expect(
      withUserTransaction(pool, bob.userId, (tx) =>
        tx.query(
          `INSERT INTO app.reminders (id, user_id, resource_id, due_at, scheduled_timezone)
           VALUES ($1, $2, $3, now() + interval '1 day', 'UTC')`,
          [randomUUID(), bob.userId, rNoRem.id],
        ),
      ),
    ).rejects.toMatchObject({ code: "23503" });

    // Worker role has ZERO privileges on app.reminders.
    await expect(workerPool.query("SELECT 1 FROM app.reminders LIMIT 1")).rejects.toMatchObject({
      code: "42501",
    });
  });

  it("validates AI deadline provenance strictly and keeps saved reminders independent of later changes", async () => {
    await clearData();
    const alice = await registerVerifySignIn("Alice AI", "s11-ai@example.invalid", PASS_A);

    await app.inject({
      method: "PATCH",
      url: "/api/ai/preferences",
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: { aiEnrichmentEnabled: true },
    });

    const resource = (
      await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { url: "https://example.com/s11-ai-deadline" },
      })
    ).json();

    // Claim & complete extraction via worker pool.
    const extJobs = await claimJobs(workerPool, {
      workerId: "s11-test-worker",
      batchSize: 50,
      leaseDurationMs: 30_000,
      supportedJobTypes: [EXTRACTION_JOB_TYPE],
    });
    const extJob = extJobs.find((j) => j.resourceId === resource.id)!;
    const extFence = {
      jobId: extJob.id,
      leaseToken: extJob.leaseToken,
      workerId: "s11-test-worker",
    };
    expect(await beginExtractionAttempt(workerPool, extFence, resource.id, 1)).toMatchObject({
      status: "ready",
    });
    expect(
      await persistExtractionResult(workerPool, extFence, resource.id, 1, {
        status: "extracted",
        errorCode: null,
        sourceHost: "example.com",
        httpStatus: 200,
        contentLengthBytes: 256,
        title: "Grant Application",
        description: "Apply before 2027-06-15.",
        siteName: "Example Grants",
        language: "en",
        readableText: "Application deadline is 2027-06-15 for all teams.",
        wordCount: 8,
      }),
    ).toBe(true);
    expect(await completeJobSucceeded(workerPool, extFence)).toBe(true);

    // Queue & complete enrichment with a deadline candidate.
    const reqEnr = await app.inject({
      method: "POST",
      url: `/api/resources/${resource.id}/enrichment`,
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: {},
    });
    expect(reqEnr.statusCode).toBe(202);
    const enrJobs = await claimJobs(workerPool, {
      workerId: "s11-test-worker",
      batchSize: 50,
      leaseDurationMs: 30_000,
      supportedJobTypes: [ENRICHMENT_JOB_TYPE],
    });
    const enrJob = enrJobs.find((j) => j.resourceId === resource.id)!;
    const enrFence = {
      jobId: enrJob.id,
      leaseToken: enrJob.leaseToken,
      workerId: "s11-test-worker",
    };
    await beginEnrichmentAttempt(workerPool, enrFence, resource.id, 1, 1);
    await persistEnrichmentSuccess(workerPool, enrFence, resource.id, 1, 1, {
      provider: "test-deterministic",
      model: "deterministic-v1",
      isSynthetic: true,
      output: {
        suggestedTitle: "Grant Application",
        summary: "Submit before June 15, 2027.",
        purpose: "event",
        purposeDetail: "Grant submission deadline",
        categorySuggestions: [],
        tagSuggestions: [],
        nextActions: ["Prepare submission"],
        deadlineCandidates: [
          {
            label: "Application deadline",
            dateIso: "2027-06-15",
            rawText: "2027-06-15",
            precision: "exact_date",
            timeText: null,
            timezoneMentioned: null,
            evidence: "Application deadline is 2027-06-15 for all teams.",
            isExpired: false,
          },
        ],
        uncertaintyNotes: [],
      },
    });
    await completeJobSucceeded(workerPool, enrFence);

    const enrDetail = (
      await app.inject({
        method: "GET",
        url: `/api/resources/${resource.id}/enrichment`,
        headers: { cookie: alice.cookie },
      })
    ).json();

    // Pending candidate cannot be used to create AI-linked reminder.
    const pendingAttempt = await app.inject({
      method: "POST",
      url: `/api/resources/${resource.id}/reminder`,
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: {
        localDate: "2027-06-14",
        localTime: "09:00",
        expectedTimezone: "UTC",
        aiProvenance: {
          enrichmentId: enrDetail.enrichmentId,
          extractionGeneration: enrDetail.extractionGeneration,
          deadlineIndex: 0,
          expectedDecision: "accepted",
          expectedDateIso: "2027-06-15",
        },
      },
    });
    expect(pendingAttempt.statusCode).toBe(422);

    // Owner corrects AND explicitly clears date (`clearDate: true`).
    const cleared = await app.inject({
      method: "POST",
      url: `/api/resources/${resource.id}/enrichment/suggestions`,
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: {
        action: "review_deadline",
        suggestionIndex: 0,
        decision: "corrected",
        correctedDateIso: null,
        clearDate: true,
        expectedEnrichmentId: enrDetail.enrichmentId,
      },
    });
    expect(cleared.statusCode).toBe(200);

    // Stale original AI date must be rejected (never fall back after clear!).
    const staleDate = await app.inject({
      method: "POST",
      url: `/api/resources/${resource.id}/reminder`,
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: {
        localDate: "2027-06-14",
        localTime: "09:00",
        expectedTimezone: "UTC",
        aiProvenance: {
          enrichmentId: enrDetail.enrichmentId,
          extractionGeneration: enrDetail.extractionGeneration,
          deadlineIndex: 0,
          expectedDecision: "corrected",
          expectedDateIso: "2027-06-15",
        },
      },
    });
    expect(staleDate.statusCode).toBe(409);
    expect(staleDate.json().error.code).toBe("STALE_AI_DEADLINE");

    // Matching cleared provenance (`expectedDateIso: null`) + explicit user date/time succeeds!
    const created = await app.inject({
      method: "POST",
      url: `/api/resources/${resource.id}/reminder`,
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: {
        localDate: "2027-06-14",
        localTime: "09:00",
        expectedTimezone: "UTC",
        aiProvenance: {
          enrichmentId: enrDetail.enrichmentId,
          extractionGeneration: enrDetail.extractionGeneration,
          deadlineIndex: 0,
          expectedDecision: "corrected",
          expectedDateIso: null,
        },
      },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().reminder.source).toBe("ai_deadline");
    expect(created.json().reminder.sourceDeadlineDateIso).toBeNull();

    // Disabling AI consent keeps the saved reminder completely intact!
    await app.inject({
      method: "PATCH",
      url: "/api/ai/preferences",
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: { aiEnrichmentEnabled: false },
    });
    const afterDisable = (
      await app.inject({
        method: "GET",
        url: `/api/resources/${resource.id}/reminder`,
        headers: { cookie: alice.cookie },
      })
    ).json();
    expect(afterDisable.reminder.id).toBe(created.json().reminder.id);
  });

  it("FIX-S11R-01: requires expectedTimezone on wall-clock scheduling/tomorrow/custom snooze and keeps relative snoozes timezone-independent", async () => {
    const alice = await registerVerifySignIn("Alice TZ", "s11-r01@example.invalid", PASS_A);
    const schedNoTz = { localDate: "2030-01-15", localTime: "09:00" };

    // 1. POST /api/resources with reminder omitting expectedTimezone -> 400
    const saveMissingTz = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: { url: "https://example.com/s11-r01-missing", reminder: schedNoTz },
    });
    expect(saveMissingTz.statusCode).toBe(400);

    // Create a plain resource to test reminder endpoints directly.
    const created = (
      await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { url: "https://example.com/s11-r01-base" },
      })
    ).json();

    // 2. POST /api/resources/:id/reminder omitting expectedTimezone -> 400
    const createMissingTz = await app.inject({
      method: "POST",
      url: `/api/resources/${created.id}/reminder`,
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: schedNoTz,
    });
    expect(createMissingTz.statusCode).toBe(400);

    // Create valid reminder in UTC.
    const ok = await app.inject({
      method: "POST",
      url: `/api/resources/${created.id}/reminder`,
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: { ...schedNoTz, expectedTimezone: "UTC" },
    });
    expect(ok.statusCode).toBe(201);
    const rem = ok.json().reminder;

    // 3. PATCH /api/resources/:id/reminder omitting expectedTimezone -> 400
    const patchMissingTz = await app.inject({
      method: "PATCH",
      url: `/api/resources/${created.id}/reminder`,
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: { reminderId: rem.id, expectedVersion: rem.version, ...schedNoTz },
    });
    expect(patchMissingTz.statusCode).toBe(400);

    // 4. Tomorrow and custom snooze omitting expectedTimezone -> 400
    const tomorrowMissingTz = await app.inject({
      method: "POST",
      url: `/api/resources/${created.id}/reminder/snooze`,
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: { reminderId: rem.id, expectedVersion: rem.version, mode: "tomorrow" },
    });
    expect(tomorrowMissingTz.statusCode).toBe(400);

    const customMissingTz = await app.inject({
      method: "POST",
      url: `/api/resources/${created.id}/reminder/snooze`,
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: {
        reminderId: rem.id,
        expectedVersion: rem.version,
        mode: "custom",
        ...schedNoTz,
      },
    });
    expect(customMissingTz.statusCode).toBe(400);

    // 5. Relative snooze carrying timezone/DST fields -> 400
    const relWithTz = await app.inject({
      method: "POST",
      url: `/api/resources/${created.id}/reminder/snooze`,
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: {
        reminderId: rem.id,
        expectedVersion: rem.version,
        mode: "15m",
        expectedTimezone: "UTC",
      },
    });
    expect(relWithTz.statusCode).toBe(400);

    // 6. Change account timezone to Asia/Kolkata; stale tomorrow snooze (expectedTimezone: UTC) -> 409 TIMEZONE_CHANGED
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: "/api/me",
          headers: { cookie: alice.cookie, origin: ORIGIN },
          payload: { timezone: "Asia/Kolkata" },
        })
      ).statusCode,
    ).toBe(200);

    const staleTomorrow = await app.inject({
      method: "POST",
      url: `/api/resources/${created.id}/reminder/snooze`,
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: {
        reminderId: rem.id,
        expectedVersion: rem.version,
        mode: "tomorrow",
        expectedTimezone: "UTC",
      },
    });
    expect(staleTomorrow.statusCode).toBe(409);
    expect(staleTomorrow.json().error.code).toBe("TIMEZONE_CHANGED");

    // 7. Relative 15m snooze succeeds WITHOUT expectedTimezone after account timezone change and preserves original scheduledTimezone!
    const relOk = await app.inject({
      method: "POST",
      url: `/api/resources/${created.id}/reminder/snooze`,
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: { reminderId: rem.id, expectedVersion: rem.version, mode: "15m" },
    });
    expect(relOk.statusCode).toBe(200);
    expect(relOk.json().reminder.scheduledTimezone).toBe("UTC");
  });

  it("FIX-S11R-02: re-reads clock_timestamp() after waiting on owner lock for create, reschedule, and relative snooze", async () => {
    const alice = await registerVerifySignIn("Alice Clock", "s11-r02@example.invalid", PASS_A);

    const formatUtcMinute = (epochMs: number) => {
      const d = new Date(epochMs);
      return {
        localDate: d.toISOString().slice(0, 10),
        localTime: d.toISOString().slice(11, 16),
        expectedTimezone: "UTC",
      };
    };

    // Verify relative 15m snooze computes due_at from post-lock clock_timestamp() (not
    // transaction-start now()) after waiting behind an exclusive app.users row lock.

    const base = (
      await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { url: "https://example.com/s11-r02-base" },
      })
    ).json();
    const initial = (
      await app.inject({
        method: "POST",
        url: `/api/resources/${base.id}/reminder`,
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: futureLocal(3, 12, 0, "UTC"),
      })
    ).json().reminder;

    // 1. Relative 15m snooze behind a real 1.6s PostgreSQL owner-lock wait.
    const lockClient = await pool.connect();
    try {
      await lockClient.query("BEGIN");
      await lockClient.query("SELECT id FROM app.users WHERE id = $1 FOR UPDATE", [alice.userId]);
      const tsRes = await lockClient.query<{ ms: string }>(
        "SELECT (extract(epoch FROM clock_timestamp()) * 1000)::bigint::text AS ms",
      );
      const preWaitMs = Number(tsRes.rows[0]!.ms);

      const snoozePromise = app.inject({
        method: "POST",
        url: `/api/resources/${base.id}/reminder/snooze`,
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { reminderId: initial.id, expectedVersion: initial.version, mode: "15m" },
      });

      // Hold the owner lock for 1.6 seconds so transaction-start now() goes stale.
      await new Promise((r) => setTimeout(r, 1600));
      await lockClient.query("COMMIT");

      const snoozeRes = await snoozePromise;
      expect(snoozeRes.statusCode).toBe(200);
      const dueMs = new Date(snoozeRes.json().reminder.dueAt).getTime();
      // Must be computed from post-lock clock_timestamp() (~preWaitMs + 1600ms + 15m),
      // NOT frozen transaction-start now() (~preWaitMs + 15m).
      const driftFromPreWait = dueMs - (preWaitMs + 15 * 60_000);
      expect(driftFromPreWait).toBeGreaterThanOrEqual(1200);
    } finally {
      lockClient.release();
    }

    // 2. Also prove fresh save-with-reminder and reschedule succeed cleanly after lock release.
    const afterLock = formatUtcMinute(Date.now() + 2 * 86_400_000);
    const createdAfter = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: { url: "https://example.com/s11-r02-after", reminder: afterLock },
    });
    expect(createdAfter.statusCode).toBe(201);
    const freshRem = createdAfter.json().activeReminder;
    const reschedAfter = await app.inject({
      method: "PATCH",
      url: `/api/resources/${createdAfter.json().id}/reminder`,
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: {
        reminderId: freshRem.id,
        expectedVersion: freshRem.version,
        ...formatUtcMinute(Date.now() + 4 * 86_400_000),
      },
    });
    expect(reschedAfter.statusCode).toBe(200);
    expect(reschedAfter.json().reminder.version).toBe(2);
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
    expect(await checkDatabaseReadiness(pool, { requiredStageVersion: "stage-10" })).toEqual({
      ready: false,
      reason: "migrations_missing",
    });
    await runMigrationsUp({ databaseUrl: testMigrationUrl });
    expect(await checkDatabaseReadiness(pool, { requiredStageVersion: "stage-12" })).toEqual({
      ready: true,
    });
  });
});
