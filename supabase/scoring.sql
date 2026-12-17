-- Qualix Scout — scoring engine data (Must do / Post / Watch / Kill).
-- Run after searches.sql. Safe to run again.
--
-- The feed scores every job in the browser (src/lib/scoring.ts) from the
-- team's rules. Search results lack some of what the rules need (hire rate,
-- preferred freelancer locations, "independent freelancers only"), so after
-- each import the sync opens the newest jobs with find_jobs get and sends
-- those details to ingest_job_details().

-- ───────────────────────────── per-job client details
alter table scout_jobs
  add column if not exists invites_sent        integer,
  add column if not exists interviewing        integer,
  add column if not exists hired_on_job        integer,
  add column if not exists offers_on_job       integer,
  add column if not exists client_jobs_posted  integer,
  add column if not exists client_jobs_hired   integer,
  add column if not exists client_hire_rate    numeric,
  add column if not exists client_open_jobs    integer,
  add column if not exists client_hours        numeric,
  add column if not exists contractor_type     text,
  add column if not exists preferred_locations text,
  add column if not exists job_status          text,
  add column if not exists details_at          timestamptz,
  add column if not exists details_tries       smallint not null default 0;
create index if not exists scout_jobs_details_at on scout_jobs (details_at);

-- ───────────────────────────── scoring settings (Rules page)
-- Only the values the team changed; the rest fall back to the defaults in
-- src/lib/scoring.ts.
alter table scout_rules add column if not exists scoring jsonb not null default '{}';

