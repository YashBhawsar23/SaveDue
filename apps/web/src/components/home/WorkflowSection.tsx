import {
  HomeIconBell,
  HomeIconCalendar,
  HomeIconLink,
  HomeIconNote,
  HomeIconSparkles,
} from "./HomeIcons.js";

export function WorkflowSection() {
  return (
    <section
      id="how-it-works"
      aria-labelledby="workflow-heading"
      className="scroll-mt-20 border-b-2 border-[#211915] bg-[#fdf5e9] py-10 sm:py-16 lg:py-20"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="mb-10 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <h2
            id="workflow-heading"
            tabIndex={-1}
            className="sd-font-display text-[clamp(2rem,4vw,3rem)] leading-[1.08] font-extrabold tracking-tight text-[#211915] focus:outline-none"
          >
            Four moves.{" "}
            <span className="underline decoration-[#ffd641] decoration-[6px] underline-offset-4">
              Zero clutter.
            </span>
          </h2>
          <p className="max-w-xs text-sm leading-relaxed font-medium text-[#524640] sm:text-right">
            From a scattered link to an actionable resource — in four simple steps.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 sm:gap-5 lg:grid-cols-4">
          {/* 01 Save */}
          <article className="sd-workflow-card flex flex-col justify-between bg-white p-5">
            <div>
              <div className="mb-4 flex items-center justify-between">
                <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl border-2 border-[#211915] bg-[#ebeff5] text-[#211915]">
                  <HomeIconLink className="h-5 w-5" />
                </span>
                <span className="sd-font-mono text-sm font-bold text-[#524640]">01</span>
              </div>
              <h3 className="sd-font-display text-2xl font-extrabold text-[#211915]">Save.</h3>
              <p className="mt-2 text-sm leading-relaxed text-[#3a2e28]">
                Found something useful? Drop in the link. No folders required upfront.
              </p>
            </div>
            <div
              aria-hidden="true"
              className="sd-font-mono mt-6 flex items-center gap-2 rounded-xl border-2 border-[#211915]/20 bg-[#ebeff5] px-3 py-2.5 text-xs font-medium text-[#3a2e28]"
            >
              <HomeIconLink className="h-3.5 w-3.5 shrink-0 text-[#2441d5]" />
              <span className="truncate">https://example.com/article</span>
            </div>
          </article>

          {/* 02 Organise */}
          <article className="sd-workflow-card flex flex-col justify-between bg-[#ffd641] p-5">
            <div>
              <div className="mb-4 flex items-center justify-between">
                <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl border-2 border-[#211915] bg-white text-[#211915]">
                  <HomeIconSparkles className="h-5 w-5" />
                </span>
                <span className="sd-font-mono text-sm font-bold text-[#211915]">02</span>
              </div>
              <h3 className="sd-font-display text-2xl font-extrabold text-[#211915]">Organise.</h3>
              <p className="mt-2 text-sm leading-relaxed text-[#211915]">
                Sort with categories and tags, or opt in to AI-assisted suggestions when available.
              </p>
            </div>
            <div aria-hidden="true" className="mt-6 flex flex-wrap gap-1.5">
              <span className="rounded-full border-2 border-[#211915] bg-[#efe8fb] px-2.5 py-0.5 text-xs font-bold text-[#211915]">
                Design
              </span>
              <span className="rounded-full border-2 border-[#211915] bg-[#e2f3ea] px-2.5 py-0.5 text-xs font-bold text-[#211915]">
                Learning
              </span>
              <span className="rounded-full border-2 border-[#211915] bg-[#fdece1] px-2.5 py-0.5 text-xs font-bold text-[#211915]">
                Tools
              </span>
            </div>
          </article>

          {/* 03 Remember */}
          <article className="sd-workflow-card flex flex-col justify-between bg-[#d9c9f5] p-5">
            <div>
              <div className="mb-4 flex items-center justify-between">
                <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl border-2 border-[#211915] bg-white text-[#211915]">
                  <HomeIconNote className="h-5 w-5" />
                </span>
                <span className="sd-font-mono text-sm font-bold text-[#211915]">03</span>
              </div>
              <h3 className="sd-font-display text-2xl font-extrabold text-[#211915]">Remember.</h3>
              <p className="mt-2 text-sm leading-relaxed text-[#211915]">
                Add a private note explaining why you saved it — searchable whenever you return.
              </p>
            </div>
            <div
              aria-hidden="true"
              className="mt-6 rounded-xl border-2 border-[#211915]/25 bg-white px-3 py-2.5 text-xs font-medium text-[#211915]"
            >
              “Use this pattern in my next project.”
            </div>
          </article>

          {/* 04 Revisit */}
          <article className="sd-workflow-card sd-on-dark flex flex-col justify-between bg-[#211915] p-5 text-[#fdf5e9]">
            <div>
              <div className="mb-4 flex items-center justify-between">
                <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl border-2 border-[#ffd641] bg-[#3a2e28] text-[#ffd641]">
                  <HomeIconBell className="h-5 w-5" />
                </span>
                <span className="sd-font-mono text-sm font-bold text-[#ffd641]">04</span>
              </div>
              <h3 className="sd-font-display text-2xl font-extrabold text-[#fdf5e9]">Revisit.</h3>
              <p className="mt-2 text-sm leading-relaxed text-[#ede2d2]">
                Set a one-time reminder in your timezone so useful finds resurface at the right
                time.
              </p>
            </div>
            <div
              aria-hidden="true"
              className="sd-font-mono mt-6 inline-flex items-center gap-2 rounded-xl border-2 border-[#ffd641]/60 bg-[#3a2e28] px-3 py-2.5 text-xs font-semibold text-[#ffd641]"
            >
              <HomeIconCalendar className="h-3.5 w-3.5 shrink-0" />
              <span>Tomorrow, 10:00 AM</span>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}
