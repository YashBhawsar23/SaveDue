import { SESSION_CONTEXT_MISMATCH_CODE } from "@saved-resources/shared/constants";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import type { ApiResult } from "../api.js";
import { useAuth } from "../auth-hooks.js";
import { useRouter } from "../router-hooks.js";

export class ApiRequestError extends Error {
  readonly status: number;
  readonly errorCode?: string | undefined;
  readonly existingResourceId?: string | undefined;
  readonly retryAfterSeconds?: number | undefined;
  readonly result: ApiResult<unknown>;

  constructor(result: ApiResult<unknown>, fallback = "Request failed.") {
    super(result.message ?? fallback);
    this.name = "ApiRequestError";
    this.status = result.status;
    this.errorCode = result.errorCode;
    this.existingResourceId = result.existingResourceId;
    this.retryAfterSeconds = result.retryAfterSeconds;
    this.result = result;
  }
}

export function unwrapApiResult<T>(result: ApiResult<T>, fallback = "Request failed."): T {
  if (!result.ok || result.data === undefined) {
    throw new ApiRequestError(result, fallback);
  }
  return result.data;
}

export function unwrapVoidResult(result: ApiResult<void>, fallback = "Request failed."): void {
  if (!result.ok) {
    throw new ApiRequestError(result, fallback);
  }
}

export function useAuthExpiryRedirect() {
  const { clearAccount, handleContextMismatch, isCurrentSession } = useAuth();
  const { location, navigate } = useRouter();
  const queryClient = useQueryClient();

  return useCallback(
    (error: unknown, capturedGeneration?: number): boolean => {
      if (capturedGeneration !== undefined && !isCurrentSession(capturedGeneration)) {
        // Stale response from a prior session: never clear or redirect the active session.
        return true;
      }
      if (error instanceof ApiRequestError) {
        if (error.status === 409 && error.errorCode === SESSION_CONTEXT_MISMATCH_CODE) {
          void queryClient.cancelQueries();
          queryClient.clear();
          handleContextMismatch();
          navigate("/sign-in", { replace: true, bypassDirty: true });
          return true;
        }
        if (error.status === 401) {
          void queryClient.cancelQueries();
          queryClient.clear();
          clearAccount();
          // Never propagate private Library search/filter query strings into sign-in return URLs.
          const returnPath = location.pathname === "/app" ? "/app" : location.pathname;
          const returnTo = encodeURIComponent(returnPath);
          navigate(`/sign-in?returnTo=${returnTo}`, { replace: true, bypassDirty: true });
          return true;
        }
      }
      return false;
    },
    [
      clearAccount,
      handleContextMismatch,
      isCurrentSession,
      location.pathname,
      navigate,
      queryClient,
    ],
  );
}
