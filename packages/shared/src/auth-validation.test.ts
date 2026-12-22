import { describe, expect, it } from "vitest";
import {
  isValidEmailFormat,
  isValidIanaTimezone,
  normalizeEmail,
  sanitizeReturnPath,
  validateDisplayName,
  validatePasswordPolicy,
} from "./auth-validation.js";

describe("email normalization & validation", () => {
  it("normalizes trim, case, and Unicode NFC", () => {
    expect(normalizeEmail("  Alice.Example+1@EXAMPLE.COM  ")).toBe("alice.example+1@example.com");
    expect(isValidEmailFormat("  Alice@example.com ")).toBe(true);
    expect(isValidEmailFormat("not-an-email")).toBe(false);
    expect(isValidEmailFormat("a@b")).toBe(false);
    expect(isValidEmailFormat(`${"a".repeat(250)}@example.com`)).toBe(false);
  });
});

describe("display name validation", () => {
  it("supports international scripts and rejects empty/control/oversized names", () => {
    expect(validateDisplayName("  आरव शर्मा  ")).toEqual({ valid: true, value: "आरव शर्मा" });
    expect(validateDisplayName("José Núñez")).toEqual({ valid: true, value: "José Núñez" });
    expect(validateDisplayName("   ").valid).toBe(false);
    expect(validateDisplayName("Bad\u0007Name").valid).toBe(false);
    expect(validateDisplayName("a".repeat(121)).valid).toBe(false);
  });
});

describe("password policy", () => {
  it("enforces 15-128 length, allows passphrases with spaces, blocks weak/common values", () => {
    expect(validatePasswordPolicy("short123456789").valid).toBe(false); // 14 chars
    expect(validatePasswordPolicy("a".repeat(15)).valid).toBe(false); // repeated chars
    expect(validatePasswordPolicy("password12345678").valid).toBe(false); // blocklist
    expect(validatePasswordPolicy("bad\0password123456").valid).toBe(false); // NUL byte
    expect(validatePasswordPolicy("x".repeat(129)).valid).toBe(false); // > 128 chars

    expect(validatePasswordPolicy("correct maple river cloud").valid).toBe(true);
    expect(validatePasswordPolicy("1234567890abcde").valid).toBe(true); // 15 chars, no composition rule
    expect(
      validatePasswordPolicy("k".repeat(128) === "" ? "" : `k${"m".repeat(60)}${"z".repeat(67)}`)
        .valid,
    ).toBe(true); // 128 chars
  });
});

describe("IANA timezone validation", () => {
  it("accepts valid IANA zones and legacy aliases and rejects garbage", () => {
    expect(isValidIanaTimezone("UTC")).toBe(true);
    expect(isValidIanaTimezone("Asia/Kolkata")).toBe(true);
    expect(isValidIanaTimezone("Asia/Calcutta")).toBe(true);
    expect(isValidIanaTimezone("America/New_York")).toBe(true);
    expect(isValidIanaTimezone("Invalid/Zone")).toBe(false);
    expect(isValidIanaTimezone("UTC; DROP TABLE")).toBe(false);
    expect(isValidIanaTimezone("")).toBe(false);
  });
});

describe("sanitizeReturnPath open-redirect defenses", () => {
  it("allows safe relative internal paths (with query & fragment) and blocks all bypasses", () => {
    // Valid internal paths, query strings, and fragments preserved.
    expect(sanitizeReturnPath("/settings/profile")).toBe("/settings/profile");
    expect(sanitizeReturnPath("/verify-email?verified=true")).toBe("/verify-email?verified=true");
    expect(sanitizeReturnPath("/reset-password?step=2#confirm")).toBe(
      "/reset-password?step=2#confirm",
    );

    // External, protocol-relative, backslash, dot-segment -> //, control chars,
    // encoded separators, userinfo ambiguity, and malformed inputs.
    const unsafe = [
      null,
      undefined,
      "",
      "   ",
      "//evil.example/phish",
      "///evil.example/phish",
      "https://evil.example/phish",
      "http://app.example@evil.example/phish",
      "javascript:alert(1)",
      "/\\evil.example",
      "/a\\b",
      "/.//evil.example/phish",
      "/a/..//evil.example/phish",
      "/%2f/evil.example",
      "/%5cevil.example",
      "/%2e%2e//evil.example",
      "/ok%00evil",
      "/bad\r\npath",
      "/bad\tpath",
      "/bad\x7fpath",
      "settings/profile",
    ];
    for (const candidate of unsafe) {
      expect(sanitizeReturnPath(candidate, "/app"), `input=${JSON.stringify(candidate)}`).toBe(
        "/app",
      );
    }

    // Invalid fallback itself degrades safely to "/app".
    expect(sanitizeReturnPath("https://evil.example", "//evil.example")).toBe("/app");
    expect(sanitizeReturnPath("https://evil.example", "/.//evil.example")).toBe("/app");
  });
});
