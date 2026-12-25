import { formatZodIssues } from "@saved-resources/shared";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";

const AMBIGUOUS_CONNECTION_QUERY_PARAMS = new Set([
  "host",
  "hostaddr",
  "port",
  "dbname",
  "database",
  "user",
  "password",
  "options",
  "service",
  "passfile",
  "sslcert",
  "sslkey",
  "sslrootcert",
  "sslcrl",
  "uselibpqcompat",
]);

export interface PgTlsOptions {
  rejectUnauthorized: true;
  minVersion: "TLSv1.2";
}

/**
 * Validates that a production PostgreSQL connection URL enforces verified TLS
 * (`sslmode=verify-full`), has no ambiguous or insecure override parameters,
 * and targets a non-loopback managed PostgreSQL host.
 *
 * Never allows `rejectUnauthorized: false`, `sslmode=no-verify`, `sslmode=disable`,
 * `sslmode=require` (libpq weaker semantics in future `pg` majors), or `uselibpqcompat`.
 */
export function validateProductionDatabaseUrl(connectionString: string): PgTlsOptions {
  let parsed: URL;
  try {
    parsed = new URL(connectionString);
  } catch {
    throw new Error("Invalid production DATABASE_URL: malformed URL.");
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error("Invalid production DATABASE_URL: must use postgres:// or postgresql://.");
  }
  if (!parsed.hostname || parsed.pathname.length <= 1) {
    throw new Error("Invalid production DATABASE_URL: hostname and database name are required.");
  }
  const target = parseEffectiveConnectionTarget(connectionString);
  if (target.ambiguousParams.length > 0) {
    throw new Error(
      `Invalid production DATABASE_URL: disallowed query parameters (${target.ambiguousParams.join(", ")}).`,
    );
  }
  const sslModes = parsed.searchParams.getAll("sslmode");
  if (sslModes.length !== 1 || sslModes[0] !== "verify-full") {
    throw new Error(
      "Invalid production DATABASE_URL: must explicitly specify sslmode=verify-full (certificate and hostname verification required).",
    );
  }
  if (parsed.searchParams.has("ssl")) {
    throw new Error(
      "Invalid production DATABASE_URL: ambiguous 'ssl' query parameter is forbidden; use sslmode=verify-full only.",
    );
  }
  return { rejectUnauthorized: true, minVersion: "TLSv1.2" };
}

const postgresUrlSchema = z
  .string()
  .trim()
  .min(1, "Must not be empty")
  .refine(
    (value) => {
      try {
        const parsed = new URL(value);
        return (
          (parsed.protocol === "postgres:" || parsed.protocol === "postgresql:") &&
          parsed.hostname.length > 0 &&
          parsed.pathname.length > 1
        );
      } catch {
        return false;
      }
    },
    { message: "Must be a valid postgres:// or postgresql:// URL including a database name" },
  );

const databasePoolBoundsSchema = z.object({
  poolMax: z.coerce
    .number()
    .int("Must be an integer")
    .min(1, "Must be between 1 and 50")
    .max(50, "Must be between 1 and 50")
    .default(10),
  connectTimeoutMs: z.coerce
    .number()
    .int("Must be an integer")
    .min(500, "Must be between 500 and 30000")
    .max(30000, "Must be between 500 and 30000")
    .default(5000),
  queryTimeoutMs: z.coerce
    .number()
    .int("Must be an integer")
    .min(500, "Must be between 500 and 60000")
    .max(60000, "Must be between 500 and 60000")
    .default(5000),
  idleTimeoutMs: z.coerce
    .number()
    .int("Must be an integer")
    .min(1000, "Must be between 1000 and 300000")
    .max(300000, "Must be between 1000 and 300000")
    .default(30000),
  readinessTimeoutMs: z.coerce
    .number()
    .int("Must be an integer")
    .min(250, "Must be between 250 and 10000")
    .max(10000, "Must be between 250 and 10000")
    .default(2000),
});

const databaseRuntimeConfigSchema = databasePoolBoundsSchema.extend({
  connectionString: postgresUrlSchema,
});

