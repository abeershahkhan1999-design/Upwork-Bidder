"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Bell, BellOff, Check, Copy, ExternalLink, Radar, ShieldCheck, Star } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import type { ScoutJobRow, ScoutRunRow } from "@/lib/database.types";
import { EmptyState } from "@/components/empty-state";

export interface ScoutSearchChip {
  id: string;
  name: string;
  active: boolean;
}

// ───────────────────────────── formatting helpers

function ago(iso: string, now: number) {
  const s = Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function money(n: number | null, currency: string | null) {
  if (n == null) return "";
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: currency || "USD",
      minimumFractionDigits: 0,
      maximumFractionDigits: Number(n) >= 100 || Number.isInteger(Number(n)) ? 0 : 2,
    }).format(Number(n));
  } catch {
    return `$${Number(n).toLocaleString("en-US")}`;
  }
}

function compactMoney(n: number | null) {
  if (n == null || Number(n) <= 0) return "$0";
  const v = Number(n);
  if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1_000) return `$${Math.round(v / 1_000)}K`;
  return `$${Math.round(v)}`;
}

function budgetLabel(j: ScoutJobRow) {
  if (j.job_type === "fixed" && j.fixed_budget) return `Fixed · ${money(j.fixed_budget, j.currency)}`;
  if (j.hourly_min && j.hourly_max) return `Hourly · ${money(j.hourly_min, j.currency)}–${money(j.hourly_max, j.currency)}/hr`;
  if (j.hourly_min) return `Hourly · ${money(j.hourly_min, j.currency)}+/hr`;
  if (j.hourly_max) return `Hourly · up to ${money(j.hourly_max, j.currency)}/hr`;
  return j.job_type === "hourly" ? "Hourly · no rate" : "Budget not set";
}

const LEVEL_LABEL: Record<string, string> = {
  ENTRY_LEVEL: "Entry level",
  INTERMEDIATE: "Intermediate",
  EXPERT: "Expert",
};

// Short two-tone chime, no audio file needed.
function chime() {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    [880, 1320].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = freq;
      osc.connect(gain);
      gain.connect(ctx.destination);
      const t = ctx.currentTime + i * 0.14;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.18, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
      osc.start(t);
      osc.stop(t + 0.3);
    });
    setTimeout(() => ctx.close(), 800);
  } catch {
    // Audio blocked until the user interacts with the page — fine.
  }
}

// ───────────────────────────── feed

