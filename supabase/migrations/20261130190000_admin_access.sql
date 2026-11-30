-- Operator (admin) access to the shared sourcing backend.
--
-- Adds two things:
--   1. `admin_users`: an allowlist of Supabase Auth user ids allowed to read the internal tables and
--      manage submitted companies. The table ships EMPTY: the operator inserts their own row by hand
--      (Supabase → SQL editor), so no identity ever lives in this repo. See docs/backend/admin-access.md.
--   2. `submitted_companies`: careers pages added by an admin for the hosted worker to crawl, on top of
--      the shared directory sources. The worker (service role) reads the `active` rows as a lead source
--      (src/backend/submitted-companies-source.ts), so they flow through the same ATS resolution and
--      land in the public `postings` feed.
--
-- Access model (RLS):
--   - anon (the key every feed client ships) is unchanged: it can read postings/companies and nothing
--     else. It can't read admin_users, submitted_companies or scans.
--   - authenticated users who are NOT in admin_users get nothing (no policy matches).
--   - authenticated admins can read companies/postings/scans and manage submitted_companies.
--   - the worker uses the service role, which bypasses RLS.
--
-- Idempotent (`if not exists` / `drop policy if exists` / `create or replace`) like the other
-- migrations, so replaying it is safe.

create table if not exists admin_users (
  user_id uuid primary key,
  note text,
  created_at timestamptz not null default now()
);
alter table admin_users enable row level security;

-- A signed-in user may see only their own allowlist row, which is all `is_feed_admin()` needs. There is
-- no write policy: rows are added by hand with the service role / SQL editor, never over the API.
drop policy if exists "users read own admin row" on admin_users;
create policy "users read own admin row" on admin_users
  for select to authenticated using (user_id = (select auth.uid()));

-- SECURITY INVOKER (the default) on purpose: it runs as the caller, so it can only ever see the
-- caller's own admin_users row through the policy above. For anon (auth.uid() is null) it's false.
create or replace function public.is_feed_admin()
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (select 1 from public.admin_users where user_id = (select auth.uid()));
$$;

create table if not exists submitted_companies (
  careers_url text primary key check (careers_url ~* '^https?://'),
  name text not null check (length(btrim(name)) > 0),
  -- 'active' rows are crawled; 'paused' keeps the entry without crawling it (a soft off-switch).
  status text not null default 'active' check (status in ('active', 'paused')),
  added_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists submitted_companies_status_idx on submitted_companies (status);
alter table submitted_companies enable row level security;

drop policy if exists "admins read submitted companies" on submitted_companies;
create policy "admins read submitted companies" on submitted_companies
  for select to authenticated using ((select public.is_feed_admin()));
drop policy if exists "admins add submitted companies" on submitted_companies;
create policy "admins add submitted companies" on submitted_companies
  for insert to authenticated with check ((select public.is_feed_admin()));
drop policy if exists "admins update submitted companies" on submitted_companies;
create policy "admins update submitted companies" on submitted_companies
  for update to authenticated
  using ((select public.is_feed_admin())) with check ((select public.is_feed_admin()));
drop policy if exists "admins delete submitted companies" on submitted_companies;
create policy "admins delete submitted companies" on submitted_companies
  for delete to authenticated using ((select public.is_feed_admin()));

-- The existing anon read policies are `to anon` only, so a signed-in admin (role `authenticated`)
-- needs its own. `scans` gets its first read policy here, admin-only.
drop policy if exists "admins read companies" on companies;
create policy "admins read companies" on companies
  for select to authenticated using ((select public.is_feed_admin()));
drop policy if exists "admins read postings" on postings;
create policy "admins read postings" on postings
  for select to authenticated using ((select public.is_feed_admin()));
drop policy if exists "admins read scans" on scans;
create policy "admins read scans" on scans
  for select to authenticated using ((select public.is_feed_admin()));

-- One row per known company with its live-posting count and, when an admin added it, its submission
-- status: what the admin app lists. `security_invoker` makes the view run with the caller's
-- privileges, so the RLS policies above still apply (admins only; anon is also revoked below).
create or replace view admin_company_overview with (security_invoker = true) as
select
  c.careers_url,
  c.name,
  c.id as company_id,
  c.first_seen_scan,
  c.last_seen_scan,
  c.last_seen_at,
  (
    select count(*) from postings p where p.company_id = c.id and p.expired_at is null
  ) as open_postings,
  s.status as submitted_status
from companies c
left join submitted_companies s on s.careers_url = c.careers_url;

-- Explicit table grants, so this doesn't depend on the project's default privileges. RLS above still
-- decides which rows (if any) each role sees. anon gets nothing on the new tables.
revoke all on admin_users, submitted_companies, admin_company_overview from anon;
grant select on admin_users to authenticated;
grant select, insert, update, delete on submitted_companies to authenticated;
grant select on companies, postings, scans, admin_company_overview to authenticated;
revoke execute on function public.is_feed_admin() from public, anon;
grant execute on function public.is_feed_admin() to authenticated;
