// Tab filters for the job feed, driven by the Rules page (scout_rules).
// Plain functions so the feed (browser) and pages (server) share them.
import type { ScoutJobRow, ScoutRulesRow } from "@/lib/database.types";

export type FeedRules = Pick<
  ScoutRulesRow,
  "high_pay_slabs" | "business_keywords" | "blocked_countries" | "skip_blocked_on_import" | "exclude_keywords" | "scoring"
>;

/** Columns to select for FeedRules. */
export const RULES_COLUMNS =
  "high_pay_slabs, business_keywords, blocked_countries, skip_blocked_on_import, exclude_keywords, scoring";

export const DEFAULT_RULES: FeedRules = {
  high_pay_slabs: [4000, 10000, 25000],
  business_keywords: ["business"],
  blocked_countries: ["India"],
  skip_blocked_on_import: true,
  exclude_keywords: [],
  scoring: {},
};

export function highPayMin(rules: FeedRules) {
  return rules.high_pay_slabs.length ? Math.min(...rules.high_pay_slabs) : 4000;
}

/** Fixed-price jobs at or above the lowest slab. */
export function isHighPaying(job: ScoutJobRow, rules: FeedRules) {
  return job.job_type !== "hourly" && Number(job.fixed_budget ?? 0) >= highPayMin(rules);
}

/** The slab bands, e.g. [[4000, 10000], [10000, 25000], [25000, null]]. */
export function slabBands(rules: FeedRules): [number, number | null][] {
  const s = [...rules.high_pay_slabs].sort((a, b) => a - b);
  return s.map((min, i) => [min, s[i + 1] ?? null]);
}

export function inBand(job: ScoutJobRow, band: [number, number | null]) {
  const b = Number(job.fixed_budget ?? 0);
  return job.job_type !== "hourly" && b >= band[0] && (band[1] == null || b < band[1]);
}

export function shortMoney(n: number) {
  if (n >= 1000) return `$${Number.isInteger(n / 1000) ? n / 1000 : (n / 1000).toFixed(1)}k`;
  return `$${n}`;
}

export function bandLabel(band: [number, number | null]) {
  return band[1] == null ? `${shortMoney(band[0])}+` : `${shortMoney(band[0])}–${shortMoney(band[1])}`;
}

function escapeRegex(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Whole-word match ("business" also matches "businesses"). */
export function keywordMatcher(keywords: string[]) {
  const words = keywords.map((k) => k.trim()).filter(Boolean);
  if (!words.length) return () => false;
  const re = new RegExp(`\\b(?:${words.map(escapeRegex).join("|")})(?:es|s)?\\b`, "i");
  return (job: ScoutJobRow) => re.test(`${job.title}\n${job.description}`);
}

export function blockedCountrySet(rules: FeedRules) {
  return new Set(rules.blocked_countries.map((c) => c.trim().toLowerCase()).filter(Boolean));
}

export function isBlockedCountry(job: ScoutJobRow, blocked: Set<string>) {
  return job.client_country != null && blocked.has(job.client_country.trim().toLowerCase());
}
