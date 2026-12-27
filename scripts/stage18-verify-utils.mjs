import { spawn } from "node:child_process";
import net from "node:net";
import { performance } from "node:perf_hooks";
import {
  isLoopbackHost,
  parseEffectiveConnectionTarget,
  verifyConnectedDatabaseIdentity,
} from "@saved-resources/database";
import { readScopedEnvFile } from "@saved-resources/shared/env";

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

const DEV_DB_ENV_KEYS = [
  "DATABASE_URL",
  "DATABASE_MIGRATION_URL",
  "DATABASE_WORKER_URL",
  "DATABASE_OWNER_URL",
  "ADMIN_DATABASE_URL",
];

/**
 * Collects all disallowed development/production database environment entries
 * from scoped local env files (`.env`, `.env.migrate`, `.env.worker`, `.env.local`)
 * and explicit `currentEnv` overrides.
 */
export function loadDisallowedDevEnv(repoRoot, currentEnv = process.env) {
  const fromFiles = {
    ...readScopedEnvFile(".env", { rootDir: repoRoot }),
    ...readScopedEnvFile(".env.migrate", { rootDir: repoRoot }),
    ...readScopedEnvFile(".env.worker", { rootDir: repoRoot }),
    ...readScopedEnvFile(".env.local", { rootDir: repoRoot }),
  };
  const disallowed = {};
  for (const key of DEV_DB_ENV_KEYS) {
    const val = currentEnv[key]?.trim() || fromFiles[key]?.trim();
    if (val) disallowed[key] = val;
  }
  return disallowed;
}

/**
 * Enforces that a verification script connects strictly to an isolated loopback
 * test database (port `55432`, or explicit disposable CI override) and never in
 * `NODE_ENV=production`.
 */
export function assertIsolatedTestTarget(url, env = process.env, label = "DATABASE_TEST_URL") {
  if (env.NODE_ENV === "production") {
    throw new Error(`Refusing to run verification script for ${label} when NODE_ENV=production.`);
  }
  const target = parseEffectiveConnectionTarget(url);
  if (target.ambiguousParams.length > 0) {
    throw new Error(
      `Refusing to run verification script: ${label} contains disallowed query parameters (${target.ambiguousParams.join(", ")}).`,
    );
  }
  if (!isLoopbackHost(target.host)) {
    throw new Error(
      `Refusing to run verification script: ${label} must target a loopback host (got "${target.host}").`,
    );
  }
  if (!/(?:^|[_-])test$/i.test(target.database) || target.database === "saved_resources_dev") {
    throw new Error(
      `Refusing to run verification script: ${label} database "${target.database}" is not an isolated *_test database.`,
    );
  }
  const allowCi = env.CI === "true" && env.ALLOW_CI_DB_BOOTSTRAP === "true";
  if (target.port !== 55432 && !allowCi) {
    throw new Error(
      `Refusing to run verification script: ${label} must use isolated local port 55432 (got ${target.port}). Set CI=true and ALLOW_CI_DB_BOOTSTRAP=true only for disposable CI PostgreSQL.`,
    );
  }
  return target;
}

/**
 * Constructs a strictly allowlisted child-process environment so inherited
 * production credentials, email keys, AI keys, or database URLs never leak into
 * spawned API, preview, or worker processes.
 */
export function buildSanitizedChildEnv(sourceEnv = process.env, overrides = {}) {
  const clean = {};
  for (const key of SAFE_OS_ENV_KEYS) {
    const val = sourceEnv[key];
    if (typeof val === "string" && val.length > 0) {
      clean[key] = val;
    }
  }
  for (const [key, val] of Object.entries(overrides)) {
    if (val === undefined) {
      delete clean[key];
    } else {
      clean[key] = String(val);
    }
  }
  return clean;
}

/**
 * Reserves and immediately releases an ephemeral free loopback TCP port so
 * verification scripts never accidentally attach to an unrelated running server.
 */
export function getFreePort(host = "127.0.0.1") {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, host, () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("Could not determine free TCP port.")));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

/**
 * Fails closed if `port` is already bound on `host`.
 */
export function assertPortAvailable(port, host = "127.0.0.1") {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once("error", (err) => {
      reject(
        new Error(
          `Refusing to attach to port ${host}:${port} (${err?.code ?? "in use"}). Stop the existing process or use a free port.`,
        ),
      );
    });
    srv.listen(port, host, () => {
      srv.close((err) => (err ? reject(err) : resolve()));
    });
  });
}

/**
 * Checks out a client from `pool`, verifies the actual checked-out client's
 * PostgreSQL identity/role privileges before running `fn(client)`, and always
 * releases the client in `finally`.
 */
export async function withVerifiedClient(
  pool,
  expectedIdentity,
  fn,
  { verifyFn = verifyConnectedDatabaseIdentity } = {},
) {
  const client = await pool.connect();
  try {
    await verifyFn(client, expectedIdentity);
    return await fn(client);
  } finally {
    client.release();
  }
}

