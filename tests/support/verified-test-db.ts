import type { Pool } from "pg";

export interface VerifiedTargetExpectation {
  database: string;
  username: string;
}

export interface VerifyIdentityArgs {
  expectedDatabase: string;
  expectedRole: string;
  requireRestricted: boolean;
}

export interface VerifyAndAcquireOptions {
  createRuntimePool: () => Pool;
  createMigrationPool: () => Pool;
  expectedRuntime: VerifiedTargetExpectation;
  expectedMigration: VerifiedTargetExpectation;
  verifyIdentity: (pool: Pool, args: VerifyIdentityArgs) => Promise<void>;
  closePool: (pool: Pool) => Promise<void>;
  keepMigrationPool?: boolean;
}

export interface GuardCleanupOptions {
  destructiveCleanup?: () => Promise<void>;
  closeResources?: () => Promise<void>;
}

export interface VerifiedTestDbGuard {
  isVerified(): boolean;
  assertVerified(): void;
  verifyAndAcquire(
    options: VerifyAndAcquireOptions,
  ): Promise<{ runtimePool: Pool; migrationPool?: Pool }>;
  cleanup(options?: GuardCleanupOptions): Promise<void>;
}

/**
 * Shared fail-closed database identity verification and teardown guard used by
 * all Vitest PostgreSQL integration suites and the Playwright E2E suite.
 *
 * Guarantees:
 * - `isVerified()` becomes true ONLY after BOTH runtime and migration pools
 *   pass `verifyIdentity(..., { requireRestricted: true })`.
 * - Any failure during pool creation or identity verification closes already
 *   acquired pools immediately, skips all destructive SQL, and rethrows the
 *   original error verbatim.
 * - `cleanup()` runs `destructiveCleanup` ONLY when `isVerified()` is true,
 *   always releases non-DB resources (`closeResources`), and is idempotent so
 *   repeated calls never dispose pools or resources twice.
 */
export function createVerifiedTestDbGuard(): VerifiedTestDbGuard {
  let verified = false;
  let runtimePool: Pool | undefined;
  let migrationPool: Pool | undefined;
  let runtimeClosed = false;
  let migrationClosed = false;
  let destructiveRan = false;
  let resourcesClosed = false;
  let closePoolFn: ((pool: Pool) => Promise<void>) | undefined;

  const closeRuntimeOnce = async (): Promise<void> => {
    if (runtimePool && !runtimeClosed && closePoolFn) {
      runtimeClosed = true;
      await closePoolFn(runtimePool).catch(() => {});
    }
  };

  const closeMigrationOnce = async (): Promise<void> => {
    if (migrationPool && !migrationClosed && closePoolFn) {
      migrationClosed = true;
      await closePoolFn(migrationPool).catch(() => {});
    }
  };

  return {
    isVerified() {
      return verified;
    },

    assertVerified() {
      if (!verified || !runtimePool) {
        throw new Error("Refusing test mutation: test database identity was not verified.");
      }
    },

    async verifyAndAcquire(options) {
      verified = false;
      runtimePool = undefined;
      migrationPool = undefined;
      runtimeClosed = false;
      migrationClosed = false;
      destructiveRan = false;
      resourcesClosed = false;
      closePoolFn = options.closePool;

      try {
        runtimePool = options.createRuntimePool();
        migrationPool = options.createMigrationPool();

        await options.verifyIdentity(runtimePool, {
          expectedDatabase: options.expectedRuntime.database,
          expectedRole: options.expectedRuntime.username,
          requireRestricted: true,
        });
        await options.verifyIdentity(migrationPool, {
          expectedDatabase: options.expectedMigration.database,
          expectedRole: options.expectedMigration.username,
          requireRestricted: true,
        });

        verified = true;

        if (!options.keepMigrationPool) {
          await closeMigrationOnce();
        }

        return options.keepMigrationPool ? { runtimePool, migrationPool } : { runtimePool };
      } catch (err) {
        await Promise.allSettled([closeMigrationOnce(), closeRuntimeOnce()]);
        throw err;
      }
    },

    async cleanup(options = {}) {
      if (options.closeResources && !resourcesClosed) {
        resourcesClosed = true;
        await options.closeResources().catch(() => {});
      }

      if (verified && !destructiveRan && options.destructiveCleanup) {
        destructiveRan = true;
        await options.destructiveCleanup().catch(() => {});
      }

      await Promise.allSettled([closeMigrationOnce(), closeRuntimeOnce()]);
    },
  };
}
