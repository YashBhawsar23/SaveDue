import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { NOTIFICATION_LIMITS } from "@saved-resources/shared";
import { findWorkspaceRoot } from "@saved-resources/shared/env";
import type { NotificationWorkerConfig } from "./config.js";

export const BREVO_SMTP_EMAIL_ENDPOINT = "https://api.brevo.com/v3/smtp/email" as const;

export interface ReminderEmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Stable occurrence key (informational metadata; never assumed to guarantee provider dedup). */
  occurrenceKey: string;
  unsubscribeUrl: string;
}

export type ReminderEmailSendResult =
  | { outcome: "accepted"; providerReference: string | null }
  | { outcome: "retryable_failure"; errorCode: string; retryAfterMs?: number }
  | { outcome: "permanent_failure"; errorCode: string }
  | { outcome: "ambiguous"; errorCode: string }
  | { outcome: "suppressed"; errorCode: string };

export interface ReminderEmailAdapter {
  readonly providerName: string;
  readonly isEnabled: boolean;
  send(message: ReminderEmailMessage, signal?: AbortSignal): Promise<ReminderEmailSendResult>;
}

export class DisabledReminderEmailAdapter implements ReminderEmailAdapter {
  readonly providerName = "disabled";
  readonly isEnabled = false;

  async send(): Promise<ReminderEmailSendResult> {
    return { outcome: "suppressed", errorCode: "REMINDER_EMAIL_DISABLED" };
  }
}

export interface StoredMemoryReminderEmail extends ReminderEmailMessage {
  id: string;
  createdAt: string;
}

export class MemoryReminderEmailAdapter implements ReminderEmailAdapter {
  readonly providerName = "memory";
  readonly isEnabled = true;
  readonly messages: StoredMemoryReminderEmail[] = [];

  async send(
    message: ReminderEmailMessage,
    signal?: AbortSignal,
  ): Promise<ReminderEmailSendResult> {
    if (signal?.aborted) {
      return { outcome: "retryable_failure", errorCode: "ABORTED_BEFORE_SEND" };
    }
    if (/[\r\n]/.test(message.subject) || /[\r\n]/.test(message.unsubscribeUrl)) {
      return { outcome: "permanent_failure", errorCode: "INVALID_EMAIL_HEADER_VALUE" };
    }
    const id = randomUUID();
    this.messages.push({ ...message, id, createdAt: new Date().toISOString() });
    return { outcome: "accepted", providerReference: `mem-${id}` };
  }

  clear(): void {
    this.messages.length = 0;
  }
}

export class LocalOutboxReminderEmailAdapter implements ReminderEmailAdapter {
  readonly providerName = "local-outbox";
  readonly isEnabled = true;
  readonly outboxDir: string;

  constructor(outboxDir?: string) {
    this.outboxDir = outboxDir
      ? path.resolve(outboxDir)
      : path.join(findWorkspaceRoot(), ".local", "email-outbox");
  }

  async send(
    message: ReminderEmailMessage,
    signal?: AbortSignal,
  ): Promise<ReminderEmailSendResult> {
    if (signal?.aborted) {
      return { outcome: "retryable_failure", errorCode: "ABORTED_BEFORE_SEND" };
    }
    if (/[\r\n]/.test(message.subject) || /[\r\n]/.test(message.unsubscribeUrl)) {
      return { outcome: "permanent_failure", errorCode: "INVALID_EMAIL_HEADER_VALUE" };
    }
    fs.mkdirSync(this.outboxDir, { recursive: true, mode: 0o700 });
    const id = randomUUID();
    const safeTs = new Date().toISOString().replace(/[:.]/g, "-");
    const filePath = path.join(this.outboxDir, `${safeTs}_reminder_due_${id}.json`);
    const record = {
      id,
      kind: "reminder_due",
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
      occurrenceKey: message.occurrenceKey,
      unsubscribeUrl: message.unsubscribeUrl,
      createdAt: new Date().toISOString(),
    };
    fs.writeFileSync(filePath, JSON.stringify(record, null, 2), {
      encoding: "utf8",
      mode: 0o600,
    });
    return { outcome: "accepted", providerReference: `outbox-${id}` };
  }
}

function parseRetryAfterMs(headerVal: string | null): number | undefined {
  if (!headerVal) return undefined;
  const trimmed = headerVal.trim();
  if (/^\d+$/.test(trimmed)) {
    const secs = Number(trimmed);
    if (Number.isFinite(secs) && secs >= 0) {
      return Math.min(secs * 1000, 300_000);
    }
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.min(Math.max(0, dateMs - Date.now()), 300_000);
  }
  return undefined;
}

