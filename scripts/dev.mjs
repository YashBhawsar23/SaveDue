import { spawn } from "node:child_process";

const isWindows = process.platform === "win32";
const npmCmd = isWindows ? "npm.cmd" : "npm";

/** @type {Array<{ name: string; args: string[]; longLived: boolean }>} */
const services = [
  { name: "api", args: ["run", "dev:api"], longLived: true },
  { name: "web", args: ["run", "dev:web"], longLived: true },
  { name: "worker", args: ["run", "dev:worker"], longLived: false },
];

/** @type {Array<import("node:child_process").ChildProcess>} */
const children = [];
let shuttingDown = false;

function shutdown(exitCode = 0) {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;

  for (const child of children) {
    if (child.exitCode === null && !child.killed) {
      if (isWindows && child.pid) {
        spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
      } else {
        child.kill("SIGTERM");
      }
    }
  }

  process.exitCode = exitCode;
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

for (const service of services) {
  const child = spawn(npmCmd, service.args, {
    stdio: "inherit",
    shell: isWindows,
  });

  children.push(child);

  child.on("error", (error) => {
    console.error(`[dev:${service.name}] failed to start:`, error.message);
    shutdown(1);
  });

  child.on("exit", (code, signal) => {
    if (shuttingDown) {
      return;
    }

    if (service.longLived) {
      console.error(
        `[dev:${service.name}] exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "none"})`,
      );
      shutdown(code && code !== 0 ? code : 1);
    } else if (code !== 0) {
      console.error(`[dev:${service.name}] smoke run failed with code=${code ?? "null"}`);
      shutdown(code ?? 1);
    }
  });
}
