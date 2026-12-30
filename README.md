# SaveDue

## About SaveDue

SaveDue is a web application for saving, organising and revisiting useful links with context. People often collect articles, job openings, tools and research across open browser tabs, bookmarks or self-messages, only to forget why a link mattered when they return to it later.

Unlike traditional browser bookmarking, which stores little more than a URL and a folder name, SaveDue brings each saved link together with personal notes, structured organisation, optional AI-assisted summaries and scheduled revisit reminders. The result is a private, searchable library built to turn scattered discoveries into resources you can act on when the timing is right.

## Key Features

- **Account management and private libraries:** Register with email verification, sign in securely across devices and manage your profile, timezone, password and active sessions. Each user’s saved links, notes and reminders stay private to their account.
- **Quick link capture:** Save a link directly with a URL, or use the floating Quick Save panel on desktop and mobile to add a link, personal note and optional reminder without leaving the page you are viewing.
- **Automatic webpage extraction:** Automatically fetches readable metadata and page content for eligible public links, falling back cleanly when a page cannot be accessed.
- **Optional AI-assisted organisation:** Opt in to receive structured summaries, descriptions, category and tag suggestions, and potential deadline hints without overwriting your own edits. Personal notes are excluded from AI processing.
- **Categories, tags, notes and favourites:** Organise saved resources with custom categories, tags, favourite markers and private notes explaining why you saved them.
- **Search, filtering and sorting:** Find resources quickly using full-text search alongside filters, sorting options, archive and restore controls, and bulk actions.
- **Related resource discovery:** Surface related links already in your library when reviewing a saved resource.
- **Dashboard and lifecycle management:** View recent saves, processing status, upcoming reminders and triage items from a single dashboard.
- **Reminders and notifications:** Schedule timezone-aware revisit reminders with snooze, reschedule and completion controls, delivered through an in-app notification centre and optional reminder emails with preference and unsubscribe controls.
- **Responsive Progressive Web App:** Works across desktop and mobile screens and can be installed on supported browsers, with app shortcuts, update notifications and a branded offline fallback screen when you lose connectivity. SaveDue requires an internet connection to access your library and save new links.

## Technology Stack

| Category                      | Technology                                               | Purpose                                                                                  |
| ----------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Frontend                      | React, TypeScript, Vite, Tailwind CSS, TanStack Query    | Responsive user interface, client-side routing, state caching and asset bundling         |
| Backend                       | Node.js, Fastify, Zod                                    | REST API, request validation, static web serving and operational endpoints               |
| Database                      | PostgreSQL (Neon), node-pg-migrate, pg                   | Persistent data storage, row-level isolation and versioned schema migrations             |
| Authentication                | Better Auth, Kysely                                      | Email verification, sessions, password resets and account lifecycle management           |
| AI integration                | Groq API                                                 | Optional opt-in structured descriptions, categorisation and deadline hints               |
| Website content extraction    | LinkeDOM, Mozilla Readability                            | Safe parsing of public webpages into metadata and readable excerpts                      |
| Background job processing     | Custom Node.js worker with PostgreSQL job queue          | Asynchronous extraction, AI enrichment, reminder discovery and email dispatch            |
| Email delivery                | Brevo                                                    | Transactional verification, password-reset and optional reminder emails                  |
| Scheduling                    | Cloudflare Workers Cron Triggers                         | Periodic invocation of background worker batches and cleanup tasks                       |
| Progressive Web App           | Web App Manifest, custom build-integrated Service Worker | Installability, app shortcuts, static asset caching, update notices and offline fallback |
| Testing and accessibility     | Vitest, Testing Library, Playwright, axe-core            | Unit, component, database integration, end-to-end and accessibility checks               |
| Deployment and infrastructure | Render                                                   | Single-origin hosting for the API and compiled web application                           |
| Availability monitoring       | UptimeRobot                                              | Periodic HTTP health-check monitoring                                                    |
| CI/CD                         | GitHub Actions                                           | Automated formatting, linting, typechecking, testing, auditing and builds                |
