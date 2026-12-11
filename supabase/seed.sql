-- Qualix Bid Tracker — seed the team (run LAST, after schema.sql and scout.sql)
--
-- First create the users in Supabase: Authentication → Users →
-- Add user → Create new user → enter the email, any password, and tick
-- "Auto Confirm User". Then run this file. It looks up each user's id by
-- email, so there's nothing to copy by hand. Edit names/emails if needed.

insert into profiles (id, email, full_name, initials, role)
select u.id, t.email, t.full_name, t.initials, t.role::user_role
from (values
  ('abeerqualix@outlook.com', 'Abeer Shah Khan', 'AK', 'super_admin'),
  ('usama@qualixcorp.com',    'Syed Usama Ali',  'SU', 'bidder')
  -- add more people here, e.g. ('name@example.com', 'Full Name', 'FN', 'team_lead')
) as t(email, full_name, initials, role)
join auth.users u on lower(u.email) = t.email
on conflict (id) do update
  set email = excluded.email, full_name = excluded.full_name,
      initials = excluded.initials, role = excluded.role, active = true;

insert into targets (month, bidder_id, leads_target, connects_cap, revenue_target)
select 'default', id, 12, 420, 60000 from profiles where role = 'bidder'
on conflict (month, bidder_id) do nothing;

-- Check: should list everyone. If someone is missing, their
-- Authentication user doesn't exist yet (or the email differs).
select email, full_name, role from profiles order by role;
