import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { notifyNewJobs } from "@/lib/notify";
import { parseConnectorJob, searchUpworkJobs, type ScoutJobInsert } from "@/lib/upwork";

export const MAX_ACTIVE_SEARCHES = 10;

export interface ScoutRunResult {
  searchesRun: number;
  jobsFetched: number;
  jobsNew: number;
  errors: string[];
}

type Admin = ReturnType<typeof createAdminClient>;

// Upsert jobs, merging search_ids with any earlier matches. Returns how many
// were new. New rows fire a Realtime INSERT, which is what pops them into
// open Scout pages.
async function upsertJobs(admin: Admin, found: { job: ScoutJobInsert; searchIds: Set<string> }[]): Promise<number> {
  if (!found.length) return 0;
  const { data: existing, error: exError } = await admin
    .from("scout_jobs")
    .select("upwork_id, search_ids")
    .in("upwork_id", found.map((f) => f.job.upwork_id));
  if (exError) throw new Error(exError.message);
  const existingMap = new Map((existing ?? []).map((r) => [r.upwork_id, r.search_ids]));

  const now = new Date().toISOString();
  const rows = found.map(({ job, searchIds }) => {
    const prior = existingMap.get(job.upwork_id) ?? [];
    return { ...job, search_ids: [...new Set([...prior, ...searchIds])], last_seen_at: now };
  });

  // Insert newest-last so realtime delivers them in posting order.
  rows.sort((a, b) => a.published_at.localeCompare(b.published_at));
  const { error: upError } = await admin.from("scout_jobs").upsert(rows, { onConflict: "upwork_id" });
  if (upError) throw new Error(upError.message);

  const fresh = rows.filter((r) => !existingMap.has(r.upwork_id));
  // Off-portal alerts (Teams, …). Never let a chat outage fail the import.
  await notifyNewJobs(fresh).catch((e) => console.error("Qualix Scout alert failed", e));
  return fresh.length;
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

    result.jobsNew = await upsertJobs(admin, [...found.values()]);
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

// Jobs handed over by the hourly Claude scheduled task, which reads them
// through Claude's Upwork connector (no Upwork API key needed). Accepts the
// job objects exactly as the connector's find_jobs returns them.
export async function ingestConnectorJobs(raw: unknown[]): Promise<{ received: number; saved: number; jobsNew: number; skipped: number }> {
  const admin = createAdminClient();
  const { data: run } = await admin.from("scout_runs").insert({ trigger: "claude" }).select("id").single();

  const jobs = raw.map(parseConnectorJob).filter((j): j is ScoutJobInsert => j !== null);
  // Keep the freshest copy if the same job appears twice.
  const byId = new Map(jobs.map((j) => [j.upwork_id, j]));
  let jobsNew = 0;
  let error: string | null = null;
  try {
    jobsNew = await upsertJobs(admin, [...byId.values()].map((job) => ({ job, searchIds: new Set<string>() })));
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }

  if (run) {
    await admin
      .from("scout_runs")
      .update({
        finished_at: new Date().toISOString(),
        searches_run: 1,
        jobs_fetched: byId.size,
        jobs_new: jobsNew,
        error,
      })
      .eq("id", run.id);
  }
  if (error) throw new Error(error);
  return { received: raw.length, saved: byId.size, jobsNew, skipped: raw.length - jobs.length };
}
