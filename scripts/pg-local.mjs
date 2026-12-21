import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { findWorkspaceRoot } from "../packages/shared/dist/env.js";

const LOCAL_HOST = "127.0.0.1";
const SUPERUSER_NAME = "postgres";
export const PROJECT_PG_CONF_MARKER = "# Saved Resources isolated local dev cluster settings";

/**
 * Classifies `pg_ctl status` subprocess outcome strictly (fail-closed):
 * - exit 0: `"running"`
 * - exit 3: `"stopped"`
 * - exit 4: `"invalid_dir"`
 * - any other exit code, signal, or subprocess error: `"unknown"`
 *
 * @param {{ status?: number | null; signal?: NodeJS.Signals | null; error?: Error | null }} result
 * @returns {"running" | "stopped" | "invalid_dir" | "unknown"}
 */
export function classifyPgCtlStatus(result) {
  if (!result || result.error || result.signal) {
    return "unknown";
  }
  if (result.status === 0) {
    return "running";
  }
  if (result.status === 3) {
    return "stopped";
  }
  if (result.status === 4) {
    return "invalid_dir";
  }
  return "unknown";
}

/**
 * Validates `LOCAL_PG_PORT` strictly (integer 1-65535, never system port 5432).
 *
 * @param {string | undefined} rawPort
 * @returns {number}
 */
export function validateLocalPgPort(rawPort) {
  const trimmed = (rawPort ?? "").trim() || "55432";
  const port = Number(trimmed);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Invalid LOCAL_PG_PORT: expected an integer between 1 and 65535.");
  }
  if (port === 5432) {
    throw new Error(
      "Refusing LOCAL_PG_PORT=5432: reserved for system PostgreSQL services. Use an isolated port such as 55432.",
    );
  }
  return port;
}

/**
 * Validates that `dataDir` is strictly the expected `<localDir>/pgdata`
 * directory and is NOT a symbolic link or junction escaping `localDir` / `rootDir`.
 *
 * @param {{ rootDir: string; localDir: string; dataDir: string }} paths
 * @returns {string}
 */
export function validateResetTarget({ rootDir, localDir, dataDir }) {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedLocal = path.resolve(localDir);
  const resolvedData = path.resolve(dataDir);

  const expectedData = path.join(resolvedLocal, "pgdata");
  if (resolvedData !== expectedData) {
    throw new Error(
      `Refusing reset: unexpected data directory "${resolvedData}" (expected "${expectedData}").`,
    );
  }

  if (!fs.existsSync(resolvedRoot)) {
    throw new Error(`Refusing reset: workspace root does not exist: "${resolvedRoot}".`);
  }
  const realRoot = fs.realpathSync(resolvedRoot);

  if (fs.existsSync(resolvedLocal)) {
    const localStat = fs.lstatSync(resolvedLocal);
    if (localStat.isSymbolicLink()) {
      throw new Error(
        `Refusing reset: "${resolvedLocal}" must not be a symbolic link or junction.`,
      );
    }
    const realLocal = fs.realpathSync(resolvedLocal);
    if (!realLocal.startsWith(`${realRoot}${path.sep}`)) {
      throw new Error(
        `Refusing reset: "${realLocal}" resolves outside workspace root "${realRoot}".`,
      );
    }

    if (fs.existsSync(resolvedData)) {
      const dataStat = fs.lstatSync(resolvedData);
      if (dataStat.isSymbolicLink()) {
        throw new Error(
          `Refusing reset: "${resolvedData}" must not be a symbolic link or junction.`,
        );
      }
      const realData = fs.realpathSync(resolvedData);
      const expectedRealData = path.join(realLocal, "pgdata");
      if (realData !== expectedRealData || !realData.startsWith(`${realLocal}${path.sep}`)) {
        throw new Error(
          `Refusing reset: "${realData}" resolves outside expected cluster path "${expectedRealData}".`,
        );
      }
      return realData;
    }

    return path.join(realLocal, "pgdata");
  }

  return resolvedData;
}

