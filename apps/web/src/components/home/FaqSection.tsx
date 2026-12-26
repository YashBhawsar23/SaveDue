import { useState } from "react";
import { FAQ_ITEMS } from "./home-data.js";
import { HeroUnderline, HomeIconPlus } from "./HomeIcons.js";

export function FaqSection() {
  const [openId, setOpenId] = useState<string | null>(FAQ_ITEMS[0]?.id ?? null);

  return (
    <section
      id="faq"
      aria-labelledby="faq-heading"
      className="scroll-mt-20 border-b-2 border-[#211915] bg-[#fdf5e9] py-10 sm:py-16 lg:py-20"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="grid gap-10 lg:grid-cols-12 lg:gap-12">
          <div className="lg:col-span-4">
            <h2
              id="faq-heading"
              tabIndex={-1}
              className="sd-font-display text-[clamp(2rem,4vw,3rem)] leading-[1.08] font-extrabold tracking-tight text-[#211915] focus:outline-none"
            >
              <span className="relative inline-block">
                Fair questions.
                <HeroUnderline className="absolute -bottom-1.5 left-0 h-2.5 w-36" />
              </span>
            </h2>
            <p className="mt-4 text-sm leading-relaxed text-[#3a2e28] sm:text-base">
              Quick, honest answers about how SaveDue works today and what is planned next.
            </p>
          </div>

          <div className="divide-y-2 divide-[#211915]/20 border-y-2 border-[#211915] lg:col-span-8">
            {FAQ_ITEMS.map((item) => {
              const isOpen = openId === item.id;
              const panelId = `faq-panel-${item.id}`;
              const triggerId = `faq-trigger-${item.id}`;
              return (
                <div key={item.id}>
                  <h3 className="m-0">
                    <button
                      id={triggerId}
                      type="button"
                      aria-expanded={isOpen}
                      aria-controls={panelId}
                      onClick={() => setOpenId((prev) => (prev === item.id ? null : item.id))}
                      className="flex min-h-[56px] w-full cursor-pointer items-center justify-between gap-4 py-4 text-left text-base font-bold text-[#211915] transition-none hover:text-[#2441d5] sm:text-lg"
                    >
                      <span>{item.question}</span>
                      <span
                        aria-hidden="true"
                        className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 border-[#211915] bg-white text-[#211915] transition-transform duration-200 ${
                          isOpen ? "rotate-45 bg-[#ffd641]" : ""
                        }`}
                      >
                        <HomeIconPlus className="h-4 w-4" />
                      </span>
                    </button>
                  </h3>
                  <div
                    id={panelId}
                    role="region"
                    aria-labelledby={triggerId}
                    aria-hidden={!isOpen}
                    inert={isOpen ? undefined : true}
                    data-open={isOpen}
                    className="sd-accordion-panel"
                  >
                    <div className="sd-accordion-inner">
                      <p className="pr-8 pb-5 text-sm leading-relaxed text-[#3a2e28] sm:text-base">
                        {item.answer}
                      </p>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
