import { EventEmitter } from "node:events";
import type http from "node:http";
import type https from "node:https";
import { describe, expect, it } from "vitest";
import { parseRetryAfterMs, secureFetchHtml } from "./fetcher.js";

interface MockResponseSpec {
  statusCode: number;
  headers?: Record<string, string | string[]>;
  chunks?: Array<Buffer | string>;
  remoteAddress?: string;
  hangBody?: boolean;
  hangHeaders?: boolean;
  emitError?: Error;
  delayMs?: number;
}

function createMockTransport(
  handler: (opts: https.RequestOptions, callIndex: number) => MockResponseSpec,
) {
  const calls: Array<{
    opts: https.RequestOptions;
    lookupResolved: Array<{ address: string; family?: number }>;
  }> = [];

  const makeReq =
    () => (opts: string | URL | https.RequestOptions, cb?: (res: http.IncomingMessage) => void) => {
      const reqOpts = (
        typeof opts === "object" && !(opts instanceof URL) ? opts : {}
      ) as https.RequestOptions;
      const callIdx = calls.length;
      const entry = {
        opts: reqOpts,
        lookupResolved: [] as Array<{ address: string; family?: number }>,
      };
      calls.push(entry);

      // Invoke custom pinned lookup exactly as Node's net.connect does!
      if (typeof reqOpts.lookup === "function") {
        reqOpts.lookup(reqOpts.hostname ?? "", { all: false } as never, (_err, addr, fam) => {
          entry.lookupResolved.push({
            address: typeof addr === "string" ? addr : (addr[0]?.address ?? ""),
            ...(fam !== undefined ? { family: fam } : {}),
          });
        });
      }

      const spec = handler(reqOpts, callIdx);
      const req = new EventEmitter() as http.ClientRequest & {
        destroyed: boolean;
        end: () => void;
        destroy: () => void;
      };
      req.destroyed = false;

      const socket = new EventEmitter() as NodeJS.EventEmitter & {
        remoteAddress: string;
        destroyed: boolean;
        destroy: () => void;
      };
      socket.remoteAddress = spec.remoteAddress ?? "93.184.216.34";
      socket.destroyed = false;
      socket.destroy = () => {
        socket.destroyed = true;
      };

      req.destroy = () => {
        req.destroyed = true;
        socket.destroy();
      };

      req.end = () => {
        queueMicrotask(() => {
          if (req.destroyed) return;
          req.emit("socket", socket);
          if (spec.emitError) {
            req.emit("error", spec.emitError);
            return;
          }
          socket.emit("connect");
          if (req.destroyed || socket.destroyed) return;
          if (reqOpts.protocol === "https:") {
            socket.emit("secureConnect");
          }
          if (req.destroyed || socket.destroyed) return;
          if (spec.hangHeaders) return;

          const deliver = () => {
            if (req.destroyed || socket.destroyed) return;
            const res = new EventEmitter() as http.IncomingMessage & {
              destroyed: boolean;
              destroy: () => void;
            };
            res.statusCode = spec.statusCode;
            res.headers = spec.headers ?? {};
            res.socket = socket as unknown as http.IncomingMessage["socket"];
            res.destroyed = false;
            res.destroy = () => {
              res.destroyed = true;
            };

            cb?.(res);
            if (res.destroyed || req.destroyed || spec.hangBody) return;

            for (const chunk of spec.chunks ?? []) {
              if (res.destroyed || req.destroyed) return;
              res.emit("data", chunk);
            }
            if (!res.destroyed && !req.destroyed) {
              res.emit("end");
            }
          };

          if (spec.delayMs && spec.delayMs > 0) {
            setTimeout(deliver, spec.delayMs);
          } else {
            queueMicrotask(deliver);
          }
        });
      };

      return req;
    };

  return {
    calls,
    transport: {
      httpRequest: makeReq() as unknown as typeof http.request,
      httpsRequest: makeReq() as unknown as typeof https.request,
    },
  };
}

