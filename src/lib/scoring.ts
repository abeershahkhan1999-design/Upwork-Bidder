// Scoring engine: one score from 0 to 100 for every job, built from the
// team's "Upwork Pattern and Set Of Rules" doc, and three labels from it:
//
//   Must do          score >= must_min (70)   bid on these first
//   Maybe            score >= maybe_min (45)  check the job before bidding
//   Not sure         below that
//
// The score adds four parts, each with a ceiling, so no single signal can
// carry a job on its own:
//
//   Fit      35  healthcare / automation / voice work, a project we have
//                built before, our stack, a client who wants US-based talent
//   Budget   20  how big the fixed price or hourly rate is, long-term work
//   Client   25  payment verified, hire rate, rating, spend, hiring history
//   Timing   20  how fresh the post is, how many proposals and invites
//
// then subtracts penalties (low hire rate, weak rating, small scope, budget
// too low for a client outside the preferred regions, early invites). A
// deal-breaker (job closed or filled, payment not verified, individuals
// only, more than 10 invites, vendor profile, rating under 3) caps the
// score at 15, so the job always shows as Not sure with the reason in red.
//
// Before any of that, a relevance check moves jobs that are not development
// work at all (sales, cold calling, virtual assistants, marketing, video,
// design-only, writing...) to the Auto-killed list. It weighs the non-dev
// words in the title (x3) and skills (x1) against the development words in
// the same places, so "Voice AI developer for sales calls" stays.
//
// The bidding profile is US-based: a client asking for US-based talent adds
// to Fit, and no location requirement ever counts against a job.
//
// Plain functions shared by the feed (browser) and the Rules page (server).
import type { ScoutJobRow } from "@/lib/database.types";

export type Tier = "must" | "maybe" | "unsure";

export type ReasonKind = "plus" | "minus" | "block" | "info";

export type Part = "fit" | "budget" | "client" | "timing";

export interface Reason {
  kind: ReasonKind;
  text: string;
  points?: number;
}

export interface JobScore {
  tier: Tier;
  /** Not development work: hidden from every tab except Auto-killed. */
  killed: boolean;
  killReason: string | null;
  score: number; // 0–100
  parts: Record<Part, number>;
  penalty: number;
  blocked: boolean;
  reasons: Reason[];
  /** Client details (hire rate, invites, preferred locations) have arrived. */
  checked: boolean;
}

export const PART_MAX: Record<Part, number> = { fit: 35, budget: 20, client: 25, timing: 20 };
export const PART_LABEL: Record<Part, string> = { fit: "Fit", budget: "Budget", client: "Client", timing: "Timing" };
export const BLOCKED_CAP = 15;

export const TIER_LABEL: Record<Tier, string> = {
  must: "Must do",
  maybe: "Maybe",
  unsure: "Not sure",
};
export const TIER_HINT: Record<Tier, string> = {
  must: "Bid first",
  maybe: "Check before doing",
  unsure: "Low score",
};

export interface ScoringRules {
  // Deal-breakers and penalties
  min_hire_rate: number;
  kill_rating_below: number;
  good_rating: number;
  small_fixed_below: number;
  max_invites: number;
  vendor_spend_per_hire: number;
  vendor_min_hires: number;
  other_region_min_rate: number;
  other_region_min_fixed: number;
  small_scope_phrases: string[];
  no_agency_phrases: string[];
  // Regions
  preferred_countries: string[];
  us_based_phrases: string[];
  // Fit
  healthcare_keywords: string[];
  automation_keywords: string[];
  ai_keywords: string[];
  voice_keywords: string[];
  stack_keywords: string[];
  proven_keywords: string[];
  business_impact_keywords: string[];
  long_term_keywords: string[];
  // Relevance (auto-kill)
  nondev_title_phrases: string[];
  nondev_skills: string[];
  dev_keywords: string[];
  // Labels
  must_min: number;
  maybe_min: number;
}

