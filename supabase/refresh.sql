-- Qualix Scout — "Refresh jobs" button.
-- The button starts the Claude scheduled task through its API trigger. This
-- table records each press so the team shares one cooldown (the task allows
-- 30 starts an hour, scheduled runs included). Run after scout.sql.

create table if not exists scout_refresh_requests (
  id            bigint generated always as identity primary key,
  requested_at  timestamptz not null default now(),
  requested_by  uuid references auth.users (id) on delete set null
);
create index if not exists scout_refresh_requests_at_idx on scout_refresh_requests (requested_at desc);
alter table scout_refresh_requests enable row level security;
create policy read_scout_refresh on scout_refresh_requests for select using (auth.uid() is not null);

-- Returns 0 when the caller may start a refresh now (and records it), or the
-- seconds left on the shared cooldown. Callable by any signed-in team member.
create or replace function scout_claim_refresh(p_cooldown_seconds integer default 180)
  returns integer language plpgsql security definer set search_path = public as $fn$
declare
  v_last timestamptz;
  v_wait integer;
begin
  if auth.uid() is null then
    raise exception 'Sign in first';
  end if;
  perform pg_advisory_xact_lock(hashtext('scout_claim_refresh'));
  select max(requested_at) into v_last from scout_refresh_requests;
  if v_last is not null then
    v_wait := ceil(extract(epoch from (v_last + make_interval(secs => greatest(p_cooldown_seconds, 60)) - now())))::integer;
    if v_wait > 0 then
      return v_wait;
    end if;
  end if;
  insert into scout_refresh_requests (requested_by) values (auth.uid());
  delete from scout_refresh_requests where requested_at < now() - interval '3 days';
  return 0;
end;
$fn$;
revoke all on function scout_claim_refresh(integer) from public, anon;
grant execute on function scout_claim_refresh(integer) to authenticated;

-- Lets a failed start give the cooldown back.
create or replace function scout_release_refresh()
  returns void language sql security definer set search_path = public as $fn$
  delete from scout_refresh_requests
  where id = (select max(id) from scout_refresh_requests)
    and requested_by = auth.uid()
    and requested_at > now() - interval '5 minutes';
$fn$;
revoke all on function scout_release_refresh() from public, anon;
grant execute on function scout_release_refresh() to authenticated;
