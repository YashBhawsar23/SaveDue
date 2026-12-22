const ISO_MS_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface DecodedResourceCursor {
  createdAt: Date;
  id: string;
}

/**
 * Encodes a lossless millisecond-precision keyset cursor (`created_at DESC, id DESC`).
 */
export function encodeResourceCursor(input: { createdAt: Date; id: string }): string {
  const payload = JSON.stringify({
    c: input.createdAt.toISOString(),
    i: input.id,
  });
  return Buffer.from(payload, "utf8").toString("base64url");
}

/**
 * Strictly validates an untrusted pagination cursor.
 * Never grants authorisation; only constrains keyset ordering for the authenticated owner.
 */
export function decodeResourceCursor(raw: string): DecodedResourceCursor | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 512) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(trimmed)) return null;

  try {
    const json = Buffer.from(trimmed, "base64url").toString("utf8");
    const parsed = JSON.parse(json) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const keys = Object.keys(parsed);
    if (keys.length !== 2 || !("c" in parsed) || !("i" in parsed)) return null;

    const c = parsed.c;
    const i = parsed.i;
    if (typeof c !== "string" || !ISO_MS_PATTERN.test(c)) return null;
    if (typeof i !== "string" || !UUID_PATTERN.test(i)) return null;

    const createdAt = new Date(c);
    if (!Number.isFinite(createdAt.getTime()) || createdAt.toISOString() !== c) {
      return null;
    }

    return { createdAt, id: i.toLowerCase() };
  } catch {
    return null;
  }
}
