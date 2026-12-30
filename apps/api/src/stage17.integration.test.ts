import {
  assertSameTestDatabaseTarget,
  cleanupExpiredAuthRecords,
  cleanupExpiredRateLimits,
  closeDatabasePool,
  createDatabasePool,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  loadTestWorkerDatabaseConfig,
  parseEffectiveConnectionTarget,
  runMigrationsDown,
  runMigrationsUp,
  verifyConnectedDatabaseIdentity,
  withUserTransaction,
} from "@saved-resources/database";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createVerifiedTestDbGuard } from "../../../tests/support/verified-test-db.js";
import {
  runPreLockedMigrationsDown,
  runPreLockedMigrationsUp,
} from "../../../tests/support/migration-rollback.js";
import { buildApp, createAuthCleanupCoordinator } from "./app.js";
import { loadApiConfig } from "./config.js";

loadScopedEnvFile(".env.test");
const devEnvCheck: NodeJS.ProcessEnv = {
  ...readScopedEnvFile(".env"),
  ...readScopedEnvFile(".env.migrate"),
  ...readScopedEnvFile(".env.worker"),
  ...process.env,
};
const testConfig = loadTestDatabaseConfig(process.env, devEnvCheck);
const migrationUrl = loadTestMigrationDatabaseUrl(process.env, devEnvCheck);
const testWorkerConfig = loadTestWorkerDatabaseConfig(process.env, devEnvCheck);
assertSameTestDatabaseTarget(testConfig.connectionString, migrationUrl);
assertSameTestDatabaseTarget(testConfig.connectionString, testWorkerConfig.connectionString);
const expectedRuntime = parseEffectiveConnectionTarget(testConfig.connectionString);
const expectedMigration = parseEffectiveConnectionTarget(migrationUrl);
const expectedWorker = parseEffectiveConnectionTarget(testWorkerConfig.connectionString);

function assertDistinctRestrictedRoles(
  runtimeRole: string,
  migrationRole: string,
  workerRole: string,
): void {
  const unique = new Set([runtimeRole, migrationRole, workerRole]);
  if (unique.size !== 3) {
    throw new Error(
      `Stage 17 integration tests require three pairwise distinct restricted PostgreSQL roles (got ${runtimeRole}, ${migrationRole}, ${workerRole}).`,
    );
  }
}

assertDistinctRestrictedRoles(
  expectedRuntime.username,
  expectedMigration.username,
  expectedWorker.username,
);

const ORIGIN = "http://localhost:5173";
const PASSWORD = "CorrectHorse!BatteryStaple99";
const PREFIX = `s17-${randomUUID().slice(0, 8)}`;

function extractQuotaBackfillSql(): string {
  const migPath = path.resolve(
    import.meta.dirname,
    "../../../packages/database/migrations/0016_stage17r_quota_backfill_and_guards.sql",
  );
  const content = fs.readFileSync(migPath, "utf8");
  const start = content.indexOf("LOCK TABLE app.email_delivery_quotas");
  const end = content.indexOf("-- Hardened app.reserve_email_delivery");
  if (start === -1 || end === -1 || end <= start) {
    throw new Error("Could not locate quota backfill SQL block in migration 0016.");
  }
  return content.slice(start, end);
}

