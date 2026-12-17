"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { requireAdminOrLead } from "@/lib/auth";
import {
  DEFAULT_SCORING,
  SCORING_LIST_KEYS,
  SCORING_NUMBER_KEYS,
  type ScoringNumberKey,
  type ScoringRules,
} from "@/lib/scoring";

export interface RulesInput {
  high_pay_slabs: number[];
  business_keywords: string[];
  blocked_countries: string[];
  skip_blocked_on_import: boolean;
  exclude_keywords: string[];
}

function cleanList(items: string[], max: number, maxLen = 60) {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const v = raw.trim().replace(/\s+/g, " ").slice(0, maxLen);
    if (!v || seen.has(v.toLowerCase())) continue;
    seen.add(v.toLowerCase());
    out.push(v);
    if (out.length >= max) break;
  }
  return out;
}

export async function saveRules(input: RulesInput) {
  const profile = await requireAdminOrLead();

  const slabs = [...new Set(input.high_pay_slabs.map((n) => Math.floor(Number(n))))]
    .filter((n) => Number.isFinite(n) && n > 0 && n <= 10_000_000)
    .sort((a, b) => a - b)
    .slice(0, 6);
  if (slabs.length === 0) throw new Error("Add at least one budget slab, for example 4000.");

  const business = cleanList(input.business_keywords, 20);
  if (business.length === 0) throw new Error("Add at least one Business keyword, for example “business”.");

  const supabase = await createClient();
  const { error } = await supabase
    .from("scout_rules")
    .update({
      high_pay_slabs: slabs,
      business_keywords: business,
      blocked_countries: cleanList(input.blocked_countries, 80),
      // Blocked countries are always filtered out at import (and hidden in the feed).
      skip_blocked_on_import: true,
      exclude_keywords: cleanList(input.exclude_keywords, 40),
      updated_by: profile.id,
      updated_at: new Date().toISOString(),
    })
    .eq("id", 1);
  if (error) throw new Error(error.message);

  revalidatePath("/rules");
  revalidatePath("/scout");
}

// ───────────────────────────── scoring engine settings

const NUMBER_LIMITS: Record<ScoringNumberKey, [number, number]> = {
  min_hire_rate: [0, 100],
  kill_rating_below: [0, 5],
  small_fixed_below: [0, 100_000],
  max_invites: [0, 100],
  vendor_spend_per_hire: [0, 100_000],
  vendor_min_hires: [1, 10_000],
  other_region_min_rate: [0, 1_000],
  other_region_min_fixed: [0, 1_000_000],
  good_rating: [0, 5],
  watch_invites_from: [1, 100],
  watch_hours: [1, 24 * 7],
  strong_min: [0, 100],
  post_min: [0, 100],
};

/** Saves only the values that differ from the doc defaults. */
export async function saveScoring(input: ScoringRules) {
  const profile = await requireAdminOrLead();

  const changed: Record<string, number | string[]> = {};
  for (const key of SCORING_NUMBER_KEYS) {
    const v = Number(input[key]);
    const [min, max] = NUMBER_LIMITS[key];
    if (!Number.isFinite(v) || v < min || v > max) {
      throw new Error(`“${key.replaceAll("_", " ")}” must be between ${min} and ${max}.`);
    }
    if (v !== DEFAULT_SCORING[key]) changed[key] = v;
  }
  if (Number(input.post_min) > Number(input.strong_min)) {
    throw new Error("The POST score can’t be higher than the Must do score.");
  }
  for (const key of SCORING_LIST_KEYS) {
    const list = cleanList(Array.isArray(input[key]) ? input[key] : [], 80);
    const same =
      list.length === DEFAULT_SCORING[key].length &&
      list.every((x, i) => x.toLowerCase() === DEFAULT_SCORING[key][i].toLowerCase());
    if (!same) changed[key] = list;
  }

  const supabase = await createClient();
  const { error } = await supabase
    .from("scout_rules")
    .update({ scoring: changed, updated_by: profile.id, updated_at: new Date().toISOString() })
    .eq("id", 1);
  if (error) throw new Error(error.message);

  revalidatePath("/rules");
  revalidatePath("/scout");
}
