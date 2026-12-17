-- Faster sync: smaller payloads from the scheduled Claude sync.
--
-- The sync writes every job it sends out as JSON, so each character costs
-- time. Two savings:
--   * "url" is optional for ingest_connector_jobs: Upwork links carry long
--     tracking parameters, and the link can be rebuilt from the job id.
--   * scout_sync_plan() returns "skip_countries" (blocked client countries,
--     as names and three-letter codes) so the sync drops those jobs instead
--     of sending them; the import would discard them anyway.
-- Run after categories.sql.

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
           -- The link is optional: without one, build it from the numeric id.
           coalesce(substring(left(j->>'url', 500) from '^https://www\.upwork\.com(/jobs/[^?#[:space:]]*)'),
                    '/jobs/~02' || (j->>'id')) as path,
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

create or replace function scout_sync_plan() returns jsonb
  language sql stable set search_path = public as $fn$
  with s as (
    select id, name, created_at,
           greatest(now() - interval '24 hours',
                    coalesce(synced_at - interval '15 minutes', now() - interval '24 hours')) as start,
           jsonb_strip_nulls(jsonb_build_object(
             'query', nullif(btrim(query), ''),
             'skills', (select jsonb_agg(btrim(x)) from unnest(string_to_array(skills, ',')) as x where btrim(x) <> ''),
             'category', nullif(btrim(category), ''),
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
    limit 16
  )
  select jsonb_build_object(
    'searches', coalesce((select jsonb_agg(jsonb_build_object(
                  'search_id', id, 'name', name,
                  'start', to_char(start at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                  'params', params) order by created_at) from s), '[]'::jsonb),
    'known_ids', coalesce((select jsonb_agg(upwork_id order by published_at desc) from scout_jobs
                           where search_ids <> '{}'
                             and published_at >= (select min(start) from s) - interval '5 minutes'), '[]'::jsonb),
    -- Client countries the portal never shows (Rules page), as names and as
    -- the three-letter codes Upwork search uses, so the sync can drop those
    -- jobs before sending them.
    'skip_countries', coalesce((
      select jsonb_agg(distinct x) from (
        select btrim(c) as x from scout_rules r, unnest(r.blocked_countries) c where r.id = 1 and r.skip_blocked_on_import
        union
        select code from unnest(array['USA','GBR','CAN','AUS','NZL','IRL','DEU','FRA','NLD','BEL','CHE','AUT','SWE','NOR','DNK','FIN','ESP','PRT','ITA','POL','CZE','ROU','UKR','ISR','ARE','SAU','QAT','KWT','OMN','BHR','SGP','MYS','HKG','JPN','KOR','CHN','TWN','THA','IND','PAK','BGD','NPL','LKA','AFG','NGA','KEN','GHA','ETH','UGA','TZA','EGY','DZA','MAR','TUN','CMR','ZWE','ZMB','MWI','ZAF','PHL','IDN','VNM','KHM','MMR','LAO','YEM','SDN','HTI','PSE','BRA','ARG','CHL','MEX','COL','PER','TUR','GRC','HUN','BGR','SRB','HRV','SVN','EST','LVA','LTU','GEO','LUX','ISL','CYP','MLT','PRI']) as code
        where scout_country_name(code) in (select btrim(c) from scout_rules r, unnest(r.blocked_countries) c
                                           where r.id = 1 and r.skip_blocked_on_import)
      ) q), '[]'::jsonb),
    'pasted', coalesce((select jsonb_agg(ref order by requested_at)
                        from (select ref, requested_at from scout_pasted
                              where done_at is null and tries < 3 and requested_at > now() - interval '3 days'
                              order by requested_at limit 10) p), '[]'::jsonb));
$fn$;
