import { APP_WORKING_NAME, APP_WORKING_TAGLINE } from "@saved-resources/shared/constants";

export function App() {
  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:top-3 focus:left-3 focus:z-10 focus:rounded-md focus:bg-slate-900 focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-white focus:outline-2 focus:outline-offset-2 focus:outline-slate-900"
      >
        Skip to main content
      </a>

      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-2 px-4 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <span className="text-base font-semibold tracking-tight text-slate-900">
              {APP_WORKING_NAME}
            </span>
            <span className="rounded-full border border-slate-300 bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
              Working title
            </span>
          </div>
          <span className="text-xs font-medium text-slate-600">Stage 01 · Foundation</span>
        </div>
      </header>

      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto w-full max-w-4xl flex-1 px-4 py-10 focus:outline-none sm:px-6 sm:py-14"
      >
        <section aria-labelledby="foundation-heading" className="space-y-4">
          <p className="text-sm font-medium text-slate-600">Engineering foundation established</p>
          <h1
            id="foundation-heading"
            className="text-3xl font-semibold tracking-tight text-slate-900 sm:text-4xl"
          >
            {APP_WORKING_NAME}
          </h1>
          <p className="max-w-2xl text-base leading-relaxed text-slate-700">
            {APP_WORKING_TAGLINE}
          </p>
        </section>

        <section
          aria-labelledby="status-heading"
          className="mt-10 rounded-lg border border-slate-200 bg-white p-5 sm:p-6"
        >
          <h2 id="status-heading" className="text-lg font-semibold text-slate-900">
            Current stage scope
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-slate-700">
            This repository currently contains only the Stage 01 engineering foundation: workspace
            structure, documentation, minimal frontend shell, API health endpoint, standalone worker
            lifecycle, automated checks, and baseline CI configuration.
          </p>

          <dl className="mt-5 grid gap-4 border-t border-slate-100 pt-5 sm:grid-cols-3">
            <div>
              <dt className="text-xs font-medium tracking-wide text-slate-600 uppercase">
                Frontend
              </dt>
              <dd className="mt-1 text-sm font-medium text-slate-900">Minimal shell ready</dd>
            </div>
            <div>
              <dt className="text-xs font-medium tracking-wide text-slate-600 uppercase">
                API health
              </dt>
              <dd className="mt-1 text-sm font-medium text-slate-900">
                <code className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-800">
                  GET /health
                </code>
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium tracking-wide text-slate-600 uppercase">
                Background worker
              </dt>
              <dd className="mt-1 text-sm font-medium text-slate-900">Smoke lifecycle only</dd>
            </div>
          </dl>
        </section>

        <section
          aria-labelledby="notice-heading"
          className="mt-6 rounded-lg border border-slate-200 bg-slate-100 p-5 sm:p-6"
        >
          <h2 id="notice-heading" className="text-sm font-semibold text-slate-900">
            Not yet implemented
          </h2>
          <p className="mt-1.5 text-sm leading-relaxed text-slate-700">
            Accounts, database persistence, resource saving, webpage extraction, AI enrichment,
            search, reminders, notifications, and final product branding are planned for later
            stages and are not active in this build.
          </p>
        </section>
      </main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto max-w-4xl px-4 py-4 text-xs text-slate-600 sm:px-6">
          Temporary project identifier: <code className="font-mono">saved-resources</code>. Final
          product name remains undecided.
        </div>
      </footer>
    </div>
  );
}
