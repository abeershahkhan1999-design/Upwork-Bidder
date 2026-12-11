import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { runScout } from "@/lib/scout";

// Called every 5 minutes by Supabase pg_cron (or Vercel Cron on a Pro plan).
// Not behind the login proxy, so it's guarded by a shared secret instead.
export const maxDuration = 60;

function authorized(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = request.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret}`;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function handle(request: NextRequest) {
  if (!authorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const result = await runScout("cron");
    return NextResponse.json(result, { status: result.errors.length && !result.searchesRun ? 502 : 200 });
  } catch (e) {
    console.error("Scout poll failed", e);
    return NextResponse.json({ error: e instanceof Error ? e.message : "Scout poll failed" }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
