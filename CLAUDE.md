# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A local-first job-search engine. It discovers open roles from the
[stillhiring.today](https://stillhiring.today) company directory plus user-tracked companies,
scores each posting against the user's resume (Claude LLM, with a free offline heuristic fallback),
and stores ranked matches in a local SQLite DB. It ships as both a CLI (`job-hunter scan`) and a
local web dashboard (`job-hunter serve`) backed by the same database. See `README.md` for the
user-facing guide.

## Commands

```bash
npm test               # vitest run (unit + integration suites)
npm run test:unit      # unit suite only
npm run test:integration # integration suite only (*.integration.test.ts)
npm run test:watch     # watch mode
npm run test:coverage  # with the CI coverage gate (see thresholds below)
npm run test:web       # web dashboard tests (jsdom + React Testing Library, web/vitest.config.ts)
npm run typecheck      # tsc --noEmit (server + CLI)
npm run typecheck:web  # tsc for the web dashboard (web/tsconfig.json)
npm run typecheck:scripts # tsc over scripts/ and the config files (tsconfig.scripts.json)
npm run lint           # Biome check (lint + format)
npm run lint:fix       # Biome auto-fix
npm run build:web      # build the dashboard to web/dist
npm run dev:web        # dashboard with hot reload (proxies /api to a running `serve`)
npm run cli -- <cmd>   # run the CLI in dev (e.g. scan, list, profile, track, serve); `--` forwards flags
```

Run a single test file or test:

```bash
npx vitest run src/discovery/discover.test.ts          # one file
npx vitest run src/discovery/discover.test.ts -t "name" # one test by name
```

CI (`.github/workflows/ci.yml`) runs four jobs in parallel: lint + typecheck + typecheck:web +
typecheck:scripts + the shell tests (review-gate script, macOS service start); test:coverage
(unit + integration in one run, with the gate); test:web + build:web; and the Supabase migrations
applied by the worker's runner to a local `supabase db start` database (all on the first run, none on the second). A `check`
job gathers them into the single status the `main` ruleset requires. The ruleset also requires
three `review-gate/*` statuses (code review, staff-eng pre-flight, security review) on the head of a
`claude/*` PR, posted by `.claude/hooks/record-review.sh` (directly, or through a PR comment that
`.github/workflows/review-gate-comment.yml` turns into statuses); `.github/workflows/review-gate.yml` marks
them "not required" on other PRs and carries them across pushes that leave the PR's diff unchanged
(see `.claude/rules/review-gate.md`).
`.github/workflows/install.yml` runs the documented installer on Windows (x64, ARM64), macOS (Apple
Silicon, Intel) and Linux runners (Linux also with npm 12) and uses the app (command, background
service, API, dashboard in Chromium, an update across a lockfile change); it isn't part of `check`.
It runs daily on main, on PRs that touch install files (its `paths` list), and by hand, but not on
other PRs, release PRs or merges.
Match `.nvmrc` (Node 24; 22+ required).

### Opt-in, network/browser-bound smoke scripts (excluded from CI and coverage)

```bash
npm run smoke:airtable   # read the live Airtable directory (WRITE_FIXTURE=1 refreshes the fixture)
npm run smoke:scorer     # exercise the live LLM scorer (ANTHROPIC_API_KEY, else the key saved in Settings)
npm run smoke:scan       # a full live scan against a throwaway DB
```

## Architecture

The pipeline is `discover → score → store`, orchestrated by `runScan` in `src/cli/commands.ts`.
Everything below it is dependency-injected so the unit suite runs offline against fixtures — no
real browser, no live network.

- **`src/discovery/`** — finds companies and their postings. `discover.ts` merges the Airtable
  directory (`sources/airtable.ts`, read live via Playwright in prod) with user-tracked companies,
  de-dups by normalized careers URL, then for each lead either resolves a known ATS connector
  (`resolve-ats.ts`). A careers page on the company's own domain gets robots.txt and then one plain
  GET first (`careers-page.ts`; `polite-site.ts` holds each host's robots.txt, spacing and blocks for
  the whole scan, liveness re-checks included): a Phenom site, or a page that redirects to or embeds
  exactly one connected board (`embedded-board.ts`), is read by that connector; anything else is read
  through its sitemap and job pages' `JobPosting` data (`connectors/sitemap-jobs.ts`; see
  `docs/sitemap-jobs.md`), and failing that rendered in a browser (`connectors/browser.ts`), unless
  robots.txt, a 429/503, or a block on the sitemap reader says not to.
  Hosts we deliberately don't scrape (LinkedIn/Indeed — see `unscrapable.ts`) are skipped and
  surfaced for manual review. Failures become `Warning`s; discovery never throws.
