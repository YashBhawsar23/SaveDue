import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXTENSION_DIR = path.join(REPO_ROOT, "apps", "extension");
const DEFAULT_DIST_IN = path.join(EXTENSION_DIR, "dist");
const DEFAULT_OUT_ROOT = path.join(REPO_ROOT, "dist");
const MAX_TOTAL_UNCOMPRESSED_BYTES = 500 * 1024;
const ALLOWED_PERMISSIONS = new Set(["activeTab", "contextMenus"]);
const FORBIDDEN_EXTENSIONS = [".map", ".env", ".pem", ".key", ".p12", ".pfx", ".zip", ".log"];
const FORBIDDEN_NAME_PARTS = ["node_modules", ".env", ".ds_store", "thumbs.db"];
const FORBIDDEN_TEXT_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:127\.0\.0\.1|localhost):[0-9]{2,5}\b/,
  /\bDATABASE_URL\b/,
  /\bBREVO_API_KEY\b/,
  /\bGROQ_API_KEY\b/,
  /\bBETTER_AUTH_SECRET\b/,
];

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

export function packageExtension({
  sourceDistDir = DEFAULT_DIST_IN,
  outputRootDir = DEFAULT_OUT_ROOT,
  allowDevOrigin = false,
} = {}) {
  const pkg = JSON.parse(fs.readFileSync(path.join(EXTENSION_DIR, "package.json"), "utf8"));
  const version = pkg.version;
  if (!fs.existsSync(sourceDistDir) || !fs.statSync(sourceDistDir).isDirectory()) {
    throw new Error(
      `Compiled extension directory not found at "${sourceDistDir}". Run "npm run build:extension" first.`,
    );
  }

  const files = collectFiles(sourceDistDir);
  if (!files.includes("manifest.json")) {
    throw new Error('Extension build is missing required root file "manifest.json".');
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(sourceDistDir, "manifest.json"), "utf8"));
  const manifestErrors = validateExtensionManifest(manifest);
  if (manifestErrors.length > 0) {
    throw new Error(`Extension manifest validation failed: ${manifestErrors.join(" ")}`);
  }
  if (manifest.version !== version) {
    throw new Error(
      `Version mismatch between package.json (${version}) and manifest.json (${manifest.version}).`,
    );
  }

  let totalBytes = 0;
  for (const rel of files) {
    const lower = rel.toLowerCase();
    const base = path.posix.basename(lower);
    if (FORBIDDEN_NAME_PARTS.some((part) => lower.includes(part))) {
      throw new Error(`Forbidden file path inside extension package: "${rel}".`);
    }
    if (FORBIDDEN_EXTENSIONS.some((ext) => base.endsWith(ext))) {
      throw new Error(`Forbidden file extension inside extension package: "${rel}".`);
    }
    const abs = path.join(sourceDistDir, rel);
    const buf = fs.readFileSync(abs);
    totalBytes += buf.byteLength;

    if (/\.(js|mjs|css|html|json)$/.test(base)) {
      const text = buf.toString("utf8");
      for (const pattern of FORBIDDEN_TEXT_PATTERNS) {
        if (allowDevOrigin && pattern.source.includes("127\\.0\\.0\\.1")) continue;
        if (pattern.test(text)) {
          throw new Error(`Forbidden content matched ${pattern} inside "${rel}".`);
        }
      }
      if (text.includes(REPO_ROOT) || /F:\\saved-resources/i.test(text)) {
        throw new Error(`Local filesystem path leaked inside "${rel}".`);
      }
    }
  }

  if (totalBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
    throw new Error(
      `Extension uncompressed size (${totalBytes} bytes) exceeds 500 KB budget (${MAX_TOTAL_UNCOMPRESSED_BYTES} bytes).`,
    );
  }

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
with zipfile.ZipFile(out_zip, "r") as zf:
    bad = zf.testzip()
    if bad is not None:
        raise RuntimeError(f"ZIP CRC error in {bad}")
    names = zf.namelist()
print(json.dumps({"entries": names}))
`;
  const raw = execFileSync(pythonBin, ["-c", buildPy, outExtDir, zipPath], {
    input: JSON.stringify(files),
    encoding: "utf8",
  });
  const parsed = JSON.parse(raw);
  const zipBuf = fs.readFileSync(zipPath);
  const sha256 = crypto.createHash("sha256").update(zipBuf).digest("hex");
  fs.writeFileSync(shaPath, `${sha256}  ${zipName}\n`, "utf8");

  return {
    version,
    extensionDir: outExtDir,
    zipPath,
    shaPath,
    zipName,
    entryCount: parsed.entries.length,
    entries: parsed.entries,
    uncompressedBytes: totalBytes,
    zipBytes: zipBuf.byteLength,
    sha256,
  };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
) {
  const allowDevOrigin = process.argv.includes("--allow-dev-origin");
  const result = packageExtension({ allowDevOrigin });
  console.log(JSON.stringify(result, null, 2));
}
