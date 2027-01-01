import { OrganisationError } from "@saved-resources/database";
import { randomUUID } from "node:crypto";
import {
  buildRateLimitKey,
  changeCredentialPasswordTransactionally,
  checkAndIncrementRateLimit,
  checkDatabaseReadiness,
  cleanupExpiredAuthRecords,
  cleanupExpiredRateLimits,
  deleteUserAccountTransactionally,
  findResetVerificationOwner,
  getCredentialPasswordHash,
  getOrCreateUserPreferences,
  getUserProfileById,
  hashResetTokenIdentifier,
  listActiveUserSessions,
  rehashCredentialPasswordIfMatches,
  resetCredentialPasswordTransactionally,
  revokeOtherUserSessions,
  revokeUserSessionById,
  updateUserDisplayName,
  updateUserTimezone,
  type DatabaseReadinessResult,
  type ExpectedOwnerDatabaseIdentity,
} from "@saved-resources/database";
import {
  APP_WORKING_NAME,
  buildPasswordChangedTemplate,
  EXPECTED_SESSION_ID_HEADER,
  EXPECTED_USER_ID_HEADER,
  SESSION_CONTEXT_MISMATCH_CODE,
  changePasswordRequestSchema,
  deleteAccountRequestSchema,
  deleteAccountResponseSchema,
  errorResponseSchema,
  healthResponseSchema,
  isValidEmailFormat,
  meResponseSchema,
  normalizeEmail,
  notReadyResponseSchema,
  readyResponseSchema,
  revokeOthersResponseSchema,
  sessionListResponseSchema,
  sessionRevokeParamsSchema,
  simpleStatusResponseSchema,
  updateProfileSchema,
  validateDisplayName,
  validatePasswordPolicy,
} from "@saved-resources/shared";
import {
  sanitizeRequestPathForLog,
  stripUrlQuery,
  toSafeErrorMeta,
} from "@saved-resources/shared/logging";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import { fromNodeHeaders } from "better-auth/node";
import Fastify, {
  LogController,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
} from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "fastify-type-provider-zod";
import type { Pool } from "pg";
import { AuthOverloadError, AuthWorkLimiter } from "./auth-limiter.js";
import {
  applyAuthSecurityHeaders,
  buildTrustedAuthUrl,
  clearAuthCookies,
  getTrustedClientIp,
  hashPassword,
  matchCanonicalAuthRoute,
  needsPasswordRehash,
  projectSafeAuthResponse,
  sanitizeAuthCallbackUrl,
  sanitizeRedirectLocationHeader,
  validateRequestOrigin,
  verifyPassword,
} from "./auth-security.js";
import {
  createAuthInstance,
  DISABLED_NATIVE_AUTH_PATHS,
  signInVerificationStorage,
  type AppAuth,
  type SignInVerificationStore,
} from "./auth.js";
import type { ApiConfig } from "./config.js";
import { createEmailAdapter, type AuthEmailAdapter } from "./email.js";
import { createApiMetricsCollector } from "./metrics.js";
import { isOwnerIdentity, registerOwnerRoutes } from "./owner-routes.js";
import { registerResourceRoutes } from "./resources-routes.js";
import { registerStaticWeb, resolveDefaultWebDistDir } from "./static-web.js";
import {
  registerWorkerDispatchRoutes,
  type RegisterWorkerDispatchOptions,
} from "./worker-dispatch.js";

export interface AuthenticatedContext {
  userId: string;
  email: string;
  emailVerified: boolean;
  sessionId: string;
  sessionCreatedAt: Date;
  sessionUpdatedAt: Date;
  sessionExpiresAt: Date;
}

declare module "fastify" {
  interface FastifyRequest {
    authContext?: AuthenticatedContext;
  }
}

export interface BuildAppOptions {
  logger?: FastifyServerOptions["logger"];
  disableRequestLogging?: boolean;
  databasePool?: Pool;
  workerPool?: Pool;
  ownerPool?: Pool;
  expectedOwnerIdentity?: ExpectedOwnerDatabaseIdentity;
  readinessTimeoutMs?: number;
  readinessCheck?: () => Promise<DatabaseReadinessResult>;
  enableDocs?: boolean;
  emailAdapter?: AuthEmailAdapter;
  authInstance?: AppAuth;
  authWorkLimiter?: AuthWorkLimiter;
  workerDispatch?: Pick<
    RegisterWorkerDispatchOptions,
    "runWorkerFn" | "inspectQueueFn" | "sourceEnv" | "workerEntryPath" | "nowMs"
  >;
}

const REDACTED_LOG_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  "req.headers['set-cookie']",
  "req.headers['x-api-key']",
  "req.headers['x-sr-client-ip']",
  "req.headers['x-sr-expected-user-id']",
  "req.headers['x-sr-expected-session-id']",
  "res.headers['set-cookie']",
  "res.headers.location",
];

const DB_UNAVAILABLE_CODES = new Set([
  "ECONNREFUSED",
  "ETIMEDOUT",
  "ECONNRESET",
  "57P01",
  "57P02",
  "57P03",
  "08000",
  "08003",
  "08006",
]);

const GENERIC_REGISTRATION_RESPONSE = {
  status: true,
  message:
    "Check your inbox for a verification link to activate your account. If an account already exists for this email address, try signing in or resetting your password.",
};

const GENERIC_BETA_REGISTRATION_RESPONSE = {
  status: true,
  message:
    "Registration is currently restricted to authorised private-beta accounts. If this email address is eligible, check your inbox for a verification link to activate your account.",
};

const GENERIC_RESET_RESPONSE = {
  status: true,
  message: "If this email exists in our system, check your email for the reset link.",
};

const PRODUCTION_HTML_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

function isBetaEmailAllowed(email: string, config: ApiConfig): boolean {
  if (!config.BETA_ALLOWLIST_ENABLED) return true;
  return config.BETA_ALLOWED_EMAILS.has(normalizeEmail(email));
}

/**
 * Builds the Fastify API application without binding a network port.
 */
