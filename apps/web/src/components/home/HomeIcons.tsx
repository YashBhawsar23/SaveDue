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
    <svg {...base(props, 18)}>
      <rect x="3" y="3" width="18" height="18" rx="5" />
      <circle cx="12" cy="12" r="4" />
      <circle cx="17.5" cy="6.5" r="0.8" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function HomeIconLinkedIn(props: IconProps) {
  return (
    <svg {...base(props, 18)}>
      <path d="M16 8a6 6 0 0 1 6 6v7h-4v-7a2 2 0 0 0-4 0v7h-4v-7a6 6 0 0 1 6-6Z" />
      <rect x="2" y="9" width="4" height="12" />
      <circle cx="4" cy="4" r="2" />
    </svg>
  );
}

export function HomeIconWhatsApp(props: IconProps) {
  return (
    <svg {...base(props, 18)}>
      <path d="M21 11.5a8.5 8.5 0 0 1-12.53 7.49L3 20.5l1.56-5.26A8.5 8.5 0 1 1 21 11.5Z" />
      <path d="M9.1 8.8c.2-.45.42-.46.63-.47h.53c.18 0 .42.06.64.54.22.48.74 1.67.8 1.8.07.12.11.27.02.43-.09.17-.14.27-.28.42-.14.15-.29.33-.42.45-.14.13-.29.27-.12.54.17.27.74 1.18 1.59 1.91 1.09.94 2.01 1.23 2.29 1.37.28.14.44.12.6-.07.17-.19.7-.78.88-1.05.19-.27.37-.22.62-.13.26.09 1.62.74 1.9.88.28.13.46.2.53.31.07.11.07.65-.16 1.28-.23.62-1.35 1.2-1.85 1.26-.48.06-1.09.09-1.76-.12-.4-.13-.92-.3-1.59-.59-2.79-1.18-4.61-3.95-4.75-4.13-.14-.19-1.13-1.47-1.13-2.81 0-1.34.72-2 .97-2.27Z" />
    </svg>
  );
}
