import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { searchUpworkJobs, type ScoutJobInsert } from "@/lib/upwork";

export const MAX_ACTIVE_SEARCHES = 10;

export interface ScoutRunResult {
  searchesRun: number;
  jobsFetched: number;
  jobsNew: number;
  errors: string[];
}

// One poll: run every active saved search against Upwork, then upsert the
// results. New rows fire a Supabase Realtime INSERT, which is what makes them
// pop into every open Scout page within a second or two.
export async function runScout(trigger: "cron" | "manual"): Promise<ScoutRunResult> {
  const admin = createAdminClient();

  const { data: run } = await admin.from("scout_runs").insert({ trigger }).select("id").single();

  const result: ScoutRunResult = { searchesRun: 0, jobsFetched: 0, jobsNew: 0, errors: [] };

  try {
    const { data: searches, error } = await admin
      .from("scout_searches")
      .select("*")
      .eq("active", true)
      .order("created_at")
      .limit(MAX_ACTIVE_SEARCHES);
    if (error) throw new Error(error.message);

    // Merge across searches: one job can match several saved searches.
    const found = new Map<string, { job: ScoutJobInsert; searchIds: Set<string> }>();
    for (const search of searches ?? []) {
      try {
        const jobs = await searchUpworkJobs(search);
        result.searchesRun++;
        for (const job of jobs) {
          const entry = found.get(job.upwork_id) ?? { job, searchIds: new Set<string>() };
          entry.job = job; // keep the freshest copy
          entry.searchIds.add(search.id);
          found.set(job.upwork_id, entry);
        }
      } catch (e) {
        result.errors.push(`${search.name}: ${e instanceof Error ? e.message : String(e)}`);
        // A missing connection fails every search the same way — stop early.
        if (e instanceof Error && e.message.includes("isn't connected")) break;
      }
    }

    result.jobsFetched = found.size;

    if (found.size) {
      const ids = [...found.keys()];
      const { data: existing, error: exError } = await admin
        .from("scout_jobs")
        .select("upwork_id, search_ids")
        .in("upwork_id", ids);
      if (exError) throw new Error(exError.message);
      const existingMap = new Map((existing ?? []).map((r) => [r.upwork_id, r.search_ids]));

      const now = new Date().toISOString();
      const rows = [...found.values()].map(({ job, searchIds }) => {
        const prior = existingMap.get(job.upwork_id) ?? [];
        return { ...job, search_ids: [...new Set([...prior, ...searchIds])], last_seen_at: now };
      });
      result.jobsNew = rows.filter((r) => !existingMap.has(r.upwork_id)).length;

      // Insert new ones newest-last so realtime delivers them in posting order.
      rows.sort((a, b) => a.published_at.localeCompare(b.published_at));
      const { error: upError } = await admin.from("scout_jobs").upsert(rows, { onConflict: "upwork_id" });
      if (upError) throw new Error(upError.message);
    }
  } catch (e) {
    result.errors.push(e instanceof Error ? e.message : String(e));
  }

  if (run) {
    await admin
      .from("scout_runs")
      .update({
        finished_at: new Date().toISOString(),
        searches_run: result.searchesRun,
        jobs_fetched: result.jobsFetched,
        jobs_new: result.jobsNew,
        error: result.errors.length ? result.errors.join(" | ").slice(0, 2000) : null,
      })
      .eq("id", run.id);
  }

  return result;
}
