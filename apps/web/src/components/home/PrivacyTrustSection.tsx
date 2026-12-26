import { HomeIconNote, HomeIconShield, HomeIconSparkles } from "./HomeIcons.js";

const TRUST_PILLARS = [
  {
    title: "Account-specific isolation",
    description:
      "Every link, category, tag, note, reminder, and notification is scoped to your authenticated account with PostgreSQL row-level security.",
    Icon: HomeIconShield,
  },
  {
    title: "Private notes stay private",
    description:
      "Your personal notes explain why you saved a link. They are kept out of AI enrichment prompts and excluded from dashboard preview payloads.",
    Icon: HomeIconNote,
  },
  {
    title: "AI is optional and consent-first",
    description:
      "Automatic AI suggestions are off by default, quota-limited, and never overwrite edits you make yourself. Manual saving always works.",
    Icon: HomeIconSparkles,
  },
] as const;

export function PrivacyTrustSection() {
  return (
    <section
      aria-labelledby="privacy-heading"
      className="border-b-2 border-[#211915] bg-[#ebeff5] py-10 sm:py-16 lg:py-20"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="mb-8 max-w-2xl">
          <h2
            id="privacy-heading"
            tabIndex={-1}
            className="sd-font-display text-[clamp(1.85rem,3.6vw,2.65rem)] leading-[1.1] font-extrabold tracking-tight text-[#211915] focus:outline-none"
          >
            Your discoveries. Your space.
          </h2>
          <p className="mt-2 text-sm text-[#3a2e28] sm:text-base">
            SaveDue is built as a private resource library — with transparent defaults, clear user
            control, and zero ad tracking.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
          {TRUST_PILLARS.map(({ title, description, Icon }) => (
            <article
              key={title}
              className="rounded-2xl border-2 border-[#211915] bg-white p-5 shadow-[3px_3px_0_0_#211915]"
            >
              <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl border-2 border-[#211915] bg-[#e7ecff] text-[#2441d5]">
                <Icon className="h-5 w-5" />
              </span>
              <h3 className="sd-font-display mt-4 text-lg font-extrabold text-[#211915]">
                {title}
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-[#3a2e28]">{description}</p>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
