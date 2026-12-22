import { loadWebConfig } from "./config.js";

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
}

export interface SessionListItem {
  id: string;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  userAgent: string | null;
  isCurrent: boolean;
}

export interface ApiResult<T> {
  ok: boolean;
  status: number;
  data?: T;
  errorCode?: string;
  message?: string;
  retryAfterSeconds?: number;
}

function getBaseUrl(): string {
  return loadWebConfig().apiBaseUrl;
}

async function requestJson<T>(path: string, init: RequestInit = {}): Promise<ApiResult<T>> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }

  let response: Response;
  try {
    response = await fetch(`${getBaseUrl()}${path}`, {
      ...init,
      headers,
      credentials: "include",
    });
  } catch {
    return {
      ok: false,
      status: 0,
      errorCode: "NETWORK_ERROR",
      message: "Unable to reach the server. Please check your connection and try again.",
    };
  }

  const retryHeader = response.headers.get("retry-after") ?? response.headers.get("x-retry-after");
  const retryAfterSeconds = retryHeader ? Number.parseInt(retryHeader, 10) : undefined;

  let json: unknown;
  const text = await response.text();
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
  }

  if (response.ok) {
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
  const message =
    typeof nestedError?.message === "string"
      ? nestedError.message
      : typeof errObj.message === "string"
        ? errObj.message
        : response.status === 429
          ? "Too many requests. Please wait a moment and try again."
          : "Something went wrong. Please try again.";

  return {
    ok: false,
    status: response.status,
    ...(errorCode ? { errorCode } : {}),
    message,
    ...(retryAfterSeconds && Number.isFinite(retryAfterSeconds) ? { retryAfterSeconds } : {}),
  };
}

export const authApi = {
  getMe() {
    return requestJson<MePayload>("/api/me", { method: "GET" });
  },
  register(input: { name: string; email: string; password: string }) {
    return requestJson<{ status: boolean; message: string }>("/api/auth/sign-up/email", {
      method: "POST",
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
      body: JSON.stringify({ email: input.email, password: input.password }),
    });
  },
  signOut() {
    return requestJson<{ success?: boolean }>("/api/auth/sign-out", {
      method: "POST",
      body: JSON.stringify({}),
    });
  },
  resendVerification(email: string) {
    return requestJson<{ status?: boolean }>("/api/auth/send-verification-email", {
      method: "POST",
      body: JSON.stringify({ email, callbackURL: "/verify-email?verified=true" }),
    });
  },
  requestPasswordReset(email: string) {
    return requestJson<{ status?: boolean; message?: string }>("/api/auth/request-password-reset", {
      method: "POST",
      body: JSON.stringify({ email, redirectTo: "/reset-password" }),
    });
  },
  resetPassword(input: { token: string; newPassword: string }) {
    return requestJson<{ status?: boolean }>("/api/auth/reset-password", {
      method: "POST",
      body: JSON.stringify(input),
    });
  },
  updateProfile(input: { name?: string; timezone?: string }) {
    return requestJson<MePayload>("/api/me", {
      method: "PATCH",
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
