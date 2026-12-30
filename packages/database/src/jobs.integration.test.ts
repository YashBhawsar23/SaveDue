import { randomUUID } from "node:crypto";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createVerifiedTestDbGuard } from "../../../tests/support/verified-test-db.js";
import {
  runPreLockedMigrationsDown,
  runPreLockedMigrationsUp,
} from "../../../tests/support/migration-rollback.js";
import {
  assertSameTestDatabaseTarget,
  cancelQueuedJob,
  checkDatabaseReadiness,
  claimJobs,
  cleanupTerminalJobs,
  closeDatabasePool,
  completeJobSucceeded,
  createDatabasePool,
  enqueueJob,
  failJobAttempt,
  getJobByIdForUser,
  inspectQueueStats,
  JobIdempotencyConflictError,
  listJobsForResource,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  loadTestWorkerDatabaseConfig,
  parseEffectiveConnectionTarget,
  reclaimExpiredLeases,
  renewJobLease,
  runMigrationsDown,
  runMigrationsUp,
  verifyConnectedDatabaseIdentity,
  verifyLeaseOwnershipTx,
  withTransaction,
  withUserTransaction,
} from "./index.js";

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

describe("Stage 08 / 08-R — durable PostgreSQL job queue, fencing & idempotency (real PostgreSQL 18.6)", () => {
  let appPool: Pool;
  let workerPool: Pool;
  let workerPool2: Pool;
  const dbGuard = createVerifiedTestDbGuard();

  const clearData = async () => {
    dbGuard.assertVerified();
    await appPool.query("DELETE FROM app.users WHERE email LIKE 's8-q-%@example.invalid'");
  };

  async function seedUserWithResource(emailSuffix: string) {
    const userId = randomUUID();
    const resourceId = randomUUID();
    const email = `s8-q-${emailSuffix}-${userId.slice(0, 8)}@example.invalid`;
    await withUserTransaction(appPool, userId, async (tx) => {
      await tx.query(
        "INSERT INTO app.users (id, name, email, email_verified) VALUES ($1, 'S8 User', $2, true)",
        [userId, email],
      );
      await tx.query(
        `INSERT INTO app.resources (id, user_id, original_url, normalised_url, user_title)
         VALUES ($1, $2, $3, $3, 'S8 Resource')`,
        [resourceId, userId, `https://s8-${userId}.example.invalid/item`],
      );
    });
    return { userId, resourceId, email };
  }

  beforeAll(async () => {
    const acquired = await dbGuard.verifyAndAcquire({
      createRuntimePool: () =>
        createDatabasePool(testDbConfig, { applicationName: "sr-s8-app-test" }),
      createMigrationPool: () =>
        createDatabasePool(
          { ...testDbConfig, connectionString: testMigrationUrl },
          { applicationName: "sr-s8-mig-test" },
        ),
      expectedRuntime,
      expectedMigration: expectedMig,
      verifyIdentity: verifyConnectedDatabaseIdentity,
      closePool: closeDatabasePool,
    });
    appPool = acquired.runtimePool;
    await runMigrationsUp({ databaseUrl: testMigrationUrl });

    workerPool = createDatabasePool(testWorkerConfig, { applicationName: "sr-s8-worker-1" });
    workerPool2 = createDatabasePool(testWorkerConfig, { applicationName: "sr-s8-worker-2" });
    await verifyConnectedDatabaseIdentity(workerPool, {
      expectedDatabase: expectedWorker.database,
      expectedRole: expectedWorker.username,
      requireRestricted: true,
    });
    await clearData();
  });

  afterAll(async () => {
    await dbGuard.cleanup({
      closeResources: async () => {
        await Promise.allSettled([
          workerPool ? closeDatabasePool(workerPool) : Promise.resolve(),
          workerPool2 ? closeDatabasePool(workerPool2) : Promise.resolve(),
        ]);
      },
      destructiveCleanup: clearData,
    });
  });

  it("enforces strict worker & app role boundaries (incl. revoked app DELETE in 0008), RLS, and composite FK", async () => {
    await clearData();
    const alice = await seedUserWithResource("alice-sec");
    const bob = await seedUserWithResource("bob-sec");

    for (const forbidden of [
      "app.users",
      "app.sessions",
      "app.accounts",
      "app.verifications",
      "app.rate_limits",
      "app.categories",
      "app.tags",
      "app.resource_tags",
      "app.personal_notes",
      "app.pgmigrations",
    ]) {
      await expect(workerPool.query(`SELECT 1 FROM ${forbidden} LIMIT 1`)).rejects.toMatchObject({
        code: "42501",
      });
    }

    // Stage 10: worker has column-restricted SELECT (user_id, ai_enrichment_enabled) on
    // app.user_preferences strictly scoped to actively leased running `resource.enrich` jobs.
    await expect(
      workerPool.query("SELECT timezone FROM app.user_preferences LIMIT 1"),
    ).rejects.toMatchObject({ code: "42501" });
    expect(
      (
        await workerPool.query(
          "SELECT user_id, ai_enrichment_enabled FROM app.user_preferences LIMIT 1",
        )
      ).rowCount,
    ).toBe(0);

    // Stage 09: worker has column-restricted SELECT (id, user_id, normalised_url) on app.resources
    // strictly scoped to actively leased running `resource.extract` jobs only.
    for (const forbiddenCol of ["user_title", "user_description", "original_url"]) {
      await expect(
        workerPool.query(`SELECT ${forbiddenCol} FROM app.resources LIMIT 1`),
      ).rejects.toMatchObject({ code: "42501" });
    }
    expect((await workerPool.query("SELECT id FROM app.resources")).rowCount).toBe(0);

    await expect(
      workerPool.query(
        `INSERT INTO app.background_jobs (user_id, job_type, idempotency_key)
         VALUES ($1, 'test.forged', 'k1')`,
        [alice.userId],
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      workerPool.query("UPDATE app.background_jobs SET user_id = $1 WHERE false", [bob.userId]),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      workerPool.query("UPDATE app.background_jobs SET payload = '{}'::jsonb WHERE false"),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      workerPool.query(
        "UPDATE app.background_jobs SET request_schedule_kind = 'scheduled' WHERE false",
      ),
    ).rejects.toMatchObject({ code: "42501" });

    await expect(
      withUserTransaction(appPool, alice.userId, (tx) =>
        enqueueJob(tx, {
          userId: alice.userId,
          resourceId: bob.resourceId,
          jobType: "test.cross_account",
          idempotencyKey: "cross-acct-1",
        }),
      ),
    ).rejects.toMatchObject({ code: "23503" });

    await expect(
      withUserTransaction(appPool, alice.userId, (tx) =>
        tx.query(
          `INSERT INTO app.background_jobs
             (user_id, job_type, status, attempt_count, lease_token, lease_owner, lease_expires_at, last_attempt_at, idempotency_key)
           VALUES ($1, 'test.forged', 'running', 1, gen_random_uuid(), 'fake', now() + interval '1 hour', now(), 'forge-1')`,
          [alice.userId],
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });

    const { job: aliceJob } = await withUserTransaction(appPool, alice.userId, (tx) =>
      enqueueJob(tx, {
        userId: alice.userId,
        resourceId: alice.resourceId,
        jobType: "test.sec_check",
        idempotencyKey: "sec-1",
      }),
    );

    expect(
      await withUserTransaction(appPool, bob.userId, (tx) =>
        getJobByIdForUser(tx, bob.userId, aliceJob.id),
      ),
    ).toBeNull();
    expect(
      await withUserTransaction(appPool, bob.userId, (tx) =>
        cancelQueuedJob(tx, bob.userId, aliceJob.id),
      ),
    ).toBe(false);

    // Direct DELETE revoked from app runtime role after migration 0008.
    await expect(
      withUserTransaction(appPool, alice.userId, (tx) =>
        tx.query("DELETE FROM app.background_jobs WHERE id = $1", [aliceJob.id]),
      ),
    ).rejects.toMatchObject({ code: "42501" });

    await expect(
      withUserTransaction(appPool, alice.userId, (tx) =>
        tx.query("UPDATE app.background_jobs SET attempt_count = 1 WHERE id = $1", [aliceJob.id]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      withUserTransaction(appPool, alice.userId, (tx) =>
        tx.query(
          "UPDATE app.background_jobs SET status = 'succeeded', completed_at = now() WHERE id = $1",
          [aliceJob.id],
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });

    const delQueued = await workerPool.query("DELETE FROM app.background_jobs WHERE id = $1", [
      aliceJob.id,
    ]);
    expect(delQueued.rowCount).toBe(0);
  });

  it("enforces complete immutable enqueue idempotency across payload, type, resource, maxAttempts, schedule, retries, completion, users, and legacy rows (FIX-S8R-05)", async () => {
    await clearData();
    const alice = await seedUserWithResource("alice-idem");
    const bob = await seedUserWithResource("bob-idem");
    const scheduledTime = new Date(Date.now() + 120_000);
    const otherScheduledTime = new Date(scheduledTime.getTime() + 5_000);

    // Rollback leaves zero orphaned jobs.
    await expect(
      withUserTransaction(appPool, alice.userId, async (tx) => {
        await enqueueJob(tx, {
          userId: alice.userId,
          resourceId: alice.resourceId,
          jobType: "test.rollback",
          idempotencyKey: "rb-1",
        });
        throw new Error("simulated caller rollback");
      }),
    ).rejects.toThrow("simulated caller rollback");
    expect(
      await withUserTransaction(appPool, alice.userId, (tx) =>
        listJobsForResource(tx, alice.userId, alice.resourceId),
      ),
    ).toHaveLength(0);

    // Concurrent identical requests deduplicate cleanly.
    const [r1, r2] = await Promise.all([
      withUserTransaction(appPool, alice.userId, (tx) =>
        enqueueJob(tx, {
          userId: alice.userId,
          resourceId: alice.resourceId,
          jobType: "test.dedupe",
          idempotencyKey: "dup-1",
          maxAttempts: 3,
          payload: { b: 2, a: 1 },
        }),
      ),
      withUserTransaction(appPool, alice.userId, (tx) =>
        enqueueJob(tx, {
          userId: alice.userId,
          resourceId: alice.resourceId,
          jobType: "test.dedupe",
          idempotencyKey: "dup-1",
          maxAttempts: 3,
          payload: { a: 1, b: 2 },
        }),
      ),
    ]);
    expect([r1.status, r2.status].sort()).toEqual(["duplicate", "enqueued"]);
    expect(r1.job.id).toBe(r2.job.id);
    expect(r1.job.requestScheduleKind).toBe("immediate");

    // Different user may reuse the exact same idempotency key independently.
    const bobSameKey = await withUserTransaction(appPool, bob.userId, (tx) =>
      enqueueJob(tx, {
        userId: bob.userId,
        resourceId: bob.resourceId,
        jobType: "test.dedupe",
        idempotencyKey: "dup-1",
        maxAttempts: 3,
        payload: { a: 1, b: 2 },
      }),
    );
    expect(bobSameKey.status).toBe("enqueued");
    expect(bobSameKey.job.id).not.toBe(r1.job.id);

    // Conflicts: payload, jobType, resourceId, maxAttempts, omitted-vs-explicit runAt.
    for (const conflict of [
      {
        jobType: "test.dedupe",
        resourceId: alice.resourceId,
        maxAttempts: 3,
        payload: { a: 999 },
      },
      {
        jobType: "test.other",
        resourceId: alice.resourceId,
        maxAttempts: 3,
        payload: { a: 1, b: 2 },
      },
      { jobType: "test.dedupe", resourceId: null, maxAttempts: 3, payload: { a: 1, b: 2 } },
      {
        jobType: "test.dedupe",
        resourceId: alice.resourceId,
        maxAttempts: 4,
        payload: { a: 1, b: 2 },
      },
      {
        jobType: "test.dedupe",
        resourceId: alice.resourceId,
        maxAttempts: 3,
        runAt: scheduledTime,
        payload: { a: 1, b: 2 },
      },
    ]) {
      await expect(
        withUserTransaction(appPool, alice.userId, (tx) =>
          enqueueJob(tx, { userId: alice.userId, idempotencyKey: "dup-1", ...conflict }),
        ),
      ).rejects.toBeInstanceOf(JobIdempotencyConflictError);
    }

    // Scheduled job: different requested runAt produces conflict; identical deduplicates.
    const sched = await withUserTransaction(appPool, alice.userId, (tx) =>
      enqueueJob(tx, {
        userId: alice.userId,
        jobType: "test.sched",
        idempotencyKey: "sched-1",
        runAt: scheduledTime,
      }),
    );
    expect(sched.job.requestScheduleKind).toBe("scheduled");
    await expect(
      withUserTransaction(appPool, alice.userId, (tx) =>
        enqueueJob(tx, {
          userId: alice.userId,
          jobType: "test.sched",
          idempotencyKey: "sched-1",
          runAt: otherScheduledTime,
        }),
      ),
    ).rejects.toBeInstanceOf(JobIdempotencyConflictError);

    // Retry mutates run_at, NOT requested_run_at/request_schedule_kind -> duplicate STILL matches!
    const [claimed] = await claimJobs(workerPool, {
      workerId: "w-idem",
      batchSize: 1,
      leaseDurationMs: 10_000,
    });
    expect(claimed?.id).toBe(r1.job.id);
    await failJobAttempt(workerPool, {
      jobId: r1.job.id,
      leaseToken: claimed!.leaseToken,
      workerId: "w-idem",
      errorCode: "TRANSIENT",
      permanent: false,
      retryDelayMs: 60_000,
    });
    const dupAfterRetry = await withUserTransaction(appPool, alice.userId, (tx) =>
      enqueueJob(tx, {
        userId: alice.userId,
        resourceId: alice.resourceId,
        jobType: "test.dedupe",
        idempotencyKey: "dup-1",
        maxAttempts: 3,
        payload: { b: 2, a: 1 },
      }),
    );
    expect(dupAfterRetry.status).toBe("duplicate");

    // Duplicate after succeeded completion still deduplicates during retention window.
    await workerPool.query(
      "UPDATE app.background_jobs SET run_at = clock_timestamp() - interval '1 second' WHERE id = $1",
      [r1.job.id],
    );
    const [claimed2] = await claimJobs(workerPool, {
      workerId: "w-idem",
      batchSize: 1,
      leaseDurationMs: 10_000,
    });
    await completeJobSucceeded(workerPool, {
      jobId: r1.job.id,
      leaseToken: claimed2!.leaseToken,
      workerId: "w-idem",
    });
    const dupAfterDone = await withUserTransaction(appPool, alice.userId, (tx) =>
      enqueueJob(tx, {
        userId: alice.userId,
        resourceId: alice.resourceId,
        jobType: "test.dedupe",
        idempotencyKey: "dup-1",
        maxAttempts: 3,
        payload: { a: 1, b: 2 },
      }),
    );
    expect(dupAfterDone.status).toBe("duplicate");

    // Genuine legacy pre-0008 row (request_schedule_kind = NULL, requested_run_at = NULL) fails closed with conflict!
    const legacyInsert = await withUserTransaction(appPool, bob.userId, (tx) =>
      tx.query<{ id: string }>(
        `INSERT INTO app.background_jobs (user_id, resource_id, job_type, max_attempts, idempotency_key, payload, request_schedule_kind, requested_run_at)
         VALUES ($1, $2, 'test.legacy', 3, 'legacy-1', '{}'::jsonb, NULL, NULL)
         RETURNING id`,
        [bob.userId, bob.resourceId],
      ),
    );
    const legacyJobId = legacyInsert.rows[0]!.id;
    const upgradedLegacy = await withUserTransaction(appPool, bob.userId, (tx) =>
      getJobByIdForUser(tx, bob.userId, legacyJobId),
    );
    expect(upgradedLegacy?.requestScheduleKind).toBeNull();
    expect(upgradedLegacy?.requestedRunAt).toBeNull();

    await expect(
      withUserTransaction(appPool, bob.userId, (tx) =>
        enqueueJob(tx, {
          userId: bob.userId,
          resourceId: bob.resourceId,
          jobType: "test.legacy",
          idempotencyKey: "legacy-1",
          maxAttempts: 3,
          payload: {},
        }),
      ),
    ).rejects.toBeInstanceOf(JobIdempotencyConflictError);
  });

  it("uses authoritative clock_timestamp() under held transactions and row-lock contention (FIX-S8R-04)", async () => {
    await clearData();
    const alice = await seedUserWithResource("alice-clock");
    const { job } = await withUserTransaction(appPool, alice.userId, (tx) =>
      enqueueJob(tx, { userId: alice.userId, jobType: "test.clock", idempotencyKey: "clk-1" }),
    );
    const [claimed] = await claimJobs(workerPool, {
      workerId: "w-clk",
      batchSize: 1,
      leaseDurationMs: 1000, // 1s short lease
    });
    expect(claimed?.id).toBe(job.id);
    const fence = { jobId: job.id, leaseToken: claimed!.leaseToken, workerId: "w-clk" };

    // (A) Transaction started BEFORE lease expiry; verifyLeaseOwnershipTx called AFTER expiry MUST return false!
    const longTxOk = await withTransaction(workerPool, async (tx) => {
      // Force transaction-start `now()` BEFORE lease expires.
      await tx.query("SELECT now()");
      await new Promise((r) => setTimeout(r, 1200));
      return verifyLeaseOwnershipTx(tx, fence);
    });
    expect(longTxOk).toBe(false);

    // (B) Row-lock contention: renew/complete/fail started while valid, blocked until AFTER expiry!
    const { job: job2 } = await withUserTransaction(appPool, alice.userId, (tx) =>
      enqueueJob(tx, { userId: alice.userId, jobType: "test.lock", idempotencyKey: "clk-2" }),
    );
    const [c2] = await claimJobs(workerPool, {
      workerId: "w-clk",
      batchSize: 1,
      leaseDurationMs: 1000,
    });
    const fence2 = { jobId: job2.id, leaseToken: c2!.leaseToken, workerId: "w-clk" };

    let releaseLock!: () => void;
    const lockHeld = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    let lockerReady!: () => void;
    const readyPromise = new Promise<void>((resolve) => {
      lockerReady = resolve;
    });

    const lockerPromise = withTransaction(workerPool2, async (tx) => {
      await tx.query("SELECT id FROM app.background_jobs WHERE id = $1 FOR UPDATE", [job2.id]);
      lockerReady();
      await lockHeld;
    });
    await readyPromise;

    // Launch all 3 fenced mutations WHILE lease is still valid (they block on row lock).
    const renewP = renewJobLease(workerPool, { ...fence2, leaseDurationMs: 10_000 });
    const completeP = completeJobSucceeded(workerPool, fence2);
    const failP = failJobAttempt(workerPool, {
      ...fence2,
      errorCode: "LATE_LOCK",
      permanent: true,
      retryDelayMs: 0,
    });

    // Wait past lease expiry before releasing lock!
    await new Promise((r) => setTimeout(r, 1200));
    releaseLock();
    await lockerPromise;

    expect(await renewP).toBe(false);
    expect(await completeP).toBe(false);
    expect(await failP).toEqual({ updated: false });
  });

  it("cascades resource and account deletions and blocks in-flight completion", async () => {
    await clearData();
    const alice = await seedUserWithResource("alice-del");
    const bob = await seedUserWithResource("bob-del");

    const { job: aliceJob } = await withUserTransaction(appPool, alice.userId, (tx) =>
      enqueueJob(tx, {
        userId: alice.userId,
        resourceId: alice.resourceId,
        jobType: "test.delete_race",
        idempotencyKey: "del-1",
      }),
    );
    await withUserTransaction(appPool, bob.userId, (tx) =>
      enqueueJob(tx, {
        userId: bob.userId,
        resourceId: bob.resourceId,
        jobType: "test.bob_keep",
        idempotencyKey: "bob-1",
      }),
    );

    const claimed = await claimJobs(workerPool, {
      workerId: "w1",
      batchSize: 5,
      leaseDurationMs: 15_000,
    });
    const aliceClaimed = claimed.find((j) => j.id === aliceJob.id)!;

    await withUserTransaction(appPool, alice.userId, (tx) =>
      tx.query("DELETE FROM app.resources WHERE user_id = $1 AND id = $2", [
        alice.userId,
        alice.resourceId,
      ]),
    );
    expect(
      await completeJobSucceeded(workerPool, {
        jobId: aliceClaimed.id,
        leaseToken: aliceClaimed.leaseToken,
        workerId: "w1",
      }),
    ).toBe(false);
    expect(
      await withUserTransaction(appPool, alice.userId, (tx) =>
        getJobByIdForUser(tx, alice.userId, aliceJob.id),
      ),
    ).toBeNull();

    await appPool.query("DELETE FROM app.users WHERE id = $1", [bob.userId]);
    const stats = await inspectQueueStats(workerPool);
    expect(stats.running).toBe(0);
  });

  it("cleans only aged terminal jobs and supports migration 0008 down/up preserving data", async () => {
    await clearData();
    const alice = await seedUserWithResource("alice-ret");

    const { job: oldJob } = await withUserTransaction(appPool, alice.userId, (tx) =>
      enqueueJob(tx, { userId: alice.userId, jobType: "test.old", idempotencyKey: "old-1" }),
    );
    const { job: freshQueued } = await withUserTransaction(appPool, alice.userId, (tx) =>
      enqueueJob(tx, {
        userId: alice.userId,
        jobType: "test.keep_queued",
        idempotencyKey: "keep-1",
        runAt: new Date(Date.now() + 60_000),
      }),
    );

    const [claimedOld] = await claimJobs(workerPool, {
      workerId: "w1",
      batchSize: 1,
      leaseDurationMs: 10_000,
    });
    expect(
      await completeJobSucceeded(workerPool, {
        jobId: oldJob.id,
        leaseToken: claimedOld!.leaseToken,
        workerId: "w1",
      }),
    ).toBe(true);

    await workerPool.query(
      "UPDATE app.background_jobs SET completed_at = clock_timestamp() - interval '10 days' WHERE id = $1",
      [oldJob.id],
    );
    expect(
      await cleanupTerminalJobs(workerPool, { olderThanMs: 7 * 86_400_000, batchSize: 10 }),
    ).toBe(1);
    const stats = await inspectQueueStats(workerPool);
    expect(stats.queued).toBe(1);
    expect(stats.succeeded).toBe(0);

    // Migration 0016 is intentionally forward-only; queued row & stage markers remain intact.
    await runPreLockedMigrationsDown({ databaseUrl: testMigrationUrl }, 3);
    try {
      await expect(runMigrationsDown({ databaseUrl: testMigrationUrl }, 1)).rejects.toThrow(
        /forward-only/i,
      );
    } finally {
      await runPreLockedMigrationsUp({ databaseUrl: testMigrationUrl });
    }
    expect(await checkDatabaseReadiness(appPool, { requiredStageVersion: "stage-08" })).toEqual({
      ready: false,
      reason: "migrations_missing",
    });
    expect(await checkDatabaseReadiness(appPool, { requiredStageVersion: "stage-12" })).toEqual({
      ready: true,
    });
    await runMigrationsUp({ databaseUrl: testMigrationUrl });
    const preserved = await withUserTransaction(appPool, alice.userId, (tx) =>
      getJobByIdForUser(tx, alice.userId, freshQueued.id),
    );
    expect(preserved?.id).toBe(freshQueued.id);
    expect(preserved?.status).toBe("queued");

    // Reclaim expired final attempt check.
    const { job: expJob } = await withUserTransaction(appPool, alice.userId, (tx) =>
      enqueueJob(tx, {
        userId: alice.userId,
        jobType: "test.exp",
        idempotencyKey: "exp-1",
        maxAttempts: 1,
      }),
    );
    const [expClaim] = await claimJobs(workerPool, {
      workerId: "w1",
      batchSize: 1,
      leaseDurationMs: 10_000,
    });
    expect(expClaim?.id).toBe(expJob.id);
    await workerPool.query(
      "UPDATE app.background_jobs SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE id = $1",
      [expJob.id],
    );
    expect(await reclaimExpiredLeases(workerPool, { limit: 10 })).toEqual({
      requeued: 0,
      deadLettered: 1,
    });
    const expRow = await withUserTransaction(appPool, alice.userId, (tx) =>
      getJobByIdForUser(tx, alice.userId, expJob.id),
    );
    expect(expRow?.status).toBe("dead_letter");
    expect(expRow?.lastErrorCode).toBe("LEASE_EXPIRED_MAX_ATTEMPTS");
  });

  it("enforces short (<250ms) PostgreSQL lock deadlines without inflating timeout (FIX-S8R3-01)", async () => {
    await clearData();
    const alice = await seedUserWithResource("alice-short-dl");
    const { job } = await withUserTransaction(appPool, alice.userId, (tx) =>
      enqueueJob(tx, {
        userId: alice.userId,
        jobType: "test.short_deadline",
        idempotencyKey: "short-dl-1",
      }),
    );
    const [claimed] = await claimJobs(workerPool, {
      workerId: "w-short-dl",
      batchSize: 1,
      leaseDurationMs: 10_000,
    });
    expect(claimed?.id).toBe(job.id);

    let releaseLock!: () => void;
    const lockHeld = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    let lockerReady!: () => void;
    const readyPromise = new Promise<void>((resolve) => {
      lockerReady = resolve;
    });

    const lockerPromise = withTransaction(workerPool2, async (tx) => {
      await tx.query("SELECT id FROM app.background_jobs WHERE id = $1 FOR UPDATE", [job.id]);
      lockerReady();
      await lockHeld;
    });
    await readyPromise;

    const startedAt = performance.now();
    let caughtError: unknown;
    try {
      await completeJobSucceeded(workerPool, {
        jobId: job.id,
        leaseToken: claimed!.leaseToken,
        workerId: "w-short-dl",
        timeoutMs: 80,
      });
    } catch (err) {
      caughtError = err;
    } finally {
      releaseLock();
      await lockerPromise;
    }
    const elapsedMs = performance.now() - startedAt;

    expect(caughtError).toBeDefined();
    const code = (caughtError as { code?: string })?.code;
    // Either PG lock_timeout (55P03) / statement_timeout (57014) or client monotonic deadline.
    expect(["55P03", "57014", "QUEUE_DEADLINE_EXCEEDED"]).toContain(code);
    expect(elapsedMs).toBeLessThan(240);

    // Job must remain running (uncorrupted) after deadline cancellation.
    const stillRunning = await withUserTransaction(appPool, alice.userId, (tx) =>
      getJobByIdForUser(tx, alice.userId, job.id),
    );
    expect(stillRunning?.status).toBe("running");
  });
});
