import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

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

export interface LoadEnvFileOptions {
  rootDir?: string;
  targetEnv?: NodeJS.ProcessEnv;
}

export interface LoadRootEnvResult {
  loaded: boolean;
  path: string;
}

/**
 * Reads a scoped environment file using Node's native `util.parseEnv` without
 * mutating `process.env`. Missing files return `{}`.
 */
export function readScopedEnvFile(
  fileName: string,
  options: Pick<LoadEnvFileOptions, "rootDir"> = {},
): Record<string, string | undefined> {
  const rootDir = options.rootDir ?? findWorkspaceRoot();
  const envPath = path.join(rootDir, fileName);

  if (!fs.existsSync(envPath)) {
    return {};
  }

  return parseEnv(fs.readFileSync(envPath, "utf8"));
}

/**
 * Loads a single explicitly named environment file (e.g. `.env`, `.env.migrate`,
 * `.env.test`, `.env.admin`) using Node's native `util.parseEnv`.
 * Explicit variables already present in `targetEnv` always take precedence.
 * Missing optional files are ignored cleanly.
 */
export function loadScopedEnvFile(
  fileName: string,
  options: LoadEnvFileOptions = {},
): LoadRootEnvResult {
  const rootDir = options.rootDir ?? findWorkspaceRoot();
  const envPath = path.join(rootDir, fileName);
  const targetEnv = options.targetEnv ?? process.env;

  if (!fs.existsSync(envPath)) {
    return { loaded: false, path: envPath };
  }

  const parsed = parseEnv(fs.readFileSync(envPath, "utf8"));
  for (const [key, value] of Object.entries(parsed)) {
    if (value !== undefined && (!(key in targetEnv) || targetEnv[key] === undefined)) {
      targetEnv[key] = value;
    }
  }

  return { loaded: true, path: envPath };
}

/**
 * Loads ONLY the optional root runtime `.env` file. Never loads `.env.admin`,
 * `.env.migrate`, or `.env.test`.
 */
export function loadRootEnv(options: LoadEnvFileOptions = {}): LoadRootEnvResult {
  return loadScopedEnvFile(".env", options);
}
