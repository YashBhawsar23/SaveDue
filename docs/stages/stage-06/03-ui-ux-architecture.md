# Stage 06 — UI/UX Architecture

## 1. Visual Direction and Branding

- Public product branding uses **SaveDue** consistently across the HTML `<title>`, meta description, header, sidebar, landing page, and auth flows.
- Legacy placeholder labels (`Working title`, `saved-resources` footer notes, `Stage 03 Account Foundation`, and `Final product name remains undecided`) have been removed from ordinary user-facing screens while preserving `saved-resources` for internal workspace package and database identifiers.
- Original warm stone + deep forest teal design tokens (`docs/design/design-system.md`) are declared once via Tailwind v4 `@theme` and `:root` custom properties in `apps/web/src/index.css`. Zero external fonts, icon CDNs, third-party trackers, or copied brand assets are used.

## 2. Shell and Navigation Architecture

| Surface                              | Layout                                                                                                          | Primary Routes                                                                                                                                                                                                                          |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public shell (`Layout.tsx`)          | Calm top header, centred content column (`max-w-5xl`), concise footer                                           | `/`, `/register`, `/sign-in`, `/verify-email-pending`, `/verify-email`, `/forgot-password`, `/reset-password`, `/account-deleted`                                                                                                       |
| Authenticated shell (`AppShell.tsx`) | Fixed `240px` left sidebar on desktop (`lg:`); compact sticky header + modal navigation drawer on tablet/mobile | `/app`, `/app/resources/new`, `/app/resources/:resourceId`, `/app/resources/:resourceId/edit`, `/app/categories`, `/app/tags`, `/settings`, `/settings/profile`, `/settings/password`, `/settings/sessions`, `/settings/delete-account` |

### Navigation Contrast Safety

All primary navigation links in both `Layout.tsx` and `AppShell.tsx` keep `transition-none` (`transitionDuration: 0s`) to prevent the historical Stage 03 low-contrast intermediate colour interpolation defect during route changes.

## 3. Component System (`apps/web/src/components/ui/`)

- `Icons.tsx`: geometric SaveDue brand mark (`BrandMark`) and crisp inline SVG stroke icons (`aria-hidden="true"`).
- `Button.tsx` + `button-styles.ts`: `primary`, `secondary`, `ghost`, `danger`, `danger-outline` variants; `sm`, `md`, `icon` sizes; loading state with `aria-busy`.
- `Field.tsx` + `field-styles.ts`: `FormField`, `TextInput`, `TextArea`, `Select` with visual required markers placed **outside** `<label>` so accessible names remain exact.
- `Badge.tsx`, `Alert.tsx`, `EmptyState.tsx`, `Skeleton.tsx`, `Toast.tsx` (`aria-live="polite"`).
- `Modal.tsx`: accessible dialog and `ConfirmDialog` with focus trap, `Escape` dismissal, body scroll lock, focus restoration, and default focus on `Cancel` for destructive confirmations.
- `ResourceFormFields.tsx`: shared `CategorySelect` and `TagSelector` (visible native checkboxes inside high-contrast soft-teal pills, max 20 tags cap, cursor `Load more`).

## 4. User Flows and Progressive Disclosure

- **Library (`/app`)**: cursor-paginated scannable list showing title (or hostname fallback), safe external link (`target="_blank" rel="noopener noreferrer"`), full URL for untitled links (avoiding duplicate hostname lines), optional description, category/tag pills, favourite/archived badges, and `"Has note"` indicator (never exposing note body text in list views). Includes honest loaded-view filter strip (`All`, `Active`, `Favourites`, `Archived`) and bulk action toolbar (max 50 unique resources, exact `expectedVersion`, conflict selection preservation).
- **Save link (`/app/resources/new`)**: URL-only required with collapsible progressive disclosure for optional title, description, category, tags, and plain-text private note. Duplicate `409 RESOURCE_DUPLICATE` preserves the draft and links to `existingResourceId`.
- **Detail (`/app/resources/:resourceId`)**: full safe URL, plain-text multiline private note, category/tags, quick actions, timezone-formatted timestamps, revision indicator, UUID validation, and safe `404` handling.
- **Edit (`/app/resources/:resourceId/edit`)**: explicit `expectedVersion`, changed-field-only `PATCH`, `null` clears optional fields, `tagIds: []` clears tags, dirty-navigation confirmation (`DirtyGuardProvider` + `beforeunload`), and `409 RESOURCE_VERSION_CONFLICT` draft preservation with explicit reload button.
- **Categories & Tags (`/app/categories`, `/app/tags`)**: single-query-per-page CRUD with shared Unicode validation (`dictionaryName`), cursor `Load more`, inline rename with `expectedVersion`, and delete confirmations explaining that links are preserved.
