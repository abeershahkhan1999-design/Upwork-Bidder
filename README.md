# Qualix Scout

A clean job feed for Qualix Solutions: the newest Upwork jobs in
Web, Mobile & Software Dev (whole marketplace, newest first) are pushed into
the portal and appear on screen instantly. Sign-in
is by magic link, limited to the team accounts in `profiles`. The visual
design comes from `design_handoff_bid_tracker/`; the bid-tracking screens
from that handoff were removed, and their tables in `schema.sql` are unused.

## Stack

- Next.js 16 (App Router, TypeScript, Tailwind v4)
- Supabase — Postgres + Auth (magic link) + Row Level Security
- Deploy target: Vercel

## Setup

1. Create a Supabase project.
2. Run `supabase/schema.sql` in the SQL editor — it creates the tables,
   RLS policies, and the `apply_connects_refunds` function.
3. In Supabase Auth, invite the three team members (or let them sign in once
   via magic link — `shouldCreateUser: false` means an `auth.users` row must
   already exist before their `profiles` row is inserted). Then insert their
   `profiles` rows, mapping each to their `auth.users` id (or just run
   `supabase/seed.sql`, which looks the ids up by email):

   ```sql
   insert into profiles (id, email, full_name, initials, role) values
     ('<auth-uuid>', 'naveed@qualixsolutions.com', 'Naveed Ahmed',    'NA', 'super_admin'),
     ('<auth-uuid>', 'abeer@qualixsolutions.com',  'Abeer Shah Khan', 'AK', 'team_lead'),
     ('<auth-uuid>', 'usama@qualixsolutions.com',  'Syed Usama Ali',  'SU', 'bidder');

   insert into targets (month, bidder_id, leads_target, connects_cap, revenue_target)
     select 'default', id, 12, 420, 60000 from profiles where role = 'bidder';
   ```

4. Copy `.env.local.example` to `.env.local` and fill in your Supabase project
   URL and anon key.
5. `npm install && npm run dev`.

## Go live checklist (Supabase + Vercel)

