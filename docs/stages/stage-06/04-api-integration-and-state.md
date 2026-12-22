# Stage 06 — API Integration and State Management

## 1. Vite Dev Proxy Update

`apps/web/vite.config.ts` previously preserved the `/api` prefix only for `^/api/(auth|me|sessions|account)(/|$|\?)`. It has been extended to:

```ts
"^/api/(auth|me|sessions|account|resources|categories|tags)(/|$|\\?)";
```

Operational endpoints (`/health`, `/ready`) remain mapped without `/api`.

## 2. Shared Zod-Free Validation Boundary

`packages/shared/src/organisation-validation.ts` was extracted from `organisation.ts` and exported as `@saved-resources/shared/organisation-validation`. It provides `dictionaryName`, `validateNoteText`, `countCodePoints`, `isUuid`, and Stage 05 limits (`MAX_TAGS_PER_RESOURCE = 20`, `MAX_BULK_RESOURCES = 50`, `CATEGORY_NAME_MAX = 80`, `TAG_NAME_MAX = 50`, `NOTE_MAX_CODE_POINTS = 5000`, `NOTE_MAX_BYTES = 20000`) with **zero Zod or Node.js imports**.

## 3. Exact Wire Contract Alignment

During real browser E2E verification, Playwright caught two contract mismatches against `packages/shared/src/resources.ts` (`resourceSummarySchema` and `updateResourceRequestSchema` with `.strict()`):

- Server responses return `originalUrl` and `normalisedUrl` (not `url`).
- Resource archive state uses `status: "active" | "archived"` (not `isArchived: boolean`).

`apps/web/src/lib/resources-api.ts`, `LibraryPage.tsx`, `ResourceDetailPage.tsx`, `EditResourcePage.tsx`, and `stage06.test.tsx` now match the exact shared Zod contract.

## 4. TanStack Query Architecture and Per-User Cache Isolation

- Dependency added: `@tanstack/react-query@5.108.9` (MIT, zero-cost, peer `react ^18 || ^19`).
- `UserQueryProvider` mounts a **disposable `QueryClient` keyed by `account.user.id`** around all authenticated routes.
  - Defaults: `staleTime: 30_000`, `gcTime: 5 * 60_000`, `refetchOnWindowFocus: false`, zero mutation auto-retry, skip query retry on `400/401/403/404/409/429` or aborted requests.
  - Cleanup on unmount, user switch, sign-out, account deletion, or `401` expiry calls `client.cancelQueries()` and `client.clear()`.
- Query keys are strictly user-scoped (`apps/web/src/lib/query-keys.ts`): `[userId, "resources", ...]`, `[userId, "categories"]`, `[userId, "tags"]`.
- `apps/web/src/auth-context.tsx` uses a monotonic `epochRef` counter so delayed `/api/me` responses can never resurrect cleared or prior-user state after `clearAccount()` or account switching.
- `requestJson` supports `AbortSignal` and distinguishes `AbortError` cleanly from network failures.

## 5. Optimistic Concurrency and Honest Filter Scope

- Every resource `PATCH`, category/tag rename, and bulk action sends the exact `expectedVersion` returned by the server.
- No automatic retries or silent overwrites occur on `409 RESOURCE_VERSION_CONFLICT`:
  - `EditResourcePage` keeps the user's unsaved draft and offers explicit `"Reload latest version"`.
  - `LibraryPage` bulk actions keep the user's selection and refetch the list.
- Because the Stage 04–05 API has no server-side search/filter query parameters, view filters (`All`, `Active`, `Favourites`, `Archived`) explicitly state they apply to loaded links only when more pages exist, and total library counts are never fabricated.
