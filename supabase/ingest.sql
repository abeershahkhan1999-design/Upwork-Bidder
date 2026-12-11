-- Qualix Scout — push jobs straight into the database (run after scout.sql)
--
-- The hourly Claude task reads new jobs from Maaz Ali's Upwork account with
-- Claude's Upwork connector and hands the raw job objects to this function
-- through the Supabase connector:
--
--   select ingest_connector_jobs($tag$[ {...}, {...} ]$tag$::jsonb);
--
-- It is the SQL twin of parseConnectorJob() in src/lib/upwork.ts: it checks
-- every field, keeps only real www.upwork.com/jobs/ links, upserts into
-- scout_jobs (Realtime then pops new rows into every open feed) and logs a
-- scout_runs row for the "Last check" line. Only the database owner may call
-- it; the browser roles cannot.

create or replace function scout_try_ts(p text) returns timestamptz
  language plpgsql stable set search_path = public as $fn$
begin
  return p::timestamptz;
exception when others then
  return null;
end;
$fn$;
revoke all on function scout_try_ts(text) from public, anon, authenticated;

create or replace function ingest_connector_jobs(p_jobs jsonb, p_error text default null)
  returns jsonb
  language plpgsql security definer set search_path = public as $fn$
declare
  v_received integer := 0;
  v_saved    integer := 0;
  v_new      integer := 0;
begin
  if p_jobs is null or jsonb_typeof(p_jobs) <> 'array' then
    raise exception 'ingest_connector_jobs expects a JSON array of jobs';
  end if;
  v_received := jsonb_array_length(p_jobs);
  if v_received > 200 then
    raise exception 'Too many jobs in one call (%), send at most 200', v_received;
  end if;

  with raw as (
    select j,
           case when jsonb_typeof(j->'client') = 'object' then j->'client' else '{}'::jsonb end as c,
           coalesce(left(j->>'budget', 100), '') as budget,
           substring(left(j->>'url', 500) from '^https://www\.upwork\.com(/jobs/[^?#[:space:]]*)') as path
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
      left(s.c->>'country', 80) as client_country,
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
      coalesce(scout_try_ts(left(s.j->>'published_date', 40)),
               scout_try_ts(left(s.j->>'created_date', 40)), now()) as published_at
    from shaped s
    where s.id ~ '^[0-9]+$' and s.title is not null and s.path is not null
  ),
  dedup as (
    select distinct on (upwork_id) * from parsed order by upwork_id, published_at desc
  ),
  upserted as (
    insert into scout_jobs as t (
      upwork_id, ciphertext, title, description, url, job_type, fixed_budget, hourly_min, hourly_max,
      currency, experience_level, category, subcategory, duration_label, skills, total_applicants,
      proposals_tier, client_country, client_total_spent, client_total_hires, client_feedback,
      client_reviews, client_verified, published_at, last_seen_at)
    select upwork_id, ciphertext, title, description, url, job_type, fixed_budget, hourly_min, hourly_max,
      currency, experience_level, category, subcategory, duration_label, skills, total_applicants,
      proposals_tier, client_country, client_total_spent, client_total_hires, client_feedback,
      client_reviews, client_verified, published_at, now()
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
      client_total_spent = excluded.client_total_spent, client_total_hires = excluded.client_total_hires,
      client_feedback = excluded.client_feedback, client_reviews = excluded.client_reviews,
      client_verified = excluded.client_verified, last_seen_at = now()
    returning (xmax = 0) as inserted
  )
  select count(*), count(*) filter (where inserted) into v_saved, v_new from upserted;

  insert into scout_runs (trigger, finished_at, searches_run, jobs_fetched, jobs_new, error)
  values ('claude', now(), 1, v_received, v_new, left(p_error, 500));

  return jsonb_build_object('received', v_received, 'saved', v_saved, 'new', v_new,
                            'skipped', v_received - v_saved);
end;
$fn$;
revoke all on function ingest_connector_jobs(jsonb, text) from public, anon, authenticated;