/**
 * Verifies that an existing reset target is an initialised project-managed
 * PostgreSQL cluster (not an arbitrary directory merely named `pgdata`).
 *
 * @param {string} dataDir
 * @param {{ expectedPort: number }} options
 */
export function verifyClusterOwnership(dataDir, { expectedPort }) {
  const versionPath = path.join(dataDir, "PG_VERSION");
  const confPath = path.join(dataDir, "postgresql.conf");

  if (!fs.existsSync(versionPath) || !fs.lstatSync(versionPath).isFile()) {
    throw new Error(
      `Refusing reset: "${dataDir}" is missing PG_VERSION and does not look like a valid PostgreSQL cluster.`,
    );
  }
  const versionText = fs.readFileSync(versionPath, "utf8").trim();
  if (!/^\d+(?:\.\d+)?$/.test(versionText)) {
    throw new Error(`Refusing reset: "${dataDir}" has an invalid PG_VERSION file.`);
  }

  if (!fs.existsSync(confPath) || !fs.lstatSync(confPath).isFile()) {
    throw new Error(
      `Refusing reset: "${dataDir}" is missing postgresql.conf and cannot be verified as project-managed.`,
    );
  }

  const confText = fs.readFileSync(confPath, "utf8");
  if (!confText.includes(PROJECT_PG_CONF_MARKER)) {
    throw new Error(
      `Refusing reset: "${dataDir}" is missing the Saved Resources cluster marker and will not be deleted.`,
    );
  }
  if (!confText.includes(`listen_addresses = '${LOCAL_HOST}'`)) {
    throw new Error(
      `Refusing reset: "${dataDir}" does not match expected loopback listen_addresses '${LOCAL_HOST}'.`,
    );
  }
  if (!new RegExp(`^port\\s*=\\s*${expectedPort}\\s*$`, "m").test(confText)) {
    throw new Error(
      `Refusing reset: "${dataDir}" does not match expected isolated port ${expectedPort}.`,
    );
  }
}

/**
 * Executes a fail-closed guarded destructive reset of the isolated local
 * PostgreSQL cluster directory. Exported for safe unit testing against
 * disposable temp directories.
 *
 * @param {object} params
 * @param {string} params.rootDir
 * @param {string} params.localDir
 * @param {string} params.dataDir
 * @param {boolean} params.confirmed
 * @param {number} [params.expectedPort]
 * @param {() => "running" | "stopped" | "invalid_dir" | "unknown"} params.getStatusFn
 * @param {() => void} params.stopFn
 * @param {(line: string) => void} [params.log]
 */
export function performGuardedReset({
  rootDir,
  localDir,
  dataDir,
  confirmed,
  expectedPort = 55432,
  getStatusFn,
  stopFn,
  log = (line) => console.log(line),
}) {
  const safeTarget = validateResetTarget({ rootDir, localDir, dataDir });

  if (!confirmed) {
    throw new Error(
      `Refusing destructive reset without explicit --confirm flag. This action permanently deletes the isolated local PostgreSQL cluster at "${safeTarget}" (including saved_resources_dev and saved_resources_test). Re-run with: npm run db:local:reset -- --confirm`,
    );
  }

  if (!fs.existsSync(safeTarget)) {
    log(`[pg-local] No isolated cluster data found at "${safeTarget}".`);
    return;
  }

  verifyClusterOwnership(safeTarget, { expectedPort });

  const initialStatus = getStatusFn();
  if (initialStatus === "invalid_dir" || initialStatus === "unknown") {
    throw new Error(
      `Refusing reset: PostgreSQL cluster status is "${initialStatus}" and cannot be verified as safely stopped.`,
    );
  }

  if (initialStatus === "running") {
    stopFn();
    const postStopStatus = getStatusFn();
    if (postStopStatus !== "stopped") {
      throw new Error(
        `Refusing to delete "${safeTarget}": expected cluster status "stopped" after shutdown, got "${postStopStatus}".`,
      );
    }
  }

  // Re-validate path canonicalisation and cluster identity immediately before removal.
  const finalTarget = validateResetTarget({ rootDir, localDir, dataDir });
  verifyClusterOwnership(finalTarget, { expectedPort });
  fs.rmSync(finalTarget, { recursive: true, force: true });
  log(`[pg-local] Isolated local cluster removed at "${finalTarget}".`);
}