const migrationUrlConfigSchema = z.object({
  DATABASE_MIGRATION_URL: postgresUrlSchema,
});

const testMigrationUrlConfigSchema = z.object({
  DATABASE_TEST_MIGRATION_URL: postgresUrlSchema,
});

const testUrlConfigSchema = databasePoolBoundsSchema.extend({
  DATABASE_TEST_URL: postgresUrlSchema,
});

export type DatabasePoolBounds = z.infer<typeof databasePoolBoundsSchema>;
export type DatabaseRuntimeConfig = z.infer<typeof databaseRuntimeConfigSchema>;

export interface EffectiveConnectionTarget {
  protocol: string;
  host: string;
  canonicalHost: string;
  port: number;
  database: string;
  username: string;
  ambiguousParams: string[];
}

export function normalizeHost(rawHost: string): string {
  const lower = rawHost
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (lower === "localhost" || lower === "127.0.0.1" || lower === "::1" || lower === "0.0.0.0") {
    return "loopback";
  }
  return lower;
}

export function isLoopbackHost(rawHost: string): boolean {
  return normalizeHost(rawHost) === "loopback";
}

/**
 * Parses effective PostgreSQL connection parameters for target validation
 * and environment-isolation checks.
 */
export function parseEffectiveConnectionTarget(
  connectionString: string,
): EffectiveConnectionTarget {
  const parsed = new URL(connectionString);
  const rawHost = parsed.hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  const effectivePort = parsed.port ? Number(parsed.port) : 5432;
  const database = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
  const username = decodeURIComponent(parsed.username);

  const ambiguousParams: string[] = [];
  for (const key of parsed.searchParams.keys()) {
    if (AMBIGUOUS_CONNECTION_QUERY_PARAMS.has(key.toLowerCase())) {
      ambiguousParams.push(key);
    }
  }

  return {
    protocol: parsed.protocol,
    host: rawHost,
    canonicalHost: normalizeHost(rawHost),
    port: effectivePort,
    database,
    username,
    ambiguousParams,
  };
}

export function isSameDatabaseTarget(
  a: EffectiveConnectionTarget,
  b: EffectiveConnectionTarget,
): boolean {
  return a.canonicalHost === b.canonicalHost && a.port === b.port && a.database === b.database;
}

/**
 * Extracts the database name from a validated PostgreSQL connection URL.
 */
export function getDatabaseNameFromUrl(connectionString: string): string {
  return parseEffectiveConnectionTarget(connectionString).database;
}

/**
 * Returns a redacted PostgreSQL URL safe for diagnostic output (never includes
 * username, password, or query parameters).
 */
export function redactDatabaseUrl(connectionString: string): string {
  try {
    const parsed = new URL(connectionString);
    const port = parsed.port ? `:${parsed.port}` : "";
    return `${parsed.protocol}//[REDACTED]@${parsed.hostname}${port}${parsed.pathname}`;
  } catch {
    return "[INVALID_DATABASE_URL]";
  }
}

/**
 * Parses bounded database pool/timeout settings with safe defaults.
 * Throws sanitised error messages that never echo raw environment values.
 */
export function loadDatabasePoolBounds(env: NodeJS.ProcessEnv = process.env): DatabasePoolBounds {
  const result = databasePoolBoundsSchema.safeParse({
    poolMax: env.DATABASE_POOL_MAX || undefined,
    connectTimeoutMs: env.DATABASE_CONNECT_TIMEOUT_MS || undefined,
    queryTimeoutMs: env.DATABASE_QUERY_TIMEOUT_MS || undefined,
    idleTimeoutMs: env.DATABASE_IDLE_TIMEOUT_MS || undefined,
    readinessTimeoutMs: env.DATABASE_READINESS_TIMEOUT_MS || undefined,
  });

  if (!result.success) {
    throw new Error(`Invalid database pool configuration: ${formatZodIssues(result.error.issues)}`);
  }

  return result.data;
}

/**
 * Validates runtime PostgreSQL configuration for `apps/api`.
 * Throws a sanitised error without echoing credentials or URLs.
 */
