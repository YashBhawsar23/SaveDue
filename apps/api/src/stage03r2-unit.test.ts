import http from "node:http";
import { hashPassword as legacyBetterAuthHash } from "better-auth/crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "./app.js";
import { AuthOverloadError, AuthWorkCancelledError, AuthWorkLimiter } from "./auth-limiter.js";
import {
  getTrustedClientIp,
  projectSafeAuthResponse,
  sanitizeAuthCallbackUrl,
  sanitizeRedirectLocationHeader,
} from "./auth-security.js";
import type { AppAuth } from "./auth.js";
import { loadApiConfig } from "./config.js";
import { hashPassword, needsPasswordRehash, verifyPassword } from "./password-hash.js";

const VALID_SECRET = "s3cr3t_test_value_with_entropy_1234567890abcdef";

let app: FastifyInstance | undefined;

afterEach(async () => {
  if (app) {
    await app.close();
    app = undefined;
  }
});

describe("FIX-S3R2-01 AuthWorkLimiter atomic queue handoff & invariants", () => {
  it("prevents a microtask arrival from stealing a queued slot (maxConcurrency=1, maxQueue=1)", async () => {
    const limiter = new AuthWorkLimiter(1, 1);
    const events: string[] = [];
    let markAStarted!: () => void;
    const startedA = new Promise<void>((resolve) => {
      markAStarted = resolve;
    });
    let releaseA!: () => void;

    const opA = limiter.run(() => {
      events.push("A:start");
      markAStarted();
      return new Promise<string>((resolve) => {
        releaseA = () => resolve("A");
      });
    });

    await startedA;
    const opB = limiter.run(async () => {
      events.push("B:start");
      await Promise.resolve();
      events.push("B:end");
      return "B";
    });

    let opC!: Promise<string>;
    // Resolve A and schedule C during the queue handoff microtask window.
    releaseA();
    queueMicrotask(() => {
      opC = limiter.run(async () => {
        events.push("C:start");
        await Promise.resolve();
        events.push("C:end");
        return "C";
      });
    });

    await new Promise((resolve) => setTimeout(resolve, 25));
    const results = await Promise.all([opA, opB, opC]);
    expect(results).toEqual(["A", "B", "C"]);

    const stats = limiter.getStats();
    expect(stats.peakActive).toBe(1);
    expect(stats.active).toBe(0);
    expect(stats.queued).toBe(0);
    expect(stats.rejectedCount).toBe(0);
    // Strict FIFO order: queued B runs BEFORE newly arriving C.
    expect(events.indexOf("B:start")).toBeLessThan(events.indexOf("C:start"));
    expect(events.indexOf("B:end")).toBeLessThan(events.indexOf("C:start"));
  });

  it("maintains peakActive <= maxConcurrency across repeated transitions (limits 1 and 2)", async () => {
    for (const limit of [1, 2]) {
      const limiter = new AuthWorkLimiter(limit, 30);
      let currentRunning = 0;
      let observedMax = 0;
      const tasks: Array<Promise<number>> = [];

      for (let i = 0; i < 24; i++) {
        const idx = i;
        tasks.push(
          limiter.run(async () => {
            currentRunning++;
            if (currentRunning > observedMax) {
              observedMax = currentRunning;
            }
            // Yield multiple microtasks to stress handoffs.
            await Promise.resolve();
            await new Promise((resolve) => setImmediate(resolve));
            if (idx % 5 === 0) {
              currentRunning--;
              throw new Error(`boom-${idx}`);
            }
            currentRunning--;
            return idx;
          }),
        );
      }

      const settled = await Promise.allSettled(tasks);
      expect(settled.filter((r) => r.status === "rejected")).toHaveLength(5);
      expect(observedMax).toBeLessThanOrEqual(limit);
      expect(limiter.getStats().peakActive).toBeLessThanOrEqual(limit);
      expect(limiter.getStats().active).toBe(0);
      expect(limiter.getStats().queued).toBe(0);
    }
  });

  it("supports maxQueue=0, saturation, recovery, and non-starving FIFO order", async () => {
    const zeroQueue = new AuthWorkLimiter(1, 0);
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let release!: () => void;
    const held = zeroQueue.run(
      () =>
        new Promise<string>((resolve) => {
          markStarted();
          release = () => resolve("ok");
        }),
    );

    await started;
    await expect(zeroQueue.run(async () => "overflow")).rejects.toBeInstanceOf(AuthOverloadError);
    expect(zeroQueue.getStats().rejectedCount).toBe(1);
    release();
    expect(await held).toBe("ok");
    expect(await zeroQueue.run(async () => "after")).toBe("after");
    expect(zeroQueue.getStats().active).toBe(0);
  });

  it("cancels pending waiters cleanly without starting work or releasing active work early", async () => {
    const limiter = new AuthWorkLimiter(1, 2);
    let markActiveStarted!: () => void;
    const activeStarted = new Promise<void>((resolve) => {
      markActiveStarted = resolve;
    });
    let releaseActive!: () => void;
    const activeController = new AbortController();
    const pendingController = new AbortController();
    let pendingExecuted = false;

    const activeOp = limiter.run(
      () =>
        new Promise<string>((resolve) => {
          markActiveStarted();
          releaseActive = () => resolve("active-done");
        }),
      { signal: activeController.signal },
    );

    await activeStarted;
    const pendingOp = limiter.run(
      async () => {
        pendingExecuted = true;
        return "should-not-run";
      },
      { signal: pendingController.signal },
    );

    const nextOp = limiter.run(async () => "next-done");

    // Abort already-active operation -> slot MUST remain held until settlement!
    activeController.abort();
    expect(limiter.getStats().active).toBe(1);

    // Abort pending waiter -> removed before execution; nextOp still runs.
    pendingController.abort();
    await expect(pendingOp).rejects.toBeInstanceOf(AuthWorkCancelledError);
    expect(pendingExecuted).toBe(false);
    expect(limiter.getStats().queued).toBe(1);
    expect(limiter.getStats().cancelledCount).toBe(1);

    // Settling activeOp hands slot cleanly to nextOp.
    releaseActive();
    expect(await activeOp).toBe("active-done");
    expect(await nextOp).toBe("next-done");
    expect(limiter.getStats().active).toBe(0);
    expect(limiter.getStats().queued).toBe(0);
    expect(limiter.getStats().peakActive).toBe(1);
  });
});

