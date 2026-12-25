import { randomBytes, randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import {
  assertSameTestDatabaseTarget,
  checkDatabaseReadiness,
  closeDatabasePool,
  createDatabasePool,
  deleteUserAccountTransactionally,
  getCredentialPasswordHash,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  parseEffectiveConnectionTarget,
  runMigrationsUp,
  verifyConnectedDatabaseIdentity,
  withUserTransaction,
} from "@saved-resources/database";
import { RESOURCE_URL_MAX_BYTES, utf8ByteLength } from "@saved-resources/shared";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "./app.js";
import { loadApiConfig } from "./config.js";
import { MemoryEmailAdapter } from "./email.js";
import { createVerifiedTestDbGuard } from "../../../tests/support/verified-test-db.js";

loadScopedEnvFile(".env.test");
const devEnvCheck: NodeJS.ProcessEnv = {
  ...readScopedEnvFile(".env"),
  ...readScopedEnvFile(".env.migrate"),
  ...process.env,
};
const testDbConfig = loadTestDatabaseConfig(process.env, devEnvCheck);
const testMigrationUrl = loadTestMigrationDatabaseUrl(process.env, devEnvCheck);
assertSameTestDatabaseTarget(testDbConfig.connectionString, testMigrationUrl);

const expectedTestTarget = parseEffectiveConnectionTarget(testDbConfig.connectionString);
const expectedMigTarget = parseEffectiveConnectionTarget(testMigrationUrl);

const ORIGIN = "http://127.0.0.1:5173";
const TEST_SECRET = process.env.BETTER_AUTH_SECRET || randomBytes(48).toString("base64url");
const PASS_1 = "maple river lantern quiet cloud";
const PASS_2 = "amber cedar horizon silver stone";

let pool: Pool;
let app: FastifyInstance;
let emailAdapter: MemoryEmailAdapter;
const dbGuard = createVerifiedTestDbGuard();

interface ResourceDto {
  id: string;
  originalUrl: string;
  normalisedUrl: string;
  title: string | null;
  description: string | null;
  isFavourite: boolean;
  status: "active" | "archived";
  processingStatus: "manual";
  archivedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

function extractCookieHeader(setCookieHeader: string | string[] | undefined): string {
  const list = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  return list
    .map((entry) => entry.split(";")[0]?.trim() ?? "")
    .filter((pair) => pair.length > 0 && !pair.endsWith("="))
    .join("; ");
}

async function cleanTables() {
  await pool.query("DELETE FROM app.rate_limits");
  await pool.query("DELETE FROM app.verifications");
  await pool.query("DELETE FROM app.sessions");
  await pool.query("DELETE FROM app.accounts");
  await pool.query("DELETE FROM app.users");
}

function makeConfig(overrides: Partial<NodeJS.ProcessEnv> = {}) {
  return loadApiConfig({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    BETTER_AUTH_SECRET: TEST_SECRET,
    APP_PUBLIC_ORIGIN: ORIGIN,
    API_PUBLIC_ORIGIN: ORIGIN,
    EMAIL_TRANSPORT: "memory",
    AUTH_RATE_LIMIT_SIGN_IN_MAX: "100",
    AUTH_RATE_LIMIT_REGISTER_MAX: "100",
    AUTH_RATE_LIMIT_EMAIL_MAX: "50",
    RESOURCE_QUOTA_PER_USER: "1000",
    RESOURCE_RATE_LIMIT_WINDOW_SECONDS: "60",
    RESOURCE_RATE_LIMIT_READ_MAX: "500",
    RESOURCE_RATE_LIMIT_WRITE_MAX: "500",
    ...overrides,
  });
}

async function registerVerifyAndSignIn(
  targetApp: FastifyInstance,
  name: string,
  email: string,
  password: string,
) {
  const reg = await targetApp.inject({
    method: "POST",
    url: "/api/auth/sign-up/email",
    headers: { origin: ORIGIN },
    payload: { name, email, password },
  });
  expect(reg.statusCode).toBe(200);
  const verifyMsg = emailAdapter.getLatestFor(email, "email_verification");
  const verifyUrl = new URL(verifyMsg!.actionUrl!);
  await targetApp.inject({ method: "GET", url: `${verifyUrl.pathname}${verifyUrl.search}` });

  const signIn = await targetApp.inject({
    method: "POST",
    url: "/api/auth/sign-in/email",
    headers: { origin: ORIGIN },
    payload: { email, password },
  });
  expect(signIn.statusCode).toBe(200);
  const cookie = extractCookieHeader(signIn.headers["set-cookie"]);
  const me = (await targetApp.inject({ method: "GET", url: "/api/me", headers: { cookie } })).json<{
    user: { id: string; email: string };
    session: { id: string };
  }>();
  return { cookie, userId: me.user.id, sessionId: me.session.id };
}

beforeAll(async () => {
  const acquired = await dbGuard.verifyAndAcquire({
    createRuntimePool: () =>
      createDatabasePool(testDbConfig, { applicationName: "saved-resources-s4-int" }),
    createMigrationPool: () =>
      createDatabasePool(
        { ...testDbConfig, connectionString: testMigrationUrl },
        { applicationName: "saved-resources-s4-mig" },
      ),
    expectedRuntime: expectedTestTarget,
    expectedMigration: expectedMigTarget,
    verifyIdentity: verifyConnectedDatabaseIdentity,
    closePool: closeDatabasePool,
  });
  pool = acquired.runtimePool;
  await runMigrationsUp({ databaseUrl: testMigrationUrl });

  emailAdapter = new MemoryEmailAdapter();
  app = await buildApp(makeConfig(), {
    logger: false,
    databasePool: pool,
    emailAdapter,
    enableDocs: true,
  });
});

beforeEach(async () => {
  dbGuard.assertVerified();
  emailAdapter.clear();
  await cleanTables();
});

afterAll(async () => {
  await dbGuard.cleanup({
    closeResources: async () => {
      await app?.close();
    },
    destructiveCleanup: cleanTables,
  });
});

describe("Stage 04 core resource management (real PostgreSQL 18.6)", () => {
  it("supports URL-only save-first creation (zero outbound fetch), edits, favourites, archive/restore no-ops, and permanent idempotent delete", async () => {
    const user = await registerVerifyAndSignIn(app, "Alice", "s4-alice@example.invalid", PASS_1);

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      throw new Error("Stage 04 MUST NOT perform outbound network requests!");
    });
    try {
      // URL-only save completes locally with truthful manual processing status.
      const createRes = await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { origin: ORIGIN, cookie: user.cookie },
        payload: { url: "  HTTPS://Example.COM:443/article?ref=1#top  " },
      });
      expect(createRes.statusCode).toBe(201);
      expect(createRes.headers["cache-control"]).toBe("no-store");
      expect(fetchSpy).not.toHaveBeenCalled();

      const created = createRes.json<ResourceDto>();
      expect(created.originalUrl).toBe("HTTPS://Example.COM:443/article?ref=1#top");
      expect(created.normalisedUrl).toBe("https://example.com/article?ref=1#top");
      expect(created.title).toBeNull();
      expect(created.description).toBeNull();
      expect(created.isFavourite).toBe(false);
      expect(created.status).toBe("active");
      expect(created.processingStatus).toBe("manual");
      expect(created.archivedAt).toBeNull();
      expect(created.version).toBe(1);

      // Duplicate detection (case/port equivalent) returns 409 with owner-scoped ID.
      const dupRes = await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { origin: ORIGIN, cookie: user.cookie },
        payload: { url: "https://example.com/article?ref=1#top" },
      });
      expect(dupRes.statusCode).toBe(409);
      expect(
        dupRes.json<{ error: { code: string; existingResourceId: string } }>().error,
      ).toMatchObject({ code: "RESOURCE_DUPLICATE", existingResourceId: created.id });

      // Update title (with inert script-like text), description, favourite, and archive.
      const scriptText = "<script>alert('xss')</script> ' OR 1=1; --";
      const patchRes = await app.inject({
        method: "PATCH",
        url: `/api/resources/${created.id}`,
        headers: { origin: ORIGIN, cookie: user.cookie },
        payload: {
          expectedVersion: 1,
          title: scriptText,
          description: "Saved for weekend reading.\nIncludes multiline text.",
          isFavourite: true,
          status: "archived",
        },
      });
      expect(patchRes.statusCode).toBe(200);
      const archived = patchRes.json<ResourceDto>();
      expect(archived.title).toBe(scriptText);
      expect(archived.description).toBe("Saved for weekend reading.\nIncludes multiline text.");
      expect(archived.isFavourite).toBe(true);
      expect(archived.status).toBe("archived");
      expect(archived.archivedAt).not.toBeNull();
      expect(archived.version).toBe(2);

      // Repeated archive with current version is a safe no-op (no version bump).
      const noopArchive = await app.inject({
        method: "PATCH",
        url: `/api/resources/${created.id}`,
        headers: { origin: ORIGIN, cookie: user.cookie },
        payload: { expectedVersion: 2, status: "archived" },
      });
      expect(noopArchive.statusCode).toBe(200);
      expect(noopArchive.json<ResourceDto>().version).toBe(2);
      expect(noopArchive.json<ResourceDto>().archivedAt).toBe(archived.archivedAt);

      // Duplicate against archived resource still rejected and does NOT silently restore it.
      const dupArchived = await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { origin: ORIGIN, cookie: user.cookie },
        payload: { url: "https://example.com/article?ref=1#top" },
      });
      expect(dupArchived.statusCode).toBe(409);

      // Restore preserves metadata & favourite state and clears archivedAt.
      const restoreRes = await app.inject({
        method: "PATCH",
        url: `/api/resources/${created.id}`,
        headers: { origin: ORIGIN, cookie: user.cookie },
        payload: { expectedVersion: 2, status: "active" },
      });
      expect(restoreRes.statusCode).toBe(200);
      const restored = restoreRes.json<ResourceDto>();
      expect(restored.status).toBe("active");
      expect(restored.archivedAt).toBeNull();
      expect(restored.isFavourite).toBe(true);
      expect(restored.title).toBe(scriptText);
      expect(restored.version).toBe(3);

      // Explicit null clears title while leaving description unchanged.
      const clearTitle = await app.inject({
        method: "PATCH",
        url: `/api/resources/${created.id}`,
        headers: { origin: ORIGIN, cookie: user.cookie },
        payload: { expectedVersion: 3, title: null },
      });
      expect(clearTitle.statusCode).toBe(200);
      expect(clearTitle.json<ResourceDto>().title).toBeNull();
      expect(clearTitle.json<ResourceDto>().description).toBe(
        "Saved for weekend reading.\nIncludes multiline text.",
      );
      expect(clearTitle.json<ResourceDto>().version).toBe(4);

      // Stale expectedVersion returns 409 RESOURCE_VERSION_CONFLICT.
      const stale = await app.inject({
        method: "PATCH",
        url: `/api/resources/${created.id}`,
        headers: { origin: ORIGIN, cookie: user.cookie },
        payload: { expectedVersion: 1, isFavourite: false },
      });
      expect(stale.statusCode).toBe(409);
      expect(stale.json<{ error: { code: string } }>().error.code).toBe(
        "RESOURCE_VERSION_CONFLICT",
      );

      // Permanent deletion & repeated deletion both return empty 204.
      const del1 = await app.inject({
        method: "DELETE",
        url: `/api/resources/${created.id}`,
        headers: { origin: ORIGIN, cookie: user.cookie },
      });
      expect(del1.statusCode).toBe(204);
      expect(del1.body).toBe("");

      const del2 = await app.inject({
        method: "DELETE",
        url: `/api/resources/${created.id}`,
        headers: { origin: ORIGIN, cookie: user.cookie },
      });
      expect(del2.statusCode).toBe(204);

      expect(
        (
          await app.inject({
            method: "GET",
            url: `/api/resources/${created.id}`,
            headers: { cookie: user.cookie },
          })
        ).statusCode,
      ).toBe(404);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("supports max-length 2048-byte URLs inside unique index and deterministic keyset pagination with identical timestamps", async () => {
    const user = await registerVerifyAndSignIn(app, "Pager", "s4-pager@example.invalid", PASS_1);

    const prefix = "https://example.com/";
    const maxUrl = prefix + "x".repeat(RESOURCE_URL_MAX_BYTES - utf8ByteLength(prefix));
    const maxRes = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { origin: ORIGIN, cookie: user.cookie },
      payload: { url: maxUrl },
    });
    expect(maxRes.statusCode).toBe(201);

    // Insert 5 more resources with IDENTICAL millisecond `created_at` to verify tie-breaker ordering.
    const fixedTime = new Date("2026-12-22T06:00:00.123Z");
    const ids: string[] = [];
    await withUserTransaction(pool, user.userId, async (tx) => {
      for (let i = 0; i < 5; i++) {
        const id = randomUUID();
        ids.push(id);
        await tx.query(
          `INSERT INTO app.resources (id, user_id, original_url, normalised_url, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $5)`,
          [
            id,
            user.userId,
            `https://example.com/tie/${i}`,
            `https://example.com/tie/${i}`,
            fixedTime,
          ],
        );
      }
    });

    // Paginate with limit=2 -> must visit all 6 items exactly once with zero duplicates/omissions.
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let pageNum = 0; pageNum < 4; pageNum++) {
      const qs = cursor ? `?limit=2&cursor=${encodeURIComponent(cursor)}` : "?limit=2";
      const res = await app.inject({
        method: "GET",
        url: `/api/resources${qs}`,
        headers: { cookie: user.cookie },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json<{ items: ResourceDto[]; nextCursor: string | null }>();
      seen.push(...body.items.map((item) => item.id));
      if (!body.nextCursor) break;
      cursor = body.nextCursor;
    }
    expect(seen).toHaveLength(6);
    expect(new Set(seen).size).toBe(6);

    // Invalid cursor rejected with 400.
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/resources?cursor=tampered-garbage",
          headers: { cookie: user.cookie },
        })
      ).statusCode,
    ).toBe(400);
  });

  it("rejects Stage 04-R URL bypass edge cases via POST and PATCH and verifies max-length btree index bounds", async () => {
    const user = await registerVerifyAndSignIn(
      app,
      "UrlEdge",
      "s4-urledge@example.invalid",
      PASS_1,
    );

    const created = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { origin: ORIGIN, cookie: user.cookie },
      payload: { url: "https://valid-base.example/item" },
    });
    expect(created.statusCode).toBe(201);
    const baseId = created.json<ResourceDto>().id;

    const badUrls = [
      "http://%31%32%37.1/",
      "http://127.1./",
      "http://0x7f000001./",
      "http://１２７.１/",
      "https://[::1]:/",
      "https://example..com/",
      "https://example.com/%zz",
      "https://example.com/abc%",
      "\nhttps://example.com/",
      "https://example.com/\uD800",
    ];
    for (const bad of badUrls) {
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/resources",
            headers: { origin: ORIGIN, cookie: user.cookie },
            payload: { url: bad },
          })
        ).statusCode,
        `POST should reject ${JSON.stringify(bad)}`,
      ).toBe(400);
      expect(
        (
          await app.inject({
            method: "PATCH",
            url: `/api/resources/${baseId}`,
            headers: { origin: ORIGIN, cookie: user.cookie },
            payload: { expectedVersion: 1, url: bad },
          })
        ).statusCode,
        `PATCH should reject ${JSON.stringify(bad)}`,
      ).toBe(400);
    }

    // Valid canonical IPv4, IPv6, IDN, and percent escapes remain accepted syntactically.
    for (const good of [
      "http://127.0.0.1/local-syntax",
      "https://[::1]/",
      "https://münchen.de/info",
      "https://example.com/a%2Fb?q=1%202",
    ]) {
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/resources",
            headers: { origin: ORIGIN, cookie: user.cookie },
            payload: { url: good },
          })
        ).statusCode,
        `POST should accept ${good}`,
      ).toBe(201);
    }

    // Verify worst-case incompressible 128-char ASCII & 128-char 4-byte UTF-8 user_id (512 bytes)
    // combined with an incompressible 2048-byte URL fits inside uq_resources_user_normalised_url.
    const prefix = "https://incomp.example/";
    const incompressibleUrl =
      prefix +
      randomBytes(1024)
        .toString("hex")
        .slice(0, RESOURCE_URL_MAX_BYTES - prefix.length);
    expect(utf8ByteLength(incompressibleUrl)).toBe(RESOURCE_URL_MAX_BYTES);

    const asciiMaxId = randomBytes(64).toString("hex"); // 128 ASCII chars = 128 bytes
    const utf8MaxId = "🔒".repeat(128); // 128 JS surrogate pairs = 128 Unicode code points = 512 UTF-8 bytes
    expect([...utf8MaxId].length).toBe(128);
    expect(utf8ByteLength(utf8MaxId)).toBe(512);

    for (const testUserId of [asciiMaxId, utf8MaxId]) {
      const email = `btree-${randomUUID()}@example.invalid`;
      await pool.query(
        `INSERT INTO app.users (id, name, email, email_verified) VALUES ($1, 'MaxKey', $2, true)`,
        [testUserId, email],
      );
      await withUserTransaction(pool, testUserId, async (tx) => {
        const res = await tx.query(
          `INSERT INTO app.resources (id, user_id, original_url, normalised_url)
           VALUES ($1, $2, $3, $3)
           RETURNING id`,
          [randomUUID(), testUserId, incompressibleUrl],
        );
        expect(res.rowCount).toBe(1);
      });
      await pool.query(`DELETE FROM app.users WHERE id = $1`, [testUserId]);
    }
  });

  it("enforces complete auth/authorisation/CSRF/isolation matrix across every resource endpoint", async () => {
    const userA = await registerVerifyAndSignIn(app, "User A", "s4-a@example.invalid", PASS_1);
    const userB = await registerVerifyAndSignIn(app, "User B", "s4-b@example.invalid", PASS_2);

    // Unverified user gets 403.
    await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: ORIGIN },
      payload: { name: "Unverified", email: "s4-unv@example.invalid", password: PASS_1 },
    });

    // User A creates a resource.
    const resA = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { origin: ORIGIN, cookie: userA.cookie },
      payload: { url: "https://shared.example/post", title: "Alice private title" },
    });
    expect(resA.statusCode).toBe(201);
    const idA = resA.json<ResourceDto>().id;

    // User A creates a second resource so User A has a real pagination cursor.
    const resA2 = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { origin: ORIGIN, cookie: userA.cookie },
      payload: { url: "https://shared.example/post-2", title: "Alice second title" },
    });
    expect(resA2.statusCode).toBe(201);
    const pageA = (
      await app.inject({
        method: "GET",
        url: "/api/resources?limit=1",
        headers: { cookie: userA.cookie },
      })
    ).json<{ items: ResourceDto[]; nextCursor: string | null }>();
    expect(pageA.nextCursor).not.toBeNull();

    // User B can independently save the exact same URL!
    const resB = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { origin: ORIGIN, cookie: userB.cookie },
      payload: { url: "https://shared.example/post", title: "Bob private title" },
    });
    expect(resB.statusCode).toBe(201);
    const idB = resB.json<ResourceDto>().id;
    expect(idB).not.toBe(idA);

    // List isolation: User B only sees User B's row; submitting User A's cursor never leaks User A's rows.
    const listB = (
      await app.inject({
        method: "GET",
        url: "/api/resources",
        headers: { cookie: userB.cookie },
      })
    ).json<{ items: ResourceDto[] }>();
    expect(listB.items.map((i) => i.id)).toEqual([idB]);

    const listBWithCursorA = await app.inject({
      method: "GET",
      url: `/api/resources?limit=10&cursor=${encodeURIComponent(pageA.nextCursor!)}`,
      headers: { cookie: userB.cookie },
    });
    // Stage 07 binds v2 cursors to the authenticated owner/context fingerprint.
    expect(listBWithCursorA.statusCode).toBe(400);
    expect(listBWithCursorA.json<{ error: { code: string } }>().error.code).toBe("INVALID_CURSOR");

    // Forged owner / unknown fields rejected with 400 on POST and PATCH.
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/resources",
          headers: { origin: ORIGIN, cookie: userA.cookie },
          payload: { url: "https://forged.example/", userId: userB.userId },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/resources/${idA}`,
          headers: { origin: ORIGIN, cookie: userA.cookie },
          payload: { expectedVersion: 1, userId: userB.userId, isFavourite: true },
        })
      ).statusCode,
    ).toBe(400);

    // Full auth-state matrix across ALL 5 routes: missing, unverified, revoked, expired, absolute-expired.
    const allFiveRoutes = (targetId: string) => [
      {
        method: "POST" as const,
        url: "/api/resources",
        headers: { origin: ORIGIN },
        payload: { url: "https://x.example/" },
      },
      { method: "GET" as const, url: "/api/resources", headers: {} },
      { method: "GET" as const, url: `/api/resources/${targetId}`, headers: {} },
      {
        method: "PATCH" as const,
        url: `/api/resources/${targetId}`,
        headers: { origin: ORIGIN },
        payload: { expectedVersion: 1, isFavourite: true },
      },
      { method: "DELETE" as const, url: `/api/resources/${targetId}`, headers: { origin: ORIGIN } },
    ];

    // Missing auth -> 401 across ALL 5 endpoints.
    for (const req of allFiveRoutes(idA)) {
      expect((await app.inject(req)).statusCode, `unauth ${req.method} ${req.url}`).toBe(401);
    }

    // Unverified user with valid session cookie -> 403 across ALL 5 endpoints.
    const unvUser = await registerVerifyAndSignIn(
      app,
      "UnvSess",
      "s4-unvsess@example.invalid",
      PASS_1,
    );
    await pool.query("UPDATE app.users SET email_verified = false WHERE id = $1", [unvUser.userId]);
    for (const req of allFiveRoutes(idA)) {
      expect(
        (await app.inject({ ...req, headers: { ...req.headers, cookie: unvUser.cookie } }))
          .statusCode,
        `unverified ${req.method} ${req.url}`,
      ).toBe(403);
    }

    // Revoked session -> 401 across ALL 5 endpoints.
    const revUser = await registerVerifyAndSignIn(
      app,
      "RevSess",
      "s4-revsess@example.invalid",
      PASS_1,
    );
    await pool.query("DELETE FROM app.sessions WHERE id = $1", [revUser.sessionId]);
    for (const req of allFiveRoutes(idA)) {
      expect(
        (await app.inject({ ...req, headers: { ...req.headers, cookie: revUser.cookie } }))
          .statusCode,
        `revoked ${req.method} ${req.url}`,
      ).toBe(401);
    }

    // Expired session -> 401 across ALL 5 endpoints.
    const expUser = await registerVerifyAndSignIn(
      app,
      "ExpSess",
      "s4-expsess@example.invalid",
      PASS_1,
    );
    await pool.query(
      "UPDATE app.sessions SET expires_at = now() - interval '1 minute' WHERE id = $1",
      [expUser.sessionId],
    );
    for (const req of allFiveRoutes(idA)) {
      expect(
        (await app.inject({ ...req, headers: { ...req.headers, cookie: expUser.cookie } }))
          .statusCode,
        `expired ${req.method} ${req.url}`,
      ).toBe(401);
    }

    // Absolute-lifetime-expired session -> 401 across ALL 5 endpoints.
    const absUser = await registerVerifyAndSignIn(
      app,
      "AbsSess",
      "s4-abssess@example.invalid",
      PASS_1,
    );
    await pool.query(
      "UPDATE app.sessions SET created_at = now() - interval '31 days' WHERE id = $1",
      [absUser.sessionId],
    );
    for (const req of allFiveRoutes(idA)) {
      expect(
        (await app.inject({ ...req, headers: { ...req.headers, cookie: absUser.cookie } }))
          .statusCode,
        `abs-expired ${req.method} ${req.url}`,
      ).toBe(401);
    }

    // Invalid Origin -> 403 on all mutations.
    for (const req of [
      {
        method: "POST" as const,
        url: "/api/resources",
        headers: { origin: "https://evil.invalid", cookie: userA.cookie },
        payload: { url: "https://x.example/" },
      },
      {
        method: "PATCH" as const,
        url: `/api/resources/${idA}`,
        headers: { origin: "https://evil.invalid", cookie: userA.cookie },
        payload: { expectedVersion: 1, isFavourite: true },
      },
      {
        method: "DELETE" as const,
        url: `/api/resources/${idA}`,
        headers: { origin: "https://evil.invalid", cookie: userA.cookie },
      },
    ]) {
      expect((await app.inject(req)).statusCode, `CSRF ${req.method} ${req.url}`).toBe(403);
    }

    // Cross-account access: indistinguishable 404 body/code vs nonexistent UUID.
    const missingId = randomUUID();
    const getOther = await app.inject({
      method: "GET",
      url: `/api/resources/${idA}`,
      headers: { cookie: userB.cookie },
    });
    const getMissing = await app.inject({
      method: "GET",
      url: `/api/resources/${missingId}`,
      headers: { cookie: userB.cookie },
    });
    expect(getOther.statusCode).toBe(404);
    expect(getMissing.statusCode).toBe(404);
    expect(getOther.json<{ error: unknown }>().error).toEqual(
      getMissing.json<{ error: unknown }>().error,
    );

    const patchOther = await app.inject({
      method: "PATCH",
      url: `/api/resources/${idA}`,
      headers: { origin: ORIGIN, cookie: userB.cookie },
      payload: { expectedVersion: 99, title: "stolen" },
    });
    const patchMissing = await app.inject({
      method: "PATCH",
      url: `/api/resources/${missingId}`,
      headers: { origin: ORIGIN, cookie: userB.cookie },
      payload: { expectedVersion: 99, title: "stolen" },
    });
    expect(patchOther.statusCode).toBe(404);
    expect(patchMissing.statusCode).toBe(404);
    expect(patchOther.json<{ error: unknown }>().error).toEqual(
      patchMissing.json<{ error: unknown }>().error,
    );
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/api/resources/${idA}`,
          headers: { origin: ORIGIN, cookie: userB.cookie },
        })
      ).statusCode,
    ).toBe(204);
    // User A's row still intact!
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/resources/${idA}`,
          headers: { cookie: userA.cookie },
        })
      ).statusCode,
    ).toBe(200);
  });

  it("enforces PostgreSQL FORCE ROW LEVEL SECURITY directly under runtime role with same-PID pool reuse", async () => {
    const userA = await registerVerifyAndSignIn(app, "RLS A", "s4-rlsa@example.invalid", PASS_1);
    const userB = await registerVerifyAndSignIn(app, "RLS B", "s4-rlsb@example.invalid", PASS_2);

    const idA = (
      await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { origin: ORIGIN, cookie: userA.cookie },
        payload: { url: "https://rls-a.example/" },
      })
    ).json<ResourceDto>().id;
    const idB = (
      await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { origin: ORIGIN, cookie: userB.cookie },
        payload: { url: "https://rls-b.example/" },
      })
    ).json<ResourceDto>().id;

    // 1. Without context: 0 rows visible; insert rejected (42501).
    expect((await pool.query("SELECT id FROM app.resources")).rowCount).toBe(0);
    await expect(
      pool.query(
        "INSERT INTO app.resources (id, user_id, original_url, normalised_url) VALUES ($1, $2, 'https://bad.example/', 'https://bad.example/')",
        [randomUUID(), userA.userId],
      ),
    ).rejects.toMatchObject({ code: "42501" });

    // 2. Same backend PID pool reuse: User A -> User B -> unset.
    const singlePool = createDatabasePool(
      { ...testDbConfig, poolMax: 1 },
      { applicationName: "s4-rls-pid" },
    );
    try {
      const pidA = await withUserTransaction(singlePool, userA.userId, async (tx) => {
        const pid = (await tx.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!
          .pid;
        const rows = (await tx.query<{ id: string }>("SELECT id FROM app.resources")).rows;
        expect(rows.map((r) => r.id)).toEqual([idA]);
        // Direct cross-user INSERT under User A context MUST fail RLS WITH CHECK (42501).
        await tx.query("SAVEPOINT sp_ins");
        await expect(
          tx.query(
            "INSERT INTO app.resources (id, user_id, original_url, normalised_url) VALUES ($1, $2, 'https://cross.example/', 'https://cross.example/')",
            [randomUUID(), userB.userId],
          ),
        ).rejects.toMatchObject({ code: "42501" });
        await tx.query("ROLLBACK TO SAVEPOINT sp_ins");
        // Direct cross-user UPDATE affects zero rows under RLS.
        expect(
          (await tx.query("UPDATE app.resources SET user_title = 'stolen' WHERE id = $1", [idB]))
            .rowCount,
        ).toBe(0);
        // Direct cross-user DELETE affects zero rows under RLS.
        expect((await tx.query("DELETE FROM app.resources WHERE id = $1", [idB])).rowCount).toBe(0);
        // Cross-user ownership transfer MUST fail RLS WITH CHECK (42501).
        await tx.query("SAVEPOINT sp_xfer");
        await expect(
          tx.query("UPDATE app.resources SET user_id = $2 WHERE id = $1", [idA, userB.userId]),
        ).rejects.toMatchObject({ code: "42501" });
        await tx.query("ROLLBACK TO SAVEPOINT sp_xfer");
        return pid;
      });

      const pidB = await withUserTransaction(singlePool, userB.userId, async (tx) => {
        const rows = (await tx.query<{ id: string }>("SELECT id FROM app.resources")).rows;
        expect(rows.map((r) => r.id)).toEqual([idB]);
        return (await tx.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
      });
      expect(pidB).toBe(pidA);

      // Context cleared after commit AND after rollback.
      expect((await singlePool.query("SELECT id FROM app.resources")).rowCount).toBe(0);
      await expect(
        withUserTransaction(singlePool, userA.userId, async () => {
          throw new Error("INDUCED_RLS_ROLLBACK");
        }),
      ).rejects.toThrow("INDUCED_RLS_ROLLBACK");
      expect((await singlePool.query("SELECT id FROM app.resources")).rowCount).toBe(0);

      // Runtime role cannot disable RLS or alter policies.
      await expect(
        singlePool.query("ALTER TABLE app.resources DISABLE ROW LEVEL SECURITY"),
      ).rejects.toMatchObject({ code: "42501" });
      await expect(
        singlePool.query("ALTER POLICY pol_resources_select ON app.resources USING (true)"),
      ).rejects.toMatchObject({ code: "42501" });
    } finally {
      await closeDatabasePool(singlePool);
    }
  });

  it("handles concurrent duplicates (12x), version edits, URL collisions, quota races, update-vs-delete, and account deletion cascade/rollback", async () => {
    const quotaApp = await buildApp(makeConfig({ RESOURCE_QUOTA_PER_USER: "3" }), {
      logger: false,
      databasePool: pool,
      emailAdapter,
    });

    try {
      const userA = await registerVerifyAndSignIn(
        quotaApp,
        "Conc A",
        "s4-conca@example.invalid",
        PASS_1,
      );
      const userB = await registerVerifyAndSignIn(
        quotaApp,
        "Conc B",
        "s4-concb@example.invalid",
        PASS_2,
      );

      // 1. 12 concurrent equivalent URL saves -> strictly 1 HTTP 201 and 11 HTTP 409.
      const dupBurst = await Promise.all(
        Array.from({ length: 12 }, (_, i) =>
          quotaApp.inject({
            method: "POST",
            url: "/api/resources",
            headers: { origin: ORIGIN, cookie: userA.cookie },
            payload: {
              url: i % 2 === 0 ? "HTTPS://Burst.Example:443/item" : "https://burst.example/item",
            },
          }),
        ),
      );
      expect(dupBurst.filter((r) => r.statusCode === 201)).toHaveLength(1);
      expect(dupBurst.filter((r) => r.statusCode === 409)).toHaveLength(11);
      const itemA = dupBurst.find((r) => r.statusCode === 201)!.json<ResourceDto>();

      // 2. Concurrent edits using same expectedVersion -> strictly 1 HTTP 200, 1 HTTP 409.
      const [edit1, edit2] = await Promise.all([
        quotaApp.inject({
          method: "PATCH",
          url: `/api/resources/${itemA.id}`,
          headers: { origin: ORIGIN, cookie: userA.cookie },
          payload: { expectedVersion: 1, title: "Edit 1" },
        }),
        quotaApp.inject({
          method: "PATCH",
          url: `/api/resources/${itemA.id}`,
          headers: { origin: ORIGIN, cookie: userA.cookie },
          payload: { expectedVersion: 1, title: "Edit 2" },
        }),
      ]);
      expect([edit1.statusCode, edit2.statusCode].sort()).toEqual([200, 409]);

      // 3. Quota boundary race (quota=3, currently 1 saved -> fire 6 distinct concurrent saves).
      const quotaBurst = await Promise.all(
        Array.from({ length: 6 }, (_, i) =>
          quotaApp.inject({
            method: "POST",
            url: "/api/resources",
            headers: { origin: ORIGIN, cookie: userA.cookie },
            payload: { url: `https://quota.example/${i}` },
          }),
        ),
      );
      expect(quotaBurst.filter((r) => r.statusCode === 201)).toHaveLength(2);
      expect(quotaBurst.filter((r) => r.statusCode === 429)).toHaveLength(4);

      // Update still works while quota is exhausted; delete releases 1 slot.
      const otherItem = quotaBurst.find((r) => r.statusCode === 201)!.json<ResourceDto>();
      expect(
        (
          await quotaApp.inject({
            method: "PATCH",
            url: `/api/resources/${otherItem.id}`,
            headers: { origin: ORIGIN, cookie: userA.cookie },
            payload: { expectedVersion: 1, status: "archived" },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await quotaApp.inject({
            method: "DELETE",
            url: `/api/resources/${otherItem.id}`,
            headers: { origin: ORIGIN, cookie: userA.cookie },
          })
        ).statusCode,
      ).toBe(204);
      expect(
        (
          await quotaApp.inject({
            method: "POST",
            url: "/api/resources",
            headers: { origin: ORIGIN, cookie: userA.cookie },
            payload: { url: "https://quota.example/reclaimed" },
          })
        ).statusCode,
      ).toBe(201);

      // 4. User B saves same URLs independently and remains unaffected.
      expect(
        (
          await quotaApp.inject({
            method: "POST",
            url: "/api/resources",
            headers: { origin: ORIGIN, cookie: userB.cookie },
            payload: { url: "https://burst.example/item" },
          })
        ).statusCode,
      ).toBe(201);

      // 5. Concurrent update vs delete -> consistent outcome (zero HTTP 500).
      const [updRace, delRace] = await Promise.all([
        quotaApp.inject({
          method: "PATCH",
          url: `/api/resources/${itemA.id}`,
          headers: { origin: ORIGIN, cookie: userA.cookie },
          payload: { expectedVersion: 2, isFavourite: true },
        }),
        quotaApp.inject({
          method: "DELETE",
          url: `/api/resources/${itemA.id}`,
          headers: { origin: ORIGIN, cookie: userA.cookie },
        }),
      ]);
      expect([200, 404]).toContain(updRace.statusCode);
      expect(delRace.statusCode).toBe(204);

      // 5b. Concurrent URL mutations (same-target update, URL exchange, create-vs-update) under owner lock ordering.
      const urlConcUser = await registerVerifyAndSignIn(
        app,
        "UrlConc",
        "s4-urlconc@example.invalid",
        PASS_1,
      );
      const r1 = (
        await app.inject({
          method: "POST",
          url: "/api/resources",
          headers: { origin: ORIGIN, cookie: urlConcUser.cookie },
          payload: { url: "https://conc.example/one" },
        })
      ).json<ResourceDto>();
      const r2 = (
        await app.inject({
          method: "POST",
          url: "/api/resources",
          headers: { origin: ORIGIN, cookie: urlConcUser.cookie },
          payload: { url: "https://conc.example/two" },
        })
      ).json<ResourceDto>();

      // Same new target URL -> strictly one 200 and one 409 RESOURCE_DUPLICATE (zero 500).
      const [same1, same2] = await Promise.all([
        app.inject({
          method: "PATCH",
          url: `/api/resources/${r1.id}`,
          headers: { origin: ORIGIN, cookie: urlConcUser.cookie },
          payload: { expectedVersion: 1, url: "https://conc.example/shared-target" },
        }),
        app.inject({
          method: "PATCH",
          url: `/api/resources/${r2.id}`,
          headers: { origin: ORIGIN, cookie: urlConcUser.cookie },
          payload: { expectedVersion: 1, url: "https://conc.example/shared-target" },
        }),
      ]);
      expect([same1.statusCode, same2.statusCode].sort()).toEqual([200, 409]);
      const loser = same1.statusCode === 409 ? same1 : same2;
      expect(loser.json<{ error: { code: string } }>().error.code).toBe("RESOURCE_DUPLICATE");

      // Reload current URLs/versions and attempt concurrent URL exchange (A -> B, B -> A).
      const cur1 = (
        await app.inject({
          method: "GET",
          url: `/api/resources/${r1.id}`,
          headers: { cookie: urlConcUser.cookie },
        })
      ).json<ResourceDto>();
      const cur2 = (
        await app.inject({
          method: "GET",
          url: `/api/resources/${r2.id}`,
          headers: { cookie: urlConcUser.cookie },
        })
      ).json<ResourceDto>();
      const [swap1, swap2] = await Promise.all([
        app.inject({
          method: "PATCH",
          url: `/api/resources/${cur1.id}`,
          headers: { origin: ORIGIN, cookie: urlConcUser.cookie },
          payload: { expectedVersion: cur1.version, url: cur2.normalisedUrl },
        }),
        app.inject({
          method: "PATCH",
          url: `/api/resources/${cur2.id}`,
          headers: { origin: ORIGIN, cookie: urlConcUser.cookie },
          payload: { expectedVersion: cur2.version, url: cur1.normalisedUrl },
        }),
      ]);
      expect([swap1.statusCode, swap2.statusCode]).toEqual([409, 409]);
      const afterSwap1 = (
        await app.inject({
          method: "GET",
          url: `/api/resources/${cur1.id}`,
          headers: { cookie: urlConcUser.cookie },
        })
      ).json<ResourceDto>();
      const afterSwap2 = (
        await app.inject({
          method: "GET",
          url: `/api/resources/${cur2.id}`,
          headers: { cookie: urlConcUser.cookie },
        })
      ).json<ResourceDto>();
      expect(afterSwap1.normalisedUrl).toBe(cur1.normalisedUrl);
      expect(afterSwap2.normalisedUrl).toBe(cur2.normalisedUrl);

      // Concurrent create vs update to the same new URL -> strictly one winner, zero 500.
      const [createVsUpdCreate, createVsUpdPatch] = await Promise.all([
        app.inject({
          method: "POST",
          url: "/api/resources",
          headers: { origin: ORIGIN, cookie: urlConcUser.cookie },
          payload: { url: "https://conc.example/race-target" },
        }),
        app.inject({
          method: "PATCH",
          url: `/api/resources/${cur1.id}`,
          headers: { origin: ORIGIN, cookie: urlConcUser.cookie },
          payload: { expectedVersion: cur1.version, url: "https://conc.example/race-target" },
        }),
      ]);
      expect(
        [
          [201, 409],
          [409, 200],
        ].some(([c, p]) => createVsUpdCreate.statusCode === c && createVsUpdPatch.statusCode === p),
      ).toBe(true);

      // 5c. Bounded lock contention (55P03) maps cleanly to retryable 503 with Retry-After.
      const lockFaultPool = new Proxy(pool, {
        get(target, prop) {
          if (prop === "connect") {
            return async () => {
              const realClient = (await target.connect()) as PoolClient;
              const origQuery = realClient.query.bind(realClient);
              return new Proxy(realClient, {
                get(clientTarget, clientProp) {
                  if (clientProp === "query") {
                    return (...args: unknown[]) => {
                      const sql = typeof args[0] === "string" ? args[0] : "";
                      if (sql.includes("SELECT id FROM app.users WHERE id = $1 FOR UPDATE")) {
                        const err = Object.assign(new Error("lock timeout"), { code: "55P03" });
                        return Promise.reject(err);
                      }
                      return (origQuery as (...a: unknown[]) => unknown)(...args);
                    };
                  }
                  const val = Reflect.get(clientTarget, clientProp);
                  return typeof val === "function" ? val.bind(clientTarget) : val;
                },
              });
            };
          }
          const val = Reflect.get(target, prop);
          return typeof val === "function" ? val.bind(target) : val;
        },
      }) as Pool;
      const lockApp = await buildApp(makeConfig(), {
        logger: false,
        databasePool: lockFaultPool,
        emailAdapter,
      });
      try {
        const busyRes = await lockApp.inject({
          method: "POST",
          url: "/api/resources",
          headers: { origin: ORIGIN, cookie: urlConcUser.cookie },
          payload: { url: "https://busy.example/" },
        });
        expect(busyRes.statusCode).toBe(503);
        expect(busyRes.headers["retry-after"]).toBe("1");
        expect(busyRes.json<{ error: { code: string } }>().error.code).toBe("SERVICE_UNAVAILABLE");
      } finally {
        await lockApp.close();
      }

      // 6. Real account-deletion cascade rollback: create active + archived resources & preferences,
      //    actually execute DELETE FROM app.users, confirm ON DELETE CASCADE removed rows INSIDE
      //    the transaction, THEN inject failure before COMMIT, and confirm full rollback!
      const delUser = await registerVerifyAndSignIn(
        app,
        "Cascade Rollback",
        "s4-cascade@example.invalid",
        PASS_1,
      );
      await app.inject({
        method: "PATCH",
        url: "/api/me",
        headers: { origin: ORIGIN, cookie: delUser.cookie },
        payload: { timezone: "Asia/Kolkata" },
      });
      const createdIds: string[] = [];
      for (let i = 0; i < 4; i++) {
        const cRes = await app.inject({
          method: "POST",
          url: "/api/resources",
          headers: { origin: ORIGIN, cookie: delUser.cookie },
          payload: {
            url: i === 0 ? "https://burst.example/item" : `https://cascade.example/${i}`,
            title: `Cascade item ${i}`,
          },
        });
        expect(cRes.statusCode).toBe(201);
        const dto = cRes.json<ResourceDto>();
        createdIds.push(dto.id);
        if (i >= 2) {
          expect(
            (
              await app.inject({
                method: "PATCH",
                url: `/api/resources/${dto.id}`,
                headers: { origin: ORIGIN, cookie: delUser.cookie },
                payload: { expectedVersion: 1, status: "archived" },
              })
            ).statusCode,
          ).toBe(200);
        }
      }

      const hashDel = (await getCredentialPasswordHash(pool, delUser.userId))!;
      let cascadeObservedZeroInsideTx = false;
      const origConnect = pool.connect.bind(pool);
      const faultPool = {
        ...pool,
        connect: async () => {
          const realClient = (await origConnect()) as PoolClient;
          const origQuery = realClient.query.bind(realClient);
          return new Proxy(realClient, {
            get(target, prop) {
              if (prop === "query") {
                return async (...args: unknown[]) => {
                  const sql = typeof args[0] === "string" ? args[0] : "";
                  if (sql.trim() === "COMMIT" && cascadeObservedZeroInsideTx) {
                    throw new Error("INDUCED_PRE_COMMIT_CASCADE_ROLLBACK");
                  }
                  const res = await (origQuery as (...a: unknown[]) => Promise<unknown>)(...args);
                  if (sql.includes("DELETE FROM app.users WHERE id = $1")) {
                    const check = (await origQuery(
                      "SELECT count(*)::int AS cnt FROM app.resources WHERE user_id = $1",
                      [delUser.userId],
                    )) as { rows: Array<{ cnt: number }> };
                    cascadeObservedZeroInsideTx = check.rows[0]?.cnt === 0;
                  }
                  return res;
                };
              }
              const val = Reflect.get(target, prop);
              return typeof val === "function" ? val.bind(target) : val;
            },
          });
        },
      } as unknown as Pool;
      await expect(
        deleteUserAccountTransactionally(
          faultPool,
          delUser.userId,
          "s4-cascade@example.invalid",
          hashDel,
          delUser.sessionId,
          30 * 24 * 3600 * 1000,
        ),
      ).rejects.toThrow("INDUCED_PRE_COMMIT_CASCADE_ROLLBACK");
      expect(cascadeObservedZeroInsideTx).toBe(true);

      // Verify FULL restoration after rollback: user, preferences, session, and ALL 4 active+archived resources!
      const meAfterRollback = await app.inject({
        method: "GET",
        url: "/api/me",
        headers: { cookie: delUser.cookie },
      });
      expect(meAfterRollback.statusCode).toBe(200);
      expect(
        meAfterRollback.json<{ preferences: { timezone: string } }>().preferences.timezone,
      ).toBe("Asia/Kolkata");
      const listAfterRollback = (
        await app.inject({
          method: "GET",
          url: "/api/resources?limit=25",
          headers: { cookie: delUser.cookie },
        })
      ).json<{ items: ResourceDto[] }>();
      expect(listAfterRollback.items).toHaveLength(4);
      expect(new Set(listAfterRollback.items.map((i) => i.id))).toEqual(new Set(createdIds));
      expect(listAfterRollback.items.filter((i) => i.status === "archived")).toHaveLength(2);
      expect(listAfterRollback.items.filter((i) => i.status === "active")).toHaveLength(2);

      // 7. Concurrent resource creation (BELOW quota) vs account deletion -> zero 500, zero resurrected resources.
      const raceUser = await registerVerifyAndSignIn(
        app,
        "CreateDelRace",
        "s4-createdelrace@example.invalid",
        PASS_1,
      );
      const [createRace, delAccount] = await Promise.all([
        app.inject({
          method: "POST",
          url: "/api/resources",
          headers: { origin: ORIGIN, cookie: raceUser.cookie },
          payload: { url: "https://race-create-del.example/" },
        }),
        app.inject({
          method: "POST",
          url: "/api/account/delete",
          headers: { origin: ORIGIN, cookie: raceUser.cookie },
          payload: { currentPassword: PASS_1, confirmation: "DELETE" },
        }),
      ]);
      expect(delAccount.statusCode).toBe(200);
      expect([201, 401]).toContain(createRace.statusCode);

      // Verify zero resources for deleted user directly under RLS.
      const leftRace = await withUserTransaction(
        pool,
        raceUser.userId,
        async (tx) =>
          (await tx.query("SELECT id FROM app.resources WHERE user_id = $1", [raceUser.userId]))
            .rowCount,
      );
      expect(leftRace).toBe(0);

      // 8. Complete successful deletion + old session fails + re-register same email gets new ID & empty library.
      const okDel = await app.inject({
        method: "POST",
        url: "/api/account/delete",
        headers: { origin: ORIGIN, cookie: delUser.cookie },
        payload: { currentPassword: PASS_1, confirmation: "DELETE" },
      });
      expect(okDel.statusCode).toBe(200);
      expect(
        (
          await app.inject({
            method: "GET",
            url: "/api/resources",
            headers: { cookie: delUser.cookie },
          })
        ).statusCode,
      ).toBe(401);
      expect(
        await withUserTransaction(
          pool,
          delUser.userId,
          async (tx) =>
            (await tx.query("SELECT id FROM app.resources WHERE user_id = $1", [delUser.userId]))
              .rowCount,
        ),
      ).toBe(0);
      const reRegistered = await registerVerifyAndSignIn(
        app,
        "Cascade Reborn",
        "s4-cascade@example.invalid",
        PASS_2,
      );
      expect(reRegistered.userId).not.toBe(delUser.userId);
      const rebornList = (
        await app.inject({
          method: "GET",
          url: "/api/resources",
          headers: { cookie: reRegistered.cookie },
        })
      ).json<{ items: ResourceDto[] }>();
      expect(rebornList.items).toEqual([]);

      // User B's overlapping resource remains completely intact.
      const listB = (
        await quotaApp.inject({
          method: "GET",
          url: "/api/resources",
          headers: { cookie: userB.cookie },
        })
      ).json<{ items: ResourceDto[] }>();
      expect(listB.items).toHaveLength(1);
    } finally {
      await quotaApp.close();
    }
  });

  it("never logs raw saved URLs, query secrets, titles, descriptions, cookies, or DB error details with normal request logging enabled, enforces read & write rate limits, and publishes OpenAPI + stage-05 readiness", async () => {
    const chunks: string[] = [];
    const stream = new Writable({
      write(chunk, _enc, cb) {
        chunks.push(chunk.toString("utf8"));
        cb();
      },
    });
    const logApp = await buildApp(
      makeConfig({
        LOG_LEVEL: "info",
        RESOURCE_RATE_LIMIT_WRITE_MAX: "3",
        RESOURCE_RATE_LIMIT_READ_MAX: "2",
      }),
      {
        logger: { level: "info", stream },
        disableRequestLogging: false,
        databasePool: pool,
        emailAdapter,
        enableDocs: true,
      },
    );

    try {
      const user = await registerVerifyAndSignIn(logApp, "Priv", "s4-priv@example.invalid", PASS_1);
      const urlCanary = "CANARY_URL_SECRET_777";
      const titleCanary = "CANARY_TITLE_SECRET_888";
      const descCanary = "CANARY_DESC_SECRET_999";
      const dbErrCanary = "CANARY_DB_DETAIL_SECRET_555";

      const r1 = await logApp.inject({
        method: "POST",
        url: "/api/resources",
        headers: { origin: ORIGIN, cookie: user.cookie },
        payload: {
          url: `https://private.example/doc?token=${urlCanary}#frag`,
          title: titleCanary,
          description: descCanary,
        },
      });
      expect(r1.statusCode).toBe(201);
      const id = r1.json<ResourceDto>().id;

      // Duplicate attempt (409) & validation failure (400) & malformed path (400).
      expect(
        (
          await logApp.inject({
            method: "POST",
            url: "/api/resources",
            headers: { origin: ORIGIN, cookie: user.cookie },
            payload: { url: `https://private.example/doc?token=${urlCanary}#frag` },
          })
        ).statusCode,
      ).toBe(409);
      expect(
        (
          await logApp.inject({
            method: "POST",
            url: "/api/resources",
            headers: { origin: ORIGIN, cookie: user.cookie },
            payload: { url: `javascript:${urlCanary}` },
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await logApp.inject({
            method: "GET",
            url: `/api/resources/${urlCanary}`,
            headers: { cookie: user.cookie },
          })
        ).statusCode,
      ).toBe(400);

      // Read rate limit: first two reads succeed (GET /:id, GET /), third hits 429 even with spoofed XFF.
      expect(
        (
          await logApp.inject({
            method: "GET",
            url: `/api/resources/${id}`,
            headers: { cookie: user.cookie, "x-forwarded-for": "203.0.113.1" },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await logApp.inject({
            method: "GET",
            url: "/api/resources",
            headers: { cookie: user.cookie, "x-forwarded-for": "203.0.113.2" },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await logApp.inject({
            method: "GET",
            url: "/api/resources",
            headers: { cookie: user.cookie, "x-forwarded-for": "203.0.113.3" },
          })
        ).statusCode,
      ).toBe(429);

      // Write rate limit: create (1) + duplicate (2) already counted; PATCH consumes slot (3)
      // (schema-invalid POST above is rejected by Zod before handler rate-limiting),
      // so DELETE hits 429 even with spoofed X-Forwarded-For.
      expect(
        (
          await logApp.inject({
            method: "PATCH",
            url: `/api/resources/${id}`,
            headers: { origin: ORIGIN, cookie: user.cookie, "x-forwarded-for": "198.51.100.1" },
            payload: { expectedVersion: 1, isFavourite: true },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await logApp.inject({
            method: "DELETE",
            url: `/api/resources/${id}`,
            headers: { origin: ORIGIN, cookie: user.cookie, "x-forwarded-for": "198.51.100.2" },
          })
        ).statusCode,
      ).toBe(429);

      // Verify controlled DB error logging strips arbitrary SQL error details.
      const errStreamChunks: string[] = [];
      const errStream = new Writable({
        write(chunk, _enc, cb) {
          errStreamChunks.push(chunk.toString("utf8"));
          cb();
        },
      });
      const errPool = new Proxy(pool, {
        get(target, prop) {
          if (prop === "connect") {
            return async () => {
              const realClient = (await target.connect()) as PoolClient;
              const origQuery = realClient.query.bind(realClient);
              return new Proxy(realClient, {
                get(clientTarget, clientProp) {
                  if (clientProp === "query") {
                    return (...args: unknown[]) => {
                      const sql = typeof args[0] === "string" ? args[0] : "";
                      if (
                        sql.includes("FROM app.resources") &&
                        sql.includes("WHERE resources.id = $1")
                      ) {
                        const err = Object.assign(new Error(`SQL leaked ${dbErrCanary}`), {
                          code: "XX000",
                          detail: `Key (url)=(${urlCanary})`,
                        });
                        return Promise.reject(err);
                      }
                      return (origQuery as (...a: unknown[]) => unknown)(...args);
                    };
                  }
                  const val = Reflect.get(clientTarget, clientProp);
                  return typeof val === "function" ? val.bind(clientTarget) : val;
                },
              });
            };
          }
          const val = Reflect.get(target, prop);
          return typeof val === "function" ? val.bind(target) : val;
        },
      }) as Pool;
      const errApp = await buildApp(makeConfig({ LOG_LEVEL: "info" }), {
        logger: { level: "info", stream: errStream },
        disableRequestLogging: false,
        databasePool: errPool,
        emailAdapter,
      });
      try {
        const errRes = await errApp.inject({
          method: "GET",
          url: `/api/resources/${id}`,
          headers: { cookie: user.cookie },
        });
        expect(errRes.statusCode).toBe(500);
        expect(errRes.body).not.toContain(dbErrCanary);
        expect(errRes.body).not.toContain(urlCanary);
      } finally {
        await errApp.close();
      }

      const rawLogs = chunks.join("") + errStreamChunks.join("");
      expect(rawLogs.length).toBeGreaterThan(0);
      expect(rawLogs).toContain('"/api/resources"');
      expect(rawLogs).toContain('"/api/resources/:resourceId"');
      expect(rawLogs).not.toContain(urlCanary);
      expect(rawLogs).not.toContain(titleCanary);
      expect(rawLogs).not.toContain(descCanary);
      expect(rawLogs).not.toContain(dbErrCanary);
      expect(rawLogs).not.toContain(id);
      const cookieVal = user.cookie.split("=")[1] ?? "";
      if (cookieVal.length >= 12) {
        expect(rawLogs).not.toContain(cookieVal);
      }

      // OpenAPI documents all 5 /api/resources routes & extraction route; readiness requires stage-09.
      const openapi = (await logApp.inject({ method: "GET", url: "/openapi.json" })).json<{
        paths: Record<string, Record<string, unknown>>;
      }>();
      expect(Object.keys(openapi.paths["/api/resources"] ?? {})).toEqual(
        expect.arrayContaining(["post", "get"]),
      );
      expect(Object.keys(openapi.paths["/api/resources/{resourceId}"] ?? {})).toEqual(
        expect.arrayContaining(["get", "patch", "delete"]),
      );
      expect(Object.keys(openapi.paths["/api/resources/{resourceId}/extraction"] ?? {})).toEqual(
        expect.arrayContaining(["post"]),
      );

      expect(await checkDatabaseReadiness(pool, { requiredStageVersion: "stage-11" })).toEqual({
        ready: true,
      });
      expect(await checkDatabaseReadiness(pool, { requiredStageVersion: "stage-09" })).toEqual({
        ready: false,
        reason: "migrations_missing",
      });
    } finally {
      await logApp.close();
    }
  });
});
