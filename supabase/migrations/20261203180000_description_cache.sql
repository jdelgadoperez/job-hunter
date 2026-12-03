-- Cache of job descriptions fetched from per-job detail endpoints (Workday), keyed by job URL, so the
-- worker only refetches descriptions for new, changed, or due-for-refresh jobs instead of one request
-- per job every run. Workday throttles that load (429s) and its guidance recommends caching. See
-- src/discovery/description-cache.ts.
--
-- Worker-only: written and read with the service role (which bypasses RLS). RLS is enabled with no
-- policies, so anon/authenticated (the feed key, the admin app) can't read or write it.
--
-- Idempotent (`if not exists`), like the other migrations.

create table if not exists description_cache (
  url text primary key,
  fingerprint text not null,
  description text not null,
  fetched_at timestamptz not null
);
alter table description_cache enable row level security;

-- The worker prunes by age on every write.
create index if not exists idx_description_cache_fetched_at on description_cache (fetched_at);
