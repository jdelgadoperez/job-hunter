# Contributing to job-hunter

Thanks for your interest in improving job-hunter. This is a local-first job-search
engine — a CLI plus a local web dashboard over a shared SQLite database. See
[`README.md`](README.md) and the [user guide wiki](https://github.com/jdelgadoperez/job-hunter/wiki)
for how to use it, and [`CLAUDE.md`](CLAUDE.md) for a tour of the architecture.

## Getting set up

Requires **Node 24** (22+ works; see [`.nvmrc`](.nvmrc)).

```bash
npm install
npm run cli -- --help   # try the CLI
npm run dev:web         # dashboard with hot reload
```

npm 12 only runs a dependency's install script if `allowScripts` in `package.json` approves it. If
you add a dependency that needs one, add its name there after checking what the script does. Use the
name without a version, so Dependabot bumps don't silently drop the approval.

See [`INSTALL.md`](INSTALL.md) for the full install and first-run walkthrough.

## Before you open a pull request

Run the same checks CI runs, in this order:

```bash
npm run lint          # Biome (lint + format) — use `npm run lint:fix` to auto-fix
npm run typecheck     # server + CLI
npm run typecheck:web # web dashboard
npm run typecheck:scripts # scripts/ and config files
npm run test:unit        # unit suite (offline)
npm run test:integration # integration suite (offline; real SQLite, HTTP app, scan pipeline)
npm run test:web      # web dashboard tests
npm run build:web     # dashboard build
```

`npm test` runs the unit and integration suites together.

Opt-in, network-bound checks (excluded from CI and the coverage gate):

```bash
npm run smoke:airtable    # read the live Airtable directory (WRITE_FIXTURE=1 refreshes the fixture)
npm run smoke:scorer      # exercise the live Claude scorer (ANTHROPIC_API_KEY, or the key saved in Settings)
npm run smoke:scan        # a full live scan against a throwaway database
npm run smoke:postgres    # exercise the hosted Postgres store (needs DATABASE_URL)
```

The hosted scanner worker runs with `npm run scan:worker` (needs `DATABASE_URL`). Design docs,
the local HTTP API, and backend runbooks are indexed in [`docs/`](docs/README.md).

CI runs these as parallel jobs (lint + the typechecks; `test:coverage`, which runs the unit
and integration suites once with the gate; `test:web` + `build:web`; and the Supabase migrations
applied to a local database), and a final `check` job
reports them as the one required status. The coverage gate lives in `vitest.config.ts` (statements 92 / branches 85 /
functions 90 / lines 93) and is measured over unit + integration together — keep new code green
rather than lowering the floor.

A separate **Install** workflow runs the installer [INSTALL.md](INSTALL.md) documents on clean
Windows (x64, ARM64), macOS (Apple Silicon, Intel) and Linux runners, then uses the app: the
`job-hunter` command, the background service, the API, the dashboard and an update. Run it by hand
with "live scan" ticked to add one full scan. It runs once a day on main and on PRs that touch
install files or dependencies, so most PRs don't get it, and it never blocks merging. GitHub often has no free Mac
runner: if a macOS run shows as cancelled without running a step, that's why, not your change.

## Conventions

- **TypeScript-strict, ESM.** No `!` non-null assertions; avoid type assertions outside
  tests. Prefer clear names over abbreviations.
- **Tests are colocated** (`*.test.ts` next to source) and **offline by design** —
  dependencies are injected and fed fixtures under `__fixtures__/`. Unit tests cover one
  module with collaborators faked; tests that wire several real components together (a real
  SQLite `Repository`, the Hono app over HTTP, CLI dispatch, the full scan pipeline) are
  named `*.integration.test.ts` and run in the integration suite. Anything
  network- or browser-bound is excluded from the coverage gate and covered only by the
  opt-in `smoke:*` scripts.
- **Failures degrade, never crash.** Discovery and scoring collect `Warning`s and return
  partial results — a single failed company or LLM call must not abort a scan. Preserve
  this when touching the scan pipeline.
- **Formatting** is Biome: 2-space indent, 100-col width, double quotes. Run
  `npm run lint:fix` before committing.

## Commits and pull requests

- Follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/)
  (`feat:`, `fix:`, `chore:`, `docs:`, …). Prefer smaller, themed commits over one large
  grouped commit. This format is **enforced**, not just encouraged:
  - A Husky `commit-msg` hook runs [commitlint](https://commitlint.js.org) on every commit
    (installed automatically by `npm install` via the `prepare` script).
  - A CI check lints your **PR title** — because PRs are squash-merged, the title becomes the
    commit on `main`, so it must be a valid Conventional Commit too.
- Keep the PR description focused on **what changed and why** to ease review.
- PRs from AI-agent branches (`claude/*`) must carry three `review-gate/*` statuses on their
  latest commit before they can merge: a code review, a staff-engineer pre-flight and a security
  review, posted by the agent's review tooling (`.claude/rules/review-gate.md`). Other PRs get
  those statuses automatically as "not required", so this doesn't affect human contributors.
- Update the wiki, README, `INSTALL.md`, or `CLAUDE.md` when your change affects user-facing
  behavior or the architecture. This is **enforced**: the `Docs gate` CI check (`docs-updated`) fails a PR
  that touches product source (`src/`, `web/src/`) without also touching a doc surface
  (`README`/`INSTALL`/`CONTRIBUTING`/`CLAUDE` or `docs/**`). If a change genuinely needs no docs
  (a pure refactor, internal plumbing), add the `skip-docs` label or put `[skip docs]` in the PR
  title to bypass it; the check re-runs as soon as you do.
- A separate `Wiki links` check validates the **wiki**. The [user guide wiki](https://github.com/jdelgadoperez/job-hunter/wiki)
  is a *separate* git repo, so it can't be edited in a PR — but CI clones it and fails if any
  `.../wiki/<Page>` link in the repo no longer resolves to a real wiki page or heading. If you
  rename or remove a wiki page, fix the links here (or run `npm run check:wiki-links -- <wiki-dir>`
  locally against a checkout of the wiki repo). Keeping the wiki *content* current is a manual
  review — see the `doc-currency-audit` skill.

## Releases and dependencies

- **Releases are automated** by [release-please](https://github.com/googleapis/release-please).
  You don't bump `package.json` or edit `CHANGELOG.md` by hand — merged Conventional Commits drive
  the next version (`feat:` → minor, `fix:` → patch). The bot opens a "release" PR; merging it tags
  and publishes the GitHub Release. This is the reason the commit format is enforced above.
- **Dependencies are updated by Dependabot** (weekly, for npm packages and GitHub Actions). Its PRs
  use `chore(deps):` / `chore(deps-dev):` prefixes and don't trigger a release on their own, but
  they're listed under "Dependencies" in the next release's changelog (`changelog-sections` in
  `release-please-config.json`). Other `chore:` commits stay out of the changelog.
- **GitHub Actions are pinned to commit SHAs** in `.github/workflows/`, with the version in a
  trailing `# vX.Y.Z` comment. This is a deliberate supply-chain safeguard — don't "simplify" a
  pinned SHA back to a floating tag (`@v4`). Dependabot advances the SHA and the comment together.

## License

By contributing, you agree that your contributions are licensed under the
[MIT License](LICENSE).
