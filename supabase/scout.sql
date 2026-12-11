-- Qualix Bid Tracker — Upwork Scout
-- Run this AFTER schema.sql, in the Supabase SQL editor. Safe to run once on an
-- existing project: it only adds new tables, policies and the realtime feed.

-- ───────────────────────────── the one Upwork account the scout reads with
-- A single row (id = 1). Holds OAuth tokens, so there are NO RLS policies:
-- only the service-role key (server side) can read or write it.
create table upwork_connection (
  id                 smallint primary key default 1 check (id = 1),
  access_token       text not null,
  refresh_token      text not null,
  expires_at         timestamptz not null,
  connected_by       uuid references profiles(id),
  connected_at       timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
alter table upwork_connection enable row level security;

-- ───────────────────────────── saved searches the scout runs every poll
create type scout_job_type as enum ('any', 'hourly', 'fixed');
create type scout_experience as enum ('any', 'ENTRY_LEVEL', 'INTERMEDIATE', 'EXPERT');

create table scout_searches (
  id                     uuid primary key default gen_random_uuid(),
  name                   text not null,
  query                  text,              -- Upwork search expression, e.g. "react OR next.js"
  skills                 text,              -- comma-separated Upwork skill slugs, ORed
  exclude_terms          text,              -- comma-separated words; jobs containing any are dropped
  job_type               scout_job_type not null default 'any',
  experience_level       scout_experience not null default 'any',
  min_fixed_budget       integer,           -- fixed-price jobs only
  min_hourly_rate        integer,           -- hourly jobs only
  max_proposals          integer,
  verified_payment_only  boolean not null default false,
  active                 boolean not null default true,
  created_by             uuid references profiles(id),
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);
create trigger scout_searches_touch before update on scout_searches
  for each row execute function touch_updated_at();

-- ───────────────────────────── every job the scout has seen
create table scout_jobs (
  upwork_id            text primary key,
  ciphertext           text not null,
  title                text not null,
  description          text not null default '',
  url                  text not null,
  job_type             text,               -- 'hourly' | 'fixed' | null when unknown
  fixed_budget         numeric(12,2),
  hourly_min           numeric(12,2),
  hourly_max           numeric(12,2),
  currency             text,
  experience_level     text,
  category             text,
  subcategory          text,
  duration_label       text,
  skills               text[] not null default '{}',
  total_applicants     integer,
  proposals_tier       text,               -- e.g. "5 to 10" (from Claude's Upwork connector)
  client_country       text,
  client_total_spent   numeric(14,2),
  client_total_hires   integer,
  client_feedback      numeric(3,2),
  client_reviews       integer,
  client_verified      boolean,
  published_at         timestamptz not null,
  first_seen_at        timestamptz not null default now(),
  last_seen_at         timestamptz not null default now(),
  search_ids           uuid[] not null default '{}'
);
create index scout_jobs_published_idx on scout_jobs (published_at desc);

-- ───────────────────────────── one row per poll, for the status line
create table scout_runs (
  id            bigint generated always as identity primary key,
  started_at    timestamptz not null default now(),
  finished_at   timestamptz,
  trigger       text not null,             -- 'cron' | 'manual' | 'claude'
  searches_run  integer not null default 0,
  jobs_fetched  integer not null default 0,
  jobs_new      integer not null default 0,
  error         text
);
create index scout_runs_started_idx on scout_runs (started_at desc);

-- ───────────────────────────── row level security
-- Everyone on the team reads the feed; only admins/leads manage searches.
-- Jobs and runs are written by the poller with the service-role key, which
-- bypasses RLS, so there are no insert/update policies for them.
alter table scout_searches enable row level security;
alter table scout_jobs     enable row level security;
alter table scout_runs     enable row level security;

create policy read_scout_searches on scout_searches for select using (auth.uid() is not null);
create policy write_scout_searches on scout_searches for all using (
  current_role_of() in ('super_admin','team_lead')
) with check (
  current_role_of() in ('super_admin','team_lead')
);

create policy read_scout_jobs on scout_jobs for select using (auth.uid() is not null);
create policy read_scout_runs on scout_runs for select using (auth.uid() is not null);

-- ───────────────────────────── live feed: new jobs appear in open browsers instantly
alter publication supabase_realtime add table scout_jobs;
alter publication supabase_realtime add table scout_runs;

-- ───────────────────────────── Upwork API terms: no storing their data > 24 hours
-- Drops jobs first seen more than 24h ago. Scheduled hourly below.
create or replace function prune_scout() returns void
  language sql security definer set search_path = public as $fn$
  delete from scout_jobs where first_seen_at < now() - interval '24 hours';
  delete from scout_runs where started_at  < now() - interval '3 days';
$fn$;
-- Only the server (service role) / pg_cron prunes the job feed.
revoke all on function prune_scout() from public, anon, authenticated;

-- ───────────────────────────── the 5-minute timer (see README → "Upwork Scout")
-- Enable the pg_cron and pg_net extensions first (Database → Extensions), then
-- replace the two placeholders and run:
--
-- select cron.schedule(
--   'upwork-scout-poll',
--   '*/5 * * * *',
--   $cron$
--     select net.http_post(
--       url     := 'https://YOUR-APP.vercel.app/api/scout/poll',
--       headers := jsonb_build_object(
--         'Authorization', 'Bearer YOUR_CRON_SECRET',
--         'Content-Type',  'application/json'
--       ),
--       body    := '{}'::jsonb,
--       timeout_milliseconds := 55000
--     );
--   $cron$
-- );
--
-- select cron.schedule('upwork-scout-prune', '7 * * * *', $cron$ select prune_scout(); $cron$);
--
-- To stop polling:  select cron.unschedule('upwork-scout-poll');

-- ───────────────────────────── upgrade: already ran an earlier scout.sql?
-- Run just this line to add the column the Claude hourly import uses:
-- alter table scout_jobs add column if not exists proposals_tier text;
