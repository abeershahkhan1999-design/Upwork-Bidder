"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Pause, Pencil, Play, Plus, Search, Trash2 } from "lucide-react";
import type { ScoutSearchRow } from "@/lib/database.types";
import { CLIENT_LOCATIONS } from "@/lib/client-locations";
import { SEARCH_CATEGORIES } from "@/lib/search-categories";
import {
  deleteScoutSearch,
  saveScoutSearch,
  setScoutSearchActive,
  type ScoutSearchInput,
} from "@/app/actions/scout";

const LEVEL: Record<string, string> = { ENTRY_LEVEL: "entry level", INTERMEDIATE: "intermediate", EXPERT: "expert" };

function summary(s: ScoutSearchRow) {
  const parts: string[] = [];
  if (s.query) parts.push(`keywords: ${s.query}`);
  if (s.skills) parts.push(`skills: ${s.skills}`);
  if (s.job_type !== "any") parts.push(s.job_type === "fixed" ? "fixed price" : "hourly");
  if (s.experience_level !== "any") parts.push(LEVEL[s.experience_level] ?? s.experience_level);
  if (s.min_fixed_budget) parts.push(`fixed ≥ $${s.min_fixed_budget.toLocaleString()}`);
  if (s.min_hourly_rate) parts.push(`≥ $${s.min_hourly_rate}/hr`);
  if (s.max_proposals != null) parts.push(`under ${s.max_proposals} proposals`);
  if (s.verified_payment_only) parts.push("verified payment");
  if (s.category) parts.push(`in ${s.category}`);
  if (s.client_location) parts.push(`clients in ${s.client_location}`);
  if (s.exclude_terms) parts.push(`not: ${s.exclude_terms}`);
  return parts.join(" · ");
}

