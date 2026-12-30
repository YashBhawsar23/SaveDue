import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXTENSION_DIR = path.join(REPO_ROOT, "apps", "extension");
const DEFAULT_DIST_IN = path.join(EXTENSION_DIR, "dist");
const DEFAULT_OUT_ROOT = path.join(REPO_ROOT, "dist");
const CANONICAL_PRODUCTION_ORIGIN = "https://savedue.online";
const MAX_TOTAL_UNCOMPRESSED_BYTES = 500 * 1024;
const ALLOWED_PERMISSIONS = new Set(["activeTab", "contextMenus"]);
const FORBIDDEN_EXTENSIONS = [".map", ".env", ".pem", ".key", ".p12", ".pfx", ".zip", ".log"];
const FORBIDDEN_NAME_PARTS = ["node_modules", ".env", ".ds_store", "thumbs.db"];
const FORBIDDEN_TEXT_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:127\.0\.0\.1|localhost)(?::[0-9]{2,5})?\b/i,
  /\[::1\](?::[0-9]{2,5})?/,
  /\bhttp:\/\/savedue\.online\b/i,
  /\bhttps?:\/\/www\.savedue\.online\b/i,
  /\bDATABASE_URL\b/,
  /\bBREVO_API_KEY\b/,
  /\bGROQ_API_KEY\b/,
  /\bBETTER_AUTH_SECRET\b/,
];

// Any embedded capture-origin string in compiled JS must match the exact canonical origin.
const EMBEDDED_ORIGIN_RE = /https?:\/\/[a-zA-Z0-9.-]+(?::\d+)?/g;
const ALLOWED_NON_TARGET_ORIGINS = new Set([
  CANONICAL_PRODUCTION_ORIGIN,
  // Standard hostnames referenced solely inside the shared URL-validator blocklist
  "https://savedue.invalid",
]);

function collectFiles(rootDir) {
  const results = [];
  const stack = [rootDir];
  while (stack.length > 0) {
    const dir = stack.pop();
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        throw new Error(`Forbidden symbolic link inside extension build: "${entry.name}".`);
      }
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile()) {
        const rel = path.relative(rootDir, fullPath).split(path.sep).join("/");
        results.push(rel);
      }
    }
  }
  return results.sort();
}

export function validateExtensionManifest(manifest) {
  const errors = [];
  if (manifest.manifest_version !== 3) {
    errors.push(`Expected manifest_version 3, got ${String(manifest.manifest_version)}.`);
  }
  if (typeof manifest.version !== "string" || !/^\d+\.\d+\.\d+$/.test(manifest.version)) {
    errors.push(`Invalid manifest version "${String(manifest.version)}".`);
  }
  const perms = Array.isArray(manifest.permissions) ? manifest.permissions : [];
  for (const p of perms) {
    if (!ALLOWED_PERMISSIONS.has(p)) {
      errors.push(`Disallowed extension permission "${String(p)}".`);
    }
  }
  if (manifest.host_permissions && manifest.host_permissions.length > 0) {
    errors.push("Extension must not declare host_permissions.");
  }
  if (manifest.optional_host_permissions && manifest.optional_host_permissions.length > 0) {
    errors.push("Extension must not declare optional_host_permissions.");
  }
  if (manifest.content_scripts && manifest.content_scripts.length > 0) {
    errors.push("Extension must not declare content_scripts.");
  }
  const csp = manifest.content_security_policy?.extension_pages ?? "";
  if (
    !csp.includes("script-src 'self'") ||
    !csp.includes("object-src 'none'") ||
    !csp.includes("connect-src 'none'")
  ) {
    errors.push("Extension CSP is missing mandatory restrictive directives.");
  }
  return errors;
}

/**
 * Validates an exact set of extension build files (`Map<relativePath, Buffer>`)
 * for production release safety: manifest permissions/CSP, canonical destination
 * origin (`https://savedue.online`), zero loopback/non-canonical origins, zero
 * secrets, zero local paths, and <= 500 KB uncompressed size.
 */
