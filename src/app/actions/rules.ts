"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { requireAdminOrLead } from "@/lib/auth";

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
