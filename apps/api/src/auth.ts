import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import {
  buildRateLimitKey,
  checkAndIncrementRateLimit,
  deleteResetVerificationsForUser,
  ensureUserPreferencesTx,
  getCredentialPasswordHash,
  withUserTransaction,
} from "@saved-resources/database";
import { APP_WORKING_NAME, normalizeEmail } from "@saved-resources/shared";
import { betterAuth } from "better-auth";
import { PostgresDialect } from "kysely";
import type { Pool } from "pg";
import type { ApiConfig } from "./config.js";
import type { AuthEmailAdapter } from "./email.js";
import { hashPassword, verifyPassword } from "./password-hash.js";

/**
 * Request-scoped correlation store preventing stale in-flight sign-in requests
 * from creating authorized sessions after a concurrent password reset or change,
 * and supporting safe compare-and-set upgrades of legacy password hashes.
 */
export interface SignInVerificationStore {
  userId?: string;
  verifiedPasswordHash?: string;
  verifiedPasswordPlain?: string;
  createdSessionId?: string;
}

export const signInVerificationStorage = new AsyncLocalStorage<SignInVerificationStore>();

/**
 * Native Better Auth endpoints deliberately disabled so clients cannot bypass
 * application-level password policy, token redaction, read-only email enforcement,
 * safe session projection, or password-confirmed account deletion.
 */
export const DISABLED_NATIVE_AUTH_PATHS = [
  "/sign-in/social",
  "/callback/:id",
  "/get-session",
  "/list-sessions",
  "/revoke-session",
  "/revoke-other-sessions",
  "/revoke-sessions",
  "/update-session",
  "/update-user",
  "/change-email",
  "/change-password",
  "/delete-user",
  "/delete-user/callback",
  "/set-password",
  "/link-social",
  "/list-accounts",
  "/unlink-account",
  "/account-info",
  "/refresh-token",
  "/get-access-token",
  "/verify-password",
  "/ok",
  "/error",
] as const;

