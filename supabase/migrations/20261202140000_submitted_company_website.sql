-- Optional company website for admin-submitted companies, so the admin app can show a real logo even
-- when the careers page lives on an ATS host (job-boards.greenhouse.io/acme has no company domain).
-- Display-only: the worker still crawls `careers_url` and never reads this column.
--
-- Additive and idempotent: `add column if not exists`, and `create or replace view` only appends a
-- column to admin_company_overview (same columns, same order, plus `website` at the end), which
-- Postgres allows. Grants and security_invoker carry over.

alter table submitted_companies
  add column if not exists website text check (website is null or website ~* '^https?://');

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
  s.status as submitted_status,
  s.website
from companies c
left join submitted_companies s on s.careers_url = c.careers_url;