export const EUROPE = [
  "United Kingdom", "Ireland", "Germany", "France", "Netherlands", "Belgium", "Luxembourg", "Switzerland",
  "Austria", "Sweden", "Norway", "Denmark", "Finland", "Iceland", "Spain", "Portugal", "Italy", "Greece",
  "Malta", "Cyprus", "Poland", "Czech Republic", "Slovakia", "Hungary", "Romania", "Bulgaria", "Croatia",
  "Slovenia", "Estonia", "Latvia", "Lithuania", "Ukraine", "Serbia", "Monaco", "Liechtenstein", "Andorra",
];

export const DEFAULT_SCORING: ScoringRules = {
  min_hire_rate: 50,
  kill_rating_below: 3,
  small_fixed_below: 500,
  max_invites: 10,
  vendor_spend_per_hire: 100,
  vendor_min_hires: 5,
  other_region_min_rate: 30,
  other_region_min_fixed: 1000,
  small_scope_phrases: [
    "quick fix", "bug fix", "small task", "small fix", "quick task", "2-3 hours", "2–3 hours",
    "should take a day", "minor update", "one-page change",
  ],
  no_agency_phrases: [
    "no agencies", "no agency", "freelancers only", "individuals only", "independent only",
    "do not apply if you are an agency",
  ],
  good_rating: 4.3,
  preferred_countries: ["United States", "Puerto Rico", "Canada", ...EUROPE, "Australia", "New Zealand"],
  healthcare_keywords: [
    "healthcare", "health care", "medical", "patient", "clinic", "hipaa", "ehr", "emr", "telehealth",
    "telemedicine", "hospital", "pharmacy", "dental", "therapy",
  ],
  automation_keywords: ["n8n", "make.com", "zapier", "integromat", "automation", "automate", "workflow automation"],
  // Specific AI build work (a bare "AI" would also match AI art, video and writing jobs).
  ai_keywords: [
    "ai agent", "agentic", "rag", "retrieval augmented generation", "llm", "large language model", "langchain",
    "langgraph", "openai", "gpt", "chatgpt", "claude", "anthropic", "mcp", "model context protocol", "vector database",
    "vector search", "pgvector", "pinecone", "embedding", "ai integration", "ai chatbot", "machine learning",
  ],
  voice_keywords: [
    "vapi", "twilio", "elevenlabs", "whisper", "voice agent", "voice ai", "ivr", "retell",
    "speech-to-text", "text-to-speech",
  ],
  stack_keywords: ["WordPress", "WooCommerce", "Shopify", "React", "Next.js", "Node.js", "Python"],
  proven_keywords: [
    "api integration", "booking system", "membership", "woocommerce customization", "shopify automation",
  ],
  business_impact_keywords: [
    "conversion", "crm", "checkout", "booking", "ecommerce", "e-commerce", "revenue", "sales", "leads",
    "automate",
  ],
  long_term_keywords: [
    "ongoing", "long-term", "long term", "future phases", "phase 2", "maintenance", "retainer",
    "future projects", "more work",
  ],
  us_based_phrases: [
    "us-based", "us based", "based in the us", "based in the usa", "located in the us",
    "usa only", "us citizen", "us resident", "us timezone", "us time zone", "est hours", "pst hours",
  ],
  nondev_title_phrases: [
    // sales and lead generation
    "sales", "sales rep", "salesperson", "closer", "appointment setter", "appointment setting", "cold caller",
    "cold calling", "caller", "telemarketer", "telemarketing", "business development", "bdr", "sdr",
    "lead generation", "find leads", "outreach", "outbound", "pre-sales", "partnerships", "paying customers",
    // admin and support
    "virtual assistant", "va", "executive assistant", "personal assistant", "administrative assistant",
    "office assistant", "admin assistant", "operations assistant", "back office", "data entry", "customer service",
    "customer support", "customer success", "client success", "client communications", "support agent",
    "operations manager", "operations coordinator", "coordinator", "booking manager", "bookkeeper", "bookkeeping",
    "accountant", "recruiter", "recruiting", "talent acquisition",
    // marketing
    "marketer", "marketing", "growth hacker", "paid media", "media buyer", "google ads", "meta ads",
    "facebook ads", "ppc", "seo", "social media", "community manager", "community engagement", "influencer",
    "market research", "paid research", "research interview", "fundraising", "donor",
    // video, design and writing
    "video editor", "video editing", "video creator", "reel", "motion designer", "animation", "animator",
    "explainer video", "ugc", "graphic designer", "graphic design", "grapics design", "logo", "illustrator",
    "ux/ui", "ui/ux", "ux designer", "ui designer", "ui/ux designer", "ux/ui designer", "ui/ux design", "ux/ui design",
    "product designer", "visual design", "instructional designer", "elearning developer", "photo editing",
    "photo editor", "photographer", "photo interpreter", "copywriter", "copywriting", "content writer", "writer",
    "ghostwriter", "proofreader", "translator", "transcription", "voice over", "voice-over", "voice actor",
    "voice data",
    // other
    "tutor", "teacher", "coding teacher", "strategy coach", "business coach", "life coach", "career coach", "coaching",
    "trader",
  ],
  nondev_skills: [
    "sales", "cold calling", "telemarketing", "appointment setting", "lead generation", "business development",
    "phone communication", "outreach", "list building", "prospect list", "cold email", "pre-sales",
    "virtual assistance", "administrative support", "executive support", "data entry", "customer service",
    "customer support", "customer onboarding", "customer retention", "phone support", "chat support", "scheduling",
    "email communication", "bookkeeping", "accounting", "recruiting", "project management support",
    "video", "motion graphics", "animation", "adobe premiere pro", "adobe after effects", "capcut", "ugc",
    "graphic design", "logo design", "adobe illustrator", "adobe photoshop", "photo editing", "image editing",
    "photography", "canva", "ux research", "ux design", "user experience design", "user interface design",
    "ui/ux", "ux/ui", "ux & ui", "ui design", "app design", "product design", "wireframe", "wireframing", "mockup", "prototyping",
    "user flow", "figma", "usability research", "on-camera", "testimonial",
    "copywriting", "content writing", "article writing", "seo writing", "news writing", "proofreading",
    "translation", "transcription", "voice-over", "voice acting", "audio editing", "social media", "community management",
    "tiktok", "instagram reels", "influencer marketing", "marketing strategy", "email marketing", "digital marketing",
    "internet marketing", "b2b marketing", "product marketing", "linkedin marketing", "google ads",
    "facebook advertising", "facebook ad", "ppc", "search engine marketing", "search engine optimization", "seo",
    "market research", "consumer research", "online research", "conversion rate optimization", "a/b testing",
    "google analytics", "google tag manager", "growth hacking", "instructional design", "elearning",
    "teaching", "lesson", "fundraising", "relationship management", "forex trading", "microsoft excel", "microsoft word",
    "microsoft powerpoint", "file management",
  ],
  dev_keywords: [
    "developer", "development", "develop", "engineer", "engineering", "programmer", "programming", "coder",
    "coding", "code", "software", "full stack", "full-stack", "fullstack", "backend", "back-end", "frontend",
    "front-end", "web app", "web application", "website", "web design", "web development", "mobile app", "app",
    "ios", "android", "flutter", "react native", "api", "integration", "sdk", "database", "sql", "postgresql",
    "mysql", "mongodb", "supabase", "firebase", "javascript", "typescript", "html", "css", "php", "laravel",
    "django", "fastapi", "flask", ".net", "c#", "java", "golang", "ruby", "node", "vue.js", "angular", "devops",
    "deploy", "deployment", "game", "unity", "unreal", "lua",
    "aws", "azure", "gcp", "docker", "kubernetes", "cloud", "mvp", "build", "platform", "dashboard", "portal",
    "plugin", "extension", "script", "scraping", "scraper", "bot", "chatbot", "architect", "data engineering",
    "data science", "computer vision", "nlp", "salesforce", "hubspot", "zoho", "odoo", "crm", "landing page",
    "webflow", "framer", "bubble", "no-code", "low-code", "saas development", "ai development",
    "ai app development", "ai agent development",
  ],
  must_min: 70,
  maybe_min: 45,
};
const NUMBER_KEYS = [
  "min_hire_rate", "kill_rating_below", "good_rating", "small_fixed_below", "max_invites",
  "vendor_spend_per_hire", "vendor_min_hires", "other_region_min_rate", "other_region_min_fixed",
  "must_min", "maybe_min",
] as const satisfies readonly (keyof ScoringRules)[];

