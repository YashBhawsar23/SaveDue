# Contributing

Thank you for contributing to **Saved Resources** (temporary working title; final product name undecided).

This project follows a strict **stage-gated development lifecycle**. Review [`docs/product/development-roadmap.md`](docs/product/development-roadmap.md) before starting work so changes stay within the currently approved stage.

## Development Workflow

1. Check the active stage scope and acceptance criteria before modifying code.
2. Create a focused branch from the integration branch for your change (do not rewrite shared history).
3. Keep changes minimal, readable, and strictly scoped to the task. Avoid speculative abstractions or premature dependencies.
4. Add or update automated tests for every behavioural change.
5. Update relevant documentation (including ADRs in `docs/decisions/` for significant architectural decisions).
6. Run the full non-mutating verification suite locally before opening a pull request:

   ```sh
   npm run check
   ```

7. Ensure the diff contains no secrets, local `.env` files, generated artifacts, or unrelated modifications.

## Code Standards

- **TypeScript strict mode:** Avoid `any`, unnecessary type assertions, and silent error suppression.
- **Formatting:** Prettier (`.prettierrc.json`) with LF line endings and two-space indentation (`.editorconfig`).
- **Linting:** ESLint flat config (`eslint.config.js`). Do not add blanket disable comments without written justification.
- **Naming:**
  - Directories and file names: `kebab-case` (React components may use `PascalCase.tsx` or concise `kebab-case.tsx`, consistent within a package).
  - Types, interfaces, and React components: `PascalCase`.
  - Functions, variables, and properties: `camelCase`.
  - Environment variables and module-level constants: `UPPER_SNAKE_CASE`.
- **Module boundaries:**
  - `apps/web` must never import backend-only modules, Node.js runtime APIs, or secrets.
  - `packages/shared` holds only genuinely shared contracts, schemas, and minimal pure helpers.
  - Validate environment variables at process boundaries using Zod and sanitise error output so values are never leaked.
- **Logging:** Use structured logs and never log raw credentials, tokens, private notes, or secret environment variables.

## Testing Expectations

- Write deterministic unit and integration tests that do not rely on live external sites, paid services, or production credentials.
- Clean up created resources (servers, listeners, temporary files).
- Do not skip failing tests or weaken assertions just to obtain a green run.
- See [`docs/testing/testing-strategy.md`](docs/testing/testing-strategy.md) for details.

## Pull Request Checklist

- [ ] Changes stay within the approved stage scope.
- [ ] `npm run check` passes locally (`format:check`, `lint`, `typecheck`, `test`, `build`).
- [ ] New or changed behaviour is covered by meaningful tests.
- [ ] Documentation and traceability are updated where applicable.
- [ ] No secrets, `.env` files, or build artifacts are included in the diff.
- [ ] Commit messages are concise and descriptive (e.g., `Set up project foundation`).
