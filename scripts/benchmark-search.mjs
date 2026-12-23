import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import os from "node:os";
import {
  assertSameTestDatabaseTarget,
  closeDatabasePool,
  createDatabasePool,
  listResources,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  parseEffectiveConnectionTarget,
  runMigrationsUp,
  verifyConnectedDatabaseIdentity,
  withUserTransaction,
} from "@saved-resources/database";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import { normalizeSearchQuery } from "@saved-resources/shared/search-validation";
import { buildApp } from "../apps/api/dist/app.js";
import { loadApiConfig } from "../apps/api/dist/config.js";
import { createEmailAdapter } from "../apps/api/dist/email.js";
import { createVerifiedTestDbGuard } from "../tests/support/verified-test-db.ts";

loadScopedEnvFile(".env.test");
const devEnvCheck = {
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

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[idx].toFixed(2));
}

function extractCookieHeader(setCookies) {
  const list = Array.isArray(setCookies) ? setCookies : setCookies ? [setCookies] : [];
  return list.map((c) => c.split(";")[0]).join("; ");
}

const LONG_DESC_FILLER =
  "Comprehensive engineering reference detailing distributed reliability, defensive security controls, PostgreSQL indexing tradeoffs, least-privilege role separation, strict row-level isolation, deterministic pagination cursors, and predictable latency within constrained memory limits. ";
const LONG_NOTE_FILLER =
  "Personal review takeaway covering architecture checkpoints, regression evidence, accessibility audit notes, edge-case validation rules, and follow-up reminders for revisiting key documentation sections. ";

