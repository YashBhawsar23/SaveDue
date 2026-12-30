import {
  assertSameTestDatabaseTarget,
  checkDatabaseReadiness,
  closeDatabasePool,
  createDatabasePool,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  parseEffectiveConnectionTarget,
  runMigrationsDown,
  runMigrationsUp,
  verifyConnectedDatabaseIdentity,
  withUserTransaction,
} from "@saved-resources/database";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createVerifiedTestDbGuard } from "../../../tests/support/verified-test-db.js";
import {
  runPreLockedMigrationsDown,
  runPreLockedMigrationsUp,
} from "../../../tests/support/migration-rollback.js";
import { buildApp } from "./app.js";
import { loadApiConfig } from "./config.js";
import { createEmailAdapter } from "./email.js";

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
const PASS_A = "maple river lantern quiet pine";
const PASS_B = "copper orchard velvet cloud rain";

function extractCookieHeader(setCookies: string | string[] | undefined): string {
  const list = Array.isArray(setCookies) ? setCookies : setCookies ? [setCookies] : [];
  return list.map((c) => c.split(";")[0]).join("; ");
}

describe("Stage 07 — PostgreSQL search, filters, sorting, pagination & isolation", () => {
  let pool: Pool;
  let app: FastifyInstance;
  const dbGuard = createVerifiedTestDbGuard();
  const capturedEmails: Array<{ to: string; actionUrl?: string }> = [];

  async function clearData() {
    dbGuard.assertVerified();
    await pool.query("DELETE FROM app.rate_limits");
    await pool.query("DELETE FROM app.verifications");
    await pool.query("DELETE FROM app.sessions");
    await pool.query("DELETE FROM app.accounts");
    await pool.query("DELETE FROM app.users");
  }

  async function registerVerifyAndSignIn(name: string, email: string, password: string) {
    const reg = await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: ORIGIN },
      payload: { name, email, password, callbackURL: "/verify-email?verified=true" },
    });
    expect(reg.statusCode).toBe(200);
    const verifyMsg = [...capturedEmails].reverse().find((m) => m.to === email);
    const token = new URL(verifyMsg!.actionUrl!).searchParams.get("token")!;
    const verify = await app.inject({
      method: "GET",
      url: `/api/auth/verify-email?token=${encodeURIComponent(token)}`,
    });
    expect(verify.statusCode).toBe(302);
    const signIn = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: ORIGIN },
      payload: { email, password },
    });
    expect(signIn.statusCode).toBe(200);
    const cookie = extractCookieHeader(signIn.headers["set-cookie"]);
    const me = await app.inject({ method: "GET", url: "/api/me", headers: { cookie } });
    expect(me.statusCode).toBe(200);
    const data = me.json() as { user: { id: string }; session: { id: string } };
    return { cookie, userId: data.user.id, sessionId: data.session.id };
  }

  async function createCategory(cookie: string, name: string) {
    const res = await app.inject({
      method: "POST",
      url: "/api/categories",
      headers: { origin: ORIGIN, cookie },
      payload: { name },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { id: string; version: number };
  }

  async function createTag(cookie: string, name: string) {
    const res = await app.inject({
      method: "POST",
      url: "/api/tags",
      headers: { origin: ORIGIN, cookie },
      payload: { name },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { id: string; version: number };
  }

  async function createRes(
    cookie: string,
    payload: {
      url: string;
      title?: string;
      description?: string;
      categoryId?: string | null;
      tagIds?: string[];
      note?: string | null;
    },
  ) {
    const res = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { origin: ORIGIN, cookie },
      payload,
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { id: string; version: number; createdAt: string; updatedAt: string };
  }

  beforeAll(async () => {
    const acquired = await dbGuard.verifyAndAcquire({
      createRuntimePool: () => createDatabasePool(testDbConfig, { applicationName: "sr-s7-int" }),
      createMigrationPool: () =>
        createDatabasePool(
          { ...testDbConfig, connectionString: testMigrationUrl },
          { applicationName: "sr-s7-int-mig" },
        ),
      expectedRuntime: expectedTestTarget,
      expectedMigration: expectedMigTarget,
      verifyIdentity: verifyConnectedDatabaseIdentity,
      closePool: closeDatabasePool,
    });
    pool = acquired.runtimePool;
    await runMigrationsUp({ databaseUrl: testMigrationUrl });
    await clearData();

    const apiConfig = loadApiConfig({
      NODE_ENV: "test",
      API_HOST: "127.0.0.1",
      API_PORT: "3001",
      LOG_LEVEL: "silent",
      DATABASE_URL: testDbConfig.connectionString,
      BETTER_AUTH_SECRET: "s7_search_integration_secret_with_entropy_123456",
      APP_PUBLIC_ORIGIN: ORIGIN,
      API_PUBLIC_ORIGIN: ORIGIN,
      AUTH_RATE_LIMIT_ENABLED: "false",
    });

    const baseEmail = createEmailAdapter({ nodeEnv: "test", mode: "memory" });
    app = await buildApp(apiConfig, {
      databasePool: pool,
      emailAdapter: {
        ...baseEmail,
        async send(message) {
          capturedEmails.push({
            to: message.to,
            ...(message.actionUrl ? { actionUrl: message.actionUrl } : {}),
          });
          return { delivered: true, transport: "test-capture" };
        },
      },
    });
  });

  afterAll(async () => {
    await dbGuard.cleanup({
      closeResources: async () => {
        if (app) await app.close();
      },
      destructiveCleanup: clearData,
    });
  });

  it("matches title, description, URL/domain/path, private notes, tags, cross-field AND, Unicode, and punctuation safely", async () => {
    await clearData();
    const alice = await registerVerifyAndSignIn("Alice S7", "s7-search-a@example.invalid", PASS_A);
    const bob = await registerVerifyAndSignIn("Bob S7", "s7-search-b@example.invalid", PASS_B);

    const catRead = await createCategory(alice.cookie, "Reading");
    const tagSec = await createTag(alice.cookie, "owasp-sec");
    const tagDb = await createTag(alice.cookie, "postgres");
    const bobCat = await createCategory(bob.cookie, "Bob Private Cat");
    const bobTag = await createTag(bob.cookie, "bob-secret-tag");

    const r1 = await createRes(alice.cookie, {
      url: "https://Example.COM/docs/v2/guide?ref=100%25_ok",
      title: "Alpha TitleOnlyToken",
      description: "Covers DescOnlyToken deeply",
      categoryId: catRead.id,
      tagIds: [tagSec.id, tagDb.id],
      note: "PrivateNoteOnlyToken security checklist",
    });
    const r2 = await createRes(alice.cookie, {
      url: "https://developer.mozilla.org/en-US/docs/Web",
      title: "Unicode सुरक्षा 日本語",
      description: "Standard reference",
    });
    const bobRes = await createRes(bob.cookie, {
      url: "https://bob-private.example.invalid/secret",
      title: "Bob Alpha TitleOnlyToken",
      categoryId: bobCat.id,
      tagIds: [bobTag.id],
      note: "BobUniquePrivateNoteToken",
    });

    const q = async (cookie: string, query: string) =>
      app.inject({
        method: "GET",
        url: `/api/resources?${query}`,
        headers: { cookie },
      });

    // 1–6. Title, description, URL path, private note, tag, cross-field AND, case-insensitivity
    expect(
      (await q(alice.cookie, "q=titleonlytoken")).json().items.map((i: { id: string }) => i.id),
    ).toEqual([r1.id]);
    expect(
      (await q(alice.cookie, "q=DESCONLYTOKEN")).json().items.map((i: { id: string }) => i.id),
    ).toEqual([r1.id]);
    expect(
      (await q(alice.cookie, "q=example.com/docs/v2"))
        .json()
        .items.map((i: { id: string }) => i.id),
    ).toEqual([r1.id]);
    expect(
      (await q(alice.cookie, "q=privatenoteonlytoken"))
        .json()
        .items.map((i: { id: string }) => i.id),
    ).toEqual([r1.id]);
    expect(
      (await q(alice.cookie, "q=owasp-sec")).json().items.map((i: { id: string }) => i.id),
    ).toEqual([r1.id]);
    expect(
      (await q(alice.cookie, "q=TitleOnlyToken%20DescOnlyToken%20PrivateNoteOnlyToken%20postgres"))
        .json()
        .items.map((i: { id: string }) => i.id),
    ).toEqual([r1.id]);

    // 7. No note bodies or search vectors ever returned in list response
    const listBody = (await q(alice.cookie, "q=privatenoteonlytoken")).json<{
      items: Array<Record<string, unknown>>;
    }>();
    expect(listBody.items[0]).not.toHaveProperty("note");
    expect(listBody.items[0]).not.toHaveProperty("searchVector");
    expect(listBody.items[0]?.hasNote).toBe(true);

    // 8. Unicode, standalone punctuation alongside valid words, punctuation-only & no-match
    expect(
      (await q(alice.cookie, `q=${encodeURIComponent("सुरक्षा 日本語")}`))
        .json()
        .items.map((i: { id: string }) => i.id),
    ).toEqual([r2.id]);
    expect(
      (await q(alice.cookie, `q=${encodeURIComponent("TitleOnlyToken ! DescOnlyToken")}`))
        .json()
        .items.map((i: { id: string }) => i.id),
    ).toEqual([r1.id]);
    expect(
      (await q(alice.cookie, `q=${encodeURIComponent("TitleOnlyToken - postgres")}`))
        .json()
        .items.map((i: { id: string }) => i.id),
    ).toEqual([r1.id]);
    expect((await q(alice.cookie, `q=${encodeURIComponent("!!! ---")}`)).json().items).toEqual([]);
    expect((await q(alice.cookie, "q=definitelymissingxyz")).json().items).toEqual([]);

    // 9. Strict cross-account isolation (Alice cannot discover Bob's resources, notes, categories, or tags)
    expect((await q(alice.cookie, "q=BobUniquePrivateNoteToken")).json().items).toEqual([]);
    expect((await q(alice.cookie, "q=bob-secret-tag")).json().items).toEqual([]);
    expect((await q(alice.cookie, `categoryId=${bobCat.id}`)).json().items).toEqual([]);
    expect((await q(alice.cookie, `tagIds=${bobTag.id}`)).json().items).toEqual([]);
    expect(
      (await q(bob.cookie, "q=BobUniquePrivateNoteToken"))
        .json()
        .items.map((i: { id: string }) => i.id),
    ).toEqual([bobRes.id]);

    // 10. Category, uncategorised, multi-tag AND, status, favourite true/false, processingStatus
    expect(
      (await q(alice.cookie, `categoryId=${catRead.id}`))
        .json()
        .items.map((i: { id: string }) => i.id),
    ).toEqual([r1.id]);
    expect(
      (await q(alice.cookie, "categoryId=uncategorised"))
        .json()
        .items.map((i: { id: string }) => i.id),
    ).toEqual([r2.id]);
    expect(
      (await q(alice.cookie, `tagIds=${tagSec.id},${tagDb.id}`))
        .json()
        .items.map((i: { id: string }) => i.id),
    ).toEqual([r1.id]);
    expect((await q(alice.cookie, "processingStatus=manual")).json().items).toHaveLength(2);
    expect((await q(alice.cookie, "isFavourite=false")).json().items).toHaveLength(2);
    expect((await q(alice.cookie, "isFavourite=true")).json().items).toEqual([]);

    // 11. Live mutation reflection: edit title, note, rename tag, delete tag, archive, bulk, delete
    const patchRes = await app.inject({
      method: "PATCH",
      url: `/api/resources/${r1.id}`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {
        expectedVersion: r1.version,
        title: "UpdatedTitleToken",
        note: null,
        isFavourite: true,
        status: "archived",
      },
    });
    expect(patchRes.statusCode).toBe(200);
    expect((await q(alice.cookie, "q=TitleOnlyToken")).json().items).toEqual([]);
    expect((await q(alice.cookie, "q=PrivateNoteOnlyToken")).json().items).toEqual([]);
    expect(
      (await q(alice.cookie, "q=UpdatedTitleToken&status=archived&isFavourite=true"))
        .json()
        .items.map((i: { id: string }) => i.id),
    ).toEqual([r1.id]);

    const renameTag = await app.inject({
      method: "PATCH",
      url: `/api/tags/${tagSec.id}`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: { expectedVersion: tagSec.version, name: "renamed-sec-tag" },
    });
    expect(renameTag.statusCode).toBe(200);
    expect((await q(alice.cookie, "q=owasp-sec")).json().items).toEqual([]);
    expect(
      (await q(alice.cookie, "q=renamed-sec-tag")).json().items.map((i: { id: string }) => i.id),
    ).toEqual([r1.id]);

    const delTag = await app.inject({
      method: "DELETE",
      url: `/api/tags/${tagSec.id}`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
    });
    expect(delTag.statusCode).toBe(204);
    expect((await q(alice.cookie, "q=renamed-sec-tag")).json().items).toEqual([]);

    // 12. SQL injection payloads safely parameterised
    const sqli = ["' OR 1=1 --", "'; DROP TABLE app.resources; --", "100%_'\"\\)(&|!:*"];
    for (const payload of sqli) {
      const res = await q(alice.cookie, `q=${encodeURIComponent(payload)}`);
      expect(res.statusCode).toBe(200);
      expect(res.json().items).toEqual([]);
    }
    expect((await q(alice.cookie, "limit=25")).json().items).toHaveLength(2);
  });

  it("handles timezone/DST date boundaries, all 5 sorts with equal ties, cursor binding, deleted anchors, and logs without q", async () => {
    await clearData();
    const user = await registerVerifyAndSignIn("Alice Tz", "s7-tz@example.invalid", PASS_A);
    const other = await registerVerifyAndSignIn("Bob Tz", "s7-tz-b@example.invalid", PASS_B);

    // Set Alice's timezone to America/New_York
    const tzPatch = await app.inject({
      method: "PATCH",
      url: "/api/me",
      headers: { origin: ORIGIN, cookie: user.cookie },
      payload: { timezone: "America/New_York" },
    });
    expect(tzPatch.statusCode).toBe(200);

    // Insert 4 resources with controlled timestamps (2 sharing exact same created_at + title tie)
    const a1 = await createRes(user.cookie, {
      url: "https://tie.example.com/1",
      title: "Same Title",
    });
    const a2 = await createRes(user.cookie, {
      url: "https://tie.example.com/2",
      title: "Same Title",
    });
    const a3 = await createRes(user.cookie, { url: "https://zebra.example.com/3", title: "Zebra" });
    const a4 = await createRes(user.cookie, { url: "https://apple.example.com/4" }); // untitled fallback

    // 2026-03-08 04:59:59Z is 2026-03-07 23:59:59 EST; 2026-03-08 05:00:00Z is 2026-03-08 00:00:00 EST
    await withUserTransaction(pool, user.userId, async (tx) => {
      await tx.query(
        `UPDATE app.resources SET created_at = '2026-03-08T04:59:59.000Z', updated_at = '2026-03-08T04:59:59.000Z' WHERE id = $1`,
        [a1.id],
      );
      await tx.query(
        `UPDATE app.resources SET created_at = '2026-03-08T05:00:00.000Z', updated_at = '2026-03-10T00:00:00.000Z' WHERE id = $1`,
        [a2.id],
      );
      await tx.query(
        `UPDATE app.resources SET created_at = '2026-03-08T12:00:00.000Z', updated_at = '2026-03-08T12:00:00.000Z' WHERE id = $1`,
        [a3.id],
      );
      await tx.query(
        `UPDATE app.resources SET created_at = '2026-03-08T12:00:00.000Z', updated_at = '2026-03-08T12:00:00.000Z' WHERE id = $1`,
        [a4.id],
      );
    });

    const getPage = (cookie: string, query: string) =>
      app.inject({ method: "GET", url: `/api/resources?${query}`, headers: { cookie } });

    // Local date 2026-03-08 in America/New_York excludes a1 (04:59:59Z = March 7 local) and includes a2, a3, a4!
    const dstDay = (await getPage(user.cookie, "savedFrom=2026-03-08&savedTo=2026-03-08")).json<{
      items: Array<{ id: string }>;
    }>();
    expect(dstDay.items.map((i) => i.id).sort()).toEqual([a2.id, a3.id, a4.id].sort());

    // Maximum supported API date (2100-12-31) returns HTTP 200 (never HTTP 500)
    const maxDateRes = await getPage(user.cookie, "savedFrom=2100-12-31&savedTo=2100-12-31");
    expect(maxDateRes.statusCode).toBe(200);
    expect(maxDateRes.json().items).toEqual([]);

    // Skipped-midnight boundary (America/Sao_Paulo 2018-11-04: 02:59:59Z is Nov 3, 03:00:00Z is Nov 4 01:00)
    await app.inject({
      method: "PATCH",
      url: "/api/me",
      headers: { origin: ORIGIN, cookie: user.cookie },
      payload: { timezone: "America/Sao_Paulo" },
    });
    await withUserTransaction(pool, user.userId, async (tx) => {
      await tx.query(
        `UPDATE app.resources SET created_at = '2018-11-04T02:59:59.000Z' WHERE id = $1`,
        [a1.id],
      );
      await tx.query(
        `UPDATE app.resources SET created_at = '2018-11-04T03:00:00.000Z' WHERE id = $1`,
        [a2.id],
      );
    });
    const spDay = (await getPage(user.cookie, "savedFrom=2018-11-04&savedTo=2018-11-04")).json<{
      items: Array<{ id: string }>;
    }>();
    expect(spDay.items.map((i) => i.id)).toEqual([a2.id]);

    // Skipped full calendar day (Pacific/Apia 2011-12-30): empty for 2011-12-30 alone; clean split for Dec 29 & Dec 31
    await app.inject({
      method: "PATCH",
      url: "/api/me",
      headers: { origin: ORIGIN, cookie: user.cookie },
      payload: { timezone: "Pacific/Apia" },
    });
    await withUserTransaction(pool, user.userId, async (tx) => {
      await tx.query(
        `UPDATE app.resources SET created_at = '2011-12-30T09:59:59.000Z' WHERE id = $1`,
        [a1.id],
      );
      await tx.query(
        `UPDATE app.resources SET created_at = '2011-12-30T10:00:00.000Z' WHERE id = $1`,
        [a2.id],
      );
    });
    expect(
      (await getPage(user.cookie, "savedFrom=2011-12-30&savedTo=2011-12-30")).json().items,
    ).toEqual([]);
    expect(
      (await getPage(user.cookie, "savedFrom=2011-12-29&savedTo=2011-12-29"))
        .json()
        .items.map((i: { id: string }) => i.id),
    ).toEqual([a1.id]);
    expect(
      (await getPage(user.cookie, "savedFrom=2011-12-31&savedTo=2011-12-31"))
        .json()
        .items.map((i: { id: string }) => i.id),
    ).toEqual([a2.id]);

    // Dictionary endpoints reject v2 resource cursors (must return 400 INVALID_CURSOR, not page 1)
    await createCategory(user.cookie, "Cat One");
    await createTag(user.cookie, "Tag One");
    const v2ResCursor = (await getPage(user.cookie, "limit=1&sort=title-asc")).json<{
      nextCursor: string;
    }>().nextCursor;
    expect(v2ResCursor).toBeTruthy();
    for (const dictPath of ["/api/categories", "/api/tags"]) {
      const bad = await app.inject({
        method: "GET",
        url: `${dictPath}?cursor=${encodeURIComponent(v2ResCursor)}`,
        headers: { cookie: user.cookie },
      });
      expect(bad.statusCode).toBe(400);
      expect(bad.json().error.code).toBe("INVALID_CURSOR");
    }

    // Restore timestamps before tie/pagination assertions
    await withUserTransaction(pool, user.userId, async (tx) => {
      await tx.query(
        `UPDATE app.resources SET created_at = '2026-03-08T04:59:59.000Z', updated_at = '2026-03-08T04:59:59.000Z' WHERE id = $1`,
        [a1.id],
      );
      await tx.query(
        `UPDATE app.resources SET created_at = '2026-03-08T05:00:00.000Z', updated_at = '2026-03-10T00:00:00.000Z' WHERE id = $1`,
        [a2.id],
      );
    });

    // Paginate all 5 sort modes with limit=2 (no duplicates, no omissions)
    for (const sort of ["newest", "oldest", "updated", "title-asc", "title-desc"] as const) {
      const p1 = (await getPage(user.cookie, `limit=2&sort=${sort}`)).json<{
        items: Array<{ id: string }>;
        nextCursor: string | null;
      }>();
      expect(p1.items).toHaveLength(2);
      expect(p1.nextCursor).toBeTruthy();

      const p2 = (await getPage(user.cookie, `limit=2&sort=${sort}&cursor=${p1.nextCursor}`)).json<{
        items: Array<{ id: string }>;
        nextCursor: string | null;
      }>();
      expect(p2.items).toHaveLength(2);
      expect(p2.nextCursor).toBeNull();

      const allIds = [...p1.items, ...p2.items].map((i) => i.id);
      expect(new Set(allIds).size).toBe(4);
      expect(allIds.sort()).toEqual([a1.id, a2.id, a3.id, a4.id].sort());
    }

    // Cursor reuse across changed sort / filter / account rejected with HTTP 400 INVALID_CURSOR
    const titleP1 = (await getPage(user.cookie, "limit=1&sort=title-asc")).json<{
      items: Array<{ id: string }>;
      nextCursor: string;
    }>();
    expect(
      (await getPage(user.cookie, `limit=1&sort=title-desc&cursor=${titleP1.nextCursor}`))
        .statusCode,
    ).toBe(400);
    expect(
      (await getPage(user.cookie, `limit=1&sort=title-asc&q=foo&cursor=${titleP1.nextCursor}`))
        .statusCode,
    ).toBe(400);
    expect(
      (await getPage(other.cookie, `limit=1&sort=title-asc&cursor=${titleP1.nextCursor}`))
        .statusCode,
    ).toBe(400);

    // Deleting the title-sort anchor invalidates the cursor safely (400 INVALID_CURSOR)
    const anchorId = titleP1.items[0]!.id;
    await app.inject({
      method: "DELETE",
      url: `/api/resources/${anchorId}`,
      headers: { origin: ORIGIN, cookie: user.cookie },
    });
    const afterDel = await getPage(
      user.cookie,
      `limit=1&sort=title-asc&cursor=${titleP1.nextCursor}`,
    );
    expect(afterDel.statusCode).toBe(400);
    expect(afterDel.json().error.code).toBe("INVALID_CURSOR");

    // Verify readiness requires stage-12 (latest migration 0014).
    expect(await checkDatabaseReadiness(pool, { requiredStageVersion: "stage-12" })).toEqual({
      ready: true,
    });
    expect(await checkDatabaseReadiness(pool, { requiredStageVersion: "stage-09" })).toEqual({
      ready: false,
      reason: "migrations_missing",
    });

    // Verify request logs never emit raw search query text (?q=...)
    const logs: string[] = [];
    const logApp = await buildApp(
      loadApiConfig({
        NODE_ENV: "test",
        API_HOST: "127.0.0.1",
        API_PORT: "3001",
        LOG_LEVEL: "info",
        DATABASE_URL: testDbConfig.connectionString,
        BETTER_AUTH_SECRET: "s7_search_log_secret_with_entropy_1234567890",
        APP_PUBLIC_ORIGIN: ORIGIN,
        API_PUBLIC_ORIGIN: ORIGIN,
        AUTH_RATE_LIMIT_ENABLED: "false",
      }),
      {
        databasePool: pool,
        loggerStream: { write: (chunk: string) => logs.push(chunk) },
      },
    );
    try {
      const qCanary = "SUPER_PRIVATE_SEARCH_CANARY_987654";
      await logApp.inject({
        method: "GET",
        url: `/api/resources?q=${qCanary}`,
        headers: { cookie: user.cookie },
      });
      expect(logs.join("")).not.toContain(qCanary);
    } finally {
      await logApp.close();
    }
  });

  it("preserves existing data and enforces forward-only rollback refusal at migration 0016", async () => {
    await clearData();
    const user = await registerVerifyAndSignIn("Alice Mig", "s7-mig@example.invalid", PASS_A);
    const saved = await createRes(user.cookie, {
      url: "https://mig-preserve.example.com/keep",
      title: "Preserved Across 0016 Refusal",
      note: "Preserved private note",
    });

    await runPreLockedMigrationsDown({ databaseUrl: testMigrationUrl }, 3);
    try {
      await expect(runMigrationsDown({ databaseUrl: testMigrationUrl }, 1)).rejects.toThrow(
        /forward-only/i,
      );
    } finally {
      await runPreLockedMigrationsUp({ databaseUrl: testMigrationUrl });
    }
    expect(await checkDatabaseReadiness(pool, { requiredStageVersion: "stage-05" })).toEqual({
      ready: false,
      reason: "migrations_missing",
    });
    expect(await checkDatabaseReadiness(pool, { requiredStageVersion: "stage-12" })).toEqual({
      ready: true,
    });

    await runMigrationsUp({ databaseUrl: testMigrationUrl });
    expect(await checkDatabaseReadiness(pool, { requiredStageVersion: "stage-12" })).toEqual({
      ready: true,
    });

    const check = await app.inject({
      method: "GET",
      url: `/api/resources/${saved.id}`,
      headers: { cookie: user.cookie },
    });
    expect(check.statusCode).toBe(200);
    expect(check.json().title).toBe("Preserved Across 0016 Refusal");
    expect(check.json().note).toBe("Preserved private note");
  });
});
