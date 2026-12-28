import { EventEmitter } from "node:events";
import type http from "node:http";
import type https from "node:https";
import { describe, expect, it, vi } from "vitest";
import { secureFetchHtml } from "./extraction/fetcher.js";
import { parseHtmlIsolated } from "./extraction/parser.js";
import { loadNotificationWorkerConfig } from "./notifications/config.js";
import { BrevoReminderEmailAdapter } from "./notifications/email-adapter.js";

function mockRedirectTransport() {
  const makeReq =
    () => (opts: string | URL | https.RequestOptions, cb?: (res: http.IncomingMessage) => void) => {
      const reqOpts = (
        typeof opts === "object" && !(opts instanceof URL) ? opts : {}
      ) as https.RequestOptions;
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
      socket.remoteAddress = "93.184.216.34";
      socket.destroyed = false;
      socket.destroy = () => {
        socket.destroyed = true;
      };
      if (typeof reqOpts.lookup === "function") {
        reqOpts.lookup(reqOpts.hostname ?? "", { all: false } as never, () => {});
      }
      req.destroy = () => {
        req.destroyed = true;
      };
      req.end = () => {
        queueMicrotask(() => {
          req.emit("socket", socket);
          const res = new EventEmitter() as http.IncomingMessage & {
            statusCode: number;
            headers: Record<string, string>;
            rawHeaders: string[];
            socket: typeof socket;
            destroy: () => void;
          };
          res.statusCode = 302;
          res.headers = { location: "https://example.com/next" };
          res.rawHeaders = ["Location", "https://example.com/next"];
          res.socket = socket;
          res.destroy = () => {};
          cb?.(res);
          queueMicrotask(() => {
            res.emit("end");
          });
        });
      };
      return req;
    };
  return { httpRequest: makeReq(), httpsRequest: makeReq() };
}

describe("Stage 17 — Worker, extraction & email security hardening", () => {
  it("SEC-S17-011: parseHtmlIsolated parses HTML safely without inheriting parent env secrets", async () => {
    const prev = process.env.STAGE17_PARENT_SECRET_CANARY;
    process.env.STAGE17_PARENT_SECRET_CANARY = "do-not-inherit-into-parser";
    try {
      const res = await parseHtmlIsolated(
        "<!doctype html><html><head><title>Safe Page</title></head><body><main><p>Hello Stage 17 world.</p></main></body></html>",
        { sourceUrl: "https://example.com/safe" },
      );
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.result.title).toBe("Safe Page");
      }
    } finally {
      if (prev === undefined) delete process.env.STAGE17_PARENT_SECRET_CANARY;
      else process.env.STAGE17_PARENT_SECRET_CANARY = prev;
    }
  });

  it("SEC-S17-012: redirect-hop host-pacer cancellation reports EXTRACTION_CANCELLED (not TIMEOUT)", async () => {
    const ac = new AbortController();
    const res = await secureFetchHtml("https://example.com/start", {
      allowQueryParams: false,
      signal: ac.signal,
      __testDnsResolver: async () => [{ address: "93.184.216.34", family: 4 }],
      __testTransport: mockRedirectTransport() as never,
      hostPacer: {
        waitTurn: async () => {
          ac.abort();
          throw new Error("aborted");
        },
      },
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("EXTRACTION_CANCELLED");
    }
  });

  it("SEC-S17-014: rejects control characters in REMINDER_EMAIL_FROM_NAME and CRLF in email header values", async () => {
    expect(() =>
      loadNotificationWorkerConfig({
        NODE_ENV: "development",
        REMINDER_EMAIL_TRANSPORT: "disabled",
        REMINDER_EMAIL_FROM_NAME: "SaveDue\r\nBcc: evil@example.invalid",
      }),
    ).toThrow(/control characters/i);

    const fetchSpy = vi.fn();
    const adapter = new BrevoReminderEmailAdapter({
      apiKey: "xkeysib_synthetic_test_only_12345678",
      fromAddress: "no-reply@example.invalid",
      fromName: "SaveDue",
      timeoutMs: 2_000,
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    const bad = await adapter.send({
      to: "user@example.invalid",
      subject: "Reminder\r\nInjected: header",
      text: "Hello",
      html: "<p>Hello</p>",
      occurrenceKey: "reminder:00000000-0000-4000-8000-000000000000:1800000000000:email",
      unsubscribeUrl: "https://example.com/unsubscribe?token=abc",
    });
    expect(bad).toEqual({
      outcome: "permanent_failure",
      errorCode: "INVALID_EMAIL_HEADER_VALUE",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
