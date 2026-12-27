import type { Pool, PoolClient, QueryResult, QueryResultRow } from "pg";
import { describe, expect, it } from "vitest";
import {
  QueueCommitOutcomeUncertainError,
  QueueOperationDeadlineError,
  withDeadlineTransaction,
} from "./jobs-repo.js";

function makeFakeResult<R extends QueryResultRow = QueryResultRow>(rows: R[] = []): QueryResult<R> {
  return {
    rows,
    command: "SELECT",
    rowCount: rows.length,
    oid: 0,
    fields: [],
  };
}

describe("Stage 08-R3 — FIX-S8R3-01 withDeadlineTransaction", () => {
  it("refuses to call pool.connect() when the monotonic deadline has already expired", async () => {
    let connectCalled = false;
    const pool = {
      connect: async () => {
        connectCalled = true;
        throw new Error("should not be called");
      },
    } as unknown as Pool;

    await expect(
      withDeadlineTransaction(pool, 100, async () => "ok", { nowMs: () => 100 }),
    ).rejects.toBeInstanceOf(QueueOperationDeadlineError);
    expect(connectCalled).toBe(false);
  });

  it("bounds pool.connect() and releases a late-acquired client exactly once with zero SQL", async () => {
    let releaseCalls = 0;
    const executedSql: string[] = [];
    let resolveConnect!: (client: PoolClient) => void;

    const fakeClient = {
      query: async (sql: string) => {
        executedSql.push(sql);
        return makeFakeResult();
      },
      release: () => {
        releaseCalls += 1;
      },
    } as unknown as PoolClient;

    const pool = {
      connect: () =>
        new Promise<PoolClient>((resolve) => {
          resolveConnect = resolve;
        }),
    } as unknown as Pool;

    const startedAt = performance.now();
    await expect(
      withDeadlineTransaction(pool, startedAt + 40, async () => "never"),
    ).rejects.toBeInstanceOf(QueueOperationDeadlineError);
    const elapsedMs = performance.now() - startedAt;

    expect(elapsedMs).toBeLessThan(200);
    expect(executedSql).toEqual([]);
    expect(releaseCalls).toBe(0);

    // Late arrival after abandonment MUST release cleanly once and execute ZERO SQL.
    resolveConnect(fakeClient);
    await new Promise((r) => setTimeout(r, 20));
    expect(releaseCalls).toBe(1);
    expect(executedSql).toEqual([]);
  });

  it("does not inflate <250ms budgets and shares remaining monotonic time across sequential statements", async () => {
    let clock = 0;
    let releaseCalls = 0;
    const executedSql: Array<[string, readonly unknown[] | undefined]> = [];

    const fakeClient = {
      query: async (sql: string, params?: readonly unknown[]) => {
        executedSql.push([sql, params]);
        if (sql === "SELECT 1") {
          // Consume 45ms of the 80ms budget during query 1.
          clock = 45;
        }
        return makeFakeResult();
      },
      release: () => {
        releaseCalls += 1;
      },
    } as unknown as PoolClient;

    const pool = {
      connect: async () => fakeClient,
    } as unknown as Pool;

    const result = await withDeadlineTransaction(
      pool,
      80,
      async (tx) => {
        await tx.query("SELECT 1");
        await tx.query("SELECT 2");
        return "done";
      },
      { nowMs: () => clock },
    );

    expect(result).toBe("done");
    expect(releaseCalls).toBe(1);
    expect(executedSql).toEqual([
      ["BEGIN", undefined],
      [
        "SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $1, true)",
        ["80ms"],
      ],
      ["SELECT 1", undefined],
      [
        "SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $1, true)",
        ["35ms"],
      ],
      ["SELECT 2", undefined],
      [
        "SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $1, true)",
        ["35ms"],
      ],
      ["COMMIT", undefined],
    ]);
  });

  it("rolls back cleanly and skips COMMIT when budget expires before COMMIT", async () => {
    let clock = 0;
    const executedSql: string[] = [];
    const releaseArgs: Array<boolean | undefined> = [];

    const fakeClient = {
      query: async (sql: string) => {
        executedSql.push(sql);
        if (sql === "SELECT slow_work") {
          clock = 90; // Past 60ms deadline before COMMIT is attempted.
        }
        return makeFakeResult();
      },
      release: (destroy?: boolean) => {
        releaseArgs.push(destroy);
      },
    } as unknown as PoolClient;

    const pool = { connect: async () => fakeClient } as unknown as Pool;

    await expect(
      withDeadlineTransaction(
        pool,
        60,
        async (tx) => {
          await tx.query("SELECT slow_work");
          return "should-not-commit";
        },
        { nowMs: () => clock },
      ),
    ).rejects.toBeInstanceOf(QueueOperationDeadlineError);

    expect(executedSql).toContain("ROLLBACK");
    expect(executedSql).not.toContain("COMMIT");
    expect(releaseArgs).toEqual([undefined]);
  });

  it("destroys the client and skips ROLLBACK on busy socket when SQL hangs past deadline", async () => {
    const executedSql: string[] = [];
    const releaseArgs: Array<boolean | undefined> = [];

    const fakeClient = {
      query: async (sql: string) => {
        executedSql.push(sql);
        if (sql === "SELECT hang") {
          return new Promise<QueryResult>(() => {});
        }
        return makeFakeResult();
      },
      release: (destroy?: boolean) => {
        releaseArgs.push(destroy);
      },
    } as unknown as PoolClient;

    const pool = { connect: async () => fakeClient } as unknown as Pool;

    const startedAt = performance.now();
    await expect(
      withDeadlineTransaction(pool, startedAt + 50, async (tx) => {
        await tx.query("SELECT hang");
      }),
    ).rejects.toBeInstanceOf(QueueOperationDeadlineError);
    const elapsedMs = performance.now() - startedAt;

    expect(elapsedMs).toBeLessThan(200);
    expect(executedSql).not.toContain("ROLLBACK");
    expect(executedSql).not.toContain("COMMIT");
    expect(releaseArgs).toEqual([true]);
  });

  it("returns the truthful committed result when COMMIT ACK arrives slightly after deadlineMs", async () => {
    let clock = 0;
    const releaseArgs: Array<boolean | undefined> = [];

    const fakeClient = {
      query: async (sql: string) => {
        if (sql === "COMMIT") {
          // COMMIT succeeds on the server; ACK arrives slightly past deadlineMs (50ms).
          clock = 65;
        }
        return makeFakeResult();
      },
      release: (destroy?: boolean) => {
        releaseArgs.push(destroy);
      },
    } as unknown as PoolClient;

    const pool = { connect: async () => fakeClient } as unknown as Pool;

    const result = await withDeadlineTransaction(
      pool,
      50,
      async (tx) => {
        await tx.query("SELECT 1");
        return { committed: true };
      },
      { nowMs: () => clock },
    );

    expect(result).toEqual({ committed: true });
    expect(releaseArgs).toEqual([undefined]);
  });

  it("throws QueueCommitOutcomeUncertainError and destroys client when COMMIT fails or hangs", async () => {
    const releaseArgs1: Array<boolean | undefined> = [];
    const fakeClientFail = {
      query: async (sql: string) => {
        if (sql === "COMMIT") {
          throw new Error("socket reset during commit");
        }
        return makeFakeResult();
      },
      release: (destroy?: boolean) => {
        releaseArgs1.push(destroy);
      },
    } as unknown as PoolClient;

    await expect(
      withDeadlineTransaction(
        { connect: async () => fakeClientFail } as unknown as Pool,
        performance.now() + 500,
        async (tx) => {
          await tx.query("SELECT 1");
          return true;
        },
      ),
    ).rejects.toBeInstanceOf(QueueCommitOutcomeUncertainError);
    expect(releaseArgs1).toEqual([true]);

    const releaseArgs2: Array<boolean | undefined> = [];
    const fakeClientHang = {
      query: async (sql: string) => {
        if (sql === "COMMIT") {
          return new Promise<QueryResult>(() => {});
        }
        return makeFakeResult();
      },
      release: (destroy?: boolean) => {
        releaseArgs2.push(destroy);
      },
    } as unknown as PoolClient;

    const startedAt = performance.now();
    await expect(
      withDeadlineTransaction(
        { connect: async () => fakeClientHang } as unknown as Pool,
        startedAt + 50,
        async (tx) => {
          await tx.query("SELECT 1");
          return true;
        },
      ),
    ).rejects.toBeInstanceOf(QueueCommitOutcomeUncertainError);
    expect(performance.now() - startedAt).toBeLessThan(200);
    expect(releaseArgs2).toEqual([true]);
  });
});
