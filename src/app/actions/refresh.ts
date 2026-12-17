"use server";

import { requireProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

// "Refresh jobs" starts the Claude scheduled task that syncs Upwork into the
// portal, through the task's API trigger. The task fetches the newest jobs
// with Claude's Upwork connector and saves them; they then appear in every
// open feed over realtime, usually within a minute.
//
// Server env (Vercel → Settings → Environment Variables):
//   CLAUDE_ROUTINE_TOKEN  the API trigger token (secret, starts sk-ant-oat01-)
//   CLAUDE_ROUTINE_ID     optional, defaults to the Qualix Scout sync task

const DEFAULT_ROUTINE_ID = "trig_01G8VFd3brJVhJUBMaupTEyH";
const COOLDOWN_SECONDS = 180;

export type RefreshResult =
  | { ok: true }
  | { ok: false; reason: "not-configured" | "cooldown" | "failed"; message: string; waitSeconds?: number };

export async function refreshJobs(): Promise<RefreshResult> {
  await requireProfile();
  return startSync();
}

export type PasteResult =
  | { ok: true; status: "exists" }
  | { ok: true; status: "queued"; sync: RefreshResult }
  | { ok: false; message: string };

// "Paste a link": for jobs Upwork's search never returns (such as "U.S. only"
// jobs). The link is queued, then the sync opens the job (read-only) and saves
// it with the "Pasted links" tag, scored like any other job.
export async function pasteJob(url: string): Promise<PasteResult> {
  await requireProfile();
  const text = String(url ?? "").trim();
  if (!text) return { ok: false, message: "Paste a job link first." };
  if (text.length > 1000) return { ok: false, message: "That link is too long." };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("scout_request_job", { p_url: text });
  if (error) {
    const known = /doesn’t look like|already waiting|Sign in/.test(error.message);
    if (!known) console.error("scout_request_job failed", error);
    return { ok: false, message: known ? error.message : "Couldn’t add that job. Try again in a moment." };
  }
  if (data?.status === "exists") return { ok: true, status: "exists" };
  return { ok: true, status: "queued", sync: await startSync() };
}

// Starts the Claude sync task through its API trigger, at most once per cooldown.
async function startSync(): Promise<RefreshResult> {
  const token = process.env.CLAUDE_ROUTINE_TOKEN;
  const routineId = process.env.CLAUDE_ROUTINE_ID || DEFAULT_ROUTINE_ID;
  if (!token) {
    return {
      ok: false,
      reason: "not-configured",
      message: "Refresh isn’t connected yet: add CLAUDE_ROUTINE_TOKEN in Vercel (see README).",
    };
  }
  if (!/^trig_[A-Za-z0-9]+$/.test(routineId)) {
    return { ok: false, reason: "not-configured", message: "CLAUDE_ROUTINE_ID doesn’t look like a task id." };
  }

  const supabase = await createClient();
  const { data: wait, error } = await supabase.rpc("scout_claim_refresh", { p_cooldown_seconds: COOLDOWN_SECONDS });
  if (error) {
    console.error("scout_claim_refresh failed", error);
    return { ok: false, reason: "failed", message: "Couldn’t start a refresh. Try again in a moment." };
  }
  if (typeof wait === "number" && wait > 0) {
    return {
      ok: false,
      reason: "cooldown",
      waitSeconds: wait,
      message: `A refresh just ran. Try again in ${wait < 60 ? `${wait}s` : `${Math.ceil(wait / 60)} min`}.`,
    };
  }

  try {
    const res = await fetch(`https://api.anthropic.com/v1/claude_code/routines/${routineId}/fire`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "anthropic-version": "2023-06-01",
        "anthropic-beta": "experimental-cc-routine-2026-04-01",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (res.ok) return { ok: true };

    const body = await res.text().catch(() => "");
    console.error("Routine fire failed", res.status, body.slice(0, 500));
    await supabase.rpc("scout_release_refresh");
    const message =
      res.status === 401 || res.status === 403
        ? "Claude rejected the refresh token. Generate a new one for the task and update CLAUDE_ROUTINE_TOKEN."
        : res.status === 429
          ? "Claude’s hourly limit for this task is reached. Try again later."
          : res.status === 400
            ? "Claude couldn’t start the task (is it paused?)."
            : "Claude didn’t start the task. Try again in a moment.";
    return { ok: false, reason: "failed", message };
  } catch (e) {
    console.error("Routine fire error", e);
    await supabase.rpc("scout_release_refresh");
    return { ok: false, reason: "failed", message: "Couldn’t reach Claude. Try again in a moment." };
  }
}
