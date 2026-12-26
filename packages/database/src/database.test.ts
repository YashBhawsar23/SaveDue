import { performance } from "node:perf_hooks";
import type { Pool, PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import {
  assertSafeTestDatabaseUrl,
  assertSameTestDatabaseTarget,
  loadDatabasePoolBounds,
  loadDatabaseRuntimeConfig,
  loadMigrationDatabaseUrl,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  parseEffectiveConnectionTarget,
  redactDatabaseUrl,
  verifyConnectedDatabaseIdentity,
} from "./config.js";
import { awaitPendingReadinessChecks, checkDatabaseReadiness } from "./health.js";
import { withTransaction, withUserTransaction } from "./transactions.js";

function createMockClient(overrides: {
  query?: (sql: string, values?: unknown[]) => Promise<unknown>;
  release?: (err?: Error | boolean) => void;
}) {
  const release = overrides.release ?? vi.fn();
  const query = overrides.query ?? vi.fn(async () => ({ rows: [] }));
  return {
    client: { query, release } as unknown as PoolClient,
    query: query as ReturnType<typeof vi.fn>,
    release: release as ReturnType<typeof vi.fn>,
  };
}

describe("database configuration validation (FIX-02 & FIX-05)", () => {
  it("accepts valid runtime configuration and applies safe default pool bounds", () => {
    const config = loadDatabaseRuntimeConfig({
      DATABASE_URL: "postgresql://app_user:secret@127.0.0.1:55432/saved_resources_dev",
    });
    expect(config.poolMax).toBe(10);
    expect(config.connectTimeoutMs).toBe(5000);
    expect(config.queryTimeoutMs).toBe(5000);
    expect(config.idleTimeoutMs).toBe(30000);
    expect(config.readinessTimeoutMs).toBe(2000);
  });

  it("rejects missing or malformed DATABASE_URL without echoing credentials", () => {
    expect(() => loadDatabaseRuntimeConfig({})).toThrow(/Invalid DATABASE_URL configuration/);
    const badUrl = "http://admin:SUPER_SECRET_PW_999@127.0.0.1:55432/db";
    expect(() => loadDatabaseRuntimeConfig({ DATABASE_URL: badUrl })).toThrow(/connectionString/);
    expect(() => loadDatabaseRuntimeConfig({ DATABASE_URL: badUrl })).not.toThrow(
      /SUPER_SECRET_PW_999/,
    );
  });

  it("rejects out-of-range pool and timeout settings without echoing raw input", () => {
    const secretVal = "SECRET_BAD_POOL_VALUE";
    expect(() => loadDatabasePoolBounds({ DATABASE_POOL_MAX: secretVal })).toThrow(/poolMax/);
    expect(() => loadDatabasePoolBounds({ DATABASE_POOL_MAX: secretVal })).not.toThrow(
      /SECRET_BAD_POOL_VALUE/,
    );
    expect(() => loadDatabasePoolBounds({ DATABASE_POOL_MAX: "500" })).toThrow(/poolMax/);
    expect(() => loadDatabasePoolBounds({ DATABASE_CONNECT_TIMEOUT_MS: "10" })).toThrow(
      /connectTimeoutMs/,
    );
  });

  it("redacts username, password, and query parameters from PostgreSQL URLs", () => {
    expect(
      redactDatabaseUrl(
        "postgresql://migrator:TOP_SECRET@127.0.0.1:55432/saved_resources_dev?sslmode=disable",
      ),
    ).toBe("postgresql://[REDACTED]@127.0.0.1:55432/saved_resources_dev");
  });

  it("requires explicit DATABASE_MIGRATION_URL and DATABASE_TEST_MIGRATION_URL (no fallback)", () => {
    expect(() => loadMigrationDatabaseUrl({})).toThrow(/DATABASE_MIGRATION_URL/);
    expect(() =>
      loadTestMigrationDatabaseUrl({
        DATABASE_MIGRATION_URL: "postgresql://mig:pw@127.0.0.1:55432/saved_resources_dev",
      }),
    ).toThrow(/DATABASE_TEST_MIGRATION_URL/);
  });

  it("compares effective targets and rejects alternate URLs, query overrides, or shared roles", () => {
    const t1 = parseEffectiveConnectionTarget("postgresql://u1:p1@localhost/my_test");
    const t2 = parseEffectiveConnectionTarget("postgresql://u2:p2@127.0.0.1:5432/my_test");
    expect(t1.canonicalHost).toBe("loopback");
    expect(t2.canonicalHost).toBe("loopback");
    expect(t1.port).toBe(5432);

    expect(() =>
      assertSafeTestDatabaseUrl("postgresql://u:p@127.0.0.1:55432/saved_resources_dev"),
    ).toThrow(/must end with "_test"/);

    expect(() =>
      assertSafeTestDatabaseUrl("postgresql://other_user:other_pw@localhost:55432/shared_test", {
        DATABASE_URL: "postgresql://dev_user:dev_pw@127.0.0.1:55432/shared_test",
      }),
    ).toThrow(/same effective database/);

    expect(() =>
      assertSafeTestDatabaseUrl("postgresql://saved_resources_app:p1@127.0.0.1:55432/db_test", {
        DATABASE_URL: "postgresql://saved_resources_app:p2@127.0.0.1:55432/saved_resources_dev",
      }),
    ).toThrow(/distinct from DATABASE_URL/);

    expect(() =>
      assertSafeTestDatabaseUrl(
        "postgresql://t:p@127.0.0.1:55432/ok_test?dbname=saved_resources_dev",
      ),
    ).toThrow(/disallowed connection-override query parameters/);

    expect(() =>
      loadTestDatabaseConfig({
        DATABASE_URL: "postgresql://u:p@127.0.0.1:55432/saved_resources_dev",
      }),
    ).toThrow(/DATABASE_TEST_URL/);

    expect(() =>
      assertSameTestDatabaseTarget(
        "postgresql://test_app:p1@127.0.0.1:55432/a_test",
        "postgresql://test_mig:p2@127.0.0.1:55432/b_test",
      ),
    ).toThrow(/same effective database/);
    expect(() =>
      assertSameTestDatabaseTarget(
        "postgresql://same:p1@127.0.0.1:55432/a_test",
        "postgresql://same:p2@127.0.0.1:55432/a_test",
      ),
    ).toThrow(/distinct database roles/);
  });

  it("fails closed when connected database or role identity mismatches", async () => {
    const query = vi.fn(async () => ({
      rows: [
        {
          db: "wrong_db",
          role: "saved_resources_test_app",
          rolsuper: false,
          rolcreatedb: false,
          rolcreaterole: false,
          rolbypassrls: false,
        },
      ],
    }));
    const pool = { query } as unknown as Pool;
    await expect(
      verifyConnectedDatabaseIdentity(pool, {
        expectedDatabase: "saved_resources_test",
        expectedRole: "saved_resources_test_app",
        requireRestricted: true,
      }),
    ).rejects.toThrow(/database identity mismatch/);

    query.mockResolvedValueOnce({
      rows: [
        {
          db: "saved_resources_test",
          role: "postgres",
          rolsuper: true,
          rolcreatedb: true,
          rolcreaterole: true,
          rolbypassrls: true,
        },
      ],
    });
    await expect(
      verifyConnectedDatabaseIdentity(pool, {
        expectedDatabase: "saved_resources_test",
        expectedRole: "saved_resources_test_app",
        requireRestricted: true,
      }),
    ).rejects.toThrow(/role identity mismatch/);
  });
});

describe("checkDatabaseReadiness true single-flight & bounded work (FIX-03 & FIX-R2-01)", () => {
  it("reports not_configured cleanly when pool is undefined", async () => {
    expect(await checkDatabaseReadiness(undefined)).toEqual({
      ready: false,
      reason: "not_configured",
    });
  });

  it("keeps max outstanding acquisitions at 1 across 4 sequential timeouts, executes zero SQL after expiry, and recovers", async () => {
    const mock = createMockClient({
      query: vi.fn(async (sql: string) => {
        if (sql.includes("foundation_metadata")) {
          return { rows: [{ stage_version: "stage-12" }] };
        }
        return { rows: [] };
      }),
    });

    let resolveConnect!: (client: PoolClient) => void;
    let shouldDelay = true;
    const connect = vi.fn(() => {
      if (!shouldDelay) {
        return Promise.resolve(mock.client);
      }
      return new Promise<PoolClient>((resolve) => {
        resolveConnect = resolve;
      });
    });
    const pool = { connect } as unknown as Pool;

    // 4 consecutive requests that individually time out while the 1st acquisition is still pending.
    for (let i = 0; i < 4; i++) {
      const res = await checkDatabaseReadiness(pool, { timeoutMs: 50 });
      expect(res).toEqual({ ready: false, reason: "timeout" });
    }

    // True single-flight: only ONE pool.connect() call ever occurred!
    expect(connect).toHaveBeenCalledTimes(1);

    // Concurrent calls arriving while abandoned probe is still cleaning up also stay at 1.
    const burst = await Promise.all([
      checkDatabaseReadiness(pool, { timeoutMs: 50 }),
      checkDatabaseReadiness(pool, { timeoutMs: 50 }),
    ]);
    expect(burst).toEqual([
      { ready: false, reason: "timeout" },
      { ready: false, reason: "timeout" },
    ]);
    expect(connect).toHaveBeenCalledTimes(1);

    // Resolve delayed acquisition AFTER timeout -> releases client immediately with ZERO SQL.
    resolveConnect(mock.client);
    await awaitPendingReadinessChecks(pool, 500);
    expect(mock.query).not.toHaveBeenCalled();
    expect(mock.release).toHaveBeenCalledTimes(1);
    expect(mock.release).toHaveBeenCalledWith(undefined);

    // Recovery: next readiness request creates a fresh probe and succeeds.
    shouldDelay = false;
    const recovered = await checkDatabaseReadiness(pool, { timeoutMs: 500 });
    expect(recovered).toEqual({ ready: true });
    expect(connect).toHaveBeenCalledTimes(2);
    expect(mock.release).toHaveBeenCalledTimes(2);
  });

  it("handles delayed acquisition rejection cleanly and allows subsequent recovery", async () => {
    let rejectConnect!: (error: Error) => void;
    let shouldFail = true;
    const mock = createMockClient({
      query: vi.fn(async (sql: string) => {
        if (sql.includes("foundation_metadata")) {
          return { rows: [{ stage_version: "stage-12" }] };
        }
        return { rows: [] };
      }),
    });

    const connect = vi.fn(() => {
      if (!shouldFail) {
        return Promise.resolve(mock.client);
      }
      return new Promise<PoolClient>((_resolve, reject) => {
        rejectConnect = reject;
      });
    });
    const pool = { connect } as unknown as Pool;

    expect(await checkDatabaseReadiness(pool, { timeoutMs: 50 })).toEqual({
      ready: false,
      reason: "timeout",
    });
    expect(await checkDatabaseReadiness(pool, { timeoutMs: 50 })).toEqual({
      ready: false,
      reason: "timeout",
    });
    expect(connect).toHaveBeenCalledTimes(1);

    rejectConnect(new Error("connect failed after timeout"));
    await awaitPendingReadinessChecks(pool, 500);

    shouldFail = false;
    expect(await checkDatabaseReadiness(pool, { timeoutMs: 500 })).toEqual({ ready: true });
    expect(connect).toHaveBeenCalledTimes(2);
  });

  it("rolls back safely and does not start further SQL when timeout fires during an active query", async () => {
    let resolveSelect!: () => void;
    const executedSql: string[] = [];
    const mock = createMockClient({
      query: vi.fn(async (sql: string) => {
        executedSql.push(sql);
        if (sql === "SELECT 1 AS ok") {
          await new Promise<void>((resolve) => {
            resolveSelect = resolve;
          });
        }
        return { rows: [] };
      }),
    });
    const pool = { connect: vi.fn(async () => mock.client) } as unknown as Pool;

    const result = await checkDatabaseReadiness(pool, { timeoutMs: 60 });
    expect(result).toEqual({ ready: false, reason: "timeout" });

    resolveSelect();
    await awaitPendingReadinessChecks(pool, 500);

    expect(executedSql).toContain("BEGIN READ ONLY");
    expect(executedSql).toContain("SELECT 1 AS ok");
    expect(executedSql).toContain("ROLLBACK");
    expect(executedSql.some((s) => s.includes("foundation_metadata"))).toBe(false);
    expect(mock.release).toHaveBeenCalledTimes(1);
    expect(mock.release).toHaveBeenCalledWith(undefined);
  });

  it("shares a single in-flight probe across concurrent readiness requests before timeout", async () => {
    const mock = createMockClient({
      query: vi.fn(async (sql: string) => {
        if (sql.includes("foundation_metadata")) {
          return { rows: [{ stage_version: "stage-12" }] };
        }
        return { rows: [] };
      }),
    });

    let resolveConnect!: (client: PoolClient) => void;
    const connect = vi.fn(
      () =>
        new Promise<PoolClient>((resolve) => {
          resolveConnect = resolve;
        }),
    );
    const pool = { connect } as unknown as Pool;

    const calls = [
      checkDatabaseReadiness(pool, { timeoutMs: 500 }),
      checkDatabaseReadiness(pool, { timeoutMs: 500 }),
      checkDatabaseReadiness(pool, { timeoutMs: 500 }),
    ];

    resolveConnect(mock.client);
    const results = await Promise.all(calls);
    expect(results).toEqual([{ ready: true }, { ready: true }, { ready: true }]);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(mock.release).toHaveBeenCalledTimes(1);
  });

  it("maps PostgreSQL query_canceled (57014) to timeout without destroying healthy client", async () => {
    const mock = createMockClient({
      query: vi.fn(async (sql: string) => {
        if (sql === "SELECT 1 AS ok") {
          throw Object.assign(new Error("canceling statement due to statement timeout"), {
            code: "57014",
          });
        }
        return { rows: [] };
      }),
    });
    const pool = { connect: vi.fn(async () => mock.client) } as unknown as Pool;

    expect(await checkDatabaseReadiness(pool, { timeoutMs: 500 })).toEqual({
      ready: false,
      reason: "timeout",
    });
    expect(mock.release).toHaveBeenCalledTimes(1);
    expect(mock.release).toHaveBeenCalledWith(undefined);
  });

  it("expires the probe deterministically even when mocked wall/monotonic clocks are 1 ms short of deadline, skips metadata SQL, rolls back once, and recovers (Stage 04-R2)", async () => {
    const dateSpy = vi.spyOn(Date, "now");
    const perfSpy = vi.spyOn(performance, "now");
    const origSetTimeout = globalThis.setTimeout;
    const baseWall = 1_700_000_000_000;
    const baseMono = 10_000;
    let currentWall = baseWall;
    let currentMono = baseMono;
    dateSpy.mockImplementation(() => currentWall);
    perfSpy.mockImplementation(() => currentMono);

    let fireOwnerTimer: (() => void) | undefined;
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      fn: (...args: unknown[]) => void,
      ms?: number,
      ...args: unknown[]
    ) => {
      if (ms === 60) {
        fireOwnerTimer = () => {
          // Simulate timer firing 1 ms short of both recorded wall & monotonic deadlines.
          currentWall = baseWall + 59;
          currentMono = baseMono + 59;
          fn(...args);
        };
        return { unref() {} } as unknown as ReturnType<typeof setTimeout>;
      }
      return origSetTimeout(fn, ms, ...args);
    }) as typeof setTimeout);

    try {
      let resolveSelect!: () => void;
      let selectStarted!: () => void;
      const selectStartedPromise = new Promise<void>((resolve) => {
        selectStarted = resolve;
      });
      let shouldHangSelect = true;
      const executedSql: string[] = [];

      const mock = createMockClient({
        query: vi.fn(async (sql: string) => {
          executedSql.push(sql);
          if (sql === "SELECT 1 AS ok" && shouldHangSelect) {
            selectStarted();
            await new Promise<void>((resolve) => {
              resolveSelect = resolve;
            });
          }
          if (sql.includes("foundation_metadata")) {
            return { rows: [{ stage_version: "stage-12" }] };
          }
          return { rows: [] };
        }),
      });
      const pool = { connect: vi.fn(async () => mock.client) } as unknown as Pool;

      const probePromise = checkDatabaseReadiness(pool, { timeoutMs: 60 });
      await selectStartedPromise;
      expect(fireOwnerTimer).toBeDefined();

      // Fire owner timer while both clocks are still 1 ms short of deadline.
      fireOwnerTimer!();
      expect(await probePromise).toEqual({ ready: false, reason: "timeout" });

      resolveSelect();
      await awaitPendingReadinessChecks(pool, 500);

      expect(executedSql).toContain("BEGIN READ ONLY");
      expect(executedSql).toContain("SELECT 1 AS ok");
      expect(executedSql.some((s) => s.includes("foundation_metadata"))).toBe(false);
      expect(executedSql).not.toContain("COMMIT");
      expect(executedSql.filter((s) => s === "ROLLBACK")).toHaveLength(1);
      expect(mock.release).toHaveBeenCalledTimes(1);
      expect(mock.release).toHaveBeenCalledWith(undefined);

      // Recovery: next readiness probe executes cleanly and succeeds.
      shouldHangSelect = false;
      currentWall = baseWall + 200;
      currentMono = baseMono + 200;
      expect(await checkDatabaseReadiness(pool, { timeoutMs: 500 })).toEqual({ ready: true });
      expect(pool.connect).toHaveBeenCalledTimes(2);
      expect(mock.release).toHaveBeenCalledTimes(2);
    } finally {
      timeoutSpy.mockRestore();
      dateSpy.mockRestore();
      perfSpy.mockRestore();
    }
  });

  it("does not allow a shorter-timeout joining caller to prematurely expire the shared underlying probe (Stage 04-R2)", async () => {
    vi.useFakeTimers();
    try {
      let resolveSelect!: () => void;
      let selectStarted!: () => void;
      const selectStartedPromise = new Promise<void>((resolve) => {
        selectStarted = resolve;
      });
      const executedSql: string[] = [];

      const mock = createMockClient({
        query: vi.fn(async (sql: string) => {
          executedSql.push(sql);
          if (sql === "SELECT 1 AS ok") {
            selectStarted();
            await new Promise<void>((resolve) => {
              resolveSelect = resolve;
            });
          }
          if (sql.includes("foundation_metadata")) {
            return { rows: [{ stage_version: "stage-12" }] };
          }
          return { rows: [] };
        }),
      });
      const pool = { connect: vi.fn(async () => mock.client) } as unknown as Pool;

      const ownerPromise = checkDatabaseReadiness(pool, { timeoutMs: 500 });
      await selectStartedPromise;

      // Second caller joins the existing probe with a much shorter timeout (50 ms).
      const joinerPromise = checkDatabaseReadiness(pool, { timeoutMs: 50 });

      await vi.advanceTimersByTimeAsync(50);
      expect(await joinerPromise).toEqual({ ready: false, reason: "timeout" });

      // Underlying probe must NOT be expired; releasing SELECT 1 allows owner to succeed.
      await vi.advanceTimersByTimeAsync(50);
      resolveSelect();
      expect(await ownerPromise).toEqual({ ready: true });
      expect(executedSql).toContain("COMMIT");
      expect(executedSql).not.toContain("ROLLBACK");
      expect(pool.connect).toHaveBeenCalledTimes(1);
      expect(mock.release).toHaveBeenCalledTimes(1);
      expect(mock.release).toHaveBeenCalledWith(undefined);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rolls back instead of committing when the deadline expires during metadata retrieval, and recovers (Stage 04-R2)", async () => {
    vi.useFakeTimers();
    try {
      let resolveMeta!: () => void;
      let metaStarted!: () => void;
      const metaStartedPromise = new Promise<void>((resolve) => {
        metaStarted = resolve;
      });
      let shouldHangMeta = true;
      const executedSql: string[] = [];

      const mock = createMockClient({
        query: vi.fn(async (sql: string) => {
          executedSql.push(sql);
          if (sql.includes("foundation_metadata")) {
            if (shouldHangMeta) {
              metaStarted();
              await new Promise<void>((resolve) => {
                resolveMeta = resolve;
              });
            }
            return { rows: [{ stage_version: "stage-12" }] };
          }
          return { rows: [] };
        }),
      });
      const pool = { connect: vi.fn(async () => mock.client) } as unknown as Pool;

      const probePromise = checkDatabaseReadiness(pool, { timeoutMs: 100 });
      await metaStartedPromise;

      await vi.advanceTimersByTimeAsync(100);
      expect(await probePromise).toEqual({ ready: false, reason: "timeout" });

      resolveMeta();
      await vi.advanceTimersByTimeAsync(0);
      await awaitPendingReadinessChecks(pool, 500);

      expect(executedSql.some((s) => s.includes("foundation_metadata"))).toBe(true);
      expect(executedSql).not.toContain("COMMIT");
      expect(executedSql.filter((s) => s === "ROLLBACK")).toHaveLength(1);
      expect(mock.release).toHaveBeenCalledTimes(1);
      expect(mock.release).toHaveBeenCalledWith(undefined);

      shouldHangMeta = false;
      expect(await checkDatabaseReadiness(pool, { timeoutMs: 500 })).toEqual({ ready: true });
      expect(pool.connect).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never runs ROLLBACK or reports ready when the deadline expires after COMMIT has already started (Stage 04-R2)", async () => {
    vi.useFakeTimers();
    try {
      let resolveCommit!: () => void;
      let commitStarted!: () => void;
      const commitStartedPromise = new Promise<void>((resolve) => {
        commitStarted = resolve;
      });
      const executedSql: string[] = [];

      const mock = createMockClient({
        query: vi.fn(async (sql: string) => {
          executedSql.push(sql);
          if (sql.includes("foundation_metadata")) {
            return { rows: [{ stage_version: "stage-12" }] };
          }
          if (sql === "COMMIT") {
            commitStarted();
            await new Promise<void>((resolve) => {
              resolveCommit = resolve;
            });
          }
          return { rows: [] };
        }),
      });
      const pool = { connect: vi.fn(async () => mock.client) } as unknown as Pool;

      const probePromise = checkDatabaseReadiness(pool, { timeoutMs: 100 });
      await commitStartedPromise;

      await vi.advanceTimersByTimeAsync(100);
      expect(await probePromise).toEqual({ ready: false, reason: "timeout" });
      // A caller arriving while the expired COMMIT is still finishing gets timeout and no replacement connect.
      expect(await checkDatabaseReadiness(pool, { timeoutMs: 500 })).toEqual({
        ready: false,
        reason: "timeout",
      });
      expect(pool.connect).toHaveBeenCalledTimes(1);

      resolveCommit();
      await vi.advanceTimersByTimeAsync(0);
      await awaitPendingReadinessChecks(pool, 500);

      expect(executedSql.filter((s) => s === "COMMIT")).toHaveLength(1);
      expect(executedSql).not.toContain("ROLLBACK");
      expect(mock.release).toHaveBeenCalledTimes(1);
      expect(mock.release).toHaveBeenCalledWith(undefined);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("withTransaction unsafe client disposal (FIX-04)", () => {
  it("releases client normally on successful commit and successful rollback", async () => {
    const mock = createMockClient({});
    const pool = { connect: vi.fn(async () => mock.client) } as unknown as Pool;

    await withTransaction(pool, async (tx) => {
      await tx.query("SELECT 1");
    });
    expect(mock.release).toHaveBeenCalledTimes(1);
    expect(mock.release).toHaveBeenCalledWith(undefined);

    const mock2 = createMockClient({});
    const pool2 = { connect: vi.fn(async () => mock2.client) } as unknown as Pool;
    await expect(
      withTransaction(pool2, async () => {
        throw new Error("business error");
      }),
    ).rejects.toThrow("business error");
    expect(mock2.release).toHaveBeenCalledTimes(1);
    expect(mock2.release).toHaveBeenCalledWith(undefined);
  });

  it("destroys client on rollback failure while preserving original error", async () => {
    const mock = createMockClient({
      query: vi.fn(async (sql: string) => {
        if (sql === "ROLLBACK") {
          throw new Error("connection lost during rollback");
        }
        return { rows: [] };
      }),
    });
    const onRollbackError = vi.fn(() => {
      throw new Error("diagnostic logger crashed");
    });
    const pool = { connect: vi.fn(async () => mock.client) } as unknown as Pool;

    await expect(
      withTransaction(
        pool,
        async () => {
          throw new Error("original tx error");
        },
        { onRollbackError },
      ),
    ).rejects.toThrow("original tx error");

    expect(onRollbackError).toHaveBeenCalledTimes(1);
    expect(mock.release).toHaveBeenCalledTimes(1);
    expect(mock.release).toHaveBeenCalledWith(true);
  });

  it("destroys client on COMMIT failure or BEGIN failure", async () => {
    const commitMock = createMockClient({
      query: vi.fn(async (sql: string) => {
        if (sql === "COMMIT") {
          throw new Error("network drop during commit");
        }
        return { rows: [] };
      }),
    });
    const commitPool = { connect: vi.fn(async () => commitMock.client) } as unknown as Pool;

    await expect(withTransaction(commitPool, async () => "value")).rejects.toThrow(
      "network drop during commit",
    );
    expect(commitMock.release).toHaveBeenCalledTimes(1);
    expect(commitMock.release).toHaveBeenCalledWith(true);

    const beginMock = createMockClient({
      query: vi.fn(async (sql: string) => {
        if (sql === "BEGIN") {
          throw new Error("begin failed");
        }
        return { rows: [] };
      }),
    });
    const beginPool = { connect: vi.fn(async () => beginMock.client) } as unknown as Pool;
    await expect(withTransaction(beginPool, async () => "value")).rejects.toThrow("begin failed");
    expect(beginMock.release).toHaveBeenCalledTimes(1);
    expect(beginMock.release).toHaveBeenCalledWith(true);
  });

  it("FIX-S13R-06: supports REPEATABLE READ READ ONLY user transactions with exact-once disposal and error preservation", async () => {
    const executed: Array<{ sql: string; values?: unknown[] }> = [];
    const okMock = createMockClient({
      query: vi.fn(async (sql: string, values?: unknown[]) => {
        executed.push(values ? { sql, values } : { sql });
        return { rows: [{ ok: true }] };
      }),
    });
    const okPool = { connect: vi.fn(async () => okMock.client) } as unknown as Pool;
    const out = await withUserTransaction(
      okPool,
      "user-123",
      async (tx) => {
        await tx.query("SELECT 1");
        return "snap";
      },
      { isolationLevel: "REPEATABLE READ", readOnly: true },
    );
    expect(out).toBe("snap");
    expect(executed.map((e) => e.sql)).toEqual([
      "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
      "SELECT set_config('app.current_user_id', $1, true)",
      "SELECT 1",
      "COMMIT",
    ]);
    expect(executed[1]?.values).toEqual(["user-123"]);
    expect(okMock.release).toHaveBeenCalledTimes(1);
    expect(okMock.release).toHaveBeenCalledWith(undefined);

    // Rejects empty userId before acquiring any client
    const emptyPool = { connect: vi.fn() } as unknown as Pool;
    await expect(
      withUserTransaction(emptyPool, "   ", async () => "nope", {
        isolationLevel: "REPEATABLE READ",
        readOnly: true,
      }),
    ).rejects.toThrow(/Authenticated userId/);
    expect(emptyPool.connect).not.toHaveBeenCalled();

    // Callback failure triggers ROLLBACK and healthy release once
    const cbSql: string[] = [];
    const cbMock = createMockClient({
      query: vi.fn(async (sql: string) => {
        cbSql.push(sql);
        return { rows: [] };
      }),
    });
    const cbPool = { connect: vi.fn(async () => cbMock.client) } as unknown as Pool;
    await expect(
      withUserTransaction(
        cbPool,
        "user-123",
        async () => {
          throw new Error("dashboard query boom");
        },
        { isolationLevel: "REPEATABLE READ", readOnly: true },
      ),
    ).rejects.toThrow("dashboard query boom");
    expect(cbSql).toContain("ROLLBACK");
    expect(cbMock.release).toHaveBeenCalledTimes(1);
    expect(cbMock.release).toHaveBeenCalledWith(undefined);

    // BEGIN failure destroys client without issuing ROLLBACK
    const bSql: string[] = [];
    const bMock = createMockClient({
      query: vi.fn(async (sql: string) => {
        bSql.push(sql);
        throw new Error("begin rr boom");
      }),
    });
    const bPool = { connect: vi.fn(async () => bMock.client) } as unknown as Pool;
    await expect(
      withUserTransaction(bPool, "user-123", async () => "x", {
        isolationLevel: "REPEATABLE READ",
        readOnly: true,
      }),
    ).rejects.toThrow("begin rr boom");
    expect(bSql).toEqual(["BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"]);
    expect(bMock.release).toHaveBeenCalledTimes(1);
    expect(bMock.release).toHaveBeenCalledWith(true);

    // COMMIT failure destroys client without issuing ROLLBACK and preserves error
    const cSql: string[] = [];
    const cMock = createMockClient({
      query: vi.fn(async (sql: string) => {
        cSql.push(sql);
        if (sql === "COMMIT") throw new Error("commit rr boom");
        return { rows: [] };
      }),
    });
    const cPool = { connect: vi.fn(async () => cMock.client) } as unknown as Pool;
    await expect(
      withUserTransaction(cPool, "user-123", async () => "x", {
        isolationLevel: "REPEATABLE READ",
        readOnly: true,
      }),
    ).rejects.toThrow("commit rr boom");
    expect(cSql).not.toContain("ROLLBACK");
    expect(cMock.release).toHaveBeenCalledTimes(1);
    expect(cMock.release).toHaveBeenCalledWith(true);

    // ROLLBACK failure destroys client and preserves original error
    const rMock = createMockClient({
      query: vi.fn(async (sql: string) => {
        if (sql === "ROLLBACK") throw new Error("rollback rr boom");
        return { rows: [] };
      }),
    });
    const rPool = { connect: vi.fn(async () => rMock.client) } as unknown as Pool;
    await expect(
      withUserTransaction(
        rPool,
        "user-123",
        async () => {
          throw new Error("orig rr error");
        },
        { isolationLevel: "REPEATABLE READ", readOnly: true },
      ),
    ).rejects.toThrow("orig rr error");
    expect(rMock.release).toHaveBeenCalledTimes(1);
    expect(rMock.release).toHaveBeenCalledWith(true);
  });
});
