-- Qualix Scout — jobs from saved searches, editable Rules, tab filters.
-- Run after opened.sql. Safe to run again.
--
-- The Claude sync task now runs every active saved search (Searching page)
-- instead of one whole category, tags each job with the searches that found
-- it, and applies the Rules page settings on import.

-- ───────────────────────────── per-search sync bookkeeping
-- Last time this search ran in a successful sync. A new search (null) or the
-- first sync of the day reads back up to 24 hours, so nothing posted
-- overnight is missed.
alter table scout_searches add column if not exists synced_at timestamptz;

-- ───────────────────────────── Rules (one row, edited on the Rules page)
create table if not exists scout_rules (
  id                      smallint primary key default 1 check (id = 1),
  -- "Highest paying" tab: fixed-price jobs at or above the first slab; the
  -- other slabs are the band chips ($4k–10k, $10k–25k, $25k+).
  high_pay_slabs          integer[] not null default '{4000,10000,25000}',
  -- "Business" tab: jobs whose title or description mentions one of these.
  business_keywords       text[] not null default '{business}',
  -- Client countries that are never imported and never shown in any tab.
  blocked_countries       text[] not null default '{India,Pakistan,Bangladesh,Nepal,"Sri Lanka",Afghanistan,Nigeria,Kenya,Ghana,Ethiopia,Uganda,Tanzania,Egypt,Algeria,Morocco,Tunisia,Cameroon,Zimbabwe,Zambia,Malawi,Philippines,Indonesia,Vietnam,Cambodia,Myanmar,Laos,Yemen,Sudan,Haiti}',
  skip_blocked_on_import  boolean not null default true,  -- always on (Rules page)
  -- Jobs whose title or description contains any of these are never imported.
  exclude_keywords        text[] not null default '{}',
  updated_by              uuid references profiles (id),
  updated_at              timestamptz not null default now()
);
insert into scout_rules (id) values (1) on conflict (id) do nothing;
alter table scout_rules alter column skip_blocked_on_import set default true;
update scout_rules set skip_blocked_on_import = true where id = 1;
alter table scout_rules enable row level security;
drop policy if exists read_scout_rules on scout_rules;
drop policy if exists write_scout_rules on scout_rules;
create policy read_scout_rules on scout_rules for select using (auth.uid() is not null);
create policy write_scout_rules on scout_rules for update
  using (current_role_of() in ('super_admin','team_lead'))
  with check (current_role_of() in ('super_admin','team_lead'));

