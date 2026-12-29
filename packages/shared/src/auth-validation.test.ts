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
  it("enforces 10-128 length, allows passphrases with spaces, blocks weak/common values", () => {
    // Reject < 10 characters and invalid/weak inputs
    expect(validatePasswordPolicy("").valid).toBe(false); // empty
    expect(validatePasswordPolicy("short123").valid).toBe(false); // 8 chars
    expect(validatePasswordPolicy("short1234").valid).toBe(false); // 9 chars
    expect(validatePasswordPolicy(" ".repeat(10)).valid).toBe(false); // whitespace only
    expect(validatePasswordPolicy("a".repeat(10)).valid).toBe(false); // repeated chars (10)
    expect(validatePasswordPolicy("ab".repeat(5)).valid).toBe(false); // 2 unique chars (< 24)
    expect(validatePasswordPolicy("password12345678").valid).toBe(false); // blocklist (16 chars)
    expect(validatePasswordPolicy("bad\0password1234").valid).toBe(false); // NUL byte
    expect(validatePasswordPolicy("x".repeat(129)).valid).toBe(false); // > 128 chars

    // Accept exact boundary and valid >= 10 character passwords (no composition rule)
    expect(validatePasswordPolicy("123456789a").valid).toBe(true); // 10 chars exact minimum
    expect(validatePasswordPolicy("maple12345").valid).toBe(true); // 10 chars lowercase+digits
    expect(validatePasswordPolicy("maple123456").valid).toBe(true); // 11 chars
    expect(validatePasswordPolicy("short123456789").valid).toBe(true); // 14 chars
    expect(validatePasswordPolicy("1234567890abcde").valid).toBe(true); // 15 chars
    expect(validatePasswordPolicy("correct maple river cloud").valid).toBe(true); // > 15 chars passphrase
    expect(validatePasswordPolicy(`k${"m".repeat(60)}${"z".repeat(67)}`).valid).toBe(true); // 128 chars exact max

    // Verify error message references the 10-character minimum
    const nineRes = validatePasswordPolicy("short1234");
    expect(nineRes.valid).toBe(false);
    if (!nineRes.valid) {
      expect(nineRes.error).toBe("Password must be at least 10 characters long.");
    }
  });

  it("rejects the expanded curated weak-password blocklist including 10-14 char and SaveDue-specific choices", () => {
    // Independently identified weak passwords
    for (const weak of [
      "1234567890",
      "abcdefghij",
      "password123",
      "qwerty12345",
      "12345678901234",
      // Case and surrounding-whitespace variations
      "Password123",
      "QWERTY12345",
      "  AbCdEfGhIj  ",
      "SaveDue123",
      "SAVEDUE2026",
      // Additional curated categories
      "0987654321",
      "qwertyuiop12",
      "admin12345",
      "welcome1234",
      "letmein1234",
      "saveduepassword",
      "saved-resources",
    ]) {
      const res = validatePasswordPolicy(weak);
      expect(res.valid, `expected blocked: ${weak}`).toBe(false);
    }

    // Complete-match semantics: non-blocked passwords containing blocked substrings remain accepted
    expect(validatePasswordPolicy("kestrel-password123-harbor").valid).toBe(true);
    expect(validatePasswordPolicy("pinecone-qwerty12345-moss").valid).toBe(true);
    // Strong non-blocked 10-character passwords remain accepted
    expect(validatePasswordPolicy("k9!mQp2#xR").valid).toBe(true);
    expect(validatePasswordPolicy("flint83oak").valid).toBe(true);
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
