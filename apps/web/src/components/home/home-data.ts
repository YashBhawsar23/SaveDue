export type HomeCategoryId = "opportunities" | "reading" | "tools" | "personal";

export interface HomeCategoryMeta {
  id: HomeCategoryId;
  label: string;
  bgClass: string;
  barColor: string;
  inkColor: string;
  softBg: string;
}

export const HOME_CATEGORIES: readonly HomeCategoryMeta[] = [
  {
    id: "opportunities",
    label: "Opportunities",
    bgClass: "bg-[#e7ecff]",
    barColor: "#2441d5",
    inkColor: "#1a2f9e",
    softBg: "#e7ecff",
  },
  {
    id: "reading",
    label: "Read later",
    bgClass: "bg-[#efe8fb]",
    barColor: "#6d47b8",
    inkColor: "#4b2b8a",
    softBg: "#efe8fb",
  },
  {
    id: "tools",
    label: "Useful tools",
    bgClass: "bg-[#fdece1]",
    barColor: "#c24b1c",
    inkColor: "#8a320e",
    softBg: "#fdece1",
  },
  {
    id: "personal",
    label: "Personal",
    bgClass: "bg-[#e2f3ea]",
    barColor: "#15803d",
    inkColor: "#14532d",
    softBg: "#e2f3ea",
  },
] as const;

export const HOME_CATEGORY_MAP: Record<HomeCategoryId, HomeCategoryMeta> = {
  opportunities: HOME_CATEGORIES[0]!,
  reading: HOME_CATEGORIES[1]!,
  tools: HOME_CATEGORIES[2]!,
  personal: HOME_CATEGORIES[3]!,
};

export interface HomeSampleResource {
  id: string;
  title: string;
  domain: string;
  category: HomeCategoryId;
  /** Local ISO date string (YYYY-MM-DD), dynamically derived from the reference date. */
  revisitDate: string | null;
  /** Displayed on the compact mobile hero subset so identities remain stable across states. */
  showOnMobileHero: boolean;
}

interface HomeSampleTemplate extends Omit<HomeSampleResource, "revisitDate"> {
  /** Offset in local calendar days from the user's current local date (null = no revisit date). */
  revisitOffsetDays: number | null;
}

