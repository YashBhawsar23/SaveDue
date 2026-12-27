import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Strictly allowlisted environment configuration templates permitted in review archives.
 * Any other `.env` or `.env.*` file (at any directory depth, any casing) is rejected.
 */
export const ALLOWED_ENV_TEMPLATES = Object.freeze([
  ".env.example",
  ".env.admin.example",
  ".env.migrate.example",
  ".env.test.example",
  ".env.worker.example",
]);

const ALLOWED_ENV_TEMPLATE_SET = new Set(ALLOWED_ENV_TEMPLATES);

const FORBIDDEN_DIR_SEGMENTS = new Set([
  ".git",
  "node_modules",
  ".local",
  "pgdata",
  "dist",
  "coverage",
  "test-results",
  "playwright-report",
  ".playwright-mcp",
  ".tmp",
  "outbox",
  "logs",
  "__pycache__",
]);

const FORBIDDEN_EXACT_FILENAMES = new Set([
  "pg-admin-password",
  ".pgpass",
  ".npmrc",
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
  "id_dsa",
  "credentials.json",
  "secrets.json",
]);

const FORBIDDEN_EXTENSIONS = [
  ".pem",
  ".key",
  ".p12",
  ".pfx",
  ".jks",
  ".keystore",
  ".kdbx",
  ".dump",
  ".pgdump",
  ".sql.gz",
  ".bak",
  ".log",
  ".zip",
  ".tar",
  ".tar.gz",
  ".tgz",
  ".tsbuildinfo",
  ".sqlite",
  ".sqlite3",
  ".db",
];

const PRIVATE_KEY_MARKER_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;

const CREDENTIAL_ENV_KEY_RE =
  /^(?:ADMIN_DATABASE_URL|DATABASE_URL|DATABASE_MIGRATION_URL|DATABASE_WORKER_URL|DATABASE_OWNER_URL|DATABASE_TEST_URL|DATABASE_TEST_MIGRATION_URL|DATABASE_TEST_WORKER_URL|DATABASE_TEST_OWNER_URL|MIGRATOR_DB_PASSWORD|APP_DB_PASSWORD|WORKER_DB_PASSWORD|OWNER_DB_PASSWORD|TEST_MIGRATOR_DB_PASSWORD|TEST_APP_DB_PASSWORD|TEST_WORKER_DB_PASSWORD|TEST_OWNER_DB_PASSWORD|OWNER_USER_ID|OWNER_EXPECTED_EMAIL|BETTER_AUTH_SECRET|WORKER_DISPATCH_SECRET|OPS_METRICS_SECRET|ADMIN_DB_PASSWORD|BREVO_API_KEY|REMINDER_BREVO_API_KEY|AI_API_KEY|EMAIL_FROM_ADDRESS|REMINDER_EMAIL_FROM_ADDRESS|BETA_ALLOWED_EMAILS)$/;

/**
 * Normalises a candidate archive entry path to POSIX separators and rejects
 * unsafe path forms (empty, null bytes, control chars, absolute, drive letter,
 * UNC, trailing slash, empty segment, `.`, or `..`).
 *
 * @param {string} rawPath
 * @returns {{ ok: true; normalized: string } | { ok: false; reason: string }}
 */
function hasControlChar(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function normalizeArchivePath(rawPath) {
  if (typeof rawPath !== "string" || rawPath.length === 0) {
    return { ok: false, reason: "Archive entry path must be a non-empty string." };
  }
  if (hasControlChar(rawPath)) {
    return { ok: false, reason: "Archive entry path contains control characters or null bytes." };
  }
  if (/^[a-zA-Z]:/.test(rawPath)) {
    return { ok: false, reason: "Absolute Windows drive paths are forbidden in archive entries." };
  }
  const posix = rawPath.replaceAll("\\", "/");
  if (posix.startsWith("/")) {
    return { ok: false, reason: "Absolute or UNC paths are forbidden in archive entries." };
  }
  if (posix.endsWith("/")) {
    return {
      ok: false,
      reason: "Directory-style trailing slashes are forbidden in archive entries.",
    };
  }
  const segments = posix.split("/");
  for (const seg of segments) {
    if (seg.length === 0) {
      return { ok: false, reason: "Archive entry path contains an empty segment." };
    }
    if (seg === "." || seg === "..") {
      return { ok: false, reason: "Relative dot or parent-directory traversal is forbidden." };
    }
  }
  return { ok: true, normalized: segments.join("/") };
}

/**
 * Validates a single archive entry path against fail-closed security exclusion rules.
 * Checks run case-insensitively across every directory segment and the basename.
 *
 * @param {string} rawPath
 * @returns {{ ok: true; normalized: string } | { ok: false; reason: string }}
 */
export function validateArchiveEntryPath(rawPath) {
  const norm = normalizeArchivePath(rawPath);
  if (!norm.ok) return norm;

  const segments = norm.normalized.split("/");
  const lowerSegments = segments.map((s) => s.toLowerCase());
  const dirSegments = lowerSegments.slice(0, -1);
  const basename = lowerSegments[lowerSegments.length - 1] ?? "";

  for (const seg of dirSegments) {
    if (FORBIDDEN_DIR_SEGMENTS.has(seg)) {
      return { ok: false, reason: `Forbidden directory segment "${seg}".` };
    }
  }
  if (FORBIDDEN_DIR_SEGMENTS.has(basename)) {
    return { ok: false, reason: `Forbidden directory/file name "${basename}".` };
  }

  // Strictly default-deny all `.env` / `.env.*` files unless explicitly allowlisted.
  if (basename === ".env" || basename.startsWith(".env.")) {
    if (!ALLOWED_ENV_TEMPLATE_SET.has(basename)) {
      return {
        ok: false,
        reason: `Non-allowlisted environment file "${basename}" is strictly forbidden.`,
      };
    }
  }

  if (FORBIDDEN_EXACT_FILENAMES.has(basename)) {
    return { ok: false, reason: `Forbidden credential filename "${basename}".` };
  }

  for (const ext of FORBIDDEN_EXTENSIONS) {
    if (basename.endsWith(ext)) {
      return { ok: false, reason: `Forbidden file extension "${ext}".` };
    }
  }

  return { ok: true, normalized: norm.normalized };
}

/**
 * Validates an entire list of archive entries, rejecting unsafe paths,
 * forbidden files/directories, and case-insensitive duplicate entries.
 *
 * @param {string[]} entryPaths
 * @returns {{ ok: boolean; errors: Array<{ entry: string; reason: string }>; normalizedEntries: string[] }}
 */
export function validateArchiveEntries(entryPaths) {
  const errors = [];
  const normalizedEntries = [];
  const seenLower = new Map();

  for (const rawEntry of entryPaths) {
    const res = validateArchiveEntryPath(rawEntry);
    if (!res.ok) {
      errors.push({ entry: rawEntry, reason: res.reason });
      continue;
    }
    const lowerKey = res.normalized.toLowerCase();
    if (seenLower.has(lowerKey)) {
      errors.push({
        entry: rawEntry,
        reason: `Duplicate archive entry (conflicts case-insensitively with "${seenLower.get(lowerKey)}").`,
      });
      continue;
    }
    seenLower.set(lowerKey, res.normalized);
    normalizedEntries.push(res.normalized);
  }

  return {
    ok: errors.length === 0,
    errors,
    normalizedEntries,
  };
}

/**
 * Collects reviewed project files explicitly via Git tracked + non-ignored
 * untracked file listings (never blindly walking the filesystem).
 *
 * @param {string} repoRoot
 * @returns {string[]}
 */
export function collectReviewedProjectFiles(repoRoot) {
  const readGitList = (args) => {
    const out = execFileSync("git", ["-C", repoRoot, ...args], {
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    });
    return out.split("\0").filter((item) => item.length > 0);
  };

  const tracked = readGitList(["ls-files", "-z"]);
  const untracked = readGitList(["ls-files", "--others", "--exclude-standard", "-z"]);
  const unique = new Set();

  for (const rel of [...tracked, ...untracked]) {
    const full = path.join(repoRoot, rel);
    if (!fs.existsSync(full)) continue;
    const stat = fs.lstatSync(full);
    if (stat.isSymbolicLink() || !stat.isFile()) continue;
    unique.add(rel);
  }

  const candidates = Array.from(unique);
  const validation = validateArchiveEntries(candidates);
  if (!validation.ok) {
    const summary = validation.errors.map((e) => `${e.entry}: ${e.reason}`).join("; ");
    throw new Error(`Refusing archive build — disallowed candidate file(s): ${summary}`);
  }
  return validation.normalizedEntries.sort();
}

/**
 * Extracts non-empty secret values in memory from local ignored `.env*` files
 * and `.local/pg-admin-password` strictly for negative content scanning.
 * Values are NEVER logged, printed, or written anywhere.
 *
 * @param {string} repoRoot
 * @returns {string[]}
 */
export function loadLocalSecretScanLiterals(repoRoot) {
  const literals = new Set();
  const envFiles = [".env", ".env.admin", ".env.migrate", ".env.test", ".env.worker", ".env.local"];
  for (const name of envFiles) {
    const full = path.join(repoRoot, name);
    if (!fs.existsSync(full)) continue;
    const text = fs.readFileSync(full, "utf8");
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
      const idx = trimmed.indexOf("=");
      const key = trimmed.slice(0, idx).trim();
      const val = trimmed.slice(idx + 1).trim();
      if (!CREDENTIAL_ENV_KEY_RE.test(key) || val.length < 8) continue;
      literals.add(val);
      if (val.includes("://")) {
        try {
          const parsed = new URL(val);
          if (parsed.password && parsed.password.length >= 8) {
            literals.add(parsed.password);
          }
        } catch {
          // Ignore malformed URL value.
        }
      }
    }
  }
  const pwFile = path.join(repoRoot, ".local", "pg-admin-password");
  if (fs.existsSync(pwFile)) {
    const val = fs.readFileSync(pwFile, "utf8").trim();
    if (val.length >= 8) literals.add(val);
  }
  return Array.from(literals);
}