async function readBoundedText(
  response: Response,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false; errorCode: string }> {
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null && contentLength.trim() !== "") {
    const parsedLength = Number(contentLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      await response.body?.cancel().catch(() => {});
      return { ok: false, errorCode: "PROVIDER_RESPONSE_TOO_LARGE" };
    }
    if (!Number.isFinite(parsedLength) || parsedLength < 0) {
      // Ignore malformed/negative Content-Length and rely on the streaming byte cap below.
    }
  }
  if (!response.body) {
    return { ok: true, text: "" };
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          return { ok: false, errorCode: "PROVIDER_RESPONSE_TOO_LARGE" };
        }
        chunks.push(value);
      }
    }
  } catch {
    return { ok: false, errorCode: "PROVIDER_RESPONSE_READ_ERROR" };
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(merged) };
}

function sanitizeProviderReference(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let cleaned = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code > 0x1f && code !== 0x7f) {
      cleaned += raw[i]!;
    }
  }
  const trimmed = cleaned.trim().slice(0, 128);
  return trimmed.length > 0 ? trimmed : null;
}

export interface BrevoAdapterOptions {
  apiKey: string;
  fromAddress: string;
  fromName: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
  endpointUrl?: string;
}

/**
 * Bounded, zero-redirect HTTPS adapter for Brevo Transactional SMTP API.
 *
 * Security & ambiguity policy:
 * - Fixed endpoint `https://api.brevo.com/v3/smtp/email` (override allowed only for tests).
 * - `redirect: "error"` prevents SSRF or credential leakage on unexpected redirects.
 * - HTML templates render token-bearing unsubscribe URLs as non-hyperlinked visible text
 *   to avoid observed Brevo HTML click-tracking rewrites. The standard SMTP
 *   `List-Unsubscribe` header is retained (provider/client handling is separate).
 * - Does NOT assume undocumented provider idempotency headers.
 * - 429 is definitively retryable (respecting capped `Retry-After`).
 * - 400/401/403/404/422 are permanent failures (stops retrying immediately).
 * - Timeouts, aborts, network errors, oversized/malformed 2xx responses (including missing/empty
 *   `messageId`), and ALL 5xx errors (including 503 with `Retry-After`) where acceptance cannot
 *   be ruled out are classified as `ambiguous` so automated retries never send duplicate emails.
 */
export class BrevoReminderEmailAdapter implements ReminderEmailAdapter {
  readonly providerName = "brevo";
  readonly isEnabled = true;
  private readonly apiKey: string;
  private readonly fromAddress: string;
  private readonly fromName: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly endpointUrl: string;

  constructor(options: BrevoAdapterOptions) {
    this.apiKey = options.apiKey;
    this.fromAddress = options.fromAddress;
    this.fromName = options.fromName;
    this.timeoutMs = options.timeoutMs;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.endpointUrl = options.endpointUrl ?? BREVO_SMTP_EMAIL_ENDPOINT;
    if (!this.endpointUrl.startsWith("https://") && !options.fetchImpl) {
      throw new Error("Brevo reminder email endpoint must use HTTPS.");
    }
  }

  async send(
    message: ReminderEmailMessage,
    signal?: AbortSignal,
  ): Promise<ReminderEmailSendResult> {
    if (signal?.aborted) {
      return { outcome: "retryable_failure", errorCode: "ABORTED_BEFORE_SEND" };
    }
    if (/[\r\n]/.test(message.subject) || /[\r\n]/.test(message.unsubscribeUrl)) {
      return { outcome: "permanent_failure", errorCode: "INVALID_EMAIL_HEADER_VALUE" };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("timeout")), this.timeoutMs);
    const onParentAbort = () => controller.abort(signal?.reason);
    signal?.addEventListener("abort", onParentAbort, { once: true });

