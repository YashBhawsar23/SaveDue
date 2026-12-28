import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { validateProductionDatabaseUrl } from "@saved-resources/database";
import { afterEach, describe, expect, it } from "vitest";
import { runProdMigrateCommand } from "../../../scripts/db-migrate-prod.mjs";
import { buildApp } from "./app.js";
import { loadApiConfig } from "./config.js";
import {
  BREVO_TRANSACTIONAL_EMAIL_ENDPOINT,
  BrevoEmailAdapter,
  EmailDeliveryError,
  createEmailAdapter,
} from "./email.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeTempWebDist(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sr-static-dist-"));
  tempDirs.push(dir);
  fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "index.html"),
    "<!doctype html><html><body><div id='root'>SPA_OK</div></body></html>",
    "utf8",
  );
  fs.writeFileSync(path.join(dir, "assets", "app-abc123.js"), "console.log('ok');", "utf8");
  fs.writeFileSync(path.join(dir, "assets", "app-abc123.css"), "body{}", "utf8");
  return dir;
}

describe("DEPLOY-01 — BrevoEmailAdapter security & error semantics", () => {
  const sampleMessage = {
    kind: "password_reset" as const,
    to: "secret-recipient@example.invalid",
    subject: "Reset your SaveDue password",
    text: "Reset link: https://savedue.example.invalid/api/auth/reset-password/SUPER_SECRET_TOKEN_987",
    html: `<p><a href="https://savedue.example.invalid/api/auth/reset-password/SUPER_SECRET_TOKEN_987">Reset password</a></p>`,
    actionUrl: "https://savedue.example.invalid/api/auth/reset-password/SUPER_SECRET_TOKEN_987",
    createdAt: "2026-12-25T00:00:00.000Z",
  };

  it("sends HTML + plain-text request to fixed official endpoint with api-key header, redirect:error, and zero query secrets", async () => {
    let seenUrl = "";
    let seenInit: RequestInit | undefined;
    const adapter = new BrevoEmailAdapter({
      apiKey: "xkeysib-synthetic-test-key-1234567890",
      fromAddress: "noreply@example.invalid",
      fromName: "SaveDue",
      fetchFn: async (input, init) => {
        seenUrl = String(input);
        seenInit = init;
        return new Response(JSON.stringify({ messageId: "<msg-123@brevo>" }), {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      },
    });

    await adapter.send(sampleMessage);
    expect(seenUrl).toBe(BREVO_TRANSACTIONAL_EMAIL_ENDPOINT);
    expect(seenUrl).not.toContain("?");
    expect(seenInit?.method).toBe("POST");
    expect(seenInit?.redirect).toBe("error");
    const headers = seenInit?.headers as Record<string, string>;
    expect(headers["api-key"]).toBe("xkeysib-synthetic-test-key-1234567890");
    const payload = JSON.parse(String(seenInit?.body)) as Record<string, unknown>;
    expect(payload.textContent).toBe(sampleMessage.text);
    expect(payload.htmlContent).toBe(sampleMessage.html);

    // Omitting html keeps plain-text-only callers backwards compatible.
    const plainOnly = { ...sampleMessage };
    delete (plainOnly as { html?: string }).html;
    await adapter.send(plainOnly);
    const plainPayload = JSON.parse(String(seenInit?.body)) as Record<string, unknown>;
    expect(plainPayload.textContent).toBe(plainOnly.text);
    expect(plainPayload).not.toHaveProperty("htmlContent");
  });

  it("maps provider failures, redirects, timeouts, network errors, and malformed responses cleanly without leaking secrets or retrying", async () => {
    const cases: Array<{
      label: string;
      fetchFn: typeof fetch;
      expectedCode: EmailDeliveryError["code"];
    }> = [
      {
        label: "invalid_credentials 401",
        fetchFn: async () =>
          new Response(JSON.stringify({ message: "BAD_KEY secret-recipient@example.invalid" }), {
            status: 401,
          }),
        expectedCode: "invalid_credentials",
      },
      {
        label: "invalid_sender 400",
        fetchFn: async () =>
          new Response(JSON.stringify({ message: "Unverified sender address" }), { status: 400 }),
        expectedCode: "invalid_sender",
      },
      {
        label: "quota_exceeded 402",
        fetchFn: async () => new Response("quota body", { status: 402 }),
        expectedCode: "quota_exceeded",
      },
      {
        label: "rate_limited 429",
        fetchFn: async () => new Response("rate limited body", { status: 429 }),
        expectedCode: "rate_limited",
      },
      {
        label: "provider_error 503",
        fetchFn: async () => new Response("internal provider dump", { status: 503 }),
        expectedCode: "provider_error",
      },
      {
        label: "unexpected_redirect 302",
        fetchFn: async () =>
          new Response("", { status: 302, headers: { location: "https://evil.invalid" } }),
        expectedCode: "unexpected_redirect",
      },
      {
        label: "unexpected_redirect TypeError",
        fetchFn: async () => {
          throw new TypeError("unexpected redirect mode");
        },
        expectedCode: "unexpected_redirect",
      },
      {
        label: "network_error",
        fetchFn: async () => {
          throw new TypeError("fetch failed");
        },
        expectedCode: "network_error",
      },
      {
        label: "malformed_json",
        fetchFn: async () => new Response("not-json", { status: 201 }),
        expectedCode: "malformed_response",
      },
      {
        label: "missing_messageId",
        fetchFn: async () => new Response(JSON.stringify({ ok: true }), { status: 201 }),
        expectedCode: "malformed_response",
      },
    ];

    for (const tc of cases) {
      let calls = 0;
      const adapter = new BrevoEmailAdapter({
        apiKey: "xkeysib-synthetic-test-key-1234567890",
        fromAddress: "noreply@example.invalid",
        fromName: "SaveDue",
        fetchFn: async (input, init) => {
          calls += 1;
          return tc.fetchFn(input, init);
        },
      });

      let caught: unknown;
      try {
        await adapter.send(sampleMessage);
      } catch (err) {
        caught = err;
      }
      expect(calls, tc.label).toBe(1);
      expect(caught, tc.label).toBeInstanceOf(EmailDeliveryError);
      const deliveryErr = caught as EmailDeliveryError;
      expect(deliveryErr.code, tc.label).toBe(tc.expectedCode);
      expect(deliveryErr.message).not.toContain("xkeysib-");
      expect(deliveryErr.message).not.toContain("SUPER_SECRET_TOKEN_987");
      expect(deliveryErr.message).not.toContain("secret-recipient@example.invalid");
      expect(deliveryErr.message).not.toContain("internal provider dump");
    }

    // Timeout case
    const timeoutAdapter = new BrevoEmailAdapter({
      apiKey: "xkeysib-synthetic-test-key-1234567890",
      fromAddress: "noreply@example.invalid",
      fromName: "SaveDue",
      timeoutMs: 25,
      fetchFn: async (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        }),
    });
    await expect(timeoutAdapter.send(sampleMessage)).rejects.toMatchObject({
      code: "timeout",
    });
  });

  it("enforces fail-closed production email configuration", () => {
    const baseProd = {
      NODE_ENV: "production",
      BETTER_AUTH_SECRET: "a_very_long_production_test_secret_with_entropy_123456",
      APP_PUBLIC_ORIGIN: "https://savedue.example.invalid",
      API_PUBLIC_ORIGIN: "https://savedue.example.invalid",
    };

    expect(() => loadApiConfig(baseProd)).toThrow(/EMAIL_TRANSPORT/);
    expect(() => loadApiConfig({ ...baseProd, EMAIL_TRANSPORT: "local-outbox" })).toThrow(
      /forbidden in production/i,
    );
    expect(() => loadApiConfig({ ...baseProd, EMAIL_TRANSPORT: "memory" })).toThrow(
      /forbidden in production/i,
    );
    expect(() => loadApiConfig({ ...baseProd, EMAIL_TRANSPORT: "brevo" })).toThrow(/BREVO_API_KEY/);
    expect(() =>
      loadApiConfig({
        ...baseProd,
        EMAIL_TRANSPORT: "brevo",
        BREVO_API_KEY: "xkeysib-synthetic-test-key-1234567890",
        EMAIL_FROM_ADDRESS: "not-an-email",
      }),
    ).toThrow(/EMAIL_FROM_ADDRESS/);

    const valid = loadApiConfig({
      ...baseProd,
      EMAIL_TRANSPORT: "brevo",
      BREVO_API_KEY: "xkeysib-synthetic-test-key-1234567890",
      EMAIL_FROM_ADDRESS: "noreply@example.invalid",
    });
    expect(valid.EMAIL_TRANSPORT).toBe("brevo");
    expect(
      createEmailAdapter({
        nodeEnv: "production",
        mode: "brevo",
        brevoApiKey: valid.BREVO_API_KEY,
        fromAddress: valid.EMAIL_FROM_ADDRESS,
        fromName: valid.EMAIL_FROM_NAME,
      }),
    ).toBeInstanceOf(BrevoEmailAdapter);
  });
});

describe("DEPLOY-02 & DEPLOY-06 — beta allowlist and PORT/API_PORT validation", () => {
  it("validates, normalises, and fails closed on empty or malformed beta allowlists", () => {
    expect(() => loadApiConfig({ NODE_ENV: "test", BETA_ALLOWLIST_ENABLED: "true" })).toThrow(
      /BETA_ALLOWED_EMAILS/,
    );
    expect(() =>
      loadApiConfig({
        NODE_ENV: "test",
        BETA_ALLOWLIST_ENABLED: "true",
        BETA_ALLOWED_EMAILS: "   ",
      }),
    ).toThrow(/BETA_ALLOWED_EMAILS/);
    expect(() =>
      loadApiConfig({
        NODE_ENV: "test",
        BETA_ALLOWLIST_ENABLED: "true",
        BETA_ALLOWED_EMAILS: "ok@example.invalid, not-valid",
      }),
    ).toThrow(/BETA_ALLOWED_EMAILS/);

    const cfg = loadApiConfig({
      NODE_ENV: "test",
      BETA_ALLOWLIST_ENABLED: "true",
      BETA_ALLOWED_EMAILS: "  Alice@Example.Invalid , bob@example.invalid ",
    });
    expect([...cfg.BETA_ALLOWED_EMAILS].sort()).toEqual([
      "alice@example.invalid",
      "bob@example.invalid",
    ]);
  });

  it("handles PORT vs API_PORT deterministically and defaults production host/static flags", () => {
    expect(loadApiConfig({ NODE_ENV: "test", PORT: "10000" }).API_PORT).toBe(10000);
    expect(loadApiConfig({ NODE_ENV: "test", API_PORT: "4000" }).API_PORT).toBe(4000);
    expect(loadApiConfig({ NODE_ENV: "test", PORT: "10000", API_PORT: "10000" }).API_PORT).toBe(
      10000,
    );
    expect(() => loadApiConfig({ NODE_ENV: "test", PORT: "10000", API_PORT: "3001" })).toThrow(
      /Conflicts with PORT/,
    );

    const prod = loadApiConfig({
      NODE_ENV: "production",
      BETTER_AUTH_SECRET: "a_very_long_production_test_secret_with_entropy_123456",
      APP_PUBLIC_ORIGIN: "https://savedue.example.invalid",
      API_PUBLIC_ORIGIN: "https://savedue.example.invalid",
      EMAIL_TRANSPORT: "brevo",
      BREVO_API_KEY: "xkeysib-synthetic-test-key-1234567890",
      EMAIL_FROM_ADDRESS: "noreply@example.invalid",
    });
    expect(prod.API_HOST).toBe("0.0.0.0");
    expect(prod.SERVE_STATIC_WEB).toBe(true);
    expect(prod.API_DOCS_ENABLED).toBe(false);
  });
});

describe("DEPLOY-03 — strict production TLS and migration runner safeguards", () => {
  it("accepts sslmode=verify-full only and rejects weaker or ambiguous production DB URLs", () => {
    expect(
      validateProductionDatabaseUrl(
        "postgresql://saved_resources_app:synthetic_pw@db.example.invalid/savedue?sslmode=verify-full&channel_binding=require",
      ),
    ).toEqual({ rejectUnauthorized: true, minVersion: "TLSv1.2" });

    const invalid = [
      "postgresql://u:p@db.example.invalid/app",
      "postgresql://u:p@db.example.invalid/app?sslmode=require",
      "postgresql://u:p@db.example.invalid/app?sslmode=verify-ca",
      "postgresql://u:p@db.example.invalid/app?sslmode=prefer",
      "postgresql://u:p@db.example.invalid/app?sslmode=disable",
      "postgresql://u:p@db.example.invalid/app?sslmode=no-verify",
      "postgresql://u:p@db.example.invalid/app?sslmode=verify-full&ssl=false",
      "postgresql://u:p@db.example.invalid/app?sslmode=verify-full&uselibpqcompat=true",
      "postgresql://u:p@db.example.invalid/app?sslmode=verify-full&host=evil.invalid",
    ];
    for (const url of invalid) {
      expect(() => validateProductionDatabaseUrl(url), url).toThrow(
        /Invalid production DATABASE_URL/,
      );
    }
  });

  it("enforces --confirm-production, blocks down/pooler, and reuses single verified client in db-migrate-prod.mjs", async () => {
    await expect(
      runProdMigrateCommand({ argv: ["node", "db-migrate-prod.mjs", "up"], env: {} }),
    ).rejects.toThrow(/--confirm-production/);

    await expect(
      runProdMigrateCommand({
        argv: ["node", "db-migrate-prod.mjs", "down", "--confirm-production"],
        env: {},
      }),
    ).rejects.toThrow(/Only "status" and "up" are permitted/);

    await expect(
      runProdMigrateCommand({
        argv: ["node", "db-migrate-prod.mjs", "up", "--confirm-production"],
        env: {
          DATABASE_MIGRATION_URL:
            "postgresql://saved_resources_migrator:synthetic_pw@ep-test-pooler.example.invalid/savedue?sslmode=verify-full",
        },
      }),
    ).rejects.toThrow(/pooled connection hostname/);

    let connected = false;
    let ended = false;
    const mockClient = {
      connect: async () => {
        connected = true;
      },
      query: async () => ({
        rows: [
          {
            db: "savedue",
            role: "saved_resources_migrator",
            rolsuper: false,
            rolcreatedb: false,
            rolcreaterole: false,
            rolbypassrls: false,
          },
        ],
      }),
      end: async () => {
        ended = true;
      },
    };
    const result = await runProdMigrateCommand({
      argv: ["node", "db-migrate-prod.mjs", "status", "--confirm-production"],
      env: {
        DATABASE_MIGRATION_URL:
          "postgresql://saved_resources_migrator:SYNTHETIC_PW_SECRET@ep-direct.example.invalid/savedue?sslmode=verify-full",
      },
      createClient: () => mockClient,
      statusFn: async ({ dbClient }) => {
        expect(dbClient).toBe(mockClient);
        return { applied: ["0001_foundation_schema"], pending: [] };
      },
    });
    expect(connected).toBe(true);
    expect(ended).toBe(true);
    expect(JSON.stringify(result)).not.toContain("SYNTHETIC_PW_SECRET");
    expect(result.action).toBe("status");
  });
});

describe("DEPLOY-04 & DEPLOY-09 — single-origin static serving and security headers", () => {
  it("fails startup clearly when SERVE_STATIC_WEB=true and dist/index.html is missing", async () => {
    const cfg = loadApiConfig({
      NODE_ENV: "test",
      SERVE_STATIC_WEB: "true",
      WEB_DIST_DIR: path.join(os.tmpdir(), "sr-definitely-missing-dist-dir-xyz"),
    });
    await expect(buildApp(cfg)).rejects.toThrow(/compiled frontend directory not found/);
  });

  it("serves SPA routes, caches hashed assets immutable, blocks traversal/missing assets/POST fallback, and sets strict CSP + security headers", async () => {
    const webDist = makeTempWebDist();
    const cfg = loadApiConfig({
      NODE_ENV: "test",
      SERVE_STATIC_WEB: "true",
      WEB_DIST_DIR: webDist,
      API_DOCS_ENABLED: "false",
    });
    const app = await buildApp(cfg);
    try {
      const spaRes = await app.inject({ method: "GET", url: "/app/resources/new" });
      expect(spaRes.statusCode).toBe(200);
      expect(spaRes.headers["content-type"]).toContain("text/html");
      expect(spaRes.headers["cache-control"]).toBe("no-cache");
      expect(spaRes.body).toContain("SPA_OK");
      expect(spaRes.headers["referrer-policy"]).toBe("no-referrer");
      expect(spaRes.headers["x-content-type-options"]).toBe("nosniff");
      expect(spaRes.headers["x-frame-options"]).toBe("DENY");
      expect(spaRes.headers["permissions-policy"]).toContain("camera=()");
      const csp = String(spaRes.headers["content-security-policy"]);
      expect(csp).toContain("script-src 'self'");
      expect(csp).not.toContain("unsafe-eval");
      expect(csp).not.toContain("unsafe-inline");
      expect(csp).not.toContain("*");

      const assetRes = await app.inject({ method: "GET", url: "/assets/app-abc123.js" });
      expect(assetRes.statusCode).toBe(200);
      expect(assetRes.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
      expect(assetRes.headers["content-type"]).toContain("javascript");

      const missingAsset = await app.inject({ method: "GET", url: "/assets/missing.js" });
      expect(missingAsset.statusCode).toBe(404);
      expect(missingAsset.headers["content-type"]).toContain("application/json");

      const unknownApi = await app.inject({ method: "GET", url: "/api/does-not-exist" });
      expect(unknownApi.statusCode).toBe(404);
      expect(unknownApi.headers["content-type"]).toContain("application/json");

      const postSpa = await app.inject({ method: "POST", url: "/app" });
      expect(postSpa.statusCode).toBe(405);

      const traversal = await app.inject({ method: "GET", url: "/..%2fpackage.json" });
      expect(traversal.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});
