/**
 * Stage 16-R — Reproducible retrieval quality, hostname safety & latency evaluation harness.
 * Evaluates existing PostgreSQL Stage 07 lexical FTS (`simple` config) and
 * Stage 16 deterministic related-resource scoring on synthetic 100- and
 * 1,000-resource multi-user libraries inside isolated local PostgreSQL.
 *
 * Safety:
 * - Uses the shared `createVerifiedTestDbGuard()` fail-closed verification & teardown guard.
 * - Verifies both runtime and migration identities with `requireRestricted: true` BEFORE
 *   running migrations, fixture inserts, or cleanup SQL.
 * - Scopes cleanup strictly to exact synthetic users created by the current run.
 * - Programmatically enforces acceptance thresholds and exits non-zero on failure.
 */
import { randomUUID } from "node:crypto";
import {
  assertSameTestDatabaseTarget,
  closeDatabasePool,
  createDatabasePool,
  listRelatedResources,
  listResources,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  parseEffectiveConnectionTarget,
  runMigrationsUp,
  verifyConnectedDatabaseIdentity,
  withUserTransaction,
} from "@saved-resources/database";
import { normalizeSearchQuery } from "@saved-resources/shared";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import { createVerifiedTestDbGuard } from "../tests/support/verified-test-db.ts";

const THRESHOLDS = {
  maxForeignLeaks: 0,
  minExactRecall5: 0.9,
  minExactMrr: 0.9,
  minRelatedRecall5: 0.8,
  maxIpv6FalsePositives: 0,
};

function dcgAtK(relevances, k) {
  let sum = 0;
  for (let i = 0; i < Math.min(relevances.length, k); i++) {
    const rel = relevances[i] ?? 0;
    sum += (2 ** rel - 1) / Math.log2(i + 2);
  }
  return sum;
}

function evaluateRanking(returnedIds, relevantMap, k) {
  const topK = returnedIds.slice(0, k);
  const rels = topK.map((id) => relevantMap.get(id) ?? 0);
  const totalRelevant = relevantMap.size;
  const hitCount = rels.filter((r) => r > 0).length;
  const recall = totalRelevant > 0 ? hitCount / totalRelevant : 1;

  let rr = 0;
  for (let i = 0; i < returnedIds.length; i++) {
    if ((relevantMap.get(returnedIds[i]) ?? 0) > 0) {
      rr = 1 / (i + 1);
      break;
    }
  }

  const idealRels = Array.from(relevantMap.values()).sort((a, b) => b - a);
  const idealDcg = dcgAtK(idealRels, k);
  const ndcg = idealDcg > 0 ? dcgAtK(rels, k) / idealDcg : 1;
  return { recall, rr, ndcg };
}

