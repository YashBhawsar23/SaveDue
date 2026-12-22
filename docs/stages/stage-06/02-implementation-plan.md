# Stage 06 — Implementation Plan

1. **Shared Zod-free organisation validation (`packages/shared`):** Extract pure `dictionaryName`, `validateNoteText`, and bounds constants into `organisation-validation.ts` (exported as `./organisation-validation`), keeping `organisation.ts` re-exporting them and `apps/web` 100% Zod-free.
2. **Vite dev proxy & HTML branding:** Extend `apps/web/vite.config.ts` proxy regex to `^/api/(auth|me|sessions|account|resources|categories|tags)(/|$|\\?)`; update `apps/web/index.html` title/description to **SaveDue** (zero dev chatter, zero external fonts).
3. **Design system & tokens (`apps/web/src/index.css` + `docs/design/design-system.md`):** Semantic CSS custom properties (`--bg`, `--surface`, `--surface-subtle`, `--surface-selected`, `--ink`, `--ink-secondary`, `--ink-muted`, `--border`, `--accent`, `--danger`, `--success`, `--warning`, radii, shadows, typography, motion). Maintain `transition-none` on navigation links to prevent Stage 03 contrast regression.
4. **Reusable UI primitives (`apps/web/src/components/ui/`):** Cohesive, accessible native-HTML primitives (`Icons.tsx`, `Button.tsx`, `Field.tsx`, `Badge.tsx`, `Alert.tsx`, `Modal.tsx` with focus trap/Escape/focus restore/scroll lock, `EmptyState.tsx`, `Skeleton.tsx`, `Toast.tsx` live region).
5. **Typed API layer & user-scoped TanStack Query (`apps/web/src/lib/`):**
   - Separate API modules: `api.ts` (shared `requestJson` w/ `AbortSignal` + auth/account), `resources-api.ts` (resources + bulk), `organisation-api.ts` (categories + tags).
   - `query-keys.ts` user-scoped query-key factory (`[userId, 'resources', ...]`, etc.).
   - `query-client.tsx` providing a **per-user disposable `QueryClient`** keyed by `account.user.id` — cancelling queries and clearing/disposing the entire cache whenever the authenticated user changes, logs out, expires, or deletes their account! Hardened `auth-context.tsx` with request epoch guard to prevent stale `/api/me` races.
6. **Routing & responsive app shell (`router.tsx`, `App.tsx`, `components/layout/AppShell.tsx`):**
   - Extend custom History router with dynamic path matching (`/app/resources/:resourceId`, `/app/resources/:resourceId/edit`), UUID validation, document title updates, safe `returnTo` redirects, and dirty-form navigation guard + `beforeunload`.
   - Desktop fixed sidebar + Tablet adaptive bar/drawer + Mobile compact header & accessible modal drawer (`Escape`, focus restore, scroll lock).
   - Preserve all existing auth/account routes under a cohesive SaveDue design language.
7. **Complete Stage 06 pages (`apps/web/src/pages/`):**
   - `/app` — Resource Library (`Load More` cursor pagination, compact scannable rows/cards, favourite/archive/restore/delete/edit/open/select, explicit-scope bulk toolbar for all 6 actions + bulk delete confirm, category/tag dictionary lookup maps).
   - `/app/resources/new` — Save Link (URL-only required, progressive disclosure for title/description/category/tags/note, duplicate alert w/ link to `existingResourceId`).
   - `/app/resources/:resourceId` — Resource Detail (safe external URL opening, full plain-text multiline private note, category/tags, favourite/archive/restore/delete, timestamps).
   - `/app/resources/:resourceId/edit` — Edit Resource (explicit `expectedVersion`, omit vs `null` vs `[]`, version-conflict refetch preserving unsaved edits, dirty guard).
   - `/app/categories` & `/app/tags` — Full CRUD dictionaries with cursor `Load More`, Unicode validation, inline rename w/ `expectedVersion`, duplicate/quota/conflict handling, safe delete confirmation explaining unassignment preserves resources.
   - Updated `PublicPages.tsx` & `AccountPages.tsx` to SaveDue visual identity with zero "Working title" / stage chatter while preserving all auth contracts & accessibility.
8. **Automated verification:**
   - Vitest + RTL unit/component tests covering resource/org/bulk workflows, cache isolation & stale-session race, unsafe URL/XSS handling, error codes (`401/403/404/409/429/503`), dialogs/focus/contrast.
   - Playwright E2E Journeys A (full resource/org/bulk lifecycle), B (multi-account privacy + same-browser switching + sign-out cache clear), C (duplicate/conflict/rate-limit/expiry recovery), `@axe-core/playwright` scans across representative views, 5 viewports (`320×568`, `390×844`, `768×1024`, `1024×768`, `1440×900`), and 12+ inspected screenshots in `docs/stages/stage-06/screenshots/`.
   - Reuse `tests/support/verified-test-db.ts` fail-closed DB guard across all E2E tests.
   - Bundle audit, secret check, full regression suite, Stage 06 reports `01`–`09`, and `F:\saved-resources-stage-06-review.zip`.
