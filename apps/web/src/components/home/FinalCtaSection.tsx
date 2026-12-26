import { useAuth } from "../../auth-hooks.js";
import { Link } from "../../router.js";
import { HomeBrandMark, HomeIconArrowRight, SparkAccent } from "./HomeIcons.js";

export function FinalCtaSection() {
  const { status, account } = useAuth();
  const isAuth = status === "authenticated" && Boolean(account);

  return (
    <section
      aria-labelledby="final-cta-heading"
      className="bg-[#fdf5e9] px-4 py-10 sm:px-6 sm:py-14 lg:px-8"
    >
      <div className="sd-on-dark relative mx-auto max-w-7xl overflow-hidden rounded-[26px] border-2 border-[#211915] bg-[#2441d5] px-6 py-10 text-white shadow-[6px_6px_0_0_#211915] sm:px-10 sm:py-12">
        <SparkAccent
          className="pointer-events-none absolute top-4 right-6 hidden h-10 w-10 sm:block"
          color="#FFFFFF"
        />
        <div className="flex flex-col items-start justify-between gap-6 md:flex-row md:items-center">
          <div className="flex items-start gap-4">
            <span
              aria-hidden="true"
              className="hidden h-12 w-12 shrink-0 items-center justify-center rounded-2xl border-2 border-[#211915] bg-white sm:inline-flex"
            >
              <HomeBrandMark className="h-7 w-7" />
            </span>
            <div>
              <h2
                id="final-cta-heading"
                tabIndex={-1}
                className="sd-font-display text-[clamp(1.75rem,3.6vw,2.75rem)] leading-[1.08] font-extrabold tracking-tight text-white focus:outline-none"
              >
                Good links deserve a second look.
              </h2>
              <p className="mt-2 max-w-xl text-sm text-[#e7ecff] sm:text-base">
                Save what matters. Remember why. Revisit when it counts.
              </p>
            </div>
          </div>

          <Link
            to={isAuth ? "/app/dashboard" : "/register"}
            className="sd-btn-accent inline-flex min-h-[50px] shrink-0 items-center gap-2 rounded-full px-7 py-3 text-sm font-extrabold whitespace-nowrap sm:text-base"
          >
            <span>{isAuth ? "Open SaveDue" : "Start saving smarter"}</span>
            <HomeIconArrowRight />
          </Link>
        </div>
      </div>
    </section>
  );
}
