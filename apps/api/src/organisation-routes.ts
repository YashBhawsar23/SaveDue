import {
  bulkResources,
  changeDictionary,
  readDictionary,
  decodeDictionaryCursor,
  OrganisationError,
} from "@saved-resources/database";
import {
  bulkRequest,
  bulkResponse,
  nameSchema,
  dictionaryResponse,
  listResourcesQuerySchema,
  errorResponseSchema,
} from "@saved-resources/shared";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { RegisterResourceRoutesOptions } from "./resources-routes.js";

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
  413: errorResponseSchema,
  429: errorResponseSchema,
  500: errorResponseSchema,
  503: errorResponseSchema,
};
const entry = (row: {
  id: string;
  name: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}) => ({ ...row, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() });
export function registerOrganisationRoutes(
  app: FastifyInstance,
  options: RegisterResourceRoutesOptions,
) {
  const { config, requireVerifiedAuth, enforceOriginCheck, enforceRateLimit } = options;
  const pool = options.databasePool!;
  const api = app.withTypeProvider<ZodTypeProvider>();
  const origin = async (r: FastifyRequest, p: FastifyReply) => {
    if (!(await enforceOriginCheck(r, p))) return p;
  };
  const budget = (write: boolean) => async (r: FastifyRequest, p: FastifyReply) => {
    if (
      !(await enforceRateLimit(r, p, write ? "res:write" : "res:read", r.authContext!.userId, {
        windowSeconds: config.RESOURCE_RATE_LIMIT_WINDOW_SECONDS,
        max: write ? config.RESOURCE_RATE_LIMIT_WRITE_MAX : config.RESOURCE_RATE_LIMIT_READ_MAX,
      }))
    )
      return p;
  };
  const read = [requireVerifiedAuth, budget(false)],
    write = [origin, requireVerifiedAuth, budget(true)];
  const tags = ["Organisation"];
  for (const kind of ["categories", "tags"] as const) {
    const base = "/api/" + kind;
    const key = kind === "tags" ? "tagId" : "categoryId";
    const path = base + "/:" + key;
    const params = z.strictObject({ [key]: z.uuid() });
    const name = nameSchema(kind);
    const quota =
      kind === "categories" ? config.CATEGORY_QUOTA_PER_USER : config.TAG_QUOTA_PER_USER;
    api.post(
      base,
      {
        preHandler: write,
        schema: {
          tags,
          summary: "Create an owned entry in " + kind,
          body: z.strictObject({ name }),
          response: { ...errors, 201: dictionaryResponse },
        },
      },
      async (r, p) => {
        const row = await changeDictionary(pool, r.authContext!.userId, kind, {
          op: "create",
          name: r.body.name,
          quota,
        });
        return p.code(201).send(entry(row!));
      },
    );
    const listDictionaryQuerySchema = z
      .object({
        limit: listResourcesQuerySchema.shape.limit,
        cursor: listResourcesQuerySchema.shape.cursor,
      })
      .strict();

    api.get(
      base,
      {
        preHandler: read,
        schema: {
          tags,
          summary: "List owned " + kind + " newest first",
          querystring: listDictionaryQuerySchema,
          response: {
            ...errors,
            200: z.object({
              items: z.array(dictionaryResponse),
              nextCursor: z.string().nullable(),
            }),
          },
        },
      },
      async (r, p) => {
        const cursor = r.query.cursor ? decodeDictionaryCursor(r.query.cursor) : undefined;
        if (cursor === null) throw new OrganisationError(400, "INVALID_CURSOR");
        const page = await readDictionary(pool, r.authContext!.userId, kind, r.query.limit, cursor);
        return p.code(200).send({ ...page, items: page.items.map(entry) });
      },
    );
    api.get(
      path,
      {
        preHandler: read,
        schema: {
          tags,
          params,
          summary: "Retrieve one owned entry",
          response: { ...errors, 200: dictionaryResponse },
        },
      },
      async (r, p) => {
        const page = await readDictionary(
          pool,
          r.authContext!.userId,
          kind,
          1,
          undefined,
          r.params[key]!,
        );
        return p.code(200).send(entry(page.items[0]!));
      },
    );
    api.patch(
      path,
      {
        preHandler: write,
        schema: {
          tags,
          params,
          summary: "Rename at expectedVersion",
          body: z.strictObject({ name, expectedVersion: z.int().positive() }),
          response: { ...errors, 200: dictionaryResponse },
        },
      },
      async (r, p) => {
        const row = await changeDictionary(pool, r.authContext!.userId, kind, {
          op: "rename",
          id: r.params[key]!,
          ...r.body,
        });
        return p.code(200).send(entry(row!));
      },
    );
    api.delete(
      path,
      {
        preHandler: write,
        schema: {
          tags,
          params,
          summary: "Unassign and delete, returning 204 even if absent",
          response: { ...errors, 204: z.undefined() },
        },
      },
      async (r, p) => {
        await changeDictionary(pool, r.authContext!.userId, kind, {
          op: "delete",
          id: r.params[key]!,
        });
        return p.code(204).send();
      },
    );
  }
  api.post(
    "/api/resources/bulk",
    {
      preHandler: write,
      schema: {
        tags,
        summary: "Atomically change 1–50 distinct owned resources at expected versions",
        description:
          "Requires verified cookie and trusted origin. No retries. Stale versions conflict and replayed deletes return 404.",
        body: bulkRequest,
        response: { ...errors, 200: bulkResponse },
      },
    },
    async (r, p) => {
      const user = r.authContext!.userId;
      if (
        !(await enforceRateLimit(r, p, "res:bulk", user, {
          windowSeconds: 60,
          max: config.BULK_WRITE_MAX,
        }))
      )
        return;
      return p.code(200).send(await bulkResources(pool, user, r.body));
    },
  );
}
