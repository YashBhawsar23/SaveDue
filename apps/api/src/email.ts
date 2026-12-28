import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { findWorkspaceRoot } from "@saved-resources/shared/env";
import type { EmailTransportMode } from "./config.js";

export type AuthEmailKind =
  "email_verification" | "resend_verification" | "password_reset" | "password_changed";

export interface AuthEmailMessage {
  kind: AuthEmailKind;
  to: string;
  subject: string;
  text: string;
  /** Unified HTML alternative generated via @saved-resources/shared email design system. */
  html?: string;
  /** Sensitive action URL (never logged or returned via public API). */
  actionUrl?: string;
  createdAt: string;
}

export interface StoredOutboxEmail extends AuthEmailMessage {
  id: string;
}

export interface AuthEmailAdapter {
  readonly mode: EmailTransportMode;
  send(message: AuthEmailMessage): Promise<void>;
}

/**
 * Fixed official Brevo transactional email HTTPS endpoint.
 * Intentionally NOT configurable in production so credentials can never be
 * redirected to an arbitrary or compromised endpoint.
 */
export const BREVO_TRANSACTIONAL_EMAIL_ENDPOINT = "https://api.brevo.com/v3/smtp/email";

export type EmailDeliveryErrorCode =
  | "invalid_credentials"
  | "invalid_sender"
  | "quota_exceeded"
  | "rate_limited"
  | "provider_error"
  | "unexpected_redirect"
  | "timeout"
  | "network_error"
  | "malformed_response";

/**
 * Strictly sanitised email delivery error.
 * NEVER carries raw provider response bodies, API keys, recipient addresses,
 * message contents, or sensitive authentication action URLs.
 */
export class EmailDeliveryError extends Error {
  readonly code: EmailDeliveryErrorCode;
  readonly statusCode?: number;

  constructor(code: EmailDeliveryErrorCode, statusCode?: number) {
    super(`Email delivery failed (${code})`);
    this.name = "EmailDeliveryError";
    this.code = code;
    if (statusCode !== undefined) {
      this.statusCode = statusCode;
    }
  }
}

export interface BrevoEmailAdapterOptions {
  apiKey: string;
  fromAddress: string;
  fromName: string;
  timeoutMs?: number;
  /** Injected fetch implementation for isolated automated testing only. */
  fetchFn?: typeof fetch;
}

/**
 * Production transactional email adapter using Brevo's fixed HTTPS API v3.
 *
 * Security & reliability invariants:
 * - Sends plain-text (`textContent`) and unified HTML (`htmlContent`, when provided)
 *   with zero remote images, fonts, JavaScript, or SaveDue tracking pixels.
 * - Confirmed provider limitation: Brevo account-level open/click tracking cannot be
 *   fully disabled on this account and rewrites explicit HTML hyperlinks. Token-bearing
 *   verification and password-reset URLs are therefore rendered as non-hyperlinked
 *   visible HTML text (and plain text), never as HTML anchor `href` attributes.
 *   Note that email clients may still auto-linkify visible URLs and the provider
 *   still processes message content.
 * - Server-only `api-key` header (never placed in URL query strings).
 * - Uses `redirect: "error"` so unexpected HTTP redirects fail closed.
 * - Bounded request timeout via `AbortController`.
 * - Zero blind retries on ambiguous timeouts, network failures, or 5xx errors.
 * - Provider acceptance (`200`/`201`/`202` + `messageId`) is NOT treated as inbox delivery proof.
 * - Never exposes or logs raw provider bodies, secrets, recipients, or action URLs.
 */
export class BrevoEmailAdapter implements AuthEmailAdapter {
  readonly mode: EmailTransportMode = "brevo";
  private readonly apiKey: string;
  private readonly fromAddress: string;
  private readonly fromName: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(options: BrevoEmailAdapterOptions) {
    if (!options.apiKey || options.apiKey.trim().length < 16) {
      throw new Error("Invalid API configuration: BREVO_API_KEY is required for Brevo transport.");
    }
    if (!options.fromAddress || !options.fromAddress.includes("@")) {
      throw new Error(
        "Invalid API configuration: EMAIL_FROM_ADDRESS is required for Brevo transport.",
      );
    }
    this.apiKey = options.apiKey.trim();
    this.fromAddress = options.fromAddress.trim();
    this.fromName = (options.fromName || "SaveDue").trim();
    this.timeoutMs = options.timeoutMs ?? 5000;
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
  }