function since(iso: string | null, now: number) {
  if (!iso) return "not run yet";
  const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (m < 60) return `synced ${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `synced ${h} h ago` : `synced ${Math.round(h / 24)} days ago`;
}

export function SearchesManager({
  searches,
  jobCounts,
  canEdit,
  maxActive,
  serverNow,
}: {
  searches: ScoutSearchRow[];
  jobCounts: Record<string, number>;
  canEdit: boolean;
  maxActive: number;
  serverNow: number;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const [editing, setEditing] = useState<ScoutSearchRow | "new" | null>(null);
  const active = searches.filter((s) => s.active).length;

  function act(fn: () => Promise<unknown>) {
    setMessage(null);
    startTransition(async () => {
      try {
        await fn();
        router.refresh();
      } catch (e) {
        setMessage(e instanceof Error ? e.message : "Something went wrong.");
      }
    });
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)" }}>
      <div className="page-head rise" style={{ marginBottom: 0 }}>
        <div>
          <h1 style={{ fontSize: 30, lineHeight: 1.15 }}>
            <span className="gradient-text">Searching</span>
          </h1>
          <p style={{ margin: "8px 0 0", color: "var(--color-neutral-600)", maxWidth: "70ch" }}>
            Your saved Upwork searches. On every sync Claude runs each active search, newest jobs first, and
            puts what it finds on the Jobs page. {active} of {maxActive} active.
          </p>
        </div>
        {canEdit && (
          <button type="button" className="btn btn-primary" onClick={() => setEditing("new")} disabled={pending}>
            <Plus size={15} /> New search
          </button>
        )}
      </div>

      {message && (
        <div className="card warn-note rise" style={{ padding: "var(--space-3) var(--space-5)", fontSize: 14 }}>
          {message}
        </div>
      )}

      <div className="panel rise" style={{ animationDelay: "80ms" }}>
        {searches.length === 0 ? (
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10, padding: "var(--space-6) 0", textAlign: "center" }}>
            <div className="empty-icon">
              <Search size={22} />
            </div>
            <div style={{ fontFamily: "var(--font-heading)", fontWeight: 600, fontSize: 17 }}>No saved searches yet</div>
            <p style={{ margin: 0, fontSize: 14, color: "var(--color-neutral-600)", maxWidth: "52ch" }}>
              Add one search per kind of work you bid on, for example keywords <strong>“next.js” OR react</strong>.
              Until you add one, syncs bring in no jobs.
            </p>
            {canEdit && (
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setEditing("new")}>
                <Plus size={14} /> Add your first search
              </button>
            )}
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {searches.map((s) => (
              <div key={s.id} className={`search-row${s.active ? "" : " search-row--paused"}`}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600, fontSize: 15 }}>
                    {s.name}
                    {!s.active && <span className="tag tag-neutral">Paused</span>}
                  </div>
                  <div
                    style={{ fontSize: 13, color: "var(--color-neutral-600)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                    title={summary(s)}
                  >
                    {summary(s)}
                  </div>
                  <div style={{ fontSize: 12, color: "var(--color-neutral-500)", marginTop: 2 }}>
                    <Link href={`/scout?search=${s.id}`} style={{ color: "var(--color-accent)", fontWeight: 600 }}>
                      {jobCounts[s.id] ?? 0} jobs this week
                    </Link>{" "}
                    · {s.active ? since(s.synced_at, serverNow) : "paused"}
                  </div>
                </div>
                {canEdit && (
                  <>
                    <button
                      type="button"
                      className="btn btn-ghost icon-btn"
                      aria-label={s.active ? "Pause search" : "Resume search"}
                      title={s.active ? "Pause" : "Resume"}
                      disabled={pending}
                      onClick={() => act(() => setScoutSearchActive(s.id, !s.active))}
                    >
                      {s.active ? <Pause size={15} /> : <Play size={15} />}
                    </button>
                    <button type="button" className="btn btn-ghost icon-btn" aria-label="Edit search" title="Edit" onClick={() => setEditing(s)}>
                      <Pencil size={15} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost icon-btn"
                      aria-label="Delete search"
                      title="Delete"
                      disabled={pending}
                      onClick={() => {
                        if (confirm(`Delete the search “${s.name}”? Jobs it already found stay until they expire.`)) {
                          act(() => deleteScoutSearch(s.id));
                        }
                      }}
                    >
                      <Trash2 size={15} />
                    </button>
                  </>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="panel rise" style={{ animationDelay: "140ms" }}>
        <div className="panel-title">Tips for good searches</div>
        <ul style={{ margin: 0, paddingLeft: 18, fontSize: 14, lineHeight: 1.7, color: "var(--color-neutral-700)" }}>
          <li>Keywords search the whole job post. Use quotes for phrases and OR for alternatives: <code>&quot;next.js&quot; OR react</code>.</li>
          <li>Skills must <em>all</em> match, so one or two skills work best. Leave skills empty for a wider search.</li>
          <li>“Exclude” words drop a job from this search if its title or description contains them.</li>
          <li>A new or edited search reads back the last 24 hours on the next sync. Press <strong>Refresh jobs</strong> on the Jobs page to run it now.</li>
        </ul>
      </div>

      {editing && (
        <SearchDialog
          search={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            router.refresh();
          }}
        />
      )}
    </div>
  );
}

function SearchDialog({
  search,
  onClose,
  onSaved,
}: {
  search: ScoutSearchRow | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    name: search?.name ?? "",
    query: search?.query ?? "",
    skills: search?.skills ?? "",
    exclude_terms: search?.exclude_terms ?? "",
    job_type: search?.job_type ?? "any",
    experience_level: search?.experience_level ?? "any",
    min_fixed_budget: search?.min_fixed_budget?.toString() ?? "",
    min_hourly_rate: search?.min_hourly_rate?.toString() ?? "",
    max_proposals: search?.max_proposals?.toString() ?? "",
    verified_payment_only: search?.verified_payment_only ?? false,
    client_location: search?.client_location ?? "",
    category: search?.category ?? "",
    active: search?.active ?? true,
  });

  function set<K extends keyof typeof form>(k: K, v: (typeof form)[K]) {
    setForm((f) => ({ ...f, [k]: v }));
  }

  const toNum = (s: string) => (s.trim() === "" ? null : Number(s));

  function save() {
    setError(null);
    const input: ScoutSearchInput = {
      id: search?.id,
      name: form.name,
      query: form.query,
      skills: form.skills,
      exclude_terms: form.exclude_terms,
      job_type: form.job_type,
      experience_level: form.experience_level,
      min_fixed_budget: toNum(form.min_fixed_budget),
      min_hourly_rate: toNum(form.min_hourly_rate),
      max_proposals: toNum(form.max_proposals),
      verified_payment_only: form.verified_payment_only,
      client_location: form.client_location,
      category: form.category,
      active: form.active,
    };
    startTransition(async () => {
      try {
        await saveScoutSearch(input);
        onSaved();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Couldn't save the search.");
      }
    });
  }

  const grid = { display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--space-3)" } as const;

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        style={{ width: "min(640px, 100%)", maxHeight: "90vh", overflow: "auto", padding: "var(--space-6)", display: "flex", flexDirection: "column", gap: "var(--space-4)" }}
      >
        <div className="card-title">{search ? "Edit saved search" : "New saved search"}</div>

        <div>
          <label className="field-label">Name</label>
          <input className="input" value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="Next.js / React" maxLength={80} />
        </div>
        <div>
          <label className="field-label">Keywords (quotes for phrases, OR for alternatives)</label>
          <textarea
            className="input"
            rows={3}
            value={form.query}
            onChange={(e) => set("query", e.target.value)}
            placeholder='"next.js" OR react'
            maxLength={1000}
            style={{ resize: "vertical", minHeight: 70, fontFamily: "inherit", lineHeight: 1.45 }}
          />
          <div style={{ fontSize: 12, color: form.query.length > 900 ? "var(--color-warn)" : "var(--color-neutral-500)", marginTop: 4 }}>
            {form.query.length}/1000 · Upwork matches by meaning, so a few strong words work better than a long OR list.
          </div>
        </div>
        <div style={grid}>
          <div>
            <label className="field-label">Skills (comma-separated, all must match)</label>
            <input className="input" value={form.skills} onChange={(e) => set("skills", e.target.value)} placeholder="React, Next.js" />
          </div>
          <div>
            <label className="field-label">Exclude if title/description contains</label>
            <input className="input" value={form.exclude_terms} onChange={(e) => set("exclude_terms", e.target.value)} placeholder="wordpress, tutor" />
          </div>
        </div>
        <div style={grid}>
          <div>
            <label className="field-label">Job type</label>
            <select className="select" value={form.job_type} onChange={(e) => set("job_type", e.target.value as typeof form.job_type)}>
              <option value="any">Hourly + fixed</option>
              <option value="hourly">Hourly</option>
              <option value="fixed">Fixed price</option>
            </select>
          </div>
          <div>
            <label className="field-label">Experience level</label>
            <select
              className="select"
              value={form.experience_level}
              onChange={(e) => set("experience_level", e.target.value as typeof form.experience_level)}
            >
              <option value="any">Any</option>
              <option value="ENTRY_LEVEL">Entry level</option>
              <option value="INTERMEDIATE">Intermediate</option>
              <option value="EXPERT">Expert</option>
            </select>
          </div>
        </div>
        <div style={{ ...grid, gridTemplateColumns: "1fr 1fr 1fr" }}>
          <div>
            <label className="field-label">Min fixed budget ($)</label>
            <input className="input" inputMode="numeric" value={form.min_fixed_budget} onChange={(e) => set("min_fixed_budget", e.target.value)} placeholder="500" />
          </div>
          <div>
            <label className="field-label">Min hourly rate ($/hr)</label>
            <input className="input" inputMode="numeric" value={form.min_hourly_rate} onChange={(e) => set("min_hourly_rate", e.target.value)} placeholder="25" />
          </div>
          <div>
            <label className="field-label">Max proposals so far</label>
            <input className="input" inputMode="numeric" value={form.max_proposals} onChange={(e) => set("max_proposals", e.target.value)} placeholder="20" />
          </div>
        </div>
        <div>
          <label className="field-label">Upwork category</label>
          <select className="select" value={form.category} onChange={(e) => set("category", e.target.value)}>
            <option value="">All categories</option>
            {SEARCH_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <div style={{ fontSize: 12, color: "var(--color-neutral-500)", marginTop: 4 }}>
            “Web, Mobile &amp; Software Dev” keeps the results to development jobs; broad keywords alone also bring back
            sales and admin posts.
          </div>
        </div>
        <div>
          <label className="field-label">Client location</label>
          <select className="select" value={form.client_location} onChange={(e) => set("client_location", e.target.value)}>
            <option value="">Anywhere</option>
            {CLIENT_LOCATIONS.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </select>
        </div>
        <div style={{ display: "flex", gap: "var(--space-5)", fontSize: 14, flexWrap: "wrap" }}>
          <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input type="checkbox" checked={form.verified_payment_only} onChange={(e) => set("verified_payment_only", e.target.checked)} />
            Verified payment only
          </label>
          <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input type="checkbox" checked={form.active} onChange={(e) => set("active", e.target.checked)} />
            Active
          </label>
        </div>

        {error && <div style={{ color: "var(--color-warn)", fontSize: 13 }}>{error}</div>}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={pending}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={save} disabled={pending}>
            {pending ? "Saving…" : "Save search"}
          </button>
        </div>
      </div>
    </div>
  );
}
