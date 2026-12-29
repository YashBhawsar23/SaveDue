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
      className="scroll-mt-20 border-b-2 border-[#211915] bg-[#fdf5e9] py-7 sm:py-12 lg:py-20"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="mb-5 sm:mb-8 lg:mb-10">
          <h2
            id="workflow-heading"
            tabIndex={-1}
            className="sd-font-display text-[clamp(1.85rem,4vw,3rem)] leading-[1.08] font-extrabold tracking-tight text-[#211915] focus:outline-none"
          >
            Four moves.{" "}
            <span className="underline decoration-[#ffd641] decoration-[6px] underline-offset-4">
              Zero clutter.
            </span>
          </h2>
        </div>

        <div className="grid grid-cols-1 gap-2.5 min-[390px]:grid-cols-2 min-[390px]:gap-3 md:gap-5 lg:grid-cols-4">
          {/* 1 Save */}
          <article className="sd-workflow-card flex flex-col justify-between bg-white p-3.5 sm:p-4 lg:p-5">
            <div>
              <div className="mb-2.5 flex items-center justify-between sm:mb-3 lg:mb-4">
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl border-2 border-[#211915] bg-[#ebeff5] text-[#211915] lg:h-10 lg:w-10">
                  <HomeIconLink className="h-4 w-4 lg:h-5 lg:w-5" />
                </span>
                <span className="sd-font-mono text-sm font-bold text-[#524640]">1</span>
              </div>
              <h3 className="sd-font-display text-lg font-extrabold text-[#211915] sm:text-xl lg:text-2xl">
                Save.
              </h3>
              <p className="mt-1.5 text-xs leading-snug text-[#3a2e28] sm:text-sm sm:leading-relaxed lg:mt-2">
                <span className="lg:hidden">Found something useful? Just save the link.</span>
                <span className="hidden lg:inline">
                  Found something useful? Drop in the link. No folders required upfront.
                </span>
              </p>
            </div>
            <div
              aria-hidden="true"
              className="sd-font-mono mt-6 hidden items-center gap-2 rounded-xl border-2 border-[#211915]/20 bg-[#ebeff5] px-3 py-2.5 text-xs font-medium text-[#3a2e28] lg:flex"
            >
              <HomeIconLink className="h-3.5 w-3.5 shrink-0 text-[#2441d5]" />
              <span className="truncate">https://example.com/article</span>
            </div>
          </article>

          {/* 2 Organise */}
          <article className="sd-workflow-card flex flex-col justify-between bg-[#ffd641] p-3.5 sm:p-4 lg:p-5">
            <div>
              <div className="mb-2.5 flex items-center justify-between sm:mb-3 lg:mb-4">
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl border-2 border-[#211915] bg-white text-[#211915] lg:h-10 lg:w-10">
                  <HomeIconSparkles className="h-4 w-4 lg:h-5 lg:w-5" />
                </span>
                <span className="sd-font-mono text-sm font-bold text-[#211915]">2</span>
              </div>
              <h3 className="sd-font-display text-lg font-extrabold text-[#211915] sm:text-xl lg:text-2xl">
                Organise.
              </h3>
              <p className="mt-1.5 text-xs leading-snug text-[#211915] sm:text-sm sm:leading-relaxed lg:mt-2">
                <span className="lg:hidden">Use categories, tags or optional AI suggestions.</span>
                <span className="hidden lg:inline">
                  Sort with categories and tags, or opt in to AI-assisted suggestions when
                  available.
                </span>
              </p>
            </div>
            <div aria-hidden="true" className="mt-6 hidden flex-wrap gap-1.5 lg:flex">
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

          {/* 3 Remember */}
          <article className="sd-workflow-card flex flex-col justify-between bg-[#d9c9f5] p-3.5 sm:p-4 lg:p-5">
            <div>
              <div className="mb-2.5 flex items-center justify-between sm:mb-3 lg:mb-4">
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl border-2 border-[#211915] bg-white text-[#211915] lg:h-10 lg:w-10">
                  <HomeIconNote className="h-4 w-4 lg:h-5 lg:w-5" />
                </span>
                <span className="sd-font-mono text-sm font-bold text-[#211915]">3</span>
              </div>
              <h3 className="sd-font-display text-lg font-extrabold text-[#211915] sm:text-xl lg:text-2xl">
                Remember.
              </h3>
              <p className="mt-1.5 text-xs leading-snug text-[#211915] sm:text-sm sm:leading-relaxed lg:mt-2">
                <span className="lg:hidden">Add a private note about why you saved it.</span>
                <span className="hidden lg:inline">
                  Add a private note explaining why you saved it — searchable whenever you return.
                </span>
              </p>
            </div>
            <div
              aria-hidden="true"
              className="mt-6 hidden rounded-xl border-2 border-[#211915]/25 bg-white px-3 py-2.5 text-xs font-medium text-[#211915] lg:block"
            >
              “Use this pattern in my next project.”
            </div>
          </article>

          {/* 4 Revisit */}
          <article className="sd-workflow-card sd-on-dark flex flex-col justify-between bg-[#211915] p-3.5 text-[#fdf5e9] sm:p-4 lg:p-5">
            <div>
              <div className="mb-2.5 flex items-center justify-between sm:mb-3 lg:mb-4">
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl border-2 border-[#ffd641] bg-[#3a2e28] text-[#ffd641] lg:h-10 lg:w-10">
                  <HomeIconBell className="h-4 w-4 lg:h-5 lg:w-5" />
                </span>
                <span className="sd-font-mono text-sm font-bold text-[#ffd641]">4</span>
              </div>
              <h3 className="sd-font-display text-lg font-extrabold text-[#fdf5e9] sm:text-xl lg:text-2xl">
                Revisit.
              </h3>
              <p className="mt-1.5 text-xs leading-snug text-[#ede2d2] sm:text-sm sm:leading-relaxed lg:mt-2">
                <span className="lg:hidden">Set a reminder to return at the right time.</span>
                <span className="hidden lg:inline">
                  Set a one-time reminder in your timezone so useful finds resurface at the right
                  time.
                </span>
              </p>
            </div>
            <div
              aria-hidden="true"
              className="sd-font-mono mt-6 hidden items-center gap-2 rounded-xl border-2 border-[#ffd641]/60 bg-[#3a2e28] px-3 py-2.5 text-xs font-semibold text-[#ffd641] lg:inline-flex"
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
