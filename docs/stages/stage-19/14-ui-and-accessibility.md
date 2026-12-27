# Stage 19 — Legal Pages UI, Responsiveness and Accessibility

## 1. Added Routes (`apps/web/src/pages/LegalPages.tsx`)

Lazily loaded via `React.lazy` in `apps/web/src/App.tsx` (isolated chunk: `LegalPages-DsynfyNU.js`, `9.59 kB` raw / `3.34 kB` gzip) and linked from `HomeFooter.tsx` and `Layout.tsx`:

- `/privacy` — Privacy Policy (honest server-side disclosures, explicit "not end-to-end encrypted or anonymous", owner read-only directory limits, Render/Neon/Brevo/optional-Groq processors, session cookies, deletion/retention).
- `/terms` — Terms of Use (restricted private beta, free-tier no-SLA caveat, acceptable use, content ownership, termination).
- `/contact` — Contact page (operator placeholders, warning never to send passwords/tokens/API keys, self-service deletion pointer).

Zero invented legal details: placeholders `[LEGAL_ENTITY_OR_OPERATOR_NAME]`, `[JURISDICTION]`, and `[OWNER_CONTACT_EMAIL]` remain clearly marked for operator review before public launch.

## 2. Playwright Responsive & WCAG 2.2 AA `axe-core` Audit

Tested against the compiled production build (`apps/web/dist`) with `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`:

| Route      | Viewport   | `scrollWidth` / `innerWidth` | Horizontal Overflow | `axe-core` Violations |
| ---------- | ---------- | ---------------------------- | ------------------- | --------------------- |
| `/privacy` | `1440×900` | `1440` / `1440`              | No                  | `0`                   |
| `/privacy` | `320×700`  | `320` / `320`                | No                  | `0`                   |
| `/terms`   | `1440×900` | `1440` / `1440`              | No                  | `0`                   |
| `/terms`   | `320×700`  | `320` / `320`                | No                  | `0`                   |
| `/contact` | `1440×900` | `1440` / `1440`              | No                  | `0`                   |
| `/contact` | `320×700`  | `320` / `320`                | No                  | `0`                   |

## 3. Visual Artifacts

- `docs/stages/stage-19/screenshots/privacy-desktop.png`
- `docs/stages/stage-19/screenshots/privacy-mobile320.png`
- `docs/stages/stage-19/screenshots/terms-desktop.png`
- `docs/stages/stage-19/screenshots/contact-desktop.png`

Visually reviewed desktop and `320px` captures: matches SaveDue's charcoal neo-brutalist card styling, `#fdf5e9` canvas, yellow badge, display typography, header, and footer.
