import { randomUUID } from "node:crypto";
import { decodeResourceCursor, encodeResourceCursor } from "@saved-resources/database";
import { describe, expect, it } from "vitest";
import { loadApiConfig } from "./config.js";

describe("resource pagination cursor codec", () => {
  it("round-trips lossless millisecond timestamps and UUIDs", () => {
    const id = randomUUID();
    const createdAt = new Date("2026-12-22T05:30:45.123Z");
    const encoded = encodeResourceCursor({ createdAt, id });
    expect(decodeResourceCursor(encoded)).toEqual({
      version: 1,
      sort: "newest",
      createdAt,
      id: id.toLowerCase(),
    });
  });

  it("rejects malformed, oversized, non-canonical, and extra-field cursors", () => {
    const bad = [
      "",
      "   ",
      "not-valid-base64!!!",
      "a".repeat(513),
      Buffer.from("[]").toString("base64url"),
      Buffer.from(JSON.stringify({ c: "2026-12-22T05:30:45Z", i: randomUUID() })).toString(
        "base64url",
      ),
      Buffer.from(JSON.stringify({ c: "2026-12-22T05:30:45.123Z", i: "not-a-uuid" })).toString(
        "base64url",
      ),
      Buffer.from(
        JSON.stringify({ c: "2026-12-22T05:30:45.123Z", i: randomUUID(), userId: "evil" }),
      ).toString("base64url"),
      Buffer.from(JSON.stringify({ c: "2026-02-31T05:30:45.123Z", i: randomUUID() })).toString(
        "base64url",
      ),
    ];
    for (const candidate of bad) {
      expect(decodeResourceCursor(candidate), `cursor=${candidate.slice(0, 32)}`).toBeNull();
    }
  });
});

describe("resource API configuration bounds", () => {
  it("applies conservative zero-cost defaults and rejects out-of-range values", () => {
    const cfg = loadApiConfig({ NODE_ENV: "test" });
    expect(cfg.RESOURCE_QUOTA_PER_USER).toBe(1000);
    expect(cfg.RESOURCE_RATE_LIMIT_WINDOW_SECONDS).toBe(60);
    expect(cfg.RESOURCE_RATE_LIMIT_READ_MAX).toBe(120);
    expect(cfg.RESOURCE_RATE_LIMIT_WRITE_MAX).toBe(60);

    expect(() => loadApiConfig({ NODE_ENV: "test", RESOURCE_QUOTA_PER_USER: "0" })).toThrow(
      /RESOURCE_QUOTA_PER_USER/,
    );
    expect(() => loadApiConfig({ NODE_ENV: "test", RESOURCE_RATE_LIMIT_READ_MAX: "0" })).toThrow(
      /RESOURCE_RATE_LIMIT_READ_MAX/,
    );
    expect(() => loadApiConfig({ NODE_ENV: "test", RESOURCE_RATE_LIMIT_WRITE_MAX: "0" })).toThrow(
      /RESOURCE_RATE_LIMIT_WRITE_MAX/,
    );
  });
});
