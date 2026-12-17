// Scoring engine: puts every job in one of four lists, from the team's
// "Upwork Pattern and Set Of Rules" doc (Kill / Watch / Post / Strong post).
//
//   1. Hard kills: any one = KILL (closed, unverified payment, hire rate
//      under 50%, rating under 3.0, vendor profile, small scope,
//      independent-only, more than 10 invites, outside the preferred
//      regions without a clear high budget).
//   2. Watch checks: an unresolved concern = WATCH (missing hire rate,
//      missing or weak reviews, early invites, an offer already made).
//   3. Positive signals add points (Tier 1 strongest, Tier 3 lightest).
//      Enough points + proof (work we have done, or a US-only client) = STRONG
//      POST ("Must do");
//      enough points = POST; too few = WATCH.
//
// The profile bidding is US-based, so a client asking for US-based
// freelancers is a plus, and no location requirement ever kills a job.
//
// Plain functions shared by the feed (browser) and the Rules page (server).
import type { ScoutJobRow } from "@/lib/database.types";

export type Verdict = "strong" | "post" | "watch" | "kill";

export type ReasonKind = "kill" | "watch" | "plus" | "minus" | "info";

export interface Reason {
  kind: ReasonKind;
  text: string;
  points?: number;
}

export interface JobScore {
  verdict: Verdict;
  score: number; // 0–100
  reasons: Reason[];
  /** Client details (hire rate, invites, preferred locations) have arrived. */
  checked: boolean;
}

export interface ScoringRules {
  // Hard kills
  min_hire_rate: number;
  kill_rating_below: number;
  small_fixed_below: number;
  max_invites: number;
  vendor_spend_per_hire: number;
  vendor_min_hires: number;
  other_region_min_rate: number;
  other_region_min_fixed: number;
  small_scope_phrases: string[];
  no_agency_phrases: string[];
  // Client checks
  good_rating: number;
  watch_invites_from: number;
  watch_hours: number;
  // Regions
  preferred_countries: string[];
  // Positive signals
  healthcare_keywords: string[];
  automation_keywords: string[];
  voice_keywords: string[];
  stack_keywords: string[];
  proven_keywords: string[];
  business_impact_keywords: string[];
  long_term_keywords: string[];
  us_based_phrases: string[];
  // Lists
  strong_min: number;
  post_min: number;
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
  watch_invites_from: 1,
  watch_hours: 72,
  preferred_countries: ["United States", "Puerto Rico", "Canada", ...EUROPE, "Australia", "New Zealand"],
  healthcare_keywords: [
    "healthcare", "health care", "medical", "patient", "clinic", "hipaa", "ehr", "emr", "telehealth",
    "telemedicine", "hospital", "pharmacy", "dental", "therapy",
  ],
  automation_keywords: ["n8n", "make.com", "zapier", "integromat", "automation", "automate", "workflow automation"],
  voice_keywords: [
    "vapi", "twilio", "elevenlabs", "whisper", "voice agent", "voice ai", "ivr", "retell",
    "speech-to-text", "text-to-speech",
  ],
  stack_keywords: ["WordPress", "WooCommerce", "Shopify", "React", "Next.js", "Node.js"],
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
  strong_min: 60,
  post_min: 35,
};

const NUMBER_KEYS = [
  "min_hire_rate", "kill_rating_below", "small_fixed_below", "max_invites", "vendor_spend_per_hire",
  "vendor_min_hires", "other_region_min_rate", "other_region_min_fixed", "good_rating", "watch_invites_from",
  "watch_hours", "strong_min", "post_min",
] as const satisfies readonly (keyof ScoringRules)[];

