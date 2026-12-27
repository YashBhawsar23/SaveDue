import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import {
  assertSameTestDatabaseTarget,
  closeDatabasePool,
  createDatabasePool,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  loadTestWorkerDatabaseConfig,
} from "@saved-resources/database";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import {
  assertHttpStatus,
  assertIsolatedTestTarget,
  buildSanitizedChildEnv,
  getFreePort,
  loadDisallowedDevEnv,
  runInterleavedAb,
  runWithCleanup,
  startBoundedWorkerProcess,
  stopChild,
  waitForHttp,
  withVerifiedClient,
} from "./stage18-verify-utils.mjs";

const REPO_ROOT = process.cwd();
const DEFAULT_OUT_FILE = path.join(
  REPO_ROOT,
  "docs/stages/stage-18/benchmarks/stage18-r2-benchmark.json",
);

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? Number(s[m].toFixed(3)) : Number(((s[m - 1] + s[m]) / 2).toFixed(3));
}

function p95(values) {
  const s = [...values].sort((a, b) => a - b);
  return Number(s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)].toFixed(3));
}

async function getProcessRssMb(pid) {
  if (!pid) return null;
  if (process.platform === "win32") {
    return new Promise((resolve) => {
      const ps = spawn(
        "powershell",
        [
          "-NoProfile",
          "-Command",
          `(Get-Process -Id ${pid} -ErrorAction SilentlyContinue).WorkingSet64`,
        ],
        { stdio: ["ignore", "pipe", "ignore"] },
      );
      let out = "";
      const killTimer = setTimeout(() => {
        try {
          ps.kill();
        } catch {
          // Already exited.
        }
        resolve(null);
      }, 2_000);
      killTimer.unref?.();
      ps.stdout.on("data", (d) => (out += d.toString()));
      ps.once("error", () => {
        clearTimeout(killTimer);
        resolve(null);
      });
      ps.once("close", () => {
        clearTimeout(killTimer);
        const bytes = Number(out.trim());
        resolve(
          Number.isFinite(bytes) && bytes > 0 ? Number((bytes / (1024 * 1024)).toFixed(2)) : null,
        );
      });
    });
  }
  try {
    const status = fs.readFileSync(`/proc/${pid}/status`, "utf8");
    const m = /^VmRSS:\s+(\d+)\s+kB/m.exec(status);
    return m ? Number((Number(m[1]) / 1024).toFixed(2)) : null;
  } catch {
    return null;
  }
}

const MAX_PREFLIGHT_USERS = 100;

/**
 * Fails closed if the isolated test database contains ANY queued/running jobs,
 * due scheduled reminders, or pending auto-enrichments that a worker `--mode=batch`
 * run could discover or process — even when `app.background_jobs` itself is empty.
 *
 * Uses existing restricted roles without weakening RLS or deleting unrelated fixtures.
 */
