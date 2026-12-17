-- Qualix Scout — paste an Upwork job link into the portal.
-- Run after scoring.sql. Safe to run again.
--
-- Some jobs never come back from Upwork's search (for example "U.S. only"
-- jobs, where the client requires freelancers in a country). Anyone on the
-- team can paste such a job's link on the Jobs page: scout_request_job()
-- queues it, the Claude sync opens it with find_jobs "get" (read-only) and
-- saves it with ingest_pasted_jobs(). Pasted jobs carry the "Pasted links"
-- search tag, so they show in the feed and get scored like any other job.

-- Searches are "search" (run by the sync) or "pasted" (the tag for pasted links).
alter table scout_searches add column if not exists kind text not null default 'search';
do $$ begin
  alter table scout_searches add constraint scout_searches_kind_check check (kind in ('search', 'pasted'));
exception when duplicate_object then null; end $$;

-- The one "Pasted links" tag (never run as a search).
create or replace function scout_pasted_search_id() returns uuid
  language plpgsql security definer set search_path = public as $fn$
declare
  v_id uuid;
begin
  select id into v_id from scout_searches where kind = 'pasted' order by created_at limit 1;
  if v_id is null then
    insert into scout_searches (name, query, kind, active)
    values ('Pasted links', null, 'pasted', false)
    returning id into v_id;
  end if;
  return v_id;
end;
$fn$;
revoke all on function scout_pasted_search_id() from public, anon, authenticated;
select scout_pasted_search_id();

create table if not exists scout_pasted (
  ref          text primary key,          -- the job's ~0… ciphertext, as pasted
  upwork_id    text,                      -- numeric id, once known
  requested_by uuid references profiles(id) on delete set null,
  requested_at timestamptz not null default now(),
  tries        smallint not null default 0,
  done_at      timestamptz,
  error        text
);
create index if not exists scout_pasted_pending_idx on scout_pasted (requested_at) where done_at is null;
alter table scout_pasted enable row level security;
drop policy if exists read_scout_pasted on scout_pasted;
create policy read_scout_pasted on scout_pasted for select using (auth.uid() is not null);

-- ───────────────────────────── queue a pasted link (Jobs page)
-- Returns {"status": "queued" | "exists", "upwork_id"}.
create or replace function scout_request_job(p_url text) returns jsonb
  language plpgsql security definer set search_path = public as $fn$
declare
  v_text    text := btrim(left(coalesce(p_url, ''), 1000));
  v_ref     text;
  v_id      text;
  v_sid     uuid;
  v_pending integer;
begin
  if auth.uid() is null or not exists (select 1 from profiles where id = auth.uid()) then
    raise exception 'Sign in first.';
  end if;

  v_ref := substring(v_text from '~0[0-9A-Za-z]{10,40}');
  if v_ref is null and v_text ~ '^[0-9]{15,25}$' then
    v_ref := '~02' || v_text;
  end if;
  if v_ref is null or (v_text ~* '^https?://' and v_text !~* '^https?://([a-z]+\.)?upwork\.com/') then
    raise exception 'That doesn’t look like an Upwork job link. Copy the link from the job page (it contains ~02…).';
  end if;
  if v_ref ~ '^~02[0-9]+$' then
    v_id := substring(v_ref from 4);
  end if;

  v_sid := scout_pasted_search_id();

  -- Already in the portal: just tag it.
  if v_id is not null and exists (select 1 from scout_jobs where upwork_id = v_id) then
    update scout_jobs set search_ids = array(select distinct e from unnest(search_ids || v_sid) as e)
    where upwork_id = v_id and not (v_sid = any (search_ids));
    return jsonb_build_object('status', 'exists', 'upwork_id', v_id);
  end if;

  select count(*) into v_pending from scout_pasted where done_at is null and tries < 3;
  if v_pending >= 20 then
    raise exception '20 links are already waiting. Wait for the next sync to add them.';
  end if;

  insert into scout_pasted (ref, upwork_id, requested_by)
  values (v_ref, v_id, auth.uid())
  on conflict (ref) do update set
    requested_by = excluded.requested_by, requested_at = now(), tries = 0, done_at = null, error = null;

  return jsonb_build_object('status', 'queued', 'upwork_id', v_id);
end;
$fn$;
revoke all on function scout_request_job(text) from public, anon;
grant execute on function scout_request_job(text) to authenticated;

