import type { Dictionary } from "@saved-resources/shared/organisation-validation";
import { requestJson, type CapturedAuthContext } from "../api.js";
import { isDictionaryItem, isDictionaryListPage } from "./response-guards.js";

export interface DictionaryItem {
  id: string;
  name: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface DictionaryListPage {
  items: DictionaryItem[];
  nextCursor: string | null;
}

export const DICTIONARY_PAGE_LIMIT = 50;

function contextOpts(ctx?: CapturedAuthContext | null) {
  if (!ctx) return {};
  return {
    expectedContext: { userId: ctx.userId, sessionId: ctx.sessionId },
    expectedGeneration: ctx.generation,
  };
}

function makeDictionaryClient(kind: Dictionary) {
  const base = `/api/${kind}`;
  return {
    list(
      params: {
        limit?: number;
        cursor?: string | null;
        signal?: AbortSignal;
        authContext?: CapturedAuthContext | null;
      } = {},
    ) {
      const qs = new URLSearchParams();
      qs.set("limit", String(params.limit ?? DICTIONARY_PAGE_LIMIT));
      if (params.cursor) qs.set("cursor", params.cursor);
      return requestJson<DictionaryListPage>(`${base}?${qs.toString()}`, {
        method: "GET",
        validate: isDictionaryListPage,
        ...contextOpts(params.authContext),
        ...(params.signal ? { signal: params.signal } : {}),
      });
    },
    get(id: string, signal?: AbortSignal, authContext?: CapturedAuthContext | null) {
      return requestJson<DictionaryItem>(`${base}/${encodeURIComponent(id)}`, {
        method: "GET",
        validate: isDictionaryItem,
        ...contextOpts(authContext),
        ...(signal ? { signal } : {}),
      });
    },
    create(name: string, authContext?: CapturedAuthContext | null) {
      return requestJson<DictionaryItem>(base, {
        method: "POST",
        validate: isDictionaryItem,
        ...contextOpts(authContext),
        body: JSON.stringify({ name }),
      });
    },
    rename(
      id: string,
      input: { name: string; expectedVersion: number },
      authContext?: CapturedAuthContext | null,
    ) {
      return requestJson<DictionaryItem>(`${base}/${encodeURIComponent(id)}`, {
        method: "PATCH",
        validate: isDictionaryItem,
        ...contextOpts(authContext),
        body: JSON.stringify(input),
      });
    },
    delete(id: string, authContext?: CapturedAuthContext | null) {
      return requestJson<void>(`${base}/${encodeURIComponent(id)}`, {
        method: "DELETE",
        ...contextOpts(authContext),
      });
    },
  };
}

export const categoriesApi = makeDictionaryClient("categories");
export const tagsApi = makeDictionaryClient("tags");
