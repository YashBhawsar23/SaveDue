import { COMPARISON_ROWS } from "./home-data.js";
import { HomeIconCheck } from "./HomeIcons.js";

export function ComparisonSection() {
  return (
    <section
      id="compare"
      aria-labelledby="compare-heading"
      className="scroll-mt-20 border-b-2 border-[#211915] bg-[#fdf5e9] py-10 sm:py-16 lg:py-20"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="mb-8 max-w-2xl">
          <h2
            id="compare-heading"
            tabIndex={-1}
            className="sd-font-display text-[clamp(2rem,4vw,3rem)] leading-[1.08] font-extrabold tracking-tight text-[#211915] focus:outline-none"
          >
            Still sending links to yourself?
          </h2>
          <p className="mt-2 text-sm text-[#3a2e28] sm:text-base">
            There’s a calmer way to keep track of the things that matter. Features vary across
            browsers and messaging apps, so descriptions below reflect typical defaults.
          </p>
        </div>

        {/* Desktop & tablet comparison table */}
        <div className="hidden overflow-hidden rounded-[20px] border-2 border-[#211915] bg-white shadow-[4px_4px_0_0_#211915] md:block">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b-2 border-[#211915] bg-[#211915] text-white">
                <th scope="col" className="px-5 py-4 font-bold">
                  Capability
                </th>
                <th scope="col" className="bg-[#ffd641] px-5 py-4 font-extrabold text-[#211915]">
                  SaveDue
                </th>
                <th scope="col" className="px-5 py-4 font-semibold">
                  Browser bookmarks
                </th>
                <th scope="col" className="px-5 py-4 font-semibold">
                  Open tabs
                </th>
                <th scope="col" className="px-5 py-4 font-semibold">
                  Self-chat
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#211915]/15">
              {COMPARISON_ROWS.map((row) => (
                <tr key={row.feature}>
                  <th scope="row" className="px-5 py-3.5 font-bold text-[#211915]">
                    {row.feature}
                  </th>
                  <td className="bg-[#fff2be]/75 px-5 py-3.5 font-semibold text-[#211915]">
                    <span className="inline-flex items-center gap-2">
                      <HomeIconCheck className="h-4 w-4 shrink-0 text-[#15803d]" />
                      <span>{row.savedue}</span>
                    </span>
                  </td>
                  <td className="px-5 py-3.5 text-[#3a2e28]">{row.bookmarks}</td>
                  <td className="px-5 py-3.5 text-[#3a2e28]">{row.tabs}</td>
                  <td className="px-5 py-3.5 text-[#3a2e28]">{row.selfChat}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Mobile readable comparison cards (zero squished table text) */}
        <div className="space-y-3 md:hidden">
          {COMPARISON_ROWS.map((row) => (
            <article
              key={row.feature}
              className="rounded-2xl border-2 border-[#211915] bg-white p-4 shadow-[3px_3px_0_0_#211915]"
            >
              <h3 className="sd-font-display text-base font-extrabold text-[#211915]">
                {row.feature}
              </h3>
              <dl className="mt-3 space-y-2 text-sm">
                <div className="flex items-start justify-between gap-3 rounded-lg bg-[#fff2be] px-3 py-2">
                  <dt className="font-bold text-[#211915]">SaveDue</dt>
                  <dd className="text-right font-semibold text-[#211915]">{row.savedue}</dd>
                </div>
                <div className="flex items-start justify-between gap-3 px-1">
                  <dt className="text-[#524640]">Bookmarks</dt>
                  <dd className="text-right text-[#3a2e28]">{row.bookmarks}</dd>
                </div>
                <div className="flex items-start justify-between gap-3 px-1">
                  <dt className="text-[#524640]">Open tabs</dt>
                  <dd className="text-right text-[#3a2e28]">{row.tabs}</dd>
                </div>
                <div className="flex items-start justify-between gap-3 px-1">
                  <dt className="text-[#524640]">Self-chat</dt>
                  <dd className="text-right text-[#3a2e28]">{row.selfChat}</dd>
                </div>
              </dl>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
