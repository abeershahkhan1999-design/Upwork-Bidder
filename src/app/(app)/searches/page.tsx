import type { Metadata } from "next";
import { requireProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { MAX_ACTIVE_SEARCHES } from "@/lib/scout";
import { SearchesManager } from "@/components/searches-manager";
import type { ScoutSearchRow } from "@/lib/database.types";

export const metadata: Metadata = { title: "Searching · Qualix Scout" };

function requestTime() {
  return Date.now();
}

export default async function SearchesPage() {
  const profile = await requireProfile();
  const supabase = await createClient();

  const [searchesRes, tagsRes] = await Promise.all([
    // The "Pasted links" tag is not a search you can edit or run.
    supabase.from("scout_searches").select("*").eq("kind", "search").order("created_at"),
    // Which searches found each job this week, for the per-search counts.
    supabase.from("scout_jobs").select("search_ids").filter("search_ids", "neq", "{}").limit(3000),
  ]);

  const jobCounts: Record<string, number> = {};
  for (const row of (tagsRes.data ?? []) as { search_ids: string[] }[]) {
    for (const id of row.search_ids) jobCounts[id] = (jobCounts[id] ?? 0) + 1;
  }

  return (
    <SearchesManager
      searches={(searchesRes.data ?? []) as ScoutSearchRow[]}
      jobCounts={jobCounts}
      canEdit={profile.role !== "bidder"}
      maxActive={MAX_ACTIVE_SEARCHES}
      serverNow={requestTime()}
    />
  );
}
