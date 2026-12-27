import { EventEmitter } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadValidatedUiAuditConfig, evaluateAuditOutcome } from "./audit-stage18-ui.mjs";
import {
  assertNoWorkerDiscoverableWork,
  loadValidatedBenchmarkConfig,
} from "./benchmark-stage18.mjs";
import {
  assertHttpStatus,
  assertIsolatedTestTarget,
  assertPortAvailable,
  buildSanitizedChildEnv,
  loadDisallowedDevEnv,
  runInterleavedAb,
  runWithCleanup,
  startBoundedWorkerProcess,
  waitForHttp,
  withVerifiedClient,
} from "./stage18-verify-utils.mjs";

const tempDirs: string[] = [];

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sr-s18-verify-"));
  tempDirs.push(dir);
  return dir;
}

class FakeChildProcess extends EventEmitter {
  pid = 4242;
  exitCode: number | null = null;
  signalCode: string | null = null;
  stderr = new EventEmitter();
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Stage 18-R2 — verification-script safety, identity, and lifecycle guards", () => {
  it("loads disallowed dev worker and owner URLs from scoped env files", () => {
    const dir = makeTempDir();
    fs.writeFileSync(
      path.join(dir, ".env"),
      "DATABASE_URL=postgresql://dev_app:pw@127.0.0.1:55432/saved_resources_dev\nDATABASE_OWNER_URL=postgresql://dev_owner:pw@127.0.0.1:55432/saved_resources_dev\n",
    );
    fs.writeFileSync(
      path.join(dir, ".env.worker"),
      "DATABASE_WORKER_URL=postgresql://dev_worker:pw@127.0.0.1:55432/saved_resources_dev\n",
    );
    fs.writeFileSync(
      path.join(dir, ".env.migrate"),
      "DATABASE_MIGRATION_URL=postgresql://dev_mig:pw@127.0.0.1:55432/saved_resources_dev\n",
    );
    const disallowed = loadDisallowedDevEnv(dir, {});
    expect(disallowed.DATABASE_URL).toContain("dev_app");
    expect(disallowed.DATABASE_OWNER_URL).toContain("dev_owner");
    expect(disallowed.DATABASE_WORKER_URL).toContain("dev_worker");
    expect(disallowed.DATABASE_MIGRATION_URL).toContain("dev_mig");
  });

  it("enforces isolated loopback *_test target and refuses production or port 5432 without CI flag", () => {
    expect(
      assertIsolatedTestTarget("postgresql://test_app:pw@127.0.0.1:55432/saved_resources_test", {})
        .port,
    ).toBe(55432);
    expect(() =>
      assertIsolatedTestTarget("postgresql://test_app:pw@127.0.0.1:55432/saved_resources_test", {
        NODE_ENV: "production",
      }),
    ).toThrow(/NODE_ENV=production/);
    expect(() =>
      assertIsolatedTestTarget("postgresql://test_app:pw@127.0.0.1:5432/saved_resources_test", {}),
    ).toThrow(/55432/);
    expect(
      assertIsolatedTestTarget("postgresql://test_app:pw@127.0.0.1:5432/saved_resources_test", {
        CI: "true",
        ALLOW_CI_DB_BOOTSTRAP: "true",
      }).port,
    ).toBe(5432);
    expect(() =>
      assertIsolatedTestTarget(
        "postgresql://test_app:pw@db.example.com:55432/saved_resources_test",
        {},
      ),
    ).toThrow(/loopback/);
    expect(() =>
      assertIsolatedTestTarget("postgresql://test_app:pw@127.0.0.1:55432/saved_resources_dev", {}),
    ).toThrow(/not an isolated/);
    expect(() =>
      assertIsolatedTestTarget(
        "postgresql://test_app:pw@127.0.0.1:55432/saved_resources_test?host=db.example.com",
        {},
      ),
    ).toThrow(/disallowed query parameters/);
  });

