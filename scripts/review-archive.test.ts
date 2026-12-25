import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ALLOWED_ENV_TEMPLATES,
  validateArchiveEntries,
  validateArchiveEntryPath,
  verifyZipArchiveFile,
} from "./review-archive.mjs";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("FIX-S6R3-01 — review archive exclusion & validation guard", () => {
  it("rejects root, nested, mixed-case, and variant non-allowlisted environment files", () => {
    const forbidden = [
      ".env",
      ".env.admin",
      ".ENV.ADMIN",
      ".Env.Admin",
      "apps/api/.env.admin",
      "apps\\api\\.env.admin",
      "nested/deep/.env.local",
      ".env.production",
      ".env.staging",
      ".env.backup",
      ".env.migrate",
      ".env.test",
      ".env.worker",
      ".env.example.local",
      ".env.admin.example.bak",
      "packages/database/.ENV",
    ];
    for (const candidate of forbidden) {
      const res = validateArchiveEntryPath(candidate);
      expect(res.ok, `Expected rejection for "${candidate}"`).toBe(false);
    }
  });

  it("rejects nested sensitive directories, private keys, credentials, dumps, logs, and archives", () => {
    const forbidden = [
      ".local/pg-admin-password",
      ".LOCAL/pgdata/PG_VERSION",
      "some/dir/pgdata/base/123",
      "apps/api/outbox/verify.json",
      "docs/outbox/msg.json",
      ".git/config",
      "node_modules/pkg/index.js",
      "apps/web/dist/index.html",
      "coverage/lcov.info",
      "test-results/error.md",
      "playwright-report/index.html",
      "certs/server.key",
      "certs/server.pem",
      "certs/bundle.p12",
      "backups/db.dump",
      "backups/db.pgdump",
      "logs/api.log",
      "old-review.zip",
      "secrets/pg-admin-password",
      "home/.pgpass",
    ];
    for (const candidate of forbidden) {
      const res = validateArchiveEntryPath(candidate);
      expect(res.ok, `Expected rejection for "${candidate}"`).toBe(false);
    }
  });

  it("rejects unsafe traversal, absolute paths, drive letters, control chars, and case-insensitive duplicates", () => {
    const unsafe = [
      "../secret.txt",
      "docs/../../.env.admin",
      "/etc/passwd",
      "\\windows\\system32\\config",
      "C:\\saved-resources\\.env.admin",
      "C:/saved-resources/README.md",
      "apps//api/src/app.ts",
      "apps/api/./src/app.ts",
      "apps/api/",
      "apps/api/file\0.ts",
      "",
    ];
    for (const candidate of unsafe) {
      const res = validateArchiveEntryPath(candidate);
      expect(res.ok, `Expected rejection for "${candidate}"`).toBe(false);
    }

    const dupCheck = validateArchiveEntries(["README.md", "readme.md"]);
    expect(dupCheck.ok).toBe(false);
    expect(dupCheck.errors[0]?.reason).toMatch(/duplicate/i);
  });

  it("accepts the four approved environment templates and legitimate project dotfiles/screenshots", () => {
    const allowed = [
      ...ALLOWED_ENV_TEMPLATES,
      ".gitignore",
      ".gitattributes",
      ".nvmrc",
      ".prettierrc.json",
      ".prettierignore",
      ".github/workflows/ci.yml",
      "docs/stages/stage-06/screenshots/04-library-desktop.png",
      "apps/web/src/auth-context.tsx",
      "scripts/review-archive.mjs",
    ];
    const check = validateArchiveEntries(allowed);
    expect(check.ok).toBe(true);
    expect(check.errors).toEqual([]);
  });

  it("independently catches forbidden entries and secret literals inside a finished synthetic ZIP", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sr-archive-test-"));
    tempDirs.push(dir);
    const badZip = path.join(dir, "synthetic-bad.zip");
    const secretZip = path.join(dir, "synthetic-secret.zip");
    const goodZip = path.join(dir, "synthetic-good.zip");
    const fakeLiteral = "SYNTHETIC_NOT_A_REAL_SECRET_9f8e7d6c5b";
    const py = process.platform === "win32" ? "python" : "python3";

    execFileSync(
      py,
      [
        "-c",
        `
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], "w") as z:
    z.writestr("README.md", "ok")
    z.writestr(".env.admin", "ADMIN_DATABASE_URL=synthetic")
with zipfile.ZipFile(sys.argv[2], "w") as z:
    z.writestr("README.md", "leaked " + sys.argv[4])
with zipfile.ZipFile(sys.argv[3], "w") as z:
    z.writestr("README.md", "clean project")
    z.writestr(".env.example", "DATABASE_URL=")
    z.writestr(".env.admin.example", "ADMIN_DATABASE_URL=")
`,
        badZip,
        secretZip,
        goodZip,
        fakeLiteral,
      ],
      { encoding: "utf8" },
    );

    const badRes = verifyZipArchiveFile(badZip);
    expect(badRes.ok).toBe(false);
    expect(badRes.errors.some((e) => e.entry === ".env.admin")).toBe(true);

    const secretRes = verifyZipArchiveFile(secretZip, { forbiddenLiterals: [fakeLiteral] });
    expect(secretRes.ok).toBe(false);
    expect(secretRes.contentHitCount).toBe(1);

    const goodRes = verifyZipArchiveFile(goodZip, {
      forbiddenLiterals: [fakeLiteral],
      requiredPaths: ["README.md", ".env.example", ".env.admin.example"],
    });
    expect(goodRes.ok).toBe(true);
    expect(goodRes.contentHitCount).toBe(0);
    expect(goodRes.envTemplatesIncluded).toEqual([".env.example", ".env.admin.example"]);
  });
});
