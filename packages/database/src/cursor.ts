import { createHash } from "node:crypto";
import type { ReminderView } from "@saved-resources/shared/reminders";
import type { ResourceSort } from "@saved-resources/shared/search-validation";

const ISO_MS_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FINGERPRINT_PATTERN = /^[0-9a-f]{16}$/;

export interface SearchContextFingerprintInput {
  userId: string;
  q: string;
  categoryId: string | null;
  tagIds: string[];
  status: string | null;
  isFavourite: boolean | null;
  processingStatus: string | null;
  extractionStatus?: string | null;
  savedFrom: string | null;
  savedTo: string | null;
  timezone: string;
  sort: ResourceSort;
}

/**
 * Computes a deterministic 64-bit SHA-256 fingerprint binding a v2 pagination
 * cursor to the authenticated owner and canonical filter/sort context without
 * embedding raw search text, titles, or URLs inside the cursor.
 */
export function computeSearchContextFingerprint(input: SearchContextFingerprintInput): string {
  const canonical = JSON.stringify([
    "sr-cursor-v2",
    input.userId,
    input.q,
    input.categoryId,
    [...input.tagIds].sort(),
    input.status,
    input.isFavourite,
    input.processingStatus,
    ...(input.extractionStatus ? [input.extractionStatus] : []),
    input.savedFrom,
    input.savedTo,
    input.savedFrom || input.savedTo ? input.timezone : "",
    input.sort,
  ]);
  return createHash("sha256").update(canonical, "utf8").digest("hex").slice(0, 16);
}

export type DecodedResourceCursor =
  | {
      version: 1;
      sort: "newest";
      createdAt: Date;
      id: string;
    }
  | {
      version: 2;
      sort: "newest" | "oldest";
      fingerprint: string;
      createdAt: Date;
      id: string;
    }
  | {
      version: 2;
      sort: "updated";
      fingerprint: string;
      updatedAt: Date;
      id: string;
    }
  | {
      version: 2;
      sort: "title-asc" | "title-desc" | "reminder-asc";
      fingerprint: string;
      id: string;
    };

export type EncodeResourceCursorInput =
  | { createdAt: Date; id: string; fingerprint?: undefined; sort?: "newest" }
  | { sort: "newest" | "oldest"; fingerprint: string; createdAt: Date; id: string }
  | { sort: "updated"; fingerprint: string; updatedAt: Date; id: string }
  | { sort: "title-asc" | "title-desc" | "reminder-asc"; fingerprint: string; id: string };

/**
 * Encodes a lossless keyset cursor.
 * - Legacy v1 format `{ c, i }` is preserved for default unfiltered `newest` pagination.
 * - Versioned v2 format `{ v: 2, f, ... }` binds cursors to the canonical owner/filter/sort
 *   fingerprint. Title sorts use an owner-scoped anchor UUID only (zero raw title/URL text).
 */
export function encodeResourceCursor(input: EncodeResourceCursorInput): string {
  let payload: Record<string, unknown>;
  if (input.fingerprint === undefined) {
    payload = { c: input.createdAt.toISOString(), i: input.id };
  } else if (input.sort === "newest" || input.sort === "oldest") {
    payload = { v: 2, f: input.fingerprint, c: input.createdAt.toISOString(), i: input.id };
  } else if (input.sort === "updated") {
    payload = { v: 2, f: input.fingerprint, u: input.updatedAt.toISOString(), i: input.id };
  } else {
    payload = { v: 2, f: input.fingerprint, i: input.id };
  }
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function parseIsoMs(value: unknown): Date | null {
  if (typeof value !== "string" || !ISO_MS_PATTERN.test(value)) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== value) return null;
  return date;
}

/**
 * Strictly validates an untrusted pagination cursor against the expected sort
 * mode, context fingerprint, and legacy compatibility rules.
 * Never grants authorisation; only constrains keyset ordering for the authenticated owner.
 */
