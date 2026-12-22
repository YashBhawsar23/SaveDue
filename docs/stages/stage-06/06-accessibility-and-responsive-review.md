# Stage 06 — Accessibility and Responsive Review

## 1. Accessibility Controls

- **Semantic landmarks**: `<header>`, `<nav aria-label="Primary">`, `<main id="main-content">`, `<footer>` (public), `<aside>` sidebar (desktop authenticated), plus `"Skip to main content"` link.
- **Colour contrast**: Primary accent `#0f5c4e` on `#ffffff` (~7.8:1), primary ink `#141817` on `#f7f7f5` (~17:1), muted ink `#5c6662` on `#f7f7f5` (>5.1:1), checked tag pills use soft teal `#e6f2ef` with `#0f5c4e` ink and visible native checkboxes.
- **Instant navigation contrast**: All navigation links preserve `transition-none` (`transitionDuration: 0s`), verified in both `App.test.tsx` and `auth.spec.ts` across public and authenticated nav bars.
- **Keyboard & focus management**:
  - `2px solid #0f5c4e` `:focus-visible` outlines on interactive controls.
  - Programmatic route heading focus (`main h1[tabindex="-1"]`) supports screen-reader navigation; non-interactive heading focus ring suppressed visually (`outline: none`) following screenshot inspection.
  - Required `*` indicators sit outside `<label>` elements so exact accessible names remain clean (`"Password"`, `"Display name"`, `"Email address"`).
  - Mobile drawer and `Modal` / `ConfirmDialog` trap focus, lock body scroll, dismiss on `Escape`, restore opener focus, and focus `Cancel` initially on destructive dialogs.
  - Live feedback uses `role="status"` / `role="alert"` and a polite toast container.
- **Reduced motion**: Existing `prefers-reduced-motion: reduce` stylesheet rule retained.

## 2. Responsive Breakpoints Checked

Both public home and populated Library were verified for zero horizontal overflow across all five required viewports:

- `320×568` (small mobile)
- `390×844` (standard mobile)
- `768×1024` (tablet)
- `1024×768` (compact laptop)
- `1440×900` (desktop)

## 3. Visual Inspection Findings & Fixes

All 14 screenshots in `docs/stages/stage-06/screenshots/` were inspected directly:

1. **Programmatic `<h1>` focus box (`01`–`03`)**: Removed visual border around non-interactive `main h1[tabindex="-1"]` on initial route load while retaining programmatic focus for assistive technology and visible focus rings on interactive elements.
2. **Mobile card action wrapping (`12-library-mobile.png`)**: Stacked row quick-action buttons below the title/URL metadata on `< sm` viewports (`flex-col sm:flex-row`) so titles and URLs use the full card width cleanly, and removed middle-dot separators that wrapped awkwardly to leading lines.
3. **Tag checkbox clarity (`05`, `08`)**: Replaced `sr-only` tag checkboxes with visible native checkboxes inside high-contrast soft-teal checked pills for better Forced Colors, screen reader, and pointer reliability.

> Note: Automated axe-core checks (`wcag2a`, `wcag2aa`, `wcag21aa`, `wcag22aa`) reported zero serious or critical violations across tested views, which improves confidence without guaranteeing full WCAG compliance across every assistive technology or user configuration.
