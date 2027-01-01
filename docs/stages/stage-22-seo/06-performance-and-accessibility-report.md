# Stage 22 / 22-R — Performance and Accessibility Report

## 1. Measurement Methodology

> **Important:** These are **local laboratory measurements** collected via headless Chromium + CDP `PerformanceObserver` against the real Fastify production server (`NODE_ENV=production`, strict CSP, `SERVE_STATIC_WEB=true`, 3 runs per profile). They are **not** real-user Core Web Vitals field data.
>
> - **Lighthouse CLI Performance Score:** `NOT VERIFIED` (Lighthouse CLI is not installed in this repository; no dependency added).
> - **Real-user INP (Interaction to Next Paint) & CrUX field data:** `NOT VERIFIED` (unavailable prior to live traffic).

## 2. Before vs. After Comparison (Pre-Stage 22 `c0f48e6` vs. Stage 22-R)

Median values across **3 runs** per profile (range shown in parentheses where non-zero):

### Homepage (`/`)

| Metric                     | Desktop Baseline (`c0f48e6`) | Desktop Stage 22-R       | Mobile Baseline (`4× CPU, Slow 4G`) | Mobile Stage 22-R (`4× CPU, Slow 4G`) |
| -------------------------- | ---------------------------- | ------------------------ | ----------------------------------- | ------------------------------------- |
| **FCP**                    | `552 ms` (`528–952`)         | **`396 ms`** (`372–484`) | `2,944 ms` (`2,884–2,948`)          | **`1,728 ms`** (`1,680–1,752`)        |
| **LCP**                    | `552 ms` (`528–952`)         | **`476 ms`** (`456–572`) | `2,944 ms` (`2,884–2,948`)          | **`1,728 ms`** (`1,680–1,752`)        |
| **CLS**                    | `0`                          | **`0`**                  | `0`                                 | **`0`**                               |
| **TBT**                    | `0 ms`                       | **`0 ms`**               | `0 ms`                              | `12 ms` (`0–12`)                      |
| **Layout shifts (max)**    | `0`                          | **`0`**                  | `0`                                 | **`0`**                               |
| **Initial HTML (decoded)** | `1,697 B`                    | `55,882 B`               | `1,697 B`                           | `55,882 B`                            |
| **JS bundle (decoded)**    | `338,225 B`                  | `343,810 B` (`+1.65%`)   | `338,225 B`                         | `343,810 B` (`+1.65%`)                |
| **CSS bundle (decoded)**   | `66,379 B`                   | `66,412 B` (`+0.05%`)    | `66,379 B`                          | `66,412 B` (`+0.05%`)                 |

**Headline finding:** Build-time prerendering cut simulated mobile FCP and LCP on `/` by **1,216 ms (−41%)** and desktop FCP by **156 ms (−28%)**, with **CLS = 0** and `0` layout shifts across all runs.

### Browser Extension Guide (`/extension`)

| Metric                     | Desktop Baseline (`c0f48e6`) | Desktop Stage 22-R     | Mobile Baseline (`4× CPU, Slow 4G`) | Mobile Stage 22-R (`4× CPU, Slow 4G`) |
| -------------------------- | ---------------------------- | ---------------------- | ----------------------------------- | ------------------------------------- |
| **FCP**                    | `276 ms` (`268–296`)         | `276 ms` (`252–280`)   | `2,500 ms` (`2,464–2,612`)          | **`1,752 ms`** (`1,672–1,864`)        |
| **LCP**                    | `472 ms` (`448–516`)         | `600 ms` (`356–628`)   | `3,176 ms` (`3,036–3,200`)          | **`1,752 ms`** (`1,672–1,864`)        |
| **CLS** _(pre-existing)_   | `0.465`                      | `0.465` (`0–0.465`)    | `0.827`                             | `0.827`                               |
| **TBT**                    | `108 ms` (`90–120`)          | **`0 ms`**             | `204 ms` (`136–268`)                | **`29 ms`** (`24–55`)                 |
| **Initial HTML (decoded)** | `1,697 B`                    | `15,427 B`             | `1,697 B`                           | `15,427 B`                            |
| **JS bundle (decoded)**    | `347,787 B`                  | `353,372 B` (`+1.61%`) | `347,787 B`                         | `353,372 B` (`+1.61%`)                |
| **CSS bundle (decoded)**   | `66,379 B`                   | `66,412 B` (`+0.05%`)  | `66,379 B`                          | `66,412 B` (`+0.05%`)                 |

- **Pre-existing `/extension` CLS note:** The measured CLS (`0.465` desktop, `0.827` mobile) is **identical** to the pre-Stage 22 baseline (`c0f48e6`) — caused by `ExtensionGuidePage` being a lazy-loaded route (`RouteLoadingFallback` `min-h-[360px]` replaced when the chunk resolves), not by Stage 22 prerendering. Preloading or eagerly bundling `ExtensionGuidePage` can be evaluated in a future performance pass if desired.

## 3. `createRoot()` Visual Stability Check (`FIX-S22R-05`)

Comparing the `<h1>` bounding rectangle on `/` between JavaScript-disabled prerendered paint and post-`createRoot()` mount:

- **Desktop (`1440×900`):** `noJsH1 = { top: 148.38, height: 252 }` vs. `jsH1 = { top: 148.38, height: 252 }` (**0.00 px shift**).
- **Mobile (`390×844`):** `noJsH1 = { top: 102, height: 151.19 }` vs. `jsH1 = { top: 102, height: 151.19 }` (**0.00 px shift**).
- **Layout-shift entries on `/`:** `0` across all 6 desktop + mobile runs.

Retaining `createRoot()` introduces **zero** measurable layout shift or visual jump on `/`, avoiding unnecessary `hydrateRoot()` complexity and timezone/viewport mismatch warnings.

_(Note: on `/extension`, the `domcontentloaded` JS-disabled measurement captured `<h1>` position before the external stylesheet loaded, producing a transient pre-CSS reading; once styled, the prerendered and JS-rendered extension headings match cleanly.)_

## 4. Accessibility & Responsive Verification

- **axe-core (`/`):** `0` violations at `1440×900`.
- **axe-core (`/extension`):** `0` violations at `1440×900`.
- **Horizontal overflow (`<= 1px`):** Passed on `/` and `/extension` across `320`, `390`, `480`, `768`, `1024`, and `1440px`.
- **No-JS styling:** Pastel hero icon badges render with full colour under strict `style-src 'self'`.