function findPgBinDir() {
  if (process.env.PG_BIN_DIR && fs.existsSync(path.join(process.env.PG_BIN_DIR, "initdb.exe"))) {
    return process.env.PG_BIN_DIR;
  }
  if (process.env.PG_BIN_DIR && fs.existsSync(path.join(process.env.PG_BIN_DIR, "initdb"))) {
    return process.env.PG_BIN_DIR;
  }

  const isWin = process.platform === "win32";
  const exe = isWin ? ".exe" : "";
  const pathCheck = spawnSync(isWin ? "where.exe" : "which", [`initdb${exe}`], {
    encoding: "utf8",
  });
  if (pathCheck.status === 0) {
    const first = pathCheck.stdout.split(/\r?\n/)[0]?.trim();
    if (first) {
      return path.dirname(first);
    }
  }

  if (isWin) {
    const pgRoot = "C:\\Program Files\\PostgreSQL";
    if (fs.existsSync(pgRoot)) {
      const versions = fs
        .readdirSync(pgRoot)
        .filter((d) => /^\d+$/.test(d))
        .sort((a, b) => Number(b) - Number(a));
      for (const ver of versions) {
        const candidate = path.join(pgRoot, ver, "bin");
        if (fs.existsSync(path.join(candidate, "initdb.exe"))) {
          return candidate;
        }
      }
    }
  }

  throw new Error(
    "PostgreSQL binaries (initdb/pg_ctl/psql) not found. Install PostgreSQL 18 or set PG_BIN_DIR.",
  );
}

function runBin(binDir, name, args, options = {}) {
  const exe = process.platform === "win32" ? `${name}.exe` : name;
  const fullPath = path.join(binDir, exe);
  const result = spawnSync(fullPath, args, {
    encoding: "utf8",
    stdio: options.stdio ?? "inherit",
    ...options,
  });
  if (result.error) {
    throw result.error;
  }
  return result;
}

