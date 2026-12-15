-- Qualix Scout — 7-day job history, "unopened" highlight, faster syncs.
-- Run after scout.sql, ingest.sql and refresh.sql. Safe to run again.

-- ───────────────────────────── keep jobs for 7 days (was 24 hours)
-- pg_cron runs this every hour (job "qualix-bid-prune", see scout.sql).
create or replace function prune_scout() returns void
  language sql security definer set search_path = public as $fn$
  delete from scout_jobs             where first_seen_at < now() - interval '7 days';
  delete from scout_runs             where started_at    < now() - interval '7 days';
  delete from scout_refresh_requests where requested_at  < now() - interval '7 days';
$fn$;
revoke all on function prune_scout() from public, anon, authenticated;

-- ───────────────────────────── which jobs each person has opened
-- A job card has a tinted background until the signed-in person opens it
-- (Open on Upwork, the title link or Copy link). Rows go when the job is pruned.
create table if not exists scout_job_opens (
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  upwork_id  text not null references scout_jobs (upwork_id) on delete cascade,
  opened_at  timestamptz not null default now(),
  primary key (user_id, upwork_id)
);
create index if not exists scout_job_opens_job_idx on scout_job_opens (upwork_id);
alter table scout_job_opens enable row level security;
drop policy if exists own_scout_opens_read on scout_job_opens;
drop policy if exists own_scout_opens_write on scout_job_opens;
create policy own_scout_opens_read on scout_job_opens for select using (user_id = auth.uid());
create policy own_scout_opens_write on scout_job_opens for insert with check (user_id = auth.uid());

-- "Mark all as opened": every job first seen before this time counts as opened.
create table if not exists scout_seen_marks (
  user_id      uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  seen_before  timestamptz not null default now()
);
alter table scout_seen_marks enable row level security;
drop policy if exists own_scout_seen_read on scout_seen_marks;
create policy own_scout_seen_read on scout_seen_marks for select using (user_id = auth.uid());

create or replace function scout_mark_all_opened() returns timestamptz
  language plpgsql security definer set search_path = public as $fn$
declare
  v_at timestamptz := now();
begin
  if auth.uid() is null then
    raise exception 'Sign in first';
  end if;
  insert into scout_seen_marks (user_id, seen_before) values (auth.uid(), v_at)
  on conflict (user_id) do update set seen_before = excluded.seen_before;
  delete from scout_job_opens where user_id = auth.uid();
  return v_at;
end;
$fn$;
revoke all on function scout_mark_all_opened() from public, anon;
grant execute on function scout_mark_all_opened() to authenticated;

-- ───────────────────────────── where each sync starts searching
-- START is 15 minutes before the newest job already saved, but never more
-- than 2 hours back; known_ids are the jobs already saved from around then,
-- so the sync sends only jobs the portal doesn't have yet. A Refresh pressed
-- soon after a sync reads a page or two and sends a handful of jobs.
drop function if exists scout_sync_start();
create or replace function scout_sync_plan() returns jsonb
  language sql stable set search_path = public as $fn$
  with s as (
    select greatest(now() - interval '120 minutes',
                    least(now(), coalesce(max(published_at), now() - interval '120 minutes')) - interval '15 minutes') as start
    from scout_jobs
  )
  select jsonb_build_object(
    'start', to_char(s.start at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'known_ids', coalesce((select jsonb_agg(upwork_id order by published_at desc)
                           from scout_jobs where published_at >= s.start - interval '5 minutes'), '[]'::jsonb))
  from s;
$fn$;
revoke all on function scout_sync_plan() from public, anon, authenticated;
