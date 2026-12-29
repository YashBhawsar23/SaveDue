/**
 * Pure, Zod-free, browser-safe authentication and profile validation helpers.
 * Safe to import from `apps/web` without pulling Zod or Node.js modules into bundles.
 */

export const MIN_PASSWORD_LENGTH = 10;
export const MAX_PASSWORD_LENGTH = 128;
export const MAX_DISPLAY_NAME_LENGTH = 120;
export const MAX_EMAIL_LENGTH = 254;
export const MAX_TIMEZONE_LENGTH = 64;
export const ACCOUNT_DELETE_CONFIRMATION = "DELETE";

// Modest curated local blocklist of widely abused and easily guessed passwords/phrases
// (including 10-14 char sequences and obvious SaveDue-specific choices). Zero external
// calls, fully privacy-preserving and zero-cost. Matched as a COMPLETE password after
// trimming and lowercasing — NOT comprehensive breached-password screening.
export const COMMON_WEAK_PASSWORDS = new Set([
  // Existing 15+ character entries (retained)
  "passwordpassword",
  "password1234567",
  "password12345678",
  "123456789012345",
  "1234567890123456",
  "qwertyuiopasdfg",
  "qwertyuiopasdfgh",
  "letmeinletmein1",
  "iloveyouiloveyou",
  "admin1234567890",
  "welcome12345678",
  "changeme1234567",
  "correcthorsebatterystaple",
  "thisisapassword",
  "mysecretpassword",
  "supersecretpassword",
  "abcdefghijklmnop",
  // Common numeric sequences (10-14+ chars)
  "1234567890",
  "0123456789",
  "0987654321",
  "9876543210",
  "12345678901",
  "123456789012",
  "1234567890123",
  "12345678901234",
  "01234567890",
  "98765432109",
  "1231231231",
  "1234512345",
  "123456123456",
  "1111111111",
  "0000000000",
  // Alphabet and keyboard sequences (10-14+ chars)
  "abcdefghij",
  "abcdefghijk",
  "abcdefghijkl",
  "abcdefghijklm",
  "abcdefghijklmn",
  "abcdefghijklmno",
  "qwerty1234",
  "qwerty12345",
  "qwerty123456",
  "qwertyuiop",
  "qwertyuiop1",
  "qwertyuiop12",
  "qwertyuiop123",
  "qwertyuiop1234",
  "asdfghjkl1",
  "asdfghjkl12",
  "asdfghjkl123",
  "zxcvbnm123",
  "zxcvbnm1234",
  "1q2w3e4r5t",
  "1qaz2wsx3e",
  "1qaz2wsx3edc",
  // Predictable password phrases (10-14+ chars)
  "password12",
  "password123",
  "password1234",
  "password12345",
  "password123456",
  "password1!",
  "password12!",
  "password123!",
  "password@123",
  "passw0rd12",
  "passw0rd123",
  "passw0rd1234",
  "p@ssword12",
  "p@ssword123",
  "p@ssword1234",
  "letmein123",
  "letmein1234",
  "letmein12345",
  "welcome123",
  "welcome1234",
  "welcome12345",
  "welcome@123",
  "admin12345",
  "admin123456",
  "admin1234567",
  "admin@1234",
  "admin@12345",
  "administrator",
  "iloveyou12",
  "iloveyou123",
  "iloveyou1234",
  "changeme12",
  "changeme123",
  "changeme1234",
  "changeme12345",
  "trustno123",
  "dragon1234",
  "monkey1234",
  "shadow1234",
  "master1234",
  "sunshine12",
  "football12",
  "princess12",
  "superman12",
  "baseball12",
  "login12345",
  "test123456",
  "testing123",
  "secret1234",
  "mysecret12",
  "access1234",
  "mustang123",
  "whatever12",
  // Obvious SaveDue-specific passwords
  "savedue123",
  "savedue1234",
  "savedue12345",
  "savedue@123",
  "savedue2025",
  "savedue2026",
  "savedue2027",
  "savedueapp",
  "saveduepass",
  "saveduepassword",
  "savedueadmin",
  "saved-resources",
  "savedresources",
]);

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Normalises an email address deterministically using Unicode NFC, trim, and lowercase.
 */
export function normalizeEmail(raw: string): string {
  return raw.normalize("NFC").trim().toLowerCase();
}

export function isValidEmailFormat(raw: string): boolean {
  const normalized = normalizeEmail(raw);
  if (normalized.length < 3 || normalized.length > MAX_EMAIL_LENGTH) {
    return false;
  }
  return EMAIL_PATTERN.test(normalized);
}

/**
 * Validates display names across international writing systems while rejecting
 * empty values, control characters, and oversized input.
 */
export function validateDisplayName(
  raw: string,
): { valid: true; value: string } | { valid: false; error: string } {
  const value = raw.normalize("NFC").trim();
  if (value.length < 1) {
    return { valid: false, error: "Display name is required." };
  }
  if (value.length > MAX_DISPLAY_NAME_LENGTH) {
    return {
      valid: false,
      error: `Display name must be at most ${MAX_DISPLAY_NAME_LENGTH} characters.`,
    };
  }
  // Reject ASCII control characters (0x00–0x1F, 0x7F).
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return { valid: false, error: "Display name contains invalid control characters." };
    }
  }
  return { valid: true, value };
}

