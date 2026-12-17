"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, CircleHelp, Flame, RotateCcw, ShieldCheck } from "lucide-react";
import { saveScoring } from "@/app/actions/rules";
import { PillInput } from "@/components/rules-editor";
import {
  BLOCKED_CAP,
  DEFAULT_SCORING,
  PART_LABEL,
  PART_MAX,
  TIER_HINT,
  TIER_LABEL,
  type Part,
  type ScoringListKey,
  type ScoringNumberKey,
  type ScoringRules,
  type Tier,
} from "@/lib/scoring";

const TIER_ICON: Record<Tier, React.ReactNode> = {
  must: <Flame size={14} />,
  maybe: <ShieldCheck size={14} />,
  unsure: <CircleHelp size={14} />,
};

// How each of the four parts earns its points (the score is their sum, less penalties).
const PARTS: [Part, string][] = [
  [
    "fit",
    "Healthcare, automation, AI or voice work (+20, each extra +5) · work we have built before (+15) · our stack (2+ = +12, 1 = +6) · client wants US-based talent (+10) · business impact (+4)",
  ],
  [
    "budget",
    "Fixed $10k / $5k / $3k / $1k / $500+ = 20 / 17 / 14 / 9 / 4 · hourly $60 / $40 / $25 / $15+ = 20 / 15 / 9 / 4 · long-term work +4",
  ],
  [
    "client",
    "Payment verified +5 · hire rate 70%+ +6 (above the minimum +3) · rating 4.5+ with 3+ reviews +6 · $10k+ spent +5 ($1k+ +3) · $500+ per hire +3 · 5+ hires +2",
  ],
  [
    "timing",
    "Posted under 1 / 3 / 6 / 24 hours = 8 / 6 / 4 / 2 · under 5 / 10 / 15 / 20 proposals = 8 / 6 / 4 / 2 · no invites +2 · client interviewing +2",
  ],
];

