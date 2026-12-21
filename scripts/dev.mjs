import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * @typedef {{ name: string; args: string[]; longLived: boolean }} DevService
 * @typedef {{ command: string; args: string[] }} SpawnSpec
 */

/** @type {DevService[]} */
export const DEFAULT_SERVICES = [
  { name: "api", args: ["run", "dev", "--workspace=@saved-resources/api"], longLived: true },
  { name: "web", args: ["run", "dev", "--workspace=@saved-resources/web"], longLived: true },
  { name: "worker", args: ["run", "dev", "--workspace=@saved-resources/worker"], longLived: false },
];

/**
 * Resolves a cross-platform npm invocation without enabling `shell: true`
 * alongside an argument array (avoids Node.js DEP0190 warnings).
 *
 * @param {string[]} npmArgs
 * @param {NodeJS.Platform} [platform]
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {SpawnSpec}
 */
export function resolveNpmInvocation(npmArgs, platform = process.platform, env = process.env) {
  if (platform === "win32") {
    return {
      command: env.ComSpec || "cmd.exe",
      args: ["/d", "/s", "/c", "npm.cmd", ...npmArgs],
    };
  }
  return {
    command: "npm",
    args: npmArgs,
  };
}

/**
 * Walks upward from `startDir` to locate the workspace root `.env` file
 * and loads it via Node's native `process.loadEnvFile` without overwriting
 * explicit process environment variables.
 *
 * @param {string} [startDir]
 */
function loadOptionalRootEnv(startDir = process.cwd()) {
  let current = path.resolve(startDir);
  while (true) {
    const pkgPath = path.join(current, "package.json");
    if (fs.existsSync(pkgPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
        if (Array.isArray(parsed.workspaces)) {
          const envPath = path.join(current, ".env");
          if (fs.existsSync(envPath)) {
            process.loadEnvFile(envPath);
          }
          return current;
        }
      } catch {
        // Continue searching upward.
      }
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return path.resolve(startDir);
    }
    current = parent;
  }
}

/**
 * Validates `API_HOST` / `API_PORT` before starting dev services so the API
 * and Vite proxy cannot silently diverge or start with conflicting config.
 *
 * @param {NodeJS.ProcessEnv} env
 */
export function validateDevApiConfig(env = process.env) {
  const host = (env.API_HOST ?? "").trim() || "127.0.0.1";
  const rawPort = (env.API_PORT ?? "").trim() || "3001";
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Invalid API_PORT: expected an integer between 1 and 65535.");
  }
  return { host, port };
}

/**
 * Builds `@saved-resources/shared` and `@saved-resources/database` once
 * synchronously before launching services so fresh checkouts work reliably
 * without concurrent writes to `dist/`.
 */
export function ensureSharedBuilt(platform = process.platform, env = process.env) {
  for (const workspace of ["@saved-resources/shared", "@saved-resources/database"]) {
    const spec = resolveNpmInvocation(["run", "build", `--workspace=${workspace}`], platform, env);
    const result = spawnSync(spec.command, spec.args, {
      stdio: "inherit",
      shell: false,
      env,
    });

    if (result.error) {
      throw result.error;
    }
    if (result.status !== 0) {
      throw new Error(
        `Failed to build ${workspace} (exit=${result.status ?? "null"}, signal=${result.signal ?? "none"}).`,
      );
    }
  }
}

/**
 * Sends a signal to an isolated POSIX process group (`-pid`), falling back to
 * `child.kill(sig)` only if the PID is missing.
 * Ignores `ESRCH` (already exited) and surfaces any other error.
 *
 * @param {import("node:child_process").ChildProcess} child
 * @param {NodeJS.Signals} signal
 * @param {(pid: number, signal?: NodeJS.Signals | number) => void} killFn
 */
function signalPosixGroup(child, signal, killFn = process.kill) {
  if (typeof child.pid !== "number") {
    return;
  }
  try {
    killFn(-child.pid, signal);
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
    if (code === "ESRCH") {
      return;
    }
    throw error;
  }
}

