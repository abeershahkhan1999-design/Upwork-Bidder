"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Activity,
  Ban,
  Bell,
  BellOff,
  Briefcase,
  Building2,
  Check,
  Clock,
  Copy,
  DollarSign,
  CheckCheck,
  CircleHelp,
  ExternalLink,
  Flame,
  Inbox,
  Link2,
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
import { pasteJob, refreshJobs } from "@/app/actions/refresh";
import type { ScoutJobRow, ScoutRunRow } from "@/lib/database.types";
import {
  bandLabel,
  blockedCountrySet,
  highPayMin,
  inBand,
  isBlockedCountry,
  isHighPaying,
  keywordMatcher,
  shortMoney,
  slabBands,
  type FeedRules,
} from "@/lib/rules";
import {
  makeScorer,
  resolveScoring,
  PART_LABEL,
  PART_MAX,
  TIER_HINT,
  TIER_LABEL,
  type JobScore,
  type Part,
  type Tier,
} from "@/lib/scoring";

type FeedTab = Tier | "all" | "high" | "business" | "killed";

export interface ScoutSearchChip {
  id: string;
  name: string;
  active: boolean;
  kind: "search" | "pasted";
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

// Little synth tunes, no audio files needed.
function playNotes(freqs: number[], step = 0.14, length = 0.25, volume = 0.18, type: OscillatorType = "sine") {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    freqs.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.value = freq;
      osc.connect(gain);
      gain.connect(ctx.destination);
      const t = ctx.currentTime + i * step;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(volume, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + length);
      osc.start(t);
      osc.stop(t + length + 0.05);
    });
    setTimeout(() => ctx.close(), (freqs.length * step + length) * 1000 + 300);
  } catch {
    // Audio blocked until the user interacts with the page — fine.
  }
}

// New job: short two-tone chime.
function chime() {
  playNotes([880, 1320]);
}

// Refresh started: soft rising blip.
function startSound() {
  playNotes([523.25, 659.25], 0.09, 0.16, 0.12, "triangle");
}

// Refresh done: bright C-major arpeggio (C5 E5 G5 C6).
function doneSound() {
  playNotes([523.25, 659.25, 783.99, 1046.5], 0.11, 0.42, 0.2, "triangle");
}

// Refresh failed: two low notes going down.
function failSound() {
  playNotes([392, 293.66], 0.16, 0.3, 0.16, "triangle");
}

type RefreshState =
  | { phase: "running"; afterRunId: number; startedAt: number }
  | { phase: "done"; jobsNew: number; error: string | null }
  | { phase: "slow" }
  | { phase: "failed"; message: string };

const PAGE_SIZE = 100;
const REFRESH_POLL_MS = 5_000;
const REFRESH_SLOW_MS = 5 * 60_000;

function refreshStep(elapsedMs: number) {
  if (elapsedMs < 6_000) return "Starting Claude…";
  if (elapsedMs < 18_000) return "Searching Upwork for the newest jobs…";
  if (elapsedMs < 60_000) return "Saving new jobs to the portal…";
  return "Almost there, finishing up…";
}

