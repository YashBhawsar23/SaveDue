import { randomUUID } from "node:crypto";
import { it, expect } from "vitest";
import {
  bulkRequest,
  dictionaryName,
  privateNote,
  updateResourceRequestSchema,
  createResourceRequestSchema,
  resourceSummarySchema,
} from "./index.js";
it.each(["", " ", "\u0000", "\u202e", "\ud800", "\u200b", "\ufe0f", "\t", "\u2066", "\u0085"])(
  "rejects control or invisible input %j",
  (value) => {
    expect(dictionaryName(value, "tags")).toBeNull();
    expect(privateNote.safeParse(value).success).toBe(false);
  },
);
it("normalises display and keys, bounds raw and expanded Unicode", () => {
  expect(dictionaryName(" E\u0301 ", "tags")).toEqual({ name: "É", key: "é" });
  for (const s of ["नौकरी", "👨‍👩‍👦", "React JS", "ReactJS"])
    expect(dictionaryName(s, "tags")?.key).toBe(s.toLowerCase());
  expect(dictionaryName(" REACT ", "tags")?.key).toBe(dictionaryName("React", "tags")?.key);
  expect(dictionaryName("İ".repeat(26), "tags")).toBeNull();
  for (const kind of ["categories", "tags"] as const) {
    const s = "😀".repeat(kind === "categories" ? 80 : 50);
    expect(dictionaryName(s, kind)?.name).toBe(s);
    expect(dictionaryName(s + " ", kind)).toBeNull();
  }
  expect(privateNote.parse(" \na\t ")).toBe(" \na\t ");
  expect(privateNote.safeParse("😀".repeat(5000)).success).toBe(true);
  expect(privateNote.safeParse("😀".repeat(5001)).success).toBe(false);
});
it("strict organisation fields and summary projection", () => {
  const id = randomUUID(),
    url = "https://example.org";
  for (const extra of [
    { userId: id },
    { tagIds: [id, id.toUpperCase()] },
    { categoryId: "bad" },
    { tagIds: Array.from({ length: 21 }, () => randomUUID()) },
    { note: " " },
    { normalisedName: "a" },
  ])
    expect(createResourceRequestSchema.safeParse({ url, ...extra }).success).toBe(false);
  for (const data of [{ note: null }, { categoryId: null }, { tagIds: [] }]) {
    const input = { expectedVersion: 1, ...data };
    expect(updateResourceRequestSchema.parse(input)).toEqual(input);
  }
  expect(resourceSummarySchema.shape).not.toHaveProperty("note");
});
it("bounded discriminated bulk actions", () => {
  const items = Array.from({ length: 50 }, () => ({
    resourceId: randomUUID(),
    expectedVersion: 1,
  }));
  expect(bulkRequest.safeParse({ action: "archive", items }).success).toBe(true);
  for (const patch of [
    { items: [] },
    { items: [...items, items[0]] },
    { items: [items[0], items[0]] },
    { action: "add-tags", tagIds: [] },
    { action: "remove-tags" },
    { action: "set-category" },
    { action: "all" },
    { userId: "*" },
    { items: [{ resourceId: "*", expectedVersion: 1 }] },
  ])
    expect(bulkRequest.safeParse({ action: "delete", items, ...patch }).success).toBe(false);
});