const LIST_KEYS = [
  "small_scope_phrases", "no_agency_phrases", "preferred_countries", "us_based_phrases", "healthcare_keywords",
  "automation_keywords", "ai_keywords", "voice_keywords", "stack_keywords", "proven_keywords", "business_impact_keywords",
  "long_term_keywords", "nondev_title_phrases", "nondev_skills", "dev_keywords",
] as const satisfies readonly (keyof ScoringRules)[];

export type ScoringNumberKey = (typeof NUMBER_KEYS)[number];
export type ScoringListKey = (typeof LIST_KEYS)[number];
export const SCORING_NUMBER_KEYS: readonly ScoringNumberKey[] = NUMBER_KEYS;
export const SCORING_LIST_KEYS: readonly ScoringListKey[] = LIST_KEYS;

/** The saved overrides (scout_rules.scoring) on top of the defaults. */
export function resolveScoring(saved: unknown): ScoringRules {
  const out: ScoringRules = { ...DEFAULT_SCORING };
  if (!saved || typeof saved !== "object") return out;
  const s = saved as Record<string, unknown>;
  for (const k of NUMBER_KEYS) {
    const v = Number(s[k]);
    if (s[k] != null && s[k] !== "" && Number.isFinite(v) && v >= 0) out[k] = v;
  }
  for (const k of LIST_KEYS) {
    const v = s[k];
    if (Array.isArray(v)) out[k] = v.filter((x): x is string => typeof x === "string" && x.trim() !== "");
  }
  return out;
}

