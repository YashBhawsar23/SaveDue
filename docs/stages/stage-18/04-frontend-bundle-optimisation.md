# Stage 18 — Frontend Bundle and Loading Optimisation

## Architecture Changes

1. **Route-level code splitting ([App.tsx](file:///F:/saved-resources/apps/web/src/App.tsx)):**
   - `HomePage` remains eager for zero-hop `/` rendering.
   - `PublicPages` (`RegisterPage`, `SignInPage`, `VerifyEmailPendingPage`, `VerifyEmailResultPage`, `ForgotPasswordPage`, `ResetPasswordPage`, `AccountDeletedPage`) share one `17.09 kB` (`4.42 kB` gzip) chunk so switching between `/sign-in` and `/register` incurs zero additional fetch.
   - `UnsubscribePage` splits cleanly into `3.98 kB` (`1.52 kB` gzip).
   - `ProtectedShell` ([ProtectedShell.tsx](file:///F:/saved-resources/apps/web/src/components/layout/ProtectedShell.tsx)) wraps `UserQueryProvider` (`@tanstack/react-query`) and `AppShell` so **zero** query-client or workspace navigation bytes load on public/auth routes.
   - `OwnerDashboardPage` splits into its own isolated `10.52 kB` (`3.33 kB` gzip) chunk so ordinary users never download owner administration UI code.
   - `ProtectedWorkspace` triggers `loadProtectedShell()` and the active route's preload function **in parallel** once authenticated, eliminating the sequential shell → page waterfall.
2. **Stale-chunk recovery & accessible loading ([RouteBoundary.tsx](file:///F:/saved-resources/apps/web/src/components/RouteBoundary.tsx), [route-boundary-utils.ts](file:///F:/saved-resources/apps/web/src/components/route-boundary-utils.ts)):**
   - Recognizes dynamic-import failures and performs at most **one** reload per tab via `sessionStorage` key `savedue:chunk-reload-attempted` (cleared on successful route mount).
   - Falls back cleanly to a keyboard-accessible alert (`Reload page` / `Go home`) if storage is restricted or reload already occurred.
   - `RouteLoadingFallback` renders `role="status"`, `aria-live="polite"`, `aria-busy="true"`, reduced-motion-safe spinner, and route-matched `minHeightClass` (`580px` register, `520px` sign-in, `360px` single-card auth) to keep CLS near `0.00`.
   - `RouteContentFocus` moves focus to `main h1` once a lazy route finishes mounting.
3. **Dead code removed:** Deleted unused legacy `HomePage` export and 6 unused imports from [PublicPages.tsx](file:///F:/saved-resources/apps/web/src/pages/PublicPages.tsx).

## Final Chunk Breakdown (`vite build`, 0 warnings)

- Entry `index-NQd08xwP.js`: **`348.08 kB`** (`103.80 kB` gzip) — down from `634.92 kB` (`171.01 kB` gzip) (**-45.2% raw / -39.3% gzip**).
- CSS `index-BY7E1BB2.css`: **`58.10 kB`** (`11.47 kB` gzip).
- Key split chunks: `ResourceDetailPage` (`49.09 kB`), `DashboardPage` (`32.84 kB`), `LibraryPage` (`30.38 kB`), `query-utils` (`25.04 kB`), `AccountPages` (`21.75 kB`), `ProtectedShell` (`18.33 kB`), `PublicPages` (`17.09 kB`), `EditResourcePage` (`15.33 kB`), `RemindersPage` (`10.91 kB`), `OwnerDashboardPage` (`10.52 kB`), `DictionaryPages` (`8.47 kB`), `SaveResourcePage` (`8.15 kB`), `NotificationsPage` (`5.74 kB`), `UnsubscribePage` (`3.98 kB`).

## Bundle Safety Verification

Entry chunk inspection (`index-VqSgcRc3.js` / `347,665 B`):

- `hasOwnerTable: false`, `hasEnrich: false`, `hasTanstack: false`, `hasNodeProto: false`, `hasZod: false`, `hasJsxDev: false`.
- _(Small owner capability flag helper from `lib/owner-api.ts` remains imported by `auth-context.tsx` so session transitions can immediately revoke owner capability state; the entire `OwnerDashboardPage` UI chunk is strictly isolated.)_