export function decodeResourceCursor(
  raw: string,
  expected?: {
    sort: ResourceSort;
    fingerprint: string;
    allowLegacyV1: boolean;
  },
): DecodedResourceCursor | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 512) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(trimmed)) return null;

  try {
    const json = Buffer.from(trimmed, "base64url").toString("utf8");
    const parsed = JSON.parse(json) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const keys = Object.keys(parsed);

    // Legacy v1 cursor `{ c, i }` (default unfiltered newest-first only).
    if (!("v" in parsed)) {
      if (keys.length !== 2 || !("c" in parsed) || !("i" in parsed)) return null;
      if (expected && (!expected.allowLegacyV1 || expected.sort !== "newest")) {
        return null;
      }
      const createdAt = parseIsoMs(parsed.c);
      if (!createdAt || typeof parsed.i !== "string" || !UUID_PATTERN.test(parsed.i)) {
        return null;
      }
      return { version: 1, sort: "newest", createdAt, id: parsed.i.toLowerCase() };
    }

    // Versioned v2 cursor.
    if (parsed.v !== 2) return null;
    if (typeof parsed.f !== "string" || !FINGERPRINT_PATTERN.test(parsed.f)) return null;
    if (typeof parsed.i !== "string" || !UUID_PATTERN.test(parsed.i)) return null;

    if (expected && parsed.f !== expected.fingerprint) {
      return null;
    }

    const id = parsed.i.toLowerCase();
    const targetSort =
      expected?.sort ??
      (keys.includes("u") ? "updated" : keys.includes("c") ? "newest" : "title-asc");

    if (targetSort === "newest" || targetSort === "oldest") {
      if (keys.length !== 4 || !("c" in parsed)) return null;
      const createdAt = parseIsoMs(parsed.c);
      if (!createdAt) return null;
      return { version: 2, sort: targetSort, fingerprint: parsed.f, createdAt, id };
    }
    if (targetSort === "updated") {
      if (keys.length !== 4 || !("u" in parsed)) return null;
      const updatedAt = parseIsoMs(parsed.u);
      if (!updatedAt) return null;
      return { version: 2, sort: "updated", fingerprint: parsed.f, updatedAt, id };
    }
    if (
      targetSort === "title-asc" ||
      targetSort === "title-desc" ||
      targetSort === "reminder-asc"
    ) {
      if (keys.length !== 3) return null;
      return { version: 2, sort: targetSort, fingerprint: parsed.f, id };
    }

    return null;
  } catch {
    return null;
  }
}

export type DecodedDictionaryCursor = {
  version: 1;
  sort: "newest";
  createdAt: Date;
  id: string;
};

/**
 * Strictly validates a pagination cursor for category and tag dictionary endpoints.
 * Accepts ONLY the legacy v1 timestamp format `{ c, i }` and rejects v2 resource
 * cursors (including title-sort anchor cursors) so incompatible cursors never
 * silently reset dictionary listings to page 1.
 */
export function decodeDictionaryCursor(raw: string): DecodedDictionaryCursor | null {
  const decoded = decodeResourceCursor(raw);
  if (!decoded || decoded.version !== 1) return null;
  return decoded;
}

export interface DecodedReminderCursor {
  view: ReminderView;
  dueAt: Date;
  id: string;
}

/**
 * Encodes a lossless keyset cursor bound to the reminder view (`upcoming` | `overdue`).
 */
export function encodeReminderCursor(input: DecodedReminderCursor): string {
  const payload = { r: 1, vw: input.view, d: input.dueAt.toISOString(), i: input.id };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

/**
 * Strictly validates a reminder list pagination cursor against the requested view.
 */
export function decodeReminderCursor(
  raw: string,
  expectedView: ReminderView,
): DecodedReminderCursor | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 512) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(trimmed)) return null;
  try {
    const json = Buffer.from(trimmed, "base64url").toString("utf8");
    const parsed = JSON.parse(json) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const keys = Object.keys(parsed);
    if (keys.length !== 4 || parsed.r !== 1 || parsed.vw !== expectedView) return null;
    const dueAt = parseIsoMs(parsed.d);
    if (!dueAt || typeof parsed.i !== "string" || !UUID_PATTERN.test(parsed.i)) return null;
    return { view: expectedView, dueAt, id: parsed.i.toLowerCase() };
  } catch {
    return null;
  }
}