export function verifyProductionExtensionFiles(fileMap, expectedVersion) {
  const entries = Array.from(fileMap.keys()).sort();
  if (!fileMap.has("manifest.json")) {
    throw new Error('Extension build is missing required root file "manifest.json".');
  }

  const manifest = JSON.parse(fileMap.get("manifest.json").toString("utf8"));
  const manifestErrors = validateExtensionManifest(manifest);
  if (manifestErrors.length > 0) {
    throw new Error(`Extension manifest validation failed: ${manifestErrors.join(" ")}`);
  }
  if (expectedVersion && manifest.version !== expectedVersion) {
    throw new Error(
      `Version mismatch between package.json (${expectedVersion}) and manifest.json (${manifest.version}).`,
    );
  }

  let totalBytes = 0;
  let foundCanonicalOrigin = false;

  for (const rel of entries) {
    const lower = rel.toLowerCase();
    const base = path.posix.basename(lower);
    if (FORBIDDEN_NAME_PARTS.some((part) => lower.includes(part))) {
      throw new Error(`Forbidden file path inside extension package: "${rel}".`);
    }
    if (FORBIDDEN_EXTENSIONS.some((ext) => base.endsWith(ext))) {
      throw new Error(`Forbidden file extension inside extension package: "${rel}".`);
    }
    const buf = fileMap.get(rel);
    totalBytes += buf.byteLength;

    if (/\.(js|mjs|css|html|json)$/.test(base)) {
      const text = buf.toString("utf8");
      if (text.includes(CANONICAL_PRODUCTION_ORIGIN)) {
        foundCanonicalOrigin = true;
      }
      for (const pattern of FORBIDDEN_TEXT_PATTERNS) {
        if (pattern.test(text)) {
          throw new Error(`Forbidden content matched ${pattern} inside "${rel}".`);
        }
      }
      if (/\.(js|mjs)$/.test(base)) {
        const origins = text.match(EMBEDDED_ORIGIN_RE) ?? [];
        for (const foundOrigin of origins) {
          if (!ALLOWED_NON_TARGET_ORIGINS.has(foundOrigin)) {
            throw new Error(
              `Non-canonical origin "${foundOrigin}" found inside compiled file "${rel}". ` +
                `Production extension builds must target ${CANONICAL_PRODUCTION_ORIGIN} exclusively.`,
            );
          }
        }
      }
      if (text.includes(REPO_ROOT) || /F:\\saved-resources/i.test(text)) {
        throw new Error(`Local filesystem path leaked inside "${rel}".`);
      }
    }
  }

  if (!foundCanonicalOrigin) {
    throw new Error(
      `Canonical production origin "${CANONICAL_PRODUCTION_ORIGIN}" was not found in the compiled extension bundle.`,
    );
  }
  if (totalBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
    throw new Error(
      `Extension uncompressed size (${totalBytes} bytes) exceeds 500 KB budget (${MAX_TOTAL_UNCOMPRESSED_BYTES} bytes).`,
    );
  }

  return { manifest, totalBytes, entries };
}

function readZipEntriesIntoMap(zipPath) {
  const pythonBin = process.platform === "win32" ? "python" : "python3";
  const inspectPy = `
import base64, json, sys, zipfile
with zipfile.ZipFile(sys.argv[1], "r") as zf:
    bad = zf.testzip()
    if bad is not None:
        raise RuntimeError(f"ZIP CRC error in {bad}")
    out = {}
    for name in zf.namelist():
        out[name] = base64.b64encode(zf.read(name)).decode("ascii")
print(json.dumps(out))
`;
  const raw = execFileSync(pythonBin, ["-c", inspectPy, zipPath], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  const parsed = JSON.parse(raw);
  const map = new Map();
  for (const [k, b64] of Object.entries(parsed)) {
    map.set(k, Buffer.from(b64, "base64"));
  }
  return map;
}

export function packageExtension({
  sourceDistDir = DEFAULT_DIST_IN,
  outputRootDir = DEFAULT_OUT_ROOT,
} = {}) {
  const pkg = JSON.parse(fs.readFileSync(path.join(EXTENSION_DIR, "package.json"), "utf8"));
  const version = pkg.version;
  if (!fs.existsSync(sourceDistDir) || !fs.statSync(sourceDistDir).isDirectory()) {
    throw new Error(
      `Compiled extension directory not found at "${sourceDistDir}". Run "npm run build:extension" first.`,
    );
  }

  const files = collectFiles(sourceDistDir);
  const sourceMap = new Map();
  for (const rel of files) {
    sourceMap.set(rel, fs.readFileSync(path.join(sourceDistDir, rel)));
  }

  // Strictly validate compiled source files before creating any release artifact.
  const sourceCheck = verifyProductionExtensionFiles(sourceMap, version);

  // Copy installable directory to `dist/extension/`.
  const outExtDir = path.join(outputRootDir, "extension");
  fs.mkdirSync(outputRootDir, { recursive: true });
  fs.rmSync(outExtDir, { recursive: true, force: true });
  fs.cpSync(sourceDistDir, outExtDir, { recursive: true });

  const zipName = `savedue-extension-v${version}.zip`;
  const zipPath = path.join(outputRootDir, zipName);
  const shaPath = path.join(outputRootDir, `savedue-extension-v${version}.sha256`);

  const pythonBin = process.platform === "win32" ? "python" : "python3";
  const buildPy = `
import json, os, sys, zipfile
src_dir, out_zip = sys.argv[1], sys.argv[2]
files = json.loads(sys.stdin.read())
with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
    for rel in files:
        abs_path = os.path.join(src_dir, *rel.split("/"))
        with open(abs_path, "rb") as f:
            data = f.read()
        info = zipfile.ZipInfo(rel, date_time=(1980, 1, 1, 0, 0, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        info.external_attr = 0o100644 << 16
        zf.writestr(info, data)
`;
  execFileSync(pythonBin, ["-c", buildPy, outExtDir, zipPath], {
    input: JSON.stringify(sourceCheck.entries),
    encoding: "utf8",
  });

  // Independently reopen the finished ZIP and re-verify every entry and embedded origin.
  const zipMap = readZipEntriesIntoMap(zipPath);
  const zipCheck = verifyProductionExtensionFiles(zipMap, version);

  const zipBuf = fs.readFileSync(zipPath);
  const sha256 = crypto.createHash("sha256").update(zipBuf).digest("hex");
  fs.writeFileSync(shaPath, `${sha256}  ${zipName}\n`, "utf8");

  return {
    version,
    targetOrigin: CANONICAL_PRODUCTION_ORIGIN,
    extensionDir: outExtDir,
    zipPath,
    shaPath,
    zipName,
    entryCount: zipCheck.entries.length,
    entries: zipCheck.entries,
    uncompressedBytes: zipCheck.totalBytes,
    zipBytes: zipBuf.byteLength,
    sha256,
  };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
) {
  const result = packageExtension();
  console.log(JSON.stringify(result, null, 2));
}
