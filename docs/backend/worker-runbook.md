# Scanner worker runbook

The scanner worker runs the shared **sourcing** crawl centrally and writes the deduplicated postings
to Postgres, which the local clients read as a feed (hybrid remote mode). It runs **once and exits**,
so a scheduler invokes it on an interval. It does **no scoring** (that stays on each client) and only
touches **public** data.

- Entry point: `src/backend/scanner/main.ts` (`npm run scan:worker`).
- Pipeline: `runScannerOnce` → `runSourcing` (the same code the local scan uses) → `PostgresScanStore`.

## Why it needs a container (not serverless)

The crawl drives **headless Chromium** (Playwright) for the Airtable directory read and the browser
fallback connector. That won't run in a serverless/Edge function (no Chromium, short time limits).
Run it where a real browser is available — a container or a CI runner with the browser installed.

## Environment

The worker runs only **shared** lead sources (stillhiring.today, Remotive, and companies an admin
added to `submitted_companies`; see [`admin-access.md`](admin-access.md)). Personal sources such as
The Muse (`LeadSource.personal`) are dropped by `runScannerOnce`, so their leads never reach the
public feed; they run on each user's own local scans instead.

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | yes | Service-role Postgres connection (writes bypass RLS). From Supabase → Project Settings → Database. **Secret.** |
| `JOB_HUNTER_POSTING_RETENTION_DAYS` | no | Days to keep an expired posting before the worker deletes it (default 30; `0` disables). Expired rows are never served by the feed but hold most of the database's size, so pruning keeps the hosted DB under its storage quota. A pruned posting that reappears is simply re-inserted. |
| `JOB_HUNTER_USAJOBS_API_KEY`, `JOB_HUNTER_USAJOBS_EMAIL` | no | Both set: the worker reads USAJobs for every field pack (see `docs/field-packs.md`). The email must be the one the key was issued to. |
| `PLAYWRIGHT_BROWSERS_PATH` | env-specific | Where Chromium is installed (set by the base image). |

The worker never needs the anon key or any per-user data.

## Database schema & migrations

The shared-feed schema lives in [`supabase/migrations/`](../../supabase/migrations) — versioned,
ordered SQL files that are the **single source of truth**.

- **The worker self-heals.** On startup it reads the database's migration ledger and applies any
  migration in `supabase/migrations/` that isn't recorded yet, in version order, each in its own
  transaction, then records it (`src/backend/apply-migrations.ts`). So a **fresh, rebuilt, or drifted
  database is brought current on the next scan** — no manual step, and no more `column "…" does not
  exist` crashes. An up-to-date database is a no-op. Migrations are additive-idempotent, so
  re-applying is always safe; a migration that fails aborts the run (its transaction rolls back)
  rather than crawling into a half-migrated schema.
- **Rebuild recovery is automatic.** If the database is ever reset/rebuilt, the next scan re-applies
  the migrations and the feed recovers on its own (with no scheduled worker, that's the next manual
  run). To recover immediately instead of waiting for the next scheduled scan, trigger a run by hand (**Actions → scan-worker → Run workflow**) or use the
  optional `migrate` workflow below.
- **`migrate` workflow (optional).** [`.github/workflows/migrate.yml`](../../.github/workflows/migrate.yml)
  applies migrations without a crawl: an immediate apply on merge to `main`, and **Actions → migrate →
  Run workflow** on demand. It runs `npm run migrate` (`src/backend/migrate-main.ts`), the same runner
  the worker uses on startup, with the same **`DATABASE_URL`** secret. It never runs on pull requests,
  so PR code never sees that secret. Its job and `scan-worker`'s both use the `production` environment,
  so the secret can move there: create it under Settings → Environments → `production`, limit its
  deployment branches to `main`, then delete the repo-level `DATABASE_URL`. It's purely a convenience:
  the worker still handles everything on its next run.
- **PR check.** CI's `migrations` job applies every migration to a local Supabase Postgres
  (`supabase db start`, started without them) with the worker's runner, then runs it again, on every
  PR: the first run must apply them all and the second none, so a broken migration or ledger bug fails
  before merge.