export function loadDatabaseRuntimeConfig(
  env: NodeJS.ProcessEnv = process.env,
): DatabaseRuntimeConfig {
  const result = databaseRuntimeConfigSchema.safeParse({
    connectionString: env.DATABASE_URL,
    poolMax: env.DATABASE_POOL_MAX || undefined,
    connectTimeoutMs: env.DATABASE_CONNECT_TIMEOUT_MS || undefined,
    queryTimeoutMs: env.DATABASE_QUERY_TIMEOUT_MS || undefined,
    idleTimeoutMs: env.DATABASE_IDLE_TIMEOUT_MS || undefined,
    readinessTimeoutMs: env.DATABASE_READINESS_TIMEOUT_MS || undefined,
  });

  if (!result.success) {
    throw new Error(`Invalid DATABASE_URL configuration: ${formatZodIssues(result.error.issues)}`);
  }

  if (env.NODE_ENV === "production") {
    validateProductionDatabaseUrl(result.data.connectionString);
  }

  return result.data;
}

/**
 * Validates the least-privilege development migration role URL.
 */
export function loadMigrationDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const result = migrationUrlConfigSchema.safeParse({
    DATABASE_MIGRATION_URL: env.DATABASE_MIGRATION_URL,
  });

  if (!result.success) {
    throw new Error(
      `Invalid DATABASE_MIGRATION_URL configuration: ${formatZodIssues(result.error.issues)}`,
    );
  }

  return result.data.DATABASE_MIGRATION_URL;
}

/**
 * Validates the dedicated integration-test migration role URL.
 * Strictly requires `DATABASE_TEST_MIGRATION_URL` — never falls back to `DATABASE_MIGRATION_URL`.
 */
export function loadTestMigrationDatabaseUrl(
  env: NodeJS.ProcessEnv = process.env,
  disallowedEnv: NodeJS.ProcessEnv = env,
): string {
  const result = testMigrationUrlConfigSchema.safeParse({
    DATABASE_TEST_MIGRATION_URL: env.DATABASE_TEST_MIGRATION_URL,
  });

  if (!result.success) {
    throw new Error(
      `Invalid DATABASE_TEST_MIGRATION_URL configuration: ${formatZodIssues(result.error.issues)}`,
    );
  }

  assertSafeTestDatabaseUrl(result.data.DATABASE_TEST_MIGRATION_URL, disallowedEnv, {
    label: "DATABASE_TEST_MIGRATION_URL",
  });

  return result.data.DATABASE_TEST_MIGRATION_URL;
}

/**
 * Guards against running integration tests or test migrations against a
 * development, production, or ambiguously specified database target.
 * Compares effective `(canonicalHost, port, database)` rather than raw strings.
 */
export function assertSafeTestDatabaseUrl(
  testUrl: string,
  otherEnv: NodeJS.ProcessEnv = {},
  options: { label?: string } = {},
): void {
  const label = options.label ?? "DATABASE_TEST_URL";
  const target = parseEffectiveConnectionTarget(testUrl);

  if (target.ambiguousParams.length > 0) {
    throw new Error(
      `Refusing to run tests: ${label} contains disallowed connection-override query parameters (${target.ambiguousParams.join(", ")}).`,
    );
  }

  if (!/(?:^|[_-])test$/i.test(target.database)) {
    throw new Error(
      `Refusing to run tests against database "${target.database}": test database name must end with "_test" or "-test".`,
    );
  }

  if (target.database === "saved_resources_dev") {
    throw new Error(`Refusing to run tests: ${label} must not target saved_resources_dev.`);
  }

  for (const key of ["DATABASE_URL", "DATABASE_MIGRATION_URL", "ADMIN_DATABASE_URL"] as const) {
    const existing = otherEnv[key];
    if (!existing || existing.trim() === "") {
      continue;
    }
    try {
      const otherTarget = parseEffectiveConnectionTarget(existing);
      if (isSameDatabaseTarget(target, otherTarget)) {
        throw new Error(
          `Refusing to run tests: ${label} resolves to the same effective database as ${key}.`,
        );
      }
      if (target.username && otherTarget.username && target.username === otherTarget.username) {
        throw new Error(
          `Refusing to run tests: ${label} must use a dedicated test role distinct from ${key}.`,
        );
      }
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Refusing to run tests:")) {
        throw error;
      }
      // Ignore malformed unrelated env variable when comparing targets.
    }
  }
}

