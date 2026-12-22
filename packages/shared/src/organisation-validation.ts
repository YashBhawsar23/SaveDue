import { utf8ByteLength } from "./resource-url.js";

export const MAX_TAGS_PER_RESOURCE = 20;
export const MAX_BULK_RESOURCES = 50;
export const CATEGORY_NAME_MAX = 80;
export const TAG_NAME_MAX = 50;
export const NOTE_MAX_CODE_POINTS = 5000;
export const NOTE_MAX_BYTES = 20_000;

export type Dictionary = "categories" | "tags";

const visible = /[^\p{White_Space}\p{Default_Ignorable_Code_Point}\p{Cf}\p{M}]/u;

export function validOrganisationText(s: string, max: number, multiline = false): boolean {
  return (
    s.length <= 2 * max &&
    [...s].length <= max &&
    utf8ByteLength(s) <= 4 * max &&
    !/[\p{Cs}\p{Bidi_Control}]/u.test(s) &&
    visible.test(s) &&
    !/\p{Cc}/u.test(multiline ? s.replace(/[\r\n\t]/g, "") : s) &&
    (multiline || !/[\p{Zl}\p{Zp}]/u.test(s))
  );
}

export function dictionaryName(
  raw: string,
  kind: Dictionary,
): { name: string; key: string } | null {
  const max = kind === "categories" ? CATEGORY_NAME_MAX : TAG_NAME_MAX;
  const name = raw.trim().normalize("NFC");
  const key = name.toLowerCase().normalize("NFC");
  if (![raw, name, key].every((s) => validOrganisationText(s, max))) return null;
  return { name, key };
}

export function validateNoteText(raw: string): string | null {
  if (!validOrganisationText(raw, NOTE_MAX_CODE_POINTS, true)) return null;
  return raw;
}

export function countCodePoints(s: string): number {
  return [...s].length;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}
