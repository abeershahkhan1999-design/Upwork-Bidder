"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Ban, Check, Eye, Flame, RotateCcw, Send } from "lucide-react";
import { saveScoring } from "@/app/actions/rules";
import { PillInput } from "@/components/rules-editor";
import {
  DEFAULT_SCORING,
  type ScoringListKey,
  type ScoringNumberKey,
  type ScoringRules,
} from "@/lib/scoring";

const LISTS: { title: string; body: React.ReactNode; icon: React.ReactNode; cls: string }[] = [
  {
    title: "Must do (STRONG POST)",
    icon: <Flame size={14} />,
    cls: "verdict--strong",
    body: "Every required check passed, the score reaches the Must do level, and the job matches work we can prove: healthcare, automation, voice, two or more of our stack, a project we have built before, or a client asking for US-based talent. Bid on these first.",
  },
  {
    title: "Post",
    icon: <Send size={14} />,
    cls: "verdict--post",
    body: "Every required check passed and the score reaches the Post level. Post to Slack for a proposal.",
  },
  {
    title: "Watch",
    icon: <Eye size={14} />,
    cls: "verdict--watch",
    body: "No hard kill, but a concern is still open: hire rate not shown, no or weak reviews, the client is already inviting, an offer was made, or too few positive signals. After the watch window the job moves to Killed.",
  },
  {
    title: "Killed",
    icon: <Ban size={14} />,
    cls: "verdict--kill",
    body: "Any one hard rule fails. Killed jobs are hidden from every other tab and kept in the Killed tab so you can check why.",
  },
];

const POINTS: [string, string][] = [
  ["+20", "Healthcare, automation or voice work (each), or work we have built before"],
  ["+15", "Two or more of our stack (one = +8)"],
  ["+15", "High-value budget: fixed $3k+ or $40+/hr (realistic $1k+ or $25+/hr = +8)"],
  ["+10", "Client wants US-based talent: our profile is in the US"],
  ["+10", "Long-term or ongoing work"],
  ["+10", "Strong hiring history: 5+ hires or $10k+ spent"],
  ["+10", "Fresh post (under 2 hours) with low competition (under 6 hours = +4)"],
  ["+6", "Each: rating 4.5+ with 3+ reviews, payment verified, $500+ spent per hire, hire rate 70%+, client interviewing, business impact"],
  ["+3", "Each: preferred region, no invites sent, no hire yet, high budget from another region"],
  ["−5 / −10", "20–50 proposals / 50+ proposals"],
];

function NumberField({
  label,
  hint,
  value,
  onChange,
  disabled,
  step = 1,
}: {
  label: string;
  hint?: string;
  value: number;
  onChange: (v: number) => void;
  disabled: boolean;
  step?: number;
}) {
  return (
    <label className="score-field">
      {label}
      <input
        className="input"
        type="number"
        min={0}
        step={step}
        value={Number.isFinite(value) ? value : ""}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value === "" ? NaN : Number(e.target.value))}
      />
      {hint && <span>{hint}</span>}
    </label>
  );
}

