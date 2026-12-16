import type { Metadata } from "next";
import { requireProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { ScoutFeed } from "@/components/scout-feed";
import { DEFAULT_RULES, type FeedRules } from "@/lib/rules";
import type { ScoutJobRow, ScoutRunRow, ScoutSearchRow } from "@/lib/database.types";

export const metadata: Metadata = { title: "Jobs · Qualix Scout" };

function requestTime() {
  return Date.now();
}

// Jobs are kept for 7 days (prune_scout in supabase/opened.sql).
function weekAgo() {
  return new Date(Date.now() - 7 * 24 * 3_600_000).toISOString();
}

// Supabase returns at most 1000 rows per request, so read the week in pages.
const PAGE = 1000;
const MAX_JOBS = 3000;

export default async function ScoutPage({
  searchParams,
}: {
  searchParams: Promise<{ search?: string }>;
}) {
  const { search } = await searchParams;
  await requireProfile();
  const supabase = await createClient();

  const since = weekAgo();
  const [jobPages, searchesRes, runRes, opensRes, seenRes, rulesRes] = await Promise.all([
    Promise.all(
      Array.from({ length: MAX_JOBS / PAGE }, (_, i) =>
        supabase
          .from("scout_jobs")
          .select("*")
          .gte("first_seen_at", since)
          // Only jobs one of the saved searches found (Searching page).
          .filter("search_ids", "neq", "{}")
          .order("published_at", { ascending: false })
          .order("upwork_id")
          .range(i * PAGE, i * PAGE + PAGE - 1)
      )
    ),
    supabase.from("scout_searches").select("*").order("created_at"),
    supabase.from("scout_runs").select("*").order("started_at", { ascending: false }).limit(1).maybeSingle(),
    // Only this person's rows (RLS): which jobs they have opened.
    supabase.from("scout_job_opens").select("upwork_id").limit(MAX_JOBS),
    supabase.from("scout_seen_marks").select("seen_before").maybeSingle(),
    supabase
      .from("scout_rules")
      .select("high_pay_slabs, business_keywords, blocked_countries, skip_blocked_on_import, exclude_keywords")
      .eq("id", 1)
      .maybeSingle(),
  ]);

  const jobsRes = jobPages[0];
  const seenIds = new Set<string>();
  const jobs = (jobPages.flatMap((p) => p.data ?? []) as ScoutJobRow[]).filter(
    (j) => !seenIds.has(j.upwork_id) && seenIds.add(j.upwork_id)
  );
  const searches = (searchesRes.data ?? []) as ScoutSearchRow[];
  const lastRun = (runRes.data ?? null) as ScoutRunRow | null;
  const opened = ((opensRes.data ?? []) as { upwork_id: string }[]).map((o) => o.upwork_id);
  const seenBefore = (seenRes.data as { seen_before: string } | null)?.seen_before ?? null;
  const rules = (rulesRes.data as FeedRules | null) ?? DEFAULT_RULES;
  const setupMissing = Boolean(jobsRes.error); // scout.sql not run yet

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)" }}>
      {setupMissing ? (
        <div className="card elev-sm" style={{ padding: "var(--space-6)", gap: 8 }}>
          <div className="card-title">Scout tables not found</div>
          <p className="card-body" style={{ margin: 0 }}>
            Run the files in <code>supabase/</code> in the Supabase SQL editor, then reload this page.
          </p>
        </div>
      ) : (
        <ScoutFeed
          initialJobs={jobs}
          initialRun={lastRun}
          initialOpened={opened}
          initialSeenBefore={seenBefore}
          searches={searches.map((s) => ({ id: s.id, name: s.name, active: s.active }))}
          initialSearch={search && searches.some((s) => s.id === search) ? search : "all"}
          rules={rules}
          serverNow={requestTime()}
        />
      )}
    </div>
  );
}
