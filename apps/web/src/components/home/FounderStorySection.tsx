import { HomeBrandMark } from "./HomeIcons.js";

export function FounderStorySection() {
  return (
    <section
      aria-labelledby="founder-heading"
      className="sd-on-dark border-b-2 border-[#211915] bg-[#211915] py-10 text-[#fdf5e9] sm:py-16 lg:py-20"
    >
      <div className="mx-auto max-w-4xl px-4 sm:px-6 lg:px-8">
        <p className="sd-font-mono text-xs font-semibold tracking-widest text-[#ffd641] uppercase">
          The story behind SaveDue
        </p>
        <h2
          id="founder-heading"
          tabIndex={-1}
          className="sd-font-display mt-2 text-[clamp(2rem,4vw,3.1rem)] leading-[1.08] font-extrabold tracking-tight text-[#fdf5e9] focus:outline-none"
        >
          Why I built this.
        </h2>

        <div className="mt-6 space-y-4 text-base leading-relaxed text-[#ede2d2] sm:text-lg">
          <p>
            I’d find an interesting article, a useful tool or an opportunity and save it somewhere,
            intending to come back later.
          </p>
          <p>
            But later rarely came. And when it did, I’d forgotten why I saved the link in the first
            place.
          </p>
          <p>SaveDue was created to give those saved resources a purpose and a time to revisit.</p>
        </div>

        <p className="sd-font-display mt-8 inline-block rounded-xl bg-[#ffd641] px-4 py-3 text-lg leading-snug font-extrabold text-[#211915] sm:text-xl">
          Because good discoveries deserve better than forgotten bookmarks.
        </p>

        <div className="mt-6 flex items-center gap-3">
          <span
            aria-hidden="true"
            className="inline-flex h-11 w-11 items-center justify-center rounded-full border-2 border-[#ffd641] bg-[#3a2e28]"
          >
            <HomeBrandMark className="h-5 w-5" />
          </span>
          <div>
            <p className="text-sm font-bold text-[#fdf5e9]">Yash Bhawsar</p>
            <p className="text-xs text-[#d6c8b6]">Creator of SaveDue</p>
          </div>
        </div>
      </div>
    </section>
  );
}
