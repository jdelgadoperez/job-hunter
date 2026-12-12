# docs/

Developer and agent-facing docs: how things work inside, why they were built that way, and how to
run the hosted backend. For using job-hunter, see the
[user guide wiki](https://github.com/jdelgadoperez/job-hunter/wiki); for setting up a dev
environment, see [CONTRIBUTING.md](../CONTRIBUTING.md).

## Reference

How the app behaves today.

- [api.md](api.md): the local HTTP API the dashboard reads from.
- [resume-parsing.md](resume-parsing.md): how a resume becomes a skill profile (dictionary,
  aliases, the Skills-section harvest, and the optional Claude pass).
- [licenses.md](licenses.md): the user's professional licenses, reading license requirements from
  postings, and flagging roles the user isn't licensed for.
- [field-packs.md](field-packs.md): the dictionary grouped by field; include, exclude and opt-in
  specialist packs, and how to add one.
- [re-scan-behavior.md](re-scan-behavior.md): what a re-scan does to companies and postings
  (incremental scans, expiry, revival, directory diffing).
- [prompt-caching.md](prompt-caching.md): how the `score` step's Anthropic calls are cached, and the
  cache stats it prints.
- [career-page-resources.md](career-page-resources.md): lead sources and ATS connectors, what's
  wired up, and how to add a new one.
- [job-board-feeds.md](job-board-feeds.md): RSS/Atom feeds from niche job boards that users add
  themselves, and the research behind them.
- [boards-to-check.md](boards-to-check.md): search links, with the user's filters filled in, for
  boards job-hunter can't read (LinkedIn, Indeed, association career centers).
- [phenom.md](phenom.md): reading Phenom career sites (employer-domain sites with no jobs API) from
  the JSON their pages embed.
- [sitemap-jobs.md](sitemap-jobs.md): reading other careers sites through their sitemap and the
  schema.org `JobPosting` data on each job page, politely (robots.txt first, spaced, capped).

## Hosted backend (optional, experimental)

The shared sourcing backend: Supabase Postgres plus a scheduled scanner worker that crawls once and
serves a public posting feed.

- [backend/supabase-setup.md](backend/supabase-setup.md): standing up the database, roles and RLS.
- [backend/worker-runbook.md](backend/worker-runbook.md): running and scheduling the worker,
  migrations.
- [backend/admin-access.md](backend/admin-access.md): the operator role used by the private admin
  app.

## Decisions and explorations

- [sourcing-backend-exploration.md](sourcing-backend-exploration.md): why the hosted backend looks
  the way it does (Supabase vs. Vercel, the Playwright constraint, phases).
- [advisor-tool-scoring-exploration.md](advisor-tool-scoring-exploration.md): evaluated and rejected
  the advisor tool for deep-scoring.

## Reports

- [reports/cli-best-practices-2026-07-10.md](reports/cli-best-practices-2026-07-10.md): CLI audit
  against the Node.js CLI best-practices rubric, with what shipped and what's still open.
- [reports/nodejs-cli-checklist-rubric.md](reports/nodejs-cli-checklist-rubric.md): the rubric the
  audit was scored against.

## Design history

- [superpowers/specs/](superpowers/specs/): design specs for each feature, dated.
- [superpowers/plans/](superpowers/plans/): the implementation plans that followed them.

These record intent at the time they were written. The code and the reference docs above win where
they differ.

## Archive

[archive/](archive/) holds one-off handoff prompts and runbooks that have been superseded. Kept for
the record; don't follow them.