function clock(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// ───────────────────────────── feed

export function ScoutFeed({
  initialJobs,
  initialRun,
  initialOpened,
  initialSeenBefore,
  searches,
  initialSearch,
  rules,
  serverNow,
}: {
  initialJobs: ScoutJobRow[];
  initialRun: ScoutRunRow | null;
  initialOpened: string[];
  initialSeenBefore: string | null;
  initialSearch: string;
  rules: FeedRules;
  searches: ScoutSearchChip[];
  serverNow: number;
}) {
  const router = useRouter();
  const [allJobs, setJobs] = useState(initialJobs);
  // Clients in the Rules page's blocked countries are hidden everywhere.
  const blocked = useMemo(() => blockedCountrySet(rules), [rules]);
  const jobs = useMemo(() => allJobs.filter((j) => !isBlockedCountry(j, blocked)), [allJobs, blocked]);
  const blockedRef = useRef(blocked);
  useEffect(() => {
    blockedRef.current = blocked;
  }, [blocked]);
  const [prevInitial, setPrevInitial] = useState(initialJobs);
  const [lastRun, setLastRun] = useState(initialRun);
  const [prevRun, setPrevRun] = useState(initialRun);
  const [liveIds, setLiveIds] = useState<Set<string>>(new Set());
  // Jobs this person has opened; the rest keep a tinted background.
  const [opened, setOpened] = useState<Set<string>>(() => new Set(initialOpened));
  const [prevOpened, setPrevOpened] = useState(initialOpened);
  const [seenBefore, setSeenBefore] = useState(initialSeenBefore);
  const [prevSeenBefore, setPrevSeenBefore] = useState(initialSeenBefore);
  const [unopenedOnly, setUnopenedOnly] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);
  const [shown, setShown] = useState(PAGE_SIZE);
  const [now, setNow] = useState(serverNow);
  const [live, setLive] = useState<"connecting" | "live" | "offline">("connecting");
  const [alerts, setAlerts] = useState(false);
  const alertsRef = useRef(false);
  // Jobs picked up by the background check (not realtime): toast + alert once per batch.
  const [arrival, setArrival] = useState<{ count: number; title: string; key: number } | null>(null);

  const [searchFilter, setSearchFilter] = useState<string>(initialSearch);
  // Tabs above the list: the three score labels (Must do, Maybe, Not sure),
  // every job, the big fixed-price ones, or business posts.
  const [tab, setTab] = useState<FeedTab>("must");
  const [band, setBand] = useState<number | null>(null);
  const [typeFilter, setTypeFilter] = useState<"all" | "hourly" | "fixed">("all");
  const [text, setText] = useState("");
  const [verifiedOnly, setVerifiedOnly] = useState(false);
  const [levels, setLevels] = useState<Set<string>>(new Set());
  const [sort, setSort] = useState<"score" | "newest" | "budget">("score");
  const [toast, setToast] = useState<{ count: number; key: number } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // "Refresh jobs": starts the Claude sync task; done when its run row lands
  // (seen over realtime, or by checking scout_runs every few seconds).
  const [refresh, setRefresh] = useState<RefreshState | null>(null);
  const [starting, startRefresh] = useTransition();
  const [elapsed, setElapsed] = useState(0);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const running = refresh?.phase === "running";

  function clearRefreshLater(ms: number) {
    if (refreshTimer.current) clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(() => setRefresh(null), ms);
  }

  // "Paste link": a job Upwork's search never returns (e.g. "U.S. only").
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteUrl, setPasteUrl] = useState("");
  const [pasteMsg, setPasteMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pasting, startPaste] = useTransition();
  const pastedSearch = searches.find((s) => s.kind === "pasted");

  function showPasted() {
    if (!pastedSearch) return;
    setTab("all");
    setBand(null);
    setSearchFilter(pastedSearch.id);
  }

  function onPaste(e: React.FormEvent) {
    e.preventDefault();
    setPasteMsg(null);
    const afterRunId = lastRun?.id ?? 0;
    startPaste(async () => {
      const res = await pasteJob(pasteUrl);
      if (!res.ok) {
        setPasteMsg({ ok: false, text: res.message });
        return;
      }
      setPasteUrl("");
      if (res.status === "exists") {
        setPasteMsg({ ok: true, text: "That job is already here. It’s now under Pasted links too." });
        router.refresh();
        return;
      }
      if (res.sync.ok) {
        startSound();
        setElapsed(0);
        setRefresh({ phase: "running", afterRunId, startedAt: Date.now() });
        setPasteMsg({ ok: true, text: "Added. Claude is opening it on Upwork now; it appears under Pasted links in a minute or two." });
      } else if (res.sync.reason === "cooldown") {
        setPasteMsg({
          ok: true,
          text: `Added to the queue. A sync just ran, so press Refresh jobs in ${
            (res.sync.waitSeconds ?? 0) < 60 ? `${res.sync.waitSeconds ?? 0}s` : `${Math.ceil((res.sync.waitSeconds ?? 0) / 60)} min`
          }, or it comes in with the next hourly sync.`,
        });
      } else {
        setPasteMsg({ ok: true, text: `Added to the queue; it comes in with the next hourly sync. (${res.sync.message})` });
      }
    });
  }

  function onRefresh() {
    if (refreshTimer.current) clearTimeout(refreshTimer.current);
    const afterRunId = lastRun?.id ?? 0;
    startRefresh(async () => {
      const res = await refreshJobs();
      if (res.ok) {
        startSound();
        setElapsed(0);
        setRefresh({ phase: "running", afterRunId, startedAt: Date.now() });
      } else {
        failSound();
        setRefresh({ phase: "failed", message: res.message });
        clearRefreshLater(10_000);
      }
    });
  }

  // The run has saved its jobs once a newer scout_runs row exists.
  if (refresh?.phase === "running" && lastRun && Number(lastRun.id) > refresh.afterRunId) {
    setRefresh({ phase: "done", jobsNew: lastRun.jobs_new, error: lastRun.error });
    setSort("newest");
  }

  // While running: tick the timer, check for the finished run, and give up waiting after 5 min.
  useEffect(() => {
    if (refresh?.phase !== "running") return;
    const { startedAt } = refresh;
    const supabase = createClient();
    const tick = setInterval(() => {
      const ms = Date.now() - startedAt;
      setElapsed(ms);
      if (ms > REFRESH_SLOW_MS) setRefresh({ phase: "slow" });
    }, 1000);
    const poll = setInterval(async () => {
      const { data } = await supabase
        .from("scout_runs")
        .select("*")
        .order("started_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      const run = data as ScoutRunRow | null;
      if (run?.id) setLastRun((prev) => (!prev || Number(run.id) >= Number(prev.id) ? run : prev));
    }, REFRESH_POLL_MS);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [refresh]);

  // Finished: play the done tune, pull the new jobs in, then fade the panel out.
  const phase = refresh?.phase;
  useEffect(() => {
    if (phase === "done") {
      doneSound();
      router.refresh();
      clearRefreshLater(12_000);
    } else if (phase === "slow") {
      clearRefreshLater(15_000);
    }
  }, [phase, router]);

  // A router.refresh() hands us a fresh server list — merge it in without
  // dropping jobs that arrived over realtime in the meantime.
  if (initialJobs !== prevInitial) {
    setPrevInitial(initialJobs);
    const byId = new Map(allJobs.map((j) => [j.upwork_id, j]));
    const fresh = initialJobs
      .filter((j) => !byId.has(j.upwork_id) && !isBlockedCountry(j, blocked))
      .map((j) => j.upwork_id);
    for (const j of initialJobs) byId.set(j.upwork_id, j);
    setJobs([...byId.values()]);
    if (fresh.length) {
      setLiveIds((prev) => new Set([...prev, ...fresh]));
      const title = initialJobs.find((j) => j.upwork_id === fresh[0])?.title ?? "";
      setArrival({ count: fresh.length, title, key: (arrival?.key ?? 0) + 1 });
      setToast({ count: (toast?.count ?? 0) + fresh.length, key: (toast?.key ?? 0) + 1 });
    }
  }
  if (initialOpened !== prevOpened) {
    setPrevOpened(initialOpened);
    setOpened((prev) => new Set([...prev, ...initialOpened]));
  }
  if (initialSeenBefore !== prevSeenBefore) {
    setPrevSeenBefore(initialSeenBefore);
    if (initialSeenBefore && (!seenBefore || initialSeenBefore > seenBefore)) setSeenBefore(initialSeenBefore);
  }
  if (initialRun !== prevRun) {
    setPrevRun(initialRun);
    if (initialRun && (!lastRun || Number(initialRun.id) >= Number(lastRun.id))) setLastRun(initialRun);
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
        if (!job.search_ids?.length || isBlockedCountry(job, blockedRef.current)) return;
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
        if (run?.id) setLastRun((prev) => (!prev || Number(run.id) >= Number(prev.id) ? run : prev));
      })
      .subscribe((status) => {
        if (status === "SUBSCRIBED") setLive("live");
        else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") setLive("offline");
      });
    return () => {
      supabase.removeChannel(channel);
    };
  }, []);

  // Newest first_seen_at we hold, so the background check can ask for
  // anything newer straight from the database.
  const newestSeenRef = useRef("");
  const jobIdsRef = useRef<Set<string>>(new Set());
  // The newest sync whose jobs this tab has pulled in (kept apart from
  // lastRun, which the Refresh panel also moves).
  const pulledRunIdRef = useRef<number>(Number(initialRun?.id ?? 0));
  // Newest details_at we hold: client details (hire rate, invites…) land a
  // minute or two after the job itself and move it between lists.
  const newestDetailsRef = useRef("");
  useEffect(() => {
    let max = "";
    let maxDetails = "";
    for (const j of allJobs) {
      if (j.first_seen_at > max) max = j.first_seen_at;
      if (j.details_at && j.details_at > maxDetails) maxDetails = j.details_at;
    }
    newestSeenRef.current = max;
    if (maxDetails > newestDetailsRef.current) newestDetailsRef.current = maxDetails;
    jobIdsRef.current = new Set(allJobs.map((j) => j.upwork_id));
  }, [allJobs]);

  // Background check, whether or not realtime delivers: every 20s, and the
  // moment the tab is looked at again (after sleep or hours in the
  // background), look for a newer sync and pull its jobs in directly. A tab
  // left open overnight never keeps showing yesterday's list.
  useEffect(() => {
    const supabase = createClient();
    let busy = false;
    async function pullNewJobs() {
      let q = supabase
        .from("scout_jobs")
        .select("*")
        .filter("search_ids", "neq", "{}")
        .order("first_seen_at", { ascending: false })
        .limit(500);
      if (newestSeenRef.current) q = q.gt("first_seen_at", newestSeenRef.current);
      const { data } = await q;
      const fresh = (data ?? []) as ScoutJobRow[];
      if (!fresh.length) return;
      const added = fresh.filter(
        (j) => !jobIdsRef.current.has(j.upwork_id) && !isBlockedCountry(j, blockedRef.current)
      );
      for (const j of added) jobIdsRef.current.add(j.upwork_id);
      setJobs((prev) => {
        const byId = new Map(prev.map((j) => [j.upwork_id, j]));
        for (const j of fresh) byId.set(j.upwork_id, j);
        return [...byId.values()];
      });
      if (added.length) {
        const ids = added.map((j) => j.upwork_id);
        const newest = [...added].sort((a, b) => b.published_at.localeCompare(a.published_at))[0];
        setLiveIds((prev) => new Set([...prev, ...ids]));
        setArrival((prev) => ({ count: added.length, title: newest?.title ?? "", key: (prev?.key ?? 0) + 1 }));
        setToast((prev) => ({ count: (prev?.count ?? 0) + added.length, key: (prev?.key ?? 0) + 1 }));
      }
    }
    async function pullDetails() {
      let q = supabase
        .from("scout_jobs")
        .select("*")
        .filter("search_ids", "neq", "{}")
        .not("details_at", "is", null)
        .order("details_at", { ascending: false })
        .limit(300);
      if (newestDetailsRef.current) q = q.gt("details_at", newestDetailsRef.current);
      const { data } = await q;
      const updated = (data ?? []) as ScoutJobRow[];
      if (!updated.length) return;
      for (const j of updated) if (j.details_at && j.details_at > newestDetailsRef.current) newestDetailsRef.current = j.details_at;
      const byId = new Map(updated.map((j) => [j.upwork_id, j]));
      // Only jobs this tab already holds; brand-new ones come through pullNewJobs.
      setJobs((prev) => prev.map((j) => byId.get(j.upwork_id) ?? j));
    }
    async function check() {
      if (busy || document.visibilityState !== "visible") return;
      busy = true;
      setNow(Date.now());
      try {
        await pullDetails();
        const { data } = await supabase
          .from("scout_runs")
          .select("*")
          .order("id", { ascending: false })
          .limit(1)
          .maybeSingle();
        const run = data as ScoutRunRow | null;
        const id = Number(run?.id ?? 0);
        if (run && id > pulledRunIdRef.current) {
          pulledRunIdRef.current = id;
          setLastRun((prev) => (!prev || id >= Number(prev.id) ? run : prev));
          await pullNewJobs();
        }
      } finally {
        busy = false;
      }
    }
    // Catch up straight away (covers a page restored from the browser cache).
    void check();
    const t = setInterval(check, 20_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") check();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    window.addEventListener("pageshow", onVisible);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      window.removeEventListener("pageshow", onVisible);
    };
  }, []);

  // A batch arrived through the background check: same toast and alert as realtime.
  useEffect(() => {
    if (!arrival) return;
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 6000);
    if (alertsRef.current) {
      chime();
      if ("Notification" in window && Notification.permission === "granted") {
        new Notification(arrival.count === 1 ? "New Upwork job" : `${arrival.count} new Upwork jobs`, {
          body: arrival.title,
          tag: `batch-${arrival.key}`,
        });
      }
    }
  }, [arrival]);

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

  const seenCutoff = seenBefore ? Date.parse(seenBefore) : -Infinity;
  const isUnopened = (j: ScoutJobRow) => !opened.has(j.upwork_id) && Date.parse(j.first_seen_at) > seenCutoff;
  const unopenedCount = jobs.filter(isUnopened).length;

  function markOpened(id: string) {
    if (opened.has(id)) return;
    setOpened((prev) => new Set(prev).add(id));
    void createClient()
      .from("scout_job_opens")
      .upsert({ upwork_id: id }, { onConflict: "user_id,upwork_id", ignoreDuplicates: true })
      .then(({ error }) => {
        if (error) console.warn("Could not save opened job", error.message);
      });
  }

  async function markAllOpened() {
    setMarkingAll(true);
    try {
      const { data, error } = await createClient().rpc("scout_mark_all_opened");
      if (!error && data) {
        setSeenBefore(String(data));
        setUnopenedOnly(false);
      }
    } finally {
      setMarkingAll(false);
    }
  }

  const searchNames = useMemo(() => new Map(searches.map((s) => [s.id, s.name])), [searches]);

  const bands = useMemo(() => slabBands(rules), [rules]);
  const mentionsBusiness = useMemo(() => keywordMatcher(rules.business_keywords), [rules]);

  // Scoring engine (Rules page → Scoring): label, score and reasons per job.
  // Re-scored as time passes, since freshness counts.
  const scoreJob = useMemo(() => makeScorer(resolveScoring(rules.scoring)), [rules]);
  const scores = useMemo(() => {
    const m = new Map<string, JobScore>();
    for (const j of jobs) m.set(j.upwork_id, scoreJob(j, now));
    return m;
  }, [jobs, scoreJob, now]);
  const tierOf = useMemo(() => (j: ScoutJobRow) => scores.get(j.upwork_id)?.tier ?? "unsure", [scores]);
  // Not development work (sales, VA, marketing, video, design-only...): only in Auto-killed.
  const isKilled = useMemo(() => (j: ScoutJobRow) => scores.get(j.upwork_id)?.killed ?? false, [scores]);

  const inTab = useMemo(() => {
    return (j: ScoutJobRow) => {
      if (tab === "killed") return isKilled(j);
      if (isKilled(j)) return false;
      if (tab === "must" || tab === "maybe" || tab === "unsure") return tierOf(j) === tab;
      return (
        tab === "all" ||
        (tab === "high" && isHighPaying(j, rules) && (band == null || inBand(j, bands[band] ?? [0, null]))) ||
        (tab === "business" && mentionsBusiness(j))
      );
    };
  }, [tab, band, bands, rules, mentionsBusiness, tierOf, isKilled]);
  const tabCounts = useMemo(() => {
    const c: Record<FeedTab, number> = { must: 0, maybe: 0, unsure: 0, all: 0, high: 0, business: 0, killed: 0 };
    for (const j of jobs) {
      if (isKilled(j)) {
        c.killed += 1;
        continue;
      }
      c[tierOf(j)] += 1;
      c.all += 1;
      if (isHighPaying(j, rules)) c.high += 1;
      if (mentionsBusiness(j)) c.business += 1;
    }
    return c;
  }, [jobs, rules, mentionsBusiness, tierOf, isKilled]);
  const searchCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const j of jobs) for (const id of j.search_ids) m.set(id, (m.get(id) ?? 0) + 1);
    return m;
  }, [jobs]);

  const visible = useMemo(() => {
    const q = text.trim().toLowerCase();
    return jobs
      .filter(inTab)
      .filter((j) => searchFilter === "all" || j.search_ids.includes(searchFilter))
      .filter((j) => typeFilter === "all" || j.job_type === typeFilter)
      .filter((j) => !verifiedOnly || j.client_verified)
      .filter((j) => levels.size === 0 || (j.experience_level != null && levels.has(j.experience_level)))
      .filter(
        (j) => !unopenedOnly || (!opened.has(j.upwork_id) && Date.parse(j.first_seen_at) > seenCutoff)
      )
      .filter((j) => !q || `${j.title}\n${j.description}\n${j.skills.join(" ")}`.toLowerCase().includes(q))
      .sort((a, b) =>
        sort === "budget"
          ? budgetScore(b) - budgetScore(a)
          : sort === "score"
            ? (scores.get(b.upwork_id)?.score ?? 0) - (scores.get(a.upwork_id)?.score ?? 0) ||
              b.published_at.localeCompare(a.published_at)
            : b.published_at.localeCompare(a.published_at)
      );
  }, [jobs, inTab, searchFilter, typeFilter, verifiedOnly, levels, text, sort, unopenedOnly, opened, seenCutoff, scores]);

  // Long lists render in pages; any filter change starts again from the top.
  const listKey = `${tab}|${band}|${typeFilter}|${verifiedOnly}|${[...levels].join(",")}|${searchFilter}|${sort}|${unopenedOnly}|${text}`;
  const [prevListKey, setPrevListKey] = useState(listKey);
  if (listKey !== prevListKey) {
    setPrevListKey(listKey);
    setShown(PAGE_SIZE);
  }

  const lastHour = jobs.filter((j) => now - Date.parse(j.published_at) < 3_600_000).length;
  const verifiedCount = jobs.filter((j) => j.client_verified).length;
  const levelCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const j of jobs) if (j.experience_level) m.set(j.experience_level, (m.get(j.experience_level) ?? 0) + 1);
    return m;
  }, [jobs]);
  const filtersOn = unopenedOnly || typeFilter !== "all" || verifiedOnly || levels.size > 0 || text.trim() !== "" || searchFilter !== "all";

  function resetFilters() {
    setTypeFilter("all");
    setUnopenedOnly(false);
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

  const liveLabel = live === "live" ? "Live" : live === "connecting" ? "Connecting…" : "Checking every 20s";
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
            The newest Upwork jobs from your saved searches. New jobs arrive every hour and appear here on their own.
          </p>
        </div>
        <div className="head-actions">
          <button
            type="button"
            className="btn btn-secondary btn-refresh"
            onClick={onRefresh}
            disabled={starting || running}
            aria-busy={starting || running}
          >
            <RefreshCw size={16} className={starting || running ? "spinning" : undefined} />
            {starting ? "Starting…" : running ? `Fetching… ${clock(elapsed)}` : "Refresh jobs"}
          </button>
          <button
            type="button"
            className={`btn ${pasteOpen ? "btn-primary" : "btn-secondary"}`}
            onClick={() => {
              setPasteOpen((o) => !o);
              setPasteMsg(null);
            }}
            aria-expanded={pasteOpen}
          >
            <Link2 size={16} /> Paste link
          </button>
          <button type="button" className={`btn ${alerts ? "btn-primary" : "btn-secondary"}`} onClick={toggleAlerts}>
            {alerts ? <Bell size={16} /> : <BellOff size={16} />}
            {alerts ? "Alerts on" : "Turn on alerts"}
          </button>
        </div>
      </div>

      {pasteOpen && (
        <form className="paste-bar rise" onSubmit={onPaste}>
          <div className="paste-bar-head">
            <Link2 size={16} />
            <div>
              <strong>Add a job by link</strong>
              <span>
                For jobs your searches can’t find, like Upwork’s “U.S. only” jobs. Claude opens it (read-only), adds the
                client details and scores it.
              </span>
            </div>
          </div>
          <div className="paste-bar-row">
            <input
              className="input"
              value={pasteUrl}
              onChange={(e) => setPasteUrl(e.target.value)}
              placeholder="https://www.upwork.com/jobs/~02…"
              maxLength={1000}
              autoFocus
              disabled={pasting}
            />
            <button type="submit" className="btn btn-primary" disabled={pasting || !pasteUrl.trim()}>
              {pasting ? "Adding…" : "Add job"}
            </button>
          </div>
          {pasteMsg && (
            <div className={`paste-msg${pasteMsg.ok ? "" : " paste-msg--error"}`}>
              {pasteMsg.ok && <Check size={14} />} {pasteMsg.text}
              {pasteMsg.ok && pastedSearch && (
                <button type="button" className="why-more" onClick={showPasted}>
                  Show pasted jobs
                </button>
              )}
            </div>
          )}
        </form>
      )}

      {refresh && <RefreshPanel state={refresh} elapsed={elapsed} onClose={() => setRefresh(null)} />}

      {/* ── stats */}
      <div className="stats">
        <Stat
          delay={60}
          icon={<Briefcase size={15} />}
          tint="var(--color-accent-200)"
          color="var(--color-accent)"
          label="Jobs in feed"
          value={<CountUp value={jobs.length} />}
          sub="last 7 days"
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
          icon={<Flame size={15} />}
          tint="#f4ebff"
          color="#7f56d9"
          label="Must do"
          value={<CountUp value={tabCounts.must} />}
          sub={`${tabCounts.maybe} maybe · ${tabCounts.unsure} not sure · ${tabCounts.killed} auto-killed`}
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
                  <span className="count">{s.id === "all" ? jobs.length : searchCounts.get(s.id) ?? 0}</span>
                </label>
              ))}
            </div>
          )}
        </aside>

        {/* ── list */}
        <section>
          <div className="feed-tabs rise" role="tablist" aria-label="Job lists" style={{ animationDelay: "160ms" }}>
            {(
              [
                ["must", TIER_LABEL.must, <Flame key="i" size={15} />],
                ["maybe", `${TIER_LABEL.maybe} · check first`, <ShieldCheck key="i" size={15} />],
                ["unsure", TIER_LABEL.unsure, <CircleHelp key="i" size={15} />],
                ["all", "All jobs", <Briefcase key="i" size={15} />],
                ["high", "Highest paying", <DollarSign key="i" size={15} />],
                ["business", "Business", <Building2 key="i" size={15} />],
                ["killed", "Auto-killed", <Ban key="i" size={15} />],
              ] as const
            ).map(([key, label, icon]) => (
              <button
                key={key}
                type="button"
                role="tab"
                className={`feed-tab feed-tab--${key}`}
                aria-selected={tab === key}
                onClick={() => {
                  setTab(key);
                  setBand(null);
                }}
              >
                {icon}
                {label}
                <span className="feed-tab-count">{tabCounts[key]}</span>
              </button>
            ))}
          </div>
          {tab === "high" && (
            <div className="tab-note">
              Fixed price {shortMoney(highPayMin(rules))}+ from your saved searches:
              <button type="button" className="band-chip" aria-pressed={band == null} onClick={() => setBand(null)}>
                All
              </button>
              {bands.map((b, i) => (
                <button key={b[0]} type="button" className="band-chip" aria-pressed={band === i} onClick={() => setBand(i)}>
                  {bandLabel(b)}
                </button>
              ))}
              <Link href="/rules" style={{ marginLeft: "auto", color: "var(--color-accent)", fontWeight: 600 }}>
                Edit slabs
              </Link>
            </div>
          )}
          {tab === "all" && (
            <div className="tab-note all-note">
              <span>{TAB_NOTE.all}</span>
              <span className="tier-mix">
                {(["must", "maybe", "unsure"] as const).map((t) => (
                  <button key={t} type="button" className={`tier-mix-chip tier-mix-chip--${t}`} onClick={() => setTab(t)}>
                    <b>{tabCounts[t]}</b> {TIER_LABEL[t]}
                  </button>
                ))}
              </span>
            </div>
          )}
          {(tab === "must" || tab === "maybe" || tab === "unsure" || tab === "killed") && (
            <div className="tab-note">
              {TAB_NOTE[tab]}
              <Link
                href={tab === "killed" ? "/rules#autokill" : "/rules#scoring"}
                style={{ marginLeft: "auto", color: "var(--color-accent)", fontWeight: 600 }}
              >
                {tab === "killed" ? "Auto-kill words" : "Scoring rules"}
              </Link>
            </div>
          )}
          {tab === "business" && (
            <div className="tab-note">
              Posts that mention {rules.business_keywords.map((k) => `“${k}”`).join(", ")}.
              <Link href="/rules" style={{ marginLeft: "auto", color: "var(--color-accent)", fontWeight: 600 }}>
                Edit rules
              </Link>
            </div>
          )}
          <div className="list-head">
            <div style={{ fontSize: 14, color: "var(--color-neutral-600)" }}>
              <strong style={{ color: "var(--color-text)" }}>{visible.length}</strong>{" "}
              {visible.length === 1 ? "job" : "jobs"}
              {filtersOn && ` of ${jobs.length}`}
              {unopenedCount > 0 && (
                <span className="unopened-count">
                  <span className="unread-dot" /> {unopenedCount} unopened
                </span>
              )}
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginLeft: "auto" }}>
              <button
                type="button"
                className={`btn btn-sm ${unopenedOnly ? "btn-primary" : "btn-secondary"}`}
                aria-pressed={unopenedOnly}
                onClick={() => setUnopenedOnly((v) => !v)}
              >
                Unopened only
              </button>
              {unopenedCount > 0 && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={markAllOpened}
                  disabled={markingAll}
                  title="Clear the highlight on every job in the feed"
                >
                  <CheckCheck size={14} /> {markingAll ? "Marking…" : "Mark all as opened"}
                </button>
              )}
            </div>
            <div className="seg" style={{ width: 300 }}>
              <button type="button" aria-pressed={sort === "score"} onClick={() => setSort("score")}>
                Best score
              </button>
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
                {jobs.length ? (filtersOn ? "No jobs match these filters" : EMPTY_TAB[tab]) : "No jobs yet"}
              </div>
              <p style={{ margin: 0, fontSize: 14, color: "var(--color-neutral-600)", maxWidth: "42ch" }}>
                {jobs.length
                  ? filtersOn
                    ? "Try removing a filter to see more."
                    : "Check the other tabs. Jobs move between lists as client details arrive."
                  : searches.some((s) => s.active)
                    ? "Jobs from your saved searches land here every hour, or press Refresh jobs to fetch them now."
                    : "Add a saved search on the Searching page. Claude then brings its newest jobs here every hour."}
              </p>
              {jobs.length > 0 && filtersOn && (
                <button type="button" className="btn btn-secondary btn-sm" onClick={resetFilters} style={{ marginTop: 4 }}>
                  <RotateCcw size={14} /> Reset filters
                </button>
              )}
            </div>
          ) : (
            <div
              key={listKey}
              style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}
            >
              {visible.slice(0, shown).map((j, i) => (
                <JobCard
                  key={j.upwork_id}
                  job={j}
                  score={scores.get(j.upwork_id)}
                  now={now}
                  isLive={liveIds.has(j.upwork_id)}
                  unopened={isUnopened(j)}
                  onOpen={() => markOpened(j.upwork_id)}
                  searchNames={searchNames}
                  delay={240 + Math.min(i, 10) * 50}
                />
              ))}
              {visible.length > shown && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ alignSelf: "center", marginTop: 4 }}
                  onClick={() => setShown((n) => n + PAGE_SIZE)}
                >
                  Show more ({visible.length - shown} left)
                </button>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

