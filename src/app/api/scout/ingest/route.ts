import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { ingestConnectorJobs } from "@/lib/scout";

// The hourly Claude scheduled task POSTs the jobs it found through Claude's
// Upwork connector here:  { "jobs": [ ...find_jobs results as returned... ] }
// Not behind the login proxy, so it's guarded by CRON_SECRET.
export const maxDuration = 60;

const MAX_JOBS = 200;

function authorized(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const a = Buffer.from(request.headers.get("authorization") ?? "");
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(request: NextRequest) {
  if (!authorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON: { \"jobs\": [...] }" }, { status: 400 });
  }
  const jobs = (body as { jobs?: unknown })?.jobs;
  if (!Array.isArray(jobs)) {
    return NextResponse.json({ error: "Body must be JSON: { \"jobs\": [...] }" }, { status: 400 });
  }
  if (jobs.length > MAX_JOBS) {
    return NextResponse.json({ error: `At most ${MAX_JOBS} jobs per request.` }, { status: 413 });
  }

  try {
    return NextResponse.json(await ingestConnectorJobs(jobs));
  } catch (e) {
    console.error("Scout ingest failed", e);
    return NextResponse.json({ error: e instanceof Error ? e.message : "Ingest failed" }, { status: 500 });
  }
}
