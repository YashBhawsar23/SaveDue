import { Writable } from "node:stream";
import { sanitizeRequestPathForLog } from "@saved-resources/shared/logging";
import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { AuthOverloadError, AuthWorkLimiter } from "./auth-limiter.js";
import { matchCanonicalAuthRoute, projectSafeAuthResponse } from "./auth-security.js";
import { classifyBetterAuthEvent } from "./auth.js";
import { loadApiConfig } from "./config.js";
import { normalizeIpAddress, parseTrustedProxyCidr, resolveTrustedClientIp } from "./proxy-ip.js";

const VALID_SECRET = "s3cr3t_test_value_with_entropy_1234567890abcdef";

let app: FastifyInstance | undefined;

afterEach(async () => {
  if (app) {
    await app.close();
    app = undefined;
  }
});

function createLogCapture() {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(chunk.toString("utf8"));
      callback();
    },
  });
  return { stream, getRaw: () => chunks.join("") };
}

describe("FIX-S3R-01 request path & Better Auth log sanitization", () => {
  it("redacts dynamic reset tokens, session IDs, unknown/encoded paths, and query strings", () => {
    const canaryToken = "CANARY_RESET_TOKEN_987654321";
    const canarySession = "CANARY_SESSION_ID_123456789";

    expect(
      sanitizeRequestPathForLog(`/api/auth/reset-password/${canaryToken}?callbackURL=/x`),
    ).toBe("/api/auth/reset-password/:token");
    expect(sanitizeRequestPathForLog(`/api/sessions/${canarySession}`)).toBe(
      "/api/sessions/:sessionId",
    );
    expect(sanitizeRequestPathForLog("/api/auth/verify-email?token=CANARY_VERIFY_JWT")).toBe(
      "/api/auth/verify-email",
    );
    expect(sanitizeRequestPathForLog(`/api/auth/unknown/${canaryToken}`)).toBe(
      "/api/auth/[redacted]",
    );
    expect(sanitizeRequestPathForLog(`/random/${canaryToken}`)).toBe("/[redacted]");
    expect(sanitizeRequestPathForLog("/health")).toBe("/health");
    expect(sanitizeRequestPathForLog("/api/me")).toBe("/api/me");
  });

  it("maps arbitrary Better Auth messages strictly to static allowlisted event codes", () => {
    const canaryEmail = "canary.secret@example.invalid";
    expect(classifyBetterAuthEvent(`Invalid password for ${canaryEmail}`)).toBe(
      "invalid_credentials",
    );
    expect(classifyBetterAuthEvent(`Key (lower(email))=(${canaryEmail}) already exists.`)).toBe(
      "unique_conflict",
    );
    expect(
      classifyBetterAuthEvent(`Unexpected error containing ${canaryEmail} and TOKEN_XYZ`),
    ).toBe("internal_auth_event");
  });

  it("never emits canary secrets from paths, query strings, cookies, auth headers, or nested errors", async () => {
    const capture = createLogCapture();
    const canaries = [
      "CANARY_RESET_PATH_SECRET_111",
      "CANARY_QUERY_SECRET_222",
      "CANARY_COOKIE_SECRET_333",
      "CANARY_BEARER_SECRET_444",
      "CANARY_DB_URL_SECRET_555",
      "CANARY_CAUSE_SECRET_666",
    ];

    app = await buildApp(
      loadApiConfig({
        NODE_ENV: "development",
        LOG_LEVEL: "info",
        BETTER_AUTH_SECRET: VALID_SECRET,
      }),
      { logger: { level: "info", stream: capture.stream } },
    );

    app.get("/boom-s3r", async () => {
      throw new Error(`postgres://u:${canaries[4]}@db/app`, {
        cause: new Error(canaries[5]),
      });
    });

    await app.inject({
      method: "GET",
      url: `/api/auth/reset-password/${canaries[0]}?token=${canaries[1]}`,
      headers: {
        cookie: `better-auth.session_token=${canaries[2]}`,
        authorization: `Bearer ${canaries[3]}`,
      },
    });
    await app.inject({
      method: "POST",
      url: `/api/auth/evil/${canaries[0]}`,
      headers: { origin: "https://evil.invalid" },
    });
    await app.inject({ method: "GET", url: "/boom-s3r" });

    const rawLogs = capture.getRaw();
    for (const canary of canaries) {
      expect(rawLogs).not.toContain(canary);
    }
    expect(rawLogs).toContain("/api/auth/reset-password/:token");
  });
});

