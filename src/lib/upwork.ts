import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import type { ScoutJobRow, ScoutSearchRow } from "@/lib/database.types";

// Upwork GraphQL API — https://www.upwork.com/developer/documentation/graphql/api/docs/index.html
// OAuth2 Authorization Code grant. Access tokens live 24h; refresh tokens live
// 2 weeks *since last use*, so a scout polling every 5 minutes keeps it alive.
const AUTHORIZE_URL = "https://www.upwork.com/ab/account-security/oauth2/authorize";
const TOKEN_URL = "https://www.upwork.com/api/v3/oauth2/token";
const GRAPHQL_URL = "https://api.upwork.com/graphql";

function oauthConfig() {
  const clientId = process.env.UPWORK_CLIENT_ID;
  const clientSecret = process.env.UPWORK_CLIENT_SECRET;
  const redirectUri = process.env.UPWORK_REDIRECT_URI;
  if (!clientId || !clientSecret || !redirectUri) {
    throw new Error("UPWORK_CLIENT_ID, UPWORK_CLIENT_SECRET and UPWORK_REDIRECT_URI must all be set.");
  }
  return { clientId, clientSecret, redirectUri };
}

export function isUpworkConfigured() {
  return Boolean(process.env.UPWORK_CLIENT_ID && process.env.UPWORK_CLIENT_SECRET && process.env.UPWORK_REDIRECT_URI);
}

export function upworkAuthorizeUrl(state: string) {
  const { clientId, redirectUri } = oauthConfig();
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    state,
  });
  return `${AUTHORIZE_URL}?${params.toString()}`;
}

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
}

async function tokenRequest(body: Record<string, string>): Promise<TokenResponse> {
  const { clientId, clientSecret } = oauthConfig();
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...body }),
    cache: "no-store",
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Upwork token request failed (${res.status}): ${text.slice(0, 300)}`);
  return JSON.parse(text) as TokenResponse;
}

export async function exchangeCodeAndStore(code: string, connectedBy: string) {
  const { redirectUri } = oauthConfig();
  const token = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: redirectUri });
  if (!token.refresh_token) throw new Error("Upwork returned no refresh token.");

  const admin = createAdminClient();
  const { error } = await admin.from("upwork_connection").upsert({
    id: 1,
    access_token: token.access_token,
    refresh_token: token.refresh_token,
    expires_at: new Date(Date.now() + token.expires_in * 1000).toISOString(),
    connected_by: connectedBy,
    connected_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });
  if (error) throw new Error(error.message);
}

export async function disconnectUpwork() {
  const admin = createAdminClient();
  const { error } = await admin.from("upwork_connection").delete().eq("id", 1);
  if (error) throw new Error(error.message);
}

export async function getUpworkConnectionStatus() {
  const admin = createAdminClient();
  const { data } = await admin
    .from("upwork_connection")
    .select("connected_at, connected_by, updated_at")
    .eq("id", 1)
    .maybeSingle();
  return data;
}

// Returns a usable access token, refreshing it (and storing the rotated
// refresh token) when it has less than 10 minutes left.
async function getAccessToken(): Promise<string> {
  const admin = createAdminClient();
  const { data: conn, error } = await admin.from("upwork_connection").select("*").eq("id", 1).maybeSingle();
  if (error) throw new Error(error.message);
  if (!conn) throw new Error("Upwork isn't connected yet — an admin needs to click “Connect Upwork” on the Scout page.");

  if (new Date(conn.expires_at).getTime() - Date.now() > 10 * 60 * 1000) return conn.access_token;

  const token = await tokenRequest({ grant_type: "refresh_token", refresh_token: conn.refresh_token });
  const { error: saveError } = await admin
    .from("upwork_connection")
    .update({
      access_token: token.access_token,
      refresh_token: token.refresh_token ?? conn.refresh_token,
      expires_at: new Date(Date.now() + token.expires_in * 1000).toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("id", 1);
  if (saveError) throw new Error(saveError.message);
  return token.access_token;
}

async function graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  const accessToken = await getAccessToken();
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (process.env.UPWORK_TENANT_ID) headers["X-Upwork-API-TenantId"] = process.env.UPWORK_TENANT_ID;

  const res = await fetch(GRAPHQL_URL, {
    method: "POST",
    headers,
    body: JSON.stringify({ query, variables }),
    cache: "no-store",
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Upwork API error (${res.status}): ${text.slice(0, 300)}`);
  const json = JSON.parse(text) as { data?: T; errors?: { message: string }[] };
  if (json.errors?.length) throw new Error(`Upwork API: ${json.errors.map((e) => e.message).join("; ")}`);
  if (!json.data) throw new Error("Upwork API returned no data.");
  return json.data;
}

// ───────────────────────────── job search

