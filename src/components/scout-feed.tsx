"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  Activity,
  Bell,
  BellOff,
  Briefcase,
  Check,
  Clock,
  Copy,
  ExternalLink,
  Inbox,
  MapPin,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Star,
  Users,
  Zap,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { refreshJobs } from "@/app/actions/refresh";
import type { ScoutJobRow, ScoutRunRow } from "@/lib/database.types";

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

function budgetParts(j: ScoutJobRow): { amount: string; kind: string } {
  if (j.job_type === "fixed" && j.fixed_budget) return { amount: money(j.fixed_budget, j.currency), kind: "Fixed price" };
  if (j.hourly_min && j.hourly_max)
    return { amount: `${money(j.hourly_min, j.currency)}–${money(j.hourly_max, j.currency)}/hr`, kind: "Hourly" };
  if (j.hourly_min) return { amount: `${money(j.hourly_min, j.currency)}+/hr`, kind: "Hourly" };
  if (j.hourly_max) return { amount: `Up to ${money(j.hourly_max, j.currency)}/hr`, kind: "Hourly" };
  return { amount: "", kind: j.job_type === "hourly" ? "Hourly · rate not set" : "Budget not set" };
}

// Comparable budget for "highest budget first": fixed price, or the top of
// the hourly range × 40 hours so a $50/hr job sits near a $2,000 fixed one.
function budgetScore(j: ScoutJobRow) {
  if (j.fixed_budget) return Number(j.fixed_budget);
  const hr = Number(j.hourly_max ?? j.hourly_min ?? 0);
  return hr * 40;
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
  const [levels, setLevels] = useState<Set<string>>(new Set());
  const [sort, setSort] = useState<"newest" | "budget">("newest");
  const [toast, setToast] = useState<{ count: number; key: number } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // "Refresh jobs": starts the Claude sync task; done when its run row lands.
  const [refreshing, setRefreshing] = useState<{ afterRunId: number } | null>(null);
  const [refreshNote, setRefreshNote] = useState<{ text: string; ok: boolean } | null>(null);
  const [starting, startRefresh] = useTransition();
  const refreshRef = useRef<{ afterRunId: number } | null>(null);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function showNote(text: string, ok: boolean, ms = 8000) {
    setRefreshNote({ text, ok });
    if (noteTimer.current) clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setRefreshNote(null), ms);
  }

  function onRefresh() {
    startRefresh(async () => {
      const res = await refreshJobs();
      if (res.ok) {
        const pending = { afterRunId: lastRun?.id ?? 0 };
        refreshRef.current = pending;
        setRefreshing(pending);
        showNote("Claude is fetching the newest jobs from Upwork. They’ll appear here in a minute or two.", true, 15000);
      } else {
        showNote(res.message, false);
      }
    });
  }

  // Give up waiting after 6 minutes; the jobs still arrive whenever the run saves them.
  useEffect(() => {
    if (!refreshing) return;
    const t = setTimeout(() => {
      refreshRef.current = null;
      setRefreshing(null);
    }, 6 * 60_000);
    return () => clearTimeout(t);
  }, [refreshing]);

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
        setToast((prev) => ({ count: (prev?.count ?? 0) + 1, key: Date.now() }));
        if (toastTimer.current) clearTimeout(toastTimer.current);
        toastTimer.current = setTimeout(() => setToast(null), 6000);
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
        const pending = refreshRef.current;
        if (run?.id && pending && run.id > pending.afterRunId) {
          refreshRef.current = null;
          setRefreshing(null);
          setRefreshNote({
            text: run.error
              ? `Refresh finished with a problem: ${run.error}`
              : `Refresh done: ${run.jobs_new} new job${run.jobs_new === 1 ? "" : "s"}.`,
            ok: !run.error,
          });
          if (noteTimer.current) clearTimeout(noteTimer.current);
          noteTimer.current = setTimeout(() => setRefreshNote(null), 8000);
        }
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
      .filter((j) => levels.size === 0 || (j.experience_level != null && levels.has(j.experience_level)))
      .filter((j) => !q || `${j.title}\n${j.description}\n${j.skills.join(" ")}`.toLowerCase().includes(q))
      .sort((a, b) =>
        sort === "budget" ? budgetScore(b) - budgetScore(a) : b.published_at.localeCompare(a.published_at)
      );
  }, [jobs, searchFilter, typeFilter, verifiedOnly, levels, text, sort]);

  const lastHour = jobs.filter((j) => now - Date.parse(j.published_at) < 3_600_000).length;
  const verifiedCount = jobs.filter((j) => j.client_verified).length;
  const levelCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const j of jobs) if (j.experience_level) m.set(j.experience_level, (m.get(j.experience_level) ?? 0) + 1);
    return m;
  }, [jobs]);
  const filtersOn = typeFilter !== "all" || verifiedOnly || levels.size > 0 || text.trim() !== "" || searchFilter !== "all";

  function resetFilters() {
    setTypeFilter("all");
    setVerifiedOnly(false);
    setLevels(new Set());
    setText("");
    setSearchFilter("all");
  }

  function toggleLevel(level: string) {
    setLevels((prev) => {
      const next = new Set(prev);
      if (next.has(level)) next.delete(level);
      else next.add(level);
      return next;
    });
  }

  const liveLabel = live === "live" ? "Live" : live === "connecting" ? "Connecting…" : "Refreshing every minute";
  const liveColor = live === "live" ? "var(--color-accent-2)" : live === "connecting" ? "var(--color-neutral-400)" : "#f79009";

  return (
    <div>
      {toast && (
        <button
          key={toast.key}
          type="button"
          className="toast"
          onClick={() => {
            setToast(null);
            setSort("newest");
            window.scrollTo({ top: 0, behavior: "smooth" });
          }}
        >
          <Sparkles size={15} />
          {toast.count} new job{toast.count === 1 ? "" : "s"} just arrived
        </button>
      )}

      {/* ── page head */}
      <div className="page-head rise">
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
            <span className={`live-dot${live === "live" ? " live-dot--on" : ""}`} style={{ background: liveColor }} />
            <span style={{ fontSize: 13, fontWeight: 600, color: "var(--color-neutral-600)" }}>{liveLabel}</span>
          </div>
          <h1 style={{ fontSize: 32, lineHeight: 1.15 }}>
            Fresh <span className="gradient-text">Upwork jobs</span>
          </h1>
          <p style={{ margin: "6px 0 0", fontSize: 15, color: "var(--color-neutral-600)" }}>
            The newest jobs posted on Upwork in Web, Mobile &amp; Software Dev. New jobs arrive every hour and appear here instantly.
          </p>
        </div>
        <div className="head-actions">
          <button
            type="button"
            className="btn btn-secondary btn-refresh"
            onClick={onRefresh}
            disabled={starting || refreshing !== null}
            aria-busy={starting || refreshing !== null}
          >
            <RefreshCw size={16} className={starting || refreshing ? "spinning" : undefined} />
            {starting ? "Starting…" : refreshing ? "Fetching jobs…" : "Refresh jobs"}
          </button>
          <button type="button" className={`btn ${alerts ? "btn-primary" : "btn-secondary"}`} onClick={toggleAlerts}>
            {alerts ? <Bell size={16} /> : <BellOff size={16} />}
            {alerts ? "Alerts on" : "Turn on alerts"}
          </button>
        </div>
      </div>

      {refreshNote && (
        <div
          role="status"
          className={`card rise refresh-note${refreshNote.ok ? "" : " warn-note"}`}
          style={{ padding: "var(--space-3) var(--space-5)", fontSize: 14, marginBottom: "var(--space-5)" }}
        >
          {refreshNote.ok ? <Sparkles size={15} /> : null}
          {refreshNote.text}
        </div>
      )}

      {/* ── stats */}
      <div className="stats">
        <Stat
          delay={60}
          icon={<Briefcase size={15} />}
          tint="var(--color-accent-200)"
          color="var(--color-accent)"
          label="Jobs in feed"
          value={<CountUp value={jobs.length} />}
          sub="last 24 hours"
        />
        <Stat
          delay={120}
          icon={<Zap size={15} />}
          tint="var(--color-accent-2-200)"
          color="var(--color-accent-2-600)"
          label="Posted last hour"
          value={<CountUp value={lastHour} />}
          sub={lastHour ? "move fast on these" : "quiet hour"}
        />
        <Stat
          delay={180}
          icon={<ShieldCheck size={15} />}
          tint="#f4ebff"
          color="#7f56d9"
          label="Payment verified"
          value={jobs.length ? <CountUp value={Math.round((verifiedCount / jobs.length) * 100)} suffix="%" /> : "—"}
          sub={`${verifiedCount} of ${jobs.length} clients`}
        />
        <Stat
          delay={240}
          icon={<Activity size={15} />}
          tint="#fff4e5"
          color="#dc6803"
          label="Last sync"
          value={lastRun ? ago(lastRun.finished_at ?? lastRun.started_at, now) : "—"}
          sub={lastRun ? `${lastRun.jobs_new} new${lastRun.error ? " · had errors" : ""}` : "waiting for first push"}
        />
      </div>

      {lastRun?.error && (
        <div className="card warn-note rise" style={{ padding: "var(--space-3) var(--space-5)", fontSize: 13, marginBottom: "var(--space-5)" }}>
          Last sync reported: {lastRun.error}
        </div>
      )}

      <div className="feed-layout">
        {/* ── filters */}
        <aside className="filters rise" style={{ animationDelay: "200ms" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <div style={{ fontFamily: "var(--font-heading)", fontWeight: 600, fontSize: 15 }}>Filters</div>
            {filtersOn && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={resetFilters} style={{ padding: "4px 8px" }}>
                <RotateCcw size={13} /> Reset
              </button>
            )}
          </div>

          <div className="filter-group">
            <div className="filter-title">Keyword</div>
            <div className="search-box">
              <Search size={15} />
              <input className="input" placeholder="React, n8n, Stripe…" value={text} onChange={(e) => setText(e.target.value)} />
            </div>
          </div>

          <div className="filter-group">
            <div className="filter-title">Job type</div>
            <div className="seg">
              {(["all", "hourly", "fixed"] as const).map((t) => (
                <button key={t} type="button" aria-pressed={typeFilter === t} onClick={() => setTypeFilter(t)}>
                  {t === "all" ? "All" : t === "hourly" ? "Hourly" : "Fixed"}
                </button>
              ))}
            </div>
          </div>

          <div className="filter-group">
            <div className="filter-title">Experience</div>
            {Object.entries(LEVEL_LABEL).map(([key, label]) => (
              <label key={key} className="check">
                <input type="checkbox" checked={levels.has(key)} onChange={() => toggleLevel(key)} />
                {label}
                <span className="count">{levelCounts.get(key) ?? 0}</span>
              </label>
            ))}
          </div>

          <div className="filter-group">
            <div className="filter-title">Client</div>
            <label className="check">
              <input type="checkbox" checked={verifiedOnly} onChange={(e) => setVerifiedOnly(e.target.checked)} />
              Payment verified only
              <span className="count">{verifiedCount}</span>
            </label>
          </div>

          {searches.length > 0 && (
            <div className="filter-group">
              <div className="filter-title">Saved searches</div>
              {[{ id: "all", name: "All searches" }, ...searches].map((s) => (
                <label key={s.id} className="check">
                  <input type="radio" name="search" checked={searchFilter === s.id} onChange={() => setSearchFilter(s.id)} />
                  {s.name}
                </label>
              ))}
            </div>
          )}
        </aside>

        {/* ── list */}
        <section>
          <div className="list-head">
            <div style={{ fontSize: 14, color: "var(--color-neutral-600)" }}>
              <strong style={{ color: "var(--color-text)" }}>{visible.length}</strong>{" "}
              {visible.length === 1 ? "job" : "jobs"}
              {filtersOn && ` of ${jobs.length}`}
            </div>
            <div className="seg" style={{ width: 230 }}>
              <button type="button" aria-pressed={sort === "newest"} onClick={() => setSort("newest")}>
                Newest
              </button>
              <button type="button" aria-pressed={sort === "budget"} onClick={() => setSort("budget")}>
                Highest budget
              </button>
            </div>
          </div>

          {visible.length === 0 ? (
            <div className="empty rise">
              <div className="empty-icon">{jobs.length ? <Search size={22} /> : <Inbox size={22} />}</div>
              <div style={{ fontFamily: "var(--font-heading)", fontWeight: 600, fontSize: 17 }}>
                {jobs.length ? "No jobs match these filters" : "No jobs yet"}
              </div>
              <p style={{ margin: 0, fontSize: 14, color: "var(--color-neutral-600)", maxWidth: "42ch" }}>
                {jobs.length
                  ? "Try removing a filter to see more."
                  : "The newest Web, Mobile & Software Dev jobs on Upwork land here every hour. They appear on their own."}
              </p>
              {jobs.length > 0 && (
                <button type="button" className="btn btn-secondary btn-sm" onClick={resetFilters} style={{ marginTop: 4 }}>
                  <RotateCcw size={14} /> Reset filters
                </button>
              )}
            </div>
          ) : (
            <div
              key={`${typeFilter}|${verifiedOnly}|${[...levels].join(",")}|${searchFilter}|${sort}`}
              style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}
            >
              {visible.map((j, i) => (
                <JobCard
                  key={j.upwork_id}
                  job={j}
                  now={now}
                  isLive={liveIds.has(j.upwork_id)}
                  searchNames={searchNames}
                  delay={240 + Math.min(i, 10) * 50}
                />
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function Stat({
  icon,
  tint,
  color,
  label,
  value,
  sub,
  delay,
}: {
  icon: React.ReactNode;
  tint: string;
  color: string;
  label: string;
  value: React.ReactNode;
  sub: string;
  delay: number;
}) {
  return (
    <div className="stat rise" style={{ animationDelay: `${delay}ms` }}>
      <div className="stat-label">
        <span className="stat-icon" style={{ background: tint, color }}>
          {icon}
        </span>
        {label}
      </div>
      <div className="stat-value">{value}</div>
      <div className="stat-sub">{sub}</div>
    </div>
  );
}

function JobCard({
  job,
  now,
  isLive,
  searchNames,
  delay,
}: {
  job: ScoutJobRow;
  now: number;
  isLive: boolean;
  searchNames: Map<string, string>;
  delay: number;
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const ageMin = (now - Date.parse(job.published_at)) / 60_000;
  const fresh = ageMin < 60;
  const budget = budgetParts(job);
  const description = job.description.trim();
  const proposals =
    job.total_applicants != null
      ? `${job.total_applicants} proposal${job.total_applicants === 1 ? "" : "s"}`
      : job.proposals_tier
        ? `${job.proposals_tier} proposals`
        : null;

  async function copy() {
    await navigator.clipboard.writeText(job.url);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <article className={`job${isLive ? " job--live" : ""}`} style={{ animationDelay: isLive ? undefined : `${delay}ms` }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <span className={`time-chip${fresh ? " time-chip--fresh" : ""}`}>
          <Clock size={13} /> Posted {ago(job.published_at, now)}
        </span>
        {isLive && (
          <span className="badge-new">
            <Sparkles size={11} /> New
          </span>
        )}
        <div style={{ display: "flex", gap: 6, marginLeft: "auto" }}>
          <button
            type="button"
            className="btn btn-ghost icon-btn"
            onClick={copy}
            aria-label="Copy job link"
            title={copied ? "Copied" : "Copy link"}
          >
            {copied ? <Check size={15} className="pop-in" /> : <Copy size={15} />}
          </button>
          <a href={job.url} target="_blank" rel="noopener noreferrer" className="btn btn-primary btn-sm btn-go">
            Open on Upwork <ExternalLink size={13} />
          </a>
        </div>
      </div>

      <a href={job.url} target="_blank" rel="noopener noreferrer" style={{ textDecoration: "none" }}>
        <h3 className="job-title">{job.title}</h3>
      </a>

      <div className="job-meta">
        {budget.amount && <span className="budget">{budget.amount}</span>}
        <span>{budget.kind}</span>
        {job.experience_level && <span>{LEVEL_LABEL[job.experience_level] ?? job.experience_level}</span>}
        {job.duration_label && <span>{job.duration_label}</span>}
        {proposals && (
          <span>
            <Users size={13} /> {proposals}
          </span>
        )}
      </div>

      {description && (
        <p
          className="card-body"
          onClick={() => setOpen((o) => !o)}
          title={open ? "Show less" : "Show more"}
          style={{
            margin: 0,
            cursor: "pointer",
            ...(open
              ? { whiteSpace: "pre-line" }
              : { display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }),
          }}
        >
          {description}
        </p>
      )}

      {(job.skills.length > 0 || job.search_ids.some((id) => searchNames.has(id))) && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {job.search_ids.map((id) =>
            searchNames.has(id) ? (
              <span key={id} className="tag tag-accent">
                {searchNames.get(id)}
              </span>
            ) : null
          )}
          {job.skills.slice(0, 8).map((s, i) => (
            <span key={s} className="chip chip-pop" style={{ animationDelay: `${delay + 150 + i * 40}ms` }}>
              {s}
            </span>
          ))}
          {job.skills.length > 8 && <span className="chip">+{job.skills.length - 8}</span>}
        </div>
      )}

      <div className="job-foot">
        {job.client_verified ? (
          <span className="ok">
            <ShieldCheck size={14} /> Payment verified
          </span>
        ) : (
          <span>Payment unverified</span>
        )}
        {job.client_feedback != null && Number(job.client_feedback) > 0 && (
          <span>
            <Star size={13} fill="var(--color-star)" color="var(--color-star)" />
            <strong style={{ color: "var(--color-text)" }}>{Number(job.client_feedback).toFixed(1)}</strong>
            {job.client_reviews ? <span>({job.client_reviews})</span> : null}
          </span>
        )}
        {Number(job.client_total_spent) > 0 ? (
          <span>
            <strong style={{ color: "var(--color-text)" }}>{compactMoney(job.client_total_spent)}</strong> spent
          </span>
        ) : (
          <span>No spend yet</span>
        )}
        {job.client_total_hires != null && <span>{job.client_total_hires} hires</span>}
        {job.client_country && (
          <span>
            <MapPin size={13} /> {job.client_country}
          </span>
        )}
      </div>
    </article>
  );
}

// Counts up from 0 (first render) or the previous value to the new one.
function CountUp({ value, suffix = "" }: { value: number; suffix?: string }) {
  const [shown, setShown] = useState(0);
  const from = useRef(0);

  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const start = performance.now();
    const begin = from.current;
    const duration = reduce ? 0 : 900;
    let raf = 0;
    const step = (t: number) => {
      const p = duration ? Math.min(1, (t - start) / duration) : 1;
      const eased = 1 - Math.pow(1 - p, 3);
      setShown(Math.round(begin + (value - begin) * eased));
      if (p < 1) raf = requestAnimationFrame(step);
      else from.current = value;
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);

  return (
    <span style={{ fontVariantNumeric: "tabular-nums" }}>
      {shown}
      {suffix}
    </span>
  );
}