export async function buildApp(
  config: ApiConfig,
  options: BuildAppOptions = {},
): Promise<FastifyInstance> {
  const defaultLogger = {
    level: config.LOG_LEVEL,
    redact: { paths: REDACTED_LOG_PATHS, censor: "[REDACTED]" },
    serializers: {
      req(request: FastifyRequest) {
        return {
          method: request.method,
          path: sanitizeRequestPathForLog(request.url),
          remoteAddress: getTrustedClientIp(request, config),
        };
      },
      res(reply: { statusCode?: number }) {
        return {
          statusCode: reply.statusCode ?? 0,
        };
      },
    },
  };

  const logger =
    typeof options.logger === "boolean"
      ? options.logger
      : options.logger !== undefined
        ? { ...defaultLogger, ...options.logger }
        : defaultLogger;

  const enableDocs = options.enableDocs ?? config.API_DOCS_ENABLED;
  const isProduction = config.NODE_ENV === "production";
  const absoluteMaxLifetimeMs = config.SESSION_ABSOLUTE_MAX_SECONDS * 1000;

  const authWorkLimiter =
    options.authWorkLimiter ??
    new AuthWorkLimiter(config.AUTH_HASH_CONCURRENCY_MAX, config.AUTH_HASH_QUEUE_MAX);

  const app = Fastify({
    logger,
    genReqId: () => randomUUID(),
    bodyLimit: 256 * 1024,
    // Proxy IP parsing is handled strictly via CIDR-verified right-to-left
    // resolution in `getTrustedClientIp` so Fastify never trusts spoofed XFF.
    trustProxy: false,
    logController: new LogController({
      disableRequestLogging: options.disableRequestLogging ?? config.NODE_ENV === "test",
    }),
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  const metrics = createApiMetricsCollector();
  const requestStartTimes = new WeakMap<FastifyRequest, number>();

  app.addHook("onRequest", async (request) => {
    requestStartTimes.set(request, performance.now());
    metrics.onRequestStart();
  });

  app.addHook("onResponse", async (request, reply) => {
    const start = requestStartTimes.get(request);
    const durationMs = start !== undefined ? performance.now() - start : 0;
    metrics.onRequestFinish(reply.statusCode, durationMs);
  });

  app.addHook("onSend", async (request, reply, payload) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("x-frame-options", "DENY");
    reply.header("referrer-policy", "no-referrer");
    reply.header(
      "permissions-policy",
      "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
    );
    if (isProduction) {
      reply.header("strict-transport-security", "max-age=31536000; includeSubDomains");
    }
    const pathname = stripUrlQuery(request.url);
    const isApiRoute = pathname === "/api" || pathname.startsWith("/api/");
    const isInternalRoute = pathname === "/internal" || pathname.startsWith("/internal/");
    const isDocsRoute = pathname.startsWith("/docs") || pathname === "/openapi.json";
    const isOpsRoute = pathname === "/health" || pathname === "/ready";
    if (isApiRoute) {
      applyAuthSecurityHeaders(reply);
      reply.header("x-robots-tag", "noindex, nofollow");
    } else if (isInternalRoute) {
      reply.header("cache-control", "no-store");
      reply.header("x-robots-tag", "noindex, nofollow");
    } else if (isDocsRoute || isOpsRoute) {
      reply.header("x-robots-tag", "noindex, nofollow");
    } else {
      reply.header("content-security-policy", PRODUCTION_HTML_CSP);
      if (pathname === "/offline.html") {
        reply.header("x-robots-tag", "noindex, nofollow");
      }
    }
    return payload;
  });

  if (enableDocs) {
    await app.register(swagger, {
      openapi: {
        info: {
          title: `${APP_WORKING_NAME} API (Working Title)`,
          description:
            "Stage 05 resource organisation, authentication, account management, and PostgreSQL foundation API. Native Better Auth routes under /api/auth/* are documented separately in docs/architecture/authentication.md. Authenticated browser clients may optionally send non-secret `x-sr-expected-user-id` and `x-sr-expected-session-id` headers on protected endpoints; mismatched contexts are rejected with HTTP 409 `SESSION_CONTEXT_MISMATCH` before reading/writing private data (these headers never grant authentication or authorisation).",
          version: "0.5.0",
        },
        tags: [
          { name: "Operations", description: "Process liveness and database readiness" },
          { name: "Account", description: "Authenticated self-scoped profile and lifecycle" },
          { name: "Sessions", description: "Safe active session listing and revocation" },
          {
            name: "Resources",
            description:
              "Save-first owner-scoped link and resource management (including optional organisation fields and private notes)",
          },
          {
            name: "Organisation",
            description:
              "Owner-scoped categories, tags, and atomic bulk resource organisation operations",
          },
          {
            name: "Owner",
            description:
              "Disabled-by-default, strictly read-only owner account metrics and bounded directory",
          },
        ],
      },
      transform: jsonSchemaTransform,
    });

    await app.register(swaggerUi, {
      routePrefix: "/docs",
    });

    app.get(
      "/openapi.json",
      {
        schema: {
          hide: true,
        },
      },
      async () => {
        return app.swagger();
      },
    );
  }

  const databasePool = options.databasePool;
  const emailAdapter =
    options.emailAdapter ??
    (databasePool && config.BETTER_AUTH_SECRET
      ? createEmailAdapter({
          nodeEnv: config.NODE_ENV,
          mode: config.EMAIL_TRANSPORT,
          ...(config.EMAIL_OUTBOX_DIR ? { outboxDir: config.EMAIL_OUTBOX_DIR } : {}),
          ...(config.BREVO_API_KEY ? { brevoApiKey: config.BREVO_API_KEY } : {}),
          ...(config.EMAIL_FROM_ADDRESS ? { fromAddress: config.EMAIL_FROM_ADDRESS } : {}),
          fromName: config.EMAIL_FROM_NAME,
          requestTimeoutMs: config.EMAIL_REQUEST_TIMEOUT_MS,
        })
      : undefined);

  const auth =
    options.authInstance ??
    (databasePool && config.BETTER_AUTH_SECRET && emailAdapter
      ? createAuthInstance({
          config,
          pool: databasePool,
          emailAdapter,
          onSecurityEvent: (event, meta) => {
            app.log.info({ event, ...meta }, "Auth security event");
          },
        })
      : undefined);

  const enforceRateLimit = async (
    request: FastifyRequest,
    reply: FastifyReply,
    scope: string,
    identifier: string,
    rule: { windowSeconds: number; max: number },
  ): Promise<boolean> => {
    if (!config.AUTH_RATE_LIMIT_ENABLED || !databasePool) {
      return true;
    }
    const key = buildRateLimitKey(scope, identifier);
    const decision = await checkAndIncrementRateLimit(databasePool, key, rule);
    if (!decision.allowed) {
      request.log.warn({ requestId: request.id, scope }, "Rate limit exceeded");
      reply.header("retry-after", String(decision.retryAfterSeconds));
      await reply.status(429).send({
        error: {
          code: "RATE_LIMITED",
          message: "Too many requests. Please try again later.",
        },
        requestId: request.id,
      });
      return false;
    }
    return true;
  };

  const enforceOriginCheck = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<boolean> => {
    const check = validateRequestOrigin(request, config.TRUSTED_ORIGINS);
    if (!check.ok) {
      request.log.warn(
        {
          requestId: request.id,
          reason: check.reason,
          path: sanitizeRequestPathForLog(request.url),
        },
        "Rejected request failing origin/CSRF policy",
      );
      await reply.status(403).send({
        error: {
          code: "FORBIDDEN_ORIGIN",
          message: "Request origin is not permitted.",
        },
        requestId: request.id,
      });
      return false;
    }
    return true;
  };

  const sendOverloadReply = (
    request: FastifyRequest,
    reply: FastifyReply,
    err: AuthOverloadError,
  ) => {
    request.log.warn({ requestId: request.id, event: "auth.work_overloaded" }, "Auth overload");
    reply.header("retry-after", String(err.retryAfterSeconds));
    return reply.status(503).send({
      error: {
        code: "AUTH_BUSY",
        message: "Authentication service is temporarily busy. Please retry shortly.",
      },
      requestId: request.id,
    });
  };

  /**
   * Reusable server-side authentication & email-verification preHandler.
   * Calls `auth.api.getSession` with `returnHeaders: true` and forwards
   * renewal `Set-Cookie` headers ONLY after verifying the session is valid,
   * within absolute max lifetime, and email-verified.
   */
  const requireVerifiedAuth = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> => {
    if (!auth || !databasePool) {
      return reply.status(503).send({
        error: {
          code: "SERVICE_UNAVAILABLE",
          message: "Authentication service is temporarily unavailable",
        },
        requestId: request.id,
      });
    }

    const sessionCall = await auth.api.getSession({
      headers: fromNodeHeaders(request.headers),
      returnHeaders: true,
    });
    const sessionResult = sessionCall.response;

    if (!sessionResult?.user || !sessionResult.session) {
      return reply.status(401).send({
        error: {
          code: "UNAUTHORIZED",
          message: "Authentication required",
        },
        requestId: request.id,
      });
    }

    const createdAt = new Date(sessionResult.session.createdAt);
    const expiresAt = new Date(sessionResult.session.expiresAt);
    const updatedAt = new Date(sessionResult.session.updatedAt);

    // Enforce hard absolute session lifetime; never forward renewal cookies on expired session.
    if (
      Date.now() - createdAt.getTime() >= absoluteMaxLifetimeMs ||
      expiresAt.getTime() <= Date.now()
    ) {
      await revokeUserSessionById(databasePool, sessionResult.user.id, sessionResult.session.id);
      clearAuthCookies(reply, isProduction);
      return reply.status(401).send({
        error: {
          code: "SESSION_EXPIRED",
          message: "Your session has expired. Please sign in again.",
        },
        requestId: request.id,
      });
    }

    if (!sessionResult.user.emailVerified) {
      return reply.status(403).send({
        error: {
          code: "EMAIL_NOT_VERIFIED",
          message: "Please verify your email address before accessing this resource.",
        },
        requestId: request.id,
      });
    }

    // Enforce restricted private-beta allowlist on existing sessions so removed
    // or unauthorised accounts immediately lose access to protected resources.
    if (!isBetaEmailAllowed(sessionResult.user.email, config)) {
      await revokeUserSessionById(databasePool, sessionResult.user.id, sessionResult.session.id);
      clearAuthCookies(reply, isProduction);
      request.log.info(
        {
          requestId: request.id,
          userId: sessionResult.user.id,
          event: "auth.beta_access_restricted",
        },
        "Auth security event",
      );
      return reply.status(403).send({
        error: {
          code: "BETA_ACCESS_RESTRICTED",
          message: "Access to this private beta is restricted to authorised accounts.",
        },
        requestId: request.id,
      });
    }

    // Optional expected-context consistency check (never grants auth/authz).
    // Prevents a stale browser tab from reading or mutating data after a
    // shared-cookie session change in another tab.
    const rawExpectedUser = request.headers[EXPECTED_USER_ID_HEADER];
    const rawExpectedSession = request.headers[EXPECTED_SESSION_ID_HEADER];
    if (rawExpectedUser !== undefined || rawExpectedSession !== undefined) {
      const expectedUserOk =
        rawExpectedUser === undefined ||
        (typeof rawExpectedUser === "string" &&
          rawExpectedUser.length > 0 &&
          rawExpectedUser === sessionResult.user.id);
      const expectedSessionOk =
        rawExpectedSession === undefined ||
        (typeof rawExpectedSession === "string" &&
          rawExpectedSession.length > 0 &&
          rawExpectedSession === sessionResult.session.id);

      if (!expectedUserOk || !expectedSessionOk) {
        request.log.info(
          { requestId: request.id, event: "auth.session_context_mismatch" },
          "Rejected request with mismatched expected session context",
        );
        return reply.status(409).send({
          error: {
            code: SESSION_CONTEXT_MISMATCH_CODE,
            message: "Your active session changed in another tab. Please reload to continue.",
          },
          requestId: request.id,
        });
      }
    }

    // Forward Better Auth session-renewal Set-Cookie headers ONLY for valid verified sessions.
    const renewedCookies = sessionCall.headers?.getSetCookie() ?? [];
    if (renewedCookies.length > 0) {
      reply.header("set-cookie", renewedCookies);
    }

    request.authContext = {
      userId: sessionResult.user.id,
      email: sessionResult.user.email,
      emailVerified: sessionResult.user.emailVerified,
      sessionId: sessionResult.session.id,
      sessionCreatedAt: createdAt,
      sessionUpdatedAt: updatedAt,
      sessionExpiresAt: expiresAt,
    };
  };

  // --- Operations endpoints ---
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    "/health",
    {
      schema: {
        tags: ["Operations"],
        summary: "API liveness probe",
        description:
          "Indicates whether the API process is running (independent of database state).",
        response: {
          200: healthResponseSchema,
        },
      },
    },
    async () => {
      return {
        status: "ok" as const,
        service: "api" as const,
      };
    },
  );

  const runReadinessCheck =
    options.readinessCheck ??
    (() =>
      checkDatabaseReadiness(options.databasePool, {
        timeoutMs: options.readinessTimeoutMs ?? 2000,
      }));

  typed.get(
    "/ready",
    {
      schema: {
        tags: ["Operations"],
        summary: "API readiness probe",
        description: "Verifies database connectivity and required Stage 05 schema migration state.",
        response: {
          200: readyResponseSchema,
          503: notReadyResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const result = await runReadinessCheck();
      if (result.ready) {
        return reply.status(200).send({
          status: "ready" as const,
          service: "api" as const,
        });
      }

      request.log.warn(
        {
          requestId: request.id,
          reason: result.reason,
        },
        "API readiness check failed",
      );

      return reply.status(503).send({
        status: "not_ready" as const,
        service: "api" as const,
      });
    },
  );

  // --- Canonical allowlisted Better Auth dispatch (`/api/auth/*`) ---
  const disabledPathSet = new Set<string>(DISABLED_NATIVE_AUTH_PATHS);

  app.route({
    method: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    url: "/api/auth/*",
    schema: {
      hide: true,
    },
    async handler(request, reply) {
      applyAuthSecurityHeaders(reply);

      if (!auth || !databasePool) {
        return reply.status(503).send({
          error: {
            code: "SERVICE_UNAVAILABLE",
            message: "Authentication service is temporarily unavailable",
          },
          requestId: request.id,
        });
      }

      // Default-deny canonical route & method allowlist using raw wire URL
      // (rejects unknown, disabled, encoded, dot-segment, trailing-slash, and
      // malformed paths before Better Auth — even if a router normalises request.url).
      const match = matchCanonicalAuthRoute(request.method, request.raw.url ?? request.url);
      if (match.kind === "denied") {
        request.log.info(
          {
            requestId: request.id,
            reason: match.reason,
            path: sanitizeRequestPathForLog(request.url),
          },
          "Blocked non-allowlisted auth route",
        );
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Route not found" },
          requestId: request.id,
        });
      }
      if (match.kind === "method_not_allowed") {
        reply.header("allow", match.allow);
        return reply.status(405).send({
          error: { code: "METHOD_NOT_ALLOWED", message: "Method not allowed" },
          requestId: request.id,
        });
      }
      if (disabledPathSet.has(match.route)) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Route not found" },
          requestId: request.id,
        });
      }

      if (!(await enforceOriginCheck(request, reply))) {
        return;
      }

      const clientIp = getTrustedClientIp(request, config);
      const { route, method } = match;
      const bodyObj =
        request.body && typeof request.body === "object" && !Array.isArray(request.body)
          ? ({ ...(request.body as Record<string, unknown>) } as Record<string, unknown>)
          : undefined;

      let requiresHashLimiter = false;

      if (route === "/sign-out") {
        // Optional expected-context consistency check (never grants auth/authz).
        // Prevents a stale tab or delayed retry from revoking a newer shared-cookie session.
        const rawExpectedUser = request.headers[EXPECTED_USER_ID_HEADER];
        const rawExpectedSession = request.headers[EXPECTED_SESSION_ID_HEADER];
        if (rawExpectedUser !== undefined || rawExpectedSession !== undefined) {
          const sessionCall = await auth.api.getSession({
            headers: fromNodeHeaders(request.headers),
            returnHeaders: true,
          });
          const activeSession = sessionCall.response;
          if (activeSession?.user && activeSession?.session) {
            const expectedUserOk =
              rawExpectedUser === undefined ||
              (typeof rawExpectedUser === "string" &&
                rawExpectedUser.length > 0 &&
                rawExpectedUser === activeSession.user.id);
            const expectedSessionOk =
              rawExpectedSession === undefined ||
              (typeof rawExpectedSession === "string" &&
                rawExpectedSession.length > 0 &&
                rawExpectedSession === activeSession.session.id);

            if (!expectedUserOk || !expectedSessionOk) {
              request.log.info(
                { requestId: request.id, event: "auth.signout_context_mismatch" },
                "Rejected sign-out request with mismatched expected session context",
              );
              return reply.status(409).send({
                error: {
                  code: SESSION_CONTEXT_MISMATCH_CODE,
                  message:
                    "Your active session changed in another tab. Sign-out was cancelled to protect the newer session.",
                },
                requestId: request.id,
              });
            }
          }
        }
      }

      if (route === "/sign-up/email") {
        if (
          !(await enforceRateLimit(request, reply, "auth:signup:ip", clientIp, {
            windowSeconds: 3600,
            max: config.AUTH_RATE_LIMIT_REGISTER_MAX,
          }))
        ) {
          return;
        }
        const nameRes = validateDisplayName(typeof bodyObj?.name === "string" ? bodyObj.name : "");
        if (!nameRes.valid) {
          return reply.status(400).send({
            error: { code: "VALIDATION_ERROR", message: nameRes.error },
            requestId: request.id,
          });
        }
        const rawEmail = typeof bodyObj?.email === "string" ? bodyObj.email : "";
        if (!isValidEmailFormat(rawEmail)) {
          return reply.status(400).send({
            error: { code: "VALIDATION_ERROR", message: "Please enter a valid email address." },
            requestId: request.id,
          });
        }
        const pwRes = validatePasswordPolicy(
          typeof bodyObj?.password === "string" ? bodyObj.password : "",
        );
        if (!pwRes.valid) {
          return reply.status(400).send({
            error: { code: "VALIDATION_ERROR", message: pwRes.error },
            requestId: request.id,
          });
        }
        const normalizedSignupEmail = normalizeEmail(rawEmail);
        if (!isBetaEmailAllowed(normalizedSignupEmail, config)) {
          request.log.info(
            { requestId: request.id, event: "auth.beta_signup_restricted" },
            "Auth security event",
          );
          return reply.status(200).send(GENERIC_BETA_REGISTRATION_RESPONSE);
        }
        if (bodyObj) {
          bodyObj.name = nameRes.value;
          bodyObj.email = normalizedSignupEmail;
          bodyObj.callbackURL = sanitizeAuthCallbackUrl(
            typeof bodyObj.callbackURL === "string"
              ? bodyObj.callbackURL
              : "/verify-email?verified=true",
            config.APP_PUBLIC_ORIGIN,
            "/verify-email?verified=true",
          );
          delete bodyObj.emailVerified;
          delete bodyObj.role;
          delete bodyObj.id;
          delete bodyObj.rememberMe;
        }
        requiresHashLimiter = true;
      } else if (route === "/sign-in/email") {
        const rawEmail = typeof bodyObj?.email === "string" ? normalizeEmail(bodyObj.email) : "";
        if (
          !(await enforceRateLimit(request, reply, "auth:signin:ip", clientIp, {
            windowSeconds: config.AUTH_RATE_LIMIT_WINDOW_SECONDS,
            max: config.AUTH_RATE_LIMIT_SIGN_IN_MAX,
          }))
        ) {
          return;
        }
        if (
          rawEmail &&
          !(await enforceRateLimit(request, reply, "auth:signin:acct", rawEmail, {
            windowSeconds: config.AUTH_RATE_LIMIT_WINDOW_SECONDS,
            max: config.AUTH_RATE_LIMIT_SIGN_IN_MAX,
          }))
        ) {
          return;
        }
        // Fail closed before scrypt password hashing for disallowed private-beta emails.
        if (rawEmail && !isBetaEmailAllowed(rawEmail, config)) {
          request.log.info(
            { requestId: request.id, event: "auth.beta_signin_restricted" },
            "Auth security event",
          );
          return reply.status(401).send({
            error: {
              code: "INVALID_CREDENTIALS",
              message: "Invalid email address or password.",
            },
            requestId: request.id,
          });
        }
        if (bodyObj && rawEmail) {
          bodyObj.email = rawEmail;
          // JSON sign-in endpoint never redirects; strip client-supplied callbackURL.
          delete bodyObj.callbackURL;
        }
        requiresHashLimiter = true;
      } else if (route === "/send-verification-email") {
        const rawEmail = typeof bodyObj?.email === "string" ? normalizeEmail(bodyObj.email) : "";
        if (
          !(await enforceRateLimit(request, reply, "auth:verify-resend:ip", clientIp, {
            windowSeconds: 3600,
            max: config.AUTH_RATE_LIMIT_EMAIL_MAX * 2,
          }))
        ) {
          return;
        }
        if (
          rawEmail &&
          !(await enforceRateLimit(request, reply, "auth:verify-resend:acct", rawEmail, {
            windowSeconds: 3600,
            max: config.AUTH_RATE_LIMIT_EMAIL_MAX,
          }))
        ) {
          return;
        }
        // Prevent unauthorised resend requests from triggering external emails.
        if (rawEmail && !isBetaEmailAllowed(rawEmail, config)) {
          request.log.info(
            { requestId: request.id, event: "auth.beta_verify_resend_restricted" },
            "Auth security event",
          );
          return reply.status(200).send({ status: true });
        }
        if (bodyObj && rawEmail) {
          bodyObj.email = rawEmail;
          bodyObj.callbackURL = sanitizeAuthCallbackUrl(
            typeof bodyObj.callbackURL === "string"
              ? bodyObj.callbackURL
              : "/verify-email?verified=true",
            config.APP_PUBLIC_ORIGIN,
            "/verify-email?verified=true",
          );
        }
      } else if (route === "/request-password-reset") {
        const rawEmail = typeof bodyObj?.email === "string" ? normalizeEmail(bodyObj.email) : "";
        if (
          !(await enforceRateLimit(request, reply, "auth:pw-reset-req:ip", clientIp, {
            windowSeconds: 3600,
            max: config.AUTH_RATE_LIMIT_EMAIL_MAX * 2,
          }))
        ) {
          return;
        }
        if (
          rawEmail &&
          !(await enforceRateLimit(request, reply, "auth:pw-reset-req:acct", rawEmail, {
            windowSeconds: 3600,
            max: config.AUTH_RATE_LIMIT_EMAIL_MAX,
          }))
        ) {
          return;
        }
        // Prevent unauthorised recovery requests from triggering external emails.
        if (rawEmail && !isBetaEmailAllowed(rawEmail, config)) {
          request.log.info(
            { requestId: request.id, event: "auth.beta_reset_req_restricted" },
            "Auth security event",
          );
          return reply.status(200).send(GENERIC_RESET_RESPONSE);
        }
        if (bodyObj && rawEmail) {
          bodyObj.email = rawEmail;
          bodyObj.redirectTo = sanitizeAuthCallbackUrl(
            typeof bodyObj.redirectTo === "string" ? bodyObj.redirectTo : "/reset-password",
            config.APP_PUBLIC_ORIGIN,
            "/reset-password",
          );
        }
      } else if (route === "/reset-password") {
        if (
          !(await enforceRateLimit(request, reply, "auth:pw-reset:ip", clientIp, {
            windowSeconds: config.AUTH_RATE_LIMIT_WINDOW_SECONDS,
            max: config.AUTH_RATE_LIMIT_SIGN_IN_MAX,
          }))
        ) {
          return;
        }
        const pwRes = validatePasswordPolicy(
          typeof bodyObj?.newPassword === "string" ? bodyObj.newPassword : "",
        );
        if (!pwRes.valid) {
          return reply.status(400).send({
            error: { code: "VALIDATION_ERROR", message: pwRes.error },
            requestId: request.id,
          });
        }

        // Coordinate password reset directly with the canonical per-user advisory lock
        // (`resetCredentialPasswordTransactionally`) so concurrent password reset,
        // password change, and account deletion can never deadlock (`40P01`).
        const parsedQuery = new URL(request.url, config.API_PUBLIC_ORIGIN).searchParams;
        const rawToken =
          typeof bodyObj?.token === "string" && bodyObj.token.trim() !== ""
            ? bodyObj.token.trim()
            : (parsedQuery.get("token")?.trim() ?? "");
        if (!rawToken) {
          return reply.status(400).send(projectSafeAuthResponse(route, 400, ""));
        }

        const hashedIdentifier = hashResetTokenIdentifier(rawToken);
        const owner = await findResetVerificationOwner(databasePool, hashedIdentifier);
        if (!owner) {
          return reply.status(400).send(projectSafeAuthResponse(route, 400, ""));
        }
        if (config.BETA_ALLOWLIST_ENABLED) {
          const ownerProfile = await getUserProfileById(databasePool, owner.userId);
          if (!ownerProfile || !isBetaEmailAllowed(ownerProfile.email, config)) {
            request.log.info(
              { requestId: request.id, event: "auth.beta_reset_restricted" },
              "Auth security event",
            );
            return reply.status(400).send(projectSafeAuthResponse(route, 400, ""));
          }
        }

        let newHash: string;
        try {
          newHash = await authWorkLimiter.run(() => hashPassword(String(bodyObj!.newPassword)));
        } catch (err) {
          if (err instanceof AuthOverloadError) {
            return sendOverloadReply(request, reply, err);
          }
          throw err;
        }

        const resetResult = await resetCredentialPasswordTransactionally(databasePool, {
          userId: owner.userId,
          hashedIdentifier,
          newPasswordHash: newHash,
        });
        if (!resetResult.ok) {
          return reply.status(400).send(projectSafeAuthResponse(route, 400, ""));
        }

        request.log.info(
          { requestId: request.id, userId: owner.userId, event: "auth.password_reset_completed" },
          "Auth security event",
        );
        return reply.status(200).send({ status: true });
      }

      const url = buildTrustedAuthUrl(request.url, config.API_PUBLIC_ORIGIN);
      if (route === "/verify-email" || route === "/reset-password/:token") {
        const fallback =
          route === "/verify-email" ? "/verify-email?verified=true" : "/reset-password";
        const safeCb = sanitizeAuthCallbackUrl(
          url.searchParams.get("callbackURL"),
          config.APP_PUBLIC_ORIGIN,
          fallback,
        );
        url.searchParams.set("callbackURL", safeCb);
      }

      const headers = fromNodeHeaders(request.headers);
      // Strip all untrusted proxy/forwarding metadata and inject strictly validated client IP.
      headers.delete("x-forwarded-host");
      headers.delete("x-forwarded-for");
      headers.delete("x-forwarded-proto");
      headers.delete("x-real-ip");
      headers.delete("forwarded");
      headers.delete("true-client-ip");
      headers.delete("cf-connecting-ip");
      headers.set("x-sr-client-ip", clientIp);

      const fetchReq = new Request(url.toString(), {
        method,
        headers,
        ...(bodyObj && method !== "GET" && method !== "HEAD"
          ? { body: JSON.stringify(bodyObj) }
          : {}),
      });

      const signInStore: SignInVerificationStore | undefined =
        route === "/sign-in/email" ? {} : undefined;

      let response: Response;
      try {
        const executeHandler = () =>
          signInStore
            ? signInVerificationStorage.run(signInStore, () => auth.handler(fetchReq))
            : auth.handler(fetchReq);
        response = requiresHashLimiter
          ? await authWorkLimiter.run(executeHandler)
          : await executeHandler();

        // Post-insert CAS guard for sign-in: closes the narrow window between
        // `session.create.before` and `INSERT INTO app.sessions` during a
        // concurrent password change/reset or account deletion.
        if (
          route === "/sign-in/email" &&
          response.status === 200 &&
          signInStore?.userId &&
          signInStore.verifiedPasswordHash
        ) {
          const latestHash = await getCredentialPasswordHash(databasePool, signInStore.userId);
          if (!latestHash || latestHash !== signInStore.verifiedPasswordHash) {
            if (signInStore.createdSessionId) {
              await revokeUserSessionById(
                databasePool,
                signInStore.userId,
                signInStore.createdSessionId,
              );
            }
            clearAuthCookies(reply, isProduction);
            request.log.info(
              {
                requestId: request.id,
                userId: signInStore.userId,
                event: "auth.signin_session_reverted_stale_credential",
              },
              "Auth security event",
            );
            return reply.status(401).send({
              error: {
                code: "INVALID_CREDENTIALS",
                message: "Invalid email address or password.",
              },
              requestId: request.id,
            });
          }

          // Transparent compare-and-set upgrade from legacy Better Auth scrypt hash
          // to the current OWASP 32 MiB baseline (outside any lock; never overwrites
          // a concurrent reset or password change).
          if (
            signInStore.verifiedPasswordPlain &&
            needsPasswordRehash(signInStore.verifiedPasswordHash)
          ) {
            try {
              const upgradedHash = await authWorkLimiter.run(() =>
                hashPassword(signInStore.verifiedPasswordPlain!),
              );
              await rehashCredentialPasswordIfMatches(
                databasePool,
                signInStore.userId,
                signInStore.verifiedPasswordHash,
                upgradedHash,
              );
            } catch {
              // Non-fatal: sign-in remains valid; upgrade will retry on next login.
            }
          }
        }
      } catch (err) {
        if (err instanceof AuthOverloadError) {
          return sendOverloadReply(request, reply, err);
        }
        throw err;
      } finally {
        if (signInStore) {
          delete signInStore.verifiedPasswordPlain;
        }
      }

      // Endpoint-specific safe response projections (never expose unexpected fields/tokens).
      if (route === "/sign-up/email") {
        const regResponse = config.BETA_ALLOWLIST_ENABLED
          ? GENERIC_BETA_REGISTRATION_RESPONSE
          : GENERIC_REGISTRATION_RESPONSE;
        const text = await response.text();
        if (response.status >= 200 && response.status < 300) {
          return reply.status(200).send(regResponse);
        }
        if (response.status === 422 || text.includes("USER_ALREADY_EXISTS")) {
          request.log.info(
            { requestId: request.id, event: "auth.signup_conflict_masked" },
            "Auth security event",
          );
          return reply.status(200).send(regResponse);
        }
        return reply
          .status(response.status)
          .send(projectSafeAuthResponse(route, response.status, text));
      }

      if (route === "/request-password-reset" && response.status === 200) {
        return reply.status(200).send(GENERIC_RESET_RESPONSE);
      }

      // Forward ONLY explicitly allowlisted safe response headers.
      const setCookies = response.headers.getSetCookie();
      if (setCookies.length > 0) {
        reply.header("set-cookie", setCookies);
      }
      const contentType = response.headers.get("content-type");
      if (contentType) {
        reply.header("content-type", contentType);
      }
      const retryAfter = response.headers.get("retry-after");
      if (retryAfter && /^\d+$/.test(retryAfter.trim())) {
        reply.header("retry-after", retryAfter.trim());
      }

      reply.status(response.status);
      if (response.status >= 300 && response.status < 400) {
        const safeLocation = sanitizeRedirectLocationHeader(
          response.headers.get("location"),
          config.TRUSTED_ORIGINS,
          config.APP_PUBLIC_ORIGIN,
        );
        if (safeLocation) {
          reply.header("location", safeLocation);
          return reply.send();
        }
        // Fail safely to app root if a downstream redirect target is missing/untrusted.
        reply.header("location", `${config.APP_PUBLIC_ORIGIN}/`);
        return reply.send();
      }

      const rawText = response.body ? await response.text() : "";
      if (route === "/sign-in/email" && response.status === 401) {
        request.log.info(
          { requestId: request.id, event: "auth.signin_failed" },
          "Auth security event",
        );
      }

      return reply.send(projectSafeAuthResponse(route, response.status, rawText));
    },
  });

  // --- Self-scoped authenticated application endpoints ---
  const readRateRule = {
    windowSeconds: config.RESOURCE_RATE_LIMIT_WINDOW_SECONDS,
    max: config.RESOURCE_RATE_LIMIT_READ_MAX,
  };

  typed.get(
    "/api/me",
    {
      preHandler: [requireVerifiedAuth],
      schema: {
        tags: ["Account"],
        summary: "Get current authenticated user profile, preferences, and safe session summary",
        response: {
          200: meResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          429: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const ctx = request.authContext!;
      if (!(await enforceRateLimit(request, reply, "acct:me-read", ctx.userId, readRateRule))) {
        return;
      }
      const [profile, preferences] = await Promise.all([
        getUserProfileById(databasePool!, ctx.userId),
        getOrCreateUserPreferences(databasePool!, ctx.userId),
      ]);

      if (!profile) {
        clearAuthCookies(reply, isProduction);
        return reply.status(401).send({
          error: { code: "UNAUTHORIZED", message: "Authentication required" },
          requestId: request.id,
        });
      }

      return reply.status(200).send({
        user: {
          id: profile.id,
          name: profile.name,
          email: profile.email,
          emailVerified: profile.emailVerified,
          createdAt: profile.createdAt.toISOString(),
          updatedAt: profile.updatedAt.toISOString(),
        },
        preferences: {
          timezone: preferences.timezone,
          updatedAt: preferences.updatedAt.toISOString(),
        },
        session: {
          id: ctx.sessionId,
          createdAt: ctx.sessionCreatedAt.toISOString(),
          updatedAt: ctx.sessionUpdatedAt.toISOString(),
          expiresAt: ctx.sessionExpiresAt.toISOString(),
        },
        isOwner: isOwnerIdentity(config, {
          userId: profile.id,
          email: profile.email,
          emailVerified: profile.emailVerified,
        }),
      });
    },
  );

  typed.patch(
    "/api/me",
    {
      preHandler: [
        async (request, reply) => {
          if (!(await enforceOriginCheck(request, reply))) return;
        },
        requireVerifiedAuth,
      ],
      schema: {
        tags: ["Account"],
        summary: "Update current user display name and/or IANA timezone",
        body: updateProfileSchema,
        response: {
          200: meResponseSchema,
          400: errorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          429: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const ctx = request.authContext!;
      if (
        !(await enforceRateLimit(request, reply, "acct:profile-update", ctx.userId, {
          windowSeconds: 300,
          max: 30,
        }))
      ) {
        return;
      }

      const [updatedProfile, updatedPreferences] = await Promise.all([
        request.body.name !== undefined
          ? updateUserDisplayName(databasePool!, ctx.userId, request.body.name)
          : getUserProfileById(databasePool!, ctx.userId),
        request.body.timezone !== undefined
          ? updateUserTimezone(databasePool!, ctx.userId, request.body.timezone)
          : getOrCreateUserPreferences(databasePool!, ctx.userId),
      ]);

      if (!updatedProfile) {
        clearAuthCookies(reply, isProduction);
        return reply.status(401).send({
          error: { code: "UNAUTHORIZED", message: "Authentication required" },
          requestId: request.id,
        });
      }

      return reply.status(200).send({
        user: {
          id: updatedProfile.id,
          name: updatedProfile.name,
          email: updatedProfile.email,
          emailVerified: updatedProfile.emailVerified,
          createdAt: updatedProfile.createdAt.toISOString(),
          updatedAt: updatedProfile.updatedAt.toISOString(),
        },
        preferences: {
          timezone: updatedPreferences.timezone,
          updatedAt: updatedPreferences.updatedAt.toISOString(),
        },
        session: {
          id: ctx.sessionId,
          createdAt: ctx.sessionCreatedAt.toISOString(),
          updatedAt: ctx.sessionUpdatedAt.toISOString(),
          expiresAt: ctx.sessionExpiresAt.toISOString(),
        },
        isOwner: isOwnerIdentity(config, {
          userId: updatedProfile.id,
          email: updatedProfile.email,
          emailVerified: updatedProfile.emailVerified,
        }),
      });
    },
  );

  typed.get(
    "/api/sessions",
    {
      preHandler: [requireVerifiedAuth],
      schema: {
        tags: ["Sessions"],
        summary: "List active sessions owned by the current user (never exposes tokens)",
        response: {
          200: sessionListResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          429: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const ctx = request.authContext!;
      if (
        !(await enforceRateLimit(request, reply, "acct:sessions-read", ctx.userId, readRateRule))
      ) {
        return;
      }
      const rows = await listActiveUserSessions(databasePool!, ctx.userId, absoluteMaxLifetimeMs);
      return {
        sessions: rows.map((row) => ({
          id: row.id,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
          expiresAt: row.expiresAt.toISOString(),
          userAgent: row.userAgent,
          isCurrent: row.id === ctx.sessionId,
        })),
      };
    },
  );

  typed.delete(
    "/api/sessions/:sessionId",
    {
      preHandler: [
        async (request, reply) => {
          if (!(await enforceOriginCheck(request, reply))) return;
        },
        requireVerifiedAuth,
      ],
      schema: {
        tags: ["Sessions"],
        summary: "Revoke a single active session owned by the current user",
        params: sessionRevokeParamsSchema,
        response: {
          200: simpleStatusResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          404: errorResponseSchema,
          429: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const ctx = request.authContext!;
      if (
        !(await enforceRateLimit(request, reply, "acct:session-revoke", ctx.userId, {
          windowSeconds: 300,
          max: 30,
        }))
      ) {
        return;
      }

      const revoked = await revokeUserSessionById(
        databasePool!,
        ctx.userId,
        request.params.sessionId,
      );
      if (!revoked) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Session not found" },
          requestId: request.id,
        });
      }

      if (request.params.sessionId === ctx.sessionId) {
        clearAuthCookies(reply, isProduction);
      }
      request.log.info(
        { requestId: request.id, userId: ctx.userId, event: "auth.session_revoked" },
        "Auth security event",
      );
      return reply.status(200).send({ status: "ok" as const });
    },
  );

  typed.post(
    "/api/sessions/revoke-others",
    {
      preHandler: [
        async (request, reply) => {
          if (!(await enforceOriginCheck(request, reply))) return;
        },
        requireVerifiedAuth,
      ],
      schema: {
        tags: ["Sessions"],
        summary: "Revoke all active sessions except the current one",
        response: {
          200: revokeOthersResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          429: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const ctx = request.authContext!;
      if (
        !(await enforceRateLimit(request, reply, "acct:session-revoke-others", ctx.userId, {
          windowSeconds: 300,
          max: 15,
        }))
      ) {
        return;
      }

      const revokedCount = await revokeOtherUserSessions(databasePool!, ctx.userId, ctx.sessionId);
      request.log.info(
        {
          requestId: request.id,
          userId: ctx.userId,
          revokedCount,
          event: "auth.other_sessions_revoked",
        },
        "Auth security event",
      );
      return reply.status(200).send({ status: "ok" as const, revokedCount });
    },
  );

  typed.post(
    "/api/account/password",
    {
      preHandler: [
        async (request, reply) => {
          if (!(await enforceOriginCheck(request, reply))) return;
        },
        requireVerifiedAuth,
      ],
      schema: {
        tags: ["Account"],
        summary: "Change password (compare-and-set revalidation; revokes other sessions)",
        body: changePasswordRequestSchema,
        response: {
          200: simpleStatusResponseSchema,
          400: errorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          409: errorResponseSchema,
          429: errorResponseSchema,
          503: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const ctx = request.authContext!;
      if (
        !(await enforceRateLimit(request, reply, "acct:password-change", ctx.userId, {
          windowSeconds: 900,
          max: 10,
        }))
      ) {
        return;
      }

      const expectedHash = await getCredentialPasswordHash(databasePool!, ctx.userId);
      if (!expectedHash) {
        return reply.status(400).send({
          error: {
            code: "INVALID_CREDENTIALS",
            message: "Current password could not be verified.",
          },
          requestId: request.id,
        });
      }

      let validCurrent: boolean;
      let newHash: string;
      try {
        // Perform expensive scrypt hashing outside any DB lock under bounded admission control.
        validCurrent = await authWorkLimiter.run(() =>
          verifyPassword({
            hash: expectedHash,
            password: request.body.currentPassword,
          }),
        );
        if (!validCurrent) {
          request.log.info(
            { requestId: request.id, userId: ctx.userId, event: "auth.password_change_failed" },
            "Auth security event",
          );
          return reply.status(400).send({
            error: {
              code: "INVALID_PASSWORD",
              message: "Current password is incorrect.",
            },
            requestId: request.id,
          });
        }

        if (request.body.newPassword === request.body.currentPassword) {
          return reply.status(400).send({
            error: {
              code: "VALIDATION_ERROR",
              message: "New password must be different from your current password.",
            },
            requestId: request.id,
          });
        }

        newHash = await authWorkLimiter.run(() => hashPassword(request.body.newPassword));
      } catch (err) {
        if (err instanceof AuthOverloadError) {
          return sendOverloadReply(request, reply, err);
        }
        throw err;
      }

      // Compare-and-set transactional mutation: locks user -> account -> session
      // and verifies both password hash and session validity atomically.
      const mutation = await changeCredentialPasswordTransactionally(
        databasePool!,
        ctx.userId,
        expectedHash,
        newHash,
        ctx.sessionId,
        absoluteMaxLifetimeMs,
      );

      if (!mutation.ok) {
        if (mutation.reason === "session_invalid") {
          clearAuthCookies(reply, isProduction);
          return reply.status(401).send({
            error: {
              code: "UNAUTHORIZED",
              message: "Your session is no longer valid. Please sign in again.",
            },
            requestId: request.id,
          });
        }
        return reply.status(409).send({
          error: {
            code: "CREDENTIAL_CONFLICT",
            message: "Your credentials changed concurrently. Please sign in and retry.",
          },
          requestId: request.id,
        });
      }

      // Post-commit notification must NEVER falsely fail an already-committed password change.
      let notificationSent = false;
      if (emailAdapter) {
        try {
          const tpl = buildPasswordChangedTemplate({
            forgotPasswordUrl: new URL("/forgot-password", config.APP_PUBLIC_ORIGIN).toString(),
          });
          await emailAdapter.send({
            kind: "password_changed",
            to: ctx.email,
            subject: tpl.subject,
            text: tpl.text,
            html: tpl.html,
            createdAt: new Date().toISOString(),
          });
          notificationSent = true;
        } catch (emailErr) {
          request.log.warn(
            {
              requestId: request.id,
              userId: ctx.userId,
              event: "auth.password_changed_email_failed",
              ...toSafeErrorMeta(emailErr),
            },
            "Password change committed, but notification email failed",
          );
        }
      }

      request.log.info(
        {
          requestId: request.id,
          userId: ctx.userId,
          notificationSent,
          event: "auth.password_changed",
        },
        "Auth security event",
      );
      return reply.status(200).send({ status: "ok" as const, notificationSent });
    },
  );

  typed.post(
    "/api/account/delete",
    {
      preHandler: [
        async (request, reply) => {
          if (!(await enforceOriginCheck(request, reply))) return;
        },
        requireVerifiedAuth,
      ],
      schema: {
        tags: ["Account"],
        summary: "Permanently delete the current user account (compare-and-set revalidation)",
        body: deleteAccountRequestSchema,
        response: {
          200: deleteAccountResponseSchema,
          400: errorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          409: errorResponseSchema,
          429: errorResponseSchema,
          503: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const ctx = request.authContext!;
      if (
        !(await enforceRateLimit(request, reply, "acct:delete", ctx.userId, {
          windowSeconds: 900,
          max: 5,
        }))
      ) {
        return;
      }

      const expectedHash = await getCredentialPasswordHash(databasePool!, ctx.userId);
      if (!expectedHash) {
        return reply.status(400).send({
          error: {
            code: "INVALID_CREDENTIALS",
            message: "Current password could not be verified.",
          },
          requestId: request.id,
        });
      }

      let validCurrent: boolean;
      try {
        validCurrent = await authWorkLimiter.run(() =>
          verifyPassword({
            hash: expectedHash,
            password: request.body.currentPassword,
          }),
        );
      } catch (err) {
        if (err instanceof AuthOverloadError) {
          return sendOverloadReply(request, reply, err);
        }
        throw err;
      }

      if (!validCurrent) {
        request.log.info(
          { requestId: request.id, userId: ctx.userId, event: "auth.account_delete_denied" },
          "Auth security event",
        );
        return reply.status(400).send({
          error: {
            code: "INVALID_PASSWORD",
            message: "Current password is incorrect.",
          },
          requestId: request.id,
        });
      }

      const mutation = await deleteUserAccountTransactionally(
        databasePool!,
        ctx.userId,
        normalizeEmail(ctx.email),
        expectedHash,
        ctx.sessionId,
        absoluteMaxLifetimeMs,
      );

      if (!mutation.ok) {
        if (mutation.reason === "session_invalid") {
          clearAuthCookies(reply, isProduction);
          return reply.status(401).send({
            error: {
              code: "UNAUTHORIZED",
              message: "Your session is no longer valid. Please sign in again.",
            },
            requestId: request.id,
          });
        }
        return reply.status(409).send({
          error: {
            code: "CREDENTIAL_CONFLICT",
            message: "Your account state changed concurrently. Please sign in and retry.",
          },
          requestId: request.id,
        });
      }

      clearAuthCookies(reply, isProduction);

      request.log.info(
        { requestId: request.id, userId: ctx.userId, event: "auth.account_deleted" },
        "Auth security event",
      );
      return reply.status(200).send({ deleted: true as const });
    },
  );

  // --- Stage 19 / reliability: authenticated worker dispatch, immediate wake-up coordinator & ops metrics (`/internal/*`) ---
  const workerDispatch = registerWorkerDispatchRoutes(app, {
    config,
    metrics,
    ...(options.databasePool ? { databasePool: options.databasePool } : {}),
    ...(options.workerPool ? { workerPool: options.workerPool } : {}),
    ...(options.workerDispatch ?? {}),
  });

  // --- Stage 05 resource organisation endpoints (`/api/resources`) ---
  registerResourceRoutes(app, {
    config,
    databasePool,
    requireVerifiedAuth,
    enforceOriginCheck,
    enforceRateLimit,
    onImmediateWorkerWakeup: (reason) => {
      void workerDispatch.requestImmediateWakeup(reason);
    },
  });

  // --- Stage 17.1 read-only owner administration endpoints (`/api/owner/*`) ---
  registerOwnerRoutes(app, {
    config,
    ownerPool: options.ownerPool,
    expectedOwnerIdentity: options.expectedOwnerIdentity,
    requireVerifiedAuth,
    enforceRateLimit,
  });

  if (config.SERVE_STATIC_WEB) {
    registerStaticWeb(app, {
      webDistDir: config.WEB_DIST_DIR ?? resolveDefaultWebDistDir(),
      nodeEnv: config.NODE_ENV,
      appPublicOrigin: config.APP_PUBLIC_ORIGIN,
    });
  } else {
    app.setNotFoundHandler((request, reply) => {
      return reply.status(404).send(
        errorResponseSchema.parse({
          error: {
            code: "NOT_FOUND",
            message: "Route not found",
          },
          requestId: request.id,
        }),
      );
    });
  }

  app.setErrorHandler((error, request, reply) => {
    const pathname = stripUrlQuery(request.url);
    const sensitive = pathname === "/api" || pathname.startsWith("/api/");
    if (error instanceof OrganisationError)
      return reply.status(error.status).send({
        error: { code: error.reason, message: "Organisation request rejected" },
        requestId: request.id,
      });
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error.code === "55P03" || error.code === "40P01")
    ) {
      request.log.warn(
        { requestId: request.id, event: "organisation.lock_contention", sqlState: error.code },
        "Organisation operation hit temporary lock contention",
      );
      return reply
        .header("retry-after", "1")
        .status(503)
        .send({
          error: { code: "SERVICE_UNAVAILABLE", message: "Temporarily busy" },
          requestId: request.id,
        });
    }
    if (hasZodFastifySchemaValidationErrors(error)) {
      const details = sensitive
        ? []
        : error.validation.map((issue) => ({
            path: issue.instancePath || "(root)",
            message: typeof issue.message === "string" ? issue.message : "Invalid value",
          }));
      return reply.status(400).send({
        error: {
          code: "VALIDATION_ERROR",
          message: "Request validation failed",
          details,
        },
        requestId: request.id,
      });
    }

    const rawCode =
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      typeof error.code === "string"
        ? error.code
        : undefined;

    const statusCode =
      rawCode && DB_UNAVAILABLE_CODES.has(rawCode)
        ? 503
        : typeof error === "object" &&
            error !== null &&
            "statusCode" in error &&
            typeof error.statusCode === "number" &&
            error.statusCode >= 400 &&
            error.statusCode < 600
          ? error.statusCode
          : 500;

    request.log.error(
      {
        requestId: request.id,
        method: request.method,
        path: sanitizeRequestPathForLog(request.url),
        ...toSafeErrorMeta(error, statusCode),
      },
      "Unhandled API error",
    );

    if (statusCode === 503) {
      return reply.status(503).send({
        error: {
          code: "SERVICE_UNAVAILABLE",
          message: "The service is temporarily unavailable",
        },
        requestId: request.id,
      });
    }

    if (statusCode >= 500) {
      return reply.status(500).send({
        error: {
          code: "INTERNAL_SERVER_ERROR",
          message: "An unexpected error occurred",
        },
        requestId: request.id,
      });
    }

    const safeMessage =
      sensitive || isProduction
        ? "Request could not be processed"
        : error instanceof Error
          ? error.message
          : "Request could not be processed";

    return reply.status(statusCode).send({
      error: {
        code: "REQUEST_ERROR",
        message: safeMessage,
      },
      requestId: request.id,
    });
  });

  // Periodic bounded cleanup for expired auth sessions, verifications, and rate-limit buckets.
  if (databasePool && config.NODE_ENV !== "test") {
    const cleanupCoordinator = createAuthCleanupCoordinator({
      pool: databasePool,
      absoluteMaxLifetimeMs,
      logger: app.log,
    });
    app.addHook("onReady", async () => {
      cleanupCoordinator.start();
    });
    app.addHook("onClose", async () => {
      await cleanupCoordinator.stop();
    });
  }

  return app;
}

export interface AuthCleanupCoordinatorOptions {
  pool: Pool;
  absoluteMaxLifetimeMs: number;
  logger: { error: (obj: Record<string, unknown>, msg: string) => void };
  intervalMs?: number;
  batchSize?: number;
  maxBatchesPerCycle?: number;
  runRateLimitCleanup?: typeof cleanupExpiredRateLimits;
  runAuthRecordCleanup?: typeof cleanupExpiredAuthRecords;
}

export interface AuthCleanupCoordinator {
  start(): void;
  runOnce(): Promise<void>;
  stop(): Promise<void>;
}

/**
 * Coordinates bounded, overlap-guarded cleanup of expired rate-limit entries,
 * sessions, and verification tokens without blocking API startup.
 *
 * Triggers one immediate non-blocking pass after readiness (for short-lived
 * processes) and periodic passes thereafter, awaiting any in-flight pass on
 * shutdown before the PostgreSQL pool closes.
 */
export function createAuthCleanupCoordinator(
  options: AuthCleanupCoordinatorOptions,
): AuthCleanupCoordinator {
  const intervalMs = options.intervalMs ?? 60 * 60 * 1000;
  const batchSize = options.batchSize ?? 500;
  const maxBatchesPerCycle = options.maxBatchesPerCycle ?? 5;
  const runRateLimits = options.runRateLimitCleanup ?? cleanupExpiredRateLimits;
  const runAuthRecords = options.runAuthRecordCleanup ?? cleanupExpiredAuthRecords;

  let started = false;
  let closed = false;
  let immediateHandle: ReturnType<typeof setImmediate> | null = null;
  let intervalHandle: ReturnType<typeof setInterval> | null = null;
  let inFlight: Promise<void> | null = null;

  const logFailure = (phase: "rate_limits" | "auth_records", err: unknown): void => {
    const errorName = err instanceof Error ? err.name.slice(0, 64) : "UnknownError";
    const sqlState =
      typeof err === "object" &&
      err !== null &&
      "code" in err &&
      typeof (err as { code?: unknown }).code === "string"
        ? (err as { code: string }).code.slice(0, 16)
        : undefined;
    options.logger.error(
      {
        event: "auth.cleanup_failed",
        phase,
        errorName,
        ...(sqlState ? { sqlState } : {}),
      },
      "Bounded auth cleanup cycle failed",
    );
  };

  const executeCycle = async (): Promise<void> => {
    if (closed) return;
    try {
      for (let i = 0; i < maxBatchesPerCycle && !closed; i += 1) {
        const deleted = await runRateLimits(options.pool, 86_400, Date.now(), batchSize);
        if (deleted < batchSize) break;
      }
    } catch (err) {
      logFailure("rate_limits", err);
    }
    if (closed) return;
    try {
      for (let i = 0; i < maxBatchesPerCycle && !closed; i += 1) {
        const result = await runAuthRecords(options.pool, options.absoluteMaxLifetimeMs, batchSize);
        if (result.deletedSessions < batchSize && result.deletedVerifications < batchSize) break;
      }
    } catch (err) {
      logFailure("auth_records", err);
    }
  };

  const runOnce = (): Promise<void> => {
    if (closed) return Promise.resolve();
    if (inFlight) return inFlight;
    const promise = executeCycle().finally(() => {
      if (inFlight === promise) {
        inFlight = null;
      }
    });
    inFlight = promise;
    return promise;
  };

  return {
    start() {
      if (started || closed) return;
      started = true;
      immediateHandle = setImmediate(() => {
        immediateHandle = null;
        void runOnce();
      });
      if (typeof immediateHandle.unref === "function") {
        immediateHandle.unref();
      }
      intervalHandle = setInterval(() => {
        void runOnce();
      }, intervalMs);
      intervalHandle.unref();
    },
    runOnce,
    async stop() {
      closed = true;
      if (immediateHandle !== null) {
        clearImmediate(immediateHandle);
        immediateHandle = null;
      }
      if (intervalHandle !== null) {
        clearInterval(intervalHandle);
        intervalHandle = null;
      }
      if (inFlight) {
        await inFlight.catch(() => {});
      }
    },
  };
}