const BETTER_AUTH_LOG_EVENT_MAP: ReadonlyArray<[RegExp, string]> = [
  [/invalid password/i, "invalid_credentials"],
  [/user not found/i, "user_not_found"],
  [/password is too short|password is too long/i, "password_policy_violation"],
  [/already exists|unique constraint|23505/i, "unique_conflict"],
  [/vetoed/i, "verification_vetoed"],
  [/rate.?limit|too many/i, "rate_limited"],
  [/invalid.?token|expired/i, "invalid_or_expired_token"],
  [/reset password isn't enabled/i, "reset_password_disabled"],
  [/verification email isn't enabled/i, "verification_email_disabled"],
  [/failed to get session|failed to create session/i, "session_error"],
];

/**
 * Maps arbitrary Better Auth logger messages strictly onto predefined static
 * event identifiers so raw SQL details, emails, tokens, or stack traces can
 * never leak into structured logs.
 */
export function classifyBetterAuthEvent(message: string): string {
  for (const [pattern, eventCode] of BETTER_AUTH_LOG_EVENT_MAP) {
    if (pattern.test(message)) {
      return eventCode;
    }
  }
  return "internal_auth_event";
}

export interface CreateAuthOptions {
  config: ApiConfig;
  pool: Pool;
  emailAdapter: AuthEmailAdapter;
  onSecurityEvent?: (event: string, meta?: Record<string, string | number | boolean>) => void;
}

/**
 * Creates a configured Better Auth 1.7.31 instance backed by the existing
 * shared `pg.Pool` targeting PostgreSQL schema `app`.
 *
 * Security notes verified against installed `better-auth@1.7.31`:
 * - Passwords: OWASP Password Storage Cheat Sheet `scrypt` 32 MiB baseline
 *   (`N=32768, r=8, p=3, dkLen=64`) via `apps/api/src/password-hash.ts`; legacy
 *   Better Auth `1.7.31` hashes (`N=16384, r=16, p=1`) verify for backward
 *   compatibility and upgrade via compare-and-set on successful sign-in.
 * - Verification identifiers (password reset tokens): SHA-256 hashed (`storeIdentifier: "hashed"`).
 * - Email verification tokens: stateless HS256 JWTs signed with `BETTER_AUTH_SECRET`
 *   containing `userId`; `autoSignInAfterVerification: false` prevents replay from issuing sessions.
 * - Session tokens: stored opaque in `app.sessions.token` (documented `S3-39` exception);
 *   cookies are HMAC-SHA256 signed with `BETTER_AUTH_SECRET`. Raw tokens are never
 *   returned in app API JSON responses or accepted unsigned/as Bearer tokens.
 */
export function createAuthInstance({
  config,
  pool,
  emailAdapter,
  onSecurityEvent,
}: CreateAuthOptions) {
  if (!config.BETTER_AUTH_SECRET) {
    throw new Error(
      "Invalid API configuration: BETTER_AUTH_SECRET is required to initialize authentication.",
    );
  }

  const isProduction = config.NODE_ENV === "production";
  const authBaseUrl = `${config.API_PUBLIC_ORIGIN}/api/auth`;

  return betterAuth({
    appName: APP_WORKING_NAME,
    secret: config.BETTER_AUTH_SECRET,
    baseURL: authBaseUrl,
    basePath: "/api/auth",
    trustedOrigins: config.TRUSTED_ORIGINS,
    // Suppress raw Better Auth internal error dumps and emit strictly predefined
    // event codes only (never raw messages, PG `detail`, emails, or tokens).
    logger: {
      disabled: config.NODE_ENV === "test",
      level: config.NODE_ENV === "production" ? "error" : "warn",
      log: (level, message) => {
        onSecurityEvent?.(`better_auth.${level}`, {
          eventCode: classifyBetterAuthEvent(typeof message === "string" ? message : ""),
        });
      },
    },
    database: {
      dialect: new PostgresDialect({ pool }),
      type: "postgres",
      schemaName: "app",
      transaction: true,
    },
    disabledPaths: [...DISABLED_NATIVE_AUTH_PATHS],
    advanced: {
      useSecureCookies: isProduction,
      disableCSRFCheck: false,
      disableOriginCheck: false,
      defaultCookieAttributes: {
        httpOnly: true,
        secure: isProduction,
        sameSite: "lax",
        path: "/",
      },
      database: {
        generateId: () => randomUUID(),
      },
      ipAddress: {
        disableIpTracking: false,
        // Fastify overwrites this internal header exclusively with the validated
        // socket/trusted-proxy client IP and strips all untrusted forwarding headers.
        ipAddressHeaders: ["x-sr-client-ip"],
      },
    },
    user: {
      modelName: "users",
      fields: {
        emailVerified: "email_verified",
        createdAt: "created_at",
        updatedAt: "updated_at",
      },
      changeEmail: {
        enabled: false,
      },
      deleteUser: {
        enabled: false,
      },
    },
    session: {
      modelName: "sessions",
      fields: {
        userId: "user_id",
        expiresAt: "expires_at",
        createdAt: "created_at",
        updatedAt: "updated_at",
        ipAddress: "ip_address",
        userAgent: "user_agent",
      },
      expiresIn: config.SESSION_EXPIRES_IN_SECONDS,
      updateAge: config.SESSION_UPDATE_AGE_SECONDS,
      freshAge: config.SESSION_FRESH_AGE_SECONDS,
      cookieCache: {
        enabled: false,
      },
    },
    account: {
      modelName: "accounts",
      fields: {
        accountId: "account_id",
        providerId: "provider_id",
        userId: "user_id",
        accessToken: "access_token",
        refreshToken: "refresh_token",
        idToken: "id_token",
        accessTokenExpiresAt: "access_token_expires_at",
        refreshTokenExpiresAt: "refresh_token_expires_at",
        createdAt: "created_at",
        updatedAt: "updated_at",
      },
    },
    verification: {
      modelName: "verifications",
      storeIdentifier: "hashed",
      fields: {
        expiresAt: "expires_at",
        createdAt: "created_at",
        updatedAt: "updated_at",
      },
    },
    rateLimit: {
      enabled: config.AUTH_RATE_LIMIT_ENABLED,
      storage: "database",
      customStorage: {
        consume: async (key, rule) => {
          const decision = await checkAndIncrementRateLimit(pool, buildRateLimitKey("ba", key), {
            windowSeconds: rule.window,
            max: rule.max,
          });
          return {
            allowed: decision.allowed,
            retryAfter: decision.allowed ? null : decision.retryAfterSeconds,
          };
        },
      },
      modelName: "rate_limits",
      fields: {
        lastRequest: "last_request",
      },
      window: config.AUTH_RATE_LIMIT_WINDOW_SECONDS,
      max: 60,
      customRules: {
        "/sign-in/email": {
          window: config.AUTH_RATE_LIMIT_WINDOW_SECONDS,
          max: config.AUTH_RATE_LIMIT_SIGN_IN_MAX,
        },
        "/sign-up/email": {
          window: 3600,
          max: config.AUTH_RATE_LIMIT_REGISTER_MAX,
        },
        "/send-verification-email": {
          window: 3600,
          max: config.AUTH_RATE_LIMIT_EMAIL_MAX,
        },
        "/request-password-reset": {
          window: 3600,
          max: config.AUTH_RATE_LIMIT_EMAIL_MAX,
        },
        "/reset-password": {
          window: config.AUTH_RATE_LIMIT_WINDOW_SECONDS,
          max: config.AUTH_RATE_LIMIT_SIGN_IN_MAX,
        },
      },
    },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      autoSignIn: false,
      minPasswordLength: 15,
      maxPasswordLength: 128,
      resetPasswordTokenExpiresIn: config.PASSWORD_RESET_EXPIRES_IN_SECONDS,
      revokeSessionsOnPasswordReset: true,
      password: {
        hash: hashPassword,
        verify: async (input) => {
          const ok = await verifyPassword(input);
          if (ok) {
            const store = signInVerificationStorage.getStore();
            if (store) {
              store.verifiedPasswordHash = input.hash;
              store.verifiedPasswordPlain = input.password;
            }
          }
          return ok;
        },
      },
      sendResetPassword: async ({ user, url }) => {
        const trustedResetUrl = rewriteUrlToTrustedOrigin(url, config.API_PUBLIC_ORIGIN);
        try {
          await emailAdapter.send({
            kind: "password_reset",
            to: normalizeEmail(user.email),
            subject: `Reset your ${APP_WORKING_NAME} password`,
            text: [
              "We received a request to reset the password for your account.",
              "",
              `Reset link (valid for ${Math.round(config.PASSWORD_RESET_EXPIRES_IN_SECONDS / 60)} minutes):`,
              trustedResetUrl,
              "",
              "If you did not request this, you can safely ignore this email.",
            ].join("\n"),
            actionUrl: trustedResetUrl,
            createdAt: new Date().toISOString(),
          });
          onSecurityEvent?.("auth.password_reset_email_queued", { userId: user.id });
        } catch {
          // Never turn an email delivery failure into an account-enumeration oracle.
          onSecurityEvent?.("auth.password_reset_email_failed", { userId: user.id });
        }
      },
      onPasswordReset: async ({ user }) => {
        // Delete any other outstanding reset verification records for this user.
        await deleteResetVerificationsForUser(pool, user.id);
        onSecurityEvent?.("auth.password_reset_completed", { userId: user.id });
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: false,
      expiresIn: config.EMAIL_VERIFICATION_EXPIRES_IN_SECONDS,
      sendVerificationEmail: async ({ user, url }) => {
        const trustedVerifyUrl = rewriteUrlToTrustedOrigin(url, config.API_PUBLIC_ORIGIN);
        await emailAdapter.send({
          kind: "email_verification",
          to: normalizeEmail(user.email),
          subject: `Verify your ${APP_WORKING_NAME} email address`,
          text: [
            `Welcome to ${APP_WORKING_NAME}. Please verify your email address to activate your account.`,
            "",
            `Verification link (valid for ${Math.round(config.EMAIL_VERIFICATION_EXPIRES_IN_SECONDS / 3600)} hours):`,
            trustedVerifyUrl,
            "",
            "If you did not create this account, you can safely ignore this email.",
          ].join("\n"),
          actionUrl: trustedVerifyUrl,
          createdAt: new Date().toISOString(),
        });
        onSecurityEvent?.("auth.verification_email_queued", { userId: user.id });
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            return {
              data: {
                ...user,
                email: normalizeEmail(user.email),
                name: user.name.normalize("NFC").trim(),
              },
            };
          },
          after: async (user) => {
            try {
              await withUserTransaction(pool, user.id, (tx) =>
                ensureUserPreferencesTx(tx, user.id, "UTC"),
              );
            } catch {
              // Lazy idempotent initialisation in GET /api/me ensures accounts remain usable.
              onSecurityEvent?.("auth.preferences_init_deferred", { userId: user.id });
            }
          },
        },
      },
      session: {
        create: {
          before: async (session) => {
            const store = signInVerificationStorage.getStore();
            if (store?.verifiedPasswordHash) {
              // Prevent stale in-flight sign-in from creating a session if credentials
              // changed or the account was deleted while scrypt verification ran.
              const latestHash = await getCredentialPasswordHash(pool, session.userId);
              if (!latestHash || latestHash !== store.verifiedPasswordHash) {
                onSecurityEvent?.("auth.signin_aborted_stale_credential", {
                  userId: session.userId,
                });
                return false;
              }
              store.userId = session.userId;
            }
            // Ensure session records never store unbounded user-agent strings.
            const rawUa = typeof session.userAgent === "string" ? session.userAgent : null;
            return {
              data: {
                ...session,
                userAgent: rawUa ? rawUa.slice(0, 200) : null,
              },
            };
          },
          after: async (session) => {
            const store = signInVerificationStorage.getStore();
            if (store) {
              store.createdSessionId = session.id;
            }
          },
        },
      },
    },
  });
}

export type AppAuth = ReturnType<typeof createAuthInstance>;

/**
 * Forces generated email action links strictly onto the configured trusted origin
 * so spoofed Host or X-Forwarded-Host headers can never poison email URLs.
 */
function rewriteUrlToTrustedOrigin(rawUrl: string, trustedOrigin: string): string {
  const parsed = new URL(rawUrl, trustedOrigin);
  const trusted = new URL(trustedOrigin);
  parsed.protocol = trusted.protocol;
  parsed.host = trusted.host;
  return parsed.toString();
}