/** Returns the user's current local calendar date as YYYY-MM-DD (no UTC day shift). */
export function getLocalTodayIso(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Adds whole calendar days to a YYYY-MM-DD string using noon UTC to avoid DST edge cases. */
export function addDaysToIso(baseIso: string, offsetDays: number): string {
  const ms = Date.parse(`${baseIso}T12:00:00Z`);
  if (!Number.isFinite(ms)) return baseIso;
  const shifted = new Date(ms + offsetDays * 86_400_000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

const HERO_SAMPLE_TEMPLATES: readonly HomeSampleTemplate[] = [
  {
    id: "res-frontend-role",
    title: "Frontend developer opening",
    domain: "careers.example",
    category: "opportunities",
    revisitOffsetDays: 2,
    showOnMobileHero: true,
  },
  {
    id: "res-deep-work",
    title: "A guide to deep work",
    domain: "blog.example",
    category: "reading",
    revisitOffsetDays: 1,
    showOnMobileHero: true,
  },
  {
    id: "res-contrast-checker",
    title: "Colour contrast checker",
    domain: "tools.example",
    category: "tools",
    revisitOffsetDays: null,
    showOnMobileHero: true,
  },
  {
    id: "res-python-course",
    title: "Learn Python from scratch",
    domain: "learning.example",
    category: "reading",
    revisitOffsetDays: 4,
    showOnMobileHero: true,
  },
  {
    id: "res-weekend-travel",
    title: "Weekend travel guide",
    domain: "trips.example",
    category: "personal",
    revisitOffsetDays: 8,
    showOnMobileHero: true,
  },
  {
    id: "res-meal-recipes",
    title: "Healthy meal recipes",
    domain: "kitchen.example",
    category: "personal",
    revisitOffsetDays: null,
    showOnMobileHero: true,
  },
  {
    id: "res-design-resources",
    title: "Useful design resources",
    domain: "design.example",
    category: "tools",
    revisitOffsetDays: 7,
    showOnMobileHero: false,
  },
  {
    id: "res-remote-role",
    title: "Product design internship",
    domain: "internships.example",
    category: "opportunities",
    revisitOffsetDays: 3,
    showOnMobileHero: false,
  },
  {
    id: "res-history-maps",
    title: "The history of maps",
    domain: "essays.example",
    category: "reading",
    revisitOffsetDays: null,
    showOnMobileHero: false,
  },
  {
    id: "res-grant-call",
    title: "Open-source grant call",
    domain: "grants.example",
    category: "opportunities",
    revisitOffsetDays: 10,
    showOnMobileHero: false,
  },
] as const;

/** Builds the deterministic sample resource list relative to `referenceIso` (defaults to local today). */
export function createHeroSampleResources(
  referenceIso: string = getLocalTodayIso(),
): HomeSampleResource[] {
  return HERO_SAMPLE_TEMPLATES.map(({ revisitOffsetDays, ...rest }) => ({
    ...rest,
    revisitDate: revisitOffsetDays === null ? null : addDaysToIso(referenceIso, revisitOffsetDays),
  }));
}

export const MARQUEE_CATEGORIES: readonly string[] = [
  "ARTICLES",
  "JOBS",
  "TOOLS",
  "VIDEOS",
  "RECIPES",
  "COURSES",
  "RESEARCH",
  "IDEAS",
  "TRAVEL",
  "DOCUMENTS",
] as const;

export interface FaqItem {
  id: string;
  question: string;
  answer: string;
}

export const FAQ_ITEMS: readonly FaqItem[] = [
  {
    id: "what-is-savedue",
    question: "What is SaveDue?",
    answer:
      "SaveDue is an actionable link and resource library. Instead of losing useful articles, jobs, tools, or recipes across open tabs and bookmarks, you can save a URL, keep a private note explaining why it matters, organise it with categories and tags, and schedule a time to revisit it.",
  },
  {
    id: "how-different",
    question: "How is SaveDue different from browser bookmarks?",
    answer:
      "Browser bookmarks primarily store a URL and a title. SaveDue adds context and follow-through: private notes, structured progress states (unreviewed, reviewed, completed, archived), full-text search across notes and tags, optional AI-assisted suggestions, and one-time revisit reminders.",
  },
  {
    id: "how-ai-works",
    question: "How does AI-assisted organisation work?",
    answer:
      "AI enrichment is optional, off by default, and depends on server availability and free-tier quotas. When enabled in Account settings, SaveDue can suggest a summary, category, tags, next actions, or possible deadlines from extracted webpage text. Suggestions never silently overwrite your edits, and private notes are excluded from AI prompts.",
  },
  {
    id: "personal-notes",
    question: "Can I add personal notes?",
    answer:
      "Yes. Every saved resource supports a private note where you can record why you saved the link or what to do next. Notes are searchable in your own library and are excluded from AI enrichment requests and dashboard preview payloads.",
  },
  {
    id: "reminders",
    question: "How do revisit reminders work?",
    answer:
      "You can attach a one-time, timezone-aware revisit reminder to any active link. Due reminders appear in your Dashboard and in-app Notifications centre. Optional reminder email delivery is opt-in and depends on configured email transport availability.",
  },
  {
    id: "privacy",
    question: "Who can see my saved links?",
    answer:
      "Your saved links and personal notes are private to your account. Other SaveDue users cannot view or change them.",
  },
  {
    id: "extraction-failure",
    question: "What happens if a webpage cannot be analysed?",
    answer:
      "Some pages are login-walled, unsupported, blocked, or heavily client-rendered, so automatic extraction cannot read every URL. Your link is still saved immediately, and you can edit titles, descriptions, categories, tags, notes, and reminders manually at any time.",
  },
  {
    id: "imports",
    question: "Can I import my existing bookmarks?",
    answer:
      "Not yet. Browser bookmark import is deferred to a future release so we can focus on core reliability and security first. CSV/JSON export and full account-data export remain planned for a later release stage.",
  },
  {
    id: "pricing",
    question: "Is SaveDue free to use?",
    answer:
      "SaveDue is built on open-source software and zero-cost infrastructure principles, with no paid plan offered today. Availability during private testing may restrict new registrations and optional AI or email quotas.",
  },
] as const;

export function formatDemoRevisitDate(
  isoDate: string | null,
  referenceIso: string = getLocalTodayIso(),
): string {
  if (!isoDate) return "No revisit date";
  if (isoDate === referenceIso) return "Today";
  const refMs = Date.parse(`${referenceIso}T12:00:00Z`);
  const targetMs = Date.parse(`${isoDate}T12:00:00Z`);
  if (!Number.isFinite(targetMs)) return isoDate;
  const diffDays = Math.round((targetMs - refMs) / 86_400_000);
  if (diffDays === 1) return "Tomorrow";
  if (diffDays === -1) return "Yesterday (past)";
  if (diffDays < -1) return `${Math.abs(diffDays)} days ago (past)`;
  if (diffDays > 1 && diffDays <= 6) return `In ${diffDays} days`;
  const [y, m, d] = isoDate.split("-");
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  const monthLabel = months[Number(m) - 1] ?? m;
  return `${Number(d)} ${monthLabel} ${y}`;
}