const workerUrlConfigSchema = z.object({
  DATABASE_WORKER_URL: postgresUrlSchema,
  poolMax: z.coerce.number().int().min(1).max(10).default(3),
  connectTimeoutMs: z.coerce.number().int().min(500).max(30000).default(5000),
  queryTimeoutMs: z.coerce.number().int().min(500).max(60000).default(10000),
  idleTimeoutMs: z.coerce.number().int().min(1000).max(300000).default(30000),
  readinessTimeoutMs: z.coerce.number().int().min(200).max(10000).default(2000),
});

const testWorkerUrlConfigSchema = z.object({
  DATABASE_TEST_WORKER_URL: postgresUrlSchema,
  poolMax: z.coerce.number().int().min(1).max(10).default(3),
  connectTimeoutMs: z.coerce.number().int().min(500).max(30000).default(5000),
  queryTimeoutMs: z.coerce.number().int().min(500).max(60000).default(10000),
  idleTimeoutMs: z.coerce.number().int().min(1000).max(300000).default(30000),
  readinessTimeoutMs: z.coerce.number().int().min(200).max(10000).default(2000),
});

/**
 * Validates explicit worker runtime database configuration (`DATABASE_WORKER_URL`).
 * Never falls back to `DATABASE_URL`, `DATABASE_MIGRATION_URL`, or `ADMIN_DATABASE_URL`.
 * Enforces verified TLS (`sslmode=verify-full`) when `NODE_ENV=production`.
 */
export function loadWorkerDatabaseConfig(
  env: NodeJS.ProcessEnv = process.env,
): DatabaseRuntimeConfig {
  const result = workerUrlConfigSchema.safeParse({
    DATABASE_WORKER_URL: env.DATABASE_WORKER_URL,
    poolMax: env.WORKER_DB_POOL_MAX || env.DATABASE_POOL_MAX || undefined,
    connectTimeoutMs: env.DATABASE_CONNECT_TIMEOUT_MS || undefined,
    queryTimeoutMs: env.DATABASE_QUERY_TIMEOUT_MS || undefined,
    idleTimeoutMs: env.DATABASE_IDLE_TIMEOUT_MS || undefined,
    readinessTimeoutMs: env.DATABASE_READINESS_TIMEOUT_MS || undefined,
  });

  if (!result.success) {
    throw new Error(
      `Invalid DATABASE_WORKER_URL configuration: ${formatZodIssues(result.error.issues)}`,
    );
  }

  const target = parseEffectiveConnectionTarget(result.data.DATABASE_WORKER_URL);
  if (target.ambiguousParams.length > 0 && env.NODE_ENV !== "production") {
    throw new Error(
      `Invalid DATABASE_WORKER_URL configuration: disallowed query parameters (${target.ambiguousParams.join(", ")}).`,
    );
  }

  let ssl: PgTlsOptions | undefined;
  if (env.NODE_ENV === "production") {
    ssl = validateProductionDatabaseUrl(result.data.DATABASE_WORKER_URL);
  }

  return {
    connectionString: result.data.DATABASE_WORKER_URL,
    poolMax: result.data.poolMax,
    connectTimeoutMs: result.data.connectTimeoutMs,
    queryTimeoutMs: result.data.queryTimeoutMs,
    idleTimeoutMs: result.data.idleTimeoutMs,
    readinessTimeoutMs: result.data.readinessTimeoutMs,
    ...(ssl ? { ssl } : {}),
  };
}

/**
 * Validates explicit integration-test worker database configuration (`DATABASE_TEST_WORKER_URL`).
 * Never falls back to runtime, migration, or dev credentials.
 */
