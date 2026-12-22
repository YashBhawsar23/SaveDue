import fs from "node:fs";
import path from "node:path";
import { findWorkspaceRoot } from "../packages/shared/dist/env.js";

/**
 * Development-only CLI for inspecting local email outbox messages saved inside
 * ignored `.local/email-outbox/`. Never prints passwords, cookies, or DB URLs.
 *
 * Usage:
 *   node scripts/inspect-outbox.mjs          # Lists metadata only (links redacted)
 *   node scripts/inspect-outbox.mjs --links  # Includes sensitive action links for manual local testing
 *   node scripts/inspect-outbox.mjs --clear  # Deletes all outbox files
 */
const outboxDir = path.join(findWorkspaceRoot(), ".local", "email-outbox");
const showLinks = process.argv.includes("--links");
const clearAll = process.argv.includes("--clear");

if (!fs.existsSync(outboxDir)) {
  console.log("[outbox] No local email outbox directory found.");
  process.exit(0);
}

const files = fs
  .readdirSync(outboxDir)
  .filter((f) => f.endsWith(".json"))
  .sort();

if (clearAll) {
  for (const file of files) {
    fs.unlinkSync(path.join(outboxDir, file));
  }
  console.log(`[outbox] Cleared ${files.length} message(s).`);
  process.exit(0);
}

if (files.length === 0) {
  console.log("[outbox] Outbox is empty.");
  process.exit(0);
}

for (const file of files) {
  const raw = JSON.parse(fs.readFileSync(path.join(outboxDir, file), "utf8"));
  console.log(
    JSON.stringify({
      file,
      kind: raw.kind,
      to: raw.to,
      subject: raw.subject,
      createdAt: raw.createdAt,
      ...(showLinks && raw.actionUrl ? { actionUrl: raw.actionUrl } : {}),
    }),
  );
}
