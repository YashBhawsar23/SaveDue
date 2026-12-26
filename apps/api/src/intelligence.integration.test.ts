import {
  assertSameTestDatabaseTarget,
  closeDatabasePool,
  createDatabasePool,
  extractNormalizedHostname,
  extractSourceKeywordTokens,
  listRelatedResources,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  parseEffectiveConnectionTarget,
  runMigrationsUp,
  verifyConnectedDatabaseIdentity,
  withUserTransaction,
} from "@saved-resources/database";
import {
  EXPECTED_SESSION_ID_HEADER,
  EXPECTED_USER_ID_HEADER,
  SESSION_CONTEXT_MISMATCH_CODE,
} from "@saved-resources/shared/constants";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createVerifiedTestDbGuard } from "../../../tests/support/verified-test-db.js";
import { buildApp } from "./app.js";
import { loadApiConfig } from "./config.js";

loadScopedEnvFile(".env.test");
const devEnvCheck: NodeJS.ProcessEnv = {
  ...readScopedEnvFile(".env"),
  ...readScopedEnvFile(".env.migrate"),
  ...process.env,
};
const testConfig = loadTestDatabaseConfig(process.env, devEnvCheck);
const migrationUrl = loadTestMigrationDatabaseUrl(process.env, devEnvCheck);
assertSameTestDatabaseTarget(testConfig.connectionString, migrationUrl);

const expectedRuntime = parseEffectiveConnectionTarget(testConfig.connectionString);
const expectedMigration = parseEffectiveConnectionTarget(migrationUrl);

const ORIGIN = "http://localhost:5173";
const USER_PREFIX = `s16r-${randomUUID().slice(0, 8)}`;
const aliceEmail = `${USER_PREFIX}-alice@example.invalid`;
const bobEmail = `${USER_PREFIX}-bob@example.invalid`;
const PASSWORD = "CorrectHorse!BatteryStaple99";