describe("FIX-S3R2-02 authoritative proxy-trust configuration & IP resolution", () => {
  function fakeRequest(socketIp: string, headers: Record<string, string | undefined>) {
    return {
      socket: { remoteAddress: socketIp },
      ip: socketIp,
      headers,
    } as unknown as FastifyRequest;
  }

  it("ignores configured CIDRs and spoofed headers whenever AUTH_TRUST_PROXY=false", () => {
    const cfg = loadApiConfig({
      NODE_ENV: "test",
      AUTH_TRUST_PROXY: "false",
      TRUSTED_PROXY_CIDRS: "10.0.0.0/8, 127.0.0.1",
    });
    expect(cfg.AUTH_TRUST_PROXY).toBe(false);
    expect(cfg.TRUSTED_PROXY_CIDRS).toEqual([]);

    const spoofedHeaders = {
      "x-forwarded-for": "198.51.100.42",
      "x-real-ip": "198.51.100.99",
      forwarded: "for=198.51.100.77",
      "cf-connecting-ip": "198.51.100.88",
    };
    expect(getTrustedClientIp(fakeRequest("10.1.2.3", spoofedHeaders), cfg)).toBe("10.1.2.3");

    // Defense-in-depth: even if a synthetic ApiConfig retains CIDRs with AUTH_TRUST_PROXY=false,
    // getTrustedClientIp still refuses to trust forwarded headers.
    const enabledCfg = loadApiConfig({
      NODE_ENV: "test",
      AUTH_TRUST_PROXY: "true",
      TRUSTED_PROXY_CIDRS: "10.0.0.0/8",
    });
    const contradictoryCfg = { ...enabledCfg, AUTH_TRUST_PROXY: false };
    expect(getTrustedClientIp(fakeRequest("10.1.2.3", spoofedHeaders), contradictoryCfg)).toBe(
      "10.1.2.3",
    );
  });

  it("rejects empty or separator-only TRUSTED_PROXY_CIDRS when AUTH_TRUST_PROXY=true", () => {
    for (const bad of ["", "   ", ",", " , , "]) {
      expect(
        () =>
          loadApiConfig({
            NODE_ENV: "test",
            AUTH_TRUST_PROXY: "true",
            TRUSTED_PROXY_CIDRS: bad,
          }),
        `CIDR='${bad}'`,
      ).toThrow(/TRUSTED_PROXY_CIDRS/);
    }
  });

  it("honors valid CIDRs right-to-left only from trusted socket peers", () => {
    const cfg = loadApiConfig({
      NODE_ENV: "test",
      AUTH_TRUST_PROXY: "true",
      TRUSTED_PROXY_CIDRS: "10.0.0.0/8",
    });
    expect(
      getTrustedClientIp(
        fakeRequest("10.1.2.3", { "x-forwarded-for": "198.51.100.1, 203.0.113.9, 10.0.0.2" }),
        cfg,
      ),
    ).toBe("203.0.113.9");
    expect(
      getTrustedClientIp(fakeRequest("203.0.113.5", { "x-forwarded-for": "198.51.100.1" }), cfg),
    ).toBe("203.0.113.5");
    expect(
      getTrustedClientIp(fakeRequest("10.1.2.3", { "x-forwarded-for": "bad-entry" }), cfg),
    ).toBe("10.1.2.3");
  });
});