const TAB_NOTE: Record<Tier | "all" | "killed", string> = {
  must: "Score 70 or more: strong fit, healthy client, fair budget, still early. Bid on these first.",
  maybe: "Score 45 to 69: worth a bid, but read the reasons and check the job before spending Connects.",
  unsure: "Score under 45, or a deal-breaker (hired already, unverified client, agencies not allowed…). Listed so you can check the reasons.",
  all: "Every development job from your saved searches, best score first. Non-development work is in Auto-killed.",
  killed:
    "Not development work: sales, cold calling, appointment setting, virtual assistants, admin, customer service, marketing, video, design-only, writing. Kept out of every other list. Wrong call? Edit the words under Auto-kill on the Rules page.",
};

const EMPTY_TAB: Record<FeedTab, string> = {
  must: "No must-do jobs right now",
  maybe: "No maybe jobs right now",
  unsure: "Nothing scored low",
  all: "No jobs here",
  high: "No high-paying jobs right now",
  business: "No business jobs right now",
  killed: "Nothing auto-killed",
};

const PARTS: Part[] = ["fit", "budget", "client", "timing"];

// Score ring + label: the first thing to read on a card.
function ScoreBadge({ score, onClick }: { score: JobScore; onClick: () => void }) {
  if (score.killed)
    return (
      <button type="button" className="tier tier--killed" onClick={onClick} title={score.killReason ?? undefined}>
        <span className="score-ring score-ring--killed">
          <Ban size={16} />
        </span>
        <span className="tier-text">
          <strong>Auto-killed</strong>
          <small>Not development work</small>
        </span>
      </button>
    );
  return (
    <button
      type="button"
      className={`tier tier--${score.tier}`}
      onClick={onClick}
      title="How was this scored? Click to see every reason"
    >
      <span className="score-ring" style={{ ["--p" as string]: `${score.score}` }}>
        <span>{score.score}</span>
      </span>
      <span className="tier-text">
        <strong>{TIER_LABEL[score.tier]}</strong>
        <small>{score.blocked ? "Deal-breaker" : TIER_HINT[score.tier]}</small>
      </span>
    </button>
  );
}

