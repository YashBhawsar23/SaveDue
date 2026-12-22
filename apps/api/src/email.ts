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
 * Fail-closed adapter factory. Refuses dev/test transports in production.
 */
export function createEmailAdapter(options: {
  nodeEnv: "development" | "test" | "production";
  mode: EmailTransportMode;
  outboxDir?: string;
}): AuthEmailAdapter {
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
    "Invalid API configuration: EMAIL_TRANSPORT is unconfigured. Use 'local-outbox' in development or 'memory' in tests.",
  );
}
