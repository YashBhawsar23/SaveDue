import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import {
  isLoopbackHost,
  parseEffectiveConnectionTarget,
  validateProductionDatabaseUrl,
} from "@saved-resources/database";
import { toSafeErrorMeta } from "@saved-resources/shared/logging";

const BACKUP_MAGIC = Buffer.from("SDBK01\0", "ascii");
const SALT_LEN = 16;
const IV_LEN = 12;
const TAG_LEN = 16;
const HEADER_LEN = BACKUP_MAGIC.length + SALT_LEN + IV_LEN;
const EXTERNAL_TOOL_TIMEOUT_MS = 60_000;
const EXTERNAL_TOOL_MAX_BUFFER = 32 * 1024 * 1024;

const FORBIDDEN_BACKUP_DB_NAMES = new Set([
  "postgres",
  "template0",
  "template1",
  "saved_resources_dev",
  "saved_resources_test",
]);
const LOCAL_DRILL_DB_PATTERN = /^sr_backup_(?:src|dst)_[0-9a-f]{6,16}$/;

const SAFE_OS_ENV_KEYS = [
  "PATH",
  "Path",
  "PATHEXT",
  "SystemRoot",
  "SYSTEMROOT",
  "COMSPEC",
  "ComSpec",
  "WINDIR",
  "TEMP",
  "TMP",
  "TMPDIR",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "LANG",
  "LC_ALL",
  "TZ",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
];

