import type { Metadata } from "next";
import { requireProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getUpworkConnectionStatus, isUpworkConfigured } from "@/lib/upwork";
import { ScoutFeed } from "@/components/scout-feed";
import { ScoutManager, type UpworkStatus } from "@/components/scout-manager";
import type { ScoutJobRow, ScoutRunRow, ScoutSearchRow } from "@/lib/database.types";

export const metadata: Metadata = { title: "Qualix Scout · Qualix Bid Tracker" };

// "Check now" runs a full poll inside a Server Action on this page.
export const maxDuration = 60;

const BANNERS: Record<string, { text: string; ok: boolean }> = {
  connected: { text: "Upwork connected. Qualix Scout will pick up new jobs on its next check.", ok: true },
  error: { text: "Upwork didn’t accept the connection. Check the client ID, secret and callback URL, then try again.", ok: false },
  "bad-state": { text: "The Upwork sign-in expired or came from another tab. Try connecting again.", ok: false },
  "not-configured": { text: "Upwork API keys aren’t set on the server yet (see README → Upwork Scout).", ok: false },
};

function requestTime() {
  return Date.now();
}

function dayAgo() {
  return new Date(Date.now() - 24 * 3_600_000).toISOString();
}

export default async function ScoutPage({
  searchParams,
}: {
  searchParams: Promise<{ upwork?: string }>;
}) {
  const { upwork } = await searchParams;
  const profile = await requireProfile();
  const supabase = await createClient();
  const canManage = profile.role !== "bidder";

  const [jobsRes, searchesRes, runRes] = await Promise.all([
    // Upwork's API terms forbid keeping their data longer than 24 hours.
    supabase
      .from("scout_jobs")
      .select("*")
      .gte("first_seen_at", dayAgo())
      .order("published_at", { ascending: false })
      .limit(150),
    supabase.from("scout_searches").select("*").order("created_at"),
    supabase.from("scout_runs").select("*").order("started_at", { ascending: false }).limit(1).maybeSingle(),
  ]);

  const jobs = (jobsRes.data ?? []) as ScoutJobRow[];
  const searches = (searchesRes.data ?? []) as ScoutSearchRow[];
  const lastRun = (runRes.data ?? null) as ScoutRunRow | null;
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
      <div>
        <div className="card-kicker">Qualix Scout</div>
        <h1 style={{ fontSize: 32, marginTop: 4 }}>Fresh jobs, as they’re posted</h1>
        <p className="text-muted" style={{ margin: "6px 0 0", fontSize: 14 }}>
          Checks Upwork every 5 minutes against the team’s saved searches. New matches appear here instantly. No
          need to refresh.
        </p>
      </div>

      {banner && (
        <div
          className="card"
          style={{
            padding: "var(--space-3) var(--space-5)",
            fontSize: 14,
            background: banner.ok ? "var(--color-accent-2-200)" : "#3a2a10",
            color: banner.ok ? "var(--color-accent-2-800)" : "#f3d39a",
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
          {canManage && status && <ScoutManager searches={searches} status={status} />}
          <ScoutFeed
            initialJobs={jobs}
            initialRun={lastRun}
            searches={searches.map((s) => ({ id: s.id, name: s.name, active: s.active }))}
            serverNow={requestTime()}
          />
        </>
      )}
    </div>
  );
}