/**
 * Polls an HTTP readiness URL with a bounded timeout and fails immediately if
 * the spawned child process exits or errors before becoming ready.
 */
export async function waitForHttp(
  url,
  { proc, spawnErrorRef, timeoutMs = 20_000, label = url, fetchFn = fetch } = {},
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (spawnErrorRef?.error) {
      throw new Error(`Process for ${label} failed to spawn: ${spawnErrorRef.error.message}`);
    }
    if (proc && (proc.exitCode !== null || proc.signalCode !== null)) {
      throw new Error(
        `Process for ${label} exited prematurely (code=${proc.exitCode}, signal=${proc.signalCode}).`,
      );
    }
    try {
      const res = await fetchFn(url, { signal: AbortSignal.timeout(2_500) });
      if (res.ok) return;
    } catch {
      // Retry until ready or deadline.
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${label} after ${timeoutMs}ms.`);
}

/**
 * Terminates a child process tree with bounded grace and throws if the child
 * refuses to terminate (never silently reporting incomplete cleanup as success).
 */
export function stopChild(proc, { timeoutMs = 4_000, label = "child process" } = {}) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null || proc.pid === undefined) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const finishOk = () => {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      clearTimeout(killTimer);
      resolve();
    };
    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      clearTimeout(killTimer);
      reject(err);
    };

    const deadlineTimer = setTimeout(() => {
      finishErr(
        new Error(`Cleanup failed: ${label} (pid=${proc.pid}) did not exit within ${timeoutMs}ms.`),
      );
    }, timeoutMs);
    deadlineTimer.unref?.();

    let killTimer;
    proc.once("exit", finishOk);
    proc.once("close", finishOk);

    if (process.platform === "win32") {
      const killer = spawn("taskkill", ["/pid", String(proc.pid), "/t", "/f"], { stdio: "ignore" });
      killer.once("error", (err) => {
        if (proc.exitCode !== null || proc.signalCode !== null) finishOk();
        else finishErr(new Error(`Cleanup failed killing ${label}: ${err.message}`));
      });
      killer.once("exit", () => {
        // Wait for `proc` exit event (bounded by deadlineTimer).
        if (proc.exitCode !== null || proc.signalCode !== null) finishOk();
      });
    } else {
      try {
        proc.kill("SIGTERM");
      } catch (err) {
        if (proc.exitCode !== null || proc.signalCode !== null) finishOk();
        else finishErr(new Error(`Cleanup failed signalling ${label}: ${err.message}`));
        return;
      }
      killTimer = setTimeout(
        () => {
          if (proc.exitCode === null && proc.signalCode === null) {
            try {
              proc.kill("SIGKILL");
            } catch {
              // Handled by deadlineTimer if still alive.
            }
          }
        },
        Math.min(2_500, Math.floor(timeoutMs * 0.6)),
      );
      killTimer.unref?.();
    }
  });
}

/**
 * Spawns a bounded worker process and registers `error` and `exit` handlers
 * immediately — BEFORE callers await any concurrent API requests.
 * Rejects on spawn failure, timeout, signal kill, or non-zero exit code.
 */
export function startBoundedWorkerProcess({
  spawnFn = spawn,
  command,
  args,
  cwd,
  env,
  timeoutMs = 30_000,
  sampleRssFn = null,
  rssIntervalMs = 150,
  stopChildFn = stopChild,
}) {
  const startedAt = performance.now();
  const proc = spawnFn(command, args, { cwd, env, stdio: ["ignore", "ignore", "pipe"] });
  let stderrTail = "";
  proc.stderr?.on("data", (d) => {
    stderrTail = (stderrTail + d.toString()).slice(-2000);
  });

  let peakRssMb = null;
  let rssTimer = null;
  let rssInFlight = null;
  let stopped = false;

  const stopRssPolling = async () => {
    if (rssTimer !== null) {
      clearInterval(rssTimer);
      rssTimer = null;
    }
    if (rssInFlight) {
      await rssInFlight.catch(() => {});
      rssInFlight = null;
    }
  };

  if (sampleRssFn && proc.pid !== undefined) {
    const tick = () => {
      if (stopped || rssInFlight || proc.exitCode !== null || proc.signalCode !== null) return;
      rssInFlight = Promise.resolve()
        .then(() => sampleRssFn(proc.pid))
        .then((mb) => {
          if (typeof mb === "number" && Number.isFinite(mb)) {
            peakRssMb = peakRssMb === null ? mb : Math.max(peakRssMb, mb);
          }
        })
        .catch(() => {})
        .finally(() => {
          rssInFlight = null;
        });
    };
    rssTimer = setInterval(tick, rssIntervalMs);
    rssTimer.unref?.();
    tick();
  }

  let deadlineTimer = null;
  let timedOut = false;
  const donePromise = new Promise((resolve, reject) => {
    let settled = false;

    const finalize = async (fn) => {
      if (settled) return;
      settled = true;
      stopped = true;
      if (deadlineTimer !== null) {
        clearTimeout(deadlineTimer);
        deadlineTimer = null;
      }
      await stopRssPolling();
      fn();
    };

    proc.once("error", (err) => {
      if (timedOut) return;
      void finalize(() => reject(new Error(`Worker process failed to spawn: ${err.message}`)));
    });

    proc.once("exit", (code, signal) => {
      if (timedOut) return;
      const durationMs = Number((performance.now() - startedAt).toFixed(2));
      if (signal) {
        void finalize(() =>
          reject(
            new Error(
              `Worker process terminated by signal ${signal} after ${durationMs}ms.${stderrTail ? ` stderr: ${stderrTail}` : ""}`,
            ),
          ),
        );
        return;
      }
      if (code !== 0) {
        void finalize(() =>
          reject(
            new Error(
              `Worker process exited with non-zero code ${code} after ${durationMs}ms.${stderrTail ? ` stderr: ${stderrTail}` : ""}`,
            ),
          ),
        );
        return;
      }
      void finalize(() =>
        resolve({
          exitCode: code,
          signal: null,
          durationMs,
          sampledPeakRssMb: peakRssMb,
        }),
      );
    });

    deadlineTimer = setTimeout(() => {
      // Record authoritative timeout outcome synchronously BEFORE awaiting termination
      // so a subsequent exit(0) emitted during cleanup cannot override the timeout error.
      timedOut = true;
      stopped = true;
      deadlineTimer = null;
      void (async () => {
        let stopErr = null;
        try {
          await stopChildFn(proc, { label: "worker batch process" });
        } catch (err) {
          stopErr = err;
        }
        await finalize(() => {
          const baseMsg = `Worker process timed out after ${timeoutMs}ms.`;
          reject(new Error(stopErr ? `${baseMsg} Cleanup error: ${stopErr.message}` : baseMsg));
        });
      })();
    }, timeoutMs);
    deadlineTimer.unref?.();
  });

  // Prevent unhandledRejection when callers run concurrent API work before awaiting donePromise.
  donePromise.catch(() => {});

  const stop = async () => {
    stopped = true;
    if (deadlineTimer !== null) {
      clearTimeout(deadlineTimer);
      deadlineTimer = null;
    }
    await stopRssPolling();
    await stopChildFn(proc, { label: "worker batch process" });
  };

  return { proc, donePromise, stop };
}

/**
 * Runs `bodyFn`, then executes EVERY cleanup step even if earlier steps fail.
 * Preserves `primaryErr` as `cause` when both body and cleanup fail, and throws
 * when body succeeded but any required cleanup step failed.
 */
export async function runWithCleanup(bodyFn, cleanupSteps) {
  let primaryErr = null;
  let hasPrimaryErr = false;
  let result;

  try {
    result = await bodyFn();
  } catch (err) {
    primaryErr = err;
    hasPrimaryErr = true;
  }

  const cleanupFailures = [];
  for (const step of cleanupSteps) {
    try {
      await step.fn();
    } catch (err) {
      cleanupFailures.push({
        name: step.name,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (hasPrimaryErr && cleanupFailures.length > 0) {
    const summary = cleanupFailures.map((f) => `${f.name}: ${f.message}`).join("; ");
    const baseMsg = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
    const combined = new Error(`${baseMsg} (cleanup also failed: ${summary})`, {
      cause: primaryErr,
    });
    combined.cleanupErrors = cleanupFailures;
    throw combined;
  }
  if (hasPrimaryErr) {
    throw primaryErr;
  }
  if (cleanupFailures.length > 0) {
    const summary = cleanupFailures.map((f) => `${f.name}: ${f.message}`).join("; ");
    const err = new Error(`Required cleanup failed: ${summary}`);
    err.cleanupErrors = cleanupFailures;
    throw err;
  }
  return result;
}

/**
 * Validates that an HTTP response returned the exact expected status code.
 */
export function assertHttpStatus(status, expectedStatus, label) {
  if (status !== expectedStatus) {
    throw new Error(
      `Unexpected HTTP status for ${label}: expected ${expectedStatus}, got ${status}.`,
    );
  }
}

/**
 * Executes paired A/B benchmark iterations in strict alternating order
 * (`A1, B1, A2, B2, ...`) to eliminate cache-warmth and CPU-drift bias.
 */
export async function runInterleavedAb(runA, runB, runs = 5) {
  const resultsA = [];
  const resultsB = [];
  const order = [];
  for (let i = 0; i < runs; i += 1) {
    order.push("A");
    resultsA.push(await runA(i));
    order.push("B");
    resultsB.push(await runB(i));
  }
  return { order, resultsA, resultsB };
}