export function encryptBackupBuffer(plainBuffer, passphrase) {
  if (typeof passphrase !== "string" || passphrase.length < 16) {
    throw new Error("Backup encryption passphrase must be at least 16 characters.");
  }
  const salt = crypto.randomBytes(SALT_LEN);
  const iv = crypto.randomBytes(IV_LEN);
  const key = crypto.scryptSync(passphrase, salt, 32, { N: 16384, r: 8, p: 1 });
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.concat([BACKUP_MAGIC, salt, iv]));
  const ciphertext = Buffer.concat([cipher.update(plainBuffer), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([BACKUP_MAGIC, salt, iv, tag, ciphertext]);
}

export function decryptBackupBuffer(encryptedBuffer, passphrase) {
  if (!Buffer.isBuffer(encryptedBuffer) || encryptedBuffer.length < HEADER_LEN + TAG_LEN) {
    throw new Error("Encrypted backup is truncated or malformed.");
  }
  if (!encryptedBuffer.subarray(0, BACKUP_MAGIC.length).equals(BACKUP_MAGIC)) {
    throw new Error("Encrypted backup header is invalid.");
  }
  if (typeof passphrase !== "string" || passphrase.length < 16) {
    throw new Error("Backup decryption passphrase must be at least 16 characters.");
  }
  const salt = encryptedBuffer.subarray(BACKUP_MAGIC.length, BACKUP_MAGIC.length + SALT_LEN);
  const iv = encryptedBuffer.subarray(BACKUP_MAGIC.length + SALT_LEN, HEADER_LEN);
  const tag = encryptedBuffer.subarray(HEADER_LEN, HEADER_LEN + TAG_LEN);
  const ciphertext = encryptedBuffer.subarray(HEADER_LEN + TAG_LEN);
  const key = crypto.scryptSync(passphrase, salt, 32, { N: 16384, r: 8, p: 1 });
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(Buffer.concat([BACKUP_MAGIC, salt, iv]));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

function findPgBin(toolName) {
  const exe = process.platform === "win32" ? `${toolName}.exe` : toolName;
  if (process.platform === "win32") {
    for (const ver of ["18", "17", "16"]) {
      const candidate = path.join(`C:\\Program Files\\PostgreSQL\\${ver}\\bin`, exe);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return exe;
}

/**
 * Classifies `pg_dump` / `pg_restore` subprocess errors into safe diagnostic
 * categories without ever returning raw stderr, URLs, credentials, or DB data.
 */
export function classifyPgToolError(err) {
  const code = typeof err?.code === "string" ? err.code : undefined;
  if (code === "ENOENT") return "missing_executable";
  if (code === "ETIMEDOUT" || err?.killed === true) return "timeout";

  const rawStderr =
    typeof err?.stderr === "string"
      ? err.stderr
      : Buffer.isBuffer(err?.stderr)
        ? err.stderr.toString("utf8")
        : "";
  const lower = rawStderr.toLowerCase();

  if (
    lower.includes("root certificate file") ||
    (lower.includes("ssl") && lower.includes("does not exist")) ||
    (lower.includes("certificate") && lower.includes("no such file"))
  ) {
    return "certificate_missing";
  }
  if (
    lower.includes("certificate verify failed") ||
    lower.includes("unable to verify") ||
    lower.includes("does not match host name") ||
    lower.includes("does not match ip address") ||
    lower.includes("server certificate for") ||
    lower.includes("ssl error") ||
    lower.includes("self signed certificate") ||
    lower.includes("self-signed certificate")
  ) {
    return "certificate_invalid";
  }
  if (
    lower.includes("password authentication failed") ||
    lower.includes("no password supplied") ||
    lower.includes("authentication failed")
  ) {
    return "authentication_failed";
  }
  if (lower.includes("permission denied")) {
    return "permission_denied";
  }
  if (
    lower.includes("could not connect to server") ||
    lower.includes("could not translate host name") ||
    lower.includes("connection refused") ||
    lower.includes("connection timed out") ||
    code === "ECONNREFUSED" ||
    code === "ENOTFOUND"
  ) {
    return "connection_failed";
  }
  const meta = toSafeErrorMeta(err);
  return meta.code ?? meta.name ?? "error";
}

function sanitizeExecError(label, err) {
  return `${label} failed (${classifyPgToolError(err)})`;
}

/**
 * Resolves and strictly validates an optional custom CA root certificate path
 * (`--ssl-root-cert=PATH` or explicit `PGSSLROOTCERT`). Fails closed before
 * connecting or spawning `pg_dump`/`pg_restore` when configured improperly.
 */
export function resolveValidatedSslRootCert({
  sslRootCertPath,
  allowLocalDrill = false,
  sourceEnv = process.env,
} = {}) {
  const explicitRaw = typeof sslRootCertPath === "string" ? sslRootCertPath.trim() : undefined;
  const envRaw =
    typeof sourceEnv?.PGSSLROOTCERT === "string" ? sourceEnv.PGSSLROOTCERT.trim() : undefined;
  const chosen = explicitRaw && explicitRaw.length > 0 ? explicitRaw : envRaw;

  if (!chosen) return undefined;
  if (allowLocalDrill) {
    if (explicitRaw && explicitRaw.length > 0) {
      throw new Error("Refusing --ssl-root-cert with --allow-local-drill.");
    }
    return undefined;
  }
  for (let i = 0; i < chosen.length; i += 1) {
    const ch = chosen.charCodeAt(i);
    if (ch <= 0x1f || ch === 0x7f) {
      throw new Error("Invalid PGSSLROOTCERT: path contains disallowed control characters.");
    }
  }
  const resolved = path.resolve(chosen);
  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new Error(
      "Configured SSL root certificate file (PGSSLROOTCERT) does not exist or is not accessible.",
    );
  }
  if (!stat.isFile()) {
    throw new Error(
      "Configured SSL root certificate path (PGSSLROOTCERT) must point to a regular file.",
    );
  }
  let contents;
  try {
    contents = fs.readFileSync(resolved, "utf8");
  } catch {
    throw new Error("Configured SSL root certificate file (PGSSLROOTCERT) could not be read.");
  }
  if (!contents.includes("-----BEGIN CERTIFICATE-----")) {
    throw new Error(
      "Configured SSL root certificate file (PGSSLROOTCERT) does not appear to be a valid PEM bundle.",
    );
  }
  return { path: resolved, caPem: contents };
}

/**
 * Validates the target backup/restore URL strictly against ambiguous query parameters,
 * missing role/database identity, TLS rules, and environment-appropriate database names.
 */
export function validateBackupTargetUrl(rawUrl, allowLocalDrill = false) {
  const urlStr = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!urlStr) {
    throw new Error("Missing DATABASE_BACKUP_URL.");
  }
  let parsed;
  try {
    parsed = new URL(urlStr);
  } catch {
    throw new Error("Invalid DATABASE_BACKUP_URL: malformed URL.");
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error("Invalid DATABASE_BACKUP_URL: must use postgres:// or postgresql://.");
  }
  if (parsed.hash) {
    throw new Error("Refusing backup/restore: URL fragment is not permitted.");
  }
  if (!parsed.hostname || parsed.pathname.length <= 1) {
    throw new Error("Invalid DATABASE_BACKUP_URL: hostname and database name are required.");
  }
  const target = parseEffectiveConnectionTarget(urlStr);
  if (target.ambiguousParams.length > 0) {
    throw new Error(
      `Refusing backup/restore: disallowed URL query parameters (${target.ambiguousParams.join(", ")}).`,
    );
  }
  if (parsed.searchParams.has("ssl")) {
    throw new Error("Refusing backup/restore: ambiguous 'ssl' query parameter is forbidden.");
  }
  if (!target.username) {
    throw new Error("Refusing backup/restore: explicit database username is required.");
  }
  if (!target.database) {
    throw new Error("Refusing backup/restore: explicit database name is required.");
  }

  if (allowLocalDrill) {
    if (!isLoopbackHost(target.host) || target.port !== 55432) {
      throw new Error(
        "Refusing --allow-local-drill: permitted strictly on isolated loopback port 55432.",
      );
    }
    if (
      FORBIDDEN_BACKUP_DB_NAMES.has(target.database.toLowerCase()) ||
      !LOCAL_DRILL_DB_PATTERN.test(target.database)
    ) {
      throw new Error(
        `Refusing --allow-local-drill against unrelated database "${target.database}".`,
      );
    }
    return { target, password: decodeURIComponent(parsed.password), ssl: undefined };
  }

  const ssl = validateProductionDatabaseUrl(urlStr);
  if (isLoopbackHost(target.host)) {
    throw new Error("Refusing production backup/restore targeting a loopback host.");
  }
  if (FORBIDDEN_BACKUP_DB_NAMES.has(target.database.toLowerCase())) {
    throw new Error(
      `Refusing production backup/restore targeting system/local database "${target.database}".`,
    );
  }
  return { target, password: decodeURIComponent(parsed.password), ssl };
}

/**
 * Builds explicit `pg.Client` connection parameters so inherited `PG*` env variables
 * (such as `PGHOSTADDR`, `PGSERVICE`, `PGOPTIONS`) cannot override the verified target or role.
 */
export function buildExplicitPgClientConfig({ target, password, ssl, allowLocalDrill, caPem }) {
  const effectiveSsl = ssl ? (caPem ? { ...ssl, ca: caPem } : ssl) : undefined;
  return {
    host: target.host,
    port: target.port,
    user: target.username,
    password,
    database: target.database,
    connectionTimeoutMillis: 8_000,
    application_name: allowLocalDrill ? "saved-resources-backup-drill" : "saved-resources-prod-bk",
    ...(effectiveSsl ? { ssl: effectiveSsl } : {}),
  };
}

/**
 * Builds a strictly allowlisted environment for `pg_dump` / `pg_restore` subprocesses.
 * Strips ALL inherited `PG*` variables (`PGHOSTADDR`, `PGSERVICE`, `PGOPTIONS`, `PGPASSFILE`,
 * and unvalidated `PGSSLROOTCERT`) and sets explicit verified connection variables only.
 * A pre-validated `sslRootCertPath` from `resolveValidatedSslRootCert()` is forwarded explicitly.
 */
export function buildSanitizedPgSubprocessEnv({
  target,
  password,
  allowLocalDrill = false,
  sslRootCertPath,
  sourceEnv = process.env,
}) {
  const env = {};
  for (const key of SAFE_OS_ENV_KEYS) {
    const val = sourceEnv[key];
    if (typeof val === "string" && val.length > 0) {
      env[key] = val;
    }
  }
  env.PGHOST = target.host;
  env.PGPORT = String(target.port);
  env.PGDATABASE = target.database;
  env.PGUSER = target.username;
  env.PGPASSWORD = password;
  env.PGSSLMODE = allowLocalDrill ? "disable" : "verify-full";
  if (!allowLocalDrill && typeof sslRootCertPath === "string" && sslRootCertPath.length > 0) {
    env.PGSSLROOTCERT = sslRootCertPath;
  }
  env.PGAPPNAME = allowLocalDrill ? "saved-resources-backup-drill" : "saved-resources-prod-bk";
  return env;
}

function refuseInsideRepo(filePath) {
  const resolved = path.resolve(filePath);
  const cwd = path.resolve(process.cwd());
  if (resolved === cwd || resolved.startsWith(cwd + path.sep)) {
    throw new Error(
      "Refusing backup file path inside the repository working tree. Store encrypted backups outside Git.",
    );
  }
}

async function verifyBackupIdentityAndPrivileges(client, target) {
  const idRes = await client.query(
    `SELECT current_database() AS db,
            current_user AS usr,
            r.rolsuper,
            r.rolbypassrls,
            EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'app') AS has_app_schema
     FROM pg_roles r
     WHERE r.rolname = current_user`,
  );
  const idRow = idRes.rows[0];
  if (!idRow) {
    throw new Error("Could not verify connected PostgreSQL identity for backup.");
  }
  if (idRow.db !== target.database) {
    throw new Error(`Connected database mismatch (expected "${target.database}").`);
  }
  if (idRow.usr !== target.username) {
    throw new Error(`Connected role mismatch (expected "${target.username}").`);
  }
  if (!idRow.rolsuper && !idRow.rolbypassrls) {
    throw new Error(
      `Refusing backup: role "${idRow.usr}" lacks BYPASSRLS/SUPERUSER required for full-fidelity FORCE RLS backups.`,
    );
  }
  if (idRow.has_app_schema) {
    const privRes = await client.query(
      `SELECT has_schema_privilege(current_user, 'app', 'USAGE') AS has_app_usage,
              (SELECT count(*)::int
               FROM pg_class c
               JOIN pg_namespace n ON n.oid = c.relnamespace
               WHERE n.nspname = 'app'
                 AND c.relkind IN ('r', 'p')
                 AND CASE
                   WHEN n.nspname = 'app' AND c.relkind IN ('r', 'p')
                     THEN NOT has_table_privilege(current_user, c.oid, 'SELECT')
                   ELSE false
                 END) AS missing_select_count`,
    );
    const privRow = privRes.rows[0];
    if (!privRow || !privRow.has_app_usage || Number(privRow.missing_select_count) > 0) {
      throw new Error(
        `Refusing backup: role "${idRow.usr}" lacks effective USAGE/SELECT privileges on schema "app".`,
      );
    }
  }
}

async function verifyRestoreIdentityAndCleanTarget(client, target) {
  const idRes = await client.query(
    `SELECT current_database() AS db,
            current_user AS usr,
            r.rolsuper,
            r.rolbypassrls,
            has_database_privilege(current_user, current_database(), 'CREATE') AS can_create_in_db,
            EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'app') AS has_app_schema
     FROM pg_roles r
     WHERE r.rolname = current_user`,
  );
  const idRow = idRes.rows[0];
  if (!idRow) {
    throw new Error("Could not verify connected PostgreSQL identity for restore.");
  }
  if (idRow.db !== target.database) {
    throw new Error(`Connected database mismatch (expected "${target.database}").`);
  }
  if (idRow.usr !== target.username) {
    throw new Error(`Connected role mismatch (expected "${target.username}").`);
  }
  if (!idRow.rolsuper && !idRow.rolbypassrls) {
    throw new Error(
      `Refusing restore: role "${idRow.usr}" lacks BYPASSRLS/SUPERUSER required for full-ACL FORCE RLS restoration.`,
    );
  }
  if (!idRow.can_create_in_db) {
    throw new Error(
      `Refusing restore: role "${idRow.usr}" lacks CREATE privilege on database "${target.database}".`,
    );
  }
  if (idRow.has_app_schema) {
    throw new Error(
      `Refusing restore: destination database "${target.database}" already contains schema "app". Prepare a clean empty database with 01-prepare-restore-roles.sql.`,
    );
  }
}

/**
 * Guarded full-ACL encrypted logical backup (`pg_dump --format=custom` -> AES-256-GCM).
 * Plaintext dump lives strictly in an ephemeral OS temp directory and is removed in `finally`
 * even if connection verification fails.
 */
export async function executeEncryptedBackup({
  databaseUrl,
  outputEncPath,
  passphrase,
  sslRootCertPath,
  allowLocalDrill = false,
  confirmProduction = false,
  timeoutMs = EXTERNAL_TOOL_TIMEOUT_MS,
  sourceEnv = process.env,
  clientFactory = (cfg) => new pg.Client(cfg),
  execFileSyncFn = execFileSync,
}) {
  if (!allowLocalDrill && !confirmProduction) {
    throw new Error("Refusing backup: pass --confirm-production-backup explicitly.");
  }
  if (!outputEncPath) {
    throw new Error("Missing required output encrypted backup path.");
  }
  if (!allowLocalDrill) {
    refuseInsideRepo(outputEncPath);
  }
  if (fs.existsSync(outputEncPath)) {
    throw new Error(
      `Refusing backup: output file already exists ("${path.basename(outputEncPath)}").`,
    );
  }
  const { target, password, ssl } = validateBackupTargetUrl(databaseUrl, allowLocalDrill);
  if (typeof passphrase !== "string" || passphrase.length < 16) {
    throw new Error("BACKUP_PASSPHRASE must be at least 16 characters.");
  }
  const validatedCert = resolveValidatedSslRootCert({
    sslRootCertPath,
    allowLocalDrill,
    sourceEnv,
  });

  let tmpDir = null;
  let client = null;
  try {
    client = clientFactory(
      buildExplicitPgClientConfig({
        target,
        password,
        ssl,
        allowLocalDrill,
        caPem: validatedCert?.caPem,
      }),
    );
    await client.connect();
    await verifyBackupIdentityAndPrivileges(client, target);
    await client.end().catch(() => {});
    client = null;

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sr-prod-bk-"));
    const dumpPath = path.join(tmpDir, "logical.dump");

    try {
      execFileSyncFn(
        findPgBin("pg_dump"),
        [
          "--format=custom",
          "-h",
          target.host,
          "-p",
          String(target.port),
          "-U",
          target.username,
          "-d",
          target.database,
          "-f",
          dumpPath,
        ],
        {
          env: buildSanitizedPgSubprocessEnv({
            target,
            password,
            allowLocalDrill,
            sslRootCertPath: validatedCert?.path,
            sourceEnv,
          }),
          timeout: timeoutMs,
          maxBuffer: EXTERNAL_TOOL_MAX_BUFFER,
          stdio: "pipe",
        },
      );
    } catch (err) {
      throw new Error(sanitizeExecError("pg_dump", err), { cause: err });
    }
    const plainBytes = fs.readFileSync(dumpPath);
    const encBytes = encryptBackupBuffer(plainBytes, passphrase);
    fs.writeFileSync(outputEncPath, encBytes, { flag: "wx", mode: 0o600 });
    return {
      ok: true,
      database: target.database,
      plainDumpBytes: plainBytes.length,
      encryptedDumpBytes: encBytes.length,
    };
  } finally {
    if (client) {
      await client.end().catch(() => {});
    }
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}

/**
 * Guarded full-ACL encrypted logical restore.
 * STRICTLY REFUSES to restore into any database that already contains schema `app`.
 * Ephemeral temp directory and plaintext dump are removed in `finally` even on failure.
 */
export async function executeEncryptedRestore({
  databaseUrl,
  inputEncPath,
  passphrase,
  sslRootCertPath,
  allowLocalDrill = false,
  confirmProduction = false,
  timeoutMs = EXTERNAL_TOOL_TIMEOUT_MS,
  sourceEnv = process.env,
  clientFactory = (cfg) => new pg.Client(cfg),
  execFileSyncFn = execFileSync,
}) {
  if (!allowLocalDrill && !confirmProduction) {
    throw new Error("Refusing restore: pass --confirm-production-restore explicitly.");
  }
  if (!inputEncPath || !fs.existsSync(inputEncPath)) {
    throw new Error("Encrypted backup input file does not exist.");
  }
  const { target, password, ssl } = validateBackupTargetUrl(databaseUrl, allowLocalDrill);
  if (typeof passphrase !== "string" || passphrase.length < 16) {
    throw new Error("BACKUP_PASSPHRASE must be at least 16 characters.");
  }
  const validatedCert = resolveValidatedSslRootCert({
    sslRootCertPath,
    allowLocalDrill,
    sourceEnv,
  });

  let tmpDir = null;
  let client = null;
  try {
    client = clientFactory(
      buildExplicitPgClientConfig({
        target,
        password,
        ssl,
        allowLocalDrill,
        caPem: validatedCert?.caPem,
      }),
    );
    await client.connect();
    await verifyRestoreIdentityAndCleanTarget(client, target);
    await client.end().catch(() => {});
    client = null;

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sr-prod-rst-"));
    const dumpPath = path.join(tmpDir, "restore.dump");
    const decrypted = decryptBackupBuffer(fs.readFileSync(inputEncPath), passphrase);
    fs.writeFileSync(dumpPath, decrypted, { flag: "wx", mode: 0o600 });
    try {
      execFileSyncFn(
        findPgBin("pg_restore"),
        [
          "--exit-on-error",
          "--single-transaction",
          "-h",
          target.host,
          "-p",
          String(target.port),
          "-U",
          target.username,
          "-d",
          target.database,
          dumpPath,
        ],
        {
          env: buildSanitizedPgSubprocessEnv({
            target,
            password,
            allowLocalDrill,
            sslRootCertPath: validatedCert?.path,
            sourceEnv,
          }),
          timeout: timeoutMs,
          maxBuffer: EXTERNAL_TOOL_MAX_BUFFER,
          stdio: "pipe",
        },
      );
    } catch (err) {
      throw new Error(sanitizeExecError("pg_restore", err), { cause: err });
    }
    return { ok: true, database: target.database, restoredDumpBytes: decrypted.length };
  } finally {
    if (client) {
      await client.end().catch(() => {});
    }
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}

function getArgValue(args, prefix) {
  const hit = args.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

async function runCli() {
  const args = process.argv.slice(2);
  const cmd = args[0];
  const allowLocalDrill = args.includes("--allow-local-drill");
  const databaseUrl = process.env.DATABASE_BACKUP_URL;
  const passphrase = process.env.BACKUP_PASSPHRASE;
  const sslRootCertPath = getArgValue(args, "--ssl-root-cert=");

  if (cmd === "backup") {
    const outPath = getArgValue(args, "--out=");
    const res = await executeEncryptedBackup({
      databaseUrl,
      outputEncPath: outPath,
      passphrase,
      sslRootCertPath,
      allowLocalDrill,
      confirmProduction: args.includes("--confirm-production-backup"),
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  if (cmd === "restore") {
    const inPath = getArgValue(args, "--in=");
    const res = await executeEncryptedRestore({
      databaseUrl,
      inputEncPath: inPath,
      passphrase,
      sslRootCertPath,
      allowLocalDrill,
      confirmProduction: args.includes("--confirm-production-restore"),
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  throw new Error(
    "Usage: node scripts/db-prod-backup.mjs <backup --out=FILE --confirm-production-backup | restore --in=FILE --confirm-production-restore>",
  );
}

const isMain =
  typeof process.argv[1] === "string" && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  runCli().catch((err) => {
    console.error(`[db-prod-backup] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