/**
 * Checks whether a POSIX process group still has any live members.
 *
 * @param {number} pid
 * @param {(pid: number, signal?: NodeJS.Signals | number) => void} killFn
 */
function isPosixGroupAlive(pid, killFn = process.kill) {
  try {
    killFn(-pid, 0);
    return true;
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
    return code === "EPERM";
  }
}

/**
 * Terminates a child process tree:
 * - On Windows: uses `taskkill /pid <pid> /t /f` (forced process-tree termination;
 *   Windows does not offer reliable cross-process graceful SIGTERM for npm trees).
 * - On POSIX: signals the isolated child process group (`-pid`) with `SIGTERM`,
 *   waits up to `graceMs`, then escalates to `SIGKILL` as a bounded fallback.
 *
 * Rejects if termination fails so cleanup errors are never silently masked.
 *
 * @param {import("node:child_process").ChildProcess} child
 * @param {object} [options]
 * @param {NodeJS.Platform} [options.platform]
 * @param {number} [options.graceMs]
 * @param {number} [options.forceMs]
 * @param {(pid: number, signal?: NodeJS.Signals | number) => void} [options.killFn]
 * @returns {Promise<void>}
 */
export function terminateChild(
  child,
  { platform = process.platform, graceMs = 3000, forceMs = 1000, killFn = process.kill } = {},
) {
  if (typeof child.pid !== "number") {
    return Promise.resolve();
  }
  const pid = child.pid;

  if (platform === "win32") {
    if (child.exitCode !== null || child.signalCode !== null) {
      return Promise.resolve();
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      let forceTimer = null;

      const finish = (err) => {
        if (settled) {
          return;
        }
        settled = true;
        if (forceTimer) {
          clearTimeout(forceTimer);
          forceTimer = null;
        }
        child.off("exit", onChildExit);
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      };

      const onChildExit = () => finish();
      child.once("exit", onChildExit);

      const stderrChunks = [];
      const killer = spawn("taskkill", ["/pid", String(pid), "/t", "/f"], {
        stdio: ["ignore", "ignore", "pipe"],
        shell: false,
      });

      killer.stderr?.on("data", (chunk) => {
        stderrChunks.push(chunk.toString("utf8"));
      });

      killer.once("error", (error) => finish(error));
      killer.once("exit", (code) => {
        if (code === 0) {
          forceTimer = setTimeout(() => finish(), forceMs);
          forceTimer.unref();
          return;
        }
        const stderrText = stderrChunks.join("").trim();
        const alreadyGone =
          child.exitCode !== null ||
          child.signalCode !== null ||
          /not found|no running instance/i.test(stderrText);
        if (alreadyGone) {
          finish();
        } else {
          finish(new Error(`taskkill failed for pid ${pid} (exit=${code ?? "null"}).`));
        }
      });
    });
  }

  // POSIX: send SIGTERM to the isolated process group leader (-pid).
  return new Promise((resolve, reject) => {
    let settled = false;
    let graceTimer = null;
    let forceTimer = null;

    const finish = (err) => {
      if (settled) {
        return;
      }
      settled = true;
      if (graceTimer) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
      if (forceTimer) {
        clearTimeout(forceTimer);
        forceTimer = null;
      }
      child.off("exit", onChildExit);
      if (err) {
        reject(err);
      } else {
        resolve();
      }
    };

    const onChildExit = () => {
      // Even after the group leader exits, nested children may still be alive.
      if (!isPosixGroupAlive(pid, killFn)) {
        finish();
      }
    };

    child.once("exit", onChildExit);

    try {
      signalPosixGroup(child, "SIGTERM", killFn);
    } catch (error) {
      finish(error);
      return;
    }

    if (!isPosixGroupAlive(pid, killFn)) {
      finish();
      return;
    }

    graceTimer = setTimeout(() => {
      if (!isPosixGroupAlive(pid, killFn)) {
        finish();
        return;
      }
      try {
        signalPosixGroup(child, "SIGKILL", killFn);
      } catch (error) {
        finish(error);
        return;
      }
      forceTimer = setTimeout(() => {
        if (isPosixGroupAlive(pid, killFn)) {
          finish(new Error(`Process group -${pid} remained alive after SIGKILL.`));
        } else {
          finish();
        }
      }, forceMs);
    }, graceMs);
  });
}

