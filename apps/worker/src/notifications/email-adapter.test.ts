import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadNotificationWorkerConfig } from "./config.js";
import {
  BrevoReminderEmailAdapter,
  DisabledReminderEmailAdapter,
  LocalOutboxReminderEmailAdapter,
  MemoryReminderEmailAdapter,
} from "./email-adapter.js";

const SAMPLE_MSG = {
  to: "alice@example.invalid",
  subject: "[SaveDue] You have a reminder due",
  text: "Plain text reminder",
  html: "<p>HTML reminder</p>",
  occurrenceKey: "reminder:11111111-1111-4111-8111-111111111111:1800000000000:email",
  unsubscribeUrl: "https://savedue.example.invalid/unsubscribe?token=" + "x".repeat(43),
};

const tmpDirs: string[] = [];
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Stage 12 notification worker config & email adapters", () => {
  it("validates server-only notification worker config and fails closed in production", () => {
    const def = loadNotificationWorkerConfig({});
    expect(def.transport).toBe("disabled");
    expect(def.discoveryBatchSize).toBe(50);

    expect(() =>
      loadNotificationWorkerConfig({
        NODE_ENV: "production",
        REMINDER_EMAIL_TRANSPORT: "local-outbox",
      }),
    ).toThrow(/forbidden/);

    expect(() =>
      loadNotificationWorkerConfig({
        NODE_ENV: "production",
        REMINDER_EMAIL_TRANSPORT: "memory",
      }),
    ).toThrow(/forbidden/);

    expect(() =>
      loadNotificationWorkerConfig({
        REMINDER_EMAIL_TRANSPORT: "brevo",
      }),
    ).toThrow(/REMINDER_BREVO_API_KEY/);

    expect(() =>
      loadNotificationWorkerConfig({
        NODE_ENV: "production",
        REMINDER_EMAIL_TRANSPORT: "brevo",
        REMINDER_BREVO_API_KEY: "test_secret_key_value_1234",
        REMINDER_EMAIL_FROM_ADDRESS: "noreply@example.invalid",
        REMINDER_APP_PUBLIC_ORIGIN: "http://insecure.example.invalid",
      }),
    ).toThrow(/https:\/\//);

    // FIX-S12R-06: Reject userinfo, path, query, fragment in REMINDER_APP_PUBLIC_ORIGIN
    for (const badOrigin of [
      "https://user:pass@example.invalid",
      "https://example.invalid/subpath",
      "https://example.invalid?x=1",
      "https://example.invalid#frag",
    ]) {
      expect(() => loadNotificationWorkerConfig({ REMINDER_APP_PUBLIC_ORIGIN: badOrigin })).toThrow(
        /Invalid worker notification configuration/,
      );
    }
  });

  it("supports disabled, memory, and local-outbox transports cleanly", async () => {
    const disabled = new DisabledReminderEmailAdapter();
    expect(disabled.isEnabled).toBe(false);
    expect(await disabled.send(SAMPLE_MSG)).toEqual({
      outcome: "suppressed",
      errorCode: "REMINDER_EMAIL_DISABLED",
    });

    const mem = new MemoryReminderEmailAdapter();
    const memRes = await mem.send(SAMPLE_MSG);
    expect(memRes.outcome).toBe("accepted");
    expect(mem.messages).toHaveLength(1);

    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "sr-s12-outbox-"));
    tmpDirs.push(outDir);
    const outbox = new LocalOutboxReminderEmailAdapter(outDir);
    const outRes = await outbox.send(SAMPLE_MSG);
    expect(outRes.outcome).toBe("accepted");
    const files = fs.readdirSync(outDir);
    expect(files).toHaveLength(1);
    const content = JSON.parse(fs.readFileSync(path.join(outDir, files[0]!), "utf8"));
    expect(content.kind).toBe("reminder_due");
    expect(content.occurrenceKey).toBe(SAMPLE_MSG.occurrenceKey);
    expect(content.html).toBe(SAMPLE_MSG.html);
    expect(content.text).toBe(SAMPLE_MSG.text);
  });

  it("classifies Brevo HTTP, network, timeout, redirect, oversized, and malformed responses conservatively without leaking credentials", async () => {
    const secret = "xkeysib-super-secret-canary-99999";
    const mk = (fetchImpl: typeof fetch, timeoutMs = 500) =>
      new BrevoReminderEmailAdapter({
        apiKey: secret,
        fromAddress: "noreply@savedue.example.invalid",
        fromName: "SaveDue",
        timeoutMs,
        fetchImpl,
      });

    // 1. 201 accepted with sanitised messageId AND verify htmlContent + textContent + no unsupported List-Unsubscribe-Post header
    let capturedHeaders: Record<string, string> | undefined;
    let capturedBody: { textContent?: string; htmlContent?: string } | undefined;
    const ok = await mk(
      vi.fn(async (_url, init) => {
        const parsedBody = JSON.parse(String(init?.body ?? "{}")) as {
          headers?: Record<string, string>;
          textContent?: string;
          htmlContent?: string;
        };
        capturedHeaders = parsedBody.headers;
        capturedBody = parsedBody;
        return new Response(JSON.stringify({ messageId: "<msg-123\r\n@brevo>" }), { status: 201 });
      }),
    ).send(SAMPLE_MSG);
    expect(ok).toEqual({ outcome: "accepted", providerReference: "<msg-123@brevo>" });
    expect(capturedBody?.textContent).toBe(SAMPLE_MSG.text);
    expect(capturedBody?.htmlContent).toBe(SAMPLE_MSG.html);
    expect(capturedHeaders?.["List-Unsubscribe"]).toBe(`<${SAMPLE_MSG.unsubscribeUrl}>`);
    expect(capturedHeaders?.["List-Unsubscribe-Post"]).toBeUndefined();

    // 2. 429 retryable with capped Retry-After (and unused body cancelled)
    let cancelled429 = false;
    const stream429 = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode("rate limited"));
      },
      cancel() {
        cancelled429 = true;
      },
    });
    const rl = await mk(
      vi.fn(async () => new Response(stream429, { status: 429, headers: { "retry-after": "12" } })),
    ).send(SAMPLE_MSG);
    expect(rl).toEqual({
      outcome: "retryable_failure",
      errorCode: "PROVIDER_RATE_LIMITED",
      retryAfterMs: 12_000,
    });
    await Promise.resolve();
    expect(cancelled429).toBe(true);

    // 3. 401/403/400 permanent failure (no secret leak)
    const authFail = await mk(
      vi.fn(async () => new Response(`bad key ${secret}`, { status: 401 })),
    ).send(SAMPLE_MSG);
    expect(authFail).toEqual({ outcome: "permanent_failure", errorCode: "PROVIDER_AUTH_FAILED" });
    expect(JSON.stringify(authFail)).not.toContain(secret);

    const badReq = await mk(vi.fn(async () => new Response("bad", { status: 400 }))).send(
      SAMPLE_MSG,
    );
    expect(badReq).toEqual({ outcome: "permanent_failure", errorCode: "PROVIDER_HTTP_400" });

    // 4. Unexpected redirect -> permanent failure
    const redir = await mk(
      vi.fn(async () => {
        throw new TypeError("redirect mode is set to error");
      }),
    ).send(SAMPLE_MSG);
    expect(redir).toEqual({ outcome: "permanent_failure", errorCode: "UNEXPECTED_REDIRECT" });

    // 5. ALL 5xx (including 503 WITH Retry-After) -> ambiguous (never blindly retried)
    const s500 = await mk(vi.fn(async () => new Response("boom", { status: 500 }))).send(
      SAMPLE_MSG,
    );
    expect(s500).toEqual({ outcome: "ambiguous", errorCode: "PROVIDER_HTTP_500_AMBIGUOUS" });

    let cancelled503 = false;
    const stream503 = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode("busy"));
      },
      cancel() {
        cancelled503 = true;
      },
    });
    const s503 = await mk(
      vi.fn(async () => new Response(stream503, { status: 503, headers: { "retry-after": "60" } })),
    ).send(SAMPLE_MSG);
    expect(s503).toEqual({ outcome: "ambiguous", errorCode: "PROVIDER_HTTP_503_AMBIGUOUS" });
    await Promise.resolve();
    expect(cancelled503).toBe(true);

    // 6. Malformed / empty / missing-messageId / oversized 2xx -> ambiguous
    const badJson = await mk(vi.fn(async () => new Response("not-json", { status: 200 }))).send(
      SAMPLE_MSG,
    );
    expect(badJson).toEqual({ outcome: "ambiguous", errorCode: "PROVIDER_MALFORMED_JSON" });

    const empty2xx = await mk(vi.fn(async () => new Response("", { status: 200 }))).send(
      SAMPLE_MSG,
    );
    expect(empty2xx).toEqual({ outcome: "ambiguous", errorCode: "PROVIDER_EMPTY_2XX_RESPONSE" });

    const emptyObj2xx = await mk(vi.fn(async () => new Response("{}", { status: 200 }))).send(
      SAMPLE_MSG,
    );
    expect(emptyObj2xx).toEqual({
      outcome: "ambiguous",
      errorCode: "PROVIDER_MISSING_MESSAGE_ID",
    });

    const blankMsgId2xx = await mk(
      vi.fn(async () => new Response(JSON.stringify({ messageId: "   \r\n" }), { status: 200 })),
    ).send(SAMPLE_MSG);
    expect(blankMsgId2xx).toEqual({
      outcome: "ambiguous",
      errorCode: "PROVIDER_MISSING_MESSAGE_ID",
    });

    const big2xx = await mk(
      vi.fn(async () => new Response("x".repeat(20_000), { status: 200 })),
    ).send(SAMPLE_MSG);
    expect(big2xx).toEqual({ outcome: "ambiguous", errorCode: "PROVIDER_RESPONSE_TOO_LARGE" });

    // 8. Pre-connect DNS failure -> retryable; mid-flight reset -> ambiguous
    const dnsFail = await mk(
      vi.fn(async () => {
        const e = new Error("fetch failed");
        Object.assign(e, { cause: { code: "ENOTFOUND" } });
        throw e;
      }),
    ).send(SAMPLE_MSG);
    expect(dnsFail).toEqual({
      outcome: "retryable_failure",
      errorCode: "PROVIDER_CONNECT_ENOTFOUND",
    });

    const resetFail = await mk(
      vi.fn(async () => {
        throw new Error("socket hang up");
      }),
    ).send(SAMPLE_MSG);
    expect(resetFail).toEqual({ outcome: "ambiguous", errorCode: "PROVIDER_NETWORK_AMBIGUOUS" });

    // 9. Timeout -> ambiguous
    const timedOut = await mk(
      vi.fn(
        (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      ),
      50,
    ).send(SAMPLE_MSG);
    expect(timedOut).toEqual({ outcome: "ambiguous", errorCode: "PROVIDER_TIMEOUT" });
  });
});