  it("strips inherited production secrets, email, AI, and DB variables from child envs", () => {
    const clean = buildSanitizedChildEnv(
      {
        PATH: "/usr/bin",
        DATABASE_URL: "postgresql://prod:pw@prod/db",
        DATABASE_OWNER_URL: "postgresql://prod_owner:pw@prod/db",
        DATABASE_WORKER_URL: "postgresql://prod_worker:pw@prod/db",
        BREVO_API_KEY: "secret-brevo",
        REMINDER_BREVO_API_KEY: "secret-reminder",
        AI_API_KEY: "secret-ai",
        EMAIL_TRANSPORT: "brevo",
        REMINDER_EMAIL_TRANSPORT: "brevo",
        AI_PROVIDER: "groq",
        BETTER_AUTH_SECRET: "prod-secret",
      },
      { REMINDER_EMAIL_TRANSPORT: "disabled", AI_PROVIDER: "disabled", NODE_ENV: "test" },
    );
    expect(clean.PATH).toBe("/usr/bin");
    expect(clean.DATABASE_URL).toBeUndefined();
    expect(clean.DATABASE_OWNER_URL).toBeUndefined();
    expect(clean.DATABASE_WORKER_URL).toBeUndefined();
    expect(clean.BREVO_API_KEY).toBeUndefined();
    expect(clean.REMINDER_BREVO_API_KEY).toBeUndefined();
    expect(clean.AI_API_KEY).toBeUndefined();
    expect(clean.EMAIL_TRANSPORT).toBeUndefined();
    expect(clean.BETTER_AUTH_SECRET).toBeUndefined();
    expect(clean.REMINDER_EMAIL_TRANSPORT).toBe("disabled");
    expect(clean.AI_PROVIDER).toBe("disabled");
  });

  it("fails closed when dev worker or owner credentials collide with test config", () => {
    const dir = makeTempDir();
    fs.writeFileSync(
      path.join(dir, ".env.test"),
      [
        "DATABASE_TEST_URL=postgresql://t_app:pw@127.0.0.1:55432/saved_resources_test",
        "DATABASE_TEST_MIGRATION_URL=postgresql://t_mig:pw@127.0.0.1:55432/saved_resources_test",
        "DATABASE_TEST_WORKER_URL=postgresql://t_worker:pw@127.0.0.1:55432/saved_resources_test",
        "DATABASE_TEST_OWNER_URL=postgresql://t_owner:pw@127.0.0.1:55432/saved_resources_test",
      ].join("\n"),
    );
    fs.writeFileSync(
      path.join(dir, ".env.worker"),
      "DATABASE_WORKER_URL=postgresql://t_worker:pw@127.0.0.1:55432/saved_resources_dev\n",
    );
    expect(() => loadValidatedBenchmarkConfig(dir, {})).toThrow(/DATABASE_WORKER_URL/);

    const dirOwner = makeTempDir();
    fs.writeFileSync(
      path.join(dirOwner, ".env.test"),
      [
        "DATABASE_TEST_URL=postgresql://t_app:pw@127.0.0.1:55432/saved_resources_test",
        "DATABASE_TEST_MIGRATION_URL=postgresql://t_mig:pw@127.0.0.1:55432/saved_resources_test",
        "DATABASE_TEST_OWNER_URL=postgresql://t_owner:pw@127.0.0.1:55432/saved_resources_test",
      ].join("\n"),
    );
    fs.writeFileSync(
      path.join(dirOwner, ".env"),
      "DATABASE_OWNER_URL=postgresql://t_owner:pw@127.0.0.1:55432/saved_resources_dev\n",
    );
    expect(() => loadValidatedUiAuditConfig(dirOwner, {})).toThrow(/DATABASE_OWNER_URL/);

    // Missing DATABASE_TEST_OWNER_URL also fails closed
    const dirMissing = makeTempDir();
    fs.writeFileSync(
      path.join(dirMissing, ".env.test"),
      [
        "DATABASE_TEST_URL=postgresql://t_app:pw@127.0.0.1:55432/saved_resources_test",
        "DATABASE_TEST_MIGRATION_URL=postgresql://t_mig:pw@127.0.0.1:55432/saved_resources_test",
      ].join("\n"),
    );
    expect(() => loadValidatedUiAuditConfig(dirMissing, {})).toThrow(/DATABASE_TEST_OWNER_URL/);
  });