// Where the points came from: four small meters and any penalty.
function ScoreParts({ score }: { score: JobScore }) {
  return (
    <div className="score-parts" aria-label="Score breakdown">
      {PARTS.map((p) => {
        const v = Math.max(0, score.parts[p]);
        return (
          <div key={p} className="score-part" title={`${PART_LABEL[p]}: ${v} of ${PART_MAX[p]}`}>
            <span className="score-part-label">
              {PART_LABEL[p]}
              <b>
                {v}/{PART_MAX[p]}
              </b>
            </span>
            <span className="score-part-bar">
              <i style={{ width: `${Math.min(100, (v / PART_MAX[p]) * 100)}%` }} />
            </span>
          </div>
        );
      })}
      {score.penalty > 0 && <span className="score-penalty">−{score.penalty} penalty</span>}
    </div>
  );
}

// The reasons behind a job's score: deal-breakers and concerns first, then
// the strongest positives. A few chips until clicked.
function WhyRow({ score, expanded, onToggle }: { score: JobScore; expanded: boolean; onToggle: () => void }) {
  if (!score.reasons.length && !score.killReason) return null;
  const shown = expanded ? score.reasons : score.killed ? [] : score.reasons.slice(0, 4);
  const hidden = score.reasons.length - shown.length;
  return (
    <div className="why-row">
      {score.killReason && (
        <span className="why why--killed">
          <b>Auto-killed</b>
          {score.killReason}
        </span>
      )}
      {shown.map((r, i) => (
        <span key={i} className={`why why--${r.kind}`}>
          {r.kind === "block" && <b>Deal-breaker</b>}
          {r.points ? <strong>{r.points > 0 ? `+${r.points}` : r.points}</strong> : null}
          {r.text}
        </span>
      ))}
      {(hidden > 0 || expanded) && (
        <button type="button" className="why-more" onClick={onToggle}>
          {hidden > 0 ? `+${hidden} more` : "Show less"}
        </button>
      )}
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
  score,
  now,
  isLive,
  unopened,
  onOpen,
  searchNames,
  delay,
}: {
  job: ScoutJobRow;
  score: JobScore | undefined;
  now: number;
  isLive: boolean;
  unopened: boolean;
  onOpen: () => void;
  searchNames: Map<string, string>;
  delay: number;
}) {
  const [open, setOpen] = useState(false);
  const [why, setWhy] = useState(false);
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
    onOpen();
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <article
      className={`job${isLive ? " job--live" : ""}${unopened ? " job--unopened" : ""}${score ? ` job--${score.killed ? "killed" : score.tier}` : ""}`}
      style={{ animationDelay: isLive ? undefined : `${delay}ms` }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        {unopened && <span className="unread-dot" title="You haven’t opened this job yet" />}
        {score && <ScoreBadge score={score} onClick={() => setWhy((w) => !w)} />}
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
          <a
            href={job.url}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-primary btn-sm btn-go"
            onClick={onOpen}
            onAuxClick={onOpen}
          >
            Open on Upwork <ExternalLink size={13} />
          </a>
        </div>
      </div>

      <a
        href={job.url}
        target="_blank"
        rel="noopener noreferrer"
        style={{ textDecoration: "none" }}
        onClick={onOpen}
        onAuxClick={onOpen}
      >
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

      {score && <ScoreParts score={score} />}
      {score && <WhyRow score={score} expanded={why} onToggle={() => setWhy((w) => !w)} />}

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
        {job.client_hire_rate != null && <span>{Math.round(Number(job.client_hire_rate))}% hire rate</span>}
        {job.invites_sent != null && (
          <span>
            {job.invites_sent} invite{job.invites_sent === 1 ? "" : "s"}
          </span>
        )}
        {Number(job.interviewing ?? 0) > 0 && <span>{job.interviewing} interviewing</span>}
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

// ───────────────────────────── refresh progress / result panel

function RefreshPanel({ state, elapsed, onClose }: { state: RefreshState; elapsed: number; onClose: () => void }) {
  if (state.phase === "running") {
    // Eases toward 95% over ~2 minutes; jumps to 100% when the run lands.
    const pct = Math.min(95, Math.round(100 * (1 - Math.exp(-elapsed / 25_000))));
    return (
      <div className="card refresh-panel refresh-panel--running rise" role="status" aria-live="polite">
        <div className="refresh-row">
          <span className="refresh-orb" aria-hidden>
            <RefreshCw size={16} className="spinning" />
          </span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="refresh-title">{refreshStep(elapsed)}</div>
            <div className="refresh-sub">Usually takes under a minute. You can keep browsing.</div>
          </div>
          <span className="refresh-clock">{clock(elapsed)}</span>
        </div>
        <div className="refresh-bar" aria-hidden>
          <span style={{ width: `${pct}%` }} />
        </div>
      </div>
    );
  }
  if (state.phase === "done") {
    const ok = !state.error;
    return (
      <div className={`card refresh-panel rise ${ok ? "refresh-panel--done" : "warn-note"}`} role="status" aria-live="polite">
        <div className="refresh-row">
          <span className="refresh-orb refresh-orb--done" aria-hidden>
            <Check size={18} strokeWidth={3} />
          </span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="refresh-title">
              {ok
                ? state.jobsNew > 0
                  ? `Done! ${state.jobsNew} new job${state.jobsNew === 1 ? "" : "s"} added`
                  : "Done! You’re up to date"
                : "Refresh finished with a problem"}
            </div>
            <div className="refresh-sub">
              {ok
                ? state.jobsNew > 0
                  ? "They’re at the top of the list, marked New."
                  : "No new jobs were posted since the last sync."
                : state.error}
            </div>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
            Close
          </button>
        </div>
        {ok && (
          <div className="refresh-bar refresh-bar--full" aria-hidden>
            <span style={{ width: "100%" }} />
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="card refresh-panel warn-note rise" role="status" aria-live="polite">
      <div className="refresh-row">
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="refresh-title">
            {state.phase === "slow" ? "Claude is taking longer than usual" : "Couldn’t refresh"}
          </div>
          <div className="refresh-sub">
            {state.phase === "slow"
              ? "New jobs will still appear here on their own when it finishes."
              : state.message}
          </div>
        </div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}
