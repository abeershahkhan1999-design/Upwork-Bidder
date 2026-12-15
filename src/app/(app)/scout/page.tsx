import type { Metadata } from "next";
import { requireProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getUpworkConnectionStatus, isUpworkConfigured } from "@/lib/upwork";
import { ScoutFeed } from "@/components/scout-feed";
import { ScoutManager, type UpworkStatus } from "@/components/scout-manager";
import type { ScoutJobRow, ScoutRunRow, ScoutSearchRow } from "@/lib/database.types";

export const metadata: Metadata = { title: "Jobs · Qualix Scout" };

// "Check now" runs a full poll inside a Server Action on this page.
export const maxDuration = 60;

const BANNERS: Record<string, { text: string; ok: boolean }> = {
  connected: { text: "Upwork connected. Qualix Scout will pick up new jobs on its next check.", ok: true },
  error: { text: "Upwork didn’t accept the connection. Check the client ID, secret and callback URL, then try again.", ok: false },
  "bad-state": { text: "The Upwork sign-in expired or came from another tab. Try connecting again.", ok: false },
  "not-configured": { text: "Upwork API keys aren’t set on the server yet (see README).", ok: false },
};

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
  searchParams: Promise<{ upwork?: string }>;
}) {
  const { upwork } = await searchParams;
  const profile = await requireProfile();
  const supabase = await createClient();
  // The Upwork API panel only appears once API keys are set on the server.
  // Until then jobs arrive from the hourly Claude task (supabase/ingest.sql).
  const canManage = profile.role !== "bidder" && isUpworkConfigured();

  const since = weekAgo();
  const [jobPages, searchesRes, runRes, opensRes, seenRes] = await Promise.all([
    Promise.all(
      Array.from({ length: MAX_JOBS / PAGE }, (_, i) =>
        supabase
          .from("scout_jobs")
          .select("*")
          .gte("first_seen_at", since)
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
  const setupMissing = Boolean(jobsRes.error); // scout.sql not run yet

  let status: UpworkStatus | null = null;
  if (canManage) {
    const serviceKey = Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY);
    let connectedAt: string | null = null;
    if (serviceKey && !setupMissing) {
      try {
        connectedAt = (await getUpworkConnectionStatus())?.connected_at ?? null;
      } catch {
        connectedAt = null;
      }
    }
    status = { configured: isUpworkConfigured(), serviceKey, connectedAt };
  }

  const banner = upwork ? BANNERS[upwork] : undefined;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)" }}>
      {banner && (
        <div
          className={`card rise${banner.ok ? "" : " warn-note"}`}
          style={{
            padding: "var(--space-3) var(--space-5)",
            fontSize: 14,
            ...(banner.ok ? { background: "var(--color-accent-2-100)", color: "var(--color-accent-2-800)" } : {}),
          }}
        >
          {banner.text}
        </div>
      )}

      {setupMissing ? (
        <div className="card elev-sm" style={{ padding: "var(--space-6)", gap: 8 }}>
          <div className="card-title">Scout tables not found</div>
          <p className="card-body" style={{ margin: 0 }}>
            Run <code>supabase/scout.sql</code> in the Supabase SQL editor, then reload this page.
          </p>
        </div>
      ) : (
        <>
          <ScoutFeed
            initialJobs={jobs}
            initialRun={lastRun}
            initialOpened={opened}
            initialSeenBefore={seenBefore}
            searches={searches.map((s) => ({ id: s.id, name: s.name, active: s.active }))}
            serverNow={requestTime()}
          />
          {canManage && status && <ScoutManager searches={searches} status={status} />}
        </>
      )}
    </div>
  );
}
