import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { ApiRequestError } from "./query-utils.js";

function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  if (failureCount >= 1) return false;
  if (error instanceof ApiRequestError) {
    if ([400, 401, 403, 404, 409, 429].includes(error.status)) return false;
    if (error.result.aborted) return false;
  }
  return true;
}

function createUserQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        gcTime: 5 * 60_000,
        refetchOnWindowFocus: false,
        retry: shouldRetryQuery,
      },
      mutations: {
        retry: false,
      },
    },
  });
}

function SessionScopedQueryClient({ children }: { children: ReactNode }) {
  const [client] = useState<QueryClient>(() => createUserQueryClient());

  useEffect(() => {
    return () => {
      void client.cancelQueries();
      client.clear();
    };
  }, [client]);

  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

/**
 * Provides a disposable QueryClient strictly scoped to the active authenticated
 * session key (`userId:sessionId:generation`). Changing accounts, logging out
 * and back in as the same user, or unmounting cancels active reads and clears
 * cache so delayed responses from a prior session can never bleed through.
 */
export function UserQueryProvider({
  sessionKey,
  children,
}: {
  sessionKey: string;
  children: ReactNode;
}) {
  return <SessionScopedQueryClient key={sessionKey}>{children}</SessionScopedQueryClient>;
}