const SEARCH_QUERY = /* GraphQL */ `
  query ScoutSearch($filter: MarketplaceJobPostingsSearchFilter) {
    marketplaceJobPostingsSearch(
      marketPlaceJobFilter: $filter
      searchType: USER_JOBS_SEARCH
      sortAttributes: [{ field: RECENCY }]
    ) {
      edges {
        node {
          id
          title
          description
          ciphertext
          category
          subcategory
          durationLabel
          experienceLevel
          totalApplicants
          createdDateTime
          publishedDateTime
          amount { rawValue currency }
          hourlyBudgetMin { rawValue currency }
          hourlyBudgetMax { rawValue currency }
          skills { name prettyName }
          client {
            totalHires
            totalSpent { rawValue currency }
            verificationStatus
            totalReviews
            totalFeedback
            location { country }
          }
        }
      }
    }
  }
`;

interface Money {
  rawValue: string;
  currency: string;
}

interface SearchNode {
  id: string;
  title: string;
  description: string;
  ciphertext: string;
  category: string | null;
  subcategory: string | null;
  durationLabel: string | null;
  experienceLevel: string | null;
  totalApplicants: number | null;
  createdDateTime: string;
  publishedDateTime: string | null;
  amount: Money | null;
  hourlyBudgetMin: Money | null;
  hourlyBudgetMax: Money | null;
  skills: ({ name: string; prettyName: string | null } | null)[] | null;
  client: {
    totalHires: number | null;
    totalSpent: Money | null;
    verificationStatus: string | null;
    totalReviews: number | null;
    totalFeedback: number | null;
    location: { country: string | null } | null;
  } | null;
}

function num(m: Money | null | undefined): number | null {
  if (!m) return null;
  const n = Number(m.rawValue);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function splitList(s: string | null): string[] {
  return (s ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
}

export function buildSearchFilter(search: ScoutSearchRow) {
  const filter: Record<string, unknown> = {
    daysPosted_eq: 1,
    pagination_eq: { after: "0", first: 50 },
  };
  if (search.query?.trim()) filter.searchExpression_eq = search.query.trim();
  const skills = splitList(search.skills);
  if (skills.length) filter.skillExpression_eq = skills.join(",");
  if (search.job_type === "hourly") filter.jobType_eq = "HOURLY";
  if (search.job_type === "fixed") filter.jobType_eq = "FIXED";
  if (search.experience_level !== "any") filter.experienceLevel_eq = search.experience_level;
  if (search.min_fixed_budget) filter.budgetRange_eq = { rangeStart: search.min_fixed_budget };
  if (search.min_hourly_rate) filter.hourlyRate_eq = { rangeStart: search.min_hourly_rate };
  if (search.max_proposals != null) filter.proposalRange_eq = { rangeStart: 0, rangeEnd: search.max_proposals };
  if (search.verified_payment_only) filter.verifiedPaymentOnly_eq = true;
  return filter;
}

export type ScoutJobInsert = Omit<ScoutJobRow, "first_seen_at" | "last_seen_at" | "search_ids">;

function toJob(n: SearchNode): ScoutJobInsert {
  const fixed = num(n.amount);
  const hMin = num(n.hourlyBudgetMin);
  const hMax = num(n.hourlyBudgetMax);
  const currency = n.amount?.currency ?? n.hourlyBudgetMin?.currency ?? n.hourlyBudgetMax?.currency ?? null;
  return {
    upwork_id: n.id,
    ciphertext: n.ciphertext,
    title: n.title,
    description: (n.description ?? "").slice(0, 5000),
    url: `https://www.upwork.com/jobs/${n.ciphertext}`,
    job_type: fixed ? "fixed" : hMin || hMax ? "hourly" : null,
    fixed_budget: fixed,
    hourly_min: hMin,
    hourly_max: hMax,
    currency,
    experience_level: n.experienceLevel && n.experienceLevel !== "NONE" ? n.experienceLevel : null,
    category: n.category,
    subcategory: n.subcategory,
    duration_label: n.durationLabel,
    skills: (n.skills ?? []).filter((s): s is { name: string; prettyName: string | null } => !!s).map((s) => s.prettyName || s.name),
    total_applicants: n.totalApplicants,
    client_country: n.client?.location?.country ?? null,
    client_total_spent: num(n.client?.totalSpent) ?? 0,
    client_total_hires: n.client?.totalHires ?? null,
    client_feedback: n.client?.totalFeedback ?? null,
    client_reviews: n.client?.totalReviews ?? null,
    client_verified: n.client?.verificationStatus ? n.client.verificationStatus === "VERIFIED" : null,
    published_at: n.publishedDateTime || n.createdDateTime,
  };
}

export async function searchUpworkJobs(search: ScoutSearchRow): Promise<ScoutJobInsert[]> {
  const data = await graphql<{
    marketplaceJobPostingsSearch: { edges: ({ node: SearchNode | null } | null)[] | null } | null;
  }>(SEARCH_QUERY, { filter: buildSearchFilter(search) });

  const excludes = splitList(search.exclude_terms).map((t) => t.toLowerCase());
  return (data.marketplaceJobPostingsSearch?.edges ?? [])
    .map((e) => e?.node)
    .filter((n): n is SearchNode => !!n && !!n.id && !!n.ciphertext)
    .map(toJob)
    .filter((job) => {
      if (!excludes.length) return true;
      const hay = `${job.title}\n${job.description}`.toLowerCase();
      return !excludes.some((t) => hay.includes(t));
    });
}
