import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FastifyRequest } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildTrustedAuthUrl,
  sanitizeAuthCallbackUrl,
  stripTokenFromAuthBody,
  validateRequestOrigin,
} from "./auth-security.js";
import { loadApiConfig } from "./config.js";
import { LocalOutboxEmailAdapter, MemoryEmailAdapter, createEmailAdapter } from "./email.js";

const VALID_SECRET = "s3cr3t_test_value_with_entropy_1234567890abcdef";
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Stage 03 API auth configuration", () => {
  it("fails closed in production for missing/placeholder secrets, HTTP origins, and dev email transports", () => {
    expect(() => loadApiConfig({ NODE_ENV: "production" })).toThrow(/BETTER_AUTH_SECRET/);
    expect(() =>
      loadApiConfig({
        NODE_ENV: "production",
        BETTER_AUTH_SECRET: "a".repeat(40),
        APP_PUBLIC_ORIGIN: "https://app.example.invalid",
        EMAIL_TRANSPORT: "unconfigured",
      }),
    ).toThrow(/cryptographically random secret/);
    expect(() =>
      loadApiConfig({
        NODE_ENV: "production",
        BETTER_AUTH_SECRET: VALID_SECRET,
        APP_PUBLIC_ORIGIN: "http://app.example.invalid",
        EMAIL_TRANSPORT: "unconfigured",
      }),
    ).toThrow(/https:\/\//);
    expect(() =>
      loadApiConfig({
        NODE_ENV: "production",
        BETTER_AUTH_SECRET: VALID_SECRET,
        APP_PUBLIC_ORIGIN: "https://app.example.invalid",
        EMAIL_TRANSPORT: "local-outbox",
      }),
    ).toThrow(/forbidden in production/);
    expect(() =>
      loadApiConfig({
        NODE_ENV: "production",
        BETTER_AUTH_SECRET: VALID_SECRET,
        APP_PUBLIC_ORIGIN: "https://app.example.invalid",
        EMAIL_TRANSPORT: "memory",
      }),
    ).toThrow(/forbidden in production/);
    expect(() =>
      loadApiConfig({
        NODE_ENV: "test",
        TRUSTED_ORIGINS: "*",
      }),
    ).toThrow(/wildcards forbidden/);
  });

  it("rejects SESSION_ABSOLUTE_MAX_SECONDS smaller than SESSION_EXPIRES_IN_SECONDS", () => {
    expect(() =>
      loadApiConfig({
        NODE_ENV: "test",
        SESSION_EXPIRES_IN_SECONDS: "86400",
        SESSION_ABSOLUTE_MAX_SECONDS: "3600",
      }),
    ).toThrow(/SESSION_ABSOLUTE_MAX_SECONDS/);
  });
});

describe("origin/CSRF, trusted URL, callback, and token-stripping guards", () => {
  const trusted = ["http://127.0.0.1:5173"];

  const fakeReq = (method: string, headers: Record<string, string | undefined>) =>
    ({ method, headers }) as unknown as FastifyRequest;

  it("allows safe GETs and trusted Origins, rejects untrusted/null/missing cookie origins", () => {
    expect(
      validateRequestOrigin(fakeReq("GET", { origin: "https://evil.invalid" }), trusted),
    ).toEqual({
      ok: true,
    });
    expect(
      validateRequestOrigin(fakeReq("POST", { origin: "http://127.0.0.1:5173" }), trusted),
    ).toEqual({ ok: true });
    expect(
      validateRequestOrigin(fakeReq("POST", { origin: "https://evil.invalid" }), trusted).ok,
    ).toBe(false);
    expect(validateRequestOrigin(fakeReq("POST", { origin: "null" }), trusted).ok).toBe(false);
    expect(
      validateRequestOrigin(fakeReq("POST", { cookie: "better-auth.session_token=abc" }), trusted)
        .ok,
    ).toBe(false);
    expect(
      validateRequestOrigin(fakeReq("POST", { referer: "https://evil.invalid/page" }), trusted).ok,
    ).toBe(false);
    expect(
      validateRequestOrigin(fakeReq("POST", { referer: "http://127.0.0.1:5173/settings" }), trusted)
        .ok,
    ).toBe(true);
    expect(
      validateRequestOrigin(fakeReq("POST", { "sec-fetch-site": "cross-site" }), trusted).ok,
    ).toBe(false);
  });

  it("ignores spoofed Host headers when building trusted auth URLs and sanitises callbacks", () => {
    const url = buildTrustedAuthUrl("/api/auth/verify-email?token=abc", "http://127.0.0.1:5173");
    expect(url.origin).toBe("http://127.0.0.1:5173");
    expect(url.pathname).toBe("/api/auth/verify-email");

    expect(
      sanitizeAuthCallbackUrl("https://evil.example/steal", "http://127.0.0.1:5173", "/app"),
    ).toBe("http://127.0.0.1:5173/app");
    expect(sanitizeAuthCallbackUrl("//evil.example/steal", "http://127.0.0.1:5173", "/app")).toBe(
      "http://127.0.0.1:5173/app",
    );
    expect(
      sanitizeAuthCallbackUrl("/verify-email?verified=true", "http://127.0.0.1:5173", "/app"),
    ).toBe("http://127.0.0.1:5173/verify-email?verified=true");
  });

  it("strips raw session tokens from JSON auth bodies", () => {
    const stripped = stripTokenFromAuthBody(
      JSON.stringify({ token: "secret-raw-token", user: { id: "u1", email: "a@example.com" } }),
    );
    expect(stripped).not.toContain("secret-raw-token");
    expect(JSON.parse(stripped)).toEqual({ user: { id: "u1", email: "a@example.com" } });
  });
});

describe("auth email adapters", () => {
  it("stores messages in MemoryEmailAdapter and LocalOutboxEmailAdapter safely", async () => {
    const mem = new MemoryEmailAdapter();
    await mem.send({
      kind: "email_verification",
      to: "Alice@Example.invalid",
      subject: "Verify",
      text: "Hello",
      html: "<p>Hello</p>",
      actionUrl: "http://127.0.0.1:5173/verify?token=t1",
      createdAt: "2026-12-21T00:00:00.000Z",
    });
    expect(mem.getLatestFor("alice@example.invalid", "email_verification")?.actionUrl).toContain(
      "token=t1",
    );
    expect(mem.getLatestFor("alice@example.invalid", "email_verification")?.html).toBe(
      "<p>Hello</p>",
    );

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sr-outbox-"));
    tempDirs.push(dir);
    const local = new LocalOutboxEmailAdapter(dir);
    await local.send({
      kind: "password_reset",
      to: "bob@example.invalid",
      subject: "Reset",
      text: "Reset link",
      html: "<p>Reset link</p>",
      actionUrl: "http://127.0.0.1:5173/reset?token=t2",
      createdAt: "2026-12-21T00:00:00.000Z",
    });
    const files = fs.readdirSync(dir);
    expect(files).toHaveLength(1);
    const stored = fs.readFileSync(path.join(dir, files[0]!), "utf8");
    expect(stored).toContain("password_reset");
    expect(stored).toContain("<p>Reset link</p>");
  });

  it("refuses dev and test email adapters in production", () => {
    expect(() => createEmailAdapter({ nodeEnv: "production", mode: "local-outbox" })).toThrow(
      /production/i,
    );
    expect(() => createEmailAdapter({ nodeEnv: "production", mode: "memory" })).toThrow(
      /production/i,
    );
    expect(() => createEmailAdapter({ nodeEnv: "production", mode: "unconfigured" })).toThrow(
      /production/i,
    );
  });
});
