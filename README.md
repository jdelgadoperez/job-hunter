<p align="center">
  <img src="assets/header.jpg" alt="job-hunter" width="100%" style="object-fit:cover;border-radius:6px">
</p>

# job-hunter

A local-first job-search engine. It discovers open roles from the
[stillhiring.today](https://stillhiring.today) company directory, free remote-job feeds, any
companies you choose to track, and RSS/Atom feeds from any job boards you add (handy for fields
that hire through association career centers), plus ready-made searches for boards it can't read
(LinkedIn, Indeed, association career centers); ranks every posting against your resume with a **free offline scorer**
(keyword matching — no API key, no cost); and can then **deep-score** the best matches with **Claude
scoring** for a semantic read of the full job description. Ranked matches save to a local database —
all on your own machine.

A search has two steps. **Step 1 — Scan (free):** discover open roles and rank them with the free
offline scorer. **Step 2 — Deep-score (optional, paid):** Claude re-scores your strongest matches
against the full job description and adds a short rationale. Skip step 2 and you stay entirely free.

In a licensed field? List your licenses on the Skills page, and roles that ask for a license in a
state or province you haven't listed are tagged, with an option to hide them.

It isn't only for engineers. The skill dictionary is grouped into fields (engineering, product,
design, sales, customer success, healthcare, and more), and on the Skills page you can include or
exclude whole fields. Specialist fields, such as veterinary medicine and nonprofit work, stay off until you turn them on.

You drive it from a local **web dashboard** (light and dark themes), where you upload your resume,
run scans, deep-score with Claude, browse ranked matches, and track the jobs you've applied to. A
full **command-line tool** does the same against the same database, for scripting and automation.

> **Privacy:** everything runs locally by default. Your resume, matches, and applications live in a
> SQLite file on your machine; nothing is uploaded except the job postings you scan and (if you
> deep-score) the prompts sent to Anthropic's API. Your resume text goes to Anthropic only if you turn
> on **Resume parsing → Keywords + Claude** in Settings. An **optional** hosted feed (off unless you
> configure it) only exchanges public job-posting data — your resume and scores never leave your
> machine.

## Requirements

- **Node.js 22 or newer** (24 recommended) from [nodejs.org](https://nodejs.org) — the only thing you
  must install first.
- macOS (Intel or Apple Silicon) or Windows 11+. Linux works too.
- *Optional:* an [Anthropic API key](https://console.anthropic.com) for Claude scoring. Without one,
  job-hunter still works using the free offline scorer.

## Install

Run the one-step installer from the repo folder:

```bash
./install.sh                                              # macOS / Linux
powershell -ExecutionPolicy Bypass -File .\install.ps1    # Windows 11+
```

It installs dependencies and the browser it uses to read careers pages, builds the dashboard, and
asks for your resume and (optionally) an Anthropic API key. It also offers to add a `job-hunter`
command to your PATH and to keep the dashboard running in the background. It's safe to re-run.

To update later, click **Update now** in the dashboard's "update available" banner, or run
`./update.sh` (or `./update.ps1`). Your data is kept and migrated automatically.

**[INSTALL.md](INSTALL.md)** has the details: every step the installer takes, non-interactive and
manual installs, and troubleshooting.

## Quick start

```bash
job-hunter serve        # open the dashboard at http://localhost:48373
```

On the **Home** tab, upload your resume, click **Scan now**, then open **Matches**. If you added an
API key, use **Deep-score with Claude** on Home to sharpen the top of the list (Preview shows the
cost first).

Prefer the terminal? The same steps from the CLI:

```bash
job-hunter profile ./resume.pdf    # build your skill profile
job-hunter scan                    # discover + free offline score
job-hunter score --dry-run         # preview the deep-score plan and cost
job-hunter score --limit 50        # deep-score up to 50 of the best matches
job-hunter list --min-score 70     # show your matches
```

No `job-hunter` command on your PATH? Use `npm run cli -- <command>` from the repo folder instead.

## User guide

The **[wiki](https://github.com/jdelgadoperez/job-hunter/wiki)** covers everything else:

- [Getting Started](https://github.com/jdelgadoperez/job-hunter/wiki/Getting-Started) — install to
  your first ranked list.
- [Using the Dashboard](https://github.com/jdelgadoperez/job-hunter/wiki/Using-the-Dashboard) — a tour
  of each tab, and keeping the dashboard running at login.
- [Understanding Your Matches](https://github.com/jdelgadoperez/job-hunter/wiki/Understanding-Your-Matches)
  — what the scores mean, how the offline score works, and why a list might be short.
- [Tracking Applications](https://github.com/jdelgadoperez/job-hunter/wiki/Tracking-Applications) —
  statuses, notes, prep documents, and importing from the old `jt` tracker.
- [CLI Reference](https://github.com/jdelgadoperez/job-hunter/wiki/CLI-Reference) — every command and
  flag.
- [Settings](https://github.com/jdelgadoperez/job-hunter/wiki/Settings) and
  [FAQ](https://github.com/jdelgadoperez/job-hunter/wiki/FAQ) — costs, privacy, and common fixes.

## Where your data lives

A single SQLite database under your home directory:

- macOS / Linux: `~/.job-hunter/jobhunter.db`
- Windows: `%APPDATA%\job-hunter\jobhunter.db`

Application documents that aren't notes (PDFs, images, diagrams) live next to it in a `docs/`
folder, and each scan writes a run log to `logs/` (the 5 most recent are kept). Back up the
database and `docs/` together. Set `JOB_HUNTER_HOME` to move everything.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the dev setup, the checks CI runs, and conventions.
Internals, the local API, design history, and the optional hosted backend are documented in
[`docs/`](docs/README.md). Found a bug? The CLI prints a `Report this:` link when it crashes, or
[open an issue](https://github.com/jdelgadoperez/job-hunter/issues/new).

## Found this useful?

If you'd like to buy me a coffee or send a tip, it's much appreciated.

[![Say thanks on Ko-fi](https://img.shields.io/badge/Ko--fi-Say%20thanks-FF5E5B?logo=kofi&logoColor=white)](https://ko-fi.com/jessdp)

A star works just as well.
