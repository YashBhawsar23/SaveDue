import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  resolveNpmInvocation,
  startDevLauncher,
  terminateChild,
  validateDevApiConfig,
} from "./dev.mjs";

const tempDirs: string[] = [];

function createFakeChild(pid: number): ChildProcess {
  const emitter = new EventEmitter() as ChildProcess;
  Object.defineProperty(emitter, "pid", { value: pid, writable: false });
  Object.defineProperty(emitter, "exitCode", { value: null, writable: true });
  Object.defineProperty(emitter, "signalCode", { value: null, writable: true });
  return emitter;
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("resolveNpmInvocation & validateDevApiConfig", () => {
  it("uses cmd.exe without shell:true on Windows", () => {
    const spec = resolveNpmInvocation(["run", "dev:api"], "win32", {
      ComSpec: "C:\\Windows\\System32\\cmd.exe",
    });
    expect(spec).toEqual({
      command: "C:\\Windows\\System32\\cmd.exe",
      args: ["/d", "/s", "/c", "npm.cmd", "run", "dev:api"],
    });
  });

  it("uses npm directly on POSIX platforms", () => {
    expect(resolveNpmInvocation(["run", "dev:api"], "linux", {})).toEqual({
      command: "npm",
      args: ["run", "dev:api"],
    });
  });

  it("validates API_HOST and API_PORT consistently with the Vite proxy", () => {
    expect(validateDevApiConfig({})).toEqual({ host: "127.0.0.1", port: 3001 });
    expect(validateDevApiConfig({ API_HOST: "127.0.0.1", API_PORT: "4010" })).toEqual({
      host: "127.0.0.1",
      port: 4010,
    });
    expect(() => validateDevApiConfig({ API_PORT: "invalid" })).toThrow(/API_PORT/);
    expect(() => validateDevApiConfig({ API_PORT: "70000" })).toThrow(/API_PORT/);
  });
});

describe("startDevLauncher lifecycle & regression coverage", () => {
  it("keeps long-lived services running when one-shot worker exits with code 0", async () => {
    const children = [createFakeChild(101), createFakeChild(102), createFakeChild(103)];
    const terminateFn = vi.fn(async () => {});
    const errorLog = vi.fn();
    let idx = 0;

    const fakeProc = new EventEmitter() as unknown as NodeJS.Process;
    fakeProc.exitCode = undefined;

    const launcher = startDevLauncher({
      spawnFn: (() => children[idx++]) as unknown as typeof spawn,
      terminateFn,
      errorLog,
      proc: fakeProc,
    });

    children[2]?.emit("exit", 0, null);
    expect(launcher.isShuttingDown()).toBe(false);
    expect(terminateFn).not.toHaveBeenCalled();
    expect(errorLog).not.toHaveBeenCalled();

    const code = await launcher.shutdown(0);
    expect(code).toBe(0);
    expect(terminateFn).toHaveBeenCalledTimes(3);
  });

  it("terminates remaining services when a long-lived service exits unexpectedly", async () => {
    const children = [createFakeChild(201), createFakeChild(202), createFakeChild(203)];
    const terminateFn = vi.fn(async () => {});
    const errorLog = vi.fn();
    let idx = 0;

    const fakeProc = new EventEmitter() as unknown as NodeJS.Process;
    fakeProc.exitCode = undefined;

    const launcher = startDevLauncher({
      spawnFn: (() => children[idx++]) as unknown as typeof spawn,
      terminateFn,
      errorLog,
      proc: fakeProc,
    });

    children[0]?.emit("exit", 1, null);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(launcher.isShuttingDown()).toBe(true);
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining("[dev:api] exited unexpectedly"));
    expect(terminateFn).toHaveBeenCalledTimes(3);
    expect(fakeProc.exitCode).toBe(1);
  });

  it("terminates remaining services when one-shot worker fails", async () => {
    const children = [createFakeChild(301), createFakeChild(302), createFakeChild(303)];
    const terminateFn = vi.fn(async () => {});
    const errorLog = vi.fn();
    let idx = 0;

    const fakeProc = new EventEmitter() as unknown as NodeJS.Process;
    fakeProc.exitCode = undefined;

    const launcher = startDevLauncher({
      spawnFn: (() => children[idx++]) as unknown as typeof spawn,
      terminateFn,
      errorLog,
      proc: fakeProc,
    });

    children[2]?.emit("exit", 2, null);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(launcher.isShuttingDown()).toBe(true);
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining("[dev:worker] smoke run failed"));
    expect(fakeProc.exitCode).toBe(2);
  });

  it("handles concurrent and repeated shutdown calls idempotently", async () => {
    const children = [createFakeChild(401), createFakeChild(402)];
    const terminateFn = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
    });
    let idx = 0;

    const fakeProc = new EventEmitter() as unknown as NodeJS.Process;
    fakeProc.exitCode = undefined;

    const launcher = startDevLauncher({
      services: [
        { name: "api", args: ["run", "dev:api"], longLived: true },
        { name: "web", args: ["run", "dev:web"], longLived: true },
      ],
      spawnFn: (() => children[idx++]) as unknown as typeof spawn,
      terminateFn,
      proc: fakeProc,
    });

    const [first, second] = await Promise.all([launcher.shutdown(0), launcher.shutdown(0)]);
    expect(first).toBe(0);
    expect(second).toBe(0);
    expect(terminateFn).toHaveBeenCalledTimes(2);
  });

  it("shuts down cleanly and reports error on child spawn failure", async () => {
    const children = [createFakeChild(501), createFakeChild(502)];
    const terminateFn = vi.fn(async () => {});
    const errorLog = vi.fn();
    let idx = 0;

    const fakeProc = new EventEmitter() as unknown as NodeJS.Process;
    fakeProc.exitCode = undefined;

    const launcher = startDevLauncher({
      services: [
        { name: "api", args: ["run", "dev:api"], longLived: true },
        { name: "web", args: ["run", "dev:web"], longLived: true },
      ],
      spawnFn: (() => children[idx++]) as unknown as typeof spawn,
      terminateFn,
      errorLog,
      proc: fakeProc,
    });

    children[0]?.emit("error", new Error("ENOENT"));
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(launcher.isShuttingDown()).toBe(true);
    expect(errorLog).toHaveBeenCalledWith(
      expect.stringContaining("[dev:api] failed to start: ENOENT"),
    );
    expect(fakeProc.exitCode).toBe(1);
    expect(terminateFn).toHaveBeenCalledTimes(2);
  });

  it("reports cleanup failure and returns non-zero exit code instead of masking it", async () => {
    const children = [createFakeChild(601)];
    const terminateFn = vi.fn(async () => {
      throw new Error("cannot terminate child");
    });
    const errorLog = vi.fn();

    const fakeProc = new EventEmitter() as unknown as NodeJS.Process;
    fakeProc.exitCode = undefined;

    const launcher = startDevLauncher({
      services: [{ name: "api", args: ["run", "dev:api"], longLived: true }],
      spawnFn: (() => children[0]) as unknown as typeof spawn,
      terminateFn,
      errorLog,
      proc: fakeProc,
    });

    const code = await launcher.shutdown(0);
    expect(code).toBe(1);
    expect(fakeProc.exitCode).toBe(1);
    expect(errorLog).toHaveBeenCalledWith(
      expect.stringContaining("[dev:api] cleanup failed: cannot terminate child"),
    );
  });

  it("signals POSIX isolated process groups (-pid) with SIGTERM then SIGKILL fallback", async () => {
    const child = createFakeChild(7777);
    const signals: Array<[number, NodeJS.Signals | number | undefined]> = [];
    let alive = true;
    const killFn = (pid: number, signal?: NodeJS.Signals | number) => {
      signals.push([pid, signal]);
      if (signal === "SIGKILL") {
        alive = false;
        return true;
      }
      if (signal === 0 && !alive) {
        const err = Object.assign(new Error("ESRCH"), { code: "ESRCH" });
        throw err;
      }
      return true;
    };

    await terminateChild(child, {
      platform: "linux",
      graceMs: 30,
      forceMs: 50,
      killFn: killFn as unknown as typeof process.kill,
    });

    expect(signals.some(([pid, sig]) => pid === -7777 && sig === "SIGTERM")).toBe(true);
    expect(signals.some(([pid, sig]) => pid === -7777 && sig === "SIGKILL")).toBe(true);
  });

  it("terminates an actual nested child-process tree cleanly", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sr-tree-"));
    tempDirs.push(dir);
    const pidFile = path.join(dir, "grandchild.pid");

    const parentScript = `
      import { spawn } from "node:child_process";
      import fs from "node:fs";
      const gc = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
      fs.writeFileSync(${JSON.stringify(pidFile)}, String(gc.pid));
      setInterval(() => {}, 1000);
    `;

    const parent = spawn(process.execPath, ["--input-type=module", "-e", parentScript], {
      stdio: "ignore",
      detached: process.platform !== "win32",
    });

    let grandchildPid: number | undefined;
    try {
      for (let i = 0; i < 40; i++) {
        if (fs.existsSync(pidFile)) {
          const parsed = Number(fs.readFileSync(pidFile, "utf8").trim());
          if (Number.isInteger(parsed) && parsed > 0) {
            grandchildPid = parsed;
            break;
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }

      expect(parent.pid).toBeDefined();
      expect(grandchildPid).toBeDefined();
      expect(isPidAlive(grandchildPid!)).toBe(true);

      await terminateChild(parent, { graceMs: 300, forceMs: 500 });

      // Give OS briefly to reap exited PIDs.
      let gcDead = false;
      let parentDead = false;
      for (let i = 0; i < 30; i++) {
        parentDead = !isPidAlive(parent.pid!);
        gcDead = !isPidAlive(grandchildPid!);
        if (parentDead && gcDead) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }

      expect(parentDead).toBe(true);
      expect(gcDead).toBe(true);
    } finally {
      // Safety net cleanup in case an assertion fails.
      if (grandchildPid && isPidAlive(grandchildPid)) {
        try {
          process.kill(grandchildPid, "SIGKILL");
        } catch {
          // ignore
        }
      }
      if (parent.pid && isPidAlive(parent.pid)) {
        try {
          process.kill(parent.pid, "SIGKILL");
        } catch {
          // ignore
        }
      }
    }
  });

  it("terminates a nested child-process tree even when processes ignore SIGTERM", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sr-tree-sigterm-"));
    tempDirs.push(dir);
    const pidFile = path.join(dir, "grandchild.pid");

    const parentScript = `
      import { spawn } from "node:child_process";
      import fs from "node:fs";
      process.on("SIGTERM", () => {});
      const gc = spawn(
        process.execPath,
        ["-e", 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);'],
        { stdio: "ignore" },
      );
      fs.writeFileSync(${JSON.stringify(pidFile)}, String(gc.pid));
      setInterval(() => {}, 1000);
    `;

    const parent = spawn(process.execPath, ["--input-type=module", "-e", parentScript], {
      stdio: "ignore",
      detached: process.platform !== "win32",
    });

    let grandchildPid: number | undefined;
    try {
      for (let i = 0; i < 40; i++) {
        if (fs.existsSync(pidFile)) {
          const parsed = Number(fs.readFileSync(pidFile, "utf8").trim());
          if (Number.isInteger(parsed) && parsed > 0) {
            grandchildPid = parsed;
            break;
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }

      expect(parent.pid).toBeDefined();
      expect(grandchildPid).toBeDefined();
      expect(isPidAlive(grandchildPid!)).toBe(true);

      await terminateChild(parent, { graceMs: 250, forceMs: 500 });

      let gcDead = false;
      let parentDead = false;
      for (let i = 0; i < 30; i++) {
        parentDead = !isPidAlive(parent.pid!);
        gcDead = !isPidAlive(grandchildPid!);
        if (parentDead && gcDead) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }

      expect(parentDead).toBe(true);
      expect(gcDead).toBe(true);
    } finally {
      if (grandchildPid && isPidAlive(grandchildPid)) {
        try {
          process.kill(grandchildPid, "SIGKILL");
        } catch {
          // ignore
        }
      }
      if (parent.pid && isPidAlive(parent.pid)) {
        try {
          process.kill(parent.pid, "SIGKILL");
        } catch {
          // ignore
        }
      }
    }
  });
});