export function ScoringEditor({ scoring, canEdit }: { scoring: ScoringRules; canEdit: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [form, setForm] = useState<ScoringRules>(scoring);
  const disabled = !canEdit || pending;

  const num = (key: ScoringNumberKey) => ({
    value: form[key],
    onChange: (v: number) => setForm((f) => ({ ...f, [key]: v })),
    disabled,
  });
  const list = (key: ScoringListKey) => ({
    values: form[key],
    onChange: (v: string[]) => setForm((f) => ({ ...f, [key]: v })),
    disabled,
  });

  function save() {
    setStatus(null);
    startTransition(async () => {
      try {
        await saveScoring(form);
        setStatus({ ok: true, text: "Scoring saved. The Jobs page re-scores every job right away." });
        router.refresh();
      } catch (e) {
        setStatus({ ok: false, text: e instanceof Error ? e.message : "Couldn’t save the scoring rules." });
      }
    });
  }

  return (
    <div id="scoring" style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)", scrollMarginTop: 90 }}>
      <div className="panel rise" style={{ animationDelay: "100ms" }}>
        <div className="panel-title">Scoring engine: which jobs to bid on first</div>
        <p className="panel-sub">
          Every job gets a score from 0 to 100 and lands in one list, using the team’s Upwork rules: hard kills first,
          then open concerns, then positive signals. Jobs move between lists on their own as client details arrive (a
          minute or two after each sync).
        </p>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {LISTS.map((l) => (
            <div key={l.title} className="rule-step rule-step--list">
              <span className={`verdict ${l.cls}`} style={{ cursor: "default", paddingRight: 10 }}>
                {l.icon}
                {l.title}
              </span>
              <span style={{ color: "var(--color-neutral-700)" }}>{l.body}</span>
            </div>
          ))}
        </div>
        <div className="list-label" style={{ marginTop: 8 }}>
          Points
        </div>
        <table className="score-table">
          <tbody>
            {POINTS.map(([p, t]) => (
              <tr key={t}>
                <td>{p}</td>
                <td>{t}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="panel rise" style={{ animationDelay: "140ms" }}>
        <div className="panel-title">Hard kills</div>
        <p className="panel-sub">
          Any one of these kills the job. The job is also killed when it is closed, the client already hired for it, or
          payment is not verified. A preferred-location requirement never kills a job: our profile is in the US, so a
          client asking for US-based talent scores higher instead.
        </p>
        <div className="score-grid">
          <NumberField label="Minimum hire rate (%)" {...num("min_hire_rate")} />
          <NumberField label="Kill when rating is under" step={0.1} {...num("kill_rating_below")} />
          <NumberField label="Small scope: fixed price under ($)" {...num("small_fixed_below")} />
          <NumberField label="Kill when invites are more than" {...num("max_invites")} />
          <NumberField
            label="Vendor profile: spend per hire under ($)"
            hint="Total spend ÷ hires"
            {...num("vendor_spend_per_hire")}
          />
          <NumberField label="…only when the client has at least (hires)" {...num("vendor_min_hires")} />
          <NumberField
            label="Other regions: hourly at least ($/hr)"
            hint="Clients outside the preferred regions"
            {...num("other_region_min_rate")}
          />
          <NumberField label="Other regions: fixed price at least ($)" {...num("other_region_min_fixed")} />
        </div>
        <div className="list-label">Small-scope phrases (title or first paragraph)</div>
        <PillInput {...list("small_scope_phrases")} placeholder="Add a phrase, e.g. tiny fix" />
        <div className="list-label">No-agency phrases</div>
        <PillInput {...list("no_agency_phrases")} placeholder="Add a phrase" />
      </div>

      <div className="panel rise" style={{ animationDelay: "180ms" }}>
        <div className="panel-title">Watch and regions</div>
        <p className="panel-sub">
          These put a job on Watch instead of Post. Watched jobs older than the watch window move to Killed.
        </p>
        <div className="score-grid">
          <NumberField label="Good client rating (at least)" step={0.1} {...num("good_rating")} />
          <NumberField label="Watch when invites reach" {...num("watch_invites_from")} />
          <NumberField label="Watch window (hours)" {...num("watch_hours")} />
        </div>
        <div className="list-label">Preferred client countries</div>
        <PillInput {...list("preferred_countries")} placeholder="Add a country, e.g. United Arab Emirates" />
        <div className="list-label">“US-based talent” phrases (+10)</div>
        <PillInput {...list("us_based_phrases")} placeholder="Add a phrase, e.g. US hours" />
      </div>

      <div className="panel rise" style={{ animationDelay: "220ms" }}>
        <div className="panel-title">Fit and priority</div>
        <p className="panel-sub">
          Words found in the job title, description or skills (plurals count). Healthcare, automation, voice, our stack
          and past projects are the proof a job needs to reach Must do.
        </p>
        <div className="list-label">Healthcare (+20)</div>
        <PillInput {...list("healthcare_keywords")} placeholder="Add a word" />
        <div className="list-label">Automation (+20)</div>
        <PillInput {...list("automation_keywords")} placeholder="Add a word" />
        <div className="list-label">Voice (+20)</div>
        <PillInput {...list("voice_keywords")} placeholder="Add a word" />
        <div className="list-label">Work we have built before (+20)</div>
        <PillInput {...list("proven_keywords")} placeholder="Add a product or feature, e.g. patient portal" />
        <div className="list-label">Our stack (+8, or +15 for two or more)</div>
        <PillInput {...list("stack_keywords")} placeholder="Add a technology, e.g. Laravel" />
        <div className="list-label">Business impact (+6)</div>
        <PillInput {...list("business_impact_keywords")} placeholder="Add a word" />
        <div className="list-label">Long-term work (+10)</div>
        <PillInput {...list("long_term_keywords")} placeholder="Add a phrase" />
        <div className="score-grid" style={{ marginTop: 8 }}>
          <NumberField label="Must do at score" {...num("strong_min")} />
          <NumberField label="Post at score" {...num("post_min")} />
        </div>
      </div>

      {canEdit ? (
        <div style={{ display: "flex", alignItems: "center", gap: 12, justifyContent: "flex-end", flexWrap: "wrap" }}>
          {status && (
            <span style={{ fontSize: 14, color: status.ok ? "var(--color-accent-2-700)" : "var(--color-warn)" }}>
              {status.ok && <Check size={14} style={{ verticalAlign: -2 }} />} {status.text}
            </span>
          )}
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => setForm(DEFAULT_SCORING)}
            disabled={pending}
            title="Back to the values from the rules doc (press Save to keep them)"
          >
            <RotateCcw size={15} /> Doc defaults
          </button>
          <button type="button" className="btn btn-primary" onClick={save} disabled={pending}>
            {pending ? "Saving…" : "Save scoring"}
          </button>
        </div>
      ) : (
        <div style={{ fontSize: 13, color: "var(--color-neutral-500)" }}>
          Only admins and team leads can change the scoring rules.
        </div>
      )}
    </div>
  );
}