- **`src/discovery/feed/`** — posting feeds merged into a scan by `runSourcing`: the hosted feed,
  user-added RSS/Atom job-board feeds (`job-board-feed.ts`, stored in the `jobBoardFeeds`
  setting; local scans only, see `docs/job-board-feeds.md`), and field packs' multi-company feeds
  (`pack-feeds.ts`: Jobicy, and USAJobs with a key; the hosted scanner reads every pack's), and
  field packs' job boards read through their sitemap (`pack-boards.ts`, local scans only, picked
  by the profile's role keywords; a board is listed only after its terms are read).
- **`src/discovery/search-links.ts`** — "boards to check": search URLs, filled from the profile, for
  boards job-hunter can't read (`sources/data/search-links.json`, `docs/boards-to-check.md`), plus
  boards the user adds (`user-search-boards.ts`, stored in the `userSearchBoards` setting). The
  server never requests these boards; the user's browser opens the links.
- **`src/discovery/connectors/`** — per-ATS adapters (Greenhouse, Lever, Ashby via public feeds;
  Workday via a careers URL; Phenom by reading the JSON its pages embed, see `docs/phenom.md`). Shared singleton instances live in `registry.ts`; add a new connector
  there. Each connector is stateless and used by both URL resolution and liveness re-checks.
- **`src/matching/`** — scoring. `resolve-scorer.ts` picks an `LlmScorer` (when an API key is
  configured) or the free `HeuristicScorer`. The `LlmScorer` wraps the heuristic as a fallback, so
  a failed LLM call degrades to keyword scoring + a warning rather than crashing. Provider/model
  config in `resolve-settings.ts` + `llm-providers.ts`. The dictionary is grouped into field packs (`src/domain/field-packs.ts`):
  per-user include/exclude modes and opt-in specialist packs filter what the parser and scorer see
  (`docs/field-packs.md`). Packs can also list employers that hire for the field
  (`sources/data/field-pack-employers.json`): the hosted scanner crawls all of them, local scans
  only active packs; hybrid scans keep their postings (scoring ranks off-field roles low).
- **`src/freshness/`** — posting liveness. A posting expires only on evidence: it's missing from a
  complete read of its own board, or a re-fetch confirms it's gone (`detect-liveness.ts`,
  `expireClosedPostings` in `src/cli/commands.ts`). Inconclusive checks keep it live. Companies are
  never removed, only postings.
- **Licenses** — `src/domain/licenses.ts` reads license requirements from postings and compares
  them with the profile's `credentials`; `/api/matches` tags and can hide unmet ones
  (`docs/licenses.md`).
- **`src/profile/`** — resume → skill profile. `read-resume.ts` parses `.pdf`/`.docx`/`.md`/`.txt`;
  `build-profile.ts` extracts skills against the skill dictionary (`src/domain/`).
- **`src/applications/`** — application tracking (the former standalone `jt` tracker).
  `ApplicationStore` (exposed as `repo.applications`) owns the `applications` + `application_notes`
  tables: status lifecycle, dated notes, archive rules, and selector resolution (`id` or company
  name; `resolveIncludingArchived` falls back from active to archived). The match ↔ application link
  is kept in both directions in one layer: `Repository.setUserAction(…, "applied")` opens an
  application for the posting and moving it off "applied" releases it (deleted only if untouched,
  i.e. no extra notes, no documents), while `ApplicationStore.add`/`remove` with a `postingId` mark
  and un-mark the match themselves — callers never sync `user_actions` by hand. Domain validation
  throws `ApplicationError` (the API maps it to 400 in `app.onError`). `import-jt.ts` copies a jt
  SQLite DB read-only and idempotently through `ApplicationStore.importRecord`. `documents.ts` (`repo.documents`) attaches documents to applications:
  `.md`/`.txt` notes live in `application_documents.content` (editable via the API/dashboard); other
  files are copied under `<data dir>/docs/<application id>/` and only their path is stored. Names are
  sanitized relative paths, and stored paths are re-checked to sit inside the docs dir before any
  read or delete. `import-docs.ts` maps job-hunt company folders to applications by company name.
  `/raw` serves only inert types inline; everything else is sent as a download under a sandbox CSP.
  Surfaces: `job-hunter app …` (`src/cli/parse-app.ts`,
  `src/cli/app-commands.ts`), `/api/applications*` (`src/server/app.ts`), and the dashboard's
  Applications tab. Local-only: never part of the hosted feed.
- **`src/storage/repository.ts`** — the single `Repository` over `better-sqlite3`. Owns the schema
  (`schema.ts`), an idempotent `migrate()` for additive columns, scans as incremental units (directory
  snapshot + diff, posting upsert/expire), settings, and the skill dictionary.