  async send(message: AuthEmailMessage): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, this.timeoutMs);

    let response: Response;
    try {
      response = await this.fetchFn(BREVO_TRANSACTIONAL_EMAIL_ENDPOINT, {
        method: "POST",
        redirect: "error",
        signal: controller.signal,
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "api-key": this.apiKey,
        },
        body: JSON.stringify({
          sender: {
            name: this.fromName,
            email: this.fromAddress,
          },
          to: [{ email: message.to }],
          subject: message.subject,
          textContent: message.text,
          ...(message.html !== undefined ? { htmlContent: message.html } : {}),
        }),
      });
    } catch (err) {
      clearTimeout(timer);
      if (controller.signal.aborted) {
        throw new EmailDeliveryError("timeout");
      }
      if (err instanceof TypeError && /redirect/i.test(err.message)) {
        throw new EmailDeliveryError("unexpected_redirect");
      }
      throw new EmailDeliveryError("network_error");
    }

    try {
      if (response.status >= 300 && response.status < 400) {
        throw new EmailDeliveryError("unexpected_redirect", response.status);
      }
      if (response.status === 401 || response.status === 403) {
        throw new EmailDeliveryError("invalid_credentials", response.status);
      }
      if (response.status === 400) {
        // Check safely for sender-related code without forwarding raw body text.
        const raw = await response.text().catch(() => "");
        if (/sender/i.test(raw)) {
          throw new EmailDeliveryError("invalid_sender", response.status);
        }
        throw new EmailDeliveryError("provider_error", response.status);
      }
      if (response.status === 402) {
        throw new EmailDeliveryError("quota_exceeded", response.status);
      }
      if (response.status === 429) {
        throw new EmailDeliveryError("rate_limited", response.status);
      }
      if (!response.ok) {
        throw new EmailDeliveryError("provider_error", response.status);
      }

      // Expect valid JSON response containing a non-empty string `messageId`.
      let parsed: unknown;
      try {
        parsed = await response.json();
      } catch {
        throw new EmailDeliveryError("malformed_response", response.status);
      }
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        !("messageId" in parsed) ||
        typeof (parsed as { messageId: unknown }).messageId !== "string" ||
        (parsed as { messageId: string }).messageId.trim().length === 0
      ) {
        throw new EmailDeliveryError("malformed_response", response.status);
      }
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Isolated in-memory email transport for automated tests.
 * Never touches the filesystem or external networks.
 */
export class MemoryEmailAdapter implements AuthEmailAdapter {
  readonly mode: EmailTransportMode = "memory";
  readonly messages: StoredOutboxEmail[] = [];

  async send(message: AuthEmailMessage): Promise<void> {
    this.messages.push({
      ...message,
      id: randomUUID(),
    });
  }

  clear(): void {
    this.messages.length = 0;
  }

  getLatestFor(email: string, kind?: AuthEmailKind): StoredOutboxEmail | undefined {
    const normalized = email.trim().toLowerCase();
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const candidate = this.messages[i];
      if (
        candidate &&
        candidate.to.toLowerCase() === normalized &&
        (kind === undefined || candidate.kind === kind)
      ) {
        return candidate;
      }
    }
    return undefined;
  }
}

/**
 * Local development-only file outbox stored inside ignored `.local/email-outbox/`.
 * Never exposes message contents via HTTP and uses restrictive file permissions.
 * Forbidden in `production`.
 */
export class LocalOutboxEmailAdapter implements AuthEmailAdapter {
  readonly mode: EmailTransportMode = "local-outbox";
  readonly outboxDir: string;

  constructor(outboxDir?: string) {
    this.outboxDir = outboxDir
      ? path.resolve(outboxDir)
      : path.join(findWorkspaceRoot(), ".local", "email-outbox");
  }

  async send(message: AuthEmailMessage): Promise<void> {
    fs.mkdirSync(this.outboxDir, { recursive: true, mode: 0o700 });
    const id = randomUUID();
    const record: StoredOutboxEmail = { ...message, id };
    const safeTimestamp = message.createdAt.replace(/[:.]/g, "-");
    const filePath = path.join(this.outboxDir, `${safeTimestamp}_${message.kind}_${id}.json`);
    fs.writeFileSync(filePath, JSON.stringify(record, null, 2), {
      encoding: "utf8",
      mode: 0o600,
    });
  }
}

/**
 * Fail-closed adapter factory. Refuses dev/test/unconfigured transports in production.
 */
export function createEmailAdapter(options: {
  nodeEnv: "development" | "test" | "production";
  mode: EmailTransportMode;
  outboxDir?: string;
  brevoApiKey?: string;
  fromAddress?: string;
  fromName?: string;
  requestTimeoutMs?: number;
}): AuthEmailAdapter {
  if (options.mode === "brevo") {
    if (!options.brevoApiKey || !options.fromAddress) {
      throw new Error(
        "Invalid API configuration: BREVO_API_KEY and EMAIL_FROM_ADDRESS are required when EMAIL_TRANSPORT=brevo.",
      );
    }
    return new BrevoEmailAdapter({
      apiKey: options.brevoApiKey,
      fromAddress: options.fromAddress,
      fromName: options.fromName ?? "SaveDue",
      ...(options.requestTimeoutMs !== undefined ? { timeoutMs: options.requestTimeoutMs } : {}),
    });
  }
  if (options.nodeEnv === "production") {
    throw new Error(
      "Invalid API configuration: Production email provider is not configured; refusing to fall back to local-outbox or memory transport.",
    );
  }
  if (options.mode === "memory") {
    return new MemoryEmailAdapter();
  }
  if (options.mode === "local-outbox") {
    return new LocalOutboxEmailAdapter(options.outboxDir);
  }
  throw new Error(
    "Invalid API configuration: EMAIL_TRANSPORT is unconfigured. Use 'local-outbox' in development, 'memory' in tests, or 'brevo' in production.",
  );
}