async function runScenario(appPool, migrationPool, dbGuard, size) {
  const prefix = `eval16r-${size}-${randomUUID().slice(0, 6)}`;
  const userId = `${prefix}-u1`;
  const otherUserId = `${prefix}-u2`;
  const createdUserIds = [];

  try {
    dbGuard.assertVerified();
    await migrationPool.query(
      `INSERT INTO app.users (id, name, email, email_verified) VALUES ($1, $2, $3, true), ($4, $5, $6, true)`,
      [
        userId,
        "Eval User 1",
        `${prefix}-u1@example.invalid`,
        otherUserId,
        "Eval User 2",
        `${prefix}-u2@example.invalid`,
      ],
    );
    createdUserIds.push(userId, otherUserId);

    const seedCat = async (name) =>
      withUserTransaction(appPool, userId, async (tx) => {
        const r = await tx.query(
          `INSERT INTO app.categories (user_id, name, normalised_name) VALUES ($1, $2, lower($2)) RETURNING id`,
          [userId, name],
        );
        return r.rows[0].id;
      });
    const seedTag = async (name) =>
      withUserTransaction(appPool, userId, async (tx) => {
        const r = await tx.query(
          `INSERT INTO app.tags (user_id, name, normalised_name) VALUES ($1, $2, lower($2)) RETURNING id`,
          [userId, name],
        );
        return r.rows[0].id;
      });

    const catDb = await seedCat("Databases");
    const catWeb = await seedCat("Frontend");
    const tagPg = await seedTag("postgresql");
    const tagPerf = await seedTag("performance");
    const tagA11y = await seedTag("accessibility");
    const tagReact = await seedTag("react");

    const targets = [
      {
        key: "pg-index",
        title: "PostgreSQL Indexing Guide",
        desc: "B-tree and GIN index tuning for fast queries",
        url: `https://db.example/${prefix}/indexing`,
        cat: catDb,
        tags: [tagPg, tagPerf],
      },
      {
        key: "pg-explain",
        title: "Understanding EXPLAIN ANALYZE",
        desc: "Reading PostgreSQL query execution plans and buffer hits",
        url: `https://db.example/${prefix}/explain`,
        cat: catDb,
        tags: [tagPg, tagPerf],
      },
      {
        key: "sql-tuning",
        title: "Database Speed Optimization Checklist",
        desc: "Improve SQL latency with vacuuming and connection pooling",
        url: `https://db.example/${prefix}/tuning`,
        cat: catDb,
        tags: [tagPerf],
      },
      {
        key: "wcag-guide",
        title: "WCAG 2.2 Contrast and Focus Guide",
        desc: "Keyboard navigation and screen reader accessibility for React apps",
        url: `https://ui.example/${prefix}/wcag`,
        cat: catWeb,
        tags: [tagA11y, tagReact],
      },
      {
        key: "aria-patterns",
        title: "Accessible Dialog and Accordion Patterns",
        desc: "ARIA focus trapping and semantic landmarks",
        url: `https://ui.example/${prefix}/aria`,
        cat: catWeb,
        tags: [tagA11y],
      },
      {
        key: "keyword-only",
        title: "PostgreSQL Maintenance Calendar",
        desc: "Quarterly routine checks without shared tags or category",
        url: `https://ops.example/${prefix}/calendar`,
        cat: null,
        tags: [],
      },
      {
        key: "ipv6-a",
        title: "Alpha Telemetry Summary",
        desc: "Primary sensor observations",
        url: `https://[2001:db8::1]:8080/${prefix}/a`,
        cat: null,
        tags: [],
      },
      {
        key: "ipv6-b",
        title: "Beta Inventory Ledger",
        desc: "Warehouse catalog snapshot",
        url: `https://[2001:db8::2]:8080/${prefix}/b`,
        cat: null,
        tags: [],
      },
    ];

    const idByKey = new Map();
    await withUserTransaction(appPool, userId, async (tx) => {
      for (const t of targets) {
        const id = randomUUID();
        await tx.query(
          `INSERT INTO app.resources (id, user_id, original_url, normalised_url, user_title, user_description, category_id)
           VALUES ($1, $2, $3, $3, $4, $5, $6)`,
          [id, userId, t.url, t.title, t.desc, t.cat],
        );
        for (const tagId of t.tags) {
          await tx.query(
            `INSERT INTO app.resource_tags (user_id, resource_id, tag_id) VALUES ($1, $2, $3)`,
            [userId, id, tagId],
          );
        }
        idByKey.set(t.key, id);
      }
    });

    const foreignId = await withUserTransaction(appPool, otherUserId, async (tx) => {
      const id = randomUUID();
      await tx.query(
        `INSERT INTO app.resources (id, user_id, original_url, normalised_url, user_title, user_description)
         VALUES ($1, $2, $3, $3, $4, $5)`,
        [
          id,
          otherUserId,
          `https://foreign.example/${prefix}/pg`,
          "PostgreSQL Indexing Guide Foreign Account",
          "Should never appear in user 1 search results",
        ],
      );
      return id;
    });

    const fillerCount = Math.max(0, size - targets.length);
    await withUserTransaction(appPool, userId, async (tx) => {
      for (let i = 0; i < fillerCount; i++) {
        await tx.query(
          `INSERT INTO app.resources (id, user_id, original_url, normalised_url, user_title, user_description)
           VALUES ($1, $2, $3, $3, $4, $5)`,
          [
            randomUUID(),
            userId,
            `https://filler.example/${prefix}/item-${i}`,
            `General Engineering Note ${i}`,
            `Routine software article number ${i} covering architecture and documentation.`,
          ],
        );
      }
    });

    const queries = [
      {
        kind: "exact",
        q: "postgresql indexing",
        relevant: new Map([[idByKey.get("pg-index"), 2]]),
      },
      {
        kind: "keyword",
        q: "postgresql",
        relevant: new Map([
          [idByKey.get("pg-index"), 2],
          [idByKey.get("pg-explain"), 2],
          [idByKey.get("keyword-only"), 1],
        ]),
      },
      {
        kind: "synonym",
        q: "make database faster",
        relevant: new Map([
          [idByKey.get("pg-index"), 1],
          [idByKey.get("sql-tuning"), 2],
        ]),
      },
      {
        kind: "conceptual",
        q: "screen reader keyboard focus",
        relevant: new Map([
          [idByKey.get("wcag-guide"), 2],
          [idByKey.get("aria-patterns"), 1],
        ]),
      },
      { kind: "exact", q: "wcag contrast", relevant: new Map([[idByKey.get("wcag-guide"), 2]]) },
    ];

    const lexicalMetrics = [];
    const latencies = [];
    let leakedForeign = 0;

    for (const testCase of queries) {
      const normalized = normalizeSearchQuery(testCase.q);
      const t0 = performance.now();
      const res = await listResources(appPool, userId, {
        searchTerms: normalized.terms,
        hasSearchableLexemes: normalized.hasSearchableLexemes,
        limit: 10,
      });
      const elapsed = performance.now() - t0;
      latencies.push(elapsed);
      if (!res.ok) throw new Error(`Search failed for ${testCase.q}`);
      const ids = res.items.map((it) => it.id);
      if (ids.includes(foreignId)) leakedForeign++;
      lexicalMetrics.push({
        kind: testCase.kind,
        q: testCase.q,
        elapsedMs: Number(elapsed.toFixed(2)),
        r5: evaluateRanking(ids, testCase.relevant, 5),
        r10: evaluateRanking(ids, testCase.relevant, 10),
      });
    }

    const relStart = performance.now();
    const related = await listRelatedResources(appPool, userId, idByKey.get("pg-index"), 5);
    const relatedMs = Number((performance.now() - relStart).toFixed(2));
    const relatedIds = related?.items.map((i) => i.id) ?? [];
    if (relatedIds.includes(foreignId)) leakedForeign++;
    const relatedEval = evaluateRanking(
      relatedIds,
      new Map([
        [idByKey.get("pg-explain"), 2],
        [idByKey.get("sql-tuning"), 1],
      ]),
      5,
    );
    const keywordOnlyMatched = relatedIds.includes(idByKey.get("keyword-only"));

    // False-positive hostname check across distinct IPv6 hosts sharing 2001:db8:: prefix
    const ipv6Check = await listRelatedResources(appPool, userId, idByKey.get("ipv6-a"), 5);
    const ipv6FalsePositives = ipv6Check?.items.some((i) => i.id === idByKey.get("ipv6-b")) ? 1 : 0;

    const avg = (arr) => arr.reduce((a, b) => a + b, 0) / (arr.length || 1);
    const exactQueries = lexicalMetrics.filter((m) => m.kind === "exact");

    return {
      size,
      leakedForeign,
      ipv6FalsePositives,
      keywordOnlyMatched,
      avgSearchMs: Number(avg(latencies).toFixed(2)),
      maxSearchMs: Number(Math.max(...latencies).toFixed(2)),
      exactRecall5: Number(avg(exactQueries.map((m) => m.r5.recall)).toFixed(3)),
      exactMrr: Number(avg(exactQueries.map((m) => m.r10.rr)).toFixed(3)),
      recall5: Number(avg(lexicalMetrics.map((m) => m.r5.recall)).toFixed(3)),
      recall10: Number(avg(lexicalMetrics.map((m) => m.r10.recall)).toFixed(3)),
      mrr: Number(avg(lexicalMetrics.map((m) => m.r10.rr)).toFixed(3)),
      ndcg10: Number(avg(lexicalMetrics.map((m) => m.r10.ndcg)).toFixed(3)),
      relatedMs,
      relatedRecall5: Number(relatedEval.recall.toFixed(3)),
      relatedMrr: Number(relatedEval.rr.toFixed(3)),
      perQuery: lexicalMetrics.map((m) => ({
        kind: m.kind,
        q: m.q,
        ms: m.elapsedMs,
        r5: Number(m.r5.recall.toFixed(3)),
        mrr: Number(m.r10.rr.toFixed(3)),
      })),
    };
  } finally {
    if (dbGuard.isVerified() && createdUserIds.length > 0) {
      await migrationPool
        .query(`DELETE FROM app.users WHERE id = ANY($1::text[])`, [createdUserIds])
        .catch(() => {});
    }
  }
}