export async function assertNoWorkerDiscoverableWork(
  migPool,
  migIdentity,
  workerPool,
  workerIdentity,
) {
  const pendingFromWorker = await withVerifiedClient(workerPool, workerIdentity, async (client) => {
    await client.query("BEGIN READ ONLY");
    try {
      const pendingRes = await client.query("SELECT * FROM app.list_pending_auto_enrichments(1)");
      const jobRes = await client.query(
        "SELECT count(*)::int AS cnt FROM app.background_jobs WHERE status IN ('queued', 'running')",
      );
      await client.query("COMMIT");
      return {
        pendingAutoEnrichmentSample: pendingRes.rows.length,
        workerVisibleActiveJobs: Number(jobRes.rows[0]?.cnt ?? 0),
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    }
  });

  if (pendingFromWorker.workerVisibleActiveJobs > 0) {
    throw new Error(
      `Refusing worker benchmark: ${pendingFromWorker.workerVisibleActiveJobs} queued/running job(s) already exist in app.background_jobs.`,
    );
  }
  if (pendingFromWorker.pendingAutoEnrichmentSample > 0) {
    throw new Error(
      "Refusing worker benchmark: pending auto-enrichment item(s) exist that the worker could discover and reconcile.",
    );
  }

  return withVerifiedClient(migPool, migIdentity, async (client) => {
    await client.query("BEGIN READ ONLY");
    try {
      const usersRes = await client.query("SELECT id FROM app.users ORDER BY id LIMIT $1", [
        MAX_PREFLIGHT_USERS + 1,
      ]);
      if (usersRes.rows.length > MAX_PREFLIGHT_USERS) {
        throw new Error(
          `Refusing worker benchmark: test database has more than ${MAX_PREFLIGHT_USERS} users; cannot confirm clean discovery isolation.`,
        );
      }

      let dueReminders = 0;
      let pendingAutoEnrichments = 0;
      let queuedOrRunningJobs = 0;

      for (const row of usersRes.rows) {
        const uid = row.id;
        await client.query("SELECT set_config('app.current_user_id', $1, true)", [uid]);

        const remRes = await client.query(
          "SELECT count(*)::int AS cnt FROM app.reminders WHERE user_id = $1 AND status = 'scheduled' AND due_at <= now()",
          [uid],
        );
        dueReminders += Number(remRes.rows[0]?.cnt ?? 0);

        const extRes = await client.query(
          "SELECT count(*)::int AS cnt FROM app.resource_extractions WHERE user_id = $1 AND auto_enrichment_pending = true",
          [uid],
        );
        pendingAutoEnrichments += Number(extRes.rows[0]?.cnt ?? 0);

        const jobRes = await client.query(
          "SELECT count(*)::int AS cnt FROM app.background_jobs WHERE user_id = $1 AND status IN ('queued', 'running')",
          [uid],
        );
        queuedOrRunningJobs += Number(jobRes.rows[0]?.cnt ?? 0);
      }

      await client.query("COMMIT");

      if (queuedOrRunningJobs > 0 || dueReminders > 0 || pendingAutoEnrichments > 0) {
        throw new Error(
          `Refusing worker benchmark: database is not discovery-clean (queuedOrRunningJobs=${queuedOrRunningJobs}, dueReminders=${dueReminders}, pendingAutoEnrichments=${pendingAutoEnrichments}).`,
        );
      }

      return {
        inspectedUsers: usersRes.rows.length,
        queuedOrRunningJobs,
        dueReminders,
        pendingAutoEnrichments,
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    }
  });
}

export function loadValidatedBenchmarkConfig(repoRoot = REPO_ROOT, currentEnv = process.env) {
  if (currentEnv.NODE_ENV === "production") {
    throw new Error("Refusing to run benchmark-stage18 when NODE_ENV=production.");
  }
  const testFileEnv = readScopedEnvFile(".env.test", { rootDir: repoRoot });
  const testEnv = { ...testFileEnv, ...currentEnv };
  const disallowedEnv = loadDisallowedDevEnv(repoRoot, currentEnv);

  const appConfig = loadTestDatabaseConfig(testEnv, disallowedEnv);
  const migUrl = loadTestMigrationDatabaseUrl(testEnv, disallowedEnv);
  const workerConfig = loadTestWorkerDatabaseConfig(testEnv, disallowedEnv);
  assertSameTestDatabaseTarget(appConfig.connectionString, migUrl);

  const appTarget = assertIsolatedTestTarget(
    appConfig.connectionString,
    testEnv,
    "DATABASE_TEST_URL",
  );
  const migTarget = assertIsolatedTestTarget(migUrl, testEnv, "DATABASE_TEST_MIGRATION_URL");
  const workerTarget = assertIsolatedTestTarget(
    workerConfig.connectionString,
    testEnv,
    "DATABASE_TEST_WORKER_URL",
  );

  return { appConfig, migUrl, workerConfig, appTarget, migTarget, workerTarget };
}

function buildHostnameSql(columnExpr) {
  const authority = `split_part(split_part(split_part(regexp_replace(${columnExpr}, '^https?://', '', 'i'), '/', 1), '?', 1), '#', 1)`;
  const hostNoUser = `CASE WHEN position('@' IN ${authority}) > 0 THEN split_part(${authority}, '@', 2) ELSE ${authority} END`;
  return `CASE
    WHEN left(${hostNoUser}, 1) = '[' THEN lower(split_part(${hostNoUser}, ']', 1) || ']')
    WHEN split_part(${hostNoUser}, ':', 1) ~ '^\\d{1,3}(\\.\\d{1,3}){3}$' THEN split_part(${hostNoUser}, ':', 1)
    ELSE lower(regexp_replace(split_part(${hostNoUser}, ':', 1), '^www\\.', ''))
  END`;
}

async function runSingleExplain(client, sql, params) {
  const explainRes = await client.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`, params);
  const root = explainRes.rows[0]["QUERY PLAN"][0];
  const idsRes = await client.query(sql, params);
  return {
    execMs: root["Execution Time"],
    sharedHitBlocks: root.Plan["Shared Hit Blocks"] ?? 0,
    sharedReadBlocks: root.Plan["Shared Read Blocks"] ?? 0,
    hasSeqScan: JSON.stringify(root.Plan).includes('"Node Type":"Seq Scan"'),
    returnedIds: idsRes.rows.map((r) => r.id),
  };
}

async function seedSyntheticUser(migPool, migIdentity, userId, scale) {
  const email = `${userId}@example.invalid`;
  return withVerifiedClient(migPool, migIdentity, async (client) => {
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.current_user_id', $1, true)", [userId]);
      await client.query(
        `INSERT INTO app.users (id, name, email, email_verified, created_at, updated_at)
         VALUES ($1, 'Stage18 Bench User', $2, true, now(), now())`,
        [userId, email],
      );
      await client.query(
        `INSERT INTO app.categories (id, user_id, name, normalised_name)
         SELECT gen_random_uuid(), $1, 'Cat ' || g, 'cat ' || g FROM generate_series(1, 5) g`,
        [userId],
      );
      await client.query(
        `INSERT INTO app.tags (id, user_id, name, normalised_name)
         SELECT gen_random_uuid(), $1, 'tag' || g, 'tag' || g FROM generate_series(1, 10) g`,
        [userId],
      );
      const insRes = await client.query(
        `INSERT INTO app.resources (id, user_id, category_id, original_url, normalised_url, user_title, user_description, status, archived_at, progress_status, reviewed_at, completed_at, is_favourite, created_at, updated_at)
         SELECT
           gen_random_uuid(),
           $1,
           (SELECT id FROM app.categories WHERE user_id = $1 ORDER BY normalised_name OFFSET (g % 5) LIMIT 1),
           'https://bench' || (g % 25) || '.example.com/article-' || g,
           'https://bench' || (g % 25) || '.example.com/article-' || g,
           CASE WHEN g % 3 = 0 THEN 'PostgreSQL indexing guide ' || g WHEN g % 3 = 1 THEN 'React performance patterns ' || g ELSE 'TypeScript reliability notes ' || g END,
           'Synthetic benchmark resource description number ' || g || ' covering database query plans, accessibility, and caching.',
           CASE WHEN g % 10 = 0 THEN 'archived' ELSE 'active' END,
           CASE WHEN g % 10 = 0 THEN now() - (g || ' seconds')::interval ELSE NULL END,
           CASE WHEN g % 3 = 0 THEN 'unreviewed' WHEN g % 3 = 1 THEN 'reviewed' ELSE 'completed' END,
           CASE WHEN g % 3 = 1 THEN now() - (g || ' seconds')::interval ELSE NULL END,
           CASE WHEN g % 3 = 2 THEN now() - (g || ' seconds')::interval ELSE NULL END,
           (g % 7 = 0),
           now() - (g || ' seconds')::interval,
           now() - (g || ' seconds')::interval
         FROM generate_series(1, $2) g
         RETURNING id, category_id, normalised_url`,
        [userId, scale],
      );
      await client.query(
        `INSERT INTO app.resource_extractions (resource_id, user_id, extraction_status, auto_enrichment_pending, extracted_title, word_count, extracted_at, updated_at)
         SELECT r.id, r.user_id,
                CASE WHEN row_number() OVER () % 4 = 0 THEN 'extracted' WHEN row_number() OVER () % 4 = 1 THEN 'limited' ELSE 'not_requested' END,
                (row_number() OVER () % 20 = 0),
                r.user_title,
                150,
                CASE WHEN row_number() OVER () % 4 = 0 THEN r.created_at ELSE NULL END,
                r.updated_at
         FROM app.resources r
         WHERE r.user_id = $1`,
        [userId],
      );
      await client.query(
        `WITH t AS (SELECT id, row_number() OVER (ORDER BY normalised_name) rn FROM app.tags WHERE user_id = $1),
              r AS (SELECT id, row_number() OVER (ORDER BY created_at DESC) rn FROM app.resources WHERE user_id = $1)
         INSERT INTO app.resource_tags (user_id, resource_id, tag_id)
         SELECT $1, r.id, t.id FROM r JOIN t ON t.rn = ((r.rn % 10) + 1)
         UNION ALL
         SELECT $1, r.id, t.id FROM r JOIN t ON t.rn = (((r.rn + 3) % 10) + 1)`,
        [userId],
      );
      await client.query("COMMIT");
      await client.query("ANALYZE app.resources, app.resource_extractions, app.resource_tags");
      return {
        sampleResourceId: insRes.rows[0].id,
        sampleCategoryId: insRes.rows[0].category_id,
        sampleHostname: new URL(insRes.rows[0].normalised_url).hostname.toLowerCase(),
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    }
  });
}

async function cleanupUsers(migPool, migIdentity, userIds) {
  if (userIds.length === 0) return;
  await withVerifiedClient(migPool, migIdentity, async (client) => {
    try {
      await client.query("BEGIN");
      for (const uid of userIds) {
        await client.query("SELECT set_config('app.current_user_id', $1, true)", [uid]);
        await client.query("DELETE FROM app.users WHERE id = $1", [uid]);
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    }
  });
}

/**
 * Runs the COMPLETE production `related-resources-repo.ts` SQL query against the
 * pre-Stage-18 correlated baseline using strict alternating A/B execution
 * (`A1, B1, A2, B2, ...`) and asserts exact ranking parity.
 */
async function runProductionRelatedAbExplain(appPool, appIdentity, migPool, migIdentity, scale) {
  const userId = `bench-s18r2-rel-${scale}-${crypto.randomUUID().slice(0, 8)}`;
  const createdIds = [];

  return runWithCleanup(async () => {
    createdIds.push(userId);
    const { sampleResourceId, sampleCategoryId, sampleHostname } = await seedSyntheticUser(
      migPool,
      migIdentity,
      userId,
      scale,
    );
    const tsQueryText = "postgresql | indexing | guide";
    const candHostSql = buildHostnameSql("r.normalised_url");

    const sqlBaselineCorrelated = `
        WITH src_tags AS (
          SELECT tag_id FROM app.resource_tags WHERE user_id = $1 AND resource_id = $2
        ),
        scored AS (
          SELECT
            r.id, r.original_url, r.normalised_url, r.user_title, r.category_id,
            r.is_favourite, r.status, r.progress_status, r.updated_at,
            COALESCE((
              SELECT count(*)::int FROM app.resource_tags rt
              INNER JOIN src_tags st ON st.tag_id = rt.tag_id
              WHERE rt.user_id = $1 AND rt.resource_id = r.id
            ), 0) AS shared_tag_count,
            COALESCE((
              SELECT array_agg(rt2.tag_id ORDER BY rt2.tag_id)
              FROM app.resource_tags rt2
              WHERE rt2.user_id = $1 AND rt2.resource_id = r.id
            ), ARRAY[]::uuid[]) AS tag_ids,
            ($4::uuid IS NOT NULL AND r.category_id = $4::uuid) AS same_category,
            ($3::text <> '' AND (${candHostSql}) = $3::text) AS same_domain,
            CASE
              WHEN $5::text <> '' THEN LEAST(4.0, round((ts_rank_cd(to_tsvector('simple', concat_ws(' ', COALESCE(r.user_title, ''), COALESCE(r.user_description, ''), COALESCE(e.extracted_title, ''))), to_tsquery('simple', $5::text)) * 2.0)::numeric, 2))::double precision
              ELSE 0.0
            END AS keyword_score
          FROM app.resources r
          LEFT JOIN app.resource_extractions e ON e.user_id = r.user_id AND e.resource_id = r.id
          WHERE r.user_id = $1 AND r.id <> $2 AND r.status = 'active'
        ),
        ranked AS (
          SELECT *, ((shared_tag_count * 4.0) + (CASE WHEN same_category THEN 3.0 ELSE 0.0 END) + (CASE WHEN same_domain THEN 2.0 ELSE 0.0 END) + keyword_score)::double precision AS total_score
          FROM scored
        )
        SELECT id, original_url, normalised_url, user_title, category_id, tag_ids, is_favourite, status, progress_status, updated_at, shared_tag_count, same_category, same_domain, keyword_score, total_score
        FROM ranked
        WHERE total_score > 0
        ORDER BY total_score DESC, updated_at DESC, id DESC
        LIMIT $6`;

    const sqlStage18Production = `
        WITH src_tags AS (
          SELECT tag_id FROM app.resource_tags WHERE user_id = $1 AND resource_id = $2
        ),
        shared_tag_counts AS (
          SELECT rt.resource_id, count(*)::int AS shared_tag_count
          FROM app.resource_tags rt
          INNER JOIN src_tags st ON st.tag_id = rt.tag_id
          WHERE rt.user_id = $1 AND rt.resource_id <> $2
          GROUP BY rt.resource_id
        ),
        scored AS (
          SELECT
            r.id, r.original_url, r.normalised_url, r.user_title, r.category_id,
            r.is_favourite, r.status, r.progress_status, r.updated_at,
            COALESCE(stc.shared_tag_count, 0) AS shared_tag_count,
            ($4::uuid IS NOT NULL AND r.category_id = $4::uuid) AS same_category,
            ($3::text <> '' AND (${candHostSql}) = $3::text) AS same_domain,
            CASE
              WHEN $5::text <> '' THEN LEAST(4.0, round((ts_rank_cd(to_tsvector('simple', concat_ws(' ', COALESCE(r.user_title, ''), COALESCE(r.user_description, ''), COALESCE(e.extracted_title, ''))), to_tsquery('simple', $5::text)) * 2.0)::numeric, 2))::double precision
              ELSE 0.0
            END AS keyword_score
          FROM app.resources r
          LEFT JOIN shared_tag_counts stc ON stc.resource_id = r.id
          LEFT JOIN app.resource_extractions e ON e.user_id = r.user_id AND e.resource_id = r.id
          WHERE r.user_id = $1 AND r.id <> $2 AND r.status = 'active'
        ),
        ranked AS (
          SELECT *, ((shared_tag_count * 4.0) + (CASE WHEN same_category THEN 3.0 ELSE 0.0 END) + (CASE WHEN same_domain THEN 2.0 ELSE 0.0 END) + keyword_score)::double precision AS total_score
          FROM scored
        ),
        top_n AS (
          SELECT id, original_url, normalised_url, user_title, category_id, is_favourite, status, progress_status, updated_at, shared_tag_count, same_category, same_domain, keyword_score, total_score
          FROM ranked
          WHERE total_score > 0
          ORDER BY total_score DESC, updated_at DESC, id DESC
          LIMIT $6
        )
        SELECT t.id, t.original_url, t.normalised_url, t.user_title, t.category_id,
          COALESCE((
            SELECT array_agg(rt2.tag_id ORDER BY rt2.tag_id)
            FROM app.resource_tags rt2
            WHERE rt2.user_id = $1 AND rt2.resource_id = t.id
          ), ARRAY[]::uuid[]) AS tag_ids,
          t.is_favourite, t.status, t.progress_status, t.updated_at, t.shared_tag_count, t.same_category, t.same_domain, t.keyword_score, t.total_score
        FROM top_n t
        ORDER BY t.total_score DESC, t.updated_at DESC, t.id DESC`;

    const params = [userId, sampleResourceId, sampleHostname, sampleCategoryId, tsQueryText, 5];

    return withVerifiedClient(appPool, appIdentity, async (client) => {
      try {
        await client.query("BEGIN READ ONLY");
        await client.query("SELECT set_config('app.current_user_id', $1, true)", [userId]);

        const ab = await runInterleavedAb(
          () => runSingleExplain(client, sqlBaselineCorrelated, params),
          () => runSingleExplain(client, sqlStage18Production, params),
          5,
        );
        await client.query("COMMIT");

        const baselineIds = ab.resultsA[ab.resultsA.length - 1].returnedIds;
        const stage18Ids = ab.resultsB[ab.resultsB.length - 1].returnedIds;
        const rankingParity = JSON.stringify(baselineIds) === JSON.stringify(stage18Ids);
        if (!rankingParity) {
          throw new Error(
            `Ranking parity mismatch at scale=${scale}: baseline=${JSON.stringify(baselineIds)} vs stage18=${JSON.stringify(stage18Ids)}`,
          );
        }

        const summarize = (label, arr) => ({
          label,
          medianMs: median(arr.map((x) => x.execMs)),
          p95Ms: p95(arr.map((x) => x.execMs)),
          sharedHitBlocks: arr[arr.length - 1].sharedHitBlocks,
          sharedReadBlocks: arr[arr.length - 1].sharedReadBlocks,
          hasSeqScan: arr[arr.length - 1].hasSeqScan,
        });

        return {
          scale,
          queryVariant: "production_related_resources_sql",
          interleavedOrder: ab.order.join(","),
          rankingParity,
          baselineCorrelated: summarize("related_baseline_correlated", ab.resultsA),
          stage18Production: summarize("related_stage18_production", ab.resultsB),
        };
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      }
    });
  }, [
    {
      name: `cleanup_rel_bench_${scale}`,
      fn: () => cleanupUsers(migPool, migIdentity, createdIds),
    },
  ]);
}

async function benchHttp(
  name,
  url,
  apiOrigin,
  { method = "GET", cookie, body, samples = 15, expectedStatus = 200 } = {},
) {
  const headers = {
    ...(cookie ? { cookie } : {}),
    origin: apiOrigin,
    ...(body ? { "content-type": "application/json" } : {}),
  };

  const warmupRes = await fetch(url, {
    method,
    headers,
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(10_000),
  });
  await warmupRes.text();
  assertHttpStatus(warmupRes.status, expectedStatus, `${name} warmup`);

  const times = [];
  const wallStart = performance.now();
  for (let i = 0; i < samples; i += 1) {
    const t0 = performance.now();
    const res = await fetch(url, {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(10_000),
    });
    await res.text();
    assertHttpStatus(res.status, expectedStatus, `${name} sample ${i + 1}`);
    times.push(performance.now() - t0);
  }
  const totalSec = (performance.now() - wallStart) / 1000;
  return {
    name,
    expectedStatus,
    status: expectedStatus,
    samples,
    medianMs: median(times),
    p95Ms: p95(times),
    throughputRps: totalSec > 0 ? Number((samples / totalSec).toFixed(2)) : null,
  };
}

async function run() {
  const outFile = process.argv[2] ?? DEFAULT_OUT_FILE;
  loadScopedEnvFile(".env.test");
  const cfg = loadValidatedBenchmarkConfig(REPO_ROOT, process.env);

  const migIdentity = {
    expectedDatabase: cfg.migTarget.database,
    expectedRole: cfg.migTarget.username,
    requireRestricted: true,
  };
  const appIdentity = {
    expectedDatabase: cfg.appTarget.database,
    expectedRole: cfg.appTarget.username,
    requireRestricted: true,
  };
  const workerIdentity = {
    expectedDatabase: cfg.workerTarget.database,
    expectedRole: cfg.workerTarget.username,
    requireRestricted: true,
  };

  const migPool = createDatabasePool(
    {
      connectionString: cfg.migUrl,
      poolMax: 2,
      connectTimeoutMs: 5000,
      queryTimeoutMs: 30000,
      idleTimeoutMs: 10000,
      readinessTimeoutMs: 2000,
    },
    { applicationName: "stage18r2-bench-mig" },
  );
  const appPool = createDatabasePool(
    { ...cfg.appConfig, poolMax: 2, queryTimeoutMs: 30000 },
    { applicationName: "stage18r2-bench-app" },
  );
  const workerPool = createDatabasePool(
    { ...cfg.workerConfig, poolMax: 1, queryTimeoutMs: 15000 },
    { applicationName: "stage18r2-bench-worker-check" },
  );

  let apiProc;
  let activeWorker = null;
  let outboxDir = null;
  let lagMonitor = null;
  const createdUserIds = [];

  await runWithCleanup(async () => {
    console.log(
      "[bench] Phase 1: Verifying isolated DB identities & empty worker discovery state...",
    );
    await withVerifiedClient(appPool, appIdentity, async () => {});
    const preflightIsolation = await assertNoWorkerDiscoverableWork(
      migPool,
      migIdentity,
      workerPool,
      workerIdentity,
    );

    const relatedAb = [];
    for (const scale of [100, 1000, 10000]) {
      console.log(
        `[bench] Phase 2: Interleaved production A/B EXPLAIN ANALYZE (scale=${scale})...`,
      );
      relatedAb.push(
        await runProductionRelatedAbExplain(appPool, appIdentity, migPool, migIdentity, scale),
      );
    }

    const apiPort = await getFreePort("127.0.0.1");
    const apiUrl = `http://127.0.0.1:${apiPort}`;
    const runToken = crypto.randomUUID().slice(0, 8);
    const authEmail = `s18r2-bench-${runToken}@example.invalid`;
    const authPass = "maple river lantern quiet cloud";

    outboxDir = path.join(REPO_ROOT, ".tmp", `s18r2-bench-outbox-${runToken}`);
    fs.mkdirSync(outboxDir, { recursive: true });

    const apiEnv = buildSanitizedChildEnv(process.env, {
      NODE_ENV: "test",
      API_HOST: "127.0.0.1",
      API_PORT: String(apiPort),
      APP_PUBLIC_ORIGIN: apiUrl,
      API_PUBLIC_ORIGIN: apiUrl,
      BETTER_AUTH_SECRET: crypto.randomBytes(32).toString("hex"),
      DATABASE_URL: cfg.appConfig.connectionString,
      OWNER_ADMIN_ENABLED: "false",
      BETA_ALLOWLIST_ENABLED: "false",
      EMAIL_TRANSPORT: "local-outbox",
      EMAIL_OUTBOX_DIR: outboxDir,
      AI_PROVIDER: "disabled",
      REMINDER_EMAIL_TRANSPORT: "disabled",
      LOG_LEVEL: "error",
    });

    lagMonitor = monitorEventLoopDelay({ resolution: 20 });
    lagMonitor.enable();

    console.log(`[bench] Phase 3: Starting isolated API on ${apiUrl}...`);
    const apiSpawnErrorRef = { error: null };
    apiProc = spawn("node", ["apps/api/dist/index.js"], {
      cwd: REPO_ROOT,
      env: apiEnv,
      stdio: ["ignore", "ignore", "pipe"],
    });
    apiProc.once("error", (err) => {
      apiSpawnErrorRef.error = err;
    });
    apiProc.stderr?.on("data", (d) => process.stderr.write(`[bench:api] ${d}`));

    await waitForHttp(`${apiUrl}/ready`, { proc: apiProc, spawnErrorRef: apiSpawnErrorRef });
    const apiIdleRssMb = await getProcessRssMb(apiProc.pid);

    const regRes = await fetch(`${apiUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: apiUrl },
      body: JSON.stringify({ name: "Bench Reader", email: authEmail, password: authPass }),
      signal: AbortSignal.timeout(10_000),
    });
    assertHttpStatus(regRes.status, 200, "benchmark sign-up");

    const authUserId = await withVerifiedClient(migPool, migIdentity, async (client) => {
      const u = await client.query(
        "UPDATE app.users SET email_verified = true WHERE lower(email) = lower($1) RETURNING id",
        [authEmail],
      );
      return u.rows[0]?.id ?? null;
    });
    if (!authUserId) throw new Error("Could not verify synthetic benchmark user.");
    createdUserIds.push(authUserId);

    const signInRes = await fetch(`${apiUrl}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: apiUrl },
      body: JSON.stringify({ email: authEmail, password: authPass }),
      signal: AbortSignal.timeout(10_000),
    });
    assertHttpStatus(signInRes.status, 200, "benchmark sign-in");
    const cookieHeader = signInRes.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");

    // Create primary resource with an ineligible URL so automatic extraction never
    // attempts an external network fetch during worker batch execution.
    const createSingle = await fetch(`${apiUrl}/api/resources`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: apiUrl, cookie: cookieHeader },
      body: JSON.stringify({
        url: "https://bench-api.example.invalid/primary-resource?bench=1",
        title: "PostgreSQL Performance Benchmark Guide",
        description: "Evaluating query plans, indexes, and bounded worker memory.",
        note: "Benchmark private note.",
      }),
      signal: AbortSignal.timeout(10_000),
    });
    assertHttpStatus(createSingle.status, 201, "primary create");
    const primaryResId = (await createSingle.json()).id;

    await withVerifiedClient(migPool, migIdentity, async (client) => {
      try {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.current_user_id', $1, true)", [authUserId]);
        await client.query(
          `INSERT INTO app.resources (id, user_id, original_url, normalised_url, user_title, user_description, status, progress_status, is_favourite, created_at, updated_at)
             SELECT gen_random_uuid(), $1, 'https://bench-api.example.invalid/item-' || g, 'https://bench-api.example.invalid/item-' || g,
                    'PostgreSQL guide ' || g, 'Indexing and query optimization reference ' || g,
                    'active', 'unreviewed', (g % 5 = 0), now() - (g || ' seconds')::interval, now() - (g || ' seconds')::interval
             FROM generate_series(1, 150) g`,
          [authUserId],
        );
        await client.query("COMMIT");
        await client.query("ANALYZE app.resources");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      }
    });

    const endpoints = [
      await benchHttp("dashboard_get", `${apiUrl}/api/dashboard`, apiUrl, {
        cookie: cookieHeader,
        samples: 15,
      }),
      await benchHttp("library_list_20", `${apiUrl}/api/resources?limit=20`, apiUrl, {
        cookie: cookieHeader,
        samples: 15,
      }),
      await benchHttp("library_search", `${apiUrl}/api/resources?q=PostgreSQL&limit=20`, apiUrl, {
        cookie: cookieHeader,
        samples: 15,
      }),
      await benchHttp("resource_detail", `${apiUrl}/api/resources/${primaryResId}`, apiUrl, {
        cookie: cookieHeader,
        samples: 15,
      }),
      await benchHttp(
        "related_resources",
        `${apiUrl}/api/resources/${primaryResId}/related?limit=5`,
        apiUrl,
        { cookie: cookieHeader, samples: 15 },
      ),
      await benchHttp("reminders_list", `${apiUrl}/api/reminders?limit=20`, apiUrl, {
        cookie: cookieHeader,
        samples: 15,
      }),
      await benchHttp("notifications_list", `${apiUrl}/api/notifications?limit=20`, apiUrl, {
        cookie: cookieHeader,
        samples: 15,
      }),
    ];

    const createStart = performance.now();
    const createRes = await fetch(`${apiUrl}/api/resources`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: apiUrl, cookie: cookieHeader },
      body: JSON.stringify({
        url: "https://bench-api.example.invalid/created-sample?bench=1",
        title: "Created Benchmark Link",
      }),
      signal: AbortSignal.timeout(10_000),
    });
    await createRes.text();
    const createMs = Number((performance.now() - createStart).toFixed(2));
    assertHttpStatus(createRes.status, 201, "benchmark create");

    const apiAfterLoadRssMb = await getProcessRssMb(apiProc.pid);

    console.log(
      "[bench] Phase 4: Re-checking worker discovery isolation & running empty-queue worker --mode=batch concurrently with API...",
    );
    await assertNoWorkerDiscoverableWork(migPool, migIdentity, workerPool, workerIdentity);
    const workerEnv = buildSanitizedChildEnv(process.env, {
      NODE_ENV: "test",
      DATABASE_WORKER_URL: cfg.workerConfig.connectionString,
      AI_PROVIDER: "disabled",
      REMINDER_EMAIL_TRANSPORT: "disabled",
      EXTRACTION_CONCURRENCY: "1",
      WORKER_CONCURRENCY: "1",
      WORKER_BATCH_SIZE: "5",
      WORKER_HANDLER_TIMEOUT_MS: "10000",
      WORKER_BATCH_BUDGET_MS: "20000",
      LOG_LEVEL: "error",
    });

    activeWorker = startBoundedWorkerProcess({
      command: "node",
      args: ["apps/worker/dist/index.js", "--mode=batch"],
      cwd: REPO_ROOT,
      env: workerEnv,
      timeoutMs: 30_000,
      sampleRssFn: getProcessRssMb,
      rssIntervalMs: 150,
    });

    const concurrentApi = await Promise.all([
      benchHttp("concurrent_dashboard", `${apiUrl}/api/dashboard`, apiUrl, {
        cookie: cookieHeader,
        samples: 5,
      }),
      benchHttp("concurrent_library", `${apiUrl}/api/resources?limit=20`, apiUrl, {
        cookie: cookieHeader,
        samples: 5,
      }),
    ]);

    const workerOutcome = await activeWorker.donePromise;
    activeWorker = null;

    const dbConnsRes = await withVerifiedClient(migPool, migIdentity, (client) =>
      client.query(
        "SELECT count(*)::int AS active_conns FROM pg_stat_activity WHERE datname = current_database()",
      ),
    );

    const report = {
      capturedAt: new Date().toISOString(),
      environment: {
        node: process.version,
        platform: process.platform,
        note: "Local Windows laboratory measurements — NOT Linux 512 MB hosted production container.",
      },
      databaseConnections: dbConnsRes.rows[0]?.active_conns ?? null,
      relatedResourcesInterleavedAB: relatedAb,
      authenticatedApi: {
        idleRssMb: apiIdleRssMb,
        postLoadRssMb: apiAfterLoadRssMb,
        createSingleResourceMs: createMs,
        createSingleStatus: createRes.status,
        endpoints,
        concurrentWithWorker: concurrentApi,
      },
      workerBatch: {
        workloadKind: "empty_queue_discovery_only",
        note: "Empty-queue / discovery-only bounded worker batch run (0 queued jobs, 0 due reminders, 0 pending auto-enrichments). Does NOT measure active job execution or peak extraction-parser (worker_threads) memory usage.",
        preflightIsolation,
        ...workerOutcome,
      },
      driverEventLoopLagMs: {
        median: Number((lagMonitor.percentile(50) / 1e6).toFixed(2)),
        p95: Number((lagMonitor.percentile(95) / 1e6).toFixed(2)),
      },
    };

    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);
    console.log("[bench] Saved report:", outFile);
  }, [
    {
      name: "stop_worker",
      fn: async () => {
        if (activeWorker) {
          await activeWorker.stop();
          activeWorker = null;
        }
      },
    },
    { name: "stop_api", fn: () => stopChild(apiProc, { label: "benchmark API" }) },
    {
      name: "disable_lag_monitor",
      fn: () => {
        if (lagMonitor) lagMonitor.disable();
      },
    },
    {
      name: "remove_outbox_dir",
      fn: () => {
        if (outboxDir) fs.rmSync(outboxDir, { recursive: true, force: true });
      },
    },
    {
      name: "cleanup_fixture_users",
      fn: () => cleanupUsers(migPool, migIdentity, createdUserIds),
    },
    { name: "close_worker_pool", fn: () => closeDatabasePool(workerPool) },
    { name: "close_app_pool", fn: () => closeDatabasePool(appPool) },
    { name: "close_mig_pool", fn: () => closeDatabasePool(migPool) },
  ]);
  console.log("[bench] Completed cleanly.");
}

const isMain =
  typeof process.argv[1] === "string" && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  await run();
}
