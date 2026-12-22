import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

/**
 * Recognized OWASP Password Storage Cheat Sheet `scrypt` 32 MiB baseline:
 * - N = 32768 (2^15), r = 8 (1024 bytes), p = 3, dkLen = 64
 * - Working memory per operation: 128 * 32768 * 8 = 32 MiB
 * - Selected because it matches an explicit OWASP Password Storage Cheat Sheet
 *   minimum configuration while staying within the ~512 MB free-tier backend
 *   memory envelope when guarded by `AuthWorkLimiter` (default concurrency 2).
 *
 * Legacy Better Auth 1.7.31 hashes (`<saltHex>:<keyHex>`, N=16384, r=16, p=1)
 * remain verifiable for backward compatibility and can be upgraded transparently
 * on successful sign-in via compare-and-set (`needsPasswordRehash`).
 */
export const CURRENT_SCRYPT_PARAMS = Object.freeze({
  N: 32768,
  r: 8,
  p: 3,
  dkLen: 64,
  saltBytes: 16,
});

const LEGACY_BETTER_AUTH_SCRYPT_PARAMS = Object.freeze({
  N: 16384,
  r: 16,
  p: 1,
  dkLen: 64,
});

const VERSIONED_HASH_PREFIX = "scrypt$n=32768,r=8,p=3$";
const VERSIONED_HASH_PATTERN = /^scrypt\$n=32768,r=8,p=3\$([0-9a-f]{32})\$([0-9a-f]{128})$/;
const LEGACY_HASH_PATTERN = /^([0-9a-f]{32}):([0-9a-f]{128})$/;

function deriveScryptKey(
  password: string,
  salt: string,
  params: { N: number; r: number; p: number; dkLen: number },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password.normalize("NFKC"),
      salt,
      params.dkLen,
      {
        N: params.N,
        r: params.r,
        p: params.p,
        maxmem: 128 * params.N * params.r * 2,
      },
      (err, derivedKey) => {
        if (err) reject(err);
        else resolve(derivedKey);
      },
    );
  });
}

function constantTimeHexEqual(actual: Buffer, expectedHex: string): boolean {
  const actualHexBytes = Buffer.from(actual.toString("hex"), "utf8");
  const expectedHexBytes = Buffer.from(expectedHex, "utf8");
  if (actualHexBytes.byteLength !== expectedHexBytes.byteLength) {
    return false;
  }
  return timingSafeEqual(actualHexBytes, expectedHexBytes);
}

/**
 * Hashes a password with the current OWASP-aligned scrypt baseline
 * (`N=32768, r=8, p=3, dkLen=64`) using a random 16-byte salt and NFKC normalization.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(CURRENT_SCRYPT_PARAMS.saltBytes).toString("hex");
  const key = await deriveScryptKey(password, salt, CURRENT_SCRYPT_PARAMS);
  return `${VERSIONED_HASH_PREFIX}${salt}$${key.toString("hex")}`;
}

/**
 * Verifies a password against either the current versioned OWASP scrypt format
 * or the legacy Better Auth 1.7.31 `<saltHex>:<keyHex>` format.
 * Rejects unknown/unallowlisted parameter sets to prevent DB-driven memory DoS.
 */
export async function verifyPassword(input: { hash: string; password: string }): Promise<boolean> {
  const { hash, password } = input;
  if (typeof hash !== "string" || typeof password !== "string") {
    return false;
  }

  const versionedMatch = VERSIONED_HASH_PATTERN.exec(hash);
  if (versionedMatch) {
    const [, salt, expectedHex] = versionedMatch;
    if (!salt || !expectedHex) return false;
    const derived = await deriveScryptKey(password, salt, CURRENT_SCRYPT_PARAMS);
    return constantTimeHexEqual(derived, expectedHex);
  }

  const legacyMatch = LEGACY_HASH_PATTERN.exec(hash);
  if (legacyMatch) {
    const [, salt, expectedHex] = legacyMatch;
    if (!salt || !expectedHex) return false;
    const derived = await deriveScryptKey(password, salt, LEGACY_BETTER_AUTH_SCRYPT_PARAMS);
    return constantTimeHexEqual(derived, expectedHex);
  }

  return false;
}

/**
 * Returns `true` when a stored password hash uses an older recognized format
 * (legacy Better Auth 1.7.31 `N=16384, r=16, p=1`) that should be upgraded
 * safely to `CURRENT_SCRYPT_PARAMS` upon successful authentication.
 */
export function needsPasswordRehash(hash: string): boolean {
  return LEGACY_HASH_PATTERN.test(hash);
}
