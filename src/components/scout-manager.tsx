"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Pause, Pencil, Play, Plus, RefreshCw, Trash2 } from "lucide-react";
import type { ScoutSearchRow } from "@/lib/database.types";
import {
  deleteScoutSearch,
  disconnectUpwork,
  runScoutNow,
  saveScoutSearch,
  setScoutSearchActive,
  type ScoutSearchInput,
} from "@/app/actions/scout";

export interface UpworkStatus {
  configured: boolean; // UPWORK_* env vars present
  serviceKey: boolean; // SUPABASE_SERVICE_ROLE_KEY present
  connectedAt: string | null;
}

function summary(s: ScoutSearchRow) {
  const parts: string[] = [];
  if (s.query) parts.push(`keywords: ${s.query}`);
  if (s.skills) parts.push(`skills: ${s.skills}`);
  if (s.job_type !== "any") parts.push(s.job_type);
  if (s.experience_level !== "any") parts.push(s.experience_level.replace("_", " ").toLowerCase());
  if (s.min_fixed_budget) parts.push(`fixed ≥ $${s.min_fixed_budget}`);
  if (s.min_hourly_rate) parts.push(`hourly ≥ $${s.min_hourly_rate}/hr`);
  if (s.max_proposals != null) parts.push(`≤ ${s.max_proposals} proposals`);
  if (s.verified_payment_only) parts.push("verified payment");
  if (s.exclude_terms) parts.push(`excluding: ${s.exclude_terms}`);
  return parts.join(" · ");
}

export function ScoutManager({ searches, status }: { searches: ScoutSearchRow[]; status: UpworkStatus }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const [editing, setEditing] = useState<ScoutSearchRow | "new" | null>(null);

  function act(fn: () => Promise<unknown>, done?: (r: unknown) => string | null) {
    setMessage(null);
    startTransition(async () => {
      try {
        const r = await fn();
        setMessage(done ? done(r) : null);
        router.refresh();
      } catch (e) {
        setMessage(e instanceof Error ? e.message : "Something went wrong.");
      }
    });
  }

  const ready = status.configured && status.serviceKey && status.connectedAt;

  return (
    <div className="card elev-sm" style={{ padding: "var(--space-5)", gap: "var(--space-4)" }}>
      <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", flexWrap: "wrap" }}>
        <div>
          <div className="card-kicker">Qualix Scout settings · admins &amp; leads</div>
          <div style={{ fontSize: 14, marginTop: 4 }}>
            {!status.serviceKey ? (
              <span style={{ color: "var(--color-warn)" }}>Set SUPABASE_SERVICE_ROLE_KEY on the server to enable Qualix Scout.</span>
            ) : !status.configured ? (
              <span style={{ color: "var(--color-warn)" }}>Set UPWORK_CLIENT_ID, UPWORK_CLIENT_SECRET and UPWORK_REDIRECT_URI to connect Upwork.</span>
            ) : status.connectedAt ? (
              <span>
                Upwork connected <span className="text-muted">since {new Date(status.connectedAt).toLocaleDateString()}</span>
              </span>
            ) : (
              <span style={{ color: "var(--color-warn)" }}>Upwork isn’t connected yet.</span>
            )}
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, marginLeft: "auto", flexWrap: "wrap" }}>
          {status.configured && status.serviceKey && (
            status.connectedAt ? (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={pending}
                onClick={() => {
                  if (confirm("Disconnect Upwork? Qualix Scout stops until someone reconnects.")) act(disconnectUpwork);
                }}
              >
                Disconnect
              </button>
            ) : (
              // Plain link: the route redirects to Upwork's consent screen.
              <a href="/api/upwork/connect" className="btn btn-primary btn-sm">
                Connect Upwork
              </a>
            )
          )}
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={pending || !ready}
            onClick={() =>
              act(runScoutNow, (r) => {
                const res = r as { jobsNew: number; jobsFetched: number; errors: string[] };
                return res.errors.length
                  ? `Checked with errors: ${res.errors.join(" | ")}`
                  : `Checked — ${res.jobsFetched} matching jobs, ${res.jobsNew} new.`;
              })
            }
          >
            <RefreshCw size={14} className={pending ? "animate-spin" : ""} /> Check now
          </button>
          <button type="button" className="btn btn-primary btn-sm" disabled={pending} onClick={() => setEditing("new")}>
            <Plus size={14} /> New search
          </button>
        </div>
      </div>

      {message && <div style={{ fontSize: 13, color: "var(--color-neutral-700)" }}>{message}</div>}

      {searches.length === 0 ? (
        <div className="text-muted" style={{ fontSize: 14 }}>
          No saved searches yet. Add one per niche you bid on, for example “Next.js developer” with skills
          “react, next.js” and verified payment only.
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {searches.map((s) => (
            <div
              key={s.id}
              style={{
                display: "flex",
                alignItems: "center",
                gap: "var(--space-3)",
                padding: "8px 12px",
                borderRadius: 12,
                background: "var(--color-neutral-100)",
                opacity: s.active ? 1 : 0.55,
              }}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: 14 }}>
                  {s.name} {!s.active && <span className="tag tag-neutral">Paused</span>}
                </div>
                <div className="text-muted" style={{ fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {summary(s)}
                </div>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                style={{ padding: 8 }}
                aria-label={s.active ? "Pause search" : "Resume search"}
                disabled={pending}
                onClick={() => act(() => setScoutSearchActive(s.id, !s.active))}
              >
                {s.active ? <Pause size={15} /> : <Play size={15} />}
              </button>
              <button type="button" className="btn btn-ghost btn-sm" style={{ padding: 8 }} aria-label="Edit search" onClick={() => setEditing(s)}>
                <Pencil size={15} />
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                style={{ padding: 8 }}
                aria-label="Delete search"
                disabled={pending}
                onClick={() => {
                  if (confirm(`Delete the search “${s.name}”?`)) act(() => deleteScoutSearch(s.id));
                }}
              >
                <Trash2 size={15} />
              </button>
            </div>
          ))}
        </div>
      )}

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
    verified_payment_only: search?.verified_payment_only ?? true,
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
        <div className="card-title">{search ? "Edit search" : "New saved search"}</div>

        <div>
          <label className="field-label">Name</label>
          <input className="input" value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="Next.js / React" />
        </div>
        <div>
          <label className="field-label">Keywords (Upwork search syntax — OR, quotes and -minus work)</label>
          <input className="input" value={form.query} onChange={(e) => set("query", e.target.value)} placeholder='"next.js" OR react -wordpress' />
        </div>
        <div style={grid}>
          <div>
            <label className="field-label">Skills (comma-separated, any match)</label>
            <input className="input" value={form.skills} onChange={(e) => set("skills", e.target.value)} placeholder="react, next.js" />
          </div>
          <div>
            <label className="field-label">Exclude if title/description contains</label>
            <input className="input" value={form.exclude_terms} onChange={(e) => set("exclude_terms", e.target.value)} placeholder="wordpress, shopify" />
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
            <select className="select" value={form.experience_level} onChange={(e) => set("experience_level", e.target.value as typeof form.experience_level)}>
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
            <input className="input" inputMode="numeric" value={form.max_proposals} onChange={(e) => set("max_proposals", e.target.value)} placeholder="15" />
          </div>
        </div>
        <div style={{ display: "flex", gap: "var(--space-5)", fontSize: 14 }}>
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