async function main() {
  loadScopedEnvFile(".env.test");
  const devEnvCheck = {
    ...readScopedEnvFile(".env"),
    ...readScopedEnvFile(".env.migrate"),
    ...process.env,
  };
  const testConfig = loadTestDatabaseConfig(process.env, devEnvCheck);
  const migrationUrl = loadTestMigrationDatabaseUrl(process.env, devEnvCheck);
  assertSameTestDatabaseTarget(testConfig.connectionString, migrationUrl);

  const expectedRuntime = parseEffectiveConnectionTarget(testConfig.connectionString);
  const expectedMigration = parseEffectiveConnectionTarget(migrationUrl);

  const dbGuard = createVerifiedTestDbGuard();
  let appPool;
  let migrationPool;

  try {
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
    migrationPool = acquired.migrationPool;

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

    const s100 = await runScenario(appPool, migrationPool, dbGuard, 100);
    const s1000 = await runScenario(appPool, migrationPool, dbGuard, 1000);

    const failures = [];
    for (const s of [s100, s1000]) {
      if (s.leakedForeign > THRESHOLDS.maxForeignLeaks) {
        failures.push(`size=${s.size}: leakedForeign=${s.leakedForeign} > 0`);
      }
      if (s.ipv6FalsePositives > THRESHOLDS.maxIpv6FalsePositives) {
        failures.push(`size=${s.size}: ipv6FalsePositives=${s.ipv6FalsePositives} > 0`);
      }
      if (s.exactRecall5 < THRESHOLDS.minExactRecall5) {
        failures.push(
          `size=${s.size}: exactRecall5=${s.exactRecall5} < ${THRESHOLDS.minExactRecall5}`,
        );
      }
      if (s.exactMrr < THRESHOLDS.minExactMrr) {
        failures.push(`size=${s.size}: exactMrr=${s.exactMrr} < ${THRESHOLDS.minExactMrr}`);
      }
      if (s.relatedRecall5 < THRESHOLDS.minRelatedRecall5) {
        failures.push(
          `size=${s.size}: relatedRecall5=${s.relatedRecall5} < ${THRESHOLDS.minRelatedRecall5}`,
        );
      }
    }

    console.log(
      JSON.stringify(
        {
          note: "Synthetic benchmark only — not general-world recommendation accuracy. Process RSS not measured here.",
          thresholds: THRESHOLDS,
          passed: failures.length === 0,
          failures,
          s100,
          s1000,
        },
        null,
        2,
      ),
    );

    if (failures.length > 0) {
      process.exitCode = 1;
    }
  } finally {
    await dbGuard.cleanup();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