-- ───────────────────────────── sync plan: pasted links to open
create or replace function scout_sync_plan() returns jsonb
  language sql stable set search_path = public as $fn$
  with s as (
    select id, name, created_at,
           greatest(now() - interval '24 hours',
                    coalesce(synced_at - interval '15 minutes', now() - interval '24 hours')) as start,
           jsonb_strip_nulls(jsonb_build_object(
             'query', nullif(btrim(query), ''),
             'skills', (select jsonb_agg(btrim(x)) from unnest(string_to_array(skills, ',')) as x where btrim(x) <> ''),
             'job_type', case when job_type <> 'any' then job_type::text end,
             'experience_level', case experience_level
                                   when 'ENTRY_LEVEL' then 'entry_level'
                                   when 'INTERMEDIATE' then 'intermediate'
                                   when 'EXPERT' then 'expert' end,
             'budget_min', min_fixed_budget,
             'rate_min', min_hourly_rate,
             'proposals_max', max_proposals,
             'verified_payment_only', case when verified_payment_only then true end,
             'location', nullif(btrim(client_location), ''),
             'sort', 'recency',
             'limit', 10)) as params
    from scout_searches
    where active and kind = 'search'
    order by created_at
    limit 10
  )
  select jsonb_build_object(
    'searches', coalesce((select jsonb_agg(jsonb_build_object(
                  'search_id', id, 'name', name,
                  'start', to_char(start at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                  'params', params) order by created_at) from s), '[]'::jsonb),
    'known_ids', coalesce((select jsonb_agg(upwork_id order by published_at desc) from scout_jobs
                           where search_ids <> '{}'
                             and published_at >= (select min(start) from s) - interval '5 minutes'), '[]'::jsonb),
    'pasted', coalesce((select jsonb_agg(ref order by requested_at)
                        from (select ref, requested_at from scout_pasted
                              where done_at is null and tries < 3 and requested_at > now() - interval '3 days'
                              order by requested_at limit 10) p), '[]'::jsonb));
$fn$;
revoke all on function scout_sync_plan() from public, anon, authenticated;

-- ───────────────────────────── save pasted jobs (Claude sync)
-- p_items: one entry per pasted ref the sync opened with find_jobs "get":
--   {"ref", "job": data.marketplaceJobPosting, "client_record",
--    "preferred_locations", "preferred_qualifications"}   (copied unchanged)
-- or {"ref", "error": "<short reason>"} when the get failed.
create or replace function ingest_pasted_jobs(p_items jsonb) returns jsonb
  language plpgsql security definer set search_path = public as $fn$
declare
  v_sid     uuid := scout_pasted_search_id();
  v_item    jsonb;
  v_ref     text;
  v_m       jsonb;
  v_ct      jsonb;
  v_id      text;
  v_title   text;
  v_type    text;
  v_fixed   numeric;
  v_hmin    numeric;
  v_hmax    numeric;
  v_skills  text[];
  v_locs    jsonb;
  v_pay     text;
  v_details jsonb := '[]'::jsonb;
  v_saved   integer := 0;
  v_failed  integer := 0;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'ingest_pasted_jobs expects a JSON array';
  end if;
  if jsonb_array_length(p_items) > 20 then
    raise exception 'Too many jobs in one call, send at most 20';
  end if;

  for v_item in select e from jsonb_array_elements(p_items) e where jsonb_typeof(e) = 'object' loop
    v_ref := left(v_item->>'ref', 60);
    v_m := case when jsonb_typeof(v_item->'job') = 'object' then v_item->'job' end;
    v_id := left(v_m->>'id', 40);
    v_title := nullif(btrim(left(v_m#>>'{content,title}', 300)), '');

    if v_m is null or v_id !~ '^[0-9]+$' or v_title is null then
      update scout_pasted set tries = tries + 1,
             error = left(coalesce(v_item->>'error', 'Upwork didn’t return this job'), 300)
      where ref = v_ref;
      v_failed := v_failed + 1;
      continue;
    end if;

    v_ct := coalesce(v_m->'contractTerms', '{}'::jsonb);
    v_type := case upper(coalesce(v_ct->>'contractType', ''))
                when 'HOURLY' then 'hourly' when 'FIXED' then 'fixed' when 'FIXED_PRICE' then 'fixed' end;
    v_hmin := scout_jnum(coalesce(v_ct->'hourlyContractTerms', '{}'::jsonb), 'hourlyBudgetMin');
    v_hmax := scout_jnum(coalesce(v_ct->'hourlyContractTerms', '{}'::jsonb), 'hourlyBudgetMax');
    v_fixed := coalesce(
      scout_jnum(coalesce(v_ct#>'{fixedPriceContractTerms,amount}', '{}'::jsonb), 'rawValue', 'value', 'displayValue'),
      scout_jnum(coalesce(v_ct->'fixedPriceContractTerms', '{}'::jsonb), 'amount'));
    v_skills := array(
      select left(coalesce(e->>'prefLabel', e->>'preferredLabel', e->>'name', e #>> '{}'), 80)
      from jsonb_array_elements(case when jsonb_typeof(v_m#>'{classification,skills}') = 'array'
                                     then v_m#>'{classification,skills}' else '[]'::jsonb end) e
      limit 25);
    v_pay := upper(coalesce(v_m#>>'{clientCompanyPublic,paymentVerification,status}',
                            v_m#>>'{clientCompanyPublic,paymentVerificationStatus}', ''));

    insert into scout_jobs as t (
      upwork_id, ciphertext, title, description, url, job_type, fixed_budget, hourly_min, hourly_max,
      currency, experience_level, category, subcategory, duration_label, skills, client_country,
      client_total_spent, client_verified, published_at, last_seen_at, search_ids)
    values (
      v_id, '~02' || v_id, v_title,
      btrim(regexp_replace(left(coalesce(v_m#>>'{content,description}', ''), 5000),
                           '</?untrusted_participant_content>', '', 'g')),
      'https://www.upwork.com/jobs/~02' || v_id,
      v_type,
      case when v_type is distinct from 'hourly' and v_fixed > 0 then v_fixed end,
      case when v_type = 'hourly' and v_hmin > 0 then v_hmin end,
      case when v_type = 'hourly' and v_hmax > 0 then v_hmax end,
      'USD',
      case upper(coalesce(v_ct->>'experienceLevel', ''))
        when 'ENTRY_LEVEL' then 'ENTRY_LEVEL' when 'INTERMEDIATE' then 'INTERMEDIATE' when 'EXPERT' then 'EXPERT' end,
      left(v_m#>>'{classification,category,preferredLabel}', 120),
      left(v_m#>>'{classification,subCategory,preferredLabel}', 120),
      left(coalesce(v_ct#>>'{hourlyContractTerms,engagementDuration,label}',
                    v_ct#>>'{fixedPriceContractTerms,engagementDuration,label}'), 80),
      v_skills,
      scout_country_name(left(v_m#>>'{clientCompanyPublic,country,name}', 80)),
      coalesce(scout_jnum(coalesce(v_item->'client_record', '{}'::jsonb), 'spend_total'), 0),
      -- Job details carry no payment flag; a client who has spent money has a verified method.
      case when v_pay in ('VERIFIED', 'TRUE') then true
           when v_pay in ('NOT_VERIFIED', 'UNVERIFIED', 'FALSE') then false
           when scout_jnum(coalesce(v_item->'client_record', '{}'::jsonb), 'spend_total') > 0 then true end,
      coalesce(scout_try_ts(left(v_m->>'publishedDateTime', 40)), scout_try_ts(left(v_m->>'postedOn', 40)),
               scout_try_ts(left(v_m->>'createdDateTime', 40)), now()),
      now(),
      array[v_sid])
    on conflict (upwork_id) do update set
      title = excluded.title, description = excluded.description,
      client_verified = coalesce(excluded.client_verified, t.client_verified),
      last_seen_at = now(),
      search_ids = array(select distinct e from unnest(t.search_ids || excluded.search_ids) as e);

    -- Preferred freelancer locations: countries and regions as one list of names.
    v_locs := case jsonb_typeof(v_item->'preferred_locations')
      when 'object' then (
        select coalesce(jsonb_agg(x), '[]'::jsonb) from (
          select e as x from jsonb_array_elements(case when jsonb_typeof(v_item#>'{preferred_locations,countries}') = 'array'
                                                       then v_item#>'{preferred_locations,countries}' else '[]'::jsonb end) e
          union all
          select e from jsonb_array_elements(case when jsonb_typeof(v_item#>'{preferred_locations,regions}') = 'array'
                                                  then v_item#>'{preferred_locations,regions}' else '[]'::jsonb end) e) q)
      when 'array' then v_item->'preferred_locations'
      else '[]'::jsonb end;

    v_details := v_details || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'id', v_id,
      'client_record', v_item->'client_record',
      'job_activity', v_m#>'{activityStat,jobActivity}',
      'contractor_type', v_item#>>'{preferred_qualifications,contractor_type}',
      'preferred_locations', case when jsonb_array_length(v_locs) > 0 then v_locs end,
      'status', v_m#>>'{workFlowState,status}')));

    update scout_pasted set upwork_id = v_id, done_at = now(), error = null, tries = tries + 1
    where ref = v_ref or upwork_id = v_id;
    v_saved := v_saved + 1;
  end loop;

  if jsonb_array_length(v_details) > 0 then
    perform ingest_job_details(v_details);
  end if;

  return jsonb_build_object('received', jsonb_array_length(p_items), 'saved', v_saved, 'failed', v_failed);
end;
$fn$;
revoke all on function ingest_pasted_jobs(jsonb) from public, anon, authenticated;
