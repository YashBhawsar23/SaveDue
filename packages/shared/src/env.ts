import fs from "node:fs";
import path from "node:path";

/**
 * Walks upward from `startDir` to locate the monorepo root (a directory
 * containing a `package.json` with a `workspaces` field).
 */
export function findWorkspaceRoot(startDir: string = process.cwd()): string {
  let current = path.resolve(startDir);
  while (true) {
    const pkgPath = path.join(current, "package.json");
    if (fs.existsSync(pkgPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { workspaces?: unknown };
        if (Array.isArray(parsed.workspaces)) {
          return current;
        }
      } catch {
        // Ignore malformed intermediate package.json and continue upward.
      }
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return path.resolve(startDir);
    }
    current = parent;
  }
}

export interface LoadRootEnvOptions {
  rootDir?: string;
  targetEnv?: NodeJS.ProcessEnv;
}

export interface LoadRootEnvResult {
  loaded: boolean;
  path: string;
}

/**
 * Loads the optional root `.env` file using Node's native `process.loadEnvFile`.
 * Explicit variables already present in `process.env` always take precedence.
 * Missing `.env` files are ignored cleanly.
 */
export function loadRootEnv(options: LoadRootEnvOptions = {}): LoadRootEnvResult {
  const rootDir = options.rootDir ?? findWorkspaceRoot();
  const envPath = path.join(rootDir, ".env");

  if (!fs.existsSync(envPath)) {
    return { loaded: false, path: envPath };
  }

  // Node's loadEnvFile writes directly to process.env without overwriting existing keys.
  // When a custom targetEnv is supplied (for isolated tests), parse into targetEnv safely.
  if (options.targetEnv && options.targetEnv !== process.env) {
    const raw = fs.readFileSync(envPath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed === "" || trimmed.startsWith("#")) {
        continue;
      }
      const eqIndex = trimmed.indexOf("=");
      if (eqIndex <= 0) {
        continue;
      }
      const key = trimmed.slice(0, eqIndex).trim();
      let value = trimmed.slice(eqIndex + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (!(key in options.targetEnv) || options.targetEnv[key] === undefined) {
        options.targetEnv[key] = value;
      }
    }
    return { loaded: true, path: envPath };
  }

  process.loadEnvFile(envPath);
  return { loaded: true, path: envPath };
}