describe("FIX-S3R-03 canonical authentication endpoint allowlist & safe response projection", () => {
  it("accepts only exact permitted methods/paths and rejects aliases, encodings, and wrong methods", () => {
    expect(matchCanonicalAuthRoute("POST", "/api/auth/sign-up/email")).toEqual({
      kind: "matched",
      route: "/sign-up/email",
      method: "POST",
    });
    expect(matchCanonicalAuthRoute("GET", "/api/auth/sign-in/email").kind).toBe(
      "method_not_allowed",
    );
    expect(matchCanonicalAuthRoute("GET", "/api/auth/reset-password/AbcDef123456_xy")).toEqual({
      kind: "matched",
      route: "/reset-password/:token",
      method: "GET",
      resetToken: "AbcDef123456_xy",
    });

    const denied = [
      ["POST", "/api/auth/sign-in/email/"],
      ["POST", "/api/auth//sign-in/email"],
      ["POST", "/api/auth/./sign-in/email"],
      ["POST", "/api/auth/../api/auth/sign-in/email"],
      ["POST", "/api/auth/sign-in%2femail"],
      ["POST", "/api/auth/sign-in%5cemail"],
      ["POST", "/api/auth/%2e%2e/me"],
      ["GET", "/api/auth/reset-password/short"],
      ["GET", "/api/auth/reset-password/bad%00token"],
      ["GET", "/api/auth/reset-password/%zz"],
      ["GET", "/api/auth/get-session"],
      ["POST", "/api/auth/list-sessions"],
      ["POST", "/api/auth/delete-user"],
      ["POST", "/api/auth/unknown-route"],
    ] as const;

    for (const [method, url] of denied) {
      expect(matchCanonicalAuthRoute(method, url).kind, `${method} ${url}`).toBe("denied");
    }
  });

  it("projects explicit safe JSON responses without leaking bearer tokens or internal fields", () => {
    const projected = projectSafeAuthResponse(
      "/sign-in/email",
      200,
      JSON.stringify({
        token: "LEAKED_SESSION_TOKEN",
        extraInternal: "LEAKED_INTERNAL",
        user: {
          id: "u1",
          name: "Alice",
          email: "alice@example.invalid",
          emailVerified: true,
          password: "LEAKED_HASH",
        },
      }),
    );
    expect(projected).toEqual({
      status: true,
      user: {
        id: "u1",
        name: "Alice",
        email: "alice@example.invalid",
        emailVerified: true,
      },
    });
    expect(JSON.stringify(projected)).not.toContain("LEAKED_");
  });
});

describe("FIX-S3R-04 reverse-proxy CIDR trust & IPv4/IPv6 normalization", () => {
  it("normalises IPv4-mapped IPv6 and rejects wildcard/invalid CIDRs and prod disabled rate limits", () => {
    expect(normalizeIpAddress("::ffff:127.0.0.1")).toBe("127.0.0.1");
    expect(normalizeIpAddress("[2001:db8::1]")).toBe("2001:db8:0:0:0:0:0:1");
    expect(normalizeIpAddress("not-an-ip")).toBeNull();
    expect(parseTrustedProxyCidr("0.0.0.0/0")).toBeNull();
    expect(parseTrustedProxyCidr("::/0")).toBeNull();
    expect(parseTrustedProxyCidr("10.0.0.0/8")).not.toBeNull();
    expect(parseTrustedProxyCidr("2001:db8::/32")).not.toBeNull();

    expect(() =>
      loadApiConfig({ NODE_ENV: "test", AUTH_TRUST_PROXY: "true", TRUSTED_PROXY_CIDRS: "" }),
    ).toThrow(/TRUSTED_PROXY_CIDRS/);
    expect(() => loadApiConfig({ NODE_ENV: "test", TRUSTED_PROXY_CIDRS: "0.0.0.0/0" })).toThrow(
      /TRUSTED_PROXY_CIDRS/,
    );
    expect(() =>
      loadApiConfig({
        NODE_ENV: "production",
        BETTER_AUTH_SECRET: VALID_SECRET,
        APP_PUBLIC_ORIGIN: "https://app.example.invalid",
        EMAIL_TRANSPORT: "unconfigured",
        AUTH_RATE_LIMIT_ENABLED: "false",
      }),
    ).toThrow(/AUTH_RATE_LIMIT_ENABLED/);
  });

  it("walks X-Forwarded-For right-to-left only from trusted proxy peers and blocks spoofing", () => {
    const trustedCidrs = [
      parseTrustedProxyCidr("10.0.0.0/8")!,
      parseTrustedProxyCidr("127.0.0.1")!,
    ];

    // Direct request with no trusted CIDRs ignores spoofed XFF.
    expect(resolveTrustedClientIp("203.0.113.5", "198.51.100.9", [])).toBe("203.0.113.5");
    // Untrusted peer spoofing XFF cannot evade rate limit.
    expect(resolveTrustedClientIp("203.0.113.5", "198.51.100.9", trustedCidrs)).toBe("203.0.113.5");
    // Trusted proxy peer with attacker prepending fake leftmost IP -> stops at real untrusted hop.
    expect(
      resolveTrustedClientIp("10.1.2.3", "198.51.100.99, 203.0.113.42, 10.0.0.5", trustedCidrs),
    ).toBe("203.0.113.42");
    // Malformed XFF entry falls back safely to immediate peer.
    expect(resolveTrustedClientIp("10.1.2.3", "198.51.100.9, bogus-ip", trustedCidrs)).toBe(
      "10.1.2.3",
    );
    // IPv4-mapped IPv6 peer matches IPv4 CIDR cleanly.
    expect(resolveTrustedClientIp("::ffff:10.1.2.3", "198.51.100.77", trustedCidrs)).toBe(
      "198.51.100.77",
    );
  });
});

describe("FIX-S3R-05 bounded AuthWorkLimiter admission control", () => {
  it("caps concurrency and queue depth, returns 503 overload, and always releases slots", async () => {
    const limiter = new AuthWorkLimiter(1, 1);
    let releaseFirst!: () => void;

    const first = limiter.run(
      () =>
        new Promise<string>((resolve) => {
          releaseFirst = () => resolve("first");
        }),
    );
    const second = limiter.run(async () => {
      throw new Error("boom");
    });

    await expect(limiter.run(async () => "overflow")).rejects.toBeInstanceOf(AuthOverloadError);
    expect(limiter.getStats().rejectedCount).toBe(1);

    releaseFirst();
    expect(await first).toBe("first");
    await expect(second).rejects.toThrow("boom");

    // Slot fully released after both success and exception.
    expect(await limiter.run(async () => "recovered")).toBe("recovered");
    expect(limiter.getStats().active).toBe(0);
    expect(limiter.getStats().queued).toBe(0);
  });
});
