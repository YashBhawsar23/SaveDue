import { randomBytes } from "node:crypto";
import { Writable } from "node:stream";
import {
  assertSameTestDatabaseTarget,
  listResources,
  bulkResources,
  changeDictionary,
  updateResource,
  deleteResource,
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
import { type ResourceResponse } from "@saved-resources/shared";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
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
      createDatabasePool(testDbConfig, { applicationName: "saved-resources-s5-int" }),
    createMigrationPool: () =>
      createDatabasePool(
        { ...testDbConfig, connectionString: testMigrationUrl },
        { applicationName: "saved-resources-s5-mig" },
      ),
    expectedRuntime: expectedTestTarget,
    expectedMigration: expectedMigTarget,
    verifyIdentity: verifyConnectedDatabaseIdentity,
    closePool: closeDatabasePool,
  });
  pool = acquired.runtimePool;
  await runMigrationsUp({ databaseUrl: testMigrationUrl });

  emailAdapter = new MemoryEmailAdapter();
  app = await buildApp(makeConfig({ CATEGORY_QUOTA_PER_USER: "3", TAG_QUOTA_PER_USER: "22" }), {
    logger: {
      stream: new Writable({
        write(chunk, _enc, cb) {
          logs += String(chunk);
          cb();
        },
      }),
    },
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

let logs = "";
type User = Awaited<ReturnType<typeof registerVerifyAndSignIn>>;
const alice = () => registerVerifyAndSignIn(app, "Alice", "a5@example.invalid", PASS_1);
const bob = () => registerVerifyAndSignIn(app, "Bobby", "b5@example.invalid", PASS_2);
function call(
  u: User | undefined,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  payload?: object,
  origin = ORIGIN,
) {
  return app.inject({
    method,
    url: "/api/" + path,
    headers: { origin, cookie: u?.cookie ?? "" },
    ...(payload ? { payload } : {}),
  });
}
async function create(u: User, path: string, payload: object) {
  const r = await call(u, "POST", path, payload);
  expect(r.statusCode, r.body).toBe(201);
  return r.json<{ id: string }>().id;
}
const detail = async (u: User, id: string) =>
  (await call(u, "GET", "resources/" + id)).json<ResourceResponse>();
const item = (resourceId: string, expectedVersion = 1) => ({ resourceId, expectedVersion });
const bulk = (u: User, action: string, items: ReturnType<typeof item>[], extra = {}) =>
  call(u, "POST", "resources/bulk", { action, items, ...extra });
const secret = "s5-private-marker\n<script>plain</script>";
async function fixture(u: User) {
  const categoryId = await create(u, "categories", { name: "Jobs" });
  const tag = await create(u, "tags", { name: "Work" });
  const id = await create(u, "resources", {
    url: "https://example.org/5",
    categoryId,
    tagIds: [tag],
    note: secret,
  });
  return { categoryId, tag, id };
}
it("dictionary CRUD, equivalent concurrent names, quota races and isolation", async () => {
  const [a, b] = await Promise.all([alice(), bob()]);
  for (const kind of ["categories", "tags"] as const) {
    const pair = await Promise.all([" É ", "é"].map((name) => call(a, "POST", kind, { name })));
    expect(pair.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    const id = pair.find((r) => r.statusCode === 201)!.json<{ id: string }>().id;
    const path = kind + "/" + id;
    await create(b, kind, { name: "É" });
    for (const [method, target, payload] of [
      ["POST", kind, { name: "test" }],
      ["GET", kind, undefined],
      ["GET", path, undefined],
      ["PATCH", path, { name: "test", expectedVersion: 1 }],
      ["DELETE", path, undefined],
    ] as const) {
      expect((await call(undefined, method, target, payload)).statusCode).toBe(401);
      if (method !== "GET")
        expect((await call(a, method, target, payload, "https://evil.invalid")).statusCode).toBe(
          403,
        );
      if (target === path)
        expect((await call(b, method, path, payload)).statusCode).toBe(
          method === "DELETE" ? 204 : 404,
        );
    }
    expect((await call(a, "GET", path)).json()).toMatchObject({ id, version: 1 });
    expect(
      (await call(a, "PATCH", path, { expectedVersion: 1, name: "Work" })).json(),
    ).toMatchObject({ id, version: 2 });
    expect((await call(a, "PATCH", path, { expectedVersion: 1, name: "Old" })).statusCode).toBe(
      409,
    );
    for (let i = 2; i < (kind === "tags" ? 22 : 3); i++)
      await create(a, kind, { name: "name" + i });
    const last = await Promise.all(["one", "two"].map((name) => call(a, "POST", kind, { name })));
    expect(last.map((r) => r.statusCode).sort()).toEqual([201, 429]);
    const page = (await call(a, "GET", kind + "?limit=1")).json<{
      items: { id: string }[];
      nextCursor: string;
    }>();
    expect(
      (await call(a, "GET", kind + "?limit=1&cursor=" + page.nextCursor)).json(),
    ).not.toMatchObject({ items: page.items });
    expect((await call(a, "GET", kind + "?cursor=invalid")).statusCode).toBe(400);
    expect((await call(a, "DELETE", path)).statusCode).toBe(204);
    expect((await call(a, "GET", path)).statusCode).toBe(404);
  }
});
it("aggregate privacy, no-ops, replacement and preserved resources", async () => {
  const a = await alice(),
    { id, tag, categoryId } = await fixture(a);
  const other = await create(a, "tags", { name: "two" });
  const path = "resources/" + id;
  const initial = await detail(a, id);
  expect(initial).toMatchObject({
    version: 1,
    categoryId,
    tagIds: [tag],
    note: secret,
    hasNote: true,
  });
  const list = await call(a, "GET", "resources");
  expect(list.body).not.toContain("s5-private-marker");
  expect(list.json<{ items: object[] }>().items[0]).not.toHaveProperty("note");
  const patch = (expectedVersion: number, data: object) =>
    call(a, "PATCH", path, { expectedVersion, ...data });
  const updated = (
    await patch(1, { tagIds: [other, tag], note: "new", title: "New" })
  ).json<ResourceResponse>();
  expect(updated).toMatchObject({ version: 2, tagIds: [tag, other].sort(), note: "new" });
  expect((await patch(2, { tagIds: [tag, other], note: "new" })).json()).toEqual(updated);
  expect((await patch(1, { note: null })).statusCode).toBe(409);
  await call(a, "DELETE", "categories/" + categoryId);
  expect(await detail(a, id)).toMatchObject({ version: 3, categoryId: null, note: "new" });
  await call(a, "DELETE", "tags/" + tag);
  expect(await detail(a, id)).toMatchObject({ version: 4, tagIds: [other], note: "new" });
  expect((await patch(4, { note: null, tagIds: [] })).json()).toMatchObject({
    version: 5,
    hasNote: false,
    note: null,
    tagIds: [],
  });
  expect(logs).not.toContain("s5-private-marker");
});
it("atomic bulk actions, contention, replay and shared budgets", async () => {
  const a = await alice(),
    b = await bob(),
    { id, tag, categoryId } = await fixture(a);
  const second = await create(a, "resources", { url: "https://example.org/6" });
  const foreign = await fixture(b);
  for (const data of [{ categoryId: foreign.categoryId }, { tagIds: [foreign.tag] }]) {
    expect(
      (await call(a, "POST", "resources", { url: "https://example.org/7", ...data })).statusCode,
    ).toBe(404);
    expect(
      (await call(a, "PATCH", "resources/" + id, { expectedVersion: 1, ...data })).statusCode,
    ).toBe(404);
  }
  expect((await call(a, "GET", "resources/" + foreign.id)).statusCode).toBe(404);
  const payload = { action: "archive", items: [item(id)] };
  expect((await call(undefined, "POST", "resources/bulk", payload)).statusCode).toBe(401);
  expect(
    (await call(a, "POST", "resources/bulk", payload, "https://evil.invalid")).statusCode,
  ).toBe(403);
  expect((await bulk(a, "delete", [item(id), item(foreign.id)])).statusCode).toBe(404);
  expect((await bulk(a, "delete", [item(id), item(second, 2)])).statusCode).toBe(409);
  expect(
    (await bulk(a, "set-category", [item(id), item(second)], { categoryId })).json(),
  ).toMatchObject({ affectedCount: 1, unchangedCount: 1 });
  expect(
    (await bulk(a, "add-tags", [item(id), item(second, 2)], { tagIds: [tag] })).json(),
  ).toMatchObject({ affectedCount: 1 });
  for (const [action, v] of [
    ["remove-tags", 1],
    ["archive", 2],
    ["restore", 3],
    ["delete", 4],
  ] as const) {
    const r = await bulk(
      a,
      action,
      [item(id, v), item(second, v + 2)],
      action === "remove-tags" ? { tagIds: [tag] } : {},
    );
    expect(r.json()).toMatchObject({ action, affectedCount: 2 });
    if (action === "archive") expect((await detail(a, id)).archivedAt).toBeTruthy();
    if (action === "restore") expect((await detail(a, id)).archivedAt).toBeNull();
  }
  expect((await bulk(a, "delete", [item(id)])).statusCode).toBe(404);
  expect((await bulk(a, "delete", [item(id)])).statusCode).toBe(404);
  expect((await bulk(a, "delete", [item(id)])).statusCode).toBe(429);
});

const owned = ["categories", "tags", "resources", "resource_tags", "personal_notes"];
async function snapshot(a: User) {
  return withUserTransaction(pool, a.userId, async (tx) => {
    const data: unknown[] = [];
    for (const table of owned)
      data.push((await tx.query(`SELECT to_jsonb(t) AS row FROM app.${table} t ORDER BY 1`)).rows);
    return data;
  });
}
it("RLS, reused connections, composite foreign keys and grants", async () => {
  const a = await alice(),
    b = await bob(),
    x = await fixture(a),
    y = await fixture(b);
  const client = await pool.connect();
  try {
    for (const u of ["", a.userId, b.userId, ""]) {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.current_user_id',$1,true)", [u]);
      for (const table of owned) {
        expect((await client.query("SELECT user_id FROM app." + table)).rows).toEqual(
          u ? [{ user_id: u }] : [],
        );
      }
      await client.query("COMMIT");
    }
    for (const table of owned) {
      expect((await client.query("SELECT * FROM app." + table)).rows).toEqual([]);
      expect(
        (
          await client.query(
            "SELECT relrowsecurity AND relforcerowsecurity AND NOT has_table_privilege(oid,'TRUNCATE') AS ok FROM pg_class WHERE oid=$1::regclass",
            ["app." + table],
          )
        ).rows[0],
      ).toEqual({ ok: true });
    }
  } finally {
    client.release();
  }
  for (const [sql, args, code] of [
    ["UPDATE app.resources SET category_id=$1 WHERE id=$2", [y.categoryId, x.id], "23503"],
    ["INSERT INTO app.resource_tags VALUES ($1,$2,$3)", [a.userId, x.id, y.tag], "23503"],
    ["INSERT INTO app.resource_tags VALUES ($1,$2,$3)", [a.userId, y.id, x.tag], "23503"],
    ["INSERT INTO app.personal_notes VALUES ($1,$2,'test')", [a.userId, y.id], "23503"],
    [
      "INSERT INTO app.tags(user_id,name,normalised_name) VALUES ($1,'test','test')",
      [b.userId],
      "42501",
    ],
    ["ALTER TABLE app.categories ADD COLUMN forbidden text", [], "42501"],
  ] as const)
    await expect(
      withUserTransaction(pool, a.userId, (tx) => tx.query(sql, args)),
    ).rejects.toMatchObject({ code });
});
function failAfter(pattern: RegExp) {
  return {
    connect: async () => {
      const client = await pool.connect();
      return new Proxy(client, {
        get(target, key) {
          if (key === "query")
            return async (sql: string, args?: unknown[]) => {
              const result = await target.query(sql, args);
              if (pattern.test(sql) && result.rowCount) throw new Error("induced");
              return result;
            };
          return Reflect.get(target, key, target);
        },
      });
    },
  } as unknown as Pool;
}
async function removeAccount(p: Pool, a: User) {
  const hash = (await getCredentialPasswordHash(pool, a.userId))!;
  return deleteUserAccountTransactionally(
    p,
    a.userId,
    "a5@example.invalid",
    hash,
    a.sessionId,
    30 * 86400000,
  );
}
it("induced failures roll back dictionaries, note, membership, bulk and account cascades", async () => {
  const a = await alice(),
    { id, categoryId, tag } = await fixture(a);
  const prior = await snapshot(a);
  const items = [item(id)];
  const failure = failAfter(/UPDATE app.resources|DELETE FROM app.resources/);
  for (const attempt of [
    () =>
      changeDictionary(failAfter(/DELETE FROM app.categories/), a.userId, "categories", {
        op: "delete",
        id: categoryId,
      }),
    () =>
      changeDictionary(failAfter(/DELETE FROM app.tags/), a.userId, "tags", {
        op: "delete",
        id: tag,
      }),
    () =>
      updateResource(failAfter(/DELETE FROM app.personal_notes/), a.userId, id, {
        expectedVersion: 1,
        note: null,
        tagIds: [],
        categoryId: null,
        userTitle: "changed",
      }),
    () => bulkResources(failure, a.userId, { action: "set-category", categoryId: null, items }),
    () => bulkResources(failure, a.userId, { action: "remove-tags", tagIds: [tag], items }),
    () => bulkResources(failure, a.userId, { action: "delete", items }),
    () => removeAccount(failAfter(/DELETE FROM app.users/), a),
  ]) {
    await expect(attempt()).rejects.toThrow("induced");
    expect(await snapshot(a)).toEqual(prior);
  }
});
it("overlapping edits, deletion and account races serialize", async () => {
  const a = await alice(),
    { id, tag, categoryId } = await fixture(a);
  const edit = (v: number, data: object) =>
    call(a, "PATCH", "resources/" + id, { expectedVersion: v, ...data });
  const race = async (...requests: PromiseLike<{ statusCode: number }>[]) =>
    expect((await Promise.all(requests)).map((x) => x.statusCode).sort()).toEqual([200, 409]);
  await race(edit(1, { note: "first" }), edit(1, { note: "second" }));
  await race(edit(2, { title: "title" }), bulk(a, "archive", [item(id, 2)]));
  await race(
    bulk(a, "set-category", [item(id, 3)], { categoryId: null }),
    bulk(a, "remove-tags", [item(id, 3)], { tagIds: [tag] }),
  );
  expect((await edit(4, { categoryId: null, tagIds: [] })).statusCode).toBe(200);
  for (const [path, input] of [
    ["tags/" + tag, { tagIds: [tag] }],
    ["categories/" + categoryId, { categoryId }],
  ] as const) {
    const v = (await detail(a, id)).version;
    const [assigned, deleted] = await Promise.all([edit(v, input), call(a, "DELETE", path)]);
    expect([200, 404]).toContain(assigned.statusCode);
    expect(deleted.statusCode).toBe(204);
    expect(await detail(a, id)).toMatchObject({ categoryId: null, tagIds: [] });
  }
  const version = (await detail(a, id)).version;
  await Promise.all([
    deleteResource(pool, a.userId, id),
    edit(version, { note: "edit" }).then((r) => expect([200, 404]).toContain(r.statusCode)),
  ]);
  expect((await snapshot(a)).slice(2)).toEqual([[], [], []]);
  const fresh = await fixture(a);
  const outcomes = await Promise.allSettled([
    removeAccount(pool, a),
    changeDictionary(pool, a.userId, "tags", { op: "create", name: "later", quota: 22 }),
    bulkResources(pool, a.userId, { action: "archive", items: [item(fresh.id)] }),
  ]);
  expect(outcomes[0].status).toBe("fulfilled");
  for (const result of outcomes)
    if (result.status === "rejected") expect(result.reason).toMatchObject({ status: 401 });
  expect(await snapshot(a)).toEqual([[], [], [], [], []]);
});

it("unverified session, OpenAPI, bounded pagination and tag overflow", async () => {
  const u = await alice(),
    { id, tag, categoryId } = await fixture(u);
  const api = (await app.inject({ url: "/openapi.json" })).json<{
    paths: Record<string, unknown>;
  }>();
  for (const path of [
    "categories",
    "tags",
    "categories/{categoryId}",
    "tags/{tagId}",
    "resources/bulk",
  ])
    expect(api.paths["/api/" + path]).toBeDefined();
  const tags = [tag];
  for (let i = 0; i < 20; i++) tags.push(await create(u, "tags", { name: "tag" + i }));
  const second = await create(u, "resources", {
    url: "https://example.org/8",
    tagIds: tags.slice(0, 20),
  });
  expect(
    (await bulk(u, "add-tags", [item(id), item(second)], { tagIds: tags.slice(20) })).statusCode,
  ).toBe(429);
  expect((await detail(u, id)).version).toBe(1);
  const page = (await call(u, "GET", "resources?limit=1")).json<{
    nextCursor: string;
    items: ResourceResponse[];
  }>();
  expect(page.items[0]?.tagIds).toEqual(tags.slice(0, 20).sort());
  expect(
    (await call(u, "GET", "resources?limit=1&cursor=" + page.nextCursor)).json(),
  ).toMatchObject({ items: [{ id, tagIds: [tag] }] });
  await pool.query("UPDATE app.users SET email_verified=false WHERE id=$1", [u.userId]);
  for (const [base, key] of [
    ["tags", tag],
    ["categories", categoryId],
  ]) {
    const path = base + "/" + key;
    for (const [method, url, payload] of [
      ["POST", base!, { name: "new" }],
      ["GET", base!, undefined],
      ["GET", path, undefined],
      ["PATCH", path, { name: "new", expectedVersion: 1 }],
      ["DELETE", path, undefined],
    ] as const)
      expect((await call(u, method, url, payload)).statusCode).toBe(403);
  }
  expect((await bulk(u, "archive", [item(id)])).statusCode).toBe(403);
});
it("measures a real resource page with 1000 rows, 5000 associations and 1000 notes", async () => {
  const a = await alice();
  await withUserTransaction(pool, a.userId, async (tx) => {
    await tx.query(
      "INSERT INTO app.resources(id,user_id,original_url,normalised_url) SELECT gen_random_uuid(),$1,'https://example.org/'||i,'https://example.org/'||i FROM generate_series(1,1000) i",
      [a.userId],
    );
    await tx.query(
      "INSERT INTO app.tags(user_id,name,normalised_name) SELECT $1,'t'||i,'t'||i FROM generate_series(1,5) i",
      [a.userId],
    );
    await tx.query(
      "INSERT INTO app.resource_tags SELECT r.user_id,r.id,t.id FROM app.resources r JOIN app.tags t USING(user_id)",
    );
    await tx.query(
      "INSERT INTO app.personal_notes SELECT user_id,id,repeat('x',500) FROM app.resources",
    );
  });
  const queries: string[] = [];
  const measured = {
    connect: async () => {
      const client = await pool.connect();
      return new Proxy(client, {
        get(target, key) {
          if (key === "query")
            return async (sql: string, args?: unknown[]) => {
              queries.push(sql);
              if (sql.includes("AS tag_ids")) {
                const plan = await target.query("EXPLAIN (ANALYZE,BUFFERS) " + sql, args);
                console.info(plan.rows.map((row) => row["QUERY PLAN"]).join("\n"));
              }
              return target.query(sql, args);
            };
          return Reflect.get(target, key, target);
        },
      });
    },
  } as unknown as Pool;
  const page = await listResources(measured, a.userId, { limit: 25 });
  expect(page.items).toHaveLength(25);
  expect(page.items.every((i) => i.hasNote && i.note === null && i.tagIds.length === 5)).toBe(true);
  // BEGIN, set_config, SET LOCAL statement_timeout, SELECT, COMMIT
  expect(queries).toHaveLength(5);
});

it("FIX-S5R-02: emits real request logs with zero private-note, dictionary, URL, cookie, or DB-error leaks", async () => {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(chunk.toString("utf8"));
      cb();
    },
  });
  const markers = {
    note: "S5R_NOTE_BODY_SECRET_111",
    noteUpdated: "S5R_NOTE_UPD_SECRET_222",
    cat: "S5R_CAT_NAME_SECRET_333",
    tag: "S5R_TAG_NAME_SECRET_444",
    urlToken: "S5R_URL_TOKEN_SECRET_555",
    title: "S5R_TITLE_SECRET_666",
    dbErr: "S5R_DB_ERR_DETAIL_777",
  };
  const logApp = await buildApp(makeConfig({ LOG_LEVEL: "info" }), {
    logger: { level: "info", stream },
    disableRequestLogging: false,
    databasePool: pool,
    emailAdapter,
  });

  try {
    const a = await registerVerifyAndSignIn(logApp, "PrivA", "s5r-priva@example.invalid", PASS_1);
    const b = await registerVerifyAndSignIn(logApp, "PrivB", "s5r-privb@example.invalid", PASS_2);
    const req = (
      u: User,
      method: "GET" | "POST" | "PATCH" | "DELETE",
      path: string,
      payload?: object,
    ) =>
      logApp.inject({
        method,
        url: "/api/" + path,
        headers: { origin: ORIGIN, cookie: u.cookie },
        ...(payload ? { payload } : {}),
      });

    const catRes = await req(a, "POST", "categories", { name: markers.cat });
    expect(catRes.statusCode).toBe(201);
    const categoryId = catRes.json<{ id: string }>().id;

    const tagRes = await req(a, "POST", "tags", { name: markers.tag });
    expect(tagRes.statusCode).toBe(201);
    const tagId = tagRes.json<{ id: string }>().id;

    // Resource creation containing private note (authorised response returns note).
    const createdRes = await req(a, "POST", "resources", {
      url: `https://priv.example/page?token=${markers.urlToken}`,
      title: markers.title,
      categoryId,
      tagIds: [tagId],
      note: markers.note,
    });
    expect(createdRes.statusCode).toBe(201);
    const resourceId = createdRes.json<ResourceResponse>().id;
    expect(createdRes.json<ResourceResponse>().note).toBe(markers.note);

    // Resource update containing updated private note.
    const updRes = await req(a, "PATCH", "resources/" + resourceId, {
      expectedVersion: 1,
      note: markers.noteUpdated,
    });
    expect(updRes.statusCode).toBe(200);
    expect(updRes.json<ResourceResponse>().note).toBe(markers.noteUpdated);

    // Detail returns note; list omits note body while keeping hasNote: true.
    const detailRes = await req(a, "GET", "resources/" + resourceId);
    expect(detailRes.statusCode).toBe(200);
    expect(detailRes.json<ResourceResponse>().note).toBe(markers.noteUpdated);
    const listRes = await req(a, "GET", "resources");
    expect(listRes.statusCode).toBe(200);
    expect(listRes.body).not.toContain(markers.noteUpdated);
    expect(listRes.json<{ items: Array<{ hasNote: boolean }> }>().items[0]).toMatchObject({
      hasNote: true,
    });
    expect(listRes.json<{ items: object[] }>().items[0]).not.toHaveProperty("note");

    // Invalid note, category, and tag inputs must not echo sensitive content.
    for (const [path, payload, forbidden] of [
      [
        "resources",
        { url: "https://inv.example/", note: `bad\u0000${markers.note}` },
        markers.note,
      ],
      ["categories", { name: `bad\u0000${markers.cat}` }, markers.cat],
      ["tags", { name: `bad\u0000${markers.tag}` }, markers.tag],
    ] as const) {
      const bad = await req(a, "POST", path, payload);
      expect(bad.statusCode).toBe(400);
      expect(bad.body).not.toContain(forbidden);
    }

    // Cross-account association rejection (404) & bulk stale conflict (409).
    const crossRes = await req(b, "POST", "resources", {
      url: "https://cross.example/",
      categoryId,
    });
    expect(crossRes.statusCode).toBe(404);
    expect(crossRes.body).not.toContain(categoryId);
    expect(crossRes.body).not.toContain(markers.cat);

    const bulkStale = await req(a, "POST", "resources/bulk", {
      action: "archive",
      items: [{ resourceId, expectedVersion: 99 }],
    });
    expect(bulkStale.statusCode).toBe(409);
    expect(bulkStale.body).not.toContain(markers.noteUpdated);

    // Induced DB/repository failure must not leak SQL or private markers.
    const errChunks: string[] = [];
    const errStream = new Writable({
      write(chunk, _enc, cb) {
        errChunks.push(chunk.toString("utf8"));
        cb();
      },
    });
    const errPool = new Proxy(pool, {
      get(target, prop) {
        if (prop === "connect") {
          return async () => {
            const client = await target.connect();
            const origQuery = client.query.bind(client);
            return new Proxy(client, {
              get(cTarget, cProp) {
                if (cProp === "query") {
                  return (...args: unknown[]) => {
                    const sql = typeof args[0] === "string" ? args[0] : "";
                    if (sql.includes("FROM app.categories")) {
                      return Promise.reject(
                        Object.assign(new Error(`SQL leaked ${markers.dbErr} ${markers.note}`), {
                          code: "XX000",
                          detail: `Key=(${markers.cat})`,
                        }),
                      );
                    }
                    return (origQuery as (...a: unknown[]) => unknown)(...args);
                  };
                }
                const val = Reflect.get(cTarget, cProp);
                return typeof val === "function" ? val.bind(cTarget) : val;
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
      const boom = await errApp.inject({
        method: "GET",
        url: "/api/categories",
        headers: { cookie: a.cookie },
      });
      expect(boom.statusCode).toBe(500);
      expect(boom.body).not.toContain(markers.dbErr);
      expect(boom.body).not.toContain(markers.note);
      expect(boom.body).not.toContain(markers.cat);
    } finally {
      await errApp.close();
    }

    const rawLogs = chunks.join("") + errChunks.join("");
    const parsedLines = rawLogs
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(parsedLines.length).toBeGreaterThan(10);

    // Confirm safe route templates were genuinely logged (non-vacuous).
    expect(rawLogs).toContain('"/api/categories"');
    expect(rawLogs).toContain('"/api/tags"');
    expect(rawLogs).toContain('"/api/resources"');
    expect(rawLogs).toContain('"/api/resources/:resourceId"');
    expect(rawLogs).toContain('"/api/resources/bulk"');

    for (const secretValue of Object.values(markers)) {
      expect(rawLogs).not.toContain(secretValue);
    }
    expect(rawLogs).not.toContain(resourceId);
    expect(rawLogs).not.toContain(categoryId);
    expect(rawLogs).not.toContain(tagId);
    const cookieVal = a.cookie.split("=")[1] ?? "";
    if (cookieVal.length >= 12) {
      expect(rawLogs).not.toContain(cookieVal);
    }
  } finally {
    await logApp.close();
  }
});

it("FIX-S5R-03: enforces shared res:write / res:read budgets across route families plus separate res:bulk limit", async () => {
  const rlApp = await buildApp(
    makeConfig({
      RESOURCE_RATE_LIMIT_WINDOW_SECONDS: "60",
      RESOURCE_RATE_LIMIT_WRITE_MAX: "3",
      RESOURCE_RATE_LIMIT_READ_MAX: "3",
      BULK_WRITE_MAX: "5",
    }),
    { logger: false, databasePool: pool, emailAdapter },
  );
  const bulkApp = await buildApp(
    makeConfig({
      RESOURCE_RATE_LIMIT_WINDOW_SECONDS: "60",
      RESOURCE_RATE_LIMIT_WRITE_MAX: "10",
      RESOURCE_RATE_LIMIT_READ_MAX: "20",
      BULK_WRITE_MAX: "2",
    }),
    { logger: false, databasePool: pool, emailAdapter },
  );

  try {
    const a = await registerVerifyAndSignIn(rlApp, "RlA", "s5r-rla@example.invalid", PASS_1);
    const b = await registerVerifyAndSignIn(rlApp, "RlB", "s5r-rlb@example.invalid", PASS_2);
    const rlCall = (
      target: FastifyInstance,
      u: User,
      method: "GET" | "POST",
      path: string,
      payload?: object,
    ) =>
      target.inject({
        method,
        url: "/api/" + path,
        headers: { origin: ORIGIN, cookie: u.cookie },
        ...(payload ? { payload } : {}),
      });

    // Shared WRITE budget (3 total): category + tag + resource exhausts res:write.
    expect((await rlCall(rlApp, a, "POST", "categories", { name: "Cat1" })).statusCode).toBe(201);
    expect((await rlCall(rlApp, a, "POST", "tags", { name: "Tag1" })).statusCode).toBe(201);
    const res1 = await rlCall(rlApp, a, "POST", "resources", { url: "https://rl.example/1" });
    expect(res1.statusCode).toBe(201);
    const resId = res1.json<{ id: string }>().id;

    // Alternating across ALL write families MUST fail 429 with RATE_LIMITED + Retry-After.
    for (const [path, payload] of [
      ["categories", { name: "BlockedCat" }],
      ["tags", { name: "BlockedTag" }],
      ["resources", { url: "https://rl.example/blocked" }],
      ["resources/bulk", { action: "archive", items: [{ resourceId: resId, expectedVersion: 1 }] }],
    ] as const) {
      const blocked = await rlCall(rlApp, a, "POST", path, payload);
      expect(blocked.statusCode, `POST /api/${path}`).toBe(429);
      expect(blocked.json<{ error: { code: string } }>().error.code).toBe("RATE_LIMITED");
      expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
    }

    // Rejected rate-limited writes MUST NOT mutate database state.
    const countsA = await withUserTransaction(pool, a.userId, async (tx) => ({
      cats: (await tx.query("SELECT count(*)::int AS c FROM app.categories")).rows[0]!.c,
      tags: (await tx.query("SELECT count(*)::int AS c FROM app.tags")).rows[0]!.c,
      resources: (await tx.query("SELECT count(*)::int AS c FROM app.resources")).rows[0]!.c,
    }));
    expect(countsA).toEqual({ cats: 1, tags: 1, resources: 1 });

    // User B keeps an independent write budget.
    expect((await rlCall(rlApp, b, "POST", "categories", { name: "BobCat" })).statusCode).toBe(201);
    expect((await rlCall(rlApp, b, "POST", "tags", { name: "BobTag" })).statusCode).toBe(201);
    expect(
      (await rlCall(rlApp, b, "POST", "resources", { url: "https://rl.example/b" })).statusCode,
    ).toBe(201);

    // Shared READ budget (3 total): categories + tags + resources exhausts res:read.
    expect((await rlCall(rlApp, a, "GET", "categories")).statusCode).toBe(200);
    expect((await rlCall(rlApp, a, "GET", "tags")).statusCode).toBe(200);
    expect((await rlCall(rlApp, a, "GET", "resources")).statusCode).toBe(200);
    for (const path of ["categories", "tags", "resources"]) {
      const blocked = await rlCall(rlApp, a, "GET", path);
      expect(blocked.statusCode, `GET /api/${path}`).toBe(429);
      expect(blocked.json<{ error: { code: string } }>().error.code).toBe("RATE_LIMITED");
      expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
    }
    expect((await rlCall(rlApp, b, "GET", "categories")).statusCode).toBe(200);

    // Separate res:bulk budget (max=2) while res:write has headroom (max=10).
    const c = await registerVerifyAndSignIn(bulkApp, "BulkC", "s5r-bulkc@example.invalid", PASS_1);
    const cRes = await rlCall(bulkApp, c, "POST", "resources", {
      url: "https://bulk-rl.example/1",
    });
    expect(cRes.statusCode).toBe(201);
    const cId = cRes.json<{ id: string }>().id;

    expect(
      (
        await rlCall(bulkApp, c, "POST", "resources/bulk", {
          action: "archive",
          items: [{ resourceId: cId, expectedVersion: 1 }],
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await rlCall(bulkApp, c, "POST", "resources/bulk", {
          action: "restore",
          items: [{ resourceId: cId, expectedVersion: 2 }],
        })
      ).statusCode,
    ).toBe(200);
    const bulkBlocked = await rlCall(bulkApp, c, "POST", "resources/bulk", {
      action: "archive",
      items: [{ resourceId: cId, expectedVersion: 3 }],
    });
    expect(bulkBlocked.statusCode).toBe(429);
    expect(bulkBlocked.json<{ error: { code: string } }>().error.code).toBe("RATE_LIMITED");
    expect(Number(bulkBlocked.headers["retry-after"])).toBeGreaterThan(0);

    // Rejected bulk call did not archive the resource, and res:write still permits category creation.
    const cDetail = await rlCall(bulkApp, c, "GET", "resources/" + cId);
    expect(cDetail.json<ResourceResponse>().status).toBe("active");
    expect(
      (await rlCall(bulkApp, c, "POST", "categories", { name: "StillAllowed" })).statusCode,
    ).toBe(201);
  } finally {
    await rlApp.close();
    await bulkApp.close();
  }
});

it("FIX-S5R-04: verifies complete negative RLS write matrix across all 5 owned tables on a single pooled connection", async () => {
  const a = await alice();
  const b = await bob();
  const x = await fixture(a);
  const y = await fixture(b);
  const beforeB = await snapshot(b);

  const singlePool = createDatabasePool(
    { ...testDbConfig, poolMax: 1 },
    { applicationName: "s5r-rls-matrix" },
  );
  try {
    const client = await singlePool.connect();
    try {
      const pid = (await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!
        .pid;

      // Helper running an expected-fail SQL inside a SAVEPOINT so the tx remains usable.
      const expectRejected = async (sql: string, args: unknown[], expectedCode: string) => {
        await client.query("SAVEPOINT sp_neg");
        try {
          await client.query(sql, args);
          throw new Error(`Expected SQLSTATE ${expectedCode} for: ${sql}`);
        } catch (err) {
          expect((err as { code?: string }).code, sql).toBe(expectedCode);
        } finally {
          await client.query("ROLLBACK TO SAVEPOINT sp_neg");
        }
      };

      // 1. Missing context AND empty context ('') deny reads, updates, deletes, and inserts across all 5 tables.
      for (const ctxMode of ["unset", "empty"] as const) {
        await client.query("BEGIN");
        if (ctxMode === "empty") {
          await client.query("SELECT set_config('app.current_user_id','',true)");
        }
        for (const table of owned) {
          expect((await client.query(`SELECT user_id FROM app.${table}`)).rowCount).toBe(0);
          expect((await client.query(`DELETE FROM app.${table}`)).rowCount).toBe(0);
        }
        // UPDATE denies 0 rows under RLS where UPDATE is granted; resource_tags has no UPDATE grant (42501).
        expect((await client.query("UPDATE app.categories SET name='hack'")).rowCount).toBe(0);
        expect((await client.query("UPDATE app.tags SET name='hack'")).rowCount).toBe(0);
        expect((await client.query("UPDATE app.resources SET user_title='hack'")).rowCount).toBe(0);
        expect((await client.query("UPDATE app.personal_notes SET body='hack'")).rowCount).toBe(0);
        await expectRejected("UPDATE app.resource_tags SET tag_id=$1", [y.tag], "42501");

        // Inserts denied by RLS WITH CHECK (42501) across all 5 tables.
        await expectRejected(
          "INSERT INTO app.categories(user_id,name,normalised_name) VALUES ($1,'c','c')",
          [b.userId],
          "42501",
        );
        await expectRejected(
          "INSERT INTO app.tags(user_id,name,normalised_name) VALUES ($1,'t','t')",
          [b.userId],
          "42501",
        );
        await expectRejected(
          "INSERT INTO app.resources(id,user_id,original_url,normalised_url) VALUES (gen_random_uuid(),$1,'https://x.example/','https://x.example/')",
          [b.userId],
          "42501",
        );
        await expectRejected(
          "INSERT INTO app.resource_tags VALUES ($1,$2,$3)",
          [b.userId, y.id, y.tag],
          "42501",
        );
        await expectRejected(
          "INSERT INTO app.personal_notes VALUES ($1,$2,'bad')",
          [b.userId, y.id],
          "42501",
        );
        await client.query("ROLLBACK");
      }

      // 2. Under User A context on the EXACT same physical PID: cross-owner writes & immutable ownership changes.
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.current_user_id',$1,true)", [a.userId]);
      expect(
        (await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid,
      ).toBe(pid);

      // Cross-owner INSERT as User B fails RLS WITH CHECK (42501) on ALL 5 tables.
      await expectRejected(
        "INSERT INTO app.categories(user_id,name,normalised_name) VALUES ($1,'evil','evil')",
        [b.userId],
        "42501",
      );
      await expectRejected(
        "INSERT INTO app.tags(user_id,name,normalised_name) VALUES ($1,'evil','evil')",
        [b.userId],
        "42501",
      );
      await expectRejected(
        "INSERT INTO app.resources(id,user_id,original_url,normalised_url) VALUES (gen_random_uuid(),$1,'https://evil.example/','https://evil.example/')",
        [b.userId],
        "42501",
      );
      await expectRejected(
        "INSERT INTO app.resource_tags VALUES ($1,$2,$3)",
        [b.userId, y.id, y.tag],
        "42501",
      );
      await expectRejected(
        "INSERT INTO app.personal_notes VALUES ($1,$2,'evil')",
        [b.userId, y.id],
        "42501",
      );

      // Cross-owner UPDATE / DELETE affect 0 rows (or 42501 where UPDATE is not granted).
      expect(
        (await client.query("UPDATE app.categories SET name='stolen' WHERE id=$1", [y.categoryId]))
          .rowCount,
      ).toBe(0);
      expect(
        (await client.query("UPDATE app.tags SET name='stolen' WHERE id=$1", [y.tag])).rowCount,
      ).toBe(0);
      expect(
        (await client.query("UPDATE app.resources SET user_title='stolen' WHERE id=$1", [y.id]))
          .rowCount,
      ).toBe(0);
      expect(
        (
          await client.query("UPDATE app.personal_notes SET body='stolen' WHERE resource_id=$1", [
            y.id,
          ])
        ).rowCount,
      ).toBe(0);
      await expectRejected(
        "UPDATE app.resource_tags SET tag_id=$1 WHERE resource_id=$2",
        [x.tag, y.id],
        "42501",
      );
      expect(
        (await client.query("DELETE FROM app.categories WHERE id=$1", [y.categoryId])).rowCount,
      ).toBe(0);
      expect((await client.query("DELETE FROM app.tags WHERE id=$1", [y.tag])).rowCount).toBe(0);
      expect((await client.query("DELETE FROM app.resources WHERE id=$1", [y.id])).rowCount).toBe(
        0,
      );
      expect(
        (await client.query("DELETE FROM app.resource_tags WHERE resource_id=$1", [y.id])).rowCount,
      ).toBe(0);
      expect(
        (await client.query("DELETE FROM app.personal_notes WHERE resource_id=$1", [y.id]))
          .rowCount,
      ).toBe(0);

      // Immutable ownership column changes denied (column privilege or RLS WITH CHECK: 42501).
      await expectRejected(
        "UPDATE app.categories SET user_id=$1 WHERE id=$2",
        [b.userId, x.categoryId],
        "42501",
      );
      await expectRejected(
        "UPDATE app.tags SET user_id=$1 WHERE id=$2",
        [b.userId, x.tag],
        "42501",
      );
      await expectRejected(
        "UPDATE app.resources SET user_id=$1 WHERE id=$2",
        [b.userId, x.id],
        "42501",
      );
      await expectRejected(
        "UPDATE app.resource_tags SET user_id=$1 WHERE resource_id=$2",
        [b.userId, x.id],
        "42501",
      );
      await expectRejected(
        "UPDATE app.personal_notes SET user_id=$1 WHERE resource_id=$2",
        [b.userId, x.id],
        "42501",
      );

      // Cross-owner associations with valid local user_id=A fail composite FKs (23503).
      await expectRejected(
        "UPDATE app.resources SET category_id=$1 WHERE id=$2",
        [y.categoryId, x.id],
        "23503",
      );
      await expectRejected(
        "INSERT INTO app.resource_tags VALUES ($1,$2,$3)",
        [a.userId, x.id, y.tag],
        "23503",
      );
      await expectRejected(
        "INSERT INTO app.resource_tags VALUES ($1,$2,$3)",
        [a.userId, y.id, x.tag],
        "23503",
      );
      await expectRejected(
        "INSERT INTO app.personal_notes VALUES ($1,$2,'bad')",
        [a.userId, y.id],
        "23503",
      );

      await client.query("COMMIT");

      // After commit, context is cleared again on the reused connection.
      for (const table of owned) {
        expect((await client.query(`SELECT user_id FROM app.${table}`)).rowCount).toBe(0);
      }
    } finally {
      client.release();
    }
  } finally {
    await closeDatabasePool(singlePool);
  }

  // Confirm User B's entire 5-table database state is 100% unchanged.
  expect(await snapshot(b)).toEqual(beforeB);
});