export function ScoutFeed({
  initialJobs,
  initialRun,
  searches,
  serverNow,
}: {
  initialJobs: ScoutJobRow[];
  initialRun: ScoutRunRow | null;
  searches: ScoutSearchChip[];
  serverNow: number;
}) {
  const router = useRouter();
  const [jobs, setJobs] = useState(initialJobs);
  const [prevInitial, setPrevInitial] = useState(initialJobs);
  const [lastRun, setLastRun] = useState(initialRun);
  const [prevRun, setPrevRun] = useState(initialRun);
  const [liveIds, setLiveIds] = useState<Set<string>>(new Set());
  const [now, setNow] = useState(serverNow);
  const [live, setLive] = useState<"connecting" | "live" | "offline">("connecting");
  const [alerts, setAlerts] = useState(false);
  const alertsRef = useRef(false);

  const [searchFilter, setSearchFilter] = useState<string>("all");
  const [typeFilter, setTypeFilter] = useState<"all" | "hourly" | "fixed">("all");
  const [text, setText] = useState("");
  const [verifiedOnly, setVerifiedOnly] = useState(false);

  // A router.refresh() hands us a fresh server list — merge it in without
  // dropping jobs that arrived over realtime in the meantime.
  if (initialJobs !== prevInitial) {
    setPrevInitial(initialJobs);
    const byId = new Map(jobs.map((j) => [j.upwork_id, j]));
    for (const j of initialJobs) byId.set(j.upwork_id, j);
    setJobs([...byId.values()]);
  }
  if (initialRun !== prevRun) {
    setPrevRun(initialRun);
    if (initialRun && (!lastRun || initialRun.id >= lastRun.id)) setLastRun(initialRun);
  }

  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(tick);
  }, []);

  // Realtime: new rows in scout_jobs appear here within a second or two of
  // the poller inserting them.
  useEffect(() => {
    const supabase = createClient();
    const channel = supabase
      .channel("scout-feed")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "scout_jobs" }, (payload) => {
        const job = payload.new as ScoutJobRow;
        setJobs((prev) => [job, ...prev.filter((j) => j.upwork_id !== job.upwork_id)]);
        setLiveIds((prev) => new Set(prev).add(job.upwork_id));
        setNow(Date.now());
        if (alertsRef.current) {
          chime();
          if ("Notification" in window && Notification.permission === "granted") {
            const n = new Notification("New Upwork job", { body: job.title, tag: job.upwork_id });
            n.onclick = () => window.open(job.url, "_blank", "noopener");
          }
        }
      })
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "scout_jobs" }, (payload) => {
        const job = payload.new as ScoutJobRow;
        setJobs((prev) => prev.map((j) => (j.upwork_id === job.upwork_id ? job : j)));
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "scout_runs" }, (payload) => {
        const run = payload.new as ScoutRunRow;
        if (run?.id) setLastRun((prev) => (!prev || run.id >= prev.id ? run : prev));
      })
      .subscribe((status) => {
        if (status === "SUBSCRIBED") setLive("live");
        else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") setLive("offline");
      });
    return () => {
      supabase.removeChannel(channel);
    };
  }, []);

  // Safety net if realtime isn't enabled: re-read from the server every minute.
  useEffect(() => {
    if (live === "live") return;
    const t = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, 60_000);
    return () => clearInterval(t);
  }, [live, router]);

  async function toggleAlerts() {
    if (alerts) {
      setAlerts(false);
      alertsRef.current = false;
      return;
    }
    if ("Notification" in window && Notification.permission === "default") {
      await Notification.requestPermission();
    }
    setAlerts(true);
    alertsRef.current = true;
    chime();
  }

  const searchNames = useMemo(() => new Map(searches.map((s) => [s.id, s.name])), [searches]);

  const visible = useMemo(() => {
    const q = text.trim().toLowerCase();
    return jobs
      .filter((j) => searchFilter === "all" || j.search_ids.includes(searchFilter))
      .filter((j) => typeFilter === "all" || j.job_type === typeFilter)
      .filter((j) => !verifiedOnly || j.client_verified)
      .filter((j) => !q || `${j.title}\n${j.description}\n${j.skills.join(" ")}`.toLowerCase().includes(q))
      .sort((a, b) => b.published_at.localeCompare(a.published_at));
  }, [jobs, searchFilter, typeFilter, verifiedOnly, text]);

  const lastHour = jobs.filter((j) => now - Date.parse(j.published_at) < 3_600_000).length;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
      {/* status bar */}
      <div className="card elev-sm" style={{ padding: "var(--space-4) var(--space-5)", flexDirection: "row", alignItems: "center", gap: "var(--space-4)", flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span
            aria-hidden
            style={{
              width: 10,
              height: 10,
              borderRadius: "50%",
              background: live === "live" ? "var(--color-accent-2)" : live === "connecting" ? "var(--color-neutral-500)" : "#e5a43b",
              boxShadow: live === "live" ? "0 0 0 4px var(--color-accent-2-200)" : "none",
            }}
          />
          <span style={{ fontWeight: 600, fontSize: 14 }}>
            {live === "live" ? "Live" : live === "connecting" ? "Connecting…" : "Live updates off — refreshing every minute"}
          </span>
        </div>
        <span className="text-muted" style={{ fontSize: 13 }}>
          {lastRun
            ? `Last check ${ago(lastRun.finished_at ?? lastRun.started_at, now)} · ${lastRun.jobs_new} new${lastRun.error ? " · had errors" : ""}`
            : "No checks yet"}
        </span>
        <span className="text-muted" style={{ fontSize: 13 }}>
          {lastHour} posted in the last hour
        </span>
        <button type="button" className={`btn btn-sm ${alerts ? "btn-primary" : "btn-secondary"}`} onClick={toggleAlerts} style={{ marginLeft: "auto" }}>
          {alerts ? <Bell size={15} /> : <BellOff size={15} />}
          {alerts ? "Alerts on" : "Sound + desktop alerts"}
        </button>
      </div>

      {lastRun?.error && (
        <div className="card" style={{ padding: "var(--space-3) var(--space-5)", background: "#3a2a10", color: "#f3d39a", fontSize: 13 }}>
          Last check reported: {lastRun.error}
        </div>
      )}

      {/* filters */}
      <div style={{ display: "flex", gap: "var(--space-2)", flexWrap: "wrap", alignItems: "center" }}>
        <div style={{ display: "flex", gap: 4, padding: 4, borderRadius: 999, background: "var(--color-neutral-200)", flexWrap: "wrap" }}>
          {[{ id: "all", name: "All searches" }, ...searches].map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setSearchFilter(s.id)}
              className="btn btn-sm"
              style={{
                background: searchFilter === s.id ? "var(--color-accent)" : "transparent",
                color: searchFilter === s.id ? "var(--color-on-accent)" : "var(--color-neutral-700)",
              }}
            >
              {s.name}
            </button>
          ))}
        </div>
        <select className="select" style={{ width: "auto" }} value={typeFilter} onChange={(e) => setTypeFilter(e.target.value as typeof typeFilter)}>
          <option value="all">Hourly + fixed</option>
          <option value="hourly">Hourly only</option>
          <option value="fixed">Fixed only</option>
        </select>
        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, fontWeight: 600, color: "var(--color-neutral-700)" }}>
          <input type="checkbox" checked={verifiedOnly} onChange={(e) => setVerifiedOnly(e.target.checked)} />
          Payment verified
        </label>
        <input className="input" style={{ maxWidth: 260, marginLeft: "auto" }} placeholder="Filter by keyword…" value={text} onChange={(e) => setText(e.target.value)} />
      </div>

      {visible.length === 0 ? (
        <EmptyState
          title={jobs.length ? "Nothing matches these filters" : "No jobs yet"}
          body={
            jobs.length
              ? "Clear a filter to see more."
              : searches.length
                ? "The scout checks Upwork every 5 minutes. New jobs will appear here on their own."
                : "Add a saved search so the scout knows what to look for."
          }
        />
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
          {visible.map((j) => (
            <JobCard key={j.upwork_id} job={j} now={now} isLive={liveIds.has(j.upwork_id)} searchNames={searchNames} />
          ))}
        </div>
      )}
    </div>
  );
}