// ───────────────────────────── text matching

function escapeRegex(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Returns the phrases found in the text (whole words, plural s/es allowed). */
function phraseFinder(phrases: string[]) {
  const list = phrases.map((p) => p.trim()).filter(Boolean);
  if (!list.length) return () => [] as string[];
  const res = list.map((p) => ({
    p,
    // \b only works next to word characters; "next.js" or "c++" still match.
    re: new RegExp(`(?:^|[^a-z0-9])${escapeRegex(p.toLowerCase())}(?:es|s)?(?![a-z0-9])`, "i"),
  }));
  return (text: string) => res.filter((r) => r.re.test(text)).map((r) => r.p);
}

/** Removes the phrases from the text (so "business development" no longer reads as "development"). */
function phraseStripper(phrases: string[]) {
  const list = phrases.map((p) => p.trim().toLowerCase()).filter(Boolean).sort((a, b) => b.length - a.length);
  if (!list.length) return (text: string) => text;
  const re = new RegExp(`(^|[^a-z0-9])(?:${list.map(escapeRegex).join("|")})(?:es|s)?(?![a-z0-9])`, "gi");
  return (text: string) => text.replace(re, "$1 ");
}

// Upwork categories, when the job carries one.
const NONDEV_CATEGORY = /sales|marketing|admin|customer service|design|creative|writing|translation|accounting/i;
const DEV_CATEGORY = /web, mobile|software|it & networking|data science|engineering/i;

/** Relevance check: a reason when the job is not development work, else null. */
export function makeRelevance(rules: ScoringRules) {
  const devWords = [
    ...rules.dev_keywords, ...rules.automation_keywords, ...rules.ai_keywords, ...rules.voice_keywords,
    ...rules.stack_keywords,
  ];
  const find = {
    nonTitle: phraseFinder(rules.nondev_title_phrases),
    nonSkill: phraseFinder(rules.nondev_skills),
    dev: phraseFinder(devWords),
  };
  const strip = {
    title: phraseStripper(rules.nondev_title_phrases),
    skill: phraseStripper(rules.nondev_skills),
  };
  return function relevance(job: Pick<ScoutJobRow, "title" | "skills" | "category">): string | null {
    const title = job.title ?? "";
    const titleNon = find.nonTitle(title);
    const titleDev = find.dev(strip.title(title));
    const skillNon: string[] = [];
    let skillDev = 0;
    for (const skill of job.skills ?? []) {
      // A skill counts once. One with both kinds of words ("Salesforce Sales
      // Cloud", "UX/UI Design Software") counts for neither side.
      const isDev = find.dev(strip.skill(skill)).length > 0;
      const isNon = find.nonSkill(skill).length > 0;
      if (isDev && !isNon) skillDev += 1;
      else if (isNon && !isDev) skillNon.push(skill);
    }
    const cat = job.category ?? "";
    const catNon = cat && NONDEV_CATEGORY.test(cat) && !DEV_CATEGORY.test(cat) ? 3 : 0;
    const catDev = cat && DEV_CATEGORY.test(cat) ? 3 : 0;
    if (!titleNon.length && skillNon.length < 2 && !catNon) return null;
    const non = 3 * Math.min(titleNon.length, 3) + skillNon.length + catNon;
    const dev = 3 * Math.min(titleDev.length, 3) + skillDev + catDev;
    // With no non-dev words in the title, the skills alone must outweigh the
    // development signal two to one.
    if (titleNon.length ? non <= dev : non < 2 * dev) return null;
    const why = titleNon.length ? quote(titleNon) : quote(skillNon);
    return `Not development work: ${why}`;
  };
}

function quote(list: string[], max = 3) {
  const shown = list.slice(0, max).map((x) => `“${x}”`).join(", ");
  return list.length > max ? `${shown} +${list.length - max}` : shown;
}

function money(n: number) {
  return n >= 1000 ? `$${Math.round(n / 100) / 10}k` : `$${Math.round(n)}`;
}

// ───────────────────────────── the engine

export function makeScorer(rules: ScoringRules) {
  const preferred = new Set(rules.preferred_countries.map((c) => c.trim().toLowerCase()));
  const find = {
    small: phraseFinder(rules.small_scope_phrases),
    noAgency: phraseFinder(rules.no_agency_phrases),
    healthcare: phraseFinder(rules.healthcare_keywords),
    automation: phraseFinder(rules.automation_keywords),
    ai: phraseFinder(rules.ai_keywords),
    voice: phraseFinder(rules.voice_keywords),
    stack: phraseFinder(rules.stack_keywords),
    proven: phraseFinder(rules.proven_keywords),
    business: phraseFinder(rules.business_impact_keywords),
    longTerm: phraseFinder(rules.long_term_keywords),
    usBased: phraseFinder(rules.us_based_phrases),
  };

  const relevance = makeRelevance(rules);

  return function scoreJob(job: ScoutJobRow, now: number): JobScore {
    const killReason = relevance(job);
    const reasons: Reason[] = [];
    const raw: Record<Part, number> = { fit: 0, budget: 0, client: 0, timing: 0 };
    let penalty = 0;
    let blocked = false;
    const plus = (part: Part, points: number, text: string) => {
      raw[part] += points;
      reasons.push({ kind: "plus", text, points });
    };
    const minus = (points: number, text: string) => {
      penalty += points;
      reasons.push({ kind: "minus", text, points: -points });
    };
    const block = (text: string) => {
      blocked = true;
      reasons.push({ kind: "block", text });
    };
    const info = (text: string) => reasons.push({ kind: "info", text });

    const body = `${job.title}\n${job.description}`;
    const text = `${body}\n${job.skills.join("\n")}`;
    const head = `${job.title}\n${job.description.slice(0, 400)}`;
    const checked = job.details_at != null;
    const hourly = job.job_type === "hourly";
    const fixed = !hourly ? Number(job.fixed_budget ?? 0) : 0;
    const rate = Number(job.hourly_max ?? job.hourly_min ?? 0);
    const spent = Number(job.client_total_spent ?? 0);
    const hires = job.client_total_hires;
    const rating = job.client_feedback != null && (job.client_reviews ?? 0) > 0 ? Number(job.client_feedback) : null;
    const reviews = job.client_reviews ?? 0;
    const hireRate = job.client_hire_rate != null ? Number(job.client_hire_rate) : null;
    const posted = job.client_jobs_posted;
    const invites = job.invites_sent;
    const ageH = (now - Date.parse(job.published_at)) / 3_600_000;
    const country = job.client_country?.trim() || null;
    const inPreferred = country != null && preferred.has(country.toLowerCase());
    const locations = job.preferred_locations?.trim() || "";

    // ── Deal-breakers (score capped at 15)
    if (job.job_status && job.job_status !== "ACTIVE") block("Job is no longer open");
    if (Number(job.hired_on_job ?? 0) > 0) block("Client already hired for this job");
    if (job.client_verified === false) block("Payment method not verified");
    if (job.contractor_type && /independent|individual/i.test(job.contractor_type))
      block(`${job.contractor_type}: no agencies`);
    const noAgency = find.noAgency(text);
    if (noAgency.length) block(`No agencies: ${quote(noAgency)}`);
    if (invites != null && invites > rules.max_invites) block(`${invites} invites already sent`);
    if (hires != null && hires >= rules.vendor_min_hires && spent / hires < rules.vendor_spend_per_hire)
      block(`Vendor profile: ${money(spent / hires)} spent per hire`);
    if (rating != null && rating < rules.kill_rating_below) block(`Client rating ${rating.toFixed(1)}`);

    // ── Fit (35)
    const industries: [string, string[]][] = [
      ["Healthcare", find.healthcare(text)],
      ["Automation", find.automation(text)],
      ["AI", find.ai(text)],
      ["Voice", find.voice(text)],
    ];
    let firstIndustry = true;
    for (const [name, hits] of industries) {
      if (!hits.length) continue;
      plus("fit", firstIndustry ? 20 : 5, `${name}: ${quote(hits, 2)}`);
      firstIndustry = false;
    }
    const proven = find.proven(body);
    if (proven.length) plus("fit", 15, `Built this before: ${quote(proven, 2)}`);
    const stack = find.stack(text);
    if (stack.length >= 2) plus("fit", 12, `Our stack: ${quote(stack)}`);
    else if (stack.length === 1) plus("fit", 6, `Our stack: ${quote(stack)}`);
    const wantsUS =
      /\b(united states|usa|us|americas?|north(ern)? america)\b/i.test(locations) || find.usBased(text).length > 0;
    if (wantsUS) plus("fit", 10, "Client wants US-based talent (our profile is US)");
    else if (locations) info(`Client prefers freelancers in ${locations}`);
    const business = find.business(text);
    if (business.length) plus("fit", 4, `Business impact: ${quote(business, 2)}`);

    // ── Budget (20)
    if (fixed > 0) {
      const pts = fixed >= 10_000 ? 20 : fixed >= 5_000 ? 17 : fixed >= 3_000 ? 14 : fixed >= 1_000 ? 9 : fixed >= 500 ? 4 : 0;
      if (pts) plus("budget", pts, `${money(fixed)} fixed price`);
    } else if (rate > 0) {
      const pts = rate >= 60 ? 20 : rate >= 40 ? 15 : rate >= 25 ? 9 : rate >= 15 ? 4 : 0;
      if (pts) plus("budget", pts, `Up to $${rate}/hr`);
    } else info("No budget stated");
    const longTerm = find.longTerm(body);
    if (longTerm.length) plus("budget", 4, `Long-term: ${quote(longTerm, 2)}`);
    else if (/more than 6 months|3 to 6 months/i.test(job.duration_label ?? ""))
      plus("budget", 4, `Long-term: ${job.duration_label}`);

    // ── Client (25)
    if (job.client_verified) plus("client", 5, "Payment verified");
    const newClient = (hires ?? 0) === 0 && (job.client_jobs_hired ?? 0) === 0 && (posted == null || posted <= 2);
    if (hireRate != null) {
      if (hireRate >= 70) plus("client", 6, `Hire rate ${Math.round(hireRate)}%`);
      else if (hireRate >= rules.min_hire_rate) plus("client", 3, `Hire rate ${Math.round(hireRate)}%`);
      else if (newClient) minus(3, "New client, no hires yet");
      else minus(15, `Hire rate ${Math.round(hireRate)}% (under ${rules.min_hire_rate}%)`);
    } else if (!checked) info("Client hire rate still loading");
    if (rating != null && rating >= 4.5 && reviews >= 3) plus("client", 6, `Rated ${rating.toFixed(1)} (${reviews} reviews)`);
    else if (rating != null && rating >= rules.good_rating) plus("client", 3, `Rated ${rating.toFixed(1)}`);
    else if (rating != null) minus(6, `Client rating ${rating.toFixed(1)} (under ${rules.good_rating})`);
    else info("No client reviews yet");
    if (spent >= 10_000) plus("client", 5, `${money(spent)} spent on Upwork`);
    else if (spent >= 1_000) plus("client", 3, `${money(spent)} spent on Upwork`);
    if (hires && spent / hires >= 500) plus("client", 3, `${money(spent / hires)} per hire`);
    if ((hires ?? 0) >= 5) plus("client", 2, `${hires} hires`);

    // ── Timing and competition (20)
    if (ageH < 1) plus("timing", 8, "Posted under an hour ago");
    else if (ageH < 3) plus("timing", 6, "Posted in the last 3 hours");
    else if (ageH < 6) plus("timing", 4, "Posted in the last 6 hours");
    else if (ageH < 24) plus("timing", 2, "Posted today");
    const tier = job.proposals_tier ?? "";
    const proposals = job.total_applicants;
    if (proposals != null ? proposals < 5 : /fewer than 5/i.test(tier)) plus("timing", 8, "Fewer than 5 proposals");
    else if (proposals != null ? proposals < 10 : /^5 to 10/i.test(tier)) plus("timing", 6, "5–10 proposals");
    else if (proposals != null ? proposals < 15 : /^10 to 15/i.test(tier)) plus("timing", 4, "10–15 proposals");
    else if (proposals != null ? proposals < 20 : /^15 to 20/i.test(tier)) plus("timing", 2, "15–20 proposals");
    else if (proposals != null ? proposals >= 50 : /50\+/.test(tier)) minus(5, "50+ proposals already");
    if (invites === 0) plus("timing", 2, "No invites sent yet");
    if (Number(job.interviewing ?? 0) > 0) plus("timing", 2, `Client is interviewing (${job.interviewing})`);

    // ── Penalties
    if (fixed > 0 && fixed < rules.small_fixed_below) minus(25, `Small scope: under ${money(rules.small_fixed_below)}`);
    const small = find.small(head);
    if (small.length) minus(20, `Small scope: ${quote(small)}`);
    if (invites != null && invites > 0 && invites <= rules.max_invites)
      minus(3, `Client already sent ${invites} invite${invites === 1 ? "" : "s"}`);
    if (Number(job.offers_on_job ?? 0) > 0) minus(8, "Client has already made an offer");
    if (country && !inPreferred) {
      const clearBudget = hourly ? rate >= rules.other_region_min_rate : fixed >= rules.other_region_min_fixed;
      if (!clearBudget)
        minus(
          20,
          `${country}: budget under ${hourly ? `$${rules.other_region_min_rate}/hr` : money(rules.other_region_min_fixed)}`
        );
    }

    const parts = {} as Record<Part, number>;
    for (const p of Object.keys(raw) as Part[]) parts[p] = Math.min(PART_MAX[p], raw[p]);
    let score = Math.max(0, Math.min(100, parts.fit + parts.budget + parts.client + parts.timing - penalty));
    if (blocked) score = Math.min(score, BLOCKED_CAP);

    const tierOf: Tier = blocked ? "unsure" : score >= rules.must_min ? "must" : score >= rules.maybe_min ? "maybe" : "unsure";

    // Deal-breakers first, then penalties, then the biggest positives.
    const order: Record<ReasonKind, number> = { block: 0, minus: 1, plus: 2, info: 3 };
    reasons.sort(
      (a, b) => order[a.kind] - order[b.kind] || Math.abs(b.points ?? 0) - Math.abs(a.points ?? 0)
    );
    return {
      tier: tierOf, killed: killReason != null, killReason, score: Math.round(score), parts, penalty, blocked, reasons,
      checked,
    };
  };
}
