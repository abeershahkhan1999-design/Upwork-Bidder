import { NextResponse, type NextRequest } from "next/server";
import { requireAdminOrLead } from "@/lib/auth";
import { exchangeCodeAndStore } from "@/lib/upwork";

const STATE_COOKIE = "upwork_oauth_state";

// Upwork redirects here after the admin approves access. Set this exact URL
// as the Callback URL on your Upwork API key and as UPWORK_REDIRECT_URI.
export async function GET(request: NextRequest) {
  const profile = await requireAdminOrLead();
  const code = request.nextUrl.searchParams.get("code");
  const state = request.nextUrl.searchParams.get("state");
  const expected = request.cookies.get(STATE_COOKIE)?.value;

  const back = (status: string) => {
    const res = NextResponse.redirect(new URL(`/scout?upwork=${status}`, request.url));
    res.cookies.delete({ name: STATE_COOKIE, path: "/api/upwork" });
    return res;
  };

  if (!code || !state || !expected || state !== expected) return back("bad-state");

  try {
    await exchangeCodeAndStore(code, profile.id);
  } catch (e) {
    console.error("Upwork OAuth exchange failed", e);
    return back("error");
  }
  return back("connected");
}
