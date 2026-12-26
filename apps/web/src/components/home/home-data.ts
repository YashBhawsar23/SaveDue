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
  url: string;
  category: HomeCategoryId;
  tags: readonly string[];
  /** Concise deterministic sample summary (NOT live AI output). */
  sampleSummary: string;
  note: string;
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

/** Returns true strictly when the ISO date is today or in the future relative to referenceIso. */
export function isDemoDateUpcoming(
  isoDate: string | null,
  referenceIso: string = getLocalTodayIso(),
): boolean {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return false;
  return isoDate >= referenceIso;
}

const HERO_SAMPLE_TEMPLATES: readonly HomeSampleTemplate[] = [
  {
    id: "res-frontend-role",
    title: "Frontend developer opening",
    domain: "careers.example",
    url: "https://careers.example/frontend-developer",
    category: "opportunities",
    tags: ["jobs", "remote", "react"],
    sampleSummary: "Remote frontend engineering role focused on accessible design systems.",
    note: "Tailor portfolio case study before Friday's application window.",
    revisitOffsetDays: 2,
    showOnMobileHero: true,
  },
  {
    id: "res-deep-work",
    title: "A guide to deep work",
    domain: "blog.example",
    url: "https://blog.example/guide-to-deep-work",
    category: "reading",
    tags: ["focus", "habits"],
    sampleSummary:
      "Practical strategies for protecting uninterrupted thinking blocks each morning.",
    note: "Read over coffee this weekend and pick one habit to try.",
    revisitOffsetDays: 1,
    showOnMobileHero: true,
  },
  {
    id: "res-contrast-checker",
    title: "Colour contrast checker",
    domain: "tools.example",
    url: "https://tools.example/colour-contrast",
    category: "tools",
    tags: ["accessibility", "design"],
    sampleSummary: "Quick WCAG contrast evaluator for foreground and background colour pairs.",
    note: "Keep handy when tuning button and badge states.",
    revisitOffsetDays: null,
    showOnMobileHero: true,
  },
  {
    id: "res-python-course",
    title: "Learn Python from scratch",
    domain: "learning.example",
    url: "https://learning.example/python-scratch",
    category: "reading",
    tags: ["python", "course"],
    sampleSummary: "Beginner-friendly Python fundamentals with short hands-on exercises.",
    note: "Start module two after finishing current side project.",
    revisitOffsetDays: 4,
    showOnMobileHero: true,
  },
  {
    id: "res-weekend-travel",
    title: "Weekend travel guide",
    domain: "trips.example",
    url: "https://trips.example/weekend-guide",
    category: "personal",
    tags: ["travel", "planning"],
    sampleSummary: "Two-day itinerary covering walking routes, cafés, and quiet viewpoints.",
    note: "Share with friends before booking train tickets.",
    revisitOffsetDays: 8,
    showOnMobileHero: true,
  },
  {
    id: "res-meal-recipes",
    title: "Healthy meal recipes",
    domain: "kitchen.example",
    url: "https://kitchen.example/healthy-meals",
    category: "personal",
    tags: ["recipes", "weeknight"],
    sampleSummary: "Fast 25-minute dinners using pantry staples and fresh vegetables.",
    note: "Try the roasted chickpea bowl on Sunday evening.",
    revisitOffsetDays: null,
    showOnMobileHero: true,
  },
  {
    id: "res-design-resources",
    title: "Useful design resources",
    domain: "design.example",
    url: "https://design.example/resources",
    category: "tools",
    tags: ["ui", "typography"],
    sampleSummary: "Curated collection of open-source icon sets, grids, and font pairings.",
    note: "Check spacing scales for next landing page refresh.",
    revisitOffsetDays: 7,
    showOnMobileHero: false,
  },
  {
    id: "res-remote-role",
    title: "Product design internship",
    domain: "internships.example",
    url: "https://internships.example/product-design",
    category: "opportunities",
    tags: ["internship", "design"],
    sampleSummary: "Summer internship pairing design systems craft with user research.",
    note: "Bookmark for mentoring call next week.",
    revisitOffsetDays: 3,
    showOnMobileHero: false,
  },
  {
    id: "res-history-maps",
    title: "The history of maps",
    domain: "essays.example",
    url: "https://essays.example/history-of-maps",
    category: "reading",
    tags: ["history", "essay"],
    sampleSummary: "Long-form visual essay tracing cartography from woodblocks to satellites.",
    note: "Great Sunday afternoon longread.",
    revisitOffsetDays: null,
    showOnMobileHero: false,
  },
  {
    id: "res-grant-call",
    title: "Open-source grant call",
    domain: "grants.example",
    url: "https://grants.example/open-source",
    category: "opportunities",
    tags: ["funding", "oss"],
    sampleSummary: "Small maintainer fellowship supporting accessible web tooling.",
    note: "Check eligibility guidelines before next month.",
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
    tags: [...rest.tags],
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

export interface ComparisonRow {
  feature: string;
  savedue: string;
  bookmarks: string;
  tabs: string;
  selfChat: string;
}

export const COMPARISON_ROWS: readonly ComparisonRow[] = [
  {
    feature: "Save links quickly",
    savedue: "One URL saves immediately",
    bookmarks: "Yes",
    tabs: "Yes",
    selfChat: "Yes",
  },
  {
    feature: "Organise by topic & tags",
    savedue: "Categories, tags & favourites",
    bookmarks: "Folders (varies by browser)",
    tabs: "Manual tab groups",
    selfChat: "Often limited",
  },
  {
    feature: "Personal notes on why",
    savedue: "Private note on every link",
    bookmarks: "Rarely built in",
    tabs: "—",
    selfChat: "Scroll through messages",
  },
  {
    feature: "Search & filter",
    savedue: "Full-text + filters + sorting",
    bookmarks: "Basic title/URL search",
    tabs: "Open tab titles only",
    selfChat: "Chat history search",
  },
  {
    feature: "Optional AI descriptions",
    savedue: "Opt-in & quota dependent",
    bookmarks: "—",
    tabs: "—",
    selfChat: "—",
  },
  {
    feature: "Revisit dates & reminders",
    savedue: "One-time UTC/local reminders",
    bookmarks: "—",
    tabs: "—",
    selfChat: "Manual pins only",
  },
  {
    feature: "Review & archive workflow",
    savedue: "Unreviewed, reviewed & archived",
    bookmarks: "Manual cleanup",
    tabs: "Tabs pile up",
    selfChat: "Lost in thread",
  },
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
      "Your library is account-specific and isolated using authenticated session checks, explicit ownership predicates, and PostgreSQL row-level security. Other users cannot read or modify your links, categories, tags, notes, reminders, or notifications.",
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
