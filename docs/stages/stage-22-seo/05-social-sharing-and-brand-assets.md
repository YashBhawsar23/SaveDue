# Stage 22 — Social Sharing and Brand Assets

## 1. Added Public Assets

| File                           | Public URL      | MIME Type       | Dimensions / Sizes | Size (bytes) | Notes                                                                                                    |
| ------------------------------ | --------------- | --------------- | ------------------ | ------------ | -------------------------------------------------------------------------------------------------------- |
| `apps/web/public/og-image.png` | `/og-image.png` | `image/png`     | `1200 × 630`       | `169,640`    | Branded neo-brutalist preview matching SaveDue cream/yellow/royal-blue/lavender identity; zero user data |
| `apps/web/public/favicon.svg`  | `/favicon.svg`  | `image/svg+xml` | Vector (`32×32`)   | `396`        | Canonical SaveDue yellow bookmark mark                                                                   |
| `apps/web/public/favicon.ico`  | `/favicon.ico`  | `image/x-icon`  | `16`, `32`, `48`   | `3,978`      | Multi-size legacy/crawler favicon generated from `icon-512.png`                                          |

Existing PWA icons (`/icons/icon-192.png`, `/icons/icon-512.png`, `/icons/apple-touch-icon.png`) are preserved unchanged.

## 2. Social Card Copy

Both `/` and `/extension` emit explicit Open Graph (`og:image`, `og:image:width`, `og:image:height`, `og:image:alt`) and Twitter/X (`twitter:card="summary_large_image"`) metadata pointing to `https://savedue.online/og-image.png` with distinct page titles and descriptions:

- **Homepage (`/`):** `SaveDue – Bookmark Manager with Notes & Reminders`
- **Extension (`/extension`):** `SaveDue Browser Extension – Save Links from Chrome, Edge & Brave`

Alt text: `SaveDue bookmark manager preview: Save what matters. Remember why. Revisit when it counts.`

## 3. Caching & PWA Isolation

- `apps/web/pwa/build-sw.mjs` only precaches `/manifest.webmanifest`, `/offline.html`, `/offline.css`, `/assets/*`, and `/icons/*`.
- `/og-image.png`, `/favicon.svg`, `/favicon.ico`, and `dist/seo/*` are **not** precached, keeping the service worker install payload and cache budget unchanged.
- `apps/api/src/static-web.ts` serves `/og-image.png`, `/favicon.svg`, and `/favicon.ico` with exact MIME types and `Cache-Control: no-cache` (allowing safe future artwork updates without breaking immutable asset hashing).

## 4. Visual Evidence

- `docs/stages/stage-22-seo/screenshots/home-no-js-1280.png` — Homepage rendered with JavaScript disabled, verifying semantic HTML and pastel badge colours under strict CSP.
- `docs/stages/stage-22-seo/screenshots/home-desktop-1440.png` — Desktop homepage (`1440×900`).
- `docs/stages/stage-22-seo/screenshots/home-mobile-390.png` — Mobile homepage (`390×844`).
- `docs/stages/stage-22-seo/screenshots/extension-desktop-1440.png` — Browser extension guide (`1440×900`).

Live third-party social scraper verification (LinkedIn Post Inspector, X Card Validator, WhatsApp/Telegram previews) must be completed after production deployment (`NOT VERIFIED` prior to deploy).
