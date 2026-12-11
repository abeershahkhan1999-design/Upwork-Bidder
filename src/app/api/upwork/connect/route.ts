import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { requireAdminOrLead } from "@/lib/auth";
import { isUpworkConfigured, upworkAuthorizeUrl } from "@/lib/upwork";

const STATE_COOKIE = "upwork_oauth_state";

// Starts the Upwork OAuth2 flow. Only admins / team leads can connect the
// account the scout reads with.
export async function GET(request: Request) {
  await requireAdminOrLead();
  if (!isUpworkConfigured()) {
    return NextResponse.redirect(new URL("/scout?upwork=not-configured", request.url));
  }

  const state = randomBytes(24).toString("hex");
  const response = NextResponse.redirect(upworkAuthorizeUrl(state));
  response.cookies.set(STATE_COOKIE, state, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/api/upwork",
    maxAge: 600,
  });
  return response;
}