function main() {
  const localPort = validateLocalPgPort(process.env.LOCAL_PG_PORT);
  const repoRoot = findWorkspaceRoot();
  const localDir = path.join(repoRoot, ".local");
  const dataDir = path.join(localDir, "pgdata");
  const logFile = path.join(localDir, "postgres.log");
  const pwFile = path.join(localDir, "pg-admin-password");

  const ensureAdminPassword = () => {
    fs.mkdirSync(localDir, { recursive: true });
    if (process.env.ADMIN_DB_PASSWORD && process.env.ADMIN_DB_PASSWORD.length >= 12) {
      fs.writeFileSync(pwFile, process.env.ADMIN_DB_PASSWORD, { mode: 0o600 });
      return;
    }
    if (!fs.existsSync(pwFile)) {
      const generated = crypto.randomBytes(24).toString("base64url");
      fs.writeFileSync(pwFile, generated, { mode: 0o600 });
    }
  };

  const command = process.argv[2] ?? "status";
  const binDir = findPgBinDir();

  const getClusterStatus = () => {
    if (!fs.existsSync(path.join(dataDir, "PG_VERSION"))) {
      return fs.existsSync(dataDir) ? "invalid_dir" : "stopped";
    }
    const res = runBin(binDir, "pg_ctl", ["-D", dataDir, "status"], { stdio: "pipe" });
    return classifyPgCtlStatus(res);
  };

  const stopCluster = () => {
    const stopRes = runBin(binDir, "pg_ctl", ["-D", dataDir, "-m", "fast", "-w", "stop"]);
    if (stopRes.status !== 0) {
      throw new Error(`pg_ctl stop failed with exit code ${stopRes.status ?? "null"}.`);
    }
  };

  const initIfNeeded = () => {
    if (fs.existsSync(path.join(dataDir, "PG_VERSION"))) {
      return;
    }
    ensureAdminPassword();
    fs.mkdirSync(localDir, { recursive: true });
    console.log(
      `[pg-local] Initialising isolated cluster at ${dataDir} (${LOCAL_HOST}:${localPort})`,
    );

    const initRes = runBin(binDir, "initdb", [
      "-D",
      dataDir,
      "-U",
      SUPERUSER_NAME,
      "--pwfile",
      pwFile,
      "--auth=scram-sha-256",
      "--encoding=UTF8",
      "--locale=C",
    ]);
    if (initRes.status !== 0) {
      throw new Error(`initdb failed with exit code ${initRes.status ?? "null"}.`);
    }

    const confPath = path.join(dataDir, "postgresql.conf");
    const confSnippet = [
      "",
      PROJECT_PG_CONF_MARKER,
      `listen_addresses = '${LOCAL_HOST}'`,
      `port = ${localPort}`,
      "max_connections = 50",
      "shared_buffers = 64MB",
      "log_statement = 'none'",
      "log_connections = off",
      "password_encryption = scram-sha-256",
      "",
    ].join("\n");
    fs.appendFileSync(confPath, confSnippet, "utf8");
  };

  if (command === "start") {
    initIfNeeded();
    const status = getClusterStatus();
    if (status === "running") {
      console.log(`[pg-local] Cluster already running on ${LOCAL_HOST}:${localPort}.`);
      return;
    }
    if (status === "invalid_dir" || status === "unknown") {
      throw new Error(`Cannot start cluster: status is "${status}".`);
    }
    const startRes = runBin(binDir, "pg_ctl", [
      "-D",
      dataDir,
      "-l",
      logFile,
      "-o",
      `-p ${localPort} -h ${LOCAL_HOST}`,
      "-w",
      "start",
    ]);
    if (startRes.status !== 0) {
      throw new Error(`pg_ctl start failed with exit code ${startRes.status ?? "null"}.`);
    }
    console.log(`[pg-local] Started isolated PostgreSQL on ${LOCAL_HOST}:${localPort}.`);
  } else if (command === "stop") {
    const status = getClusterStatus();
    if (status === "stopped") {
      console.log("[pg-local] Cluster is not running.");
      return;
    }
    if (status !== "running") {
      throw new Error(`Cannot stop cluster safely: status is "${status}".`);
    }
    stopCluster();
    console.log("[pg-local] Stopped isolated PostgreSQL.");
  } else if (command === "status") {
    const status = getClusterStatus();
    console.log(
      JSON.stringify({
        dataDir,
        host: LOCAL_HOST,
        port: localPort,
        initialised: fs.existsSync(path.join(dataDir, "PG_VERSION")),
        status,
        running: status === "running",
        adminPasswordFileExists: fs.existsSync(pwFile),
      }),
    );
    process.exitCode = status === "running" ? 0 : status === "stopped" ? 1 : 2;
  } else if (command === "reset") {
    const confirmed = process.argv.includes("--confirm");
    performGuardedReset({
      rootDir: repoRoot,
      localDir,
      dataDir,
      confirmed,
      expectedPort: localPort,
      getStatusFn: getClusterStatus,
      stopFn: stopCluster,
    });
  } else {
    throw new Error(`Unknown command "${command}". Expected: start | stop | status | reset`);
  }
}

const isMain =
  typeof process.argv[1] === "string" && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  try {
    main();
  } catch (error) {
    console.error(`[pg-local] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