const PENALTIES: [string, string][] = [
  ["−25", "Fixed price under the small-scope limit"],
  ["−20", "Small-scope phrase in the title or first paragraph"],
  ["−20", "Client outside the preferred countries with a budget under the other-region limit"],
  ["−15", "Hire rate under the minimum (clients with a hiring history)"],
  ["−8", "The client has already sent an offer"],
  ["−6", "Rating under the good-rating level"],
  ["−5", "50+ proposals already"],
  ["−3", "A brand-new client with no hires yet, or the client has started sending invites"],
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
          Every job gets a score from 0 to 100 from four parts: fit, budget, client and timing. The score alone picks
          its label. Scores update on their own as client details arrive (a minute or two after each sync).
        </p>
        <div className="tier-legend">
          {(["must", "maybe", "unsure"] as const).map((t) => (
            <div key={t} className={`tier-legend-item tier-legend-item--${t}`}>
              <span className={`tier-chip tier-chip--${t}`}>
                {TIER_ICON[t]}
                {TIER_LABEL[t]}
              </span>
              <strong>
                {t === "must"
                  ? `${form.must_min}+`
                  : t === "maybe"
                    ? `${form.maybe_min}–${form.must_min - 1}`
                    : `Under ${form.maybe_min}`}
              </strong>
              <span>{t === "unsure" ? `Low score or a deal-breaker` : TIER_HINT[t]}</span>
            </div>
          ))}
        </div>
        <div className="list-label" style={{ marginTop: 8 }}>
          Where the points come from
        </div>
        <table className="score-table">
          <tbody>
            {PARTS.map(([p, t]) => (
              <tr key={p}>
                <td>
                  {PART_LABEL[p]}
                  <small> /{PART_MAX[p]}</small>
                </td>
                <td>{t}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="list-label">Penalties</div>
        <table className="score-table score-table--minus">
          <tbody>
            {PENALTIES.map(([p, t]) => (
              <tr key={t}>
                <td>{p}</td>
                <td>{t}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="score-grid" style={{ marginTop: 4 }}>
          <NumberField label="Must do at score" {...num("must_min")} />
          <NumberField label="Maybe at score" hint="Below this: Not sure" {...num("maybe_min")} />
        </div>
      </div>

      <div className="panel rise" style={{ animationDelay: "140ms" }}>
        <div className="panel-title">Deal-breakers and penalties</div>
        <p className="panel-sub">
          A deal-breaker caps the score at {BLOCKED_CAP}, so the job lands in Not sure with the reason on the card: the
          job is closed, the client already hired, payment is not verified, agencies are not allowed, too many invites,
          a vendor-style client, or a rating under the limit. A preferred location never counts against a job: our
          profile is in the US, so a client asking for US-based talent scores higher instead.
        </p>
        <div className="score-grid">
          <NumberField label="Minimum hire rate (%)" hint="Under it: −15" {...num("min_hire_rate")} />
          <NumberField label="Deal-breaker: rating under" step={0.1} {...num("kill_rating_below")} />
          <NumberField label="Good client rating (at least)" step={0.1} {...num("good_rating")} />
          <NumberField label="Small scope: fixed price under ($)" hint="Under it: −25" {...num("small_fixed_below")} />
          <NumberField label="Deal-breaker: invites more than" {...num("max_invites")} />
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
        <div className="list-label">Small-scope phrases, title or first paragraph (−20)</div>
        <PillInput {...list("small_scope_phrases")} placeholder="Add a phrase, e.g. tiny fix" />
        <div className="list-label">No-agency phrases (deal-breaker)</div>
        <PillInput {...list("no_agency_phrases")} placeholder="Add a phrase" />
      </div>

      <div className="panel rise" style={{ animationDelay: "180ms" }}>
        <div className="panel-title">Regions</div>
        <p className="panel-sub">
          Clients in these countries need no minimum budget. Others still score normally, with a penalty only when the
          budget is under the other-region limit.
        </p>
        <div className="list-label">Preferred client countries</div>
        <PillInput {...list("preferred_countries")} placeholder="Add a country, e.g. United Arab Emirates" />
        <div className="list-label">“US-based talent” phrases (+10)</div>
        <PillInput {...list("us_based_phrases")} placeholder="Add a phrase, e.g. US hours" />
      </div>

      <div className="panel rise" style={{ animationDelay: "220ms" }}>
        <div className="panel-title">Fit and priority</div>
        <p className="panel-sub">
          Words found in the job title, description or skills (plurals count). Healthcare, automation, AI, voice, our stack
          and past projects carry the most weight.
        </p>
        <div className="list-label">Healthcare (+20 first match, +5 each extra)</div>
        <PillInput {...list("healthcare_keywords")} placeholder="Add a word" />
        <div className="list-label">Automation (+20 first match, +5 each extra)</div>
        <PillInput {...list("automation_keywords")} placeholder="Add a word" />
        <div className="list-label">AI build work (+20 first match, +5 each extra)</div>
        <PillInput {...list("ai_keywords")} placeholder="Add a word, e.g. LlamaIndex" />
        <div className="list-label">Voice (+20 first match, +5 each extra)</div>
        <PillInput {...list("voice_keywords")} placeholder="Add a word" />
        <div className="list-label">Work we have built before (+15, title or description)</div>
        <PillInput {...list("proven_keywords")} placeholder="Add a product or feature, e.g. patient portal" />
        <div className="list-label">Our stack (+6, or +12 for two or more)</div>
        <PillInput {...list("stack_keywords")} placeholder="Add a technology, e.g. Laravel" />
        <div className="list-label">Business impact (+4)</div>
        <PillInput {...list("business_impact_keywords")} placeholder="Add a word" />
        <div className="list-label">Long-term work (+4 budget)</div>
        <PillInput {...list("long_term_keywords")} placeholder="Add a phrase" />
      </div>

      <div id="autokill" className="panel rise" style={{ animationDelay: "260ms", scrollMarginTop: 90 }}>
        <div className="panel-title">Auto-kill: not development work</div>
        <p className="panel-sub">
          Jobs that are not development work go to the Auto-killed tab and leave every other list. The check weighs the
          non-development words in the title (3 points each) and skills (1 each) against the development words in the
          same places, plus the automation, AI, voice and stack words above. A title such as “Voice AI developer for sales
          calls” stays, because the development words win.
        </p>
        <div className="list-label">Non-development words in the title</div>
        <PillInput {...list("nondev_title_phrases")} placeholder="Add a phrase, e.g. bookkeeper" />
        <div className="list-label">Non-development skills</div>
        <PillInput {...list("nondev_skills")} placeholder="Add a skill, e.g. cold calling" />
        <div className="list-label">Development words (keep the job)</div>
        <PillInput {...list("dev_keywords")} placeholder="Add a word, e.g. Laravel" />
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