const LIST_KEYS = [
  "small_scope_phrases", "no_agency_phrases", "preferred_countries", "healthcare_keywords",
  "automation_keywords", "voice_keywords", "stack_keywords", "proven_keywords", "business_impact_keywords",
  "long_term_keywords", "us_based_phrases",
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
    voice: phraseFinder(rules.voice_keywords),
    stack: phraseFinder(rules.stack_keywords),
    proven: phraseFinder(rules.proven_keywords),
    business: phraseFinder(rules.business_impact_keywords),
    longTerm: phraseFinder(rules.long_term_keywords),
    usBased: phraseFinder(rules.us_based_phrases),
  };

  return function scoreJob(job: ScoutJobRow, now: number): JobScore {
    const reasons: Reason[] = [];
    const kill = (text: string) => reasons.push({ kind: "kill", text });
    const watch = (text: string) => reasons.push({ kind: "watch", text });
    const plus = (text: string, points: number) => reasons.push({ kind: "plus", text, points });
    const minus = (text: string, points: number) => reasons.push({ kind: "minus", text, points: -points });
    const info = (text: string) => reasons.push({ kind: "info", text });

    const text = `${job.title}\n${job.description}\n${job.skills.join("\n")}`;
    const head = `${job.title}\n${job.description.slice(0, 400)}`;
    const checked = job.details_at != null;
    const fixed = job.job_type !== "hourly" ? Number(job.fixed_budget ?? 0) : 0;
    const rateTop = Number(job.hourly_max ?? job.hourly_min ?? 0);
    const spent = Number(job.client_total_spent ?? 0);
    const hires = job.client_total_hires;
    const rating = job.client_feedback != null ? Number(job.client_feedback) : null;
    const reviews = job.client_reviews ?? 0;
    const hireRate = job.client_hire_rate != null ? Number(job.client_hire_rate) : null;
    const invites = job.invites_sent;
    const ageH = (now - Date.parse(job.published_at)) / 3_600_000;
    const country = job.client_country?.trim() || null;
    const inPreferred = country != null && preferred.has(country.toLowerCase());
    const locations = job.preferred_locations?.trim() || "";
    const wantsUS = /\b(united states|usa|us|americas?|north(ern)? america)\b/i.test(locations) || find.usBased(text).length > 0;

    // ── 1. Hard kills
    if (job.job_status && job.job_status !== "ACTIVE") kill("Job is no longer open");
    if (Number(job.hired_on_job ?? 0) > 0) kill("Client already hired for this job");
    if (job.client_verified === false) kill("Payment method not verified");
    if (hireRate != null && hireRate < rules.min_hire_rate)
      kill(`Hire rate ${Math.round(hireRate)}% (needs ${rules.min_hire_rate}%+)`);
    if (rating != null && reviews > 0 && rating < rules.kill_rating_below)
      kill(`Client rating ${rating.toFixed(1)} (under ${rules.kill_rating_below})`);
    if (hires != null && hires >= rules.vendor_min_hires && spent / hires < rules.vendor_spend_per_hire)
      kill(`Vendor profile: ${money(spent / hires)} spent per hire`);
    if (fixed > 0 && fixed < rules.small_fixed_below) kill(`Small scope: fixed price under ${money(rules.small_fixed_below)}`);
    const small = find.small(head);
    if (small.length) kill(`Small scope: ${quote(small)}`);
    if (job.contractor_type && /independent|individual/i.test(job.contractor_type))
      kill(`${job.contractor_type}: no agencies`);
    const noAgency = find.noAgency(text);
    if (noAgency.length) kill(`No agencies: ${quote(noAgency)}`);
    if (invites != null && invites > rules.max_invites) kill(`${invites} invites already sent (more than ${rules.max_invites})`);
    if (country && !inPreferred) {
      const clearBudget =
        (job.job_type === "hourly" && rateTop >= rules.other_region_min_rate) ||
        (job.job_type !== "hourly" && fixed >= rules.other_region_min_fixed);
      if (!clearBudget)
        kill(
          `${country} is outside the preferred regions and the budget is under ${
            job.job_type === "hourly" ? `$${rules.other_region_min_rate}/hr` : money(rules.other_region_min_fixed)
          }`
        );
      else plus(`${country}: clear, high budget`, 3);
    }

    // ── 2. Watch checks
    if (job.client_verified == null) watch("Payment status not shown");
    if (hireRate == null) {
      if (!checked)
        watch(
          job.details_tries >= 3 || ageH > 48
            ? "Hire rate not checked: look on Upwork before posting"
            : "Checking client hire rate…"
        );
      else watch("Hire rate not shown (new client?): review before posting");
    }
    if (rating == null || reviews === 0) watch("No client reviews yet");
    else if (rating < rules.good_rating) watch(`Client rating ${rating.toFixed(1)} (under ${rules.good_rating})`);
    if (invites != null && invites >= rules.watch_invites_from && invites <= rules.max_invites)
      watch(`Client is already inviting freelancers (${invites})`);
    if (Number(job.offers_on_job ?? 0) > 0) watch("Client has already made an offer");
    if (!country) watch("Client location not shown");

    // ── 3. Positive signals
    let proof = false;
    const health = find.healthcare(text);
    const auto = find.automation(text);
    const voice = find.voice(text);
    if (health.length) {
      plus(`Healthcare: ${quote(health, 2)}`, 20);
      proof = true;
    }
    if (auto.length) {
      plus(`Automation: ${quote(auto, 2)}`, 20);
      proof = true;
    }
    if (voice.length) {
      plus(`Voice: ${quote(voice, 2)}`, 20);
      proof = true;
    }
    // Title and description only: Upwork's generic skill tags ("API Integration")
    // are on too many jobs to count as proof.
    const proven = find.proven(`${job.title}\n${job.description}`);
    if (proven.length) {
      plus(`Built this before: ${quote(proven, 2)}`, 20);
      proof = true;
    }
    const stack = find.stack(text);
    if (stack.length >= 2) {
      plus(`Our stack: ${quote(stack)}`, 15);
      proof = true;
    } else if (stack.length === 1) plus(`Our stack: ${quote(stack)}`, 8);

    const budgetValue = fixed || rateTop * 160;
    if (fixed >= 3000 || rateTop >= 40) plus(`High-value budget (${fixed ? money(fixed) : `$${rateTop}/hr`})`, 15);
    else if (fixed >= 1000 || rateTop >= 25) plus(`Realistic budget (${fixed ? money(fixed) : `$${rateTop}/hr`})`, 8);
    else if (!budgetValue) watch("No budget stated");

    const longTerm = find.longTerm(text);
    if (longTerm.length || /more than 6 months|3 to 6 months/i.test(job.duration_label ?? ""))
      plus(longTerm.length ? `Long-term: ${quote(longTerm, 2)}` : `Long-term: ${job.duration_label}`, 10);

    if ((hires ?? 0) >= 5 || spent >= 10_000)
      plus(`Strong hiring history (${hires != null ? `${hires} hires, ` : ""}${money(spent)} spent)`, 10);

    const lowTier = /fewer than 5|5 to 10/i.test(job.proposals_tier ?? "");
    const proposals = job.total_applicants;
    const lowCompetition = proposals != null ? proposals < 10 : lowTier;
    if (ageH < 2 && lowCompetition) plus("Fresh post with low competition", 10);
    else if (ageH < 6) plus("Posted in the last 6 hours", 4);
    if (/50\+/.test(job.proposals_tier ?? "") || (proposals ?? 0) >= 50) minus("50+ proposals already", 10);
    else if (/20 to 50/.test(job.proposals_tier ?? "")) minus("20–50 proposals already", 5);

    if (rating != null && rating >= 4.5 && reviews >= 3) plus(`Client rated ${rating.toFixed(1)} (${reviews} reviews)`, 6);
    if (job.client_verified) plus("Payment verified", 6);
    if (hires && spent / hires >= 500) plus(`Healthy spend (${money(spent / hires)} per hire)`, 6);
    if (hireRate != null && hireRate >= 70) plus(`Hire rate ${Math.round(hireRate)}%`, 6);
    if (Number(job.interviewing ?? 0) > 0) plus(`Client is interviewing (${job.interviewing})`, 6);
    const business = find.business(text);
    if (business.length) plus(`Business impact: ${quote(business, 2)}`, 6);

    if (wantsUS) {
      // Our profile is US-based, so a US-only job is one we can win: it counts as proof.
      plus("Client wants US-based talent (our profile is US)", 10);
      proof = true;
    }
    else if (locations) info(`Client prefers freelancers in ${locations}`);
    if (inPreferred) plus(`Preferred region (${country})`, 3);
    if (invites === 0) plus("No invites sent yet", 3);
    if (checked && Number(job.hired_on_job ?? 0) === 0 && ageH < 24) plus("No hire yet", 3);

    const points = reasons.reduce((sum, r) => sum + (r.points ?? 0), 0);
    const score = Math.max(0, Math.min(100, Math.round(points)));

    // ── Verdict
    let verdict: Verdict;
    if (reasons.some((r) => r.kind === "kill")) verdict = "kill";
    else if (reasons.some((r) => r.kind === "watch")) verdict = "watch";
    else if (score >= rules.strong_min && proof) verdict = "strong";
    else if (score >= rules.post_min) verdict = "post";
    else {
      verdict = "watch";
      watch(`Weak or incomplete signals (score ${score}, POST needs ${rules.post_min})`);
    }
    // Nothing stays in Watch forever.
    if (verdict === "watch" && ageH > rules.watch_hours) {
      verdict = "kill";
      kill(`Watch window ended (${rules.watch_hours}h)`);
    }

    // Kills first, then concerns, then the strongest positives.
    const order: Record<ReasonKind, number> = { kill: 0, watch: 1, plus: 2, minus: 3, info: 4 };
    reasons.sort((a, b) => order[a.kind] - order[b.kind] || Math.abs(b.points ?? 0) - Math.abs(a.points ?? 0));
    return { verdict, score, reasons, checked };
  };
}

export const VERDICT_LABEL: Record<Verdict, string> = {
  strong: "Must do",
  post: "Post",
  watch: "Watch",
  kill: "Killed",
};
