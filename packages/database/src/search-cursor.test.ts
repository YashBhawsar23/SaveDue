import { describe, expect, it } from "vitest";
import {
  computeSearchContextFingerprint,
  decodeDictionaryCursor,
  decodeResourceCursor,
  encodeResourceCursor,
} from "./cursor.js";

const ID = "11111111-1111-4111-8111-111111111111";
const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const TS = new Date("2026-06-15T12:34:56.789Z");

function fp(overrides: Partial<Parameters<typeof computeSearchContextFingerprint>[0]> = {}) {
  return computeSearchContextFingerprint({
    userId: USER_A,
    q: "",
    categoryId: null,
    tagIds: [],
    status: null,
    isFavourite: null,
    processingStatus: null,
    savedFrom: null,
    savedTo: null,
    timezone: "UTC",
    sort: "newest",
    ...overrides,
  });
}

describe("Stage 07 versioned resource cursor", () => {
  it("supports legacy v1 cursor only for default unfiltered newest-first pagination", () => {
    const v1 = encodeResourceCursor({ createdAt: TS, id: ID });
    const defaultFp = fp();
    expect(
      decodeResourceCursor(v1, { sort: "newest", fingerprint: defaultFp, allowLegacyV1: true }),
    ).toEqual({ version: 1, sort: "newest", createdAt: TS, id: ID });
    expect(
      decodeResourceCursor(v1, { sort: "newest", fingerprint: defaultFp, allowLegacyV1: false }),
    ).toBeNull();
    expect(
      decodeResourceCursor(v1, {
        sort: "oldest",
        fingerprint: fp({ sort: "oldest" }),
        allowLegacyV1: true,
      }),
    ).toBeNull();
  });

  it("binds v2 cursors to owner, search text, filters, date/timezone, and sort order without embedding raw q", () => {
    const f1 = fp({ q: "private-salary-note", sort: "updated" });
    const f2 = fp({ q: "other", sort: "updated" });
    const fOtherUser = fp({ userId: USER_B, q: "private-salary-note", sort: "updated" });

    const cursor = encodeResourceCursor({
      sort: "updated",
      fingerprint: f1,
      updatedAt: TS,
      id: ID,
    });
    const decodedJson = Buffer.from(cursor, "base64url").toString("utf8");
    expect(decodedJson).not.toContain("private-salary-note");

    expect(
      decodeResourceCursor(cursor, { sort: "updated", fingerprint: f1, allowLegacyV1: false }),
    ).toEqual({ version: 2, sort: "updated", fingerprint: f1, updatedAt: TS, id: ID });
    expect(
      decodeResourceCursor(cursor, { sort: "updated", fingerprint: f2, allowLegacyV1: false }),
    ).toBeNull();
    expect(
      decodeResourceCursor(cursor, {
        sort: "updated",
        fingerprint: fOtherUser,
        allowLegacyV1: false,
      }),
    ).toBeNull();
    expect(
      decodeResourceCursor(cursor, { sort: "newest", fingerprint: f1, allowLegacyV1: false }),
    ).toBeNull();
  });

  it("encodes lossless title-sort cursors using anchor ID only (zero raw title/URL text)", () => {
    const f = fp({ sort: "title-asc" });
    const cursor = encodeResourceCursor({ sort: "title-asc", fingerprint: f, id: ID });
    expect(
      decodeResourceCursor(cursor, { sort: "title-asc", fingerprint: f, allowLegacyV1: false }),
    ).toEqual({ version: 2, sort: "title-asc", fingerprint: f, id: ID });
    expect(cursor.length).toBeLessThan(120);
  });

  it("rejects malformed, tampered, unsupported-version, and oversized cursors", () => {
    const f = fp();
    expect(
      decodeResourceCursor("", { sort: "newest", fingerprint: f, allowLegacyV1: true }),
    ).toBeNull();
    expect(
      decodeResourceCursor("a".repeat(513), {
        sort: "newest",
        fingerprint: f,
        allowLegacyV1: true,
      }),
    ).toBeNull();
    expect(
      decodeResourceCursor("not+valid!base64", {
        sort: "newest",
        fingerprint: f,
        allowLegacyV1: true,
      }),
    ).toBeNull();
    const badVer = Buffer.from(JSON.stringify({ v: 99, f, c: TS.toISOString(), i: ID })).toString(
      "base64url",
    );
    expect(
      decodeResourceCursor(badVer, { sort: "newest", fingerprint: f, allowLegacyV1: true }),
    ).toBeNull();
  });

  it("decodeDictionaryCursor accepts only legacy v1 timestamp cursors and rejects v2 resource cursors", () => {
    const f = fp();
    const v1 = encodeResourceCursor({ createdAt: TS, id: ID });
    const v2Newest = encodeResourceCursor({
      sort: "newest",
      fingerprint: f,
      createdAt: TS,
      id: ID,
    });
    const v2Updated = encodeResourceCursor({
      sort: "updated",
      fingerprint: f,
      updatedAt: TS,
      id: ID,
    });
    const v2Title = encodeResourceCursor({ sort: "title-asc", fingerprint: f, id: ID });

    expect(decodeDictionaryCursor(v1)).toEqual({
      version: 1,
      sort: "newest",
      createdAt: TS,
      id: ID,
    });
    expect(decodeDictionaryCursor(v2Newest)).toBeNull();
    expect(decodeDictionaryCursor(v2Updated)).toBeNull();
    expect(decodeDictionaryCursor(v2Title)).toBeNull();
    expect(decodeDictionaryCursor("not-valid")).toBeNull();
  });
});
