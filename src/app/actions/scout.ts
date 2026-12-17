"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { requireAdminOrLead } from "@/lib/auth";
import { disconnectUpwork as disconnect } from "@/lib/upwork";
import { MAX_ACTIVE_SEARCHES, runScout } from "@/lib/scout";
import type { ScoutExperience, ScoutJobType } from "@/lib/database.types";
import { CLIENT_LOCATIONS } from "@/lib/client-locations";
import { SEARCH_CATEGORIES } from "@/lib/search-categories";

export interface ScoutSearchInput {
  id?: string;
  name: string;
  query: string;
  skills: string;
  exclude_terms: string;
  job_type: ScoutJobType;
  experience_level: ScoutExperience;
  min_fixed_budget: number | null;
  min_hourly_rate: number | null;
  max_proposals: number | null;
  verified_payment_only: boolean;
  client_location: string;
  category: string;
  active: boolean;
}

const JOB_TYPES: ScoutJobType[] = ["any", "hourly", "fixed"];
const LEVELS: ScoutExperience[] = ["any", "ENTRY_LEVEL", "INTERMEDIATE", "EXPERT"];

function revalidateScout() {
  revalidatePath("/scout");
  revalidatePath("/searches");
}

function positiveIntOrNull(n: number | null) {
  return n != null && Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

export async function saveScoutSearch(input: ScoutSearchInput) {
  const profile = await requireAdminOrLead();
  const supabase = await createClient();

  const name = input.name.trim();
  if (!name) throw new Error("Give the search a name.");
  if (!input.query.trim() && !input.skills.trim()) {
    throw new Error("Add search keywords or at least one skill, or the scout will pull every new job on Upwork.");
  }
  const skills = input.skills.split(",").map((x) => x.trim()).filter(Boolean);
  if (skills.length > 5) throw new Error("Use at most 5 skills (a job must have all of them).");
  if (name.length > 80 || input.query.length > 1000 || input.exclude_terms.length > 500) {
    throw new Error("That search is too long. Keep keywords under 1,000 characters.");
  }
  const clientLocation = input.client_location.trim();
  if (clientLocation && !(CLIENT_LOCATIONS as readonly string[]).includes(clientLocation)) {
    throw new Error("Pick a client location from the list.");
  }
  const category = input.category.trim();
  if (category && !(SEARCH_CATEGORIES as readonly string[]).includes(category)) {
    throw new Error("Pick a category from the list.");
  }
  if (!JOB_TYPES.includes(input.job_type) || !LEVELS.includes(input.experience_level)) {
    throw new Error("Invalid filter value.");
  }

  if (input.active) {
    let q = supabase.from("scout_searches").select("id", { count: "exact", head: true }).eq("active", true);
    if (input.id) q = q.neq("id", input.id);
    const { count } = await q;
    if ((count ?? 0) >= MAX_ACTIVE_SEARCHES) {
      throw new Error(`At most ${MAX_ACTIVE_SEARCHES} searches can be active — pause one first.`);
    }
  }

  const row = {
    name,
    query: input.query.trim() || null,
    skills: skills.join(", ") || null,
    exclude_terms: input.exclude_terms.trim() || null,
    job_type: input.job_type,
    experience_level: input.experience_level,
    min_fixed_budget: positiveIntOrNull(input.min_fixed_budget) || null,
    min_hourly_rate: positiveIntOrNull(input.min_hourly_rate) || null,
    max_proposals: positiveIntOrNull(input.max_proposals),
    verified_payment_only: input.verified_payment_only,
    client_location: clientLocation || null,
    category: category || null,
    active: input.active,
  };

  const { error } = input.id
    ? // Changed criteria: read back the last 24 hours again on the next sync.
      await supabase.from("scout_searches").update({ ...row, synced_at: null }).eq("id", input.id).eq("kind", "search")
    : await supabase.from("scout_searches").insert({ ...row, created_by: profile.id });
  if (error) throw new Error(error.message);

  revalidateScout();
}

export async function setScoutSearchActive(id: string, active: boolean) {
  await requireAdminOrLead();
  const supabase = await createClient();
  if (active) {
    const { count } = await supabase
      .from("scout_searches")
      .select("id", { count: "exact", head: true })
      .eq("active", true);
    if ((count ?? 0) >= MAX_ACTIVE_SEARCHES) {
      throw new Error(`At most ${MAX_ACTIVE_SEARCHES} searches can be active — pause one first.`);
    }
  }
  const { error } = await supabase.from("scout_searches").update({ active }).eq("id", id).eq("kind", "search");
  if (error) throw new Error(error.message);
  revalidateScout();
}

export async function deleteScoutSearch(id: string) {
  await requireAdminOrLead();
  const supabase = await createClient();
  const { error } = await supabase.from("scout_searches").delete().eq("id", id).eq("kind", "search");
  if (error) throw new Error(error.message);
  revalidateScout();
}

export async function runScoutNow() {
  await requireAdminOrLead();
  const result = await runScout("manual");
  revalidateScout();
  return result;
}

export async function disconnectUpwork() {
  await requireAdminOrLead();
  await disconnect();
  revalidateScout();
}
