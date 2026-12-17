import type { Metadata } from "next";
import { requireProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { RulesEditor } from "@/components/rules-editor";
import { ScoringEditor } from "@/components/scoring-editor";
import { resolveScoring } from "@/lib/scoring";
import { DEFAULT_RULES, RULES_COLUMNS, type FeedRules } from "@/lib/rules";

export const metadata: Metadata = { title: "Rules · Qualix Scout" };

const STEPS: { title: string; body: string }[] = [
  {
    title: "When jobs are fetched",
    body: "Every hour from 4:34 to 11:34 PM (Pakistan time), and whenever someone presses Refresh jobs on the Jobs page.",
  },
  {
    title: "Where jobs come from",
    body: "Claude runs each active saved search from the Searching page on Upwork, sorted newest first, using the Maaz Ali account. Read-only: it never applies, saves or messages anything on Upwork.",
  },
  {
    title: "How far back",
    body: "Each search reads back to just before its last sync, up to 24 hours. A new or edited search, or the first sync of the day, picks up everything posted in the last 24 hours.",
  },
  {
    title: "What is skipped",
    body: "Jobs from clients in a blocked country (they never appear in any tab), jobs already in the portal, jobs containing a search’s “exclude” words, and jobs containing a Never import word.",
  },
  {
    title: "Client details",
    body: "Right after each import, Claude opens the newest jobs (up to 20 per sync) to read what search results leave out: hire rate, invites, interviews, whether the client only wants independent freelancers, and preferred freelancer locations. The scoring engine below uses them.",
  },
  {
    title: "How long jobs stay",
    body: "7 days after they first arrive, then they are deleted automatically.",
  },
];

export default async function RulesPage() {
  const profile = await requireProfile();
  const supabase = await createClient();
  const { data } = await supabase
    .from("scout_rules")
    .select(RULES_COLUMNS)
    .eq("id", 1)
    .maybeSingle();
  const rules: FeedRules = (data as FeedRules | null) ?? DEFAULT_RULES;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)" }}>
      <div className="page-head rise" style={{ marginBottom: 0 }}>
        <div>
          <h1 style={{ fontSize: 30, lineHeight: 1.15 }}>
            <span className="gradient-text">Rules</span>
          </h1>
          <p style={{ margin: "8px 0 0", color: "var(--color-neutral-600)", maxWidth: "70ch" }}>
            How Qualix Scout picks up jobs, how the scoring engine decides which ones to bid on first, and the rules
            behind the Highest paying and Business tabs.
          </p>
        </div>
      </div>

      <div className="panel rise" style={{ animationDelay: "60ms" }}>
        <div className="panel-title">How jobs are extracted</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {STEPS.map((s, i) => (
            <div key={s.title} className="rule-step">
              <span className="rule-step-num">{i + 1}</span>
              <div>
                <strong>{s.title}.</strong> <span style={{ color: "var(--color-neutral-700)" }}>{s.body}</span>
              </div>
            </div>
          ))}
        </div>
      </div>

      <ScoringEditor scoring={resolveScoring(rules.scoring)} canEdit={profile.role !== "bidder"} />

      <RulesEditor rules={rules} canEdit={profile.role !== "bidder"} />
    </div>
  );
}
