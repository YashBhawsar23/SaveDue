# Stage 01 — Preflight Assessment

- **Date:** 2026-12-21
- **Active Workspace Supplied:** `F:\` (drive root, not a Git repository)
- **Target Repository Created:** `F:\saved-resources` (explicitly confirmed with user)

## 1. Existing Repository Inspection

- `F:\` itself is **not** a Git repository and contains multiple unrelated personal folders and files (not inspected).
- An existing repository `F:\link-vault` was detected on `F:\`. Inspection of its `README.md`, `package.json`, and Git history revealed:
  - Branch: `main` (clean working tree, ahead of `origin/main` by 2 commits).
  - Project name: `savedue` (formerly `link-vault`).
  - Existing commits:
    - `eff0e7c chore: rename project to SaveDue`
    - `bc0e7fe feat: implement Stage 2 accounts, Better Auth sessions, and PostgreSQL RLS`
    - `e449f86 chore: establish Stage 1 foundation shell, CI, and architecture record`
- **Conflict Identified:** `F:\link-vault` already contains Stage 2 code (`better-auth`, `pg`, PostgreSQL migrations, RLS). Modifying it would conflict with the strict Stage 01-only scope.
- **User Decision:** Confirmed creating a brand-new folder `F:\saved-resources` and leaving `F:\link-vault` and all other folders on `F:\` completely untouched.
- **Starting Git State (`F:\saved-resources`):** New empty directory initialised with `git init -b main` (no commits created, no remote configured).

## 2. Local Development Environment

| Tool / Runtime      | Detected Version / Path                          | Notes                                           |
| ------------------- | ------------------------------------------------ | ----------------------------------------------- |
| Operating System    | `Microsoft Windows NT 10.0.19045.0` (Windows 10) | Windows PowerShell `5.1.19041.6456`             |
| Node.js             | `v22.14.0` (`C:\Program Files\nodejs\node.exe`)  | LTS release                                     |
| npm                 | `10.9.2` (`C:\Program Files\nodejs\npm.ps1`)     | Selected package manager                        |
| pnpm / yarn         | Not installed                                    | Not required                                    |
| Git                 | `2.48.1.windows.1`                               | Available                                       |
| Docker              | Not installed                                    | Not required for Stage 01                       |
| PostgreSQL (`psql`) | Not installed on `PATH`                          | Not required for Stage 01 (needed in Stage 02+) |
| VS Code             | `1.151.1`                                        | Available                                       |

## 3. Compatibility Findings Prior to Installing Dependencies

Querying the npm registry (`npm view`) identified three critical version mismatches that were resolved before installation:

1. **`jsdom@31.3.0` requires Node `^22.22.2 || ^24.15.0 || >=26.0.0`**, incompatible with local Node `22.14.0`. Selected `jsdom@^26.1.0` (`engines.node: >=18`).
2. **`typescript@7.1.2`** exceeds `typescript-eslint@8.76.0` peer dependency range `>=4.8.4 <6.1.0`. Selected `typescript@^5.9.3`.
3. **`@types/node@26.6.12`** targets Node 26 rather than our Node 22 runtime. Selected `@types/node@^22.20.8`.

## 4. Constraints & Decisions Confirmed

- Temporary neutral identifier: `saved-resources` (display title: `Saved Resources`). Final product name and branding remain undecided.
- No existing user work modified or deleted.
- No Stage 02+ dependencies (`pg`, `drizzle-orm`, `better-auth`, queue libs, `linkedom`, `@mozilla/readability`, AI SDKs, email SDKs, Playwright) installed.
- No external service accounts, paid commitments, or hosting providers introduced.