  it("refuses to attach to an already bound port", async () => {
    const srv = net.createServer();
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
    const addr = srv.address() as net.AddressInfo;
    try {
      await expect(assertPortAvailable(addr.port, "127.0.0.1")).rejects.toThrow(
        /Refusing to attach/,
      );
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it("verifies checked-out client identity before running mutations and always releases client", async () => {
    const release = vi.fn();
    const fakeClient = { query: vi.fn(), release };
    const fakePool = { connect: vi.fn(async () => fakeClient) };
    const body = vi.fn(async () => "ok");

    await expect(
      withVerifiedClient(
        fakePool,
        {
          expectedDatabase: "saved_resources_test",
          expectedRole: "t_app",
          requireRestricted: true,
        },
        body,
        {
          verifyFn: async () => {
            throw new Error("role mismatch");
          },
        },
      ),
    ).rejects.toThrow("role mismatch");
    expect(body).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("waitForHttp fails immediately on early exit or spawn error", async () => {
    const exitedProc = new FakeChildProcess();
    exitedProc.exitCode = 1;
    await expect(
      waitForHttp("http://127.0.0.1:1/ready", { proc: exitedProc, timeoutMs: 5_000 }),
    ).rejects.toThrow(/exited prematurely/);

    await expect(
      waitForHttp("http://127.0.0.1:1/ready", {
        spawnErrorRef: { error: new Error("ENOENT") },
        timeoutMs: 5_000,
      }),
    ).rejects.toThrow(/failed to spawn.*ENOENT/);
  });

  it("handles worker early non-zero exit, spawn failure, and timeout cleanly", async () => {
    // 1. Immediate non-zero exit
    const nonZeroChild = new FakeChildProcess();
    const nonZero = startBoundedWorkerProcess({
      spawnFn: () => {
        queueMicrotask(() => {
          nonZeroChild.stderr.emit("data", Buffer.from("boom"));
          nonZeroChild.exitCode = 2;
          nonZeroChild.emit("exit", 2, null);
        });
        return nonZeroChild;
      },
      command: "node",
      args: [],
      cwd: os.tmpdir(),
      env: {},
      timeoutMs: 2_000,
    });
    await expect(nonZero.donePromise).rejects.toThrow(/non-zero code 2.*boom/);

    // 2. Spawn error
    const errChild = new FakeChildProcess();
    const spawnErr = startBoundedWorkerProcess({
      spawnFn: () => {
        queueMicrotask(() => errChild.emit("error", new Error("EACCES")));
        return errChild;
      },
      command: "node",
      args: [],
      cwd: os.tmpdir(),
      env: {},
      timeoutMs: 2_000,
    });
    await expect(spawnErr.donePromise).rejects.toThrow(/failed to spawn.*EACCES/);

    // 3. Timeout kills worker cleanly and settles
    const hungChild = new FakeChildProcess();
    const stopChildFn = vi.fn(async () => {
      hungChild.exitCode = 137;
    });
    const hung = startBoundedWorkerProcess({
      spawnFn: () => hungChild,
      command: "node",
      args: [],
      cwd: os.tmpdir(),
      env: {},
      timeoutMs: 60,
      sampleRssFn: async () => 42.5,
      rssIntervalMs: 20,
      stopChildFn,
    });
    await expect(hung.donePromise).rejects.toThrow(/timed out after 60ms/);
    expect(stopChildFn).toHaveBeenCalledTimes(1);
  });

  it("timeout outcome cannot be overridden when stopChildFn emits exit(0) during cleanup", async () => {
    const child = new FakeChildProcess();
    const stopChildFn = vi.fn(async () => {
      // Simulate worker exiting cleanly with code 0 while timeout-triggered cleanup runs.
      child.exitCode = 0;
      child.emit("exit", 0, null);
    });
    const worker = startBoundedWorkerProcess({
      spawnFn: () => child,
      command: "node",
      args: [],
      cwd: os.tmpdir(),
      env: {},
      timeoutMs: 40,
      sampleRssFn: async () => 30.0,
      rssIntervalMs: 15,
      stopChildFn,
    });
    await expect(worker.donePromise).rejects.toThrow(/timed out after 40ms/);
    expect(stopChildFn).toHaveBeenCalledTimes(1);
  });

  it("assertNoWorkerDiscoverableWork fails closed on due reminders, pending auto-enrichments, or queued jobs", async () => {
    const makePool = (
      queryImpl: (sql: string, params?: unknown[]) => { rows: Record<string, unknown>[] },
    ) => {
      const client = {
        query: vi.fn(async (sql: string, params?: unknown[]) => {
          if (sql.includes("current_database()")) {
            return {
              rows: [
                {
                  db: "saved_resources_test",
                  role: sql.includes("role") ? "t_role" : "t_role",
                  rolsuper: false,
                  rolcreatedb: false,
                  rolcreaterole: false,
                  rolbypassrls: false,
                },
              ],
            };
          }
          return queryImpl(sql, params);
        }),
        release: vi.fn(),
      };
      return { connect: vi.fn(async () => client), client };
    };

    const migId = {
      expectedDatabase: "saved_resources_test",
      expectedRole: "t_role",
      requireRestricted: true,
    };
    const workerId = {
      expectedDatabase: "saved_resources_test",
      expectedRole: "t_role",
      requireRestricted: true,
    };

    // 1. Empty job queue, but pending auto-enrichment visible to worker -> MUST refuse
    const wPending = makePool((sql) =>
      sql.includes("list_pending_auto_enrichments")
        ? { rows: [{ resource_id: "r1" }] }
        : { rows: [{ cnt: 0 }] },
    );
    const mClean = makePool((sql) =>
      sql.includes("FROM app.users") ? { rows: [{ id: "u1" }] } : { rows: [{ cnt: 0 }] },
    );
    await expect(assertNoWorkerDiscoverableWork(mClean, migId, wPending, workerId)).rejects.toThrow(
      /pending auto-enrichment/,
    );

    // 2. Empty job queue & no auto-enrichments, but due scheduled reminder -> MUST refuse
    const wClean = makePool((sql) =>
      sql.includes("list_pending_auto_enrichments") ? { rows: [] } : { rows: [{ cnt: 0 }] },
    );
    const mDueReminder = makePool((sql) => {
      if (sql.includes("FROM app.users")) return { rows: [{ id: "u1" }] };
      if (sql.includes("FROM app.reminders")) return { rows: [{ cnt: 1 }] };
      return { rows: [{ cnt: 0 }] };
    });
    await expect(
      assertNoWorkerDiscoverableWork(mDueReminder, migId, wClean, workerId),
    ).rejects.toThrow(/dueReminders=1/);

    // 3. Queued/running background job -> MUST refuse
    const wQueuedJob = makePool((sql) =>
      sql.includes("FROM app.background_jobs") ? { rows: [{ cnt: 2 }] } : { rows: [] },
    );
    await expect(
      assertNoWorkerDiscoverableWork(mClean, migId, wQueuedJob, workerId),
    ).rejects.toThrow(/2 queued\/running job/);

    // 4. Completely clean state -> passes and reports exact zero counts
    const clean = await assertNoWorkerDiscoverableWork(mClean, migId, wClean, workerId);
    expect(clean).toEqual({
      inspectedUsers: 1,
      queuedOrRunningJobs: 0,
      dueReminders: 0,
      pendingAutoEnrichments: 0,
    });
  });

  it("runWithCleanup runs all steps, fails on incomplete cleanup, and preserves primary error", async () => {
    const order: string[] = [];
    await expect(
      runWithCleanup(
        async () => "ok",
        [
          {
            name: "step1",
            fn: async () => {
              order.push("step1");
              throw new Error("close failed");
            },
          },
          {
            name: "step2",
            fn: async () => {
              order.push("step2");
            },
          },
        ],
      ),
    ).rejects.toThrow(/Required cleanup failed: step1: close failed/);
    expect(order).toEqual(["step1", "step2"]);

    const primary = new Error("primary boom");
    try {
      await runWithCleanup(async () => {
        throw primary;
      }, [
        {
          name: "db_cleanup",
          fn: async () => {
            throw new Error("pool closed");
          },
        },
      ]);
      expect.fail("Should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(Error);
      const e = err as Error & { cleanupErrors?: Array<{ name: string; message: string }> };
      expect(e.message).toContain("primary boom");
      expect(e.message).toContain("db_cleanup: pool closed");
      expect(e.cause).toBe(primary);
      expect(e.cleanupErrors).toHaveLength(1);
    }
  });

  it("validates expected HTTP status, strict A/B alternation, and fail-closed UI audit outcome", async () => {
    expect(() => assertHttpStatus(500, 200, "dashboard")).toThrow(/expected 200, got 500/);

    const ab = await runInterleavedAb(
      async (i) => `A${i}`,
      async (i) => `B${i}`,
      3,
    );
    expect(ab.order).toEqual(["A", "B", "A", "B", "A", "B"]);

    const failingReport = evaluateAuditOutcome({
      allPopulatedVerified: true,
      totalAxeViolations: 0,
      totalOverflowFailures: 0,
      totalPageErrors: 1,
      chunkRecoveryCheck: { recoveryAlertShown: false, unhandledPageErrors: 1 },
      crossBrowser: {
        webkit: { status: "PASS", overflow320: true, pageErrors: 0 },
      },
    });
    expect(failingReport.ok).toBe(false);
    expect(failingReport.failures.length).toBeGreaterThanOrEqual(3);
  });
});