-- ───────────────────────────── JSON helpers
-- First of the keys present in p as a whole number (number or numeric string).
create or replace function scout_jint(p jsonb, variadic keys text[]) returns integer
  language sql immutable set search_path = public as $fn$
  select case when jsonb_typeof(v) = 'number' then least(greatest((v #>> '{}')::numeric, 0), 100000000)::integer
              when jsonb_typeof(v) = 'string' and regexp_replace(v #>> '{}', '[$,\s%]', '', 'g') ~ '^[0-9]+(\.[0-9]+)?$'
                then least(regexp_replace(v #>> '{}', '[$,\s%]', '', 'g')::numeric, 100000000)::integer end
  from (select p -> k as v from unnest(keys) with ordinality as u(k, n)
        where jsonb_typeof(p) = 'object' and p ? k and jsonb_typeof(p -> k) in ('number', 'string')
        order by n limit 1) q;
$fn$;

-- Same, keeping decimals ("$1,250.50" → 1250.50).
create or replace function scout_jnum(p jsonb, variadic keys text[]) returns numeric
  language sql immutable set search_path = public as $fn$
  select case when jsonb_typeof(v) = 'number' then least(greatest((v #>> '{}')::numeric, 0), 1000000000)
              when jsonb_typeof(v) = 'string' and regexp_replace(v #>> '{}', '[$,\s%]', '', 'g') ~ '^[0-9]+(\.[0-9]+)?$'
                then least(regexp_replace(v #>> '{}', '[$,\s%]', '', 'g')::numeric, 1000000000) end
  from (select p -> k as v from unnest(keys) with ordinality as u(k, n)
        where jsonb_typeof(p) = 'object' and p ? k and jsonb_typeof(p -> k) in ('number', 'string')
        order by n limit 1) q;
$fn$;

-- ───────────────────────────── which jobs to open for details
-- Upwork refuses more than about 5 job opens at once, so the sync opens at
-- most 15 per run, in batches of 5: the newest jobs from the last 48 hours that the search data has not
-- already ruled out (unverified payment, tiny fixed price, low rating, more
-- than 10 invites, blocked country). Each job is tried at most 3 times.
create or replace function scout_details_pick(p_limit integer default 15) returns jsonb
  language plpgsql security definer set search_path = public as $fn$
declare
  v_blocked text[];
  v_out     jsonb;
begin
  select coalesce((select array_agg(lower(btrim(c))) from unnest(r.blocked_countries) c), '{}')
    into v_blocked from scout_rules r where r.id = 1;
  v_blocked := coalesce(v_blocked, '{}');

  with pick as (
    select upwork_id from scout_jobs
    where details_at is null and details_tries < 3 and search_ids <> '{}'
      and published_at > now() - interval '48 hours'
      and not (lower(coalesce(client_country, '')) = any (v_blocked))
      and client_verified is not false
      and (job_type = 'hourly' or fixed_budget is null or fixed_budget >= 500)
      and (client_feedback is null or coalesce(client_reviews, 0) = 0 or client_feedback >= 3)
      and (invites_sent is null or invites_sent <= 10)
      and coalesce(hired_on_job, 0) = 0
    order by details_tries, published_at desc
    limit greatest(1, least(p_limit, 20))
  ), bumped as (
    update scout_jobs t set details_tries = t.details_tries + 1
    from pick where t.upwork_id = pick.upwork_id
    returning t.upwork_id, t.published_at
  )
  select coalesce(jsonb_agg(upwork_id order by published_at desc), '[]'::jsonb) into v_out from bumped;
  return v_out;
end;
$fn$;
revoke all on function scout_details_pick(integer) from public, anon, authenticated;

-- ───────────────────────────── import (search results)
-- p_jobs: find_jobs results, each with "search_ids": [ids of the searches
--   that returned it]. A job the portal already has may be sent as just
--   {"id": "...", "search_ids": [...]} to tag it with more searches.
-- p_searches_run: the searches that ran without error (marks them synced).
drop function if exists ingest_connector_jobs(jsonb, text);
create or replace function ingest_connector_jobs(p_jobs jsonb, p_error text default null,
                                                 p_searches_run uuid[] default null)
  returns jsonb
  language plpgsql security definer set search_path = public as $fn$
declare
  v_received integer := 0;
  v_saved    integer := 0;
  v_new      integer := 0;
  v_tagged   integer := 0;
  v_exclude  text[];
  v_blocked  text[];
  v_skip     boolean;
  v_details  jsonb;
begin
  if p_jobs is null or jsonb_typeof(p_jobs) <> 'array' then
    raise exception 'ingest_connector_jobs expects a JSON array of jobs';
  end if;
  v_received := jsonb_array_length(p_jobs);
  if v_received > 300 then
    raise exception 'Too many jobs in one call (%), send at most 300', v_received;
  end if;

  select coalesce(r.exclude_keywords, '{}'),
         coalesce((select array_agg(lower(btrim(c))) from unnest(r.blocked_countries) c), '{}'),
         coalesce(r.skip_blocked_on_import, false)
    into v_exclude, v_blocked, v_skip
  from scout_rules r where r.id = 1;
  v_exclude := coalesce(v_exclude, '{}');
  v_blocked := coalesce(v_blocked, '{}');
  v_skip := coalesce(v_skip, false);

  -- Tag-only entries: jobs already saved that more searches found.
  with tags as (
    select left(j->>'id', 40) as id,
           array(select distinct u from (
                   select case when x ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                               then x::uuid end as u
                   from jsonb_array_elements_text(case when jsonb_typeof(j->'search_ids') = 'array'
                                                       then j->'search_ids' else '[]'::jsonb end) as x) q
                 where u in (select id from scout_searches)) as sids
    from jsonb_array_elements(p_jobs) as j
    where jsonb_typeof(j) = 'object' and nullif(btrim(j->>'title'), '') is null
  ),
  upd as (
    update scout_jobs t set search_ids = array(select distinct e from unnest(t.search_ids || tags.sids) as e)
    from tags
    where t.upwork_id = tags.id and cardinality(tags.sids) > 0 and not (tags.sids <@ t.search_ids)
    returning 1
  )
  select count(*) into v_tagged from upd;

  with raw as (
    select j,
           case when jsonb_typeof(j->'client') = 'object' then j->'client' else '{}'::jsonb end as c,
           case when jsonb_typeof(j->'job_activity') = 'object' then j->'job_activity' else '{}'::jsonb end as ja,
           coalesce(left(j->>'budget', 100), '') as budget,
           substring(left(j->>'url', 500) from '^https://www\.upwork\.com(/jobs/[^?#[:space:]]*)') as path,
           array(select distinct u from (
                   select case when x ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                               then x::uuid end as u
                   from jsonb_array_elements_text(case when jsonb_typeof(j->'search_ids') = 'array'
                                                       then j->'search_ids' else '[]'::jsonb end) as x) q
                 where u in (select id from scout_searches)) as sids
    from jsonb_array_elements(p_jobs) as j
    where jsonb_typeof(j) = 'object'
  ),
  shaped as (
    select r.*,
           left(r.j->>'id', 40) as id,
           nullif(btrim(left(r.j->>'title', 300)), '') as title,
           array(select replace(m[1], ',', '')::numeric
                 from regexp_matches(r.budget, '([0-9][0-9,]*(?:\.[0-9]+)?)', 'g') as m) as amounts,
           case
             when r.j->>'job_type' in ('hourly', 'fixed') then r.j->>'job_type'
             when r.budget like '%/hr%' then 'hourly'
           end as jtype
    from raw r
  ),
  parsed as (
    select
      s.id as upwork_id,
      s.sids,
      coalesce(substring(s.path from '~0[0-9A-Za-z]+'), '~02' || s.id) as ciphertext,
      s.title,
      btrim(regexp_replace(left(coalesce(s.j->>'description', s.j->>'description_snippet', ''), 5000),
                           '</?untrusted_participant_content>', '', 'g')) as description,
      'https://www.upwork.com' || s.path as url,
      s.jtype as job_type,
      case when s.jtype is distinct from 'hourly' and s.amounts[1] > 0 then s.amounts[1] end as fixed_budget,
      case when s.jtype = 'hourly' and s.amounts[1] > 0 then s.amounts[1] end as hourly_min,
      case when s.jtype = 'hourly' and s.amounts[2] > 0 then s.amounts[2] end as hourly_max,
      case when cardinality(s.amounts) > 0 then 'USD' end as currency,
      case lower(coalesce(s.j->>'experience_level', ''))
        when 'entry level' then 'ENTRY_LEVEL'
        when 'entry_level' then 'ENTRY_LEVEL'
        when 'intermediate' then 'INTERMEDIATE'
        when 'expert' then 'EXPERT'
      end as experience_level,
      left(s.j->>'category', 120) as category,
      left(s.j->>'subcategory', 120) as subcategory,
      left(s.j->>'duration', 80) as duration_label,
      case when jsonb_typeof(s.j->'skills') = 'array' then
        array(select left(e #>> '{}', 80) from jsonb_array_elements(s.j->'skills') with ordinality as t(e, n)
              where jsonb_typeof(e) = 'string' and btrim(e #>> '{}') <> '' order by n limit 25)
      else '{}'::text[] end as skills,
      case when jsonb_typeof(s.j->'proposal_count') = 'number'
           then greatest(0, (s.j->>'proposal_count')::numeric)::integer end as total_applicants,
      left(s.j->>'proposals_tier', 40) as proposals_tier,
      scout_country_name(left(s.c->>'country', 80)) as client_country,
      coalesce(case
        when jsonb_typeof(s.c->'total_spent') = 'number' then nullif(greatest((s.c->>'total_spent')::numeric, 0), 0)
        when jsonb_typeof(s.c->'total_spent') = 'string'
             and regexp_replace(s.c->>'total_spent', '[^0-9.]', '', 'g') ~ '^[0-9]+(\.[0-9]+)?$'
          then nullif(regexp_replace(s.c->>'total_spent', '[^0-9.]', '', 'g')::numeric, 0)
      end, 0) as client_total_spent,
      case when jsonb_typeof(s.c->'total_hires') = 'number'
           then greatest(0, (s.c->>'total_hires')::numeric)::integer end as client_total_hires,
      case when jsonb_typeof(s.c->'rating') = 'number'
           then least(5, greatest(0, (s.c->>'rating')::numeric)) end as client_feedback,
      case when jsonb_typeof(s.c->'total_reviews') = 'number'
           then greatest(0, (s.c->>'total_reviews')::numeric)::integer end as client_reviews,
      case when s.c->>'verification_status' is not null
           then s.c->>'verification_status' = 'VERIFIED' end as client_verified,
      scout_jint(s.ja, 'invites_sent', 'invitesSent') as invites_sent,
      scout_jint(s.ja, 'total_invited_to_interview', 'totalInvitedToInterview', 'interviewing') as interviewing,
      scout_jint(s.ja, 'total_hired', 'totalHired') as hired_on_job,
      scout_jint(s.ja, 'total_offered', 'totalOffered') as offers_on_job,
      scout_jint(s.c, 'total_posted_jobs', 'jobs_posted') as client_jobs_posted,
      coalesce(scout_try_ts(left(s.j->>'published_date', 40)),
               scout_try_ts(left(s.j->>'created_date', 40)), now()) as published_at
    from shaped s
    where s.id ~ '^[0-9]+$' and s.title is not null and s.path is not null
  ),
  ruled as (
    -- Drop a search's tag when the job hits that search's "exclude" words.
    select p.*,
           array(select u.sid from unnest(p.sids) as u(sid)
                 join scout_searches ss on ss.id = u.sid
                 where not exists (
                   select 1 from unnest(string_to_array(coalesce(ss.exclude_terms, ''), ',')) as term
                   where btrim(term) <> ''
                     and position(lower(btrim(term)) in lower(p.title || ' ' || p.description)) > 0)) as kept_sids
    from parsed p
  ),
  dedup as (
    select distinct on (upwork_id) * from ruled
    where (cardinality(sids) = 0 or cardinality(kept_sids) > 0)
      and not exists (select 1 from unnest(v_exclude) as k
                      where btrim(k) <> '' and position(lower(btrim(k)) in lower(title || ' ' || description)) > 0)
      and not (v_skip and lower(coalesce(client_country, '')) = any (v_blocked))
    order by upwork_id, published_at desc
  ),
  upserted as (
    insert into scout_jobs as t (
      upwork_id, ciphertext, title, description, url, job_type, fixed_budget, hourly_min, hourly_max,
      currency, experience_level, category, subcategory, duration_label, skills, total_applicants,
      proposals_tier, client_country, client_total_spent, client_total_hires, client_feedback,
      client_reviews, client_verified, invites_sent, interviewing, hired_on_job, offers_on_job,
      client_jobs_posted, published_at, last_seen_at, search_ids)
    select upwork_id, ciphertext, title, description, url, job_type, fixed_budget, hourly_min, hourly_max,
      currency, experience_level, category, subcategory, duration_label, skills, total_applicants,
      proposals_tier, client_country, client_total_spent, client_total_hires, client_feedback,
      client_reviews, client_verified, invites_sent, interviewing, hired_on_job, offers_on_job,
      client_jobs_posted, published_at, now(), kept_sids
    from dedup
    order by published_at  -- oldest first, so realtime delivers them in posting order
    on conflict (upwork_id) do update set
      title = excluded.title, description = excluded.description, url = excluded.url,
      job_type = excluded.job_type, fixed_budget = excluded.fixed_budget,
      hourly_min = excluded.hourly_min, hourly_max = excluded.hourly_max, currency = excluded.currency,
      experience_level = excluded.experience_level, category = excluded.category,
      subcategory = excluded.subcategory, duration_label = excluded.duration_label,
      skills = excluded.skills, total_applicants = excluded.total_applicants,
      proposals_tier = excluded.proposals_tier, client_country = excluded.client_country,
      client_total_spent = excluded.client_total_spent, client_total_hires = coalesce(excluded.client_total_hires, t.client_total_hires),
      client_feedback = excluded.client_feedback, client_reviews = excluded.client_reviews,
      client_verified = excluded.client_verified,
      invites_sent = coalesce(excluded.invites_sent, t.invites_sent),
      interviewing = coalesce(excluded.interviewing, t.interviewing),
      hired_on_job = coalesce(excluded.hired_on_job, t.hired_on_job),
      offers_on_job = coalesce(excluded.offers_on_job, t.offers_on_job),
      client_jobs_posted = coalesce(t.client_jobs_posted, excluded.client_jobs_posted),
      last_seen_at = now(),
      search_ids = array(select distinct e from unnest(t.search_ids || excluded.search_ids) as e)
    returning (xmax = 0) as inserted
  )
  select count(*), count(*) filter (where inserted) into v_saved, v_new from upserted;

  if p_error is null and p_searches_run is not null then
    update scout_searches set synced_at = now() where id = any (p_searches_run);
  end if;

  insert into scout_runs (trigger, finished_at, searches_run, jobs_fetched, jobs_new, error)
  values ('claude', now(), coalesce(cardinality(p_searches_run), 0), v_received, v_new, left(p_error, 500));

  -- Jobs the sync should open next for client details (scout_details_pick).
  v_details := scout_details_pick();

  return jsonb_build_object('received', v_received, 'saved', v_saved, 'new', v_new,
                            'tagged', v_tagged, 'skipped', v_received - v_saved - v_tagged,
                            'need_details', v_details);
end;
$fn$;
revoke all on function ingest_connector_jobs(jsonb, text, uuid[]) from public, anon, authenticated;

-- ───────────────────────────── import (job details)
-- p_details: one entry per job the sync opened with find_jobs get:
--   {"id", "client_record": {...}, "job_activity": {...},
--    "contractor_type", "preferred_locations", "status"}
-- Only fills in the detail columns; never creates jobs.
create or replace function ingest_job_details(p_details jsonb) returns jsonb
  language plpgsql security definer set search_path = public as $fn$
declare
  v_updated integer := 0;
begin
  if p_details is null or jsonb_typeof(p_details) <> 'array' then
    raise exception 'ingest_job_details expects a JSON array';
  end if;
  if jsonb_array_length(p_details) > 50 then
    raise exception 'Too many jobs in one call, send at most 50';
  end if;

  with raw as (
    select left(j->>'id', 40) as id,
           case when jsonb_typeof(j->'client_record') = 'object' then j->'client_record' else '{}'::jsonb end as cr,
           case when jsonb_typeof(j->'job_activity') = 'object' then j->'job_activity' else '{}'::jsonb end as ja,
           j
    from jsonb_array_elements(p_details) as j
    where jsonb_typeof(j) = 'object'
  ),
  shaped as (
    select r.id,
           scout_jint(r.cr, 'jobs_posted', 'total_posted_jobs') as posted,
           scout_jint(r.cr, 'jobs_with_hires') as with_hires,
           scout_jint(r.cr, 'hires', 'total_hires', 'contracts_total') as hires,
           scout_jnum(r.cr, 'hire_rate_percent', 'hire_rate') as rate,
           scout_jint(r.cr, 'open_jobs') as open_jobs,
           scout_jnum(r.cr, 'hours_total') as hours,
           scout_jnum(r.cr, 'spend_total', 'total_spent') as spent,
           scout_jnum(r.cr, 'feedback_score') as score,
           scout_jint(r.cr, 'feedback_count') as reviews,
           scout_jint(r.ja, 'invitesSent', 'invites_sent') as invites,
           scout_jint(r.ja, 'totalInvitedToInterview', 'total_invited_to_interview') as interviewing,
           scout_jint(r.ja, 'totalHired', 'total_hired') as hired,
           scout_jint(r.ja, 'totalOffered', 'total_offered') as offered,
           nullif(btrim(left(r.j->>'contractor_type', 80)), '') as contractor_type,
           nullif(btrim(left(case jsonb_typeof(r.j->'preferred_locations')
                               when 'array' then (select string_agg(coalesce(e->>'name', e #>> '{}'), ', ')
                                                  from jsonb_array_elements(r.j->'preferred_locations') e)
                               when 'string' then r.j->>'preferred_locations'
                             end, 300)), '') as locations,
           nullif(upper(btrim(left(r.j->>'status', 30))), '') as status
    from raw r
    where r.id ~ '^[0-9]+$'
  ),
  upd as (
    update scout_jobs t set
      client_jobs_posted  = coalesce(s.posted, t.client_jobs_posted),
      client_jobs_hired   = coalesce(s.with_hires, t.client_jobs_hired),
      client_total_hires  = coalesce(s.hires, t.client_total_hires),
      client_hire_rate    = coalesce(case when s.rate is not null then least(s.rate, 100) end,
                                     case when s.posted > 0 then least(100, round(100.0 * coalesce(s.with_hires, 0) / s.posted)) end),
      client_open_jobs    = coalesce(s.open_jobs, t.client_open_jobs),
      client_hours        = coalesce(s.hours, t.client_hours),
      client_total_spent  = coalesce(nullif(s.spent, 0), t.client_total_spent),
      client_feedback     = coalesce(case when s.reviews > 0 and s.score is not null then least(5, s.score) end,
                                     t.client_feedback),
      client_reviews      = coalesce(s.reviews, t.client_reviews),
      invites_sent        = coalesce(s.invites, t.invites_sent),
      interviewing        = coalesce(s.interviewing, t.interviewing),
      hired_on_job        = coalesce(s.hired, t.hired_on_job),
      offers_on_job       = coalesce(s.offered, t.offers_on_job),
      contractor_type     = s.contractor_type,
      preferred_locations = s.locations,
      job_status          = coalesce(s.status, t.job_status),
      details_at          = now()
    from shaped s
    where t.upwork_id = s.id
    returning 1
  )
  select count(*) into v_updated from upd;

  return jsonb_build_object('received', jsonb_array_length(p_details), 'updated', v_updated);
end;
$fn$;
revoke all on function ingest_job_details(jsonb) from public, anon, authenticated;