**Authoring a migration:** `supabase migration new <name>` → edit the generated
`supabase/migrations/<timestamp>_<name>.sql` → open a PR. It applies on the next worker run after merge
(or immediately, if the `migrate` workflow is wired up). **Never edit a migration already merged to
`main`** — applied migrations are immutable; ship a new file instead. Keep migrations
additive-idempotent; a destructive change (drop/rename/backfill) would run automatically at scan time,
so gate it deliberately before shipping one.

## Deploy options

### A. GitHub Action (simplest) — shipped, on demand

[`.github/workflows/scan-worker.yml`](../../.github/workflows/scan-worker.yml) runs the worker on
manual `workflow_dispatch` (**Actions → scan-worker → Run workflow**). It checks out the repo,
installs deps + Chromium, and runs `npm run scan:worker`, with a `concurrency` guard so two crawls
never overlap. It ships without a schedule because Workday throttles GitHub runner IPs (see option
C). To run it on a schedule anyway, add a `schedule:` trigger with a cron off the top of the hour
(for example `17 0,12 * * *`, twice a day; GitHub cron is UTC and often starts late), and don't
schedule it alongside another worker (see
[Runs that exit 1](#runs-that-exit-1)).

**To use it, add the repo Actions secrets** (Settings → Secrets and variables → Actions):

| Secret | Required | Value |
| --- | --- | --- |
| `DATABASE_URL` | yes | Service-role Postgres connection string (Supabase → Project Settings → Database). |

Until `DATABASE_URL` is set a run exits 1 with a clear message (it does nothing
destructive). Trigger a first run by hand from the Actions tab (`Run workflow`) once the secret is in
place; validate the store first with `npm run smoke:postgres` on a throwaway database (see below). No always-on infra.

### B. Container on Fly.io / Railway with a cron

Build an image from a Playwright base (`mcr.microsoft.com/playwright:v1.x-jammy`), `npm ci`, and set
the schedule to run `npm run scan:worker` (Fly: a scheduled machine; Railway: a cron service). Same
env vars via the platform's secrets.

### C. Prebuilt image on your own host (e.g. a home server)

Workday throttles most cloud IPs (GitHub runners included), so a host on a residential connection
reaches boards the Action can't. `scanner-image.yml` builds `Dockerfile.scanner` on every merge to
`main` and publishes `ghcr.io/jdelgadoperez/job-hunter-scanner:latest` (plus a `sha-<commit>` tag).
The image holds no secrets; run it once per scheduled slot and let it exit:

```bash
docker pull ghcr.io/jdelgadoperez/job-hunter-scanner:latest
docker run --rm --init --shm-size=1g -e DATABASE_URL ghcr.io/jdelgadoperez/job-hunter-scanner:latest
```

Schedule that with a systemd timer or cron, and keep the Action for on-demand runs. A manual Action
run alongside it is safe for the data (scans are idempotent, and a posting one crawler misses is kept
alive by the other seeing it), but it will usually fail its source-drop check: the two share one
source-yield baseline, and the Action's Workday counts come in far under the other host's (see
[Runs that exit 1](#runs-that-exit-1)).

## Cadence & safety

- **Interval:** twice a day is a good default for a scheduled worker; tune to how fresh the feed
  must be vs. load on the ATS boards. One central crawler is far gentler than N independent clients.
- **Run length:** a full crawl takes ~30-60 min and grows with the directory. Workday is the long
  pole: it rate-limits by client IP across all tenants, so its lane crawls 2 boards at a time and
  backs off on 429s rather than dropping job descriptions. Workday's list endpoint omits the
  description, so each job costs a detail request; those are cached in the `description_cache`
  table and reused while the job's title and location are unchanged, refreshing entries older than
  7 days a slice at a time (see the re-scan FAQ). The first run after a fresh DB fills the cache.
  The crawl has no time budget: it reads every board before it saves, and the scheduler's timeout
  (360 min in the Action) only guards against a hung run. The repo is public, so these
  standard-runner minutes are free.
- **Idempotent:** each run upserts postings and reconciles liveness/expiry incrementally, so overlap
  or a missed run is harmless.
- **Validate first:** `npm run smoke:postgres` confirms the store works before scheduling the full
  crawl. Point `DATABASE_URL` at a throwaway database with the migrations applied, not the hosted
  one: it writes probe postings, and re-keys and prunes the whole table. Run it after a major
  `postgres` driver bump too, since the unit tests never execute the SQL.
- **Run summary:** a final workflow step writes a one-line verdict (the `[scanner] done:` line) plus a
  collapsible warning list to the run's GitHub summary page, so you don't have to expand the raw logs.

## Warnings you can expect

The worker fails open on per-company errors — the scan still completes and writes everything it got.
Common, benign warnings:

- **`Render <url> timed out after 30000ms`** — a careers page with no known ATS and no JSON feed fell
  back to a headless render that didn't finish in 30s (heavy SPA, slow host). That company yields
  nothing this run; it's retried next run. The bulk of the tail is these.
- **`Skipped N companies on sites we don't scrape (LinkedIn/Indeed)`** — directory entries on
  anti-bot hosts on the `unscrapable` list; expected, review them manually.
- **`unexpected status NNN` / `Download is starting`** — a host returned an error or served a download
  instead of a page; skipped for this run.

## Runs that exit 1

The worker writes everything it got and then exits 1, so the scheduler's alert fires, when:

- **A lead source couldn't be read** (`lead source(s) failed: …`). The directory was down, so its
  companies weren't crawled this run. Nothing of theirs expires.
- **A source found far fewer postings than in recent runs** (`source(s) found far fewer postings:
  …`). Each full scan records how many postings each source found (`scans.source_counts`:
  `greenhouse`, `workday`, `browser`, each feed, …). A source's baseline is its best count over the
  last 3 full runs. One that finds none, or under half of that, gets a warning naming both counts.
  That's how a source that breaks quietly shows up: a changed API, a block, or a parser that
  stopped matching. A source whose baseline is under 10 isn't judged.
  - A source that stays broken keeps failing the run for 3 runs, then its baseline catches up and
    the run goes green again. **A later green run doesn't mean the source was fixed:** read the
    warnings of the run that first failed.
  - A real drop (a big employer closing most of its roles) also fails up to 3 runs.
  - A run whose directory couldn't be read doesn't compare or record counts, since its counts
    would hide the next real drop.
  - Two workers writing to one database (the GitHub Action and a home server, side by side) share
    the baseline, so a source blocked from only one of them fails that worker's runs every time
    (Workday, which throttles runner IPs, does this to the Action). Run only one worker on a
    schedule.

A scan that stopped on an error records why in `scans.error`. A scan that's killed (a timeout, a
signal) has no reason recorded and is left with `finished_at` empty.

## Crash modes seen in production (and their guards)

- **Unhandled rejection from the browser render's route interceptor** (2026-07-30 run): a careers
  page rendered via the browser fallback embedded a third-party ad-tracker iframe whose intercepted
  navigation died mid-fetch (`route.fetch: socket hang up`). The route handler runs on a promise
  detached from the render's error handling, so the rejection killed the whole worker process
  mid-crawl (company 808/1126) instead of degrading. Guarded since: the handler
  (`routeNavigation` in `src/net/playwright-renderer.ts`) can no longer reject — any failure aborts
  just that one request and the render continues, so a bad third-party asset costs at most one
  company's render, surfaced as a normal warning. If the worker ever exits with a raw Node stack
  trace again (no `[scanner] done:` line, "Worker did not finish" in the run summary), treat it as a
  new escaped-rejection bug of this class, not a transient network blip.

## Admin access

Run history (`scans`) and companies are readable by an allowlisted operator, who can also add
companies for the worker to crawl (`submitted_companies`). That is meant for a separate, private admin
app, kept apart from the main dashboard. See [`admin-access.md`](admin-access.md).
