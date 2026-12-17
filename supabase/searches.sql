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
alter table scout_searches add column if not exists client_location text;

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
             'location', nullif(btrim(client_location), ''),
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

-- ───────────────────────────── import
-- ingest_connector_jobs() now lives in scoring.sql (run that file after this one).

