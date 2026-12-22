import { z } from "zod";
import {
  MAX_BULK_RESOURCES,
  MAX_TAGS_PER_RESOURCE,
  dictionaryName,
  validOrganisationText,
  type Dictionary,
} from "./organisation-validation.js";

export {
  CATEGORY_NAME_MAX,
  MAX_BULK_RESOURCES,
  MAX_TAGS_PER_RESOURCE,
  NOTE_MAX_BYTES,
  NOTE_MAX_CODE_POINTS,
  TAG_NAME_MAX,
  countCodePoints,
  dictionaryName,
  isUuid,
  validOrganisationText,
  validateNoteText,
  type Dictionary,
} from "./organisation-validation.js";

export function nameSchema(kind: Dictionary) {
  return z
    .string()
    .refine((v) => dictionaryName(v, kind) !== null, "Invalid name")
    .describe(kind === "categories" ? "1–80 Unicode code points" : "1–50 Unicode code points");
}
export const dictionaryResponse = z.object({
  id: z.uuid(),
  name: z.string(),
  version: z.int().positive(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export const privateNote = z
  .string()
  .refine((s) => validOrganisationText(s, 5000, true), "Invalid note")
  .describe("Private plain text, 1–5000 code points, 20000 UTF-8 bytes maximum")
  .nullable();
function ids(min: number) {
  return z
    .array(z.uuid().toLowerCase())
    .min(min)
    .max(MAX_TAGS_PER_RESOURCE)
    .refine((a) => new Set(a).size === a.length, "Duplicate tag");
}
export const organisationFields = {
  categoryId: z.uuid().toLowerCase().nullable().optional(),
  tagIds: ids(0).optional(),
  note: privateNote.optional(),
};
const items = z
  .array(
    z.strictObject({ resourceId: z.uuid().toLowerCase(), expectedVersion: z.int().positive() }),
  )
  .min(1)
  .max(MAX_BULK_RESOURCES)
  .refine((a) => new Set(a.map((x) => x.resourceId)).size === a.length, "Duplicate resource");
export const bulkRequest = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("set-category"),
    items,
    categoryId: z.uuid().toLowerCase().nullable(),
  }),
  z.strictObject({ action: z.literal("add-tags"), items, tagIds: ids(1) }),
  z.strictObject({ action: z.literal("remove-tags"), items, tagIds: ids(1) }),
  z.strictObject({ action: z.literal("archive"), items }),
  z.strictObject({ action: z.literal("restore"), items }),
  z.strictObject({ action: z.literal("delete"), items }),
]);
export type BulkRequest = z.infer<typeof bulkRequest>;
export const bulkResponse = z.object({
  action: z.enum(["set-category", "add-tags", "remove-tags", "archive", "restore", "delete"]),
  requestedCount: z.int(),
  affectedCount: z.int(),
  unchangedCount: z.int(),
});
