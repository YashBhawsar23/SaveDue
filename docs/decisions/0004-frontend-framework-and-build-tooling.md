# ADR-0004: Frontend Framework and Build Tooling

- **Status:** Accepted
- **Date:** 2026-12-21

## Context

The frontend is an authenticated multi-user SaaS web application requiring fast interactivity, accessible UI patterns, strong TypeScript support, and clean separation from the backend API.

## Requirements

- Support desktop, tablet, and mobile responsive layouts targeting WCAG 2.2 AA.
- Fast local dev server and clean static production build.
- Minimal Stage 01 footprint (no premature routing, global state, or component libraries).

## Alternatives Considered

1. **Next.js / SSR meta-framework:** Adds server-runtime complexity and blurs the API/worker boundary when the backend is already Fastify.
2. **React + TypeScript + Vite + Tailwind CSS:** Lightweight SPA stack with mature testing tooling (Vitest + React Testing Library) and simple static deployment.

## Decision

Use **React 19 + TypeScript + Vite + Tailwind CSS v4** (`@tailwindcss/vite`) for `apps/web`. Defer React Router, TanStack Query, and accessible UI primitive libraries until Stage 06 when real views and API data flows exist.

## Rationale

Keeps Stage 01 lean while establishing the exact stack planned for Stage 06+.

## Advantages

- Fast HMR and production bundling.
- Simple proxy configuration to `apps/api` in local development.
- Static build assets deploy cleanly behind any CDN or reverse proxy.

## Trade-offs

- Client-rendered SPA lacks built-in SSR for public SEO pages (acceptable because the product is primarily a private authenticated application).

## Consequences

All interactive UI state, routing, and API fetching will be added incrementally starting in Stage 03/06.

## Reconsideration Triggers

Need for server-rendered public content or SEO-heavy marketing/public-sharing pages (which could be served separately if ever required).
