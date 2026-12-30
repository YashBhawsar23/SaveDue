import type { SVGProps } from "react";
import { BrandMark } from "../ui/Icons.js";
import type { HomeCategoryId } from "./home-data.js";

type IconProps = SVGProps<SVGSVGElement>;

function base(props: IconProps, size = 18): IconProps {
  return {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true,
    ...props,
  };
}

/** Re-exports the canonical SaveDue yellow bookmark mark for homepage components. */
export const HomeBrandMark = BrandMark;

/** Hand-drawn sunshine-yellow underline flourish for the hero headline. */
export function HeroUnderline({ className = "" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 200 18"
      fill="none"
      aria-hidden="true"
      preserveAspectRatio="none"
      className={className}
    >
      <path
        d="M4 13.5C52 5.5 138 3.5 196 10.5"
        stroke="#FFD641"
        strokeWidth="7"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Subtle decorative three-spark accent used sparingly in hero/CTA. */
export function SparkAccent({
  className = "h-7 w-7",
  color = "#FFD641",
}: {
  className?: string;
  color?: string;
}) {
  return (
    <svg viewBox="0 0 32 32" fill="none" aria-hidden="true" className={className}>
      <path
        d="M7 22L15 8M14 25L25 14M20 27L28 24"
        stroke={color}
        strokeWidth="3"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function CategoryIcon({
  category,
  className = "h-4 w-4",
}: {
  category: HomeCategoryId;
  className?: string;
}) {
  switch (category) {
    case "opportunities":
      return (
        <svg {...base({ className }, 16)}>
          <rect x="3" y="7" width="18" height="13" rx="2.5" />
          <path d="M9 7V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V7" />
          <path d="M3 12.5h18" />
        </svg>
      );
    case "reading":
      return (
        <svg {...base({ className }, 16)}>
          <path d="M2 5.5A2.5 2.5 0 0 1 4.5 3H10a2 2 0 0 1 2 2v14.5a1.5 1.5 0 0 0-1.5-1.5H4.5A2.5 2.5 0 0 0 2 20.5V5.5Z" />
          <path d="M22 5.5A2.5 2.5 0 0 0 19.5 3H14a2 2 0 0 0-2 2v14.5a1.5 1.5 0 0 1 1.5-1.5h6a2.5 2.5 0 0 1 2.5 2.5V5.5Z" />
        </svg>
      );
    case "tools":
      return (
        <svg {...base({ className }, 16)}>
          <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76Z" />
        </svg>
      );
    case "personal":
      return (
        <svg {...base({ className }, 16)}>
          <path d="M12 20.5s-7-4.35-7-10.2A4.3 4.3 0 0 1 12 7a4.3 4.3 0 0 1 7 3.3c0 5.85-7 10.2-7 10.2Z" />
        </svg>
      );
  }
}

export function HomeIconLink(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </svg>
  );
}

export function HomeIconSparkles(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z" />
      <path d="M19 17l.8 2.2L22 20l-2.2.8L19 23l-.8-2.2L16 20l2.2-.8L19 17Z" />
    </svg>
  );
}

export function HomeIconNote(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9l-6-6Z" />
      <path d="M14 3v6h6M8 13h8M8 17h5" />
    </svg>
  );
}

export function HomeIconBell(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M18 8a6 6 0 1 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9Z" />
      <path d="M13.73 21a2 2 0 0 1-3.46 0" />
    </svg>
  );
}

export function HomeIconShield(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  );
}

export function HomeIconCalendar(props: IconProps) {
  return (
    <svg {...base(props, 15)}>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M16 3v4M8 3v4M3 10h18" />
    </svg>
  );
}

export function HomeIconArrowRight(props: IconProps) {
  return (
    <svg {...base(props, 16)}>
      <path d="M5 12h14m-6-6 6 6-6 6" />
    </svg>
  );
}

export function HomeIconMenu(props: IconProps) {
  return (
    <svg {...base(props, 22)}>
      <path d="M4 6h16M4 12h16M4 18h16" />
    </svg>
  );
}

export function HomeIconClose(props: IconProps) {
  return (
    <svg {...base(props, 22)}>
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

export function HomeIconCheck(props: IconProps) {
  return (
    <svg {...base(props, 15)}>
      <path d="m5 12 5 5L20 7" />
    </svg>
  );
}

export function HomeIconPlus(props: IconProps) {
  return (
    <svg {...base(props, 18)}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

export function HomeIconInstagram(props: IconProps) {
  return (
    <svg width={20} height={20} viewBox="0 0 24 24" fill="none" aria-hidden="true" {...props}>
      <rect x="3" y="3" width="18" height="18" rx="5" stroke="currentColor" strokeWidth="2.1" />
      <circle cx="12" cy="12" r="4.1" stroke="currentColor" strokeWidth="2.1" />
      <circle cx="17.35" cy="6.65" r="1.25" fill="currentColor" />
    </svg>
  );
}

export function HomeIconLinkedIn(props: IconProps) {
  return (
    <svg
      width={20}
      height={20}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      {...props}
    >
      <circle cx="6.2" cy="6.2" r="2.05" />
      <rect x="4.4" y="9.8" width="3.6" height="10.4" rx="0.7" />
      <path d="M10.4 9.8h3.45v1.55h.05c.54-.95 1.75-1.85 3.6-1.85 3.25 0 4.5 2.05 4.5 5.15v5.55h-3.6v-4.9c0-1.35-.45-2.45-1.85-2.45-1.5 0-2.55 1-2.55 2.5v4.85h-3.6V9.8Z" />
    </svg>
  );
}

export function HomeIconWhatsApp(props: IconProps) {
  return (
    <svg width={20} height={20} viewBox="0 0 24 24" fill="none" aria-hidden="true" {...props}>
      <path
        d="M12 2.8a9.05 9.05 0 0 0-7.79 13.66L3 21.2l4.9-1.26A9.05 9.05 0 1 0 12 2.8Z"
        stroke="currentColor"
        strokeWidth="2.05"
        strokeLinejoin="round"
      />
      <path
        d="M8.75 7.95c.22-.45.55-.5.82-.5h.48c.2 0 .42.1.53.36l.74 1.72c.1.24.06.5-.12.7l-.55.6c-.14.16-.17.34-.06.54a7.75 7.75 0 0 0 3.04 2.87c.2.1.38.07.52-.1l.64-.76c.18-.2.42-.26.68-.16l1.64.72c.27.12.42.34.4.62-.05.84-.56 1.66-1.38 1.97-.63.24-1.37.24-2.25-.02a10.4 10.4 0 0 1-5.8-5.05c-.55-1.08-.77-2.08-.44-2.97.1-.26.18-.42.25-.54Z"
        fill="currentColor"
      />
    </svg>
  );
}
