-- Qualix Bid Tracker — seed the team (run LAST, after schema.sql and scout.sql)
--
-- First create the three users in Supabase: Authentication → Users →
-- Add user → Create new user → enter the email, any password, and tick
-- "Auto Confirm User". Then run this file. It looks up each user's id by
-- email, so there's nothing to copy by hand. Edit names/emails if needed.

insert into profiles (id, email, full_name, initials, role)
select u.id, t.email, t.full_name, t.initials, t.role::user_role
from (values
  ('naveed@qualixsolutions.com', 'Naveed Ahmed',    'NA', 'super_admin'),
  ('abeer@qualixsolutions.com',  'Abeer Shah Khan', 'AK', 'team_lead'),
  ('usama@qualixsolutions.com',  'Syed Usama Ali',  'SU', 'bidder')
) as t(email, full_name, initials, role)
join auth.users u on lower(u.email) = t.email
on conflict (id) do update
  set email = excluded.email, full_name = excluded.full_name,
      initials = excluded.initials, role = excluded.role, active = true;

insert into targets (month, bidder_id, leads_target, connects_cap, revenue_target)
select 'default', id, 12, 420, 60000 from profiles where role = 'bidder'
on conflict (month, bidder_id) do nothing;

-- Check: should list all three people. If someone is missing, their
-- Authentication user doesn't exist yet (or the email differs).
select email, full_name, role from profiles order by role;