describe("Stage 09 — secureFetchHtml SSRF, DNS rebinding, redirect & resource-limit protection", () => {
  it("pins validated public IP, disables pooling/proxies, preserves Host/SNI/TLS verify, and sends zero private headers", async () => {
    const mock = createMockTransport(() => ({
      statusCode: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
      chunks: ["<html><head><title>Pinned</title></head><body><p>Hello</p></body></html>"],
      remoteAddress: "93.184.216.34",
    }));

    let dnsCalls = 0;
    const res = await secureFetchHtml("https://example.com/article#ignored-frag", {
      __testDnsResolver: async () => {
        dnsCalls += 1;
        return [{ address: "93.184.216.34", family: 4 }];
      },
      __testTransport: mock.transport,
    });

    expect(res.ok).toBe(true);
    expect(dnsCalls).toBe(1);
    expect(mock.calls).toHaveLength(1);
    const call = mock.calls[0]!;
    expect(call.lookupResolved).toEqual([{ address: "93.184.216.34", family: 4 }]);
    expect(call.opts.agent).toBe(false);
    expect(call.opts.hostname).toBe("example.com");
    expect(call.opts.servername).toBe("example.com");
    expect(call.opts.rejectUnauthorized).toBe(true);
    expect(call.opts.minVersion).toBe("TLSv1.2");
    expect(call.opts.path).toBe("/article");
    const headers = call.opts.headers as Record<string, string>;
    expect(headers.Host).toBe("example.com");
    expect(headers["Accept-Encoding"]).toBe("identity");
    expect(headers.Connection).toBe("close");
    expect(headers.Cookie).toBeUndefined();
    expect(headers.Authorization).toBeUndefined();
    if (res.ok) {
      expect(res.finalUrl).toBe("https://example.com/article");
      expect(res.httpStatus).toBe(200);
    }
  });

  it("fails closed BEFORE opening any socket on mixed public/private DNS results or DNS rebinding", async () => {
    const mock = createMockTransport(() => ({
      statusCode: 200,
      headers: { "content-type": "text/html" },
      chunks: ["<p>should never reach</p>"],
    }));

    // Mixed safe + private A/AAAA records MUST reject before transport is called.
    const mixed = await secureFetchHtml("https://mixed.example.com/", {
      __testDnsResolver: async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "127.0.0.1", family: 4 },
      ],
      __testTransport: mock.transport,
    });
    expect(mixed).toMatchObject({ ok: false, code: "DNS_VALIDATION_FAILED", retryable: false });
    expect(mock.calls).toHaveLength(0);

    // DNS rebinding attempt returning cloud metadata on second resolution is ignored
    // because only the single pinned lookup result is passed to the transport.
    let resolveCount = 0;
    const rebind = await secureFetchHtml("https://rebind.example.com/", {
      __testDnsResolver: async () => {
        resolveCount += 1;
        return resolveCount === 1
          ? [{ address: "93.184.216.34", family: 4 }]
          : [{ address: "169.254.169.254", family: 4 }];
      },
      __testTransport: mock.transport,
    });
    expect(rebind.ok).toBe(true);
    expect(resolveCount).toBe(1);
    expect(mock.calls[0]?.lookupResolved).toEqual([{ address: "93.184.216.34", family: 4 }]);
  });

  it("aborts and fails closed if connected socket peer IP does not match pinned validated IP", async () => {
    const mock = createMockTransport(() => ({
      statusCode: 200,
      headers: { "content-type": "text/html" },
      chunks: ["<p>evil</p>"],
      remoteAddress: "169.254.169.254",
    }));

    const res = await secureFetchHtml("https://spoof.example.com/", {
      __testDnsResolver: async () => [{ address: "93.184.216.34", family: 4 }],
      __testTransport: mock.transport,
    });
    expect(res).toMatchObject({ ok: false, code: "DNS_VALIDATION_FAILED", retryable: false });
  });

  it("handles valid relative redirects and blocks loops, >3 hops, downgrades, unsafe targets, and sensitive redirects", async () => {
    // Valid relative redirect.
    const validMock = createMockTransport((opts) => {
      if (opts.path === "/old") {
        return { statusCode: 301, headers: { location: "/new-article" } };
      }
      return {
        statusCode: 200,
        headers: { "content-type": "text/html" },
        chunks: ["<p>Final page</p>"],
      };
    });
    const ok = await secureFetchHtml("https://example.com/old", {
      __testDnsResolver: async () => [{ address: "93.184.216.34", family: 4 }],
      __testTransport: validMock.transport,
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.finalUrl).toBe("https://example.com/new-article");
      expect(ok.redirectCount).toBe(1);
    }

    // Redirect loop.
    const loopMock = createMockTransport((opts) => ({
      statusCode: 302,
      headers: { location: opts.path === "/a" ? "/b" : "/a" },
    }));
    const loop = await secureFetchHtml("https://example.com/a", {
      __testDnsResolver: async () => [{ address: "93.184.216.34", family: 4 }],
      __testTransport: loopMock.transport,
    });
    expect(loop).toMatchObject({ ok: false, code: "REDIRECT_LOOP", retryable: false });

    // Too many redirects (>3).
    const chainMock = createMockTransport((opts) => ({
      statusCode: 302,
      headers: { location: `/hop-${Number((opts.path ?? "/hop-0").split("-")[1] ?? 0) + 1}` },
    }));
    const tooMany = await secureFetchHtml("https://example.com/hop-0", {
      __testDnsResolver: async () => [{ address: "93.184.216.34", family: 4 }],
      __testTransport: chainMock.transport,
    });
    expect(tooMany).toMatchObject({ ok: false, code: "TOO_MANY_REDIRECTS", retryable: false });

    // Public -> private IP redirect & HTTPS -> HTTP downgrade & sensitive query redirect.
    for (const badLocation of [
      "http://127.0.0.1/secret",
      "http://169.254.169.254/latest/meta-data/",
      "http://example.com/downgrade",
      "https://example.com/login?token=secret123",
      "https://example.com/extra?foo=bar", // query introduced without consent
      "file:///etc/passwd",
    ]) {
      const badMock = createMockTransport(() => ({
        statusCode: 302,
        headers: { location: badLocation },
      }));
      const res = await secureFetchHtml("https://example.com/start", {
        __testDnsResolver: async () => [{ address: "93.184.216.34", family: 4 }],
        __testTransport: badMock.transport,
      });
      expect(res.ok, `Expected redirect blocked: ${badLocation}`).toBe(false);
      if (!res.ok) expect(res.code).toBe("UNSAFE_REDIRECT");
    }

    // Redirect to hostname resolving to private IP.
    const privateTargetMock = createMockTransport(() => ({
      statusCode: 302,
      headers: { location: "https://internal.evil.example/admin" },
    }));
    const privHop = await secureFetchHtml("https://example.com/start", {
      __testDnsResolver: async (host) =>
        host === "example.com"
          ? [{ address: "93.184.216.34", family: 4 }]
          : [{ address: "10.0.0.5", family: 4 }],
      __testTransport: privateTargetMock.transport,
    });
    expect(privHop).toMatchObject({ ok: false, code: "DNS_VALIDATION_FAILED", retryable: false });
  });

  it("enforces byte caps, content-type, identity encoding, charset, TLS errors, Retry-After, and timeouts", async () => {
    // Oversized Content-Length rejected before reading body.
    const clBig = await secureFetchHtml("https://example.com/big", {
      limits: { maxBodyBytes: 2048 },
      __testDnsResolver: async () => [{ address: "93.184.216.34", family: 4 }],
      __testTransport: createMockTransport(() => ({
        statusCode: 200,
        headers: { "content-type": "text/html", "content-length": "50000" },
        chunks: ["<p>tiny</p>"],
      })).transport,
    });
    expect(clBig).toMatchObject({ ok: false, code: "RESPONSE_TOO_LARGE", retryable: false });

    // Oversized streamed/chunked body without Content-Length stopped immediately.
    const chunkedBig = await secureFetchHtml("https://example.com/stream", {
      limits: { maxBodyBytes: 1024 },
      __testDnsResolver: async () => [{ address: "93.184.216.34", family: 4 }],
      __testTransport: createMockTransport(() => ({
        statusCode: 200,
        headers: { "content-type": "text/html" },
        chunks: [Buffer.alloc(600, "a"), Buffer.alloc(600, "b")],
      })).transport,
    });
    expect(chunkedBig).toMatchObject({ ok: false, code: "RESPONSE_TOO_LARGE", retryable: false });

    // Compressed response rejected (prevents gzip/brotli bombs).
    const gzipRes = await secureFetchHtml("https://example.com/zip", {
      __testDnsResolver: async () => [{ address: "93.184.216.34", family: 4 }],
      __testTransport: createMockTransport(() => ({
        statusCode: 200,
        headers: { "content-type": "text/html", "content-encoding": "gzip" },
        chunks: [Buffer.from([0x1f, 0x8b, 0x08])],
      })).transport,
    });
    expect(gzipRes).toMatchObject({
      ok: false,
      code: "UNSUPPORTED_CONTENT_ENCODING",
      retryable: false,
    });

    // Non-HTML content type rejected.
    const pdfRes = await secureFetchHtml("https://example.com/doc", {
      __testDnsResolver: async () => [{ address: "93.184.216.34", family: 4 }],
      __testTransport: createMockTransport(() => ({
        statusCode: 200,
        headers: { "content-type": "application/pdf" },
        chunks: ["%PDF-1.7"],
      })).transport,
    });
    expect(pdfRes).toMatchObject({ ok: false, code: "UNSUPPORTED_CONTENT_TYPE", retryable: false });

    // Unsupported charset rejected.
    const charsetRes = await secureFetchHtml("https://example.com/cs", {
      __testDnsResolver: async () => [{ address: "93.184.216.34", family: 4 }],
      __testTransport: createMockTransport(() => ({
        statusCode: 200,
        headers: { "content-type": "text/html; charset=utf-32le" },
        chunks: ["<html></html>"],
      })).transport,
    });
    expect(charsetRes).toMatchObject({ ok: false, code: "UNSUPPORTED_CHARSET", retryable: false });

    // TLS validation error.
    const tlsErr = Object.assign(new Error("self signed"), {
      code: "DEPTH_ZERO_SELF_SIGNED_CERT",
    });
    const tlsRes = await secureFetchHtml("https://example.com/tls", {
      __testDnsResolver: async () => [{ address: "93.184.216.34", family: 4 }],
      __testTransport: createMockTransport(() => ({
        statusCode: 200,
        emitError: tlsErr,
      })).transport,
    });
    expect(tlsRes).toMatchObject({ ok: false, code: "TLS_VALIDATION_FAILED", retryable: false });

    // 429 Retry-After bounded.
    const rlRes = await secureFetchHtml("https://example.com/rl", {
      __testDnsResolver: async () => [{ address: "93.184.216.34", family: 4 }],
      __testTransport: createMockTransport(() => ({
        statusCode: 429,
        headers: { "retry-after": "99999" },
      })).transport,
    });
    expect(rlRes).toMatchObject({
      ok: false,
      code: "HTTP_RATE_LIMITED",
      retryable: true,
      httpStatus: 429,
      retryAfterMs: 300_000,
    });
    expect(parseRetryAfterMs("12")).toBe(12_000);

    // Timeout on hanging response headers + AbortSignal cancellation during DNS.
    const hangRes = await secureFetchHtml("https://example.com/hang", {
      limits: { firstByteTimeoutMs: 60, totalTimeoutMs: 120 },
      __testDnsResolver: async () => [{ address: "93.184.216.34", family: 4 }],
      __testTransport: createMockTransport(() => ({
        statusCode: 200,
        hangHeaders: true,
      })).transport,
    });
    expect(hangRes).toMatchObject({ ok: false, code: "TIMEOUT", retryable: true });

    const controller = new AbortController();
    const dnsAbort = secureFetchHtml("https://example.com/abort", {
      signal: controller.signal,
      __testDnsResolver: async () => new Promise(() => {}),
      __testTransport: createMockTransport(() => ({ statusCode: 200 })).transport,
    });
    controller.abort();
    expect(await dnsAbort).toMatchObject({
      ok: false,
      code: "EXTRACTION_CANCELLED",
      retryable: true,
    });
  });

  it("FIX-S9R-05: rejects forbidden raw Location chars, mismatched peer, missing peer, and changed query on redirect", async () => {
    // Raw forbidden chars in Location rejected before URL normalization.
    for (const rawLoc of [
      "https://example.com/a\\b",
      "https://example.com/a\nb",
      "https://example.com/with space",
      "https://user:pass@example.com/secret",
    ]) {
      const res = await secureFetchHtml("https://example.com/start", {
        __testDnsResolver: async () => [{ address: "93.184.216.34", family: 4 }],
        __testTransport: createMockTransport(() => ({
          statusCode: 302,
          headers: { location: rawLoc },
        })).transport,
      });
      expect(res).toMatchObject({ ok: false, code: "UNSAFE_REDIRECT", retryable: false });
    }

    // Missing socket remoteAddress fails closed.
    const missingPeer = await secureFetchHtml("https://example.com/missing-peer", {
      __testDnsResolver: async () => [{ address: "93.184.216.34", family: 4 }],
      __testTransport: createMockTransport(() => ({
        statusCode: 200,
        headers: { "content-type": "text/html" },
        chunks: ["<p>ok</p>"],
        remoteAddress: "",
      })).transport,
    });
    expect(missingPeer).toMatchObject({
      ok: false,
      code: "DNS_VALIDATION_FAILED",
      retryable: false,
    });

    // Query consent granted for `?page=1` does NOT transfer to redirect introducing `?other=999`!
    const changedQuery = await secureFetchHtml("https://example.com/list?page=1", {
      allowQueryParams: true,
      __testDnsResolver: async () => [{ address: "93.184.216.34", family: 4 }],
      __testTransport: createMockTransport(() => ({
        statusCode: 302,
        headers: { location: "https://example.com/other?other=999" },
      })).transport,
    });
    expect(changedQuery).toMatchObject({ ok: false, code: "UNSAFE_REDIRECT", retryable: false });
  });

  it("Stage 09-R2: binds query consent strictly to original origin + query and never restores after crossing origins", async () => {
    // 1. Identical query parameters on a DIFFERENT origin MUST be rejected with ZERO requests to target origin.
    const crossOriginMock = createMockTransport((opts) => {
      if (
        opts.hostname === "example.com" ||
        (opts.headers && String((opts.headers as Record<string, unknown>).Host) === "example.com")
      ) {
        return {
          statusCode: 302,
          headers: { location: "https://other.example.net/list?page=1" },
        };
      }
      return {
        statusCode: 200,
        headers: { "content-type": "text/html" },
        chunks: ["<p>should never be fetched</p>"],
      };
    });
    const crossOrigin = await secureFetchHtml("https://example.com/list?page=1", {
      allowQueryParams: true,
      __testDnsResolver: async () => [{ address: "93.184.216.34", family: 4 }],
      __testTransport: crossOriginMock.transport,
    });
    expect(crossOrigin).toMatchObject({ ok: false, code: "UNSAFE_REDIRECT", retryable: false });
    expect(crossOriginMock.calls).toHaveLength(1);
    expect((crossOriginMock.calls[0]?.opts.headers as Record<string, unknown>)?.Host).toBe(
      "example.com",
    );

    // 2. Changed query parameters on the SAME origin MUST be rejected with ZERO requests to target path.
    const sameOriginChangedMock = createMockTransport(() => ({
      statusCode: 302,
      headers: { location: "https://example.com/other?page=2" },
    }));
    const sameOriginChanged = await secureFetchHtml("https://example.com/list?page=1", {
      allowQueryParams: true,
      __testDnsResolver: async () => [{ address: "93.184.216.34", family: 4 }],
      __testTransport: sameOriginChangedMock.transport,
    });
    expect(sameOriginChanged).toMatchObject({
      ok: false,
      code: "UNSAFE_REDIRECT",
      retryable: false,
    });
    expect(sameOriginChangedMock.calls).toHaveLength(1);
    expect(sameOriginChangedMock.calls[0]?.opts.path).toBe("/list?page=1");

    // 3. Permissible SAME-ORIGIN redirect keeping identical query string succeeds.
    const sameOriginOkMock = createMockTransport((opts) => {
      if (opts.path === "/old?page=1") {
        return { statusCode: 301, headers: { location: "https://example.com/new?page=1" } };
      }
      return {
        statusCode: 200,
        headers: { "content-type": "text/html" },
        chunks: ["<p>Same origin query OK</p>"],
      };
    });
    const sameOriginOk = await secureFetchHtml("https://example.com/old?page=1", {
      allowQueryParams: true,
      __testDnsResolver: async () => [{ address: "93.184.216.34", family: 4 }],
      __testTransport: sameOriginOkMock.transport,
    });
    expect(sameOriginOk.ok).toBe(true);
    if (sameOriginOk.ok) {
      expect(sameOriginOk.finalUrl).toBe("https://example.com/new?page=1");
      expect(sameOriginOk.redirectCount).toBe(1);
    }
    expect(sameOriginOkMock.calls).toHaveLength(2);

    // 4. Safe QUERYLESS redirect to another origin succeeds.
    const querylessCrossMock = createMockTransport((opts) => {
      if (opts.path === "/list?page=1") {
        return { statusCode: 302, headers: { location: "https://other.example.net/clean" } };
      }
      return {
        statusCode: 200,
        headers: { "content-type": "text/html" },
        chunks: ["<p>Clean cross-origin OK</p>"],
      };
    });
    const querylessCross = await secureFetchHtml("https://example.com/list?page=1", {
      allowQueryParams: true,
      __testDnsResolver: async () => [{ address: "93.184.216.34", family: 4 }],
      __testTransport: querylessCrossMock.transport,
    });
    expect(querylessCross.ok).toBe(true);
    if (querylessCross.ok) {
      expect(querylessCross.finalUrl).toBe("https://other.example.net/clean");
      expect(querylessCross.hadQueryParams).toBe(false);
    }
    expect(querylessCrossMock.calls).toHaveLength(2);

    // 5. Multi-hop bounce (originA?page=1 -> originB/clean -> originA?page=1) MUST NOT restore consent
    //    and MUST send ZERO HTTP requests to the final bounced destination!
    const bounceMock = createMockTransport((opts) => {
      if (opts.path === "/a?page=1") {
        return { statusCode: 302, headers: { location: "https://other.example.net/clean" } };
      }
      if (opts.path === "/clean") {
        return { statusCode: 302, headers: { location: "https://example.com/b?page=1" } };
      }
      return {
        statusCode: 200,
        headers: { "content-type": "text/html" },
        chunks: ["<p>Must never be reached</p>"],
      };
    });
    const bounce = await secureFetchHtml("https://example.com/a?page=1", {
      allowQueryParams: true,
      __testDnsResolver: async () => [{ address: "93.184.216.34", family: 4 }],
      __testTransport: bounceMock.transport,
    });
    expect(bounce).toMatchObject({ ok: false, code: "UNSAFE_REDIRECT", retryable: false });
    expect(bounceMock.calls).toHaveLength(2);
    expect(bounceMock.calls.map((c) => c.opts.path)).toEqual(["/a?page=1", "/clean"]);
  });

  it("FIX-S9R-05: real controlled local Node HTTP server verifies pinned IP transport & redirects", async () => {
    const httpMod = await import("node:http");
    let hits = 0;
    const server = httpMod.createServer((req, res) => {
      hits += 1;
      if (req.url === "/redir") {
        res.writeHead(302, { Location: "/target" });
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        "<!doctype html><title>Real HTTP Fixture</title><p>Hello from real loopback socket.</p>",
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    try {
      // Rewrite ONLY the socket connect port via test-only transport wrapper; keep real http.request!
      const testHttpRequest: typeof httpMod.request = ((
        opts: httpMod.RequestOptions,
        cb?: (res: httpMod.IncomingMessage) => void,
      ) => httpMod.request({ ...opts, port }, cb)) as typeof httpMod.request;

      const res = await secureFetchHtml("http://fixture.example.com/redir", {
        __testDnsResolver: async () => [{ address: "127.0.0.1", family: 4 }],
        __testIpValidator: (ip) =>
          ip === "127.0.0.1"
            ? { allowed: true, family: 4, normalizedIp: "127.0.0.1" }
            : { allowed: false, reason: "test_only_127" },
        __testTransport: {
          httpRequest: testHttpRequest,
          httpsRequest: (await import("node:https")).request,
        },
      });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.html).toContain("Real HTTP Fixture");
        expect(res.redirectCount).toBe(1);
        expect(res.finalUrl).toBe("http://fixture.example.com/target");
      }
      expect(hits).toBe(2);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("FIX-S9R-05: real controlled local HTTPS TLS server verifies CA trust, SNI hostname match, and fails closed on untrusted/mismatched certs", async () => {
    const { execFileSync } = await import("node:child_process");
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const httpsMod = await import("node:https");
    const httpMod = await import("node:http");

    const opensslCandidates = [
      "openssl",
      ...(process.platform === "win32"
        ? [
            "C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe",
            "C:\\Program Files\\Git\\usr\\bin\\openssl.exe",
          ]
        : []),
    ];
    let opensslBin: string | null = null;
    for (const candidate of opensslCandidates) {
      try {
        execFileSync(candidate, ["version"], { stdio: "ignore" });
        opensslBin = candidate;
        break;
      } catch {
        // Try next candidate.
      }
    }
    if (!opensslBin) {
      return;
    }

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sr-s9r-tls-"));
    let server: import("node:https").Server | undefined;
    try {
      const keyPath = path.join(dir, "server.key");
      const certPath = path.join(dir, "server.crt");
      const cfgPath = path.join(dir, "openssl.cnf");
      fs.writeFileSync(
        cfgPath,
        [
          "[req]",
          "distinguished_name=req_dn",
          "x509_extensions=v3_ext",
          "prompt=no",
          "[req_dn]",
          "CN=tls-fixture.example.test",
          "[v3_ext]",
          "subjectAltName=DNS:tls-fixture.example.test",
          "basicConstraints=CA:TRUE",
        ].join("\n"),
        "utf8",
      );
      execFileSync(
        opensslBin,
        [
          "req",
          "-x509",
          "-newkey",
          "rsa:2048",
          "-sha256",
          "-days",
          "1",
          "-nodes",
          "-keyout",
          keyPath,
          "-out",
          certPath,
          "-config",
          cfgPath,
        ],
        { stdio: "ignore" },
      );

      const key = fs.readFileSync(keyPath);
      const cert = fs.readFileSync(certPath);

      server = httpsMod.createServer({ key, cert }, (_req, res) => {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end("<!doctype html><title>TLS Verified</title><p>Secure loopback OK.</p>");
      });
      await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;

      // 1. Trusted CA + matching SNI/SAN hostname succeeds with real TLS handshake.
      const trustedHttpsRequest: typeof httpsMod.request = ((
        opts: httpsMod.RequestOptions,
        cb?: (res: httpMod.IncomingMessage) => void,
      ) => httpsMod.request({ ...opts, port, ca: cert }, cb)) as typeof httpsMod.request;

      const okRes = await secureFetchHtml("https://tls-fixture.example.test/page", {
        __testDnsResolver: async () => [{ address: "127.0.0.1", family: 4 }],
        __testIpValidator: (ip) =>
          ip === "127.0.0.1"
            ? { allowed: true, family: 4, normalizedIp: "127.0.0.1" }
            : { allowed: false, reason: "test_only_127" },
        __testTransport: { httpRequest: httpMod.request, httpsRequest: trustedHttpsRequest },
      });
      expect(okRes.ok).toBe(true);
      if (okRes.ok) {
        expect(okRes.html).toContain("TLS Verified");
      }

      // 2. Hostname mismatch against valid trusted CA fails closed with TLS_VALIDATION_FAILED.
      const mismatchRes = await secureFetchHtml("https://wrong-host.example.test/page", {
        __testDnsResolver: async () => [{ address: "127.0.0.1", family: 4 }],
        __testIpValidator: (ip) =>
          ip === "127.0.0.1"
            ? { allowed: true, family: 4, normalizedIp: "127.0.0.1" }
            : { allowed: false, reason: "test_only_127" },
        __testTransport: { httpRequest: httpMod.request, httpsRequest: trustedHttpsRequest },
      });
      expect(mismatchRes).toMatchObject({
        ok: false,
        code: "TLS_VALIDATION_FAILED",
        retryable: false,
      });

      // 3. Untrusted self-signed cert (default system trust store) fails closed with TLS_VALIDATION_FAILED.
      const untrustedHttpsRequest: typeof httpsMod.request = ((
        opts: httpsMod.RequestOptions,
        cb?: (res: httpMod.IncomingMessage) => void,
      ) => httpsMod.request({ ...opts, port }, cb)) as typeof httpsMod.request;

      const untrustedRes = await secureFetchHtml("https://tls-fixture.example.test/page", {
        __testDnsResolver: async () => [{ address: "127.0.0.1", family: 4 }],
        __testIpValidator: (ip) =>
          ip === "127.0.0.1"
            ? { allowed: true, family: 4, normalizedIp: "127.0.0.1" }
            : { allowed: false, reason: "test_only_127" },
        __testTransport: { httpRequest: httpMod.request, httpsRequest: untrustedHttpsRequest },
      });
      expect(untrustedRes).toMatchObject({
        ok: false,
        code: "TLS_VALIDATION_FAILED",
        retryable: false,
      });
    } finally {
      if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