    try {
      const payload = JSON.stringify({
        sender: { email: this.fromAddress, name: this.fromName },
        to: [{ email: message.to }],
        subject: message.subject,
        textContent: message.text,
        htmlContent: message.html,
        headers: {
          "List-Unsubscribe": `<${message.unsubscribeUrl}>`,
        },
      });

      const response = await this.fetchImpl(this.endpointUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "api-key": this.apiKey,
        },
        body: payload,
        redirect: "error",
        signal: controller.signal,
      });

      const discardBody = () => {
        void response.body?.cancel().catch(() => {});
      };

      // Unexpected redirect responses (if fetch didn't throw with redirect:"error") are permanent errors.
      if (response.status >= 300 && response.status < 400) {
        discardBody();
        return { outcome: "permanent_failure", errorCode: "UNEXPECTED_REDIRECT" };
      }

      if (response.status === 429) {
        discardBody();
        const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
        return {
          outcome: "retryable_failure",
          errorCode: "PROVIDER_RATE_LIMITED",
          ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
        };
      }

      if (response.status === 401 || response.status === 403) {
        discardBody();
        return { outcome: "permanent_failure", errorCode: "PROVIDER_AUTH_FAILED" };
      }

      if (response.status >= 400 && response.status < 500) {
        discardBody();
        return { outcome: "permanent_failure", errorCode: `PROVIDER_HTTP_${response.status}` };
      }

      if (response.status >= 500) {
        // ALL 5xx responses (including 503 with Retry-After) may occur after upstream relay handoff.
        // Classify conservatively as ambiguous so automated retries never send duplicate emails.
        discardBody();
        return { outcome: "ambiguous", errorCode: `PROVIDER_HTTP_${response.status}_AMBIGUOUS` };
      }

      if (response.status >= 200 && response.status < 300) {
        const bodyRes = await readBoundedText(
          response,
          NOTIFICATION_LIMITS.MAX_EMAIL_RESPONSE_BYTES,
        );
        if (!bodyRes.ok) {
          return { outcome: "ambiguous", errorCode: bodyRes.errorCode };
        }
        if (bodyRes.text.trim().length === 0) {
          return { outcome: "ambiguous", errorCode: "PROVIDER_EMPTY_2XX_RESPONSE" };
        }
        try {
          const parsed = JSON.parse(bodyRes.text) as Record<string, unknown>;
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            return { outcome: "ambiguous", errorCode: "PROVIDER_MALFORMED_RESPONSE" };
          }
          const ref = sanitizeProviderReference(parsed.messageId);
          if (!ref) {
            return { outcome: "ambiguous", errorCode: "PROVIDER_MISSING_MESSAGE_ID" };
          }
          return { outcome: "accepted", providerReference: ref };
        } catch {
          return { outcome: "ambiguous", errorCode: "PROVIDER_MALFORMED_JSON" };
        }
      }

      discardBody();
      return { outcome: "ambiguous", errorCode: `PROVIDER_HTTP_${response.status}_UNEXPECTED` };
    } catch (err) {
      if (controller.signal.aborted) {
        const reason = String(controller.signal.reason ?? "");
        return {
          outcome: "ambiguous",
          errorCode: reason.includes("timeout") ? "PROVIDER_TIMEOUT" : "PROVIDER_ABORTED_IN_FLIGHT",
        };
      }
      // Detect explicit redirect errors from fetch(..., { redirect: "error" }).
      const msg = err instanceof Error ? err.message.toLowerCase() : "";
      if (msg.includes("redirect")) {
        return { outcome: "permanent_failure", errorCode: "UNEXPECTED_REDIRECT" };
      }
      // DNS lookup failures (ENOTFOUND/EAI_AGAIN) occur definitively before TCP connect/body send.
      const code =
        err &&
        typeof err === "object" &&
        "cause" in err &&
        err.cause &&
        typeof err.cause === "object" &&
        "code" in err.cause
          ? String((err.cause as { code?: unknown }).code ?? "")
          : "";
      if (code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "ECONNREFUSED") {
        return { outcome: "retryable_failure", errorCode: `PROVIDER_CONNECT_${code}` };
      }
      // Mid-flight connection resets or unknown transport errors after request initiation are ambiguous!
      return { outcome: "ambiguous", errorCode: "PROVIDER_NETWORK_AMBIGUOUS" };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onParentAbort);
    }
  }
}

export function createReminderEmailAdapter(config: NotificationWorkerConfig): ReminderEmailAdapter {
  switch (config.transport) {
    case "disabled":
      return new DisabledReminderEmailAdapter();
    case "memory":
      return new MemoryReminderEmailAdapter();
    case "local-outbox":
      return new LocalOutboxReminderEmailAdapter(config.outboxDir);
    case "brevo":
      if (!config.brevoApiKey || !config.fromAddress) {
        throw new Error(
          "Brevo adapter requires REMINDER_BREVO_API_KEY and REMINDER_EMAIL_FROM_ADDRESS.",
        );
      }
      return new BrevoReminderEmailAdapter({
        apiKey: config.brevoApiKey,
        fromAddress: config.fromAddress,
        fromName: config.fromName,
        timeoutMs: config.requestTimeoutMs,
      });
  }
}