-- ───────────────────────────── country codes → names
-- Upwork sometimes sends ISO-3 codes (IND, USA) instead of names.
create or replace function scout_country_name(p text) returns text
  language sql immutable set search_path = public as $fn$
  select case upper(btrim(p))
    when 'USA' then 'United States' when 'GBR' then 'United Kingdom' when 'CAN' then 'Canada'
    when 'AUS' then 'Australia' when 'NZL' then 'New Zealand' when 'IRL' then 'Ireland'
    when 'DEU' then 'Germany' when 'FRA' then 'France' when 'NLD' then 'Netherlands'
    when 'BEL' then 'Belgium' when 'CHE' then 'Switzerland' when 'AUT' then 'Austria'
    when 'SWE' then 'Sweden' when 'NOR' then 'Norway' when 'DNK' then 'Denmark'
    when 'FIN' then 'Finland' when 'ESP' then 'Spain' when 'PRT' then 'Portugal'
    when 'ITA' then 'Italy' when 'POL' then 'Poland' when 'CZE' then 'Czech Republic'
    when 'ROU' then 'Romania' when 'UKR' then 'Ukraine' when 'ISR' then 'Israel'
    when 'ARE' then 'United Arab Emirates' when 'SAU' then 'Saudi Arabia' when 'QAT' then 'Qatar'
    when 'KWT' then 'Kuwait' when 'OMN' then 'Oman' when 'BHR' then 'Bahrain'
    when 'SGP' then 'Singapore' when 'MYS' then 'Malaysia' when 'HKG' then 'Hong Kong'
    when 'JPN' then 'Japan' when 'KOR' then 'South Korea' when 'CHN' then 'China'
    when 'TWN' then 'Taiwan' when 'THA' then 'Thailand' when 'IND' then 'India'
    when 'PAK' then 'Pakistan' when 'BGD' then 'Bangladesh' when 'NPL' then 'Nepal'
    when 'LKA' then 'Sri Lanka' when 'AFG' then 'Afghanistan' when 'NGA' then 'Nigeria'
    when 'KEN' then 'Kenya' when 'GHA' then 'Ghana' when 'ETH' then 'Ethiopia'
    when 'UGA' then 'Uganda' when 'TZA' then 'Tanzania' when 'EGY' then 'Egypt'
    when 'DZA' then 'Algeria' when 'MAR' then 'Morocco' when 'TUN' then 'Tunisia'
    when 'CMR' then 'Cameroon' when 'ZWE' then 'Zimbabwe' when 'ZMB' then 'Zambia'
    when 'MWI' then 'Malawi' when 'ZAF' then 'South Africa' when 'PHL' then 'Philippines'
    when 'IDN' then 'Indonesia' when 'VNM' then 'Vietnam' when 'VIET NAM' then 'Vietnam'
    when 'KHM' then 'Cambodia' when 'MMR' then 'Myanmar' when 'LAO' then 'Laos'
    when 'YEM' then 'Yemen' when 'SDN' then 'Sudan' when 'HTI' then 'Haiti'
    when 'PSE' then 'Palestinian Territories' when 'BRA' then 'Brazil' when 'ARG' then 'Argentina'
    when 'CHL' then 'Chile' when 'MEX' then 'Mexico' when 'COL' then 'Colombia'
    when 'PER' then 'Peru' when 'TUR' then 'Turkey' when 'GRC' then 'Greece'
    when 'HUN' then 'Hungary' when 'BGR' then 'Bulgaria' when 'SRB' then 'Serbia'
    when 'HRV' then 'Croatia' when 'SVN' then 'Slovenia' when 'EST' then 'Estonia'
    when 'LVA' then 'Latvia' when 'LTU' then 'Lithuania' when 'GEO' then 'Georgia'
    when 'LUX' then 'Luxembourg' when 'ISL' then 'Iceland' when 'CYP' then 'Cyprus'
    when 'MLT' then 'Malta' when 'PRI' then 'Puerto Rico'
    else nullif(btrim(p), '')
  end;
$fn$;
update scout_jobs set client_country = scout_country_name(client_country)
where client_country is distinct from scout_country_name(client_country);

-- ───────────────────────────── what the sync task should search
-- One entry per active saved search, with ready-made find_jobs params and
-- the time to search back to; known_ids are jobs already saved in that window.
drop function if exists scout_sync_plan();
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
             'sort', 'recency',
             'limit', 10)) as params
    from scout_searches
    where active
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
                             and published_at >= (select min(start) from s) - interval '5 minutes'), '[]'::jsonb));
$fn$;
revoke all on function scout_sync_plan() from public, anon, authenticated;

-- ───────────────────────────── import, now search-aware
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
      client_reviews, client_verified, published_at, last_seen_at, search_ids)
    select upwork_id, ciphertext, title, description, url, job_type, fixed_budget, hourly_min, hourly_max,
      currency, experience_level, category, subcategory, duration_label, skills, total_applicants,
      proposals_tier, client_country, client_total_spent, client_total_hires, client_feedback,
      client_reviews, client_verified, published_at, now(), kept_sids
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
      client_verified = excluded.client_verified, last_seen_at = now(),
      search_ids = array(select distinct e from unnest(t.search_ids || excluded.search_ids) as e)
    returning (xmax = 0) as inserted
  )
  select count(*), count(*) filter (where inserted) into v_saved, v_new from upserted;

  if p_error is null and p_searches_run is not null then
    update scout_searches set synced_at = now() where id = any (p_searches_run);
  end if;

  insert into scout_runs (trigger, finished_at, searches_run, jobs_fetched, jobs_new, error)
  values ('claude', now(), coalesce(cardinality(p_searches_run), 0), v_received, v_new, left(p_error, 500));

  return jsonb_build_object('received', v_received, 'saved', v_saved, 'new', v_new,
                            'tagged', v_tagged, 'skipped', v_received - v_saved - v_tagged);
end;
$fn$;
revoke all on function ingest_connector_jobs(jsonb, text, uuid[]) from public, anon, authenticated;
