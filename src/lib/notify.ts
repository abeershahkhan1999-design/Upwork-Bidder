import "server-only";
import type { ScoutJobInsert } from "@/lib/upwork";

// Qualix Scout alerts outside the portal, so the team hears about new jobs
// while nobody has the page open. Each channel is on only when its env var
// is set.
//
//   TEAMS_WEBHOOK_URL  Microsoft Teams → channel → Workflows →
//                      "Post to a channel when a webhook request is received"
//   APP_URL            optional, e.g. https://qualix.vercel.app — adds an
//                      "Open Qualix Scout" button

const MAX_PER_ALERT = 10;

function money(n: number | null) {
  if (n == null) return "";
  return `$${Number(n).toLocaleString("en-US", { maximumFractionDigits: Number(n) >= 100 ? 0 : 2 })}`;
}

export function budgetText(j: ScoutJobInsert) {
  if (j.job_type === "fixed" && j.fixed_budget) return `Fixed ${money(j.fixed_budget)}`;
  if (j.hourly_min && j.hourly_max) return `${money(j.hourly_min)}–${money(j.hourly_max)}/hr`;
  if (j.hourly_min) return `${money(j.hourly_min)}+/hr`;
  if (j.hourly_max) return `up to ${money(j.hourly_max)}/hr`;
  return j.job_type === "hourly" ? "Hourly, no rate" : "Budget not set";
}

function factsLine(j: ScoutJobInsert) {
  const proposals =
    j.total_applicants != null ? `${j.total_applicants} proposals` : j.proposals_tier ? `${j.proposals_tier} proposals` : null;
  return [
    budgetText(j),
    proposals,
    j.client_country,
    j.client_verified ? "payment verified" : "payment NOT verified",
  ]
    .filter(Boolean)
    .join(" · ");
}

// Job titles come from Upwork clients: strip characters Teams would read as
// markdown links or formatting.
function plain(s: string) {
  return s.replace(/[[\]()*_`#<>|]/g, "").slice(0, 200);
}

async function postToTeams(jobs: ScoutJobInsert[]) {
  const webhook = process.env.TEAMS_WEBHOOK_URL;
  if (!webhook) return;

  const shown = jobs.slice(0, MAX_PER_ALERT);
  const more = jobs.length - shown.length;
  const appUrl = process.env.APP_URL?.replace(/\/$/, "");

  const card = {
    $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
    type: "AdaptiveCard",
    version: "1.4",
    msteams: { width: "Full" },
    body: [
      {
        type: "TextBlock",
        text: `${jobs.length} new Upwork job${jobs.length === 1 ? "" : "s"} · Qualix Scout`,
        weight: "Bolder",
        size: "Medium",
        wrap: true,
      },
      ...shown.map((j) => ({
        type: "Container",
        separator: true,
        spacing: "Medium",
        selectAction: { type: "Action.OpenUrl", url: j.url },
        items: [
          { type: "TextBlock", text: plain(j.title), weight: "Bolder", wrap: true, color: "Accent" },
          { type: "TextBlock", text: plain(factsLine(j)), isSubtle: true, spacing: "None", wrap: true },
        ],
      })),
      ...(more > 0 ? [{ type: "TextBlock", text: `+${more} more in Qualix Scout`, isSubtle: true, wrap: true }] : []),
    ],
    actions: appUrl ? [{ type: "Action.OpenUrl", title: "Open Qualix Scout", url: `${appUrl}/scout` }] : [],
  };

  const res = await fetch(webhook, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      type: "message",
      attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content: card }],
    }),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Teams webhook ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

export async function notifyNewJobs(jobs: ScoutJobInsert[]) {
  if (!jobs.length) return;
  const newestFirst = [...jobs].sort((a, b) => b.published_at.localeCompare(a.published_at));
  await postToTeams(newestFirst);
}
