import { HomeIconNote, HomeIconShield, HomeIconSparkles } from "./HomeIcons.js";

const TRUST_PILLARS = [
  {
    title: "Your library is yours",
    description:
      "Your saved links, notes and reminders belong to your account. Other users cannot view or change them.",
    Icon: HomeIconShield,
  },
  {
    title: "Private notes stay private",
    description:
      "Add personal notes to remember why you saved something. Your notes are never sent to AI for link analysis.",
    Icon: HomeIconNote,
  },
  {
    title: "AI is always your choice",
    description:
      "Turn on AI suggestions whenever you want. They never overwrite your own edits, and you can always save links without AI.",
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
        <div className="mb-6 max-w-2xl sm:mb-8">
          <h2
            id="privacy-heading"
            tabIndex={-1}
            className="sd-font-display text-[clamp(1.85rem,3.6vw,2.65rem)] leading-[1.1] font-extrabold tracking-tight text-[#211915] focus:outline-none"
          >
            Your discoveries. Your space.
          </h2>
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