describe("FIX-S3R2-03 OWASP scrypt baseline & legacy hash compatibility", () => {
  it("produces versioned OWASP N=32768,r=8,p=3 hashes, verifies legacy hashes, and rejects unknown params", async () => {
    const pw = "maple river lantern quiet cloud";
    const modern = await hashPassword(pw);
    expect(modern).toMatch(/^scrypt\$n=32768,r=8,p=3\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    expect(needsPasswordRehash(modern)).toBe(false);
    expect(await verifyPassword({ hash: modern, password: pw })).toBe(true);
    expect(await verifyPassword({ hash: modern, password: `${pw}!` })).toBe(false);

    // NFKC normalization equivalence preserved.
    const composed = await hashPassword("caf\u00e9-lantern-river-stone");
    expect(
      await verifyPassword({ hash: composed, password: "cafe\u0301-lantern-river-stone" }),
    ).toBe(true);

    // Backward compatibility with legacy Better Auth 1.7.31 hashes (N=16384, r=16, p=1).
    const legacy = await legacyBetterAuthHash(pw);
    expect(needsPasswordRehash(legacy)).toBe(true);
    expect(await verifyPassword({ hash: legacy, password: pw })).toBe(true);
    expect(await verifyPassword({ hash: legacy, password: "wrong password value" })).toBe(false);

    // Unallowlisted parameters MUST be rejected without invoking scrypt.
    const hostile = `scrypt$n=9999999,r=64,p=1$${"a".repeat(32)}$${"b".repeat(128)}`;
    expect(await verifyPassword({ hash: hostile, password: pw })).toBe(false);
    expect(await verifyPassword({ hash: "not-a-valid-hash", password: pw })).toBe(false);
  });
});

describe("FIX-S3R2-04 truthful 5xx response projection, redirect validation & dispatch isolation", () => {
  it("never returns { status: true } on 5xx responses and validates redirect Location headers", () => {
    expect(projectSafeAuthResponse("/sign-in/email", 500, '{"stack":"secret"}')).toEqual({
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "Authentication failed due to an unexpected server error.",
      },
    });
    expect(projectSafeAuthResponse("/reset-password", 503, "")).toEqual({
      error: {
        code: "SERVICE_UNAVAILABLE",
        message: "The authentication service is temporarily unavailable.",
      },
    });

    const trusted = ["https://app.example.invalid"];
    expect(
      sanitizeRedirectLocationHeader(
        "https://app.example.invalid/reset-password?token=abc#form",
        trusted,
        trusted[0]!,
      ),
    ).toBe("https://app.example.invalid/reset-password?token=abc#form");
    expect(
      sanitizeRedirectLocationHeader("/verify-email?verified=true", trusted, trusted[0]!),
    ).toBe("https://app.example.invalid/verify-email?verified=true");

    const rejectedLocations = [
      "https://evil.invalid/phish",
      "//evil.invalid/phish",
      "/.//evil.invalid/phish",
      "/a/..//evil.invalid/phish",
      "/\\evil.invalid/phish",
      "/%2f/evil.invalid",
      "/%5cevil.invalid",
      "https://app.example.invalid@evil.invalid/phish",
      "https://user:pass@app.example.invalid/ok",
      "javascript:alert(1)",
      "/ok\r\nX-Injected: 1",
      "/ok\x00evil",
    ];
    for (const candidate of rejectedLocations) {
      expect(
        sanitizeRedirectLocationHeader(candidate, trusted, trusted[0]!),
        `location=${JSON.stringify(candidate)}`,
      ).toBeNull();
    }

    // Callback URL helper independently validates final URL and bad fallbacks.
    expect(sanitizeAuthCallbackUrl("/verify-email?verified=true#done", trusted[0]!, "/app")).toBe(
      "https://app.example.invalid/verify-email?verified=true#done",
    );
    expect(sanitizeAuthCallbackUrl("/.//evil.invalid/phish", trusted[0]!, "/app")).toBe(
      "https://app.example.invalid/app",
    );
    expect(
      sanitizeAuthCallbackUrl("https://evil.invalid/phish", trusted[0]!, "//evil.invalid"),
    ).toBe("https://app.example.invalid/");
  });

  it("never forwards untrusted or ambiguously normalized downstream Location redirects", async () => {
    const stubAuth = {
      handler: vi.fn(
        async () =>
          new Response(null, {
            status: 302,
            headers: { location: "/.//evil.invalid/phish" },
          }),
      ),
    } as unknown as AppAuth;
    const dummyPool = {} as never;

    app = await buildApp(
      loadApiConfig({
        NODE_ENV: "test",
        APP_PUBLIC_ORIGIN: "https://app.example.invalid",
        API_PUBLIC_ORIGIN: "https://app.example.invalid",
        BETTER_AUTH_SECRET: VALID_SECRET,
      }),
      { logger: false, databasePool: dummyPool, authInstance: stubAuth },
    );

    const res = await app.inject({
      method: "GET",
      url: "/api/auth/verify-email?token=synthetic_test_token&callbackURL=/.//evil.invalid/phish",
    });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe("https://app.example.invalid/");
    expect(String(res.headers.location)).not.toContain("evil.invalid");
  });

  it("blocks noncanonical auth requests before invoking Better Auth handler", async () => {
    const handlerSpy = vi.fn(
      async () => new Response(JSON.stringify({ status: true }), { status: 200 }),
    );
    const stubAuth = { handler: handlerSpy } as unknown as AppAuth;
    const dummyPool = {} as never;

    app = await buildApp(
      loadApiConfig({
        NODE_ENV: "test",
        BETTER_AUTH_SECRET: VALID_SECRET,
      }),
      { logger: false, databasePool: dummyPool, authInstance: stubAuth },
    );

    const blocked = [
      ["POST", "/api/auth//sign-in/email", 404],
      ["POST", "/api/auth/sign-in%2femail", 404],
      ["POST", "/api/auth/sign-in/email/", 404],
      ["POST", "/api/auth/./sign-in/email", 404],
      ["GET", "/api/auth/get-session", 404],
      ["POST", "/api/auth/delete-user", 404],
      ["GET", "/api/auth/sign-in/email", 405],
    ] as const;

    // Use real wire-level HTTP requests because `app.inject` normalises `/./` before Fastify sees it.
    await app.listen({ host: "127.0.0.1", port: 0 });
    const addr = app.server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const rawStatus = (method: string, path: string) =>
      new Promise<number>((resolve, reject) => {
        const req = http.request({ host: "127.0.0.1", port, method, path }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        req.on("error", reject);
        req.end();
      });

    for (const [method, url, expectedStatus] of blocked) {
      expect(await rawStatus(method, url), `${method} ${url}`).toBe(expectedStatus);
    }
    expect(handlerSpy).not.toHaveBeenCalled();
  });
});
