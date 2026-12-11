# Qualix Bid Tracker

Internal Upwork bidding tracker for Qualix Solutions — one hosted app, one
Supabase database, three real accounts (super admin, team lead, bidder).
Built from the design handoff in `design_handoff_bid_tracker/` (see that
bundle's `README.md` for the full product spec this implements).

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

The Upwork and Teams settings can wait: Qualix Bid shows what's missing
on its own page.

## Structure

- `src/lib/business-logic.ts` — the spec: connects maths, lead value
  estimate/confirmed resolution, targets resolution, the connects-history
  refund parser and matcher, CSV export. Pure functions, no I/O — ported
  from the design prototype's logic class.
- `src/lib/data.ts` — Supabase reads (RLS-scoped to the signed-in user).
- `src/app/actions/*` — Server Actions for writes (proposals, review scoring,
  targets, connects reconciliation). All RLS-scoped; admin/lead-only actions
  also check the caller's role server-side.
- `src/proxy.ts` (+ `src/lib/supabase/proxy.ts`) — Next 16's proxy (formerly
  middleware): refreshes the Supabase session, rejects anyone not in
  `profiles`, and keeps bidders off `/dashboard`, `/review`, `/profile`.
- `src/app/(app)/*` — the five authenticated screens: bidder workspace,
  dashboard, review queue, bidder profile, plus the log/edit proposal,
  targets, and connects-reconciliation dialogs as client components under
  `src/components/`.
- `src/lib/upwork.ts`, `src/lib/scout.ts`, `src/app/api/scout/poll`, `src/app/api/upwork/*` — Qualix Bid (OAuth, job search, 5-minute poller).
- `src/app/api/export/route.ts` — CSV export (`?scope=all|month`), BOM-prefixed
  for Excel.

## Qualix Bid (`/scout`)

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
