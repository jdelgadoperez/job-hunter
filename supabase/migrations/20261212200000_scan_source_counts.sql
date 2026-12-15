-- Per-source posting counts for each full scan ({"greenhouse": 812, …}), which later full scans
-- compare with recent ones so a source that quietly breaks shows up as a warning (and fails the
-- hosted run), and the reason a scan stopped early when it failed with an error. See src/discovery/source-yield.ts.
--
-- Idempotent (`if not exists`), like the other migrations.

alter table scans add column if not exists source_counts jsonb;
alter table scans add column if not exists error text;