function JobCard({
  job,
  now,
  isLive,
  searchNames,
}: {
  job: ScoutJobRow;
  now: number;
  isLive: boolean;
  searchNames: Map<string, string>;
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const ageMin = (now - Date.parse(job.published_at)) / 60_000;
  const fresh = ageMin < 15;

  async function copy() {
    await navigator.clipboard.writeText(job.url);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <article
      className="row elev-sm"
      style={{
        padding: "var(--space-4) var(--space-5)",
        display: "flex",
        flexDirection: "column",
        gap: "var(--space-2)",
        outline: isLive ? "1px solid var(--color-accent-2-400)" : "none",
      }}
    >
      <div style={{ display: "flex", gap: "var(--space-3)", alignItems: "flex-start" }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 4 }}>
            {isLive && (
              <span className="tag tag-accent-2">
                <Radar size={12} /> New
              </span>
            )}
            <span className={`tag ${fresh ? "tag-accent-2" : "tag-neutral"}`}>{ago(job.published_at, now)}</span>
            <span className="tag tag-accent">{budgetLabel(job)}</span>
            {job.experience_level && <span className="tag tag-neutral">{LEVEL_LABEL[job.experience_level] ?? job.experience_level}</span>}
            {job.duration_label && <span className="tag tag-neutral">{job.duration_label}</span>}
            {job.total_applicants != null ? (
              <span className="tag tag-neutral">
                {job.total_applicants} proposal{job.total_applicants === 1 ? "" : "s"}
              </span>
            ) : job.proposals_tier ? (
              <span className="tag tag-neutral">{job.proposals_tier} proposals</span>
            ) : null}
          </div>
          <a href={job.url} target="_blank" rel="noopener noreferrer" style={{ textDecoration: "none" }}>
            <h3 style={{ fontSize: 17, lineHeight: 1.3, letterSpacing: "-0.01em" }}>{job.title}</h3>
          </a>
        </div>
        <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
          <button type="button" className="btn btn-ghost btn-sm" onClick={copy} aria-label="Copy job link" style={{ padding: 8 }}>
            {copied ? <Check size={15} /> : <Copy size={15} />}
          </button>
          <a href={job.url} target="_blank" rel="noopener noreferrer" className="btn btn-primary btn-sm">
            Open <ExternalLink size={14} />
          </a>
        </div>
      </div>

      <div style={{ display: "flex", gap: "var(--space-4)", flexWrap: "wrap", fontSize: 13, color: "var(--color-neutral-700)" }}>
        {job.client_verified ? (
          <span style={{ display: "inline-flex", alignItems: "center", gap: 4, color: "var(--color-accent-2-600)" }}>
            <ShieldCheck size={14} /> Payment verified
          </span>
        ) : (
          <span className="text-muted">Payment unverified</span>
        )}
        {job.client_feedback != null && Number(job.client_feedback) > 0 && (
          <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <Star size={13} /> {Number(job.client_feedback).toFixed(1)}
            {job.client_reviews ? <span className="text-muted">({job.client_reviews})</span> : null}
          </span>
        )}
        <span>{compactMoney(job.client_total_spent)} spent</span>
        {job.client_total_hires != null && <span>{job.client_total_hires} hires</span>}
        {job.client_country && <span>{job.client_country}</span>}
        {job.category && <span className="text-muted">{job.subcategory || job.category}</span>}
      </div>

      {job.description && (
        <p
          className="card-body"
          onClick={() => setOpen((o) => !o)}
          style={{
            margin: 0,
            cursor: "pointer",
            ...(open ? { whiteSpace: "pre-line" } : { display: "-webkit-box", WebkitLineClamp: 3, WebkitBoxOrient: "vertical", overflow: "hidden" }),
          }}
        >
          {job.description}
        </p>
      )}

      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {job.skills.slice(0, 10).map((s) => (
          <span key={s} className="tag tag-neutral">
            {s}
          </span>
        ))}
        <span style={{ display: "flex", gap: 6, marginLeft: "auto" }}>
          {job.search_ids.map((id) =>
            searchNames.has(id) ? (
              <span key={id} className="tag tag-accent">
                {searchNames.get(id)}
              </span>
            ) : null
          )}
        </span>
      </div>
    </article>
  );
}