**Supabase** ([supabase.com](https://supabase.com) → New project; pick a
region near the team, e.g. Mumbai or Singapore, and save the DB password):

1. **SQL Editor:** run `supabase/schema.sql`, then `supabase/scout.sql`.
2. **Authentication → Users → Add user → Create new user** for each
   team member: their email, any password, tick **Auto Confirm User**.
3. **SQL Editor:** run `supabase/seed.sql`. The last query should list
   all three people.
4. **Authentication → URL Configuration:** Site URL =
   `https://<your-app>.vercel.app`. Add Redirect URLs
   `https://<your-app>.vercel.app/auth/confirm` and
   `http://localhost:3000/auth/confirm`.
5. **Authentication → Email Templates → Magic Link:** replace the link in
   the template with
   `<a href="{{ .RedirectTo }}?token_hash={{ .TokenHash }}&type=email">Sign in to Qualix</a>`.
   The app verifies `token_hash` at `/auth/confirm`, so the default link
   won't sign anyone in.
6. **Authentication → Emails → SMTP Settings:** connect your own email
   sender, e.g. [Resend](https://resend.com/docs/send-with-supabase-smtp)
   (free tier) on `qualixsolutions.com`. Supabase's built-in email only
   sends to members of your Supabase organization, a few per hour, so
   magic links to the rest of the team fail without this.
7. **Project Settings → API:** copy the Project URL, the `anon` public key
   and the `service_role` key (keep that one secret).

**Vercel** ([vercel.com/new](https://vercel.com/new)):

1. **Continue with GitHub** and let Vercel access
   `abeershahkhan1999-design/Upwork-Bidder`, then import it.
2. Before deploying, add the environment variables:
   `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`,
   `SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET` (any long random string) and
   `APP_URL` (the Vercel address, once known).
3. Deploy, open the address, and sign in with a magic link.
4. Copy the final address back into Supabase step 4 and into `APP_URL`, then
   redeploy.

The Upwork and Teams settings can wait: Qualix Scout shows what's missing
on its own page.

## Structure

- `src/app/(app)/scout/page.tsx` + `src/components/scout-feed.tsx` — the job
  feed (the home page). Realtime from Supabase, filters, sound + desktop alerts.
- `supabase/ingest.sql` — `ingest_connector_jobs(jsonb)`: the hourly Claude
  task reads the marketplace's newest jobs (category search, sorted by
  recency) with Claude's Upwork connector and passes
  them to this function through the Supabase connector. No app secrets needed.
  Run it after `scout.sql`.
- `supabase/refresh.sql` + `src/app/actions/refresh.ts` — the **Refresh jobs**
  button. It starts the Claude sync task through its API trigger, so new jobs
  arrive in under a minute without waiting for the hour. One shared 3-minute
  cooldown for the whole team. Setup: in Claude → Scheduled tasks, edit the
  "Qualix Scout" sync task, add an **API** trigger and click Generate token
  (shown once). Put it in Vercel as `CLAUDE_ROUTINE_TOKEN` (and
  `CLAUDE_ROUTINE_ID` if the task id ever changes), then redeploy.
- `supabase/opened.sql` — keeps jobs for **7 days** (the hourly `prune_scout`
  cron deletes older ones), highlights jobs each person hasn't opened yet
  (`scout_job_opens`, "Mark all as opened"), and `scout_sync_plan()`, which
  tells each sync to search only from just before the newest saved job and
  to skip jobs already saved, so a Refresh reads a page or two and sends only
  the new jobs. Run after
  `refresh.sql`.
- `supabase/searches.sql` — jobs come from the team's **saved searches**
  (left menu → **Searching**) instead of one category. `scout_sync_plan()`
  hands the sync task each active search's ready-made Upwork params and how
  far back to read (to its last sync, up to 24 hours); the import tags every
  job with the searches that found it. Also adds `scout_rules` (left menu →
  **Rules**): the Highest paying slabs (fixed price $4,000+), Business tab
  keywords, blocked client countries (never imported, hidden in every
  tab) and never-import words. Run after
  `opened.sql`.
- `supabase/scoring.sql` — the **scoring engine** data. The import
  (`ingest_connector_jobs`, now defined here) returns `need_details`: up to 15
  of the newest jobs worth opening, which the sync opens with `find_jobs get`
  in batches of 5 (Upwork refuses more at once) and sends to
  `ingest_job_details()` — hire rate, invites, interviews, "independent /
  individuals only", preferred freelancer locations, open or closed. Adds
  `scout_rules.scoring` (only the values changed on the Rules page). The feed
  scores every job 0–100 in the browser with `src/lib/scoring.ts` (fit,
  budget, client and timing parts, minus penalties; a deal-breaker caps the
  score at 15). The bidding profile is US-based, so a US-only client is a
  plus and location never counts against a job. The score alone picks the
  label: **Must do** (70+), **Maybe** — check before doing (45–69), or
  **Not sure**; each has its own tab, best score first. Before scoring, a
  relevance check moves jobs that are not development work (sales, cold
  calling, virtual assistants, marketing, video, design-only, writing) to the
  **Auto-killed** tab and out of every other list; its word lists are on the
  Rules page. Run after `searches.sql`.
- `supabase/pasted.sql` — **Paste link** on the Jobs page, for jobs Upwork's
  search never returns (such as "U.S. only" jobs). `scout_request_job()`
  queues the link and the portal starts the Claude sync; the sync opens the
  job with `find_jobs` "get" (read-only) and saves it with
  `ingest_pasted_jobs()`, tagged **Pasted links** and scored like any other
  job. Run after `scoring.sql`.
- `supabase/categories.sql` — an **Upwork category** filter for saved
  searches (e.g. "Web, Mobile & Software Dev"), which cuts the sales and admin
  jobs a broad keyword search brings back, and room for 16 active searches.
  Run after `pasted.sql`.
- `supabase/fast-sync.sql` — a faster sync: `ingest_connector_jobs()` builds
  the job link from the id when none is sent, and `scout_sync_plan()` lists the
  blocked client countries (`skip_countries`, as names and Upwork codes) so the
  sync drops those jobs before sending them. Smaller payloads, same results.
  Run after `categories.sql`.
- `src/app/api/scout/ingest` — the same import over HTTP (Bearer
  `CRON_SECRET`), for pushing jobs from anywhere else.
- `src/lib/upwork.ts`, `src/lib/scout.ts`, `src/app/api/scout/poll`,
  `src/app/api/upwork/*` — optional direct Upwork API poller, shown only once
  Upwork API keys are set.
- `src/lib/notify.ts` — optional Teams alert for new jobs.
- `src/proxy.ts` (+ `src/lib/supabase/proxy.ts`) — Next 16's proxy (formerly
  middleware): refreshes the Supabase session and rejects anyone not in
  `profiles`.

## Job feed (`/scout`)

A live feed of new Upwork jobs that match the team's saved searches. A timer
calls `/api/scout/poll` every 5 minutes; the poller runs each active saved
search against Upwork's official GraphQL API (`marketplaceJobPostingsSearch`,
newest first, posted in the last day) and upserts the results into
`scout_jobs`. New rows reach every open Scout page through Supabase Realtime
within a second or two, with optional sound and desktop alerts. Everyone on the
team sees the feed. Admins and leads manage the searches and the Upwork
connection.

**What you need:**

| Piece | Why | Where |
|---|---|---|
| Upwork API key (OAuth 2.0) | The only sanctioned way to read job postings. Upwork's RSS feeds were retired in 2024, and scraping breaks their terms. | [upwork.com/developer/keys/apply](https://www.upwork.com/developer/keys/apply) |
| Supabase service-role key | Lets the poller write jobs and store the Upwork tokens (RLS blocks normal users) | Supabase → Project Settings → API |
| Supabase `pg_cron` + `pg_net` | The 5-minute timer, free on every Supabase plan | Supabase → Database → Extensions |
| Supabase Realtime | Pushes new jobs to open browsers instantly | Enabled by `scout.sql` |

**Setup:**

1. **Apply for an Upwork API key** at the link above. Choose key type
   *OAuth 2.0*, set the Callback URL to
   `https://<your-app>/api/upwork/callback`, and ask for the *Read marketplace
   Job Postings* permission. Upwork reviews requests by hand, so approval
   can take days.
2. **Run `supabase/scout.sql`** in the Supabase SQL editor, after `schema.sql`.
3. **Set the env vars** from `.env.local.example` (`SUPABASE_SERVICE_ROLE_KEY`,
   `UPWORK_CLIENT_ID`, `UPWORK_CLIENT_SECRET`, `UPWORK_REDIRECT_URI`,
   `CRON_SECRET`) locally and in Vercel → Project → Settings → Environment
   Variables, then redeploy.
4. **Connect Upwork:** sign in as an admin or lead, open **Job scout** and
   click **Connect Upwork**. Approve access on Upwork. Tokens are stored
   server-side in `upwork_connection` and refreshed automatically. The refresh
   token expires after 2 weeks unused, which the 5-minute poll prevents.
5. **Add saved searches** with **New search**: keywords, skills, budget, rate,
   proposal count and verified payment. Click **Check now** to test one.
6. **Start the 5-minute timer:** enable `pg_cron` and `pg_net`, then run the
   `cron.schedule(...)` block at the bottom of `scout.sql` with your app URL
   and `CRON_SECRET` filled in. You can check that it fires with
   `select * from cron.job_run_details order by start_time desc limit 5;`.

   *Alternative on Vercel Pro:* add a `vercel.json` with
   `{"crons":[{"path":"/api/scout/poll","schedule":"*/5 * * * *"}]}`. Vercel
   sends `CRON_SECRET` automatically. Don't do this on the Hobby plan: it only
   allows daily crons, and a 5-minute schedule fails the deploy.

**No API key yet? Use Claude's Upwork connector instead.** A Claude
scheduled task can read new jobs through Claude's Upwork connector every hour
and hand them to `POST /api/scout/ingest` with `Authorization: Bearer
<CRON_SECRET>` and body `{"jobs": [...]}` (the `find_jobs` results as
returned). The jobs land in the same feed. This needs `SUPABASE_SERVICE_ROLE_KEY`
and `CRON_SECRET` set and `scout.sql` run, but no Upwork API key.

**Alerts in Microsoft Teams (works while nobody has the portal open):**
in the Teams channel you want, open **•••** → **Workflows** → *Post to a
channel when a webhook request is received*, finish the wizard and copy the
URL it gives you. Set it as `TEAMS_WEBHOOK_URL` (and `APP_URL` to the
portal's address) in Vercel, then redeploy. Every batch of new jobs is
posted to the channel as one card, newest first, with a link for each job.

**24-hour limit:** Upwork's API terms don't allow storing their data for
more than 24 hours. `prune_scout()` deletes jobs older than that. Schedule it
hourly with the second `cron.schedule` line in `scout.sql`, and the page only
shows jobs from the last 24 hours.

**How fast is "in seconds"?** A job shows up within about 5 minutes of being
posted (the poll interval), then within 1–2 seconds in every open browser. To
go faster, schedule `pg_cron` every 1–2 minutes and keep active searches
under 10, which is well within Upwork's rate limits.

## Notes

- Auth is magic-link only, restricted to the three seeded emails — the login
  action checks `profiles` before calling `signInWithOtp`, and the proxy
  signs out anyone authenticated but not (or no longer) an active profile.
- Bidders can log proposals but never edit one once logged (enforced by RLS
  `update_proposals`, and again in the UI). Their own connects-refund import
  is the one exception, applied through the `apply_connects_refunds`
  `security definer` function so it can only lower `refunded_connects`.