/**
 * Starts all configured development services and coordinates shutdown
 * and failure propagation.
 *
 * @param {object} [options]
 * @param {DevService[]} [options.services]
 * @param {typeof spawn} [options.spawnFn]
 * @param {(child: import("node:child_process").ChildProcess) => Promise<void>} [options.terminateFn]
 * @param {NodeJS.Platform} [options.platform]
 * @param {(line: string) => void} [options.errorLog]
 * @param {NodeJS.Process} [options.proc]
 */
export function startDevLauncher({
  services = DEFAULT_SERVICES,
  spawnFn = spawn,
  terminateFn = (child) => terminateChild(child, { platform }),
  platform = process.platform,
  errorLog = (line) => console.error(line),
  proc = process,
} = {}) {
  /** @type {Array<{ name: string; child: import("node:child_process").ChildProcess }>} */
  const tracked = [];
  let shuttingDown = false;
  /** @type {Promise<number> | null} */
  let shutdownPromise = null;

  const onSigInt = () => {
    void shutdown(0);
  };
  const onSigTerm = () => {
    void shutdown(0);
  };

  function cleanupListeners() {
    proc.off("SIGINT", onSigInt);
    proc.off("SIGTERM", onSigTerm);
  }

  /** @param {number} exitCode */
  function shutdown(exitCode = 0) {
    if (shutdownPromise) {
      return shutdownPromise;
    }
    shuttingDown = true;
    cleanupListeners();

    shutdownPromise = Promise.allSettled(
      tracked.map(({ name, child }) =>
        Promise.resolve()
          .then(() => terminateFn(child))
          .catch((error) => {
            const message = error instanceof Error ? error.message : String(error);
            errorLog(`[dev:${name}] cleanup failed: ${message}`);
            throw error;
          }),
      ),
    ).then((results) => {
      const hasCleanupFailure = results.some((result) => result.status === "rejected");
      const finalCode = hasCleanupFailure ? (exitCode !== 0 ? exitCode : 1) : exitCode;
      proc.exitCode = finalCode;
      return finalCode;
    });
    return shutdownPromise;
  }

  proc.on("SIGINT", onSigInt);
  proc.on("SIGTERM", onSigTerm);

  for (const service of services) {
    const spec = resolveNpmInvocation(service.args, platform);
    const child = spawnFn(spec.command, spec.args, {
      stdio: "inherit",
      shell: false,
      // On POSIX, place each service in its own process group so termination
      // targets only this launcher's descendant tree.
      detached: platform !== "win32",
    });

    tracked.push({ name: service.name, child });

    child.once("error", (error) => {
      if (shuttingDown) {
        return;
      }
      errorLog(`[dev:${service.name}] failed to start: ${error.message}`);
      void shutdown(1);
    });

    child.once("exit", (code, signal) => {
      if (shuttingDown) {
        return;
      }

      if (service.longLived) {
        errorLog(
          `[dev:${service.name}] exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "none"})`,
        );
        void shutdown(code && code !== 0 ? code : 1);
      } else if (code !== 0) {
        errorLog(
          `[dev:${service.name}] smoke run failed (code=${code ?? "null"}, signal=${signal ?? "none"})`,
        );
        void shutdown(code && code !== 0 ? code : 1);
      }
    });
  }

  return {
    tracked,
    shutdown,
    isShuttingDown: () => shuttingDown,
  };
}

const isMain =
  typeof process.argv[1] === "string" && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  try {
    loadOptionalRootEnv();
    validateDevApiConfig(process.env);
    ensureSharedBuilt();
    startDevLauncher();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[dev] startup failed: ${message}`);
    process.exit(1);
  }
}