describe("Stage 16-R — Related-resource discovery, fail-closed test safety, IPv6 host matching & RLS (real PostgreSQL 18.6)", () => {
  const dbGuard = createVerifiedTestDbGuard();
  const createdUserIds: string[] = [];
  let appPool!: Pool;
  let migrationPool!: Pool;
  let app: Awaited<ReturnType<typeof buildApp>> | undefined;
  let aliceUserId = "";
  let aliceSessionId = "";
  let aliceCookie = "";
  let bobUserId = "";
  let bobSessionId = "";
  let bobCookie = "";

  async function registerAndVerify(email: string, name: string) {
    const reg = await app!.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      payload: { email, password: PASSWORD, name },
    });
    expect(reg.statusCode).toBe(200);
    dbGuard.assertVerified();
    const lookup = await migrationPool.query<{ id: string }>(
      `UPDATE app.users SET email_verified = true WHERE lower(email) = lower($1) RETURNING id`,
      [email],
    );
    const userId = lookup.rows[0]!.id;
    createdUserIds.push(userId);

    const signIn = await app!.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      payload: { email, password: PASSWORD },
    });
    expect(signIn.statusCode).toBe(200);
    const cookieHeader = signIn.headers["set-cookie"];
    const cookies = Array.isArray(cookieHeader) ? cookieHeader : [cookieHeader!];
    const cookie = cookies.map((c) => c.split(";")[0]).join("; ");

    const me = await app!.inject({ method: "GET", url: "/api/me", headers: { cookie } });
    expect(me.statusCode).toBe(200);
    const meBody = me.json<{ session: { id: string } }>();
    return { userId, sessionId: meBody.session.id, cookie };
  }

  beforeAll(async () => {
    const acquired = await dbGuard.verifyAndAcquire({
      createRuntimePool: () => createDatabasePool(testConfig),
      createMigrationPool: () =>
        createDatabasePool({
          ...testConfig,
          connectionString: migrationUrl,
          poolMax: 2,
        }),
      expectedRuntime,
      expectedMigration,
      verifyIdentity: verifyConnectedDatabaseIdentity,
      closePool: closeDatabasePool,
      keepMigrationPool: true,
    });
    appPool = acquired.runtimePool;
    migrationPool = acquired.migrationPool!;

    // Reuse and explicitly verify the checked-out migration client before running migrations.
    const migClient = await migrationPool.connect();
    try {
      await verifyConnectedDatabaseIdentity(migClient, {
        expectedDatabase: expectedMigration.database,
        expectedRole: expectedMigration.username,
        requireRestricted: true,
      });
      await runMigrationsUp({ dbClient: migClient });
    } finally {
      migClient.release();
    }

    const apiConfig = loadApiConfig({
      NODE_ENV: "test",
      PORT: "3000",
      HOST: "127.0.0.1",
      DATABASE_URL: testConfig.connectionString,
      BETTER_AUTH_SECRET: "stage16-test-secret-key-minimum-32-chars!!",
      BETTER_AUTH_URL: "http://127.0.0.1:3000",
      APP_PUBLIC_ORIGIN: ORIGIN,
      API_PUBLIC_ORIGIN: ORIGIN,
      TRUSTED_ORIGINS: ORIGIN,
      LOG_LEVEL: "silent",
      AI_PROVIDER: "disabled",
      AUTH_RATE_LIMIT_REGISTER_MAX: "100",
      AUTH_RATE_LIMIT_SIGN_IN_MAX: "100",
      RESOURCE_RATE_LIMIT_READ_MAX: "200",
    });
    app = await buildApp(apiConfig, { databasePool: appPool, logger: false });
    await app.ready();

    const alice = await registerAndVerify(aliceEmail, "Alice S16R");
    const bob = await registerAndVerify(bobEmail, "Bob S16R");
    aliceUserId = alice.userId;
    aliceSessionId = alice.sessionId;
    aliceCookie = alice.cookie;
    bobUserId = bob.userId;
    bobSessionId = bob.sessionId;
    bobCookie = bob.cookie;
  });

  afterAll(async () => {
    await dbGuard.cleanup({
      closeResources: async () => {
        if (app) {
          await app.close();
          app = undefined;
        }
      },
      destructiveCleanup: async () => {
        if (createdUserIds.length > 0) {
          dbGuard.assertVerified();
          await migrationPool.query(`DELETE FROM app.users WHERE id = ANY($1::text[])`, [
            createdUserIds,
          ]);
        }
      },
    });
  });

  it("extractSourceKeywordTokens excludes stop words, short tokens, and duplicates", () => {
    const tokens = extractSourceKeywordTokens([
      "The Ultimate Guide to PostgreSQL Indexing",
      "postgresql performance and query optimization",
    ]);
    expect(tokens).toContain("ultimate");
    expect(tokens).toContain("guide");
    expect(tokens).toContain("postgresql");
    expect(tokens).toContain("indexing");
    expect(tokens).not.toContain("the");
    expect(tokens).not.toContain("and");
    expect(new Set(tokens).size).toBe(tokens.length);
  });

  it("FIX-S16R-04: extractNormalizedHostname handles domains, www., ports, IPv4, bracketed IPv6, and IDNs safely", () => {
    expect(extractNormalizedHostname("https://www.Example.COM:8443/docs?a=1")).toBe("example.com");
    expect(extractNormalizedHostname("https://example.com/other")).toBe("example.com");
    expect(extractNormalizedHostname("https://127.0.0.1:3000/a")).toBe("127.0.0.1");
    expect(extractNormalizedHostname("https://127.0.0.1:8080/b")).toBe("127.0.0.1");
    expect(extractNormalizedHostname("https://[2001:db8::1]:8080/a")).toBe("[2001:db8::1]");
    expect(extractNormalizedHostname("https://[2001:db8::2]:8080/b")).toBe("[2001:db8::2]");
    expect(extractNormalizedHostname("https://[2001:db8::1]:9000/c")).not.toBe(
      extractNormalizedHostname("https://[2001:db8::2]:9000/c"),
    );
    expect(extractNormalizedHostname("https://www.xn--mnchen-3ya.de/a")).toBe("xn--mnchen-3ya.de");
  });

  it("scores owned active resources deterministically, sets no-store, enforces session context, prevents IPv6 false matches, excludes notes/archived, and isolates accounts", async () => {
    const seedCategory = async (userId: string, name: string): Promise<string> =>
      withUserTransaction(appPool, userId, async (tx) => {
        const r = await tx.query<{ id: string }>(
          `INSERT INTO app.categories (user_id, name, normalised_name) VALUES ($1, $2, lower($2)) RETURNING id`,
          [userId, name],
        );
        return r.rows[0]!.id;
      });
    const seedTag = async (userId: string, name: string): Promise<string> =>
      withUserTransaction(appPool, userId, async (tx) => {
        const r = await tx.query<{ id: string }>(
          `INSERT INTO app.tags (user_id, name, normalised_name) VALUES ($1, $2, lower($2)) RETURNING id`,
          [userId, name],
        );
        return r.rows[0]!.id;
      });
    const seedResource = async (opts: {
      userId: string;
      url: string;
      title: string;
      description?: string;
      categoryId?: string | null;
      tagIds?: string[];
      note?: string;
      archived?: boolean;
    }): Promise<string> =>
      withUserTransaction(appPool, opts.userId, async (tx) => {
        const id = randomUUID();
        await tx.query(
          `INSERT INTO app.resources (id, user_id, original_url, normalised_url, user_title, user_description, category_id, status, archived_at)
           VALUES ($1, $2, $3, $3, $4, $5, $6, $7, CASE WHEN $7 = 'archived' THEN now() ELSE NULL END)`,
          [
            id,
            opts.userId,
            opts.url,
            opts.title,
            opts.description ?? null,
            opts.categoryId ?? null,
            opts.archived ? "archived" : "active",
          ],
        );
        for (const tagId of opts.tagIds ?? []) {
          await tx.query(
            `INSERT INTO app.resource_tags (user_id, resource_id, tag_id) VALUES ($1, $2, $3)`,
            [opts.userId, id, tagId],
          );
        }
        if (opts.note) {
          await tx.query(
            `INSERT INTO app.personal_notes (user_id, resource_id, body) VALUES ($1, $2, $3)`,
            [opts.userId, id, opts.note],
          );
        }
        return id;
      });

    const aliceCatId = await seedCategory(aliceUserId, "Databases");
    const aliceTagPgId = await seedTag(aliceUserId, "postgres");
    const aliceTagPerfId = await seedTag(aliceUserId, "performance");
    const bobCatId = await seedCategory(bobUserId, "Databases");
    const bobTagPgId = await seedTag(bobUserId, "postgres");

    const srcId = await seedResource({
      userId: aliceUserId,
      url: "https://postgres.example/indexing-basics",
      title: "PostgreSQL Indexing Basics",
      description: "Guide to B-tree and GIN indexes",
      categoryId: aliceCatId,
      tagIds: [aliceTagPgId, aliceTagPerfId],
      note: "secret-private-note-token-xyzzy",
    });

    const strongMatchId = await seedResource({
      userId: aliceUserId,
      url: "https://www.postgres.example:8443/query-tuning",
      title: "PostgreSQL Query Tuning",
      description: "Performance tuning for GIN indexes",
      categoryId: aliceCatId,
      tagIds: [aliceTagPgId, aliceTagPerfId],
    });

    const categoryOnlyId = await seedResource({
      userId: aliceUserId,
      url: "https://other.example/backups",
      title: "Automated Backup Strategies",
      categoryId: aliceCatId,
    });

    const privateNoteOnlyId = await seedResource({
      userId: aliceUserId,
      url: "https://cooking.example/soup",
      title: "Lentil Soup Recipe",
      note: "secret-private-note-token-xyzzy",
    });

    const archivedMatchId = await seedResource({
      userId: aliceUserId,
      url: "https://postgres.example/old-index-doc",
      title: "PostgreSQL Old Indexing Doc",
      categoryId: aliceCatId,
      tagIds: [aliceTagPgId, aliceTagPerfId],
      archived: true,
    });

    const bobMatchId = await seedResource({
      userId: bobUserId,
      url: "https://postgres.example/bob-private-doc",
      title: "Bob Private PostgreSQL Indexing",
      categoryId: bobCatId,
      tagIds: [bobTagPgId],
    });

    // IPv6 host separation fixture (same prefix 2001:db8::, different hosts)
    const ipv6SrcId = await seedResource({
      userId: aliceUserId,
      url: "https://[2001:db8::1]:8080/alpha",
      title: "Alpha Node Status",
    });
    const ipv6SameHostId = await seedResource({
      userId: aliceUserId,
      url: "https://[2001:db8::1]:9000/beta",
      title: "Beta Endpoint",
    });
    const ipv6DiffHostId = await seedResource({
      userId: aliceUserId,
      url: "https://[2001:db8::2]:8080/gamma",
      title: "Gamma Unrelated Endpoint",
    });

    // IDN punycode + www. matching fixture
    const idnSrcId = await seedResource({
      userId: aliceUserId,
      url: "https://xn--mnchen-3ya.de/transit",
      title: "Transit Schedule",
    });
    const idnSameHostId = await seedResource({
      userId: aliceUserId,
      url: "https://www.xn--mnchen-3ya.de:8443/maps",
      title: "City Maps",
    });

    // 1. Unauthenticated request rejected
    const unauth = await app!.inject({
      method: "GET",
      url: `/api/resources/${srcId}/related`,
    });
    expect(unauth.statusCode).toBe(401);

    // 2. Invalid limit rejected
    const badLimit = await app!.inject({
      method: "GET",
      url: `/api/resources/${srcId}/related?limit=99`,
      headers: { cookie: aliceCookie },
    });
    expect(badLimit.statusCode).toBe(400);

    // 3. Expected-session-context header mismatch returns 409 SESSION_CONTEXT_MISMATCH
    const mismatch = await app!.inject({
      method: "GET",
      url: `/api/resources/${srcId}/related`,
      headers: {
        cookie: aliceCookie,
        [EXPECTED_USER_ID_HEADER]: bobUserId,
        [EXPECTED_SESSION_ID_HEADER]: bobSessionId,
      },
    });
    expect(mismatch.statusCode).toBe(409);
    expect(mismatch.json<{ error: { code: string } }>().error.code).toBe(
      SESSION_CONTEXT_MISMATCH_CODE,
    );

    // 4. Cross-account access returns 404
    const bobOnAlice = await app!.inject({
      method: "GET",
      url: `/api/resources/${srcId}/related`,
      headers: { cookie: bobCookie },
    });
    expect(bobOnAlice.statusCode).toBe(404);

    // 5. Alice gets deterministic ranked list with cache-control: no-store
    const res = await app!.inject({
      method: "GET",
      url: `/api/resources/${srcId}/related?limit=5`,
      headers: {
        cookie: aliceCookie,
        [EXPECTED_USER_ID_HEADER]: aliceUserId,
        [EXPECTED_SESSION_ID_HEADER]: aliceSessionId,
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    const body = res.json<{
      sourceResourceId: string;
      method: string;
      items: Array<{ id: string; score: number; sharedTagCount: number; matchReasons: string[] }>;
    }>();

    expect(body.sourceResourceId).toBe(srcId);
    expect(body.method).toBe("deterministic_metadata_and_lexical");
    const ids = body.items.map((i) => i.id);
    expect(ids).not.toContain(srcId);
    expect(ids).not.toContain(archivedMatchId);
    expect(ids).not.toContain(privateNoteOnlyId);
    expect(ids).not.toContain(bobMatchId);
    expect(ids[0]).toBe(strongMatchId);
    expect(ids[1]).toBe(categoryOnlyId);
    expect(body.items[0]!.sharedTagCount).toBe(2);
    expect(body.items[0]!.matchReasons).toEqual(
      expect.arrayContaining(["shared_tags", "same_category", "same_domain"]),
    );
    expect(JSON.stringify(body)).not.toContain("secret-private-note-token-xyzzy");

    // 6. Bracketed IPv6: matches same host across different ports, rejects different host sharing prefix!
    const ipv6Res = await listRelatedResources(appPool, aliceUserId, ipv6SrcId, 5);
    expect(ipv6Res).not.toBeNull();
    const ipv6Ids = ipv6Res!.items.map((i) => i.id);
    expect(ipv6Ids).toContain(ipv6SameHostId);
    expect(ipv6Ids).not.toContain(ipv6DiffHostId);

    // 7. IDN punycode matches across www. + port
    const idnRes = await listRelatedResources(appPool, aliceUserId, idnSrcId, 5);
    expect(idnRes).not.toBeNull();
    expect(idnRes!.items.map((i) => i.id)).toContain(idnSameHostId);

    // 8. Direct repo call with Bob's userId returns null for Alice's resource
    const directCross = await listRelatedResources(appPool, bobUserId, srcId, 5);
    expect(directCross).toBeNull();
  });
});
