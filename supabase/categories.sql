-- Upwork category filter for saved searches, and room for more searches.
--
-- Upwork's keyword search matches by meaning, so a query like "healthcare
-- software" also brings back lead-generation, legal and admin jobs. Scoping
-- the search to a category ("Web, Mobile & Software Dev") keeps only
-- development jobs. The sync copies the params unchanged, so adding
-- 'category' here is enough. Run after pasted.sql.

alter table scout_searches add column if not exists category text;

alter table scout_searches drop constraint if exists scout_searches_category_check;
alter table scout_searches add constraint scout_searches_category_check check (
  category is null or category in (
    'Web, Mobile & Software Dev', 'Data Science & Analytics', 'IT & Networking', 'Engineering & Architecture'
  )
);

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
    'pasted', coalesce((select jsonb_agg(ref order by requested_at)
                        from (select ref, requested_at from scout_pasted
                              where done_at is null and tries < 3 and requested_at > now() - interval '3 days'
                              order by requested_at limit 10) p), '[]'::jsonb));
$fn$;