describe("Stage 17 & 17-R — Security, Privilege, Privacy & Abuse-Prevention Regressions (real PostgreSQL 18.6)", () => {
  const dbGuard = createVerifiedTestDbGuard();
  const createdUserIds: string[] = [];
  let appPool!: Pool;
  let migrationPool!: Pool;
  let workerPool: Pool | undefined;
  let app: Awaited<ReturnType<typeof buildApp>> | undefined;
  let aliceCookie = "";
  let aliceUserId = "";

  async function registerAndVerify(email: string, name: string) {
    const reg = await app!.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      payload: { email, password: PASSWORD, name },
    });
    expect(reg.statusCode).toBe(200);
    dbGuard.assertVerified();
    const res = await migrationPool.query<{ id: string }>(
      "UPDATE app.users SET email_verified = true WHERE lower(email) = lower($1) RETURNING id",
      [email],
    );
    const userId = res.rows[0]!.id;
    createdUserIds.push(userId);
    const signIn = await app!.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      payload: { email, password: PASSWORD },
    });
    expect(signIn.statusCode).toBe(200);
    const raw = signIn.headers["set-cookie"];
    const cookies = Array.isArray(raw) ? raw : [raw!];
    return { userId, cookie: cookies.map((c) => c.split(";")[0]).join("; ") };
  }

  beforeAll(async () => {
    const acquired = await dbGuard.verifyAndAcquire({
      createRuntimePool: () => createDatabasePool(testConfig),
      createMigrationPool: () =>
        createDatabasePool({ ...testConfig, connectionString: migrationUrl, poolMax: 2 }),
      expectedRuntime,
      expectedMigration,
      verifyIdentity: verifyConnectedDatabaseIdentity,
      closePool: closeDatabasePool,
      keepMigrationPool: true,
    });
    appPool = acquired.runtimePool;
    migrationPool = acquired.migrationPool!;

    try {
      workerPool = createDatabasePool(testWorkerConfig);
      await verifyConnectedDatabaseIdentity(workerPool, {
        expectedDatabase: expectedWorker.database,
        expectedRole: expectedWorker.username,
        requireRestricted: true,
      });

      const migClient = await migrationPool.connect();
      try {
        await verifyConnectedDatabaseIdentity(migClient, {
          expectedDatabase: expectedMigration.database,
          expectedRole: expectedMigration.username,
          requireRestricted: true,
        });
        await runMigrationsUp({ dbClient: migClient });
      } finally {
        migClient.release();
      }
    } catch (err) {
      if (workerPool) {
        await closeDatabasePool(workerPool).catch(() => {});
        workerPool = undefined;
      }
      await dbGuard.cleanup();
      throw err;
    }

    const apiConfig = loadApiConfig({
      NODE_ENV: "test",
      PORT: "3000",
      HOST: "127.0.0.1",
      DATABASE_URL: testConfig.connectionString,
      BETTER_AUTH_SECRET: "stage17-test-secret-key-minimum-32-chars!!",
      BETTER_AUTH_URL: "http://127.0.0.1:3000",
      APP_PUBLIC_ORIGIN: ORIGIN,
      API_PUBLIC_ORIGIN: ORIGIN,
      TRUSTED_ORIGINS: ORIGIN,
      LOG_LEVEL: "silent",
      AI_PROVIDER: "disabled",
      AUTH_TRUST_PROXY: "true",
      TRUSTED_PROXY_CIDRS: "127.0.0.1/32",
      AUTH_RATE_LIMIT_REGISTER_MAX: "50",
      AUTH_RATE_LIMIT_SIGN_IN_MAX: "50",
      RESOURCE_RATE_LIMIT_READ_MAX: "5",
      RESOURCE_RATE_LIMIT_WINDOW_SECONDS: "60",
    });
    app = await buildApp(apiConfig, { databasePool: appPool, logger: false });
    await app.ready();

    const alice = await registerAndVerify(`${PREFIX}-alice@example.invalid`, "Alice S17");
    aliceCookie = alice.cookie;
    aliceUserId = alice.userId;
  });

  afterAll(async () => {
    await dbGuard.cleanup({
      closeResources: async () => {
        if (app) await app.close().catch(() => {});
        if (workerPool) {
          await closeDatabasePool(workerPool).catch(() => {});
          workerPool = undefined;
        }
      },
      destructiveCleanup: async () => {
        if (createdUserIds.length > 0) {
          dbGuard.assertVerified();
          await migrationPool.query("DELETE FROM app.users WHERE id = ANY($1::text[])", [
            createdUserIds,
          ]);
        }
      },
    });
  });

  it("FIX-S17R-01: rejects wrong worker DB target, reused role identity, elevated role, and dev/prod worker URLs without mutating data", async () => {
    expect(() =>
      assertSameTestDatabaseTarget(
        testConfig.connectionString,
        "postgresql://saved_resources_test_worker:pw@127.0.0.1:5432/saved_resources_dev",
      ),
    ).toThrow();

    expect(() =>
      assertDistinctRestrictedRoles(
        "saved_resources_test_app",
        "saved_resources_test_migrator",
        "saved_resources_test_app",
      ),
    ).toThrow(/three pairwise distinct/);

    expect(() =>
      loadTestWorkerDatabaseConfig(
        {
          DATABASE_TEST_WORKER_URL:
            "postgresql://saved_resources_worker:pw@127.0.0.1:5432/saved_resources_dev",
        },
        {},
      ),
    ).toThrow();

    expect(() =>
      loadTestWorkerDatabaseConfig(
        {
          DATABASE_TEST_WORKER_URL:
            "postgresql://saved_resources_prod_worker:pw@db.prod.example.com:5432/saved_resources_prod?sslmode=require",
        },
        {},
      ),
    ).toThrow();

    const fakeElevatedPool = {
      query: vi.fn(async () => ({
        rows: [
          {
            db: expectedWorker.database,
            role: expectedWorker.username,
            rolsuper: false,
            rolcreatedb: false,
            rolcreaterole: false,
            rolbypassrls: true,
          },
        ],
      })),
    } as unknown as Pool;
    await expect(
      verifyConnectedDatabaseIdentity(fakeElevatedPool, {
        expectedDatabase: expectedWorker.database,
        expectedRole: expectedWorker.username,
        requireRestricted: true,
      }),
    ).rejects.toThrow(/elevated PostgreSQL privileges/i);
  });

  it("SEC-S17-002 & SEC-S17-003: reserve_ai_budget_v2 fails closed on NULL limits and v1 is revoked from worker and app roles", async () => {
    for (const [rpm, rpd, userRpd, tpm, tpd, est] of [
      [null, 10, 5, 1000, 10000, 100],
      [10, null, 5, 1000, 10000, 100],
      [10, 10, null, 1000, 10000, 100],
      [10, 10, 5, null, 10000, 100],
      [10, 10, 5, 1000, null, 100],
      [10, 10, 5, 1000, 10000, null],
    ] as const) {
      const res = await workerPool!.query<{ outcome: string }>(
        "SELECT app.reserve_ai_budget_v2($1, $2, $3, $4, $5, $6, $7) AS outcome",
        [aliceUserId, rpm, rpd, userRpd, tpm, tpd, est],
      );
      expect(res.rows[0]?.outcome).not.toBe("admitted");
    }

    await expect(
      workerPool!.query("SELECT app.reserve_ai_budget($1, 10, 100, 20)", [aliceUserId]),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      withUserTransaction(appPool, aliceUserId, (tx) =>
        tx.query("SELECT app.reserve_ai_budget($1, 10, 100, 20)", [aliceUserId]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("FIX-S17R-02 & SEC-S17-001/004: reserve_email_delivery hashes 120-char user_id, rejects malformed hash/NULL/<=0 limits, and 0016 backfill preserves legacy exhausted quotas & sums conflicts", async () => {
    const longUserId = `${PREFIX}-${"u".repeat(120 - PREFIX.length - 1)}`;
    expect(longUserId.length).toBe(120);
    dbGuard.assertVerified();
    await migrationPool.query(
      "INSERT INTO app.users (id, name, email, email_verified) VALUES ($1, $2, $3, true)",
      [longUserId, "Long ID User", `${PREFIX}-long@example.invalid`],
    );
    createdUserIds.push(longUserId);

    const { remId, delId, jobId, leaseToken, dueEpochMs } = await (async () => {
      const resId = randomUUID();
      const remId = randomUUID();
      const delId = randomUUID();
      const jobId = randomUUID();
      const leaseToken = randomUUID();
      const dueAt = new Date(Date.now() - 5_000);
      dueAt.setMilliseconds(0);
      const dueEpochMs = dueAt.getTime();
      const occKey = `rem:${remId}:v1:due:${dueEpochMs}`;

      await migrationPool.query(
        "INSERT INTO app.user_preferences (user_id, timezone, email_reminders_enabled, in_app_reminders_enabled) VALUES ($1, 'UTC', true, true) ON CONFLICT (user_id) DO UPDATE SET email_reminders_enabled = true",
        [longUserId],
      );
      await withUserTransaction(appPool, longUserId, async (tx) => {
        await tx.query(
          "INSERT INTO app.resources (id, user_id, original_url, normalised_url, user_title) VALUES ($1, $2, $3, $3, 'Long User Resource')",
          [resId, longUserId, `https://example.com/${PREFIX}/long`],
        );
        await tx.query(
          `INSERT INTO app.reminders (id, user_id, resource_id, status, due_at, scheduled_timezone, version)
           VALUES ($1, $2, $3, 'scheduled', $4, 'UTC', 1)`,
          [remId, longUserId, resId, dueAt.toISOString()],
        );
      });
      await migrationPool.query(
        `INSERT INTO app.background_jobs (id, user_id, resource_id, job_type, idempotency_key, payload, status, lease_token, lease_owner, lease_expires_at, last_attempt_at, attempt_count)
         VALUES ($1, $2, $3, 'reminder.send_email', $4, $5::jsonb, 'running', $6, 'w-s17', clock_timestamp() + interval '5 minutes', clock_timestamp(), 1)`,
        [
          jobId,
          longUserId,
          resId,
          `email:${occKey}`,
          JSON.stringify({
            channel: "email",
            deliveryId: delId,
            reminderId: remId,
            reminderVersion: 1,
            dueAtEpochMs: dueEpochMs,
          }),
          leaseToken,
        ],
      );
      await migrationPool.query(
        `INSERT INTO app.notification_deliveries (id, user_id, resource_id, reminder_id, reminder_version, due_at, channel, occurrence_key, status, attempt_count, max_attempts, active_job_id)
         VALUES ($1, $2, $3, $4, 1, $5, 'email', $6, 'pending', 0, 3, $7)`,
        [delId, longUserId, resId, remId, dueAt.toISOString(), occKey, jobId],
      );
      return { remId, delId, jobId, leaseToken, dueEpochMs };
    })();

    // Malformed non-null unsubscribe token hash must be rejected.
    await expect(
      workerPool!.query(
        "SELECT * FROM app.reserve_email_delivery($1, $2, 'w-s17', $3, $4, 1, $5, 100, 500, 20, 'mock', 'not-a-sha256-hash', 90)",
        [jobId, leaseToken, delId, remId, dueEpochMs],
      ),
    ).rejects.toThrow(/Invalid unsubscribe token hash format/);

    // NULL and non-positive quota limits must fail closed with INVALID_QUOTA_CONFIG.
    for (const [gh, gd, ud] of [
      [null, 500, 20],
      [100, null, 20],
      [100, 500, null],
      [0, 500, 20],
      [100, -1, 20],
      [100, 500, 0],
    ] as const) {
      const cfgErr = await workerPool!.query<{ outcome: string; reason_code: string }>(
        "SELECT outcome, reason_code FROM app.reserve_email_delivery($1, $2, 'w-s17', $3, $4, 1, $5, $6, $7, $8, 'mock', NULL, NULL)",
        [jobId, leaseToken, delId, remId, dueEpochMs, gh, gd, ud],
      );
      expect(cfgErr.rows[0]?.outcome).toBe("quota_limited");
      expect(cfgErr.rows[0]?.reason_code).toBe("INVALID_QUOTA_CONFIG");
    }

    // Valid call with 120-char user_id succeeds and stores ONLY the SHA-256 hashed bucket key.
    const validHash = createHash("sha256").update(`tok-${PREFIX}`).digest("hex");
    const rsv = await workerPool!.query<{ outcome: string; fence_token: string }>(
      "SELECT outcome, fence_token FROM app.reserve_email_delivery($1, $2, 'w-s17', $3, $4, 1, $5, 100, 500, 20, 'mock', $6, NULL)",
      [jobId, leaseToken, delId, remId, dueEpochMs, validHash],
    );
    expect(rsv.rows[0]?.outcome).toBe("reserved");

    const longHash = createHash("sha256").update(longUserId).digest("hex");
    const expectedPrefix = `u:${longHash}:day:`;
    const quotaRows = await migrationPool.query<{ bucket_key: string; sent_count: number }>(
      "SELECT bucket_key, sent_count FROM app.email_delivery_quotas WHERE bucket_key LIKE $1",
      [`${expectedPrefix}%`],
    );
    expect(quotaRows.rows).toHaveLength(1);
    expect(quotaRows.rows[0]!.bucket_key).not.toContain(longUserId);

    // Retry delay > 86400000ms must be clamped to <= 86400000ms.
    const fin = await workerPool!.query<{ ok: boolean }>(
      "SELECT app.finalize_email_delivery($1, $2, 'w-s17', $3, $4, 'retryable_failure', 'HTTP_429', NULL, 999999999) AS ok",
      [jobId, leaseToken, delId, rsv.rows[0]!.fence_token],
    );
    expect(fin.rows[0]?.ok).toBe(true);
    const delRow = await migrationPool.query<{ delta_ms: number }>(
      "SELECT extract(epoch FROM (next_attempt_at - updated_at)) * 1000 AS delta_ms FROM app.notification_deliveries WHERE id = $1",
      [delId],
    );
    expect(Number(delRow.rows[0]?.delta_ms)).toBeLessThanOrEqual(86_400_500);

    // Verify 0016 backfill SQL preserves legacy raw-user-ID counts (up to the 128-char CHECK max),
    // sums conflicts, handles Unicode, keeps global rows intact, and deletes legacy raw rows
    // (rolled back after assertion so no residue).
    const today = new Date().toISOString().slice(0, 10);
    const legacyMaxUserId = `${PREFIX}-${"m".repeat(108 - PREFIX.length - 1)}`;
    expect(`user:${legacyMaxUserId}:day:${today}`.length).toBe(128);
    const legacyMaxHash = createHash("sha256").update(legacyMaxUserId).digest("hex");
    const unicodeUserId = `${PREFIX}-🔐-${"é".repeat(12)}`;
    const unicodeHash = createHash("sha256").update(unicodeUserId).digest("hex");
    const globalKey = `global:hour:${PREFIX}-${today}T00`;
    const migClient = await migrationPool.connect();
    try {
      await migClient.query("BEGIN");
      await migClient.query(
        `INSERT INTO app.email_delivery_quotas (bucket_key, sent_count, window_end, updated_at) VALUES
          ($1, 14, now() + interval '1 day', now()),
          ($2, 5, now() + interval '1 day', now()),
          ($3, 7, now() + interval '1 day', now()),
          ($4, 3, now() + interval '1 hour', now())
         ON CONFLICT (bucket_key) DO UPDATE SET sent_count = EXCLUDED.sent_count`,
        [
          `user:${legacyMaxUserId}:day:${today}`,
          `u:${legacyMaxHash}:day:${today}`,
          `user:${unicodeUserId}:day:${today}`,
          globalKey,
        ],
      );
      await migClient.query(extractQuotaBackfillSql());

      const after = await migClient.query<{ bucket_key: string; sent_count: number }>(
        "SELECT bucket_key, sent_count FROM app.email_delivery_quotas WHERE bucket_key = ANY($1::text[])",
        [
          [
            `user:${legacyMaxUserId}:day:${today}`,
            `u:${legacyMaxHash}:day:${today}`,
            `user:${unicodeUserId}:day:${today}`,
            `u:${unicodeHash}:day:${today}`,
            globalKey,
          ],
        ],
      );
      const map = new Map(after.rows.map((r) => [r.bucket_key, Number(r.sent_count)]));
      expect(map.has(`user:${legacyMaxUserId}:day:${today}`)).toBe(false);
      expect(map.has(`user:${unicodeUserId}:day:${today}`)).toBe(false);
      expect(map.get(`u:${legacyMaxHash}:day:${today}`)).toBe(19);
      expect(map.get(`u:${unicodeHash}:day:${today}`)).toBe(7);
      expect(map.get(globalKey)).toBe(3);
    } finally {
      await migClient.query("ROLLBACK").catch(() => {});
      migClient.release();
    }
  });

  it("FIX-S17R-03: migration 0016 explicitly refuses automatic rollback and keeps itself recorded", async () => {
    const migClient = await migrationPool.connect();
    try {
      await verifyConnectedDatabaseIdentity(migClient, {
        expectedDatabase: expectedMigration.database,
        expectedRole: expectedMigration.username,
        requireRestricted: true,
      });
      await runPreLockedMigrationsDown({ dbClient: migClient }, 3);
      try {
        await expect(runMigrationsDown({ dbClient: migClient }, 1)).rejects.toThrow(
          /forward-only/i,
        );
        const stillApplied = await migClient.query<{ name: string }>(
          "SELECT name FROM app.pgmigrations WHERE name = '0016_stage17r_quota_backfill_and_guards'",
        );
        expect(stillApplied.rows).toHaveLength(1);
      } finally {
        await runPreLockedMigrationsUp({ dbClient: migClient });
      }
    } finally {
      migClient.release();
    }
  });

  it("FIX-S17R-04: Better Auth stores hashed rl:ba: keys in app.rate_limits (no raw IPs) and cleanup coordinator handles startup, overlap, errors, and shutdown", async () => {
    const probeIp = "203.0.113.77";
    await app!.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      remoteAddress: "127.0.0.1",
      headers: {
        origin: ORIGIN,
        "content-type": "application/json",
        "x-forwarded-for": probeIp,
      },
      payload: { email: `${PREFIX}-nobody@example.invalid`, password: PASSWORD },
    });

    const rlRows = await migrationPool.query<{ key: string }>(
      "SELECT key FROM app.rate_limits WHERE key LIKE '%203.0.113.77%'",
    );
    expect(rlRows.rows).toHaveLength(0);

    const hashedBaRows = await migrationPool.query<{ key: string }>(
      "SELECT key FROM app.rate_limits WHERE key LIKE 'rl:ba:%'",
    );
    expect(hashedBaRows.rows.length).toBeGreaterThanOrEqual(1);

    // Cleanup coordinator unit-style checks (overlap guard, bounded batches, sanitised log, graceful shutdown).
    const logged: Array<{ obj: Record<string, unknown>; msg: string }> = [];
    let releaseRl!: () => void;
    let rlCalls = 0;
    const coord = createAuthCleanupCoordinator({
      pool: appPool,
      absoluteMaxLifetimeMs: 86_400_000,
      intervalMs: 60_000,
      batchSize: 2,
      maxBatchesPerCycle: 2,
      logger: {
        error(obj, msg) {
          logged.push({ obj, msg });
        },
      },
      runRateLimitCleanup: async () => {
        rlCalls += 1;
        await new Promise<void>((resolve) => {
          releaseRl = resolve;
        });
        throw Object.assign(new Error("sensitive-token-secret@example.com"), { code: "57014" });
      },
      runAuthRecordCleanup: async () => ({ deletedSessions: 0, deletedVerifications: 0 }),
    });

    const p1 = coord.runOnce();
    const p2 = coord.runOnce();
    expect(p1).toBe(p2);
    expect(rlCalls).toBe(1);

    const stopPromise = coord.stop();
    releaseRl();
    await Promise.all([p1, stopPromise]);

    expect(logged).toHaveLength(1);
    expect(logged[0]!.obj).toEqual({
      event: "auth.cleanup_failed",
      phase: "rate_limits",
      errorName: "Error",
      sqlState: "57014",
    });
    expect(JSON.stringify(logged[0])).not.toContain("sensitive-token-secret");
  });

  it("FIX-S17R2-02: concurrent cleanup skips locked rows, preserves refreshed rate limits/sessions/verifications, and awaits all queries on partial failure", async () => {
    const rlKey = `rl:s17r2:${PREFIX}`;
    const rlId = randomUUID();
    const oldMs = Date.now() - 2 * 86_400_000;
    const freshMs = Date.now();
    await migrationPool.query(
      "INSERT INTO app.rate_limits (id, key, count, last_request) VALUES ($1, $2, 1, $3)",
      [rlId, rlKey, oldMs],
    );

    // 1) Controlled two-connection race on app.rate_limits:
    //    conn1 locks the expired row and refreshes it; concurrent cleanup MUST skip it (non-blocking)
    //    and preserve it after conn1 commits.
    const c1 = await migrationPool.connect();
    try {
      await c1.query("BEGIN");
      await c1.query("SELECT id FROM app.rate_limits WHERE id = $1 FOR UPDATE", [rlId]);
      await c1.query("UPDATE app.rate_limits SET last_request = $2 WHERE id = $1", [rlId, freshMs]);
      const duringLock = await cleanupExpiredRateLimits(appPool, 86_400, Date.now(), 50);
      expect(duringLock).toBe(0);
      await c1.query("COMMIT");
    } finally {
      await c1.query("ROLLBACK").catch(() => {});
      c1.release();
    }
    await cleanupExpiredRateLimits(appPool, 86_400, Date.now(), 50);
    const keptRl = await migrationPool.query("SELECT id FROM app.rate_limits WHERE id = $1", [
      rlId,
    ]);
    expect(keptRl.rows).toHaveLength(1);
    await migrationPool.query("DELETE FROM app.rate_limits WHERE id = $1", [rlId]);

    // 2) Controlled two-connection race on app.sessions & app.verifications:
    const sessId = randomUUID();
    const verId = randomUUID();
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const futureIso = new Date(Date.now() + 3_600_000).toISOString();
    await migrationPool.query(
      "INSERT INTO app.sessions (id, user_id, token, expires_at, created_at, updated_at) VALUES ($1, $2, $3, $4, now(), now())",
      [sessId, aliceUserId, `tok-${PREFIX}-${randomUUID()}`, pastIso],
    );
    await migrationPool.query(
      "INSERT INTO app.verifications (id, identifier, value, expires_at, created_at, updated_at) VALUES ($1, $2, $3, $4, now(), now())",
      [verId, `ver-${PREFIX}-${randomUUID()}`, aliceUserId, pastIso],
    );

    const c2 = await migrationPool.connect();
    try {
      await c2.query("BEGIN");
      await c2.query("SELECT id FROM app.sessions WHERE id = $1 FOR UPDATE", [sessId]);
      await c2.query("SELECT id FROM app.verifications WHERE id = $1 FOR UPDATE", [verId]);
      await c2.query("UPDATE app.sessions SET expires_at = $2 WHERE id = $1", [sessId, futureIso]);
      await c2.query("UPDATE app.verifications SET expires_at = $2 WHERE id = $1", [
        verId,
        futureIso,
      ]);
      const duringAuthLock = await cleanupExpiredAuthRecords(appPool, 7 * 86_400_000, 50);
      expect(duringAuthLock.deletedSessions).toBe(0);
      expect(duringAuthLock.deletedVerifications).toBe(0);
      await c2.query("COMMIT");
    } finally {
      await c2.query("ROLLBACK").catch(() => {});
      c2.release();
    }
    await cleanupExpiredAuthRecords(appPool, 7 * 86_400_000, 50);
    const keptSess = await migrationPool.query("SELECT id FROM app.sessions WHERE id = $1", [
      sessId,
    ]);
    const keptVer = await migrationPool.query("SELECT id FROM app.verifications WHERE id = $1", [
      verId,
    ]);
    expect(keptSess.rows).toHaveLength(1);
    expect(keptVer.rows).toHaveLength(1);
    await migrationPool.query("DELETE FROM app.sessions WHERE id = $1", [sessId]);
    await migrationPool.query("DELETE FROM app.verifications WHERE id = $1", [verId]);

    // 3) Supervision check: failure of sessions DELETE must NOT abandon an in-flight verifications DELETE.
    let verSettled = false;
    let releaseVer!: () => void;
    const fakePool = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes("DELETE FROM app.sessions")) {
          throw new Error("sessions query failed");
        }
        await new Promise<void>((resolve) => {
          releaseVer = resolve;
        });
        verSettled = true;
        return { rowCount: 0 };
      }),
    } as unknown as Pool;

    const cleanupPromise = cleanupExpiredAuthRecords(fakePool, 86_400_000, 10);
    let settledEarly = false;
    void cleanupPromise.catch(() => {
      settledEarly = true;
    });
    await new Promise((r) => setTimeout(r, 25));
    expect(settledEarly).toBe(false);
    releaseVer();
    await expect(cleanupPromise).rejects.toThrow("sessions query failed");
    expect(verSettled).toBe(true);
  });

  it("SEC-S17-005, SEC-S17-007, SEC-S17-008 & SEC-S17-009: API no-store on all error routes, trusted proxy IP on unsubscribe, strict unknown query params, and /api/me + /api/sessions rate limits", async () => {
    // SEC-S17-007: unauthenticated errors on newer routes MUST carry cache-control: no-store & pragma: no-cache.
    for (const url of [
      "/api/dashboard",
      "/api/ai/preferences",
      "/api/reminders",
      "/api/notifications",
    ]) {
      const res = await app!.inject({ method: "GET", url });
      expect(res.statusCode).toBe(401);
      expect(res.headers["cache-control"]).toContain("no-store");
      expect(res.headers["pragma"]).toBe("no-cache");
    }

    // SEC-S17-009: unknown query parameters rejected with HTTP 400.
    for (const url of [
      "/api/notifications?bogus=1",
      "/api/notifications/unsubscribe?token=abc&extra=1",
      "/api/categories?q=shouldfail",
      "/api/tags?status=active",
    ]) {
      const res = await app!.inject({
        method: "GET",
        url,
        headers: { cookie: aliceCookie },
      });
      expect(res.statusCode, `Expected 400 for ${url}`).toBe(400);
    }

    // SEC-S17-005: distinct XFF client IPs behind trusted proxy have isolated unsubscribe buckets.
    const unsubToken = "a".repeat(43);
    for (let i = 0; i < 120; i += 1) {
      await app!.inject({
        method: "GET",
        url: `/api/notifications/unsubscribe?token=${unsubToken}`,
        remoteAddress: "127.0.0.1",
        headers: { "x-forwarded-for": "198.51.100.10" },
      });
    }
    const blockedA = await app!.inject({
      method: "GET",
      url: `/api/notifications/unsubscribe?token=${unsubToken}`,
      remoteAddress: "127.0.0.1",
      headers: { "x-forwarded-for": "198.51.100.10" },
    });
    expect(blockedA.statusCode).toBe(429);

    const allowedB = await app!.inject({
      method: "GET",
      url: `/api/notifications/unsubscribe?token=${unsubToken}`,
      remoteAddress: "127.0.0.1",
      headers: { "x-forwarded-for": "198.51.100.20" },
    });
    expect(allowedB.statusCode).toBe(200);

    // SEC-S17-008: /api/me and /api/sessions enforce rate limit (max=5 configured above).
    let me429 = false;
    for (let i = 0; i < 8; i += 1) {
      const r = await app!.inject({
        method: "GET",
        url: "/api/me",
        headers: { cookie: aliceCookie },
      });
      if (r.statusCode === 429) {
        me429 = true;
        break;
      }
    }
    expect(me429).toBe(true);

    let sess429 = false;
    for (let i = 0; i < 8; i += 1) {
      const r = await app!.inject({
        method: "GET",
        url: "/api/sessions",
        headers: { cookie: aliceCookie },
      });
      if (r.statusCode === 429) {
        sess429 = true;
        break;
      }
    }
    expect(sess429).toBe(true);
  });
});