async function seedSyntheticUser(pool, userId, email, count, label, { rich = false } = {}) {
  await withUserTransaction(pool, userId, async (tx) => {
    const catId = randomUUID();
    await tx.query(
      `INSERT INTO app.categories (user_id, id, name, normalised_name)
       VALUES ($1, $2, 'Engineering', 'engineering')`,
      [userId, catId],
    );
    const tagNames = [
      "security",
      "postgres",
      "typescript",
      "architecture",
      "reading",
      "performance",
      "accessibility",
      "testing",
    ];
    const tagIds = [];
    for (const tagName of tagNames) {
      const tagId = randomUUID();
      tagIds.push(tagId);
      await tx.query(
        `INSERT INTO app.tags (user_id, id, name, normalised_name) VALUES ($1, $2, $3, $3)`,
        [userId, tagId, tagName],
      );
    }

    for (let i = 0; i < count; i += 1) {
      const id = randomUUID();
      const isFav = i % 5 === 0;
      const status = i % 7 === 0 ? "archived" : "active";
      const assignedCat = i % 3 === 0 ? catId : null;
      const url = `https://docs.example.com/section-${i % 10}/sub-${i % 4}/item-${i}?topic=${i % 2 === 0 ? "search" : "auth"}&ref=bench`;
      const title =
        i === 42
          ? "RareNeedleTitle Security Deep Dive"
          : `Resource ${i} guide on ${i % 2 === 0 ? "PostgreSQL indexing" : "browser accessibility"}`;
      const baseDesc = `Detailed synthetic summary number ${i} covering reliability, isolation, and performance.`;
      const desc =
        rich && i % 2 === 0 ? `${baseDesc} ${LONG_DESC_FILLER.repeat(3)}`.slice(0, 900) : baseDesc;

      await tx.query(
        `INSERT INTO app.resources (
           id, user_id, original_url, normalised_url, user_title, user_description,
           is_favourite, status, archived_at, category_id, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $3, $4, $5, $6, $7,
           CASE WHEN $7 = 'archived' THEN now() ELSE NULL END,
           $8,
           now() - make_interval(mins => $9),
           now() - make_interval(mins => $10)
         )`,
        [id, userId, url, title, desc, isFav, status, assignedCat, i, i % 50],
      );

      // Assign multiple tags on rich near-quota records to exercise tag aggregation.
      const tagsToAssign = rich ? (i % 2 === 0 ? 4 : 2) : i % 2 === 0 ? 1 : 0;
      for (let t = 0; t < tagsToAssign; t += 1) {
        await tx.query(
          `INSERT INTO app.resource_tags (user_id, resource_id, tag_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
          [userId, id, tagIds[(i + t) % tagIds.length]],
        );
      }

      if (i % 3 === 0 || (rich && i === 99)) {
        const noteBody =
          i === 99
            ? `RarePrivateNoteNeedle only inside owner personal note. ${rich ? LONG_NOTE_FILLER.repeat(4) : ""}`
            : `Personal takeaway note ${i} discussing tradeoffs and next steps. ${rich ? LONG_NOTE_FILLER.repeat(3) : ""}`.slice(
                0,
                1200,
              );
        await tx.query(
          `INSERT INTO app.personal_notes (user_id, resource_id, body) VALUES ($1, $2, $3)`,
          [userId, id, noteBody],
        );
      }
    }
  });
}

async function seedRawUser(pool, count, label, opts) {
  const userId = randomUUID();
  const email = `bench-${label}-${userId.slice(0, 8)}@example.invalid`;
  await withUserTransaction(pool, userId, async (tx) => {
    await tx.query(
      `INSERT INTO app.users (id, name, email, email_verified, created_at, updated_at)
       VALUES ($1, $2, $3, true, now(), now())`,
      [userId, `Bench ${label}`, email],
    );
  });
  await seedSyntheticUser(pool, userId, email, count, label, opts);
  return { userId, email };
}

async function runRepoScenario(pool, userId, name, input, runs = 25) {
  const coldStart = performance.now();
  const coldRes = await listResources(pool, userId, input);
  const coldMs = Number((performance.now() - coldStart).toFixed(2));
  if (!coldRes.ok) throw new Error(`Repo scenario ${name} failed: ${coldRes.reason}`);

  await listResources(pool, userId, input);
  await listResources(pool, userId, input);

  const times = [];
  let payloadBytes = 0;
  let errors = 0;
  for (let i = 0; i < runs; i += 1) {
    const t0 = performance.now();
    const res = await listResources(pool, userId, input);
    times.push(performance.now() - t0);
    if (!res.ok) errors += 1;
    else payloadBytes = Buffer.byteLength(JSON.stringify(res.items), "utf8");
  }
  times.sort((a, b) => a - b);
  return {
    layer: "repository",
    scenario: name,
    samples: runs,
    concurrency: 1,
    coldMs,
    p50Ms: percentile(times, 50),
    p95Ms: percentile(times, 95),
    p99Ms: percentile(times, 99),
    resultCount: coldRes.items.length,
    payloadBytes,
    errors,
  };
}

async function runApiScenario(app, cookie, name, url, runs = 20, concurrency = 1) {
  const coldStart = performance.now();
  const coldRes = await app.inject({ method: "GET", url, headers: { cookie } });
  const coldMs = Number((performance.now() - coldStart).toFixed(2));
  if (coldRes.statusCode !== 200) {
    throw new Error(`API scenario ${name} failed with HTTP ${coldRes.statusCode}`);
  }
  const body = coldRes.json();

  const times = [];
  let errors = 0;
  let payloadBytes = Buffer.byteLength(coldRes.body, "utf8");
  if (concurrency <= 1) {
    for (let i = 0; i < runs; i += 1) {
      const t0 = performance.now();
      const res = await app.inject({ method: "GET", url, headers: { cookie } });
      times.push(performance.now() - t0);
      if (res.statusCode !== 200) errors += 1;
      else payloadBytes = Buffer.byteLength(res.body, "utf8");
    }
  } else {
    const total = runs;
    let issued = 0;
    while (issued < total) {
      const batch = Math.min(concurrency, total - issued);
      const resList = await Promise.all(
        Array.from({ length: batch }, async () => {
          const t0 = performance.now();
          const res = await app.inject({ method: "GET", url, headers: { cookie } });
          return { ms: performance.now() - t0, status: res.statusCode, len: res.body.length };
        }),
      );
      for (const r of resList) {
        times.push(r.ms);
        if (r.status !== 200) errors += 1;
        else payloadBytes = r.len;
      }
      issued += batch;
    }
  }
  times.sort((a, b) => a - b);
  return {
    layer: "http_api",
    scenario: name,
    samples: runs,
    concurrency,
    coldMs,
    p50Ms: percentile(times, 50),
    p95Ms: percentile(times, 95),
    p99Ms: percentile(times, 99),
    resultCount: body.items.length,
    payloadBytes,
    errors,
  };
}

async function main() {
  const dbGuard = createVerifiedTestDbGuard();
  let pool;
  let migPool;
  let app;
  const capturedEmails = [];

  try {
    const acquired = await dbGuard.verifyAndAcquire({
      createRuntimePool: () =>
        createDatabasePool(testDbConfig, { applicationName: "sr-s7r-bench" }),
      createMigrationPool: () =>
        createDatabasePool(
          { ...testDbConfig, connectionString: testMigrationUrl },
          { applicationName: "sr-s7r-bench-mig" },
        ),
      expectedRuntime: expectedTestTarget,
      expectedMigration: expectedMigTarget,
      verifyIdentity: verifyConnectedDatabaseIdentity,
      closePool: closeDatabasePool,
    });
    pool = acquired.runtimePool;
    migPool = createDatabasePool(
      { ...testDbConfig, connectionString: testMigrationUrl },
      { applicationName: "sr-s7r-bench-mig-stats" },
    );
    await runMigrationsUp({ databaseUrl: testMigrationUrl });

    dbGuard.assertVerified();
    await pool.query("DELETE FROM app.users WHERE email LIKE 'bench-%@example.invalid'");

    // Seed small (50), medium (250), and rich near-quota (1000) synthetic users.
    const smallUser = await seedRawUser(pool, 50, "small", { rich: false });
    const medUser = await seedRawUser(pool, 250, "medium", { rich: false });

    // Create API instance using the verified test DB runtime pool (with normal rate limits enabled).
    const apiConfig = loadApiConfig({
      NODE_ENV: "test",
      API_HOST: "127.0.0.1",
      API_PORT: "3001",
      LOG_LEVEL: "silent",
      DATABASE_URL: testDbConfig.connectionString,
      BETTER_AUTH_SECRET: "s7r_benchmark_ephemeral_secret_with_entropy_123456",
      APP_PUBLIC_ORIGIN: ORIGIN,
      API_PUBLIC_ORIGIN: ORIGIN,
      AUTH_RATE_LIMIT_ENABLED: "false",
      RESOURCE_RATE_LIMIT_READ_MAX: "500",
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

    // Register, verify, and sign in an authenticated API user seeded with 1,000 rich rows.
    const apiEmail = `bench-quota-api-${randomUUID().slice(0, 8)}@example.invalid`;
    const apiPass = "cedar harbor lantern quiet pine";
    const reg = await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: ORIGIN },
      payload: {
        name: "Bench Quota",
        email: apiEmail,
        password: apiPass,
        callbackURL: "/verify-email",
      },
    });
    if (reg.statusCode !== 200) throw new Error(`Bench signup failed: ${reg.statusCode}`);
    const verifyMsg = capturedEmails.find((m) => m.to === apiEmail);
    const token = new URL(verifyMsg.actionUrl).searchParams.get("token");
    await app.inject({
      method: "GET",
      url: `/api/auth/verify-email?token=${encodeURIComponent(token)}`,
    });
    const signIn = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: ORIGIN },
      payload: { email: apiEmail, password: apiPass },
    });
    const cookie = extractCookieHeader(signIn.headers["set-cookie"]);
    const me = (await app.inject({ method: "GET", url: "/api/me", headers: { cookie } })).json();
    const quotaUserId = me.user.id;
    await seedSyntheticUser(pool, quotaUserId, apiEmail, 1000, "quota", { rich: true });

    await migPool.query(
      "ANALYZE app.resources, app.resource_tags, app.tags, app.personal_notes, app.categories",
    );

    const qNote = normalizeSearchQuery("RarePrivateNoteNeedle");
    const qTitle = normalizeSearchQuery("RareNeedleTitle");
    const qBroad = normalizeSearchQuery("PostgreSQL");
    const qTag = normalizeSearchQuery("security");
    const qCross = normalizeSearchQuery("RarePrivateNoteNeedle security docs.example.com");
    const qUrlMulti = normalizeSearchQuery("docs.example.com/section-2 topic=search");
    const qTwentyTerms = normalizeSearchQuery(
      "resource guide postgres indexing isolated security controls testing notes review summary tags docs link item section topic ref bench alpha",
    );
    if (!qTwentyTerms.valid || qTwentyTerms.terms.length !== 20) {
      throw new Error(
        `Expected 20 valid terms, got ${qTwentyTerms.valid ? qTwentyTerms.terms.length : "invalid"}`,
      );
    }

    // Obtain a real page-2 cursor for pagination benchmark.
    const page1 = await listResources(pool, quotaUserId, { limit: 25, sort: "newest" });
    if (!page1.ok || !page1.nextCursor) throw new Error("Missing page 2 cursor for benchmark");

    const apiPage1 = (
      await app.inject({
        method: "GET",
        url: "/api/resources?limit=25&sort=newest",
        headers: { cookie },
      })
    ).json();

    // Repository-level benchmarks
    const repoScenarios = [
      await runRepoScenario(pool, smallUser.userId, "small_50_default_newest", {
        limit: 25,
        sort: "newest",
      }),
      await runRepoScenario(pool, medUser.userId, "medium_250_broad_search", {
        limit: 25,
        sort: "newest",
        searchTerms: qBroad.terms,
        hasSearchableLexemes: qBroad.hasSearchableLexemes,
      }),
      await runRepoScenario(pool, quotaUserId, "quota_1000_sort_newest", {
        limit: 25,
        sort: "newest",
      }),
      await runRepoScenario(pool, quotaUserId, "quota_1000_sort_oldest", {
        limit: 25,
        sort: "oldest",
      }),
      await runRepoScenario(pool, quotaUserId, "quota_1000_sort_updated", {
        limit: 25,
        sort: "updated",
      }),
      await runRepoScenario(pool, quotaUserId, "quota_1000_sort_title_asc", {
        limit: 25,
        sort: "title-asc",
      }),
      await runRepoScenario(pool, quotaUserId, "quota_1000_sort_title_desc", {
        limit: 25,
        sort: "title-desc",
      }),
      await runRepoScenario(pool, quotaUserId, "quota_1000_sparse_title_search", {
        limit: 25,
        sort: "newest",
        searchTerms: qTitle.terms,
        hasSearchableLexemes: qTitle.hasSearchableLexemes,
      }),
      await runRepoScenario(pool, quotaUserId, "quota_1000_private_note_only", {
        limit: 25,
        sort: "newest",
        searchTerms: qNote.terms,
        hasSearchableLexemes: qNote.hasSearchableLexemes,
      }),
      await runRepoScenario(pool, quotaUserId, "quota_1000_tag_search", {
        limit: 25,
        sort: "newest",
        searchTerms: qTag.terms,
        hasSearchableLexemes: qTag.hasSearchableLexemes,
      }),
      await runRepoScenario(pool, quotaUserId, "quota_1000_cross_field_multi_term", {
        limit: 25,
        sort: "newest",
        searchTerms: qCross.terms,
        hasSearchableLexemes: qCross.hasSearchableLexemes,
      }),
      await runRepoScenario(pool, quotaUserId, "quota_1000_url_like_multi_term", {
        limit: 25,
        sort: "newest",
        searchTerms: qUrlMulti.terms,
        hasSearchableLexemes: qUrlMulti.hasSearchableLexemes,
      }),
      await runRepoScenario(pool, quotaUserId, "quota_1000_20_term_search", {
        limit: 25,
        sort: "newest",
        searchTerms: qTwentyTerms.terms,
        hasSearchableLexemes: qTwentyTerms.hasSearchableLexemes,
      }),
      await runRepoScenario(pool, quotaUserId, "quota_1000_broad_plus_filters", {
        limit: 25,
        sort: "updated",
        status: "active",
        isFavourite: true,
        searchTerms: qBroad.terms,
        hasSearchableLexemes: qBroad.hasSearchableLexemes,
      }),
      await runRepoScenario(pool, quotaUserId, "quota_1000_page_2_newest", {
        limit: 25,
        sort: "newest",
        cursor: {
          version: 1,
          sort: "newest",
          createdAt: page1.items[page1.items.length - 1].createdAt,
          id: page1.items[page1.items.length - 1].id,
        },
      }),
    ];

    // Authenticated HTTP API benchmarks (via Fastify inject against real PG pool)
    const apiScenarios = [
      await runApiScenario(
        app,
        cookie,
        "api_1000_default_newest",
        "/api/resources?limit=25&sort=newest",
      ),
      await runApiScenario(
        app,
        cookie,
        "api_1000_page_2_newest",
        `/api/resources?limit=25&sort=newest&cursor=${encodeURIComponent(apiPage1.nextCursor)}`,
      ),
      await runApiScenario(
        app,
        cookie,
        "api_1000_sort_title_asc",
        "/api/resources?limit=25&sort=title-asc",
      ),
      await runApiScenario(
        app,
        cookie,
        "api_1000_broad_plus_filters",
        "/api/resources?limit=25&sort=updated&status=active&isFavourite=true&q=PostgreSQL",
      ),
      await runApiScenario(
        app,
        cookie,
        "api_1000_20_term_search",
        `/api/resources?limit=25&q=${encodeURIComponent(qTwentyTerms.normalized)}`,
      ),
      await runApiScenario(
        app,
        cookie,
        "api_1000_concurrent_4_broad_search",
        "/api/resources?limit=25&q=PostgreSQL",
        20,
        4,
      ),
    ];

    const explains = {};
    await withUserTransaction(pool, quotaUserId, async (tx) => {
      explains.titleAsc = (
        await tx.query(
          `EXPLAIN (ANALYZE, BUFFERS)
           SELECT id, user_title FROM app.resources
           WHERE user_id = $1
           ORDER BY lower(COALESCE(NULLIF(btrim(user_title), ''), normalised_url)) COLLATE "C" ASC, id ASC
           LIMIT 26`,
          [quotaUserId],
        )
      ).rows.map((r) => r["QUERY PLAN"]);

      explains.updatedSort = (
        await tx.query(
          `EXPLAIN (ANALYZE, BUFFERS)
           SELECT id FROM app.resources
           WHERE user_id = $1
           ORDER BY updated_at DESC, id DESC
           LIMIT 26`,
          [quotaUserId],
        )
      ).rows.map((r) => r["QUERY PLAN"]);

      explains.lateralPrivateNote = (
        await tx.query(
          `EXPLAIN (ANALYZE, BUFFERS)
           SELECT resources.id FROM app.resources
           CROSS JOIN LATERAL (
             SELECT (
               setweight(to_tsvector('simple', COALESCE(resources.user_title, '')), 'A') ||
               setweight(to_tsvector('simple', COALESCE(resources.user_description, '')), 'B') ||
               setweight(to_tsvector('simple', resources.original_url || ' ' || resources.normalised_url), 'C') ||
               setweight(to_tsvector('simple', COALESCE((
                 SELECT string_agg(t.name, ' ' ORDER BY t.id)
                 FROM app.resource_tags rt
                 JOIN app.tags t ON t.user_id = rt.user_id AND t.id = rt.tag_id
                 WHERE rt.user_id = resources.user_id AND rt.resource_id = resources.id
               ), '')), 'B') ||
               setweight(to_tsvector('simple', COALESCE((
                 SELECT n.body FROM app.personal_notes n
                 WHERE n.user_id = resources.user_id AND n.resource_id = resources.id
               ), '')), 'C')
             ) AS doc
           ) AS search_doc
           WHERE resources.user_id = $1
             AND search_doc.doc @@ plainto_tsquery('simple', 'RarePrivateNoteNeedle')
           ORDER BY resources.created_at DESC, resources.id DESC
           LIMIT 26`,
          [quotaUserId],
        )
      ).rows.map((r) => r["QUERY PLAN"]);
    });

    const sizes = (
      await migPool.query(`
        SELECT indexname, pg_size_pretty(pg_relation_size(('app.' || quote_ident(indexname))::regclass)) AS size
        FROM pg_indexes
        WHERE schemaname = 'app' AND tablename = 'resources'
        ORDER BY indexname
      `)
    ).rows;

    const dbSize = (
      await migPool.query(`SELECT pg_size_pretty(pg_database_size(current_database())) AS size`)
    ).rows[0]?.size;

    console.log(
      JSON.stringify(
        {
          env: {
            node: process.version,
            platform: process.platform,
            cpus: os.cpus().length,
            benchmarkProcessRssMB: Number((process.memoryUsage().rss / 1024 / 1024).toFixed(1)),
            note: "API runs in-process via Fastify app.inject against verified test PG; RSS reflects combined benchmark+API process, not standalone production API memory.",
          },
          dataset: {
            totalUsers: 3,
            small: 50,
            medium: 250,
            quotaRich: 1000,
            dbSize,
            descriptionCapChars: 900,
            noteCapChars: 1200,
            tagsPerRichEvenRow: 4,
          },
          resourceIndexes: sizes,
          repoScenarios,
          apiScenarios,
          explains,
        },
        null,
        2,
      ),
    );
  } finally {
    await dbGuard.cleanup({
      closeResources: async () => {
        if (app) await app.close();
        if (migPool) await closeDatabasePool(migPool);
      },
      destructiveCleanup: async () => {
        if (pool) {
          dbGuard.assertVerified();
          await pool.query("DELETE FROM app.users WHERE email LIKE 'bench-%@example.invalid'");
        }
      },
    });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