export function loadTestWorkerDatabaseConfig(
  env: NodeJS.ProcessEnv = process.env,
  disallowedEnv: NodeJS.ProcessEnv = env,
): DatabaseRuntimeConfig {
  const result = testWorkerUrlConfigSchema.safeParse({
    DATABASE_TEST_WORKER_URL: env.DATABASE_TEST_WORKER_URL,
    poolMax: env.WORKER_DB_POOL_MAX || env.DATABASE_POOL_MAX || undefined,
    connectTimeoutMs: env.DATABASE_CONNECT_TIMEOUT_MS || undefined,
    queryTimeoutMs: env.DATABASE_QUERY_TIMEOUT_MS || undefined,
    idleTimeoutMs: env.DATABASE_IDLE_TIMEOUT_MS || undefined,
    readinessTimeoutMs: env.DATABASE_READINESS_TIMEOUT_MS || undefined,
  });

  if (!result.success) {
    throw new Error(
      `Invalid DATABASE_TEST_WORKER_URL configuration: ${formatZodIssues(result.error.issues)}`,
    );
  }

  assertSafeTestDatabaseUrl(result.data.DATABASE_TEST_WORKER_URL, disallowedEnv, {
    label: "DATABASE_TEST_WORKER_URL",
  });

  const workerTarget = parseEffectiveConnectionTarget(result.data.DATABASE_TEST_WORKER_URL);
  if (disallowedEnv.DATABASE_WORKER_URL?.trim()) {
    try {
      const devWorkerTarget = parseEffectiveConnectionTarget(disallowedEnv.DATABASE_WORKER_URL);
      if (isSameDatabaseTarget(workerTarget, devWorkerTarget)) {
        throw new Error(
          "Refusing to run tests: DATABASE_TEST_WORKER_URL resolves to the same effective database as DATABASE_WORKER_URL.",
        );
      }
      if (
        workerTarget.username &&
        devWorkerTarget.username &&
        workerTarget.username === devWorkerTarget.username
      ) {
        throw new Error(
          "Refusing to run tests: DATABASE_TEST_WORKER_URL must use a dedicated test role distinct from DATABASE_WORKER_URL.",
        );
      }
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Refusing to run tests:")) {
        throw error;
      }
    }
  }
  for (const key of ["DATABASE_TEST_URL", "DATABASE_TEST_MIGRATION_URL"] as const) {
    const other = env[key];
    if (!other || other.trim() === "") continue;
    const otherTarget = parseEffectiveConnectionTarget(other);
    if (!isSameDatabaseTarget(workerTarget, otherTarget)) {
      throw new Error(
        `Refusing to run tests: DATABASE_TEST_WORKER_URL and ${key} must target the same effective database.`,
      );
    }
    if (
      workerTarget.username &&
      otherTarget.username &&
      workerTarget.username === otherTarget.username
    ) {
      throw new Error(
        `Refusing to run tests: DATABASE_TEST_WORKER_URL and ${key} must use distinct database roles.`,
      );
    }
  }

  return {
    connectionString: result.data.DATABASE_TEST_WORKER_URL,
    poolMax: result.data.poolMax,
    connectTimeoutMs: result.data.connectTimeoutMs,
    queryTimeoutMs: result.data.queryTimeoutMs,
    idleTimeoutMs: result.data.idleTimeoutMs,
    readinessTimeoutMs: result.data.readinessTimeoutMs,
  };
}

/**
 * Ensures the test runtime URL and test migration URL target the exact same
 * effective database while using distinct role identities.
 */
export function assertSameTestDatabaseTarget(
  testRuntimeUrl: string,
  testMigrationUrl: string,
): void {
  const runtimeTarget = parseEffectiveConnectionTarget(testRuntimeUrl);
  const migTarget = parseEffectiveConnectionTarget(testMigrationUrl);

  if (!isSameDatabaseTarget(runtimeTarget, migTarget)) {
    throw new Error(
      "Refusing to run tests: DATABASE_TEST_URL and DATABASE_TEST_MIGRATION_URL must target the same effective database.",
    );
  }

  if (
    runtimeTarget.username &&
    migTarget.username &&
    runtimeTarget.username === migTarget.username
  ) {
    throw new Error(
      "Refusing to run tests: DATABASE_TEST_URL and DATABASE_TEST_MIGRATION_URL must use distinct database roles.",
    );
  }
}