/**
 * Validates password policy without silent truncation or arbitrary composition rules:
 * - Minimum 10 characters (passphrases and spaces permitted; explicit owner-approved
 *   departure from the 15-character single-factor recommendation in NIST SP 800-63B-4)
 * - Maximum 128 characters (protects scrypt hashing resources)
 * - Rejects entries in the curated local common/weak password blocklist (complete match
 *   after trim/lowercase; not comprehensive breached-password coverage), low-variety repeats
 *   (< 24 chars), and NUL bytes
 */
export function validatePasswordPolicy(
  password: string,
): { valid: true } | { valid: false; error: string } {
  if (typeof password !== "string" || password.includes("\0")) {
    return { valid: false, error: "Password contains invalid characters." };
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return {
      valid: false,
      error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`,
    };
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return {
      valid: false,
      error: `Password must be at most ${MAX_PASSWORD_LENGTH} characters long.`,
    };
  }
  const lowered = password.trim().toLowerCase();
  if (lowered.length === 0) {
    return { valid: false, error: "Password cannot consist solely of whitespace." };
  }
  if (COMMON_WEAK_PASSWORDS.has(lowered)) {
    return {
      valid: false,
      error: "This password is too common. Please choose a more unique passphrase.",
    };
  }
  // Reject passwords consisting of a single repeated character (e.g. "aaaaaaaaaa").
  if (new Set(lowered).size <= 2 && lowered.length < 24) {
    return {
      valid: false,
      error: "Please choose a less predictable password.",
    };
  }
  return { valid: true };
}

let cachedSupportedTimezones: Set<string> | undefined;

function getSupportedTimezoneSet(): Set<string> {
  if (!cachedSupportedTimezones) {
    try {
      cachedSupportedTimezones = new Set(Intl.supportedValuesOf("timeZone"));
    } catch {
      cachedSupportedTimezones = new Set(["UTC"]);
    }
    cachedSupportedTimezones.add("UTC");
  }
  return cachedSupportedTimezones;
}

/**
 * Validates an IANA timezone identifier (including legitimate aliases accepted
 * by Node.js / browser `Intl.DateTimeFormat`, such as `Asia/Calcutta` or `UTC`).
 */
export function isValidIanaTimezone(raw: string): boolean {
  if (typeof raw !== "string") {
    return false;
  }
  const trimmed = raw.trim();
  if (trimmed.length < 1 || trimmed.length > MAX_TIMEZONE_LENGTH) {
    return false;
  }
  if (!/^[A-Za-z0-9_+\-/]+$/.test(trimmed)) {
    return false;
  }
  if (getSupportedTimezoneSet().has(trimmed)) {
    return true;
  }
  try {
    // Handles legitimate IANA aliases (e.g. Asia/Calcutta, Etc/UTC)
    new Intl.DateTimeFormat("en-US", { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

const INTERNAL_SENTINEL_ORIGIN = "https://internal.invalid";

function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function tryNormalizeRelativePath(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || !trimmed.startsWith("/") || trimmed.startsWith("//")) {
    return null;
  }
  if (trimmed.includes("\\") || hasControlCharacters(trimmed)) {
    return null;
  }
  // Reject leading encoded slashes/backslashes/dots that proxies or secondary parsers may decode.
  if (/^\/(?:%2f|%5c|%2e)/i.test(trimmed) || /%5c|%00/i.test(trimmed)) {
    return null;
  }
  try {
    const parsed = new URL(trimmed, INTERNAL_SENTINEL_ORIGIN);
    if (
      parsed.protocol !== "https:" ||
      parsed.origin !== INTERNAL_SENTINEL_ORIGIN ||
      parsed.username !== "" ||
      parsed.password !== ""
    ) {
      return null;
    }
    if (!parsed.pathname.startsWith("/") || parsed.pathname.startsWith("//")) {
      return null;
    }
    if (parsed.pathname.includes("\\") || hasControlCharacters(parsed.pathname)) {
      return null;
    }
    const normalized = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    if (
      !normalized.startsWith("/") ||
      normalized.startsWith("//") ||
      normalized.includes("\\") ||
      hasControlCharacters(normalized)
    ) {
      return null;
    }
    // Re-parse final output independently to guarantee it cannot collapse to protocol-relative/external.
    const reparsed = new URL(normalized, INTERNAL_SENTINEL_ORIGIN);
    if (
      reparsed.protocol !== "https:" ||
      reparsed.origin !== INTERNAL_SENTINEL_ORIGIN ||
      reparsed.username !== "" ||
      reparsed.password !== "" ||
      !reparsed.pathname.startsWith("/") ||
      reparsed.pathname.startsWith("//")
    ) {
      return null;
    }
    return normalized;
  } catch {
    return null;
  }
}

/**
 * Restricts post-auth redirects and email callback destinations strictly to
 * safe same-origin relative paths (prevents open redirects, backslash tricks,
 * dot-segment normalization into protocol-relative URLs, userinfo ambiguity,
 * and control-character injection).
 */
export function sanitizeReturnPath(raw: string | null | undefined, fallback = "/app"): string {
  const safeFallback = tryNormalizeRelativePath(fallback) ?? "/app";
  if (!raw || typeof raw !== "string") {
    return safeFallback;
  }
  return tryNormalizeRelativePath(raw) ?? safeFallback;
}

/**
 * Returns a concise safe list of IANA timezones for frontend selectors,
 * falling back to `["UTC"]` on restricted runtimes.
 */
export function getAvailableTimezones(): string[] {
  try {
    const values = Intl.supportedValuesOf("timeZone");
    return values.includes("UTC") ? values : ["UTC", ...values];
  } catch {
    return ["UTC"];
  }
}
