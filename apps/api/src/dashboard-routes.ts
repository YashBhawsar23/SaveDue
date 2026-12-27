import { getDashboardSnapshot } from "@saved-resources/database";
import { dashboardResponseSchema, errorResponseSchema } from "@saved-resources/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { RegisterResourceRoutesOptions } from "./resources-routes.js";

function setNoStore(reply: FastifyReply): void {
  reply.header("cache-control", "no-store");
  reply.header("pragma", "no-cache");
}

/**
 * Registers the owner-scoped Stage 13 dashboard aggregation endpoint.
 * Strictly read-only: zero writes, zero locks, zero outbound calls, zero job enqueues.
 */
export function registerDashboardRoutes(
  app: FastifyInstance,
  options: RegisterResourceRoutesOptions & { serverAiAvailable?: boolean },
): void {
  const { config, databasePool, requireVerifiedAuth, enforceRateLimit } = options;
  const serverAiAvailable =
    options.serverAiAvailable ??
    (config.NODE_ENV === "production" || config.AI_ENRICHMENT_CONFIGURED
      ? config.AI_ENRICHMENT_ENABLED
      : process.env.AI_ENRICHMENT_ENABLED === "true");
  const typed = app.withTypeProvider<ZodTypeProvider>();

  const readRule = {
    windowSeconds: config.RESOURCE_RATE_LIMIT_WINDOW_SECONDS,
    max: config.RESOURCE_RATE_LIMIT_READ_MAX,
  };

  typed.get(
    "/api/dashboard",
    {
      preHandler: [requireVerifiedAuth],
      schema: {
        tags: ["Dashboard"],
        summary: "Load owner-scoped dashboard summary counts and bounded previews",
        description:
          "Returns a consistent read-only snapshot of active/archived/progress/favourite/reminder/processing/notification counts plus bounded previews (up to 5 items per section). Never returns private notes, extracted article bodies, raw AI payloads, or background job metadata.",
        response: {
          200: dashboardResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          409: errorResponseSchema,
          429: errorResponseSchema,
          503: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      setNoStore(reply);
      const auth = request.authContext!;
      if (!(await enforceRateLimit(request, reply, "res:read", auth.userId, readRule))) {
        return;
      }

      const snapshot = await getDashboardSnapshot(databasePool!, auth.userId, {
        serverAiAvailable,
      });
      return reply.status(200).send(snapshot);
    },
  );
}
