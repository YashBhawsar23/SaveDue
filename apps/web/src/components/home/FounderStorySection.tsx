import {
  HomeBrandMark,
  HomeIconInstagram,
  HomeIconLinkedIn,
  HomeIconWhatsApp,
} from "./HomeIcons.js";

const CREATOR_SOCIAL_LINKS = [
  {
    label: "Connect with Yash Bhawsar on Instagram",
    href: "https://www.instagram.com/_yashbhawsar/",
    Icon: HomeIconInstagram,
  },
  {
    label: "Connect with Yash Bhawsar on LinkedIn",
    href: "https://www.linkedin.com/in/yash-bhawsar97/",
    Icon: HomeIconLinkedIn,
  },
  {
    label: "Message Yash Bhawsar on WhatsApp",
    href: "https://wa.me/918319557392?text=Hi%20Yash%2C%20I%20came%20across%20SaveDue%20and%20would%20like%20to%20connect%20with%20you.",
    Icon: HomeIconWhatsApp,
  },
] as const;

export function FounderStorySection() {
  return (
    <section
      aria-labelledby="founder-heading"
      className="sd-on-dark border-b-2 border-[#211915] bg-[#211915] py-10 text-[#fdf5e9] sm:py-16 lg:py-20"
    >
      <div className="mx-auto max-w-4xl px-4 sm:px-6 lg:px-8">
        <h2
          id="founder-heading"
          tabIndex={-1}
          className="sd-font-display text-[clamp(2rem,4vw,3.1rem)] leading-[1.08] font-extrabold tracking-tight text-[#fdf5e9] focus:outline-none"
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

        <div className="mt-6 flex flex-col gap-3">
          <div className="flex items-center gap-3">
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

          <div className="flex items-center gap-2.5">
            {CREATOR_SOCIAL_LINKS.map(({ label, href, Icon }) => (
              <a
                key={href}
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={label}
                className="inline-flex h-11 w-11 items-center justify-center rounded-full border-2 border-[#ffd641]/60 bg-[#3a2e28] text-[#ffd641] transition-colors duration-150 hover:border-[#ffd641] hover:bg-[#ffd641] hover:text-[#211915] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ffd641] motion-reduce:transition-none"
              >
                <Icon className="h-5 w-5" />
              </a>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