- **`src/server/`** — `app.ts` builds the Hono app (pure, unit-tested); `serve.ts` binds the
  listener; `scan-runner.ts`/`scan-job.ts` run scans as a background job with live progress polled
  via `/api/scan/status`. The server binds to loopback only and rejects non-loopback `Host` headers
  (DNS-rebinding guard).
- **`src/net/`** — `fetcher.ts` (HTTP), `playwright-renderer.ts` (browser), `ssrf-guard.ts`,
  `with-timeout.ts`. `HttpFetcher` pins each request's connection to the addresses `ssrf-guard`
  validated, using undici's DNS interceptor. Keep those pinned records non-expiring: undici drops a
  record whose TTL has passed between storing and picking it, so a zero TTL failed about 0.5% of
  requests with "No DNS entries found" (#224).
- **`src/runtime/`** — data paths (`paths.ts`: `~/.job-hunter/jobhunter.db`, overridable with
  `JOB_HUNTER_HOME`), version + update check, setup config.
- **`web/`** — Vite + React 19 + Tailwind v4 + TanStack Query dashboard. Static build served by the
  Hono server. All data comes from `/api/*` (`web/src/api.ts`).
  Colours come only from the semantic tokens in `web/src/index.css` (Tailwind slate + blue, matching
  the admin app); components use the tokens (`bg-surface`, `text-fg`, …), never raw palette classes.
  The dashboard imports server code in one place only: `src/domain/company-name.ts`
  (`companyDisplayName`, re-exported from `web/src/company-links.ts`), so a match card and the
  application that "Mark applied" opens name the company the same way. Keep anything shared that
  way pure (no Node APIs, no `@app/*` imports).

## Conventions

- **TypeScript-strict, ESM**, `target` ES2022, `moduleResolution: bundler`. `noUncheckedIndexedAccess`
  and `noImplicitOverride` are on. Import server/CLI code via the `@app/*` alias (→ `src/*`).
- **Biome** for lint + format: 2-space indent, 100-col width, double quotes. Run `npm run lint:fix`
  before committing.
- **Tests are colocated** (`*.test.ts` next to source) and offline by design — dependencies are
  injected and fed fixtures (`__fixtures__/`). Two vitest projects (`vitest.config.ts`): **unit**
  (one module, collaborators faked) and **integration** (`*.integration.test.ts` — several real
  components wired together: a real SQLite `Repository`, the Hono app over HTTP, CLI dispatch, the
  full `runScan` pipeline). A test that needs a real DB plus other real modules belongs in the
  integration suite. Anything network/browser-bound is excluded from the
  coverage gate and covered only by `smoke:*` scripts.
- **Web tests** live next to their source under `web/src/` (`*.test.ts`/`*.test.tsx`) and run under
  jsdom + React Testing Library via `web/vitest.config.ts` (`npm run test:web`). `fetch` is mocked —
  they never hit a real server. The `api.ts` zod schemas are the client/server contract guard: a
  drift test there fails loudly instead of leaking `undefined` into the UI.
- **Coverage gate** (vitest.config.ts): statements 92 / branches 85 / functions 90 / lines 93,
  measured over unit + integration together. New code should keep these green; raise the floor as
  coverage climbs rather than lowering it.
- **Failures degrade, never crash.** Discovery and scoring collect `Warning`s and return partial
  results — preserve this when touching the scan pipeline. A single company or a failed LLM call
  must not abort a scan.
- **Commits:** Conventional Commits. Do NOT add a Claude co-authored footer.

## Backlog (GitHub Issues)

Work ideas live as GitHub Issues on this repo, opened from the "Backlog item" form
(`.github/ISSUE_TEMPLATE/backlog_item.yml`). Labels are declared in `.github/labels.json` and
synced by `.github/workflows/labels.yml` — edit the JSON, don't create labels by hand.

- **Status:** `status:idea` (rough) → `status:ready` (has acceptance criteria) →
  `status:in-progress` → open PR (in review) → closed issue (done).
- **Priority / size:** `priority:high|med|low`, `size:S|M|L`. **Type:** `feature`, `bug`, `chore`,
  `research`.

When asked to "pick up work" (or similar) without a specific issue:

1. Take the open `status:ready` issue with the highest priority (ties: smallest size, then oldest).
   Skip anything already `status:in-progress`. Never start a `status:idea` issue — ask, or propose
   acceptance criteria in a comment instead.
2. Swap `status:ready` for `status:in-progress` when you start.
3. Open the PR with `Closes #<n>` in the body so merging closes the issue, and treat the issue's
   acceptance criteria as the definition of done.
4. Ideas you notice along the way that are out of scope become new `status:idea` issues rather
   than scope creep.
