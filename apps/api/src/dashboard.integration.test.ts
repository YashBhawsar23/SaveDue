import { randomUUID } from "node:crypto";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import { dashboardResponseSchema } from "@saved-resources/shared";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createVerifiedTestDbGuard } from "../../../tests/support/verified-test-db.js";
import {
  assertSameTestDatabaseTarget,
  closeDatabasePool,
  createDatabasePool,
  getDashboardSnapshot,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  parseEffectiveConnectionTarget,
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
assertSameTestDatabaseTarget(testDbConfig.connectionString, testMigrationUrl);

const expectedRuntime = parseEffectiveConnectionTarget(testDbConfig.connectionString);
const expectedMig = parseEffectiveConnectionTarget(testMigrationUrl);

const ORIGIN = "http://127.0.0.1:5173";
const PASS_A = "Stage13_Pass_Alpha_#131";
const PASS_B = "Stage13_Pass_Beta_#132";

function futureLocal(daysAhead = 5, hour = 10, minute = 0) {
  const d = new Date(Date.now() + daysAhead * 86_400_000);
  return {
    localDate: d.toISOString().slice(0, 10),
    localTime: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
    expectedTimezone: "UTC",
  };
}

describe("Stage 13 — Dashboard aggregation, isolation, lifecycle, privacy & query bounds (real PostgreSQL 18.6)", () => {
  let pool: Pool;
  let migPool: Pool;
  let app: FastifyInstance;
  const dbGuard = createVerifiedTestDbGuard();
  const capturedEmails: Array<{ to: string; actionUrl?: string | undefined }> = [];

  const clearData = async () => {
    dbGuard.assertVerified();
    await pool.query("DELETE FROM app.users WHERE email LIKE 's13-%@example.invalid'");
  };

  const getSetCookie = (res: { headers: Record<string, unknown> }): string => {
    const raw = res.headers["set-cookie"];
    if (Array.isArray(raw)) return raw.map((c) => String(c).split(";")[0]).join("; ");
    return raw ? (String(raw).split(";")[0] ?? "") : "";
  };

  async function registerUser(name: string, email: string, password: string, verify = true) {
    const signUp = await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: ORIGIN },
      payload: { name, email, password, callbackURL: "/verify-email?verified=true" },
    });
    expect(signUp.statusCode).toBe(200);
    if (verify) {
      const verifyMsg = [...capturedEmails].reverse().find((m) => m.to === email);
      const token = new URL(verifyMsg!.actionUrl!).searchParams.get("token");
      await app.inject({
        method: "GET",
        url: `/api/auth/verify-email?token=${encodeURIComponent(token!)}&callbackURL=/verify-email?verified=true`,
      });
    }
    const signIn = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: ORIGIN },
      payload: { email, password },
    });
    const cookie = getSetCookie(signIn);
    if (!verify) return { cookie, userId: "" };
    const me = await app.inject({ method: "GET", url: "/api/me", headers: { cookie } });
    expect(me.statusCode).toBe(200);
    return { cookie, userId: (me.json() as { user: { id: string } }).user.id };
  }

  beforeAll(async () => {
    const acquired = await dbGuard.verifyAndAcquire({
      createRuntimePool: () =>
        createDatabasePool(testDbConfig, { applicationName: "sr-s13-api-test" }),
      createMigrationPool: () =>
        createDatabasePool(
          { ...testDbConfig, connectionString: testMigrationUrl },
          { applicationName: "sr-s13-mig-test" },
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
      { applicationName: "sr-s13-mig-query" },
    );
    await verifyConnectedDatabaseIdentity(migPool, {
      expectedDatabase: expectedMig.database,
      expectedRole: expectedMig.username,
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
        BETTER_AUTH_SECRET: "stage13_integration_secret_value_0123456789abcdef",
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
    await dbGuard.cleanup({
      closeResources: async () => {
        if (app) await app.close();
      },
      destructiveCleanup: clearData,
    });
    if (migPool) await closeDatabasePool(migPool);
  });

  it("rejects anonymous (401) and unverified (403) callers, and returns clean empty state for new account with no-store", async () => {
    await clearData();

    const anon = await app.inject({ method: "GET", url: "/api/dashboard" });
    expect(anon.statusCode).toBe(401);

    const unverified = await registerUser("Unver", "s13-unver@example.invalid", PASS_A, false);
    const unvRes = await app.inject({
      method: "GET",
      url: "/api/dashboard",
      headers: { cookie: unverified.cookie },
    });
    expect([401, 403]).toContain(unvRes.statusCode);

    const alice = await registerUser("Alice Empty", "s13-empty@example.invalid", PASS_A, true);
    const res = await app.inject({
      method: "GET",
      url: "/api/dashboard",
      headers: { cookie: alice.cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");

    const data = dashboardResponseSchema.parse(res.json());
    expect(data.previewLimit).toBe(5);
    expect(data.summary).toEqual({
      activeResources: 0,
      archivedResources: 0,
      unreviewedResources: 0,
      reviewedResources: 0,
      completedResources: 0,
      favourites: 0,
      upcomingReminders: 0,
      overdueReminders: 0,
      processingActive: 0,
      unreadNotifications: 0,
    });
    expect(data.recentResources).toEqual([]);
    expect(data.upcomingReminders).toEqual([]);
    expect(data.overdueReminders).toEqual([]);
    expect(data.favourites).toEqual([]);
    expect(data.inboxResources).toEqual([]);
    expect(data.notifications).toEqual([]);
  });

  it("enforces cross-account isolation, lifecycle accuracy, boundary sorting, preview limits, no double-counting, no leaks, and bounded query count", async () => {
    await clearData();
    const alice = await registerUser("Alice Full", "s13-alice@example.invalid", PASS_A, true);
    const bob = await registerUser("Bob Full", "s13-bob@example.invalid", PASS_B, true);

    const secretNote = "SUPER_SECRET_ALICE_PRIVATE_NOTE_CANARY";
    const secretBody = "SUPER_SECRET_EXTRACTED_BODY_CANARY";
    const secretAi = "SUPER_SECRET_AI_SUMMARY_CANARY";

    // Create 7 active resources + 1 archived resource for Alice (tests previewLimit=5!)
    const createdIds: string[] = [];
    const createdRemIds: string[] = [];
    for (let i = 0; i < 7; i += 1) {
      const r = await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: {
          url: `https://example.com/s13-alice-${i}`,
          title: `Alice Item ${i}`,
          note: secretNote,
          reminder: futureLocal(3 + i),
        },
      });
      expect(r.statusCode).toBe(201);
      const body = r.json() as { id: string; activeReminder: { id: string } };
      createdIds.push(body.id);
      createdRemIds.push(body.activeReminder.id);
    }

    // Mark items 0 & 1 favourite; item 1 reviewed; item 2 completed; archive item 6.
    await app.inject({
      method: "PATCH",
      url: `/api/resources/${createdIds[0]}`,
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: { expectedVersion: 1, isFavourite: true },
    });
    await app.inject({
      method: "PATCH",
      url: `/api/resources/${createdIds[1]}`,
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: { expectedVersion: 1, isFavourite: true, progressStatus: "reviewed" },
    });
    await app.inject({
      method: "PATCH",
      url: `/api/resources/${createdIds[2]}`,
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: { expectedVersion: 1, progressStatus: "completed" },
    });
    await app.inject({
      method: "PATCH",
      url: `/api/resources/${createdIds[6]}`,
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: { expectedVersion: 1, status: "archived" },
    });

    // Move reminder 0 & 1 overdue (past); item 2's reminder is auto-cancelled on completion,
    // leaving 3-5 upcoming (6 was cancelled on archive!)
    await withUserTransaction(pool, alice.userId, async (tx) => {
      await tx.query(
        `UPDATE app.reminders SET due_at = date_trunc('milliseconds', clock_timestamp()) - interval '2 hours' WHERE id = $1`,
        [createdRemIds[0]],
      );
      await tx.query(
        `UPDATE app.reminders SET due_at = date_trunc('milliseconds', clock_timestamp()) - interval '30 minutes' WHERE id = $1`,
        [createdRemIds[1]],
      );
    });

    // Clear auto-queued extraction rows & jobs from POST /api/resources under RLS so test counts are exact,
    // then seed REAL active app.background_jobs rows for item 0 (both queued extraction AND
    // running enrichment -> must count as processingActive = 1, NOT 2!), plus extracted + completed
    // enrichment on item 1, failed extraction on item 2, quota_limited AI on item 3.
    const extJob0 = randomUUID();
    const enrJob0 = randomUUID();
    await withUserTransaction(pool, alice.userId, async (tx) => {
      await tx.query(`DELETE FROM app.resource_extractions WHERE user_id = $1`, [alice.userId]);
    });
    await migPool.query(
      `INSERT INTO app.background_jobs (id, job_type, user_id, resource_id, status, idempotency_key, attempt_count, max_attempts, lease_token, lease_owner, lease_expires_at, last_attempt_at, payload)
       VALUES
         ($1, 'resource.extract', $3, $4, 'queued', $5, 0, 3, NULL, NULL, NULL, NULL, '{}'::jsonb),
         ($2, 'resource.enrich', $3, $4, 'running', $6, 1, 3, $7, 'worker-s13-test', date_trunc('milliseconds', clock_timestamp()) + interval '5 minutes', date_trunc('milliseconds', clock_timestamp()), '{}'::jsonb)`,
      [
        extJob0,
        enrJob0,
        alice.userId,
        createdIds[0],
        `s13-extract:${createdIds[0]}:${randomUUID().slice(0, 8)}`,
        `s13-enrich:${createdIds[0]}:${randomUUID().slice(0, 8)}`,
        randomUUID(),
      ],
    );
    await migPool.query(
      `INSERT INTO app.resource_extractions (resource_id, user_id, extraction_status, generation, active_job_id, readable_text, extracted_at)
       VALUES ($1, $4, 'queued', 1, $6, $5, NULL),
              ($2, $4, 'extracted', 1, NULL, $5, date_trunc('milliseconds', now())),
              ($3, $4, 'failed', 1, NULL, NULL, NULL)
       ON CONFLICT (resource_id) DO UPDATE
         SET extraction_status = EXCLUDED.extraction_status,
             active_job_id = EXCLUDED.active_job_id,
             readable_text = EXCLUDED.readable_text,
             extracted_at = EXCLUDED.extracted_at`,
      [createdIds[0], createdIds[1], createdIds[2], alice.userId, secretBody, extJob0],
    );
    await migPool.query(
      `INSERT INTO app.resource_enrichments (resource_id, user_id, enrichment_status, generation, source_extraction_generation, active_job_id, summary, completed_at)
       VALUES ($1, $4, 'processing', 1, 1, $6, NULL, NULL),
              ($2, $4, 'completed', 1, 1, NULL, $5, date_trunc('milliseconds', now())),
              ($3, $4, 'quota_limited', 1, 1, NULL, NULL, NULL)
       ON CONFLICT (resource_id) DO UPDATE
         SET enrichment_status = EXCLUDED.enrichment_status,
             active_job_id = EXCLUDED.active_job_id,
             summary = EXCLUDED.summary,
             completed_at = EXCLUDED.completed_at`,
      [createdIds[0], createdIds[1], createdIds[3], alice.userId, secretAi, enrJob0],
    );

    // Seed 1 unread notification for Alice (opening dashboard must NOT mark it read!)
    await migPool.query(
      `INSERT INTO app.notifications (id, user_id, resource_id, reminder_id, occurrence_key, title, due_at, scheduled_timezone, reminder_version)
       VALUES ($1, $2, $3, $4, $5, 'Alice Unread Alert', now() - interval '1 hour', 'UTC', 1)`,
      [randomUUID(), alice.userId, createdIds[0], createdRemIds[0], `s13-occ-${randomUUID()}`],
    );

    // Seed a distinct resource for Bob
    await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { cookie: bob.cookie, origin: ORIGIN },
      payload: { url: "https://example.com/s13-bob-only", title: "Bob Private Resource" },
    });

    // Verify bounded SQL query count (<= 6 data queries, actually strictly 5!) using single-client spy
    const countPool = createDatabasePool(testDbConfig, {
      applicationName: "sr-s13-query-counter",
      max: 1,
    });
    let sqlDataCount = 0;
    const origConnect = countPool.connect.bind(countPool);
    (countPool as unknown as { connect: () => Promise<unknown> }).connect = async () => {
      const client = await origConnect();
      const origQuery = client.query.bind(client);
      (client as unknown as { query: (...args: unknown[]) => unknown }).query = (
        text: unknown,
        ...rest: unknown[]
      ) => {
        const s = typeof text === "string" ? text.trim().toUpperCase() : "";
        if (
          s &&
          !s.startsWith("BEGIN") &&
          !s.startsWith("COMMIT") &&
          !s.startsWith("ROLLBACK") &&
          !s.startsWith("SELECT SET_CONFIG")
        ) {
          sqlDataCount += 1;
        }
        return (origQuery as (...a: unknown[]) => unknown)(text, ...rest);
      };
      return client;
    };
    try {
      const snap = await getDashboardSnapshot(countPool, alice.userId, {
        serverAiAvailable: true,
      });
      expect(sqlDataCount).toBe(5);
      expect(snap.summary.processingActive).toBe(1);
    } finally {
      await closeDatabasePool(countPool);
    }

    // Alternating pooled requests verify zero tenant-context leakage between Alice and Bob
    const resA = await app.inject({
      method: "GET",
      url: "/api/dashboard",
      headers: { cookie: alice.cookie },
    });
    const resB = await app.inject({
      method: "GET",
      url: "/api/dashboard",
      headers: { cookie: bob.cookie },
    });
    const resA2 = await app.inject({
      method: "GET",
      url: "/api/dashboard",
      headers: { cookie: alice.cookie },
    });

    expect(resA.statusCode).toBe(200);
    expect(resB.statusCode).toBe(200);
    expect(resA2.statusCode).toBe(200);

    const rawA = resA.body;
    expect(Buffer.byteLength(rawA, "utf8")).toBeLessThan(65_536);
    expect(rawA).not.toContain(secretNote);
    expect(rawA).not.toContain(secretBody);
    expect(rawA).not.toContain(secretAi);
    expect(rawA).not.toContain("Bob Private Resource");

    const dataA = dashboardResponseSchema.parse(resA.json());
    expect(dataA.summary).toMatchObject({
      activeResources: 6,
      archivedResources: 1,
      unreviewedResources: 4,
      reviewedResources: 1,
      completedResources: 1,
      favourites: 2,
      overdueReminders: 2,
      upcomingReminders: 3,
      processingActive: 1,
      unreadNotifications: 1,
    });
    expect(dataA.recentResources).toHaveLength(5);
    expect(dataA.overdueReminders).toHaveLength(2);
    expect(dataA.overdueReminders[0]!.resourceId).toBe(createdIds[0]); // oldest overdue first!
    expect(dataA.upcomingReminders).toHaveLength(3);
    expect(dataA.favourites).toHaveLength(2);
    expect(dataA.inboxResources).toHaveLength(4);
    expect(dataA.processing.extractionWaiting).toBe(1);
    expect(dataA.processing.enrichmentWaiting).toBe(1);
    expect(dataA.processing.extractionFailedOrLimited).toBe(1);
    expect(dataA.processing.enrichmentQuotaLimited).toBe(1);
    expect(dataA.notifications).toHaveLength(1);
    expect(dataA.notifications[0]!.readAt).toBeNull(); // opening dashboard did NOT mark read!

    // Bob sees strictly Bob's single resource and zero of Alice's data
    const dataB = dashboardResponseSchema.parse(resB.json());
    expect(dataB.summary.activeResources).toBe(1);
    expect(dataB.summary.archivedResources).toBe(0);
    expect(dataB.summary.unreadNotifications).toBe(0);
    expect(dataB.summary.overdueReminders).toBe(0);
    expect(dataB.recentResources[0]!.title).toBe("Bob Private Resource");
  });

  it("FIX-S13R-01: reconciles authoritative extraction/enrichment statuses and errors across all job states with library/detail parity", async () => {
    await clearData();
    const alice = await registerUser(
      "Alice Recon",
      "s13-recon-alice@example.invalid",
      PASS_A,
      true,
    );

    // Enable user AI consent so eligible auto_enrichment_pending is evaluated honestly
    await migPool.query(
      `UPDATE app.user_preferences SET ai_enrichment_enabled = true WHERE user_id = $1`,
      [alice.userId],
    );

    const makeRes = async (slug: string, title: string) => {
      const r = await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { url: `https://example.com/s13r-${slug}`, title },
      });
      expect(r.statusCode).toBe(201);
      return (r.json() as { id: string }).id;
    };

    const idQueued = await makeRes("queued", "Case 1 Queued");
    const idRunning = await makeRes("running", "Case 2 Running");
    const idLeaseExpired = await makeRes("lease-exp", "Case 3 Lease Expired");
    const idCancelled = await makeRes("cancelled", "Case 4 Cancelled");
    const idDeadLetter = await makeRes("dead-letter", "Case 5 Dead Letter");
    const idSucceededNoResult = await makeRes("succ-no-res", "Case 6 Succeeded No Result");
    const idMissingJob = await makeRes("missing-job", "Case 7 Missing Job");
    const idPendingAuto = await makeRes("pending-auto", "Case 8 Pending Auto Reconciliation");
    const idDualActive = await makeRes("dual-active", "Case 9 Dual Active Unique Count");

    // Reset auto-queued extraction rows under RLS so every fixture represents an exact controlled state
    await withUserTransaction(pool, alice.userId, async (tx) => {
      await tx.query(`DELETE FROM app.resource_extractions WHERE user_id = $1`, [alice.userId]);
    });

    const nowSql = "date_trunc('milliseconds', clock_timestamp())";
    const insertJob = async (
      resourceId: string,
      jobType: "resource.extract" | "resource.enrich",
      status: "queued" | "running" | "succeeded" | "dead_letter" | "cancelled",
      opts: { leaseExpired?: boolean; errorCode?: string | null; keySuffix?: string } = {},
    ) => {
      const jobId = randomUUID();
      const key = `${jobType}:${resourceId}:${opts.keySuffix ?? status}`;
      if (status === "queued") {
        await migPool.query(
          `INSERT INTO app.background_jobs (id, job_type, user_id, resource_id, status, idempotency_key, attempt_count, max_attempts, last_error_code, payload)
           VALUES ($1, $2, $3, $4, 'queued', $5, 0, 3, $6, '{}'::jsonb)`,
          [jobId, jobType, alice.userId, resourceId, key, opts.errorCode ?? null],
        );
      } else if (status === "running") {
        const leaseExpr = opts.leaseExpired
          ? `${nowSql} - interval '10 minutes'`
          : `${nowSql} + interval '5 minutes'`;
        await migPool.query(
          `INSERT INTO app.background_jobs (id, job_type, user_id, resource_id, status, idempotency_key, attempt_count, max_attempts, lease_token, lease_owner, lease_expires_at, last_attempt_at, payload)
           VALUES ($1, $2, $3, $4, 'running', $5, 1, 3, $6, 'w1', ${leaseExpr}, ${nowSql}, '{}'::jsonb)`,
          [jobId, jobType, alice.userId, resourceId, key, randomUUID()],
        );
      } else if (status === "succeeded") {
        await migPool.query(
          `INSERT INTO app.background_jobs (id, job_type, user_id, resource_id, status, idempotency_key, attempt_count, max_attempts, last_attempt_at, completed_at, payload)
           VALUES ($1, $2, $3, $4, 'succeeded', $5, 1, 3, ${nowSql}, ${nowSql}, '{}'::jsonb)`,
          [jobId, jobType, alice.userId, resourceId, key],
        );
      } else if (status === "dead_letter") {
        await migPool.query(
          `INSERT INTO app.background_jobs (id, job_type, user_id, resource_id, status, idempotency_key, attempt_count, max_attempts, completed_at, last_error_code, payload)
           VALUES ($1, $2, $3, $4, 'dead_letter', $5, 3, 3, ${nowSql}, $6, '{}'::jsonb)`,
          [jobId, jobType, alice.userId, resourceId, key, opts.errorCode ?? "TIMEOUT"],
        );
      } else {
        await migPool.query(
          `INSERT INTO app.background_jobs (id, job_type, user_id, resource_id, status, idempotency_key, attempt_count, max_attempts, completed_at, payload)
           VALUES ($1, $2, $3, $4, 'cancelled', $5, 0, 3, ${nowSql}, '{}'::jsonb)`,
          [jobId, jobType, alice.userId, resourceId, key],
        );
      }
      return jobId;
    };

    const jQueued = await insertJob(idQueued, "resource.extract", "queued");
    const jRunning = await insertJob(idRunning, "resource.extract", "running");
    const jLeaseExp = await insertJob(idLeaseExpired, "resource.extract", "running", {
      leaseExpired: true,
    });
    const jCancelled = await insertJob(idCancelled, "resource.extract", "cancelled");
    const jDead = await insertJob(idDeadLetter, "resource.extract", "dead_letter", {
      errorCode: "DNS_TIMEOUT",
    });
    const jSuccNoRes = await insertJob(idSucceededNoResult, "resource.extract", "succeeded");
    const jDualExt = await insertJob(idDualActive, "resource.extract", "queued");
    const jDualEnr = await insertJob(idDualActive, "resource.enrich", "running");

    await migPool.query(
      `INSERT INTO app.resource_extractions (resource_id, user_id, extraction_status, generation, active_job_id, extracted_at, auto_enrichment_pending)
       VALUES
         ($1, $10, 'queued', 1, $11, NULL, false),
         ($2, $10, 'processing', 1, $12, NULL, false),
         ($3, $10, 'processing', 1, $13, NULL, false),
         ($4, $10, 'queued', 1, $14, NULL, false),
         ($5, $10, 'processing', 1, $15, NULL, false),
         ($6, $10, 'processing', 1, $16, NULL, false),
         ($7, $10, 'queued', 1, NULL, NULL, false),
         ($8, $10, 'extracted', 1, NULL, ${nowSql}, true),
         ($9, $10, 'queued', 1, $17, NULL, false)`,
      [
        idQueued,
        idRunning,
        idLeaseExpired,
        idCancelled,
        idDeadLetter,
        idSucceededNoResult,
        idMissingJob,
        idPendingAuto,
        idDualActive,
        alice.userId,
        jQueued,
        jRunning,
        jLeaseExp,
        jCancelled,
        jDead,
        jSuccNoRes,
        jDualExt,
      ],
    );
    // Also seed active enrichment on Case 9 (unique resource count = 4 active total, NOT 5!)
    // and an orphaned 'queued' enrichment with missing active_job_id on Case 7 (must show 'failed'!)
    await migPool.query(
      `INSERT INTO app.resource_enrichments (resource_id, user_id, enrichment_status, generation, source_extraction_generation, active_job_id)
       VALUES
         ($1, $3, 'processing', 1, 1, $4),
         ($2, $3, 'queued', 1, 1, NULL)`,
      [idDualActive, idMissingJob, alice.userId, jDualEnr],
    );

    // Build snapshot with serverAiAvailable = true
    const snap = await getDashboardSnapshot(pool, alice.userId, { serverAiAvailable: true });
    expect(snap.processing.pendingAutoEnrichment).toBe(1);
    // Active resources: Case 1 (queued), Case 2 (processing), Case 3 (lease expired -> queued), Case 9 (dual active -> counted ONCE!)
    expect(snap.summary.processingActive).toBe(4);
    expect(snap.processing.activeTotal).toBe(4);
    expect(snap.processing.extractionWaiting).toBe(4);
    expect(snap.processing.enrichmentWaiting).toBe(1); // ONLY Case 9; Case 7 orphan & Case 8 pending auto are NOT queued!
    expect(snap.processing.extractionCompleted).toBe(1); // Case 8
    expect(snap.processing.extractionFailedOrLimited).toBe(4); // Cases 4, 5, 6, 7
    expect(snap.processing.enrichmentFailed).toBe(1); // Case 7 orphan

    // Verify exact parity with Library (`GET /api/resources`) and Detail (`GET /api/resources/:id`)
    const libRes = await app.inject({
      method: "GET",
      url: "/api/resources?limit=25",
      headers: { cookie: alice.cookie },
    });
    expect(libRes.statusCode).toBe(200);
    const libItems = (
      libRes.json() as {
        items: Array<{ id: string; extraction?: { status: string; errorCode: string | null } }>;
      }
    ).items;
    const libById = new Map(libItems.map((it) => [it.id, it.extraction]));

    const expectedExt: Array<[string, string, string | null]> = [
      [idQueued, "queued", null],
      [idRunning, "processing", null],
      [idLeaseExpired, "queued", "TIMEOUT"],
      [idCancelled, "failed", "EXTRACTION_CANCELLED"],
      [idDeadLetter, "failed", "DNS_TIMEOUT"],
      [idSucceededNoResult, "failed", "PARSE_FAILED"],
      [idMissingJob, "failed", "RETRIES_EXHAUSTED"],
      [idPendingAuto, "extracted", null],
      [idDualActive, "queued", null],
    ];
    for (const [id, status, errorCode] of expectedExt) {
      expect(libById.get(id)?.status, `Library status for ${id}`).toBe(status);
      expect(libById.get(id)?.errorCode ?? null, `Library error for ${id}`).toBe(errorCode);
      const detRes = await app.inject({
        method: "GET",
        url: `/api/resources/${id}`,
        headers: { cookie: alice.cookie },
      });
      expect(detRes.statusCode).toBe(200);
      const detExt = (
        detRes.json() as { extraction?: { status: string; errorCode: string | null } }
      ).extraction;
      expect(detExt?.status, `Detail status for ${id}`).toBe(status);
      expect(detExt?.errorCode ?? null, `Detail error for ${id}`).toBe(errorCode);
    }

    // Verify top-5 processing items expose authoritative statuses, error codes & pending auto flag
    const byId = new Map(snap.processing.items.map((it) => [it.id, it]));
    expect(byId.get(idRunning)?.extractionStatus).toBe("processing");
    expect(byId.get(idQueued)?.extractionStatus).toBe("queued");
    expect(byId.get(idLeaseExpired)?.extractionStatus).toBe("queued");
    expect(byId.get(idLeaseExpired)?.extractionErrorCode).toBe("TIMEOUT");
    expect(byId.get(idDualActive)?.extractionStatus).toBe("queued");
    expect(byId.get(idDualActive)?.enrichmentStatus).toBe("processing");
    expect(byId.get(idPendingAuto)?.autoEnrichmentPending).toBe(true);
    expect(byId.get(idPendingAuto)?.enrichmentStatus).toBe("not_requested");
  });
});
