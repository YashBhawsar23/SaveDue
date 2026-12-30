import {
  EXPECTED_SESSION_ID_HEADER,
  EXPECTED_USER_ID_HEADER,
  SESSION_CONTEXT_MISMATCH_CODE,
} from "@saved-resources/shared/constants";
import { loadWebConfig } from "./config.js";
import { beginActiveOperation } from "./lib/pwa-update-safety.js";

export interface AccountProfile {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AccountPreferences {
  timezone: string;
  updatedAt: string;
}

export interface CurrentSessionSummary {
  id: string;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

export interface MePayload {
  user: AccountProfile;
  preferences: AccountPreferences;
  session: CurrentSessionSummary;
  isOwner?: boolean;
}

export interface SessionListItem {
  id: string;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  userAgent: string | null;
  isCurrent: boolean;
}

export interface ExpectedAuthContext {
  userId: string;
  sessionId: string;
}

export interface CapturedAuthContext extends ExpectedAuthContext {
  generation: number;
}

export interface ApiResult<T> {
  ok: boolean;
  status: number;
  data?: T;
  errorCode?: string;
  existingResourceId?: string;
  message?: string;
  retryAfterSeconds?: number;
  aborted?: boolean;
  /** True when this response synchronously triggered the active session's mismatch handler. */
  contextMismatchHandled?: boolean;
}

export interface RequestJsonOptions<T> extends RequestInit {
  validate?: (data: unknown) => data is T;
  /** Pass `null` to explicitly omit expected-context headers (e.g. session bootstrap/refresh). */
  expectedContext?: ExpectedAuthContext | null;
  /** Optional captured session generation; request is rejected before fetch() if stale. */
  expectedGeneration?: number;
  /** Allow an explicit expectedContext even after local active context was cleared (e.g. sign-out retry). */
  allowClearedContext?: boolean;
  /** Suppress the global mismatch callback so the caller (e.g. signOut) handles 409 itself. */
  suppressMismatchListener?: boolean;
}

const PROTECTED_API_PREFIXES = [
  "/api/me",
  "/api/sessions",
  "/api/account",
  "/api/dashboard",
  "/api/ai",
  "/api/reminders",
  "/api/notifications",
  "/api/resources",
  "/api/categories",
  "/api/tags",
  "/api/owner",
];

let activeExpectedContext: ExpectedAuthContext | null = null;
let activeSessionGeneration = 0;
let contextMismatchListener: (() => void) | null = null;

export function setExpectedAuthContext(ctx: ExpectedAuthContext | null, generation?: number): void {
  activeExpectedContext = ctx;
  if (generation !== undefined) {
    activeSessionGeneration = generation;
  }
}

export function getExpectedAuthContext(): ExpectedAuthContext | null {
  return activeExpectedContext;
}

export function getActiveSessionGeneration(): number {
  return activeSessionGeneration;
}

export function captureExpectedAuthContext(): CapturedAuthContext | null {
  if (!activeExpectedContext) return null;
  return {
    userId: activeExpectedContext.userId,
    sessionId: activeExpectedContext.sessionId,
    generation: activeSessionGeneration,
  };
}

export function setSessionContextMismatchListener(listener: (() => void) | null): void {
  contextMismatchListener = listener;
}

function isProtectedPath(path: string): boolean {
  return PROTECTED_API_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`) || path.startsWith(`${prefix}?`),
  );
}

function getBaseUrl(): string {
  return loadWebConfig().apiBaseUrl;
}

function isMePayloadBasic(value: unknown): value is MePayload {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  const user = obj.user as Record<string, unknown> | undefined;
  const preferences = obj.preferences as Record<string, unknown> | undefined;
  const session = obj.session as Record<string, unknown> | undefined;
  return Boolean(
    user &&
    typeof user.id === "string" &&
    typeof user.name === "string" &&
    typeof user.email === "string" &&
    typeof user.emailVerified === "boolean" &&
    preferences &&
    typeof preferences.timezone === "string" &&
    session &&
    typeof session.id === "string" &&
    (obj.isOwner === undefined || typeof obj.isOwner === "boolean"),
  );
}

export async function requestJson<T>(
  path: string,
  options: RequestJsonOptions<T> = {},
): Promise<ApiResult<T>> {
  const {
    validate,
    expectedContext,
    expectedGeneration,
    allowClearedContext,
    suppressMismatchListener,
    ...init
  } = options;
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }

  // Reject stale queued/delayed requests before dispatching over the network.
  if (expectedGeneration !== undefined && expectedGeneration !== activeSessionGeneration) {
    return {
      ok: false,
      status: 0,
      errorCode: "STALE_SESSION_CONTEXT",
      aborted: true,
      message: "Request was cancelled because the active session changed.",
    };
  }
  if (
    !allowClearedContext &&
    expectedContext !== undefined &&
    expectedContext !== null &&
    (!activeExpectedContext ||
      activeExpectedContext.userId !== expectedContext.userId ||
      activeExpectedContext.sessionId !== expectedContext.sessionId)
  ) {
    return {
      ok: false,
      status: 0,
      errorCode: "STALE_SESSION_CONTEXT",
      aborted: true,
      message: "Request was cancelled because the active session changed.",
    };
  }

  const ctxToSend =
    expectedContext !== undefined
      ? expectedContext
      : isProtectedPath(path)
        ? activeExpectedContext
        : null;
  if (ctxToSend) {
    headers.set(EXPECTED_USER_ID_HEADER, ctxToSend.userId);
    headers.set(EXPECTED_SESSION_ID_HEADER, ctxToSend.sessionId);
  }

  const method = (init.method ?? "GET").toUpperCase();
  const isMutating = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
  const releaseMutationLock = isMutating ? beginActiveOperation("api-mutation") : null;

  try {
    let response: Response;
    try {
      response = await fetch(`${getBaseUrl()}${path}`, {
        ...init,
        headers,
        credentials: "include",
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return {
          ok: false,
          status: 0,
          errorCode: "REQUEST_ABORTED",
          aborted: true,
          message: "Request was cancelled.",
        };
      }
      return {
        ok: false,
        status: 0,
        errorCode: "NETWORK_ERROR",
        message: "Unable to reach the server. Please check your connection and try again.",
      };
    }

    const retryHeader =
      response.headers.get("retry-after") ?? response.headers.get("x-retry-after");
    const parsedRetry = retryHeader ? Number.parseInt(retryHeader, 10) : NaN;
    const retryAfterSeconds =
      Number.isFinite(parsedRetry) && parsedRetry > 0 ? parsedRetry : undefined;

    let text: string;
    try {
      text = await response.text();
    } catch {
      return {
        ok: false,
        status: response.status,
        errorCode: "READ_ERROR",
        message: "Could not read the server response. Please refresh and try again.",
      };
    }

    let json: unknown;
    let malformedJson = false;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
        malformedJson = true;
      }
    }

    if (response.ok) {
      if (response.status === 204 || !text) {
        if (validate) {
          return {
            ok: false,
            status: response.status,
            errorCode: "INVALID_RESPONSE",
            message: "Received an incomplete response from the server. Please refresh and verify.",
          };
        }
        return { ok: true, status: response.status };
      }
      if (malformedJson) {
        return {
          ok: false,
          status: response.status,
          errorCode: "INVALID_RESPONSE",
          message: "Received an invalid response from the server. Please refresh and verify.",
        };
      }
      if (validate && !validate(json)) {
        return {
          ok: false,
          status: response.status,
          errorCode: "INVALID_RESPONSE",
          message:
            "Received an unexpected response format from the server. Please refresh and verify.",
        };
      }
      return {
        ok: true,
        status: response.status,
        ...(json !== undefined ? { data: json as T } : {}),
      };
    }

    const errObj = json && typeof json === "object" ? (json as Record<string, unknown>) : {};
    const nestedError =
      errObj.error && typeof errObj.error === "object"
        ? (errObj.error as Record<string, unknown>)
        : undefined;
    const errorCode =
      typeof nestedError?.code === "string"
        ? nestedError.code
        : typeof errObj.code === "string"
          ? errObj.code
          : undefined;
    const existingResourceId =
      typeof nestedError?.existingResourceId === "string"
        ? nestedError.existingResourceId
        : typeof errObj.existingResourceId === "string"
          ? errObj.existingResourceId
          : undefined;
    const message =
      typeof nestedError?.message === "string"
        ? nestedError.message
        : typeof errObj.message === "string"
          ? errObj.message
          : response.status === 429
            ? "Too many requests. Please wait a moment and try again."
            : "Something went wrong. Please try again.";

    let contextMismatchHandled = false;
    if (
      !suppressMismatchListener &&
      response.status === 409 &&
      errorCode === SESSION_CONTEXT_MISMATCH_CODE &&
      ctxToSend &&
      activeExpectedContext &&
      ctxToSend.userId === activeExpectedContext.userId &&
      ctxToSend.sessionId === activeExpectedContext.sessionId
    ) {
      contextMismatchHandled = Boolean(contextMismatchListener);
      contextMismatchListener?.();
    }

    return {
      ok: false,
      status: response.status,
      ...(errorCode ? { errorCode } : {}),
      ...(existingResourceId ? { existingResourceId } : {}),
      message,
      ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
      ...(contextMismatchHandled ? { contextMismatchHandled: true } : {}),
    };
  } finally {
    releaseMutationLock?.();
  }
}

export const authApi = {
  getMe(signal?: AbortSignal) {
    return requestJson<MePayload>("/api/me", {
      method: "GET",
      expectedContext: null,
      validate: isMePayloadBasic,
      ...(signal ? { signal } : {}),
    });
  },
  register(input: { name: string; email: string; password: string }) {
    return requestJson<{ status: boolean; message: string }>("/api/auth/sign-up/email", {
      method: "POST",
      expectedContext: null,
      body: JSON.stringify({
        name: input.name,
        email: input.email,
        password: input.password,
        callbackURL: "/verify-email?verified=true",
      }),
    });
  },
  signIn(input: { email: string; password: string }) {
    return requestJson<{ user?: AccountProfile }>("/api/auth/sign-in/email", {
      method: "POST",
      expectedContext: null,
      body: JSON.stringify({ email: input.email, password: input.password }),
    });
  },
  signOut(options?: {
    expectedContext?: ExpectedAuthContext | null;
    expectedGeneration?: number;
    allowClearedContext?: boolean;
  }) {
    return requestJson<{ success?: boolean }>("/api/auth/sign-out", {
      method: "POST",
      expectedContext: options?.expectedContext ?? null,
      ...(options?.expectedGeneration !== undefined
        ? { expectedGeneration: options.expectedGeneration }
        : {}),
      ...(options?.allowClearedContext !== undefined
        ? { allowClearedContext: options.allowClearedContext }
        : {}),
      suppressMismatchListener: true,
      body: JSON.stringify({}),
    });
  },
  resendVerification(email: string) {
    return requestJson<{ status?: boolean }>("/api/auth/send-verification-email", {
      method: "POST",
      expectedContext: null,
      body: JSON.stringify({ email, callbackURL: "/verify-email?verified=true" }),
    });
  },
  requestPasswordReset(email: string) {
    return requestJson<{ status?: boolean; message?: string }>("/api/auth/request-password-reset", {
      method: "POST",
      expectedContext: null,
      body: JSON.stringify({ email, redirectTo: "/reset-password" }),
    });
  },
  resetPassword(input: { token: string; newPassword: string }) {
    return requestJson<{ status?: boolean }>("/api/auth/reset-password", {
      method: "POST",
      expectedContext: null,
      body: JSON.stringify(input),
    });
  },
  updateProfile(input: { name?: string; timezone?: string }) {
    return requestJson<MePayload>("/api/me", {
      method: "PATCH",
      validate: isMePayloadBasic,
      body: JSON.stringify(input),
    });
  },
  changePassword(input: { currentPassword: string; newPassword: string }) {
    return requestJson<{ status: "ok" }>("/api/account/password", {
      method: "POST",
      body: JSON.stringify(input),
    });
  },
  listSessions() {
    return requestJson<{ sessions: SessionListItem[] }>("/api/sessions", { method: "GET" });
  },
  revokeSession(sessionId: string) {
    return requestJson<{ status: "ok" }>(`/api/sessions/${encodeURIComponent(sessionId)}`, {
      method: "DELETE",
    });
  },
  revokeOtherSessions() {
    return requestJson<{ status: "ok"; revokedCount: number }>("/api/sessions/revoke-others", {
      method: "POST",
      body: JSON.stringify({}),
    });
  },
  deleteAccount(input: { currentPassword: string; confirmation: "DELETE" }) {
    return requestJson<{ deleted: true }>("/api/account/delete", {
      method: "POST",
      body: JSON.stringify(input),
    });
  },
};
