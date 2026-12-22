# SaveDue Design System

## 1. Principles

1. **Calm, daily-use utility:** Keep interfaces quiet, scannable, and content-first. Prioritise saved links, titles, categories, tags, and actions over decorative chrome.
2. **Honest states:** Show explicit loading, empty, error, conflict, and confirmation states. Never fabricate counts, AI summaries, or fake Undo actions.
3. **Zero external runtime assets:** System-native grotesque and monospace font stacks plus lightweight inline SVG icons — zero third-party CDNs, font requests, or trackers.
4. **Accessible by default:** Semantic HTML, WCAG 2.2 AA contrast targets, instant colour transitions on navigation (`transition-none`), visible focus rings, keyboard-operable dialogs and menus, and `prefers-reduced-motion` support.

## 2. Semantic Colour Palette

| Token (`CSS var`)     | Hex       | Usage                                         | Contrast note                   |
| --------------------- | --------- | --------------------------------------------- | ------------------------------- |
| `--sd-bg`             | `#f7f7f5` | Warm stone application background             | Base canvas                     |
| `--sd-surface`        | `#ffffff` | Primary cards, sidebar, header, dialogs       | Elevated surface                |
| `--sd-surface-subtle` | `#f0f0ec` | Secondary wells, tag chips, hover surfaces    | Subtle separation               |
| `--sd-surface-select` | `#e6f2ef` | Selected resource rows / active bulk tint     | Paired w/ border + checkbox     |
| `--sd-ink`            | `#141817` | Headings, primary body text                   | `>17:1` on white, `>15.5:1` bg  |
| `--sd-ink-secondary`  | `#3f4946` | Descriptions, metadata, nav labels            | `>9.0:1` on white               |
| `--sd-ink-muted`      | `#5c6662` | Timestamps, URLs, helper text, placeholders   | `>5.5:1` on white, `>5.1:1` sub |
| `--sd-border`         | `#d8ddd9` | Default hairline borders & dividers           | Subtle structural line          |
| `--sd-border-strong`  | `#b8c2bd` | Input borders, emphasized dividers            | Interactive affordance          |
| `--sd-accent`         | `#0f5c4e` | Primary actions, active nav, SaveDue brand    | `7.8:1` white text on accent    |
| `--sd-accent-hover`   | `#0b473c` | Hover state for primary buttons               | `10.0:1` white text             |
| `--sd-accent-soft`    | `#e6f2ef` | Soft accent badge / active indicator surface  | Paired w/ `#0b473c` text        |
| `--sd-danger`         | `#b42318` | Destructive confirm actions                   | `6.3:1` white text              |
| `--sd-danger-soft`    | `#fef3f2` | Error banners & destructive callouts          | `#912018` text (`>7:1`)         |
| `--sd-danger-border`  | `#fecdca` | Error / destructive callout border            | Pairs with `--sd-danger-soft`   |
| `--sd-success-soft`   | `#ecfdf3` | Success confirmation banners                  | `#065f46` text (`>7:1`)         |
| `--sd-warning-soft`   | `#fff7ed` | Conflict / archived / rate-limit alerts       | `#9a3412` text (`>6.5:1`)       |
| `--sd-star`           | `#b45309` | Favourite star active icon                    | `>4.6:1` on white               |
| `--sd-focus`          | `#0f5c4e` | `2px solid` focus-visible outline (`2px` off) | Clearly visible on all surfaces |

## 3. Typography

- **Sans stack (`--sd-font-sans`):** `ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif`.
- **Mono stack (`--sd-font-mono`):** `ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace`.
- **Scale:**
  - Display / Auth heading: `1.75rem–2rem` (`28–32px`), weight `600`, tracking `-0.025em`, line-height `1.2`.
  - Page title (`h1`): `1.5rem` (`24px`), weight `600`, tracking `-0.02em`, line-height `1.25`.
  - Section heading (`h2`): `1.0625rem–1.125rem` (`17–18px`), weight `600`, line-height `1.35`.
  - Body / inputs: `0.875rem` (`14px`) to `0.9375rem` (`15px`), line-height `1.5`.
  - Compact metadata / badges / hints: `0.75rem` (`12px`), line-height `1.4`.

## 4. Spacing, Surfaces, Radii & Shadows

- **Spacing:** `4px` base grid (`gap-1.5` `6px`, `gap-2` `8px`, `gap-3` `12px`, `gap-4` `16px`, `p-5` `20px`, `p-6` `24px`).
- **Radii:** Tight, modern utility feel — inputs/buttons `8px` (`--sd-radius-md`), cards/dialogs `12px` (`--sd-radius-lg`), badges/tags `9999px` or `6px`.
- **Shadows:** Minimal elevation — `--sd-shadow-xs` for crisp cards/buttons, `--sd-shadow-lg` reserved strictly for modal dialogs and mobile drawers.

## 5. Iconography & Motion

- Inline `16–20px` stroke-based SVG icons (`strokeWidth="1.75"`, `aria-hidden="true"`) in `apps/web/src/components/ui/Icons.tsx`. No icon library dependency.
- **Motion:** Restrained opacity/transform feedback (`120–160ms`). **Navigation links explicitly use `transition-none`** so foreground and background colours never interpolate through low-contrast intermediate values. Global `prefers-reduced-motion: reduce` collapses animations/transitions.

## 6. Breakpoints & Layout

- **Mobile (`320px–767px`):** Compact sticky header (`56px`), visible **Save link** button, accessible menu button opening modal navigation drawer, single-column stacked cards & forms.
- **Tablet (`768px–1023px`):** Compact header + accessible drawer (or wide single-column workspace with comfortable padding; never squeezes desktop sidebar alongside narrow forms).
- **Desktop (`1024px+`):** Persistent `240px` left sidebar with SaveDue wordmark, primary Save Link CTA, navigation (`Library`, `Categories`, `Tags`), account settings links, user summary & Sign out, plus fluid main content (`max-w-5xl`).

## 7. Component States, Forms & Feedback

- Every interactive primitive defines default, hover, focus-visible (`2px solid --sd-focus`), active, disabled (`opacity-60`, `cursor-not-allowed`), and loading states.
- Native HTML `<label>`, `aria-invalid`, `aria-describedby`, `role="alert"` for errors, `role="status"` + `aria-live="polite"` for loading/toast announcements.
- Destructive dialogs default focus to **Cancel**, trap Tab focus inside the dialog, support `Escape`, lock background scrolling, and restore focus to the triggering element on close.
