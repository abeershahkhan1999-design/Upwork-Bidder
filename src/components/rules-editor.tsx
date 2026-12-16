"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, X } from "lucide-react";
import { saveRules } from "@/app/actions/rules";
import { bandLabel, slabBands, type FeedRules } from "@/lib/rules";

function PillInput({
  values,
  onChange,
  placeholder,
  disabled,
  numeric,
}: {
  values: string[];
  onChange: (v: string[]) => void;
  placeholder: string;
  disabled: boolean;
  numeric?: boolean;
}) {
  const [draft, setDraft] = useState("");

  function add(raw: string) {
    const parts = raw
      .split(",")
      .map((p) => (numeric ? p.replace(/[^0-9]/g, "") : p.trim()))
      .filter(Boolean);
    const next = [...values];
    for (const p of parts) if (!next.some((v) => v.toLowerCase() === p.toLowerCase())) next.push(p);
    onChange(next);
    setDraft("");
  }

  return (
    <div className="pill-input">
      {values.map((v) => (
        <span key={v} className="pill">
          {numeric ? `$${Number(v).toLocaleString()}` : v}
          {!disabled && (
            <button type="button" aria-label={`Remove ${v}`} onClick={() => onChange(values.filter((x) => x !== v))}>
              <X size={13} />
            </button>
          )}
        </span>
      ))}
      {!disabled && (
        <input
          value={draft}
          inputMode={numeric ? "numeric" : undefined}
          placeholder={placeholder}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === ",") {
              e.preventDefault();
              if (draft.trim()) add(draft);
            } else if (e.key === "Backspace" && !draft && values.length) {
              onChange(values.slice(0, -1));
            }
          }}
          onBlur={() => draft.trim() && add(draft)}
        />
      )}
    </div>
  );
}

export function RulesEditor({ rules, canEdit }: { rules: FeedRules; canEdit: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [slabs, setSlabs] = useState(rules.high_pay_slabs.map(String));
  const [business, setBusiness] = useState(rules.business_keywords);
  const [blocked, setBlocked] = useState(rules.blocked_countries);
  const [skipBlocked, setSkipBlocked] = useState(rules.skip_blocked_on_import);
  const [exclude, setExclude] = useState(rules.exclude_keywords);

  const preview = slabBands({ ...rules, high_pay_slabs: slabs.map(Number).filter((n) => n > 0) });

  function save() {
    setStatus(null);
    startTransition(async () => {
      try {
        await saveRules({
          high_pay_slabs: slabs.map(Number),
          business_keywords: business,
          blocked_countries: blocked,
          skip_blocked_on_import: skipBlocked,
          exclude_keywords: exclude,
        });
        setStatus({ ok: true, text: "Rules saved. The Jobs page uses them right away." });
        router.refresh();
      } catch (e) {
        setStatus({ ok: false, text: e instanceof Error ? e.message : "Couldn’t save the rules." });
      }
    });
  }

  const disabled = !canEdit || pending;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)" }}>
      <div className="panel rise" style={{ animationDelay: "120ms" }}>
        <div className="panel-title">Highest paying tab</div>
        <p className="panel-sub">
          Fixed-price jobs at or above the lowest amount. The amounts also make the budget bands you can pick in the tab.
        </p>
        <PillInput values={slabs} onChange={setSlabs} placeholder="Add an amount, e.g. 50000" disabled={disabled} numeric />
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", fontSize: 13, color: "var(--color-neutral-600)" }}>
          Bands:
          {preview.map((b) => (
            <span key={b[0]} className="tag tag-accent">
              {bandLabel(b)}
            </span>
          ))}
        </div>
      </div>

      <div className="panel rise" style={{ animationDelay: "160ms" }}>
        <div className="panel-title">Business tab</div>
        <p className="panel-sub">
          Jobs whose title or description mentions one of these words (plurals count too), from clients outside the
          blocked countries below.
        </p>
        <PillInput values={business} onChange={setBusiness} placeholder="Add a word, e.g. startup" disabled={disabled} />
      </div>

      <div className="panel rise" style={{ animationDelay: "200ms" }}>
        <div className="panel-title">Blocked client countries</div>
        <p className="panel-sub">
          Jobs from clients in these countries never show in the Business tab. Use the country name as Upwork shows it.
        </p>
        <PillInput values={blocked} onChange={setBlocked} placeholder="Add a country, e.g. Bangladesh" disabled={disabled} />
        <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14 }}>
          <input type="checkbox" checked={skipBlocked} disabled={disabled} onChange={(e) => setSkipBlocked(e.target.checked)} />
          Also don’t import them at all (they won’t appear in any tab)
        </label>
      </div>

      <div className="panel rise" style={{ animationDelay: "240ms" }}>
        <div className="panel-title">Never import</div>
        <p className="panel-sub">Jobs whose title or description contains any of these are skipped for every search.</p>
        <PillInput values={exclude} onChange={setExclude} placeholder="Add a word, e.g. unpaid" disabled={disabled} />
      </div>

      {canEdit ? (
        <div style={{ display: "flex", alignItems: "center", gap: 12, justifyContent: "flex-end", flexWrap: "wrap" }}>
          {status && (
            <span style={{ fontSize: 14, color: status.ok ? "var(--color-accent-2-700)" : "var(--color-warn)" }}>
              {status.ok && <Check size={14} style={{ verticalAlign: -2 }} />} {status.text}
            </span>
          )}
          <button type="button" className="btn btn-primary" onClick={save} disabled={pending}>
            {pending ? "Saving…" : "Save rules"}
          </button>
        </div>
      ) : (
        <div style={{ fontSize: 13, color: "var(--color-neutral-500)" }}>Only admins and team leads can change the rules.</div>
      )}
    </div>
  );
}