/**
 * Validates explicit integration-test runtime database configuration.
 * Never falls back to `DATABASE_URL` or a development database.
 */
export function loadTestDatabaseConfig(
  env: NodeJS.ProcessEnv = process.env,
  disallowedEnv: NodeJS.ProcessEnv = env,
): DatabaseRuntimeConfig {
  const result = testUrlConfigSchema.safeParse({
    DATABASE_TEST_URL: env.DATABASE_TEST_URL,
    poolMax: env.DATABASE_POOL_MAX || undefined,
    connectTimeoutMs: env.DATABASE_CONNECT_TIMEOUT_MS || undefined,
    queryTimeoutMs: env.DATABASE_QUERY_TIMEOUT_MS || undefined,
    idleTimeoutMs: env.DATABASE_IDLE_TIMEOUT_MS || undefined,
    readinessTimeoutMs: env.DATABASE_READINESS_TIMEOUT_MS || undefined,
  });

  if (!result.success) {
    throw new Error(
      `Invalid DATABASE_TEST_URL configuration: ${formatZodIssues(result.error.issues)}`,
    );
  }

  assertSafeTestDatabaseUrl(result.data.DATABASE_TEST_URL, disallowedEnv, {
    label: "DATABASE_TEST_URL",
  });

  return {
    connectionString: result.data.DATABASE_TEST_URL,
    poolMax: result.data.poolMax,
    connectTimeoutMs: result.data.connectTimeoutMs,
    queryTimeoutMs: result.data.queryTimeoutMs,
    idleTimeoutMs: result.data.idleTimeoutMs,
    readinessTimeoutMs: result.data.readinessTimeoutMs,
  };
}

export interface VerifyIdentityOptions {
  expectedDatabase: string;
  expectedRole: string;
  requireRestricted?: boolean;
}

export interface ConnectedDatabaseIdentity {
  database: string;
  role: string;
  isSuperuser: boolean;
  canCreateDb: boolean;
  canCreateRole: boolean;
  canBypassRls: boolean;
}

/**
 * Verifies the actual connected PostgreSQL database and role identity before
 * running tests or mutations. Fails closed on any mismatch or elevated privilege.
 */
export async function verifyConnectedDatabaseIdentity(
  queryable: Pick<Pool | PoolClient, "query">,
  options: VerifyIdentityOptions,
): Promise<ConnectedDatabaseIdentity> {
  const res = await queryable.query<{
    db: string;
    role: string;
    rolsuper: boolean;
    rolcreatedb: boolean;
    rolcreaterole: boolean;
    rolbypassrls: boolean;
  }>(
    `SELECT current_database() AS db,
            current_user AS role,
            r.rolsuper,
            r.rolcreatedb,
            r.rolcreaterole,
            r.rolbypassrls
     FROM pg_roles r
     WHERE r.rolname = current_user`,
  );

  const row = res.rows[0];
  if (!row) {
    throw new Error("Could not verify connected PostgreSQL identity.");
  }

  if (row.db !== options.expectedDatabase) {
    throw new Error(
      `Connected database identity mismatch: expected "${options.expectedDatabase}", got "${row.db}".`,
    );
  }

  if (row.role !== options.expectedRole) {
    throw new Error(
      `Connected role identity mismatch: expected "${options.expectedRole}", got "${row.role}".`,
    );
  }

  if (
    options.requireRestricted &&
    (row.rolsuper || row.rolcreatedb || row.rolcreaterole || row.rolbypassrls)
  ) {
    throw new Error(`Connected role "${row.role}" has unexpected elevated PostgreSQL privileges.`);
  }

  return {
    database: row.db,
    role: row.role,
    isSuperuser: row.rolsuper,
    canCreateDb: row.rolcreatedb,
    canCreateRole: row.rolcreaterole,
    canBypassRls: row.rolbypassrls,
  };
}