/**
 * Independently reopens a finished ZIP file, validates every actual central-directory
 * entry path, checks CRC integrity, scans text content for private keys and optional
 * forbidden literals (without ever printing literal values), and computes SHA-256.
 *
 * @param {string} zipPath
 * @param {{ forbiddenLiterals?: string[]; requiredPaths?: string[] }} [options]
 */
export function verifyZipArchiveFile(zipPath, options = {}) {
  const pythonBin = process.platform === "win32" ? "python" : "python3";
  const inspectPy = `
import hashlib, json, os, re, sys, zipfile

zip_path = sys.argv[1]
payload = json.loads(sys.stdin.read())
forbidden_literals = payload.get("forbiddenLiterals", [])
private_key_re = re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----")
binary_exts = (".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".woff", ".woff2")

with zipfile.ZipFile(zip_path, "r") as zf:
    bad = zf.testzip()
    if bad is not None:
        print(json.dumps({"ok": False, "error": f"CRC check failed on entry: {bad}"}))
        sys.exit(0)
    names = zf.namelist()
    content_hits = []
    for info in zf.infolist():
        if info.is_dir():
            continue
        name = info.filename
        lower = name.lower()
        if lower.endswith(binary_exts):
            continue
        raw = zf.read(info)
        text = raw.decode("utf-8", errors="ignore")
        if private_key_re.search(text):
            content_hits.append({"entry": name, "reason": "private_key_marker"})
        for lit in forbidden_literals:
            if lit and lit in text:
                content_hits.append({"entry": name, "reason": "matched_local_secret_literal"})
                break

h = hashlib.sha256()
with open(zip_path, "rb") as f:
    for chunk in iter(lambda: f.read(65536), b""):
        h.update(chunk)

print(json.dumps({
    "ok": True,
    "names": names,
    "contentHits": content_hits,
    "sizeBytes": os.path.getsize(zip_path),
    "sha256": h.hexdigest(),
}))
`;
  const rawOut = execFileSync(pythonBin, ["-c", inspectPy, zipPath], {
    input: JSON.stringify({ forbiddenLiterals: options.forbiddenLiterals ?? [] }),
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  const report = JSON.parse(rawOut);
  if (!report.ok) {
    return { ok: false, errors: [{ entry: zipPath, reason: report.error }], ...report };
  }

  const entryCheck = validateArchiveEntries(report.names);
  const errors = [...entryCheck.errors];

  for (const hit of report.contentHits) {
    errors.push({ entry: hit.entry, reason: `Secret content scan hit (${hit.reason}).` });
  }

  const presentSet = new Set(entryCheck.normalizedEntries);
  for (const req of options.requiredPaths ?? []) {
    if (!presentSet.has(req)) {
      errors.push({ entry: req, reason: "Required review file is missing from archive." });
    }
  }

  const envTemplatesIncluded = entryCheck.normalizedEntries.filter((e) => {
    const base = e.toLowerCase().split("/").pop() ?? "";
    return base.startsWith(".env");
  });

  return {
    ok: errors.length === 0,
    errors,
    entryCount: report.names.length,
    sizeBytes: report.sizeBytes,
    sha256: report.sha256,
    envTemplatesIncluded,
    contentHitCount: report.contentHits.length,
  };
}

/**
 * Builds a deterministic, strictly allowlisted review ZIP archive and immediately
 * reopens & independently verifies it (removing the output file if verification fails).
 *
 * @param {{ repoRoot: string; outputZipPath: string; requiredPaths?: string[]; extraForbiddenLiterals?: string[] }} params
 */
export function buildAndVerifyReviewArchive({
  repoRoot,
  outputZipPath,
  requiredPaths = [],
  extraForbiddenLiterals = [],
}) {
  const entries = collectReviewedProjectFiles(repoRoot);
  const pythonBin = process.platform === "win32" ? "python" : "python3";

  const tempZipPath = `${outputZipPath}.building-${crypto.randomBytes(6).toString("hex")}.tmp`;
  const buildPy = `
import json, os, sys, zipfile

repo_root = sys.argv[1]
out_path = sys.argv[2]
entries = json.loads(sys.stdin.read())

with zipfile.ZipFile(out_path, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
    for rel in entries:
        zf.write(os.path.join(repo_root, rel), rel)
`;
  try {
    execFileSync(pythonBin, ["-c", buildPy, repoRoot, tempZipPath], {
      input: JSON.stringify(entries),
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    });
    const literals = [...loadLocalSecretScanLiterals(repoRoot), ...extraForbiddenLiterals];
    const verification = verifyZipArchiveFile(tempZipPath, {
      forbiddenLiterals: literals,
      requiredPaths,
    });
    if (!verification.ok) {
      fs.rmSync(tempZipPath, { force: true });
      const summary = verification.errors.map((e) => `${e.entry}: ${e.reason}`).join("; ");
      throw new Error(`Archive verification FAILED (output discarded): ${summary}`);
    }
    fs.renameSync(tempZipPath, outputZipPath);
    return verification;
  } catch (err) {
    fs.rmSync(tempZipPath, { force: true });
    throw err;
  }
}

export function scanPrivateKeyMarker(text) {
  return PRIVATE_KEY_MARKER_RE.test(text);
}

const isMain =
  typeof process.argv[1] === "string" && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const args = process.argv.slice(2);
  const cmd = args[0] ?? "verify";
  const repoRoot = process.cwd();
  try {
    if (cmd === "build") {
      const outPath = args[1];
      if (!outPath) {
        throw new Error(
          "Usage: node scripts/review-archive.mjs build <output-zip-path> [--stage 06|07|07-r|07-r2|08|08-r|08-r2|08-r3|09|09-r|09-r2|10|11|11-r|12|12-r|12-r2|13|13-r|13-r2|13-1|13-1-r|13-1-r2|16|16-r|16-r2|17|17-r|17-r2|17-r3|17-1|17-1-r|18|18-r|18-r2|19|19-r|19-r2|private-beta]",
        );
      }
      const stageFlagIdx = args.indexOf("--stage");
      const stageId = stageFlagIdx >= 0 ? (args[stageFlagIdx + 1] ?? "") : "06";
      const baseRequiredPaths = [
        "package.json",
        "package-lock.json",
        "apps/web/src/auth-context.tsx",
        "apps/web/src/router.tsx",
        "apps/api/src/app.ts",
        "scripts/review-archive.mjs",
      ];
      const stageRequiredPaths =
        stageId === "19" || stageId === "19-r" || stageId === "19-r2"
          ? [
              "render.yaml",
              ".env.example",
              ".github/workflows/ci.yml",
              ".github/workflows/deploy-approval.yml",
              "eslint.config.js",
              "vitest.config.ts",
              "packages/database/src/config.ts",
              "packages/database/src/index.ts",
              "apps/api/src/app.ts",
              "apps/api/src/config.ts",
              "apps/api/src/dashboard-routes.ts",
              "apps/api/src/email.ts",
              "apps/api/src/enrichment-routes.ts",
              "apps/api/src/index.ts",
              "apps/api/src/metrics.ts",
              "apps/api/src/static-web.ts",
              "apps/api/src/worker-dispatch.ts",
              "apps/api/src/private-beta.test.ts",
              "apps/api/src/beta-access.integration.test.ts",
              "apps/api/src/stage19.test.ts",
              "apps/worker/src/config.ts",
              "apps/worker/src/engine.ts",
              "apps/worker/src/index.ts",
              ...(stageId === "19-r" || stageId === "19-r2"
                ? [
                    "apps/worker/src/stage19r.test.ts",
                    "infra/cloudflare-scheduler/wrangler.toml",
                    "infra/cloudflare-scheduler/src/index.mjs",
                    "infra/cloudflare-scheduler/scheduler.test.mjs",
                    "docs/deployment/private-beta/remediation/sql/01b-post-migration-owner-grants.sql",
                    "docs/stages/stage-19/19-independent-review-remediation.md",
                  ]
                : []),
              ...(stageId === "19-r2"
                ? [
                    "apps/worker/src/deadline-budget.ts",
                    "apps/worker/src/logger.ts",
                    "scripts/verify-deploy-ci.mjs",
                    "scripts/verify-deploy-ci.test.ts",
                    "scripts/db-prod-backup.mjs",
                    "docs/deployment/private-beta/remediation/sql/01-prepare-restore-roles.sql",
                    "docs/stages/stage-19/20-final-deployment-readiness-corrections.md",
                  ]
                : []),
              "apps/web/src/App.tsx",
              "apps/web/src/components/Layout.tsx",
              "apps/web/src/components/home/HomeFooter.tsx",
              "apps/web/src/pages/LegalPages.tsx",
              "apps/web/src/stage19.test.tsx",
              "apps/web/vite.config.ts",
              "tests/e2e/stage10.spec.ts",
              "tests/e2e/stage11.spec.ts",
              "package.json",
              "scripts/db-backup-verify.mjs",
              "scripts/db-migrate-prod.mjs",
              "scripts/measure-prod-memory.mjs",
              "scripts/review-archive.mjs",
              "docs/deployment/private-beta/remediation/sql/01-provision-managed-pg-roles.sql",
              "docs/deployment/private-beta/remediation/sql/02-verify-privileges-and-rls.sql",
              "docs/product/development-roadmap.md",
              "docs/stages/stage-19/01-preflight-and-scope.md",
              "docs/stages/stage-19/02-implementation-plan.md",
              "docs/stages/stage-19/03-provider-and-cost-analysis.md",
              "docs/stages/stage-19/04-deployment-architecture.md",
              "docs/stages/stage-19/05-environment-and-secrets.md",
              "docs/stages/stage-19/06-managed-db-and-roles.md",
              "docs/stages/stage-19/07-worker-and-scheduling.md",
              "docs/stages/stage-19/08-auth-and-private-beta.md",
              "docs/stages/stage-19/09-email-and-ai-configuration.md",
              "docs/stages/stage-19/10-cicd-and-release-workflow.md",
              "docs/stages/stage-19/11-observability-and-alerts.md",
              "docs/stages/stage-19/12-backup-recovery-and-rollback.md",
              "docs/stages/stage-19/13-performance-and-resource-model.md",
              "docs/stages/stage-19/14-ui-and-accessibility.md",
              "docs/stages/stage-19/15-verification-report.md",
              "docs/stages/stage-19/16-requirements-traceability.md",
              "docs/stages/stage-19/17-owner-setup-checklist.md",
              "docs/stages/stage-19/18-known-issues-and-stage-20-handover.md",
              "docs/stages/stage-19/benchmarks/stage19-prod-memory.json",
              "docs/stages/stage-19/screenshots/privacy-desktop.png",
              "docs/stages/stage-19/screenshots/privacy-mobile320.png",
              "docs/stages/stage-19/screenshots/terms-desktop.png",
              "docs/stages/stage-19/screenshots/contact-desktop.png",
            ]
          : stageId === "18" || stageId === "18-r" || stageId === "18-r2"
            ? [
                "packages/database/migrations/0018_stage18_performance_indexes.sql",
                "packages/database/src/config.ts",
                "packages/database/src/resources-repo.ts",
                "packages/database/src/dashboard-repo.ts",
                "packages/database/src/related-resources-repo.ts",
                "packages/database/src/jobs-repo.ts",
                "packages/database/src/jobs-deadline.test.ts",
                "packages/shared/src/extraction.ts",
                "apps/api/src/resources-routes.ts",
                "apps/worker/src/engine.ts",
                "apps/worker/src/extraction/parser.ts",
                "apps/worker/src/ai/adapters/groq.ts",
                "apps/worker/src/notifications/email-adapter.ts",
                "apps/worker/src/stage18.test.ts",
                "apps/web/src/App.tsx",
                "apps/web/src/components/RouteBoundary.tsx",
                "apps/web/src/components/route-boundary-utils.ts",
                "apps/web/src/components/layout/ProtectedShell.tsx",
                "apps/web/src/components/ui/Toast.tsx",
                "apps/web/src/pages/PublicPages.tsx",
                "apps/web/src/pages/UnsubscribePage.tsx",
                "apps/web/src/stage06r2.test.tsx",
                "apps/web/src/stage18.test.tsx",
                "scripts/verify-migration-history.mjs",
                "scripts/safety.test.ts",
                ...(stageId === "18-r" || stageId === "18-r2"
                  ? [
                      "scripts/stage18-verify-utils.mjs",
                      "scripts/stage18-verify-utils.test.ts",
                      "scripts/benchmark-stage18.mjs",
                      "scripts/audit-stage18-ui.mjs",
                      "docs/stages/stage-18/14-independent-review-remediation.md",
                    ]
                  : []),
                ...(stageId === "18-r2"
                  ? [
                      "docs/stages/stage-18/benchmarks/stage18-r2-benchmark.json",
                      "docs/stages/stage-18/benchmarks/stage18-r2-ui-audit.json",
                      "docs/stages/stage-18/screenshots/07-owner-directory-mobile-320.png",
                    ]
                  : []),
                ...(stageId === "18-r"
                  ? [
                      "docs/stages/stage-18/benchmarks/stage18-r-benchmark.json",
                      "docs/stages/stage-18/benchmarks/stage18-r-ui-audit.json",
                    ]
                  : []),
                "docs/product/development-roadmap.md",
                "docs/stages/stage-18/01-preflight-and-scope.md",
                "docs/stages/stage-18/02-findings-register.md",
                "docs/stages/stage-18/03-baseline-measurements.md",
                "docs/stages/stage-18/04-frontend-bundle-optimisation.md",
                "docs/stages/stage-18/05-backend-and-db-performance.md",
                "docs/stages/stage-18/06-worker-and-resource-efficiency.md",
                "docs/stages/stage-18/07-ui-ux-and-responsive.md",
                "docs/stages/stage-18/08-accessibility-and-cross-browser.md",
                "docs/stages/stage-18/09-functional-consistency-and-regression.md",
                "docs/stages/stage-18/10-before-and-after-performance.md",
                "docs/stages/stage-18/11-verification-report.md",
                "docs/stages/stage-18/12-requirements-traceability.md",
                "docs/stages/stage-18/13-known-limitations-and-stage-19-handover.md",
                "docs/stages/stage-18/screenshots/01-home-desktop.png",
                "docs/stages/stage-18/screenshots/02-register-desktop.png",
                "docs/stages/stage-18/screenshots/02-register-mobile.png",
                "docs/stages/stage-18/screenshots/03-signin-desktop.png",
                "docs/stages/stage-18/screenshots/04-dashboard-desktop.png",
                "docs/stages/stage-18/screenshots/04-dashboard-mobile.png",
                "docs/stages/stage-18/screenshots/05-library-desktop.png",
                "docs/stages/stage-18/screenshots/06-detail-desktop.png",
                "docs/stages/stage-18/screenshots/06-detail-mobile.png",
                "docs/stages/stage-18/screenshots/07-owner-desktop.png",
                "docs/stages/stage-18/screenshots/07-owner-mobile.png",
                "docs/stages/stage-18/screenshots/07-owner-mobile-320.png",
              ]
            : stageId === "17-1" || stageId === "17-1-r"
              ? [
                  "packages/database/migrations/0017_owner_admin_readonly.sql",
                  "packages/database/src/config.ts",
                  "packages/database/src/owner-repo.ts",
                  "packages/database/src/index.ts",
                  "packages/shared/src/owner.ts",
                  "packages/shared/src/owner.test.ts",
                  "packages/shared/src/auth.ts",
                  "apps/api/src/config.ts",
                  "apps/api/src/owner-routes.ts",
                  "apps/api/src/owner-config.test.ts",
                  "apps/api/src/owner.integration.test.ts",
                  "apps/api/src/app.ts",
                  "apps/api/src/index.ts",
                  "apps/web/src/api.ts",
                  "apps/web/src/auth-context.tsx",
                  "apps/web/src/lib/owner-api.ts",
                  "apps/web/src/lib/query-client.tsx",
                  "apps/web/src/lib/query-keys.ts",
                  "apps/web/src/pages/OwnerDashboardPage.tsx",
                  "apps/web/src/components/layout/AppShell.tsx",
                  "apps/web/src/App.tsx",
                  "apps/web/src/stage17-1.test.tsx",
                  "scripts/db-bootstrap-roles.mjs",
                  "scripts/verify-migration-history.mjs",
                  "scripts/safety.test.ts",
                  ".github/workflows/ci.yml",
                  "tests/e2e/stage17-1.spec.ts",
                  "docs/decisions/0025-owner-admin-least-privilege-and-authorisation.md",
                  "docs/product/development-roadmap.md",
                  "SECURITY.md",
                  "docs/stages/stage-17/12-privacy-data-inventory-and-retention.md",
                  "docs/stages/stage-17-1/01-preflight-and-baseline.md",
                  "docs/stages/stage-17-1/02-plan-and-architecture-decisions.md",
                  "docs/stages/stage-17-1/03-owner-auth-and-security-model.md",
                  "docs/stages/stage-17-1/04-database-migration-and-least-privilege.md",
                  "docs/stages/stage-17-1/05-api-and-statistical-correctness.md",
                  "docs/stages/stage-17-1/06-frontend-and-accessibility.md",
                  "docs/stages/stage-17-1/07-privacy-and-account-data-handling.md",
                  "docs/stages/stage-17-1/08-performance-and-zero-cost.md",
                  "docs/stages/stage-17-1/09-verification-and-regression-report.md",
                  "docs/stages/stage-17-1/10-requirements-traceability.md",
                  "docs/stages/stage-17-1/11-known-issues-and-handover.md",
                  ...(stageId === "17-1-r"
                    ? ["docs/stages/stage-17-1/12-independent-review-remediation.md"]
                    : []),
                  "docs/stages/stage-17-1/screenshots/owner-overview-desktop.png",
                  "docs/stages/stage-17-1/screenshots/owner-overview-mobile-320.png",
                ]
              : stageId === "17" || stageId === "17-r" || stageId === "17-r2" || stageId === "17-r3"
                ? [
                    "packages/database/migrations/0015_stage17_security_hardening.sql",
                    "apps/api/src/app.ts",
                    "apps/api/src/notifications-routes.ts",
                    "apps/api/src/organisation-routes.ts",
                    "apps/api/src/resources-routes.ts",
                    "apps/worker/src/extraction/parser.ts",
                    "apps/worker/src/extraction/fetcher.ts",
                    "apps/worker/src/engine.ts",
                    "apps/worker/src/notifications/config.ts",
                    "apps/worker/src/notifications/email-adapter.ts",
                    "apps/web/src/components/ErrorBoundary.tsx",
                    "apps/web/src/components/layout/AppShell.tsx",
                    "SECURITY.md",
                    "docs/stages/stage-17/01-preflight-and-audit-scope.md",
                    "docs/stages/stage-17/02-threat-model-and-attack-surface.md",
                    "docs/stages/stage-17/03-authentication-and-session-security.md",
                    "docs/stages/stage-17/04-api-authorization-and-tenant-isolation.md",
                    "docs/stages/stage-17/05-database-rls-and-privilege-audit.md",
                    "docs/stages/stage-17/06-input-validation-and-browser-security.md",
                    "docs/stages/stage-17/07-extraction-and-ssrf-security-audit.md",
                    "docs/stages/stage-17/08-ai-privacy-and-provider-security.md",
                    "docs/stages/stage-17/09-worker-reminder-and-notification-security.md",
                    "docs/stages/stage-17/10-abuse-prevention-and-resource-protection.md",
                    "docs/stages/stage-17/11-dependency-secrets-and-configuration-audit.md",
                    "docs/stages/stage-17/12-privacy-data-inventory-and-retention.md",
                    "docs/stages/stage-17/13-privacy-policy-terms-and-owner-decisions.md",
                    "docs/stages/stage-17/14-security-findings-and-remediation-register.md",
                    "docs/stages/stage-17/15-verification-and-regression-report.md",
                    "docs/stages/stage-17/16-requirements-and-control-traceability.md",
                    "docs/stages/stage-17/17-residual-risks-and-production-handover.md",
                    "docs/stages/stage-17/18-final-security-readiness-assessment.md",
                    ...(stageId === "17-r" || stageId === "17-r2" || stageId === "17-r3"
                      ? [
                          "packages/database/migrations/0016_stage17r_quota_backfill_and_guards.sql",
                          "packages/database/src/rate-limit.ts",
                          "packages/database/src/accounts-repo.ts",
                          "scripts/db-bootstrap-roles.mjs",
                          "apps/api/src/auth.ts",
                          "apps/api/src/stage17.integration.test.ts",
                          "apps/web/src/auth-context.tsx",
                          "apps/web/src/pages/UnsubscribePage.tsx",
                          "apps/web/src/pages/PublicPages.tsx",
                          "apps/web/src/stage17r.test.tsx",
                          "tests/e2e/stage17r.spec.ts",
                          "docs/stages/stage-17/19-independent-review-remediation.md",
                        ]
                      : []),
                    ...(stageId === "17-r2" || stageId === "17-r3"
                      ? [
                          "apps/web/src/auth-hooks.ts",
                          "apps/web/src/stage17r2.test.tsx",
                          "scripts/verify-migration-history.mjs",
                          "docs/stages/stage-17/20-final-security-and-lifecycle-corrections.md",
                        ]
                      : []),
                    ...(stageId === "17-r3"
                      ? [
                          "apps/web/src/stage17r3.test.tsx",
                          "docs/stages/stage-17/21-final-lifecycle-and-test-safety-corrections.md",
                        ]
                      : []),
                  ]
                : stageId === "16" || stageId === "16-r" || stageId === "16-r2"
                  ? [
                      "packages/shared/src/intelligence.ts",
                      "packages/shared/src/intelligence.test.ts",
                      "packages/database/src/related-resources-repo.ts",
                      "apps/api/src/resources-routes.ts",
                      "apps/api/src/intelligence.integration.test.ts",
                      "apps/web/src/components/resources/RelatedResourcesPanel.tsx",
                      "apps/web/src/pages/ResourceDetailPage.tsx",
                      "apps/web/src/stage16.test.tsx",
                      "scripts/eval-retrieval.mjs",
                      "docs/decisions/0024-deterministic-related-resources-and-deferred-embeddings.md",
                      "docs/product/development-roadmap.md",
                      "docs/stages/stage-16/01-preflight-assessment.md",
                      "docs/stages/stage-16/02-implementation-plan.md",
                      "docs/stages/stage-16/03-semantic-search-feasibility-assessment.md",
                      "docs/stages/stage-16/04-provider-and-zero-cost-assessment.md",
                      "docs/stages/stage-16/05-search-architecture-and-data-model.md",
                      "docs/stages/stage-16/06-privacy-security-and-consent.md",
                      "docs/stages/stage-16/07-retrieval-quality-evaluation.md",
                      "docs/stages/stage-16/08-performance-and-resource-report.md",
                      "docs/stages/stage-16/09-frontend-and-accessibility.md",
                      "docs/stages/stage-16/10-verification-report.md",
                      "docs/stages/stage-16/11-requirements-traceability.md",
                      "docs/stages/stage-16/12-known-issues-and-handover.md",
                      ...(stageId === "16-r" || stageId === "16-r2"
                        ? [
                            "apps/web/src/lib/related-invalidation.ts",
                            "apps/web/src/lib/response-guards.ts",
                            "tests/e2e/stage16.spec.ts",
                            "docs/stages/stage-16/13-independent-review-remediation.md",
                            "docs/stages/stage-16/screenshots/01-desktop-related-resources.png",
                            "docs/stages/stage-16/screenshots/02-mobile-320-related-resources.png",
                          ]
                        : []),
                      ...(stageId === "16-r2"
                        ? ["docs/stages/stage-16/14-final-consistency-corrections.md"]
                        : []),
                    ]
                  : stageId === "13-1" || stageId === "13-1-r" || stageId === "13-1-r2"
                    ? [
                        "apps/web/index.html",
                        "apps/web/src/App.tsx",
                        "apps/web/src/pages/HomePage.tsx",
                        "apps/web/src/components/home/home.css",
                        "apps/web/src/components/home/home-data.ts",
                        "apps/web/src/components/home/home-utils.ts",
                        "apps/web/src/components/home/HomeIcons.tsx",
                        "apps/web/src/components/home/HomeHeader.tsx",
                        "apps/web/src/components/home/HeroSection.tsx",
                        "apps/web/src/components/home/CategoryMarquee.tsx",
                        "apps/web/src/components/home/WorkflowSection.tsx",
                        "apps/web/src/components/home/PlaygroundSection.tsx",
                        "apps/web/src/components/home/ComparisonSection.tsx",
                        "apps/web/src/components/home/PrivacyTrustSection.tsx",
                        "apps/web/src/components/home/FounderStorySection.tsx",
                        "apps/web/src/components/home/FaqSection.tsx",
                        "apps/web/src/components/home/FinalCtaSection.tsx",
                        "apps/web/src/components/home/HomeFooter.tsx",
                        "apps/web/src/stage13-1.test.tsx",
                        "tests/e2e/stage13-1.spec.ts",
                        "docs/stages/stage-13-1/01-implementation-summary.md",
                        "docs/stages/stage-13-1/02-changed-files-and-architecture.md",
                        "docs/stages/stage-13-1/03-verification-report.md",
                        "docs/stages/stage-13-1/04-acceptance-criteria-traceability.md",
                        "docs/stages/stage-13-1/05-visual-evidence.md",
                        "docs/stages/stage-13-1/06-remaining-limitations.md",
                        "docs/stages/stage-13-1/screenshots/01-desktop-hero-scattered.png",
                        "docs/stages/stage-13-1/screenshots/02-desktop-hero-organised.png",
                        "docs/stages/stage-13-1/screenshots/03-desktop-full-page.png",
                        "docs/stages/stage-13-1/screenshots/04-mobile-full-page.png",
                        "docs/stages/stage-13-1/screenshots/05-mobile-hero-organised.png",
                        "docs/stages/stage-13-1/screenshots/06-desktop-playground-interaction.png",
                        "docs/stages/stage-13-1/screenshots/07-desktop-reduced-motion.png",
                        ...(stageId === "13-1-r" || stageId === "13-1-r2"
                          ? [
                              "docs/stages/stage-13-1/07-independent-review-remediation.md",
                              "docs/stages/stage-13-1/screenshots/08-desktop-hero-1024.png",
                              "docs/stages/stage-13-1/screenshots/09-mobile-hero-scattered.png",
                              "docs/stages/stage-13-1/screenshots/10-mobile-nav-drawer-open.png",
                            ]
                          : []),
                        ...(stageId === "13-1-r2"
                          ? [
                              "docs/stages/stage-13-1/08-final-homepage-corrections.md",
                              "docs/stages/stage-13-1/screenshots/11-mobile-long-url-playground.png",
                            ]
                          : []),
                      ]
                    : stageId === "13" || stageId === "13-r" || stageId === "13-r2"
                      ? [
                          "packages/shared/src/dashboard.ts",
                          "packages/shared/src/dashboard.test.ts",
                          "packages/database/src/dashboard-repo.ts",
                          "apps/api/src/dashboard-routes.ts",
                          "apps/api/src/dashboard.integration.test.ts",
                          "apps/web/src/lib/dashboard-api.ts",
                          "apps/web/src/lib/dashboard-invalidation.ts",
                          "apps/web/src/pages/DashboardPage.tsx",
                          "apps/web/src/stage13.test.tsx",
                          "tests/e2e/stage13.spec.ts",
                          "docs/decisions/0023-dashboard-aggregation-and-routing.md",
                          "docs/stages/stage-13/01-preflight-assessment.md",
                          "docs/stages/stage-13/02-implementation-plan.md",
                          "docs/stages/stage-13/03-dashboard-architecture-and-data-model.md",
                          "docs/stages/stage-13/04-api-and-query-aggregation.md",
                          "docs/stages/stage-13/05-frontend-and-integrated-user-experience.md",
                          "docs/stages/stage-13/06-security-and-privacy-verification.md",
                          "docs/stages/stage-13/07-accessibility-and-responsive-verification.md",
                          "docs/stages/stage-13/08-performance-and-resource-report.md",
                          "docs/stages/stage-13/09-verification-report.md",
                          "docs/stages/stage-13/10-requirements-traceability.md",
                          "docs/stages/stage-13/11-known-issues-and-handover.md",
                          ...(stageId === "13-r" || stageId === "13-r2"
                            ? ["docs/stages/stage-13/13-independent-review-remediation.md"]
                            : []),
                          ...(stageId === "13-r2"
                            ? ["docs/stages/stage-13/14-final-validation-and-cache-corrections.md"]
                            : []),
                        ]
                      : stageId === "12" || stageId === "12-r" || stageId === "12-r2"
                        ? [
                            "packages/database/migrations/0014_notifications_and_delivery.sql",
                            "packages/shared/src/notifications.ts",
                            "packages/shared/src/notifications-schemas.ts",
                            "packages/shared/src/notifications.test.ts",
                            "packages/database/src/notifications-repo.ts",
                            "apps/worker/src/notifications/config.ts",
                            "apps/worker/src/notifications/email-adapter.ts",
                            "apps/worker/src/notifications/handler.ts",
                            "apps/worker/src/notifications/email-adapter.test.ts",
                            "apps/api/src/notifications-routes.ts",
                            "apps/api/src/notifications.integration.test.ts",
                            "apps/web/src/lib/notifications-api.ts",
                            "apps/web/src/components/account/NotificationPreferencesCard.tsx",
                            "apps/web/src/pages/NotificationsPage.tsx",
                            "apps/web/src/pages/UnsubscribePage.tsx",
                            "apps/web/src/stage12.test.tsx",
                            "tests/e2e/stage12.spec.ts",
                            "docs/decisions/0022-notifications-and-email-delivery.md",
                            "docs/stages/stage-12/01-preflight-assessment.md",
                            "docs/stages/stage-12/02-implementation-plan.md",
                            "docs/stages/stage-12/03-notification-architecture-and-state-machine.md",
                            "docs/stages/stage-12/04-database-migration-and-role-security.md",
                            "docs/stages/stage-12/05-durable-dispatch-and-idempotency.md",
                            "docs/stages/stage-12/06-email-delivery-and-failure-handling.md",
                            "docs/stages/stage-12/07-preferences-and-unsubscribe-security.md",
                            "docs/stages/stage-12/08-frontend-and-accessibility.md",
                            "docs/stages/stage-12/09-security-and-privacy-verification.md",
                            "docs/stages/stage-12/10-performance-and-resource-report.md",
                            "docs/stages/stage-12/11-verification-report.md",
                            "docs/stages/stage-12/12-requirements-traceability.md",
                            "docs/stages/stage-12/13-known-issues-and-handover.md",
                            ...(stageId === "12-r" || stageId === "12-r2"
                              ? ["docs/stages/stage-12/14-independent-review-remediation.md"]
                              : []),
                            ...(stageId === "12-r2"
                              ? [
                                  "docs/stages/stage-12/15-final-reliability-and-authorization-corrections.md",
                                ]
                              : []),
                          ]
                        : stageId === "11" || stageId === "11-r"
                          ? [
                              "packages/database/migrations/0013_reminders_and_resource_lifecycle.sql",
                              "packages/shared/src/reminders.ts",
                              "packages/shared/src/reminders-schemas.ts",
                              "packages/shared/src/reminders.test.ts",
                              "packages/database/src/reminders-repo.ts",
                              "apps/api/src/reminders-routes.ts",
                              "apps/api/src/reminders.integration.test.ts",
                              "apps/web/src/lib/reminders-api.ts",
                              "apps/web/src/components/reminders/ReminderFormFields.tsx",
                              "apps/web/src/components/resources/ResourceReminderCard.tsx",
                              "apps/web/src/pages/RemindersPage.tsx",
                              "apps/web/src/stage11.test.tsx",
                              "tests/e2e/stage11.spec.ts",
                              "docs/decisions/0021-reminders-and-resource-lifecycle.md",
                              "docs/stages/stage-11/01-preflight-assessment.md",
                              "docs/stages/stage-11/02-implementation-plan.md",
                              "docs/stages/stage-11/03-reminder-architecture-and-state-machine.md",
                              "docs/stages/stage-11/04-database-migration-and-role-security.md",
                              "docs/stages/stage-11/05-timezone-and-calendar-correctness.md",
                              "docs/stages/stage-11/06-resource-lifecycle-and-concurrency.md",
                              "docs/stages/stage-11/07-api-and-ai-deadline-integration.md",
                              "docs/stages/stage-11/08-frontend-and-accessibility.md",
                              "docs/stages/stage-11/09-performance-and-resource-assessment.md",
                              "docs/stages/stage-11/10-verification-report.md",
                              "docs/stages/stage-11/11-requirements-traceability.md",
                              "docs/stages/stage-11/12-known-issues-and-handover.md",
                              ...(stageId === "11-r"
                                ? ["docs/stages/stage-11/13-independent-review-remediation.md"]
                                : []),
                            ]
                          : stageId === "10"
                            ? [
                                "packages/database/migrations/0011_ai_enrichment.sql",
                                "packages/shared/src/enrichment.ts",
                                "packages/shared/src/enrichment-schemas.ts",
                                "packages/database/src/enrichments-repo.ts",
                                "apps/worker/src/ai/types.ts",
                                "apps/worker/src/ai/config.ts",
                                "apps/worker/src/ai/prompt.ts",
                                "apps/worker/src/ai/validate.ts",
                                "apps/worker/src/ai/registry.ts",
                                "apps/worker/src/ai/handler.ts",
                                "apps/worker/src/ai/adapters/disabled.ts",
                                "apps/worker/src/ai/adapters/test-deterministic.ts",
                                "apps/worker/src/ai/adapters/groq.ts",
                                "apps/worker/src/ai/ai.test.ts",
                                "apps/api/src/enrichment-routes.ts",
                                "apps/api/src/enrichment.integration.test.ts",
                                "apps/web/src/lib/enrichment-api.ts",
                                "apps/web/src/components/account/AiPreferencesCard.tsx",
                                "apps/web/src/components/resources/EnrichmentPanel.tsx",
                                "apps/web/src/stage10.test.tsx",
                                "tests/e2e/stage10.spec.ts",
                                "docs/stages/stage-10/01-preflight-assessment.md",
                                "docs/stages/stage-10/03-ai-provider-evaluation.md",
                                "docs/stages/stage-10/05-ai-security-and-privacy-verification.md",
                                "docs/stages/stage-10/06-usage-limits-and-zero-cost-assessment.md",
                                "docs/stages/stage-10/08-performance-and-resource-report.md",
                                "docs/stages/stage-10/09-implementation-report.md",
                                "docs/stages/stage-10/10-verification-report.md",
                                "docs/stages/stage-10/11-requirements-traceability.md",
                                "docs/stages/stage-10/12-known-issues-and-handover.md",
                              ]
                            : stageId === "09" || stageId === "09-r" || stageId === "09-r2"
                              ? [
                                  "packages/database/migrations/0009_webpage_extraction.sql",
                                  "packages/shared/src/extraction.ts",
                                  "packages/shared/src/extraction-schemas.ts",
                                  "packages/shared/src/extraction.test.ts",
                                  "packages/database/src/extractions-repo.ts",
                                  "apps/worker/src/extraction/ip-policy.ts",
                                  "apps/worker/src/extraction/ip-policy.test.ts",
                                  "apps/worker/src/extraction/fetcher.ts",
                                  "apps/worker/src/extraction/fetcher.test.ts",
                                  "apps/worker/src/extraction/parser-worker.ts",
                                  "apps/worker/src/extraction/parser.ts",
                                  "apps/worker/src/extraction/parser.test.ts",
                                  "apps/worker/src/extraction/handler.ts",
                                  "apps/api/src/extraction.integration.test.ts",
                                  "apps/web/src/stage09.test.tsx",
                                  "tests/e2e/stage09.spec.ts",
                                  "docs/decisions/0020-stage-09-webpage-extraction-pipeline.md",
                                  "docs/stages/stage-09/01-preflight-assessment.md",
                                  "docs/stages/stage-09/08-security-verification-report.md",
                                  "docs/stages/stage-09/09-performance-and-resource-report.md",
                                  "docs/stages/stage-09/10-verification-report.md",
                                  "docs/stages/stage-09/11-requirements-traceability.md",
                                  "docs/stages/stage-09/12-known-issues-and-handover.md",
                                  ...(stageId === "09-r" || stageId === "09-r2"
                                    ? [
                                        "packages/database/migrations/0010_stage09r_extraction_remediation.sql",
                                        "apps/api/src/stage09r.integration.test.ts",
                                        "docs/stages/stage-09/13-independent-review-remediation.md",
                                      ]
                                    : []),
                                  ...(stageId === "09-r2"
                                    ? ["docs/stages/stage-09/14-final-privacy-corrections.md"]
                                    : []),
                                ]
                              : stageId === "08" ||
                                  stageId === "08-r" ||
                                  stageId === "08-r2" ||
                                  stageId === "08-r3"
                                ? [
                                    "packages/database/migrations/0007_background_jobs.sql",
                                    "packages/shared/src/jobs.ts",
                                    "packages/database/src/jobs-repo.ts",
                                    "apps/worker/src/engine.ts",
                                    "apps/worker/src/registry.ts",
                                    "apps/worker/src/errors.ts",
                                    "packages/database/src/jobs.integration.test.ts",
                                    "apps/worker/src/worker.integration.test.ts",
                                    "scripts/benchmark-queue.mjs",
                                    "docs/decisions/0019-postgresql-durable-job-queue.md",
                                    "docs/operations/queue-operations.md",
                                    "docs/stages/stage-08/01-preflight-assessment.md",
                                    "docs/stages/stage-08/08-performance-and-resource-report.md",
                                    "docs/stages/stage-08/10-verification-report.md",
                                    "docs/stages/stage-08/11-requirements-traceability.md",
                                    "docs/stages/stage-08/12-known-issues-and-handover.md",
                                    ...(stageId === "08-r" ||
                                    stageId === "08-r2" ||
                                    stageId === "08-r3"
                                      ? [
                                          "packages/database/migrations/0008_background_jobs_idempotency.sql",
                                          "apps/worker/src/engine.test.ts",
                                          "docs/stages/stage-08/13-independent-review-remediation.md",
                                        ]
                                      : []),
                                    ...(stageId === "08-r2" || stageId === "08-r3"
                                      ? [
                                          "docs/stages/stage-08/14-final-worker-lifecycle-correction.md",
                                        ]
                                      : []),
                                    ...(stageId === "08-r3"
                                      ? [
                                          "apps/worker/src/supervisor.ts",
                                          "packages/database/src/jobs-deadline.test.ts",
                                          "docs/stages/stage-08/15-final-deadline-and-test-verification.md",
                                        ]
                                      : []),
                                  ]
                                : stageId === "private-beta"
                                  ? [
                                      "render.yaml",
                                      "scripts/db-migrate-prod.mjs",
                                      "apps/api/src/static-web.ts",
                                      "apps/api/src/private-beta.test.ts",
                                      "apps/api/src/beta-access.integration.test.ts",
                                      "docs/deployment/private-beta/remediation/sql/01-provision-managed-pg-roles.sql",
                                      "docs/deployment/private-beta/remediation/sql/02-verify-privileges-and-rls.sql",
                                      "docs/deployment/private-beta/remediation/01-preflight-and-baseline.md",
                                      "docs/deployment/private-beta/remediation/09-final-verification-report.md",
                                      "docs/deployment/private-beta/remediation/10-requirements-traceability.md",
                                      "docs/deployment/private-beta/remediation/11-manual-owner-setup-guide.md",
                                      "docs/deployment/private-beta/remediation/12-deployment-and-rollback-runbook.md",
                                      "docs/deployment/private-beta/remediation/13-known-issues-and-final-readiness.md",
                                    ]
                                  : stageId === "07" || stageId === "07-r" || stageId === "07-r2"
                                    ? [
                                        "packages/database/migrations/0006_resource_search.sql",
                                        "packages/shared/src/search-validation.ts",
                                        "packages/database/src/cursor.ts",
                                        "apps/web/src/components/resources/SearchFilterBar.tsx",
                                        "docs/decisions/0018-postgresql-search-and-pagination.md",
                                        "docs/stages/stage-07/01-preflight-assessment.md",
                                        "docs/stages/stage-07/07-performance-and-query-plan-report.md",
                                        "docs/stages/stage-07/09-verification-report.md",
                                        "docs/stages/stage-07/10-requirements-traceability.md",
                                        "docs/stages/stage-07/11-known-issues-and-handover.md",
                                        ...(stageId === "07-r" || stageId === "07-r2"
                                          ? [
                                              "docs/stages/stage-07/12-independent-review-remediation.md",
                                            ]
                                          : []),
                                        ...(stageId === "07-r2"
                                          ? [
                                              "docs/stages/stage-07/13-final-navigation-privacy-correction.md",
                                            ]
                                          : []),
                                      ]
                                    : stageId === "06"
                                      ? [
                                          "docs/stages/stage-06/07-verification-report.md",
                                          "docs/stages/stage-06/08-requirements-traceability.md",
                                          "docs/stages/stage-06/09-known-issues-and-handover.md",
                                          "docs/stages/stage-06/12-final-security-handover-and-verification.md",
                                        ]
                                      : null;
      if (!stageRequiredPaths) {
        throw new Error(
          `Unsupported --stage value "${stageId}". Expected: 06 | 07 | 07-r | 07-r2 | 08 | 08-r | 08-r2 | 08-r3 | 09 | 09-r | 09-r2 | 10 | 11 | 11-r | 12 | 12-r | 12-r2 | 13 | 13-r | 13-r2 | 13-1 | 13-1-r | 13-1-r2 | 16 | 16-r | 16-r2 | 17 | 17-r | 17-r2 | 17-r3 | private-beta`,
        );
      }
      const requiredPaths = [...baseRequiredPaths, ...stageRequiredPaths];
      const result = buildAndVerifyReviewArchive({
        repoRoot,
        outputZipPath: path.resolve(outPath),
        requiredPaths,
      });
      console.log(
        JSON.stringify(
          { action: "build", outputZipPath: path.resolve(outPath), ...result },
          null,
          2,
        ),
      );
    } else if (cmd === "verify") {
      const zipPath = args[1];
      if (!zipPath) {
        throw new Error("Usage: node scripts/review-archive.mjs verify <zip-path>");
      }
      const result = verifyZipArchiveFile(path.resolve(zipPath), {
        forbiddenLiterals: loadLocalSecretScanLiterals(repoRoot),
      });
      console.log(
        JSON.stringify({ action: "verify", zipPath: path.resolve(zipPath), ...result }, null, 2),
      );
      if (!result.ok) process.exit(1);
    } else {
      throw new Error(`Unknown command "${cmd}". Expected: build | verify`);
    }
  } catch (err) {
    console.error(`[review-archive] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
