# Re-scan behavior — what happens once you have a baseline

The first `scan` populates an empty database. Every scan after that is a **re-scan**: it runs against
a baseline of companies, postings, and scores from prior runs. This guide explains what a re-scan
does differently, how postings move through their lifecycle (new → heuristic-scored → expired →
revived), and where those changes surface to you in the CLI and the dashboard.

For everyday usage, see the [getting-started guide](https://github.com/jdelgadoperez/job-hunter/wiki/Getting-Started). This doc is for understanding the *behavior*
— useful if you're wondering "why did that posting disappear?". Note that **`scan` only ever applies
the free offline score**; Claude deep-scoring is a separate, budget-aware `score` step (see below), so
re-scanning never re-charges your API budget.

## The short version

- By default a re-scan is **incremental**: it skips directory companies scanned within the freshness
  window (`scanFreshnessHours`, default 24h) and crawls only the rest. Companies you track yourself
  are always crawled. A **full** scan (`scan --all`, the dashboard's **Rescan all**, or
  `scanFreshnessHours = 0`) re-visits every company. See
  [Incremental scans and the freshness window](#incremental-scans-and-the-freshness-window) below.
- A scan is recorded as a **unit** (a row in the `scans` table) tagged with its scope (`full` /
  `incremental` / `retry`). Each posting and company remembers the scan that last saw it, which is how
  the tool computes "new", "gone", and "stale".
- **Every live posting from a crawled company is heuristic-re-scored on every scan** — the free
  offline scorer, so a re-scan costs only CPU. (An incremental scan doesn't crawl fresh companies, so
  their postings aren't re-scored that run.) Claude scoring is **not** part of `scan`; it's the
  separate `score` command, which skips postings it already Claude-scored (unless `--rescore`), so it
  never silently re-charges.
- **Only postings confirmed closed expire.** A posting expires when its company's board was read in
  full this run and no longer lists it, or when a liveness re-check confirms it's gone. A company
  leaving the directory, a board that fails to load, or a missed scan never expires anything by
  itself.
- **On Rippling, SmartRecruiters, BambooHR and Breezy, a failed read keeps the stored description.**
  These boards need one request per job for its description. When that request fails, or its answer
  has no text, the posting keeps the description stored earlier (a new posting gets its title and
  location until a later scan can read it), and the scan warns once per company with how many jobs
  had no readable description.
- A posting that **reappears after being expired is revived** automatically.

## The scan pipeline

Every scan — first or hundredth — runs these phases in order. `runScan` opens a scan unit, discovers
and scores, then reconciles everything that *wasn't* seen this run.

```mermaid
flowchart TD
    start([scan starts]) --> open["<b>Open scan unit</b><br/>insert a row in <code>scans</code>, get scanId"]
    open --> discover["<b>Discover</b><br/>read directory + tracked companies,<br/>fetch each board, collect postings"]
    discover --> diff["<b>Directory snapshot + diff</b><br/>compare companies vs. baseline<br/>→ new companies, gone companies"]
    diff --> upsert["<b>Upsert + score postings</b><br/>for every discovered posting:<br/>save it, then re-score it"]
    upsert --> expire["<b>Expire closed postings</b><br/>unseen + its board was read in full → expired<br/>unseen + company not crawled → liveness re-check"]
    expire --> close["<b>Close scan unit</b><br/>record totals + the directory diff"]
    close --> done([scan finishes])

    discover -. "a company fails to load" .-> warn[/"collected as a warning,<br/>scan continues"/]
    warn -.-> diff
```

On a **full** scan the discover and score phases treat the baseline as irrelevant — they fetch and
score whatever is live right now. (An **incremental** scan is the exception: discovery consults each
company's `last_seen_at` and skips those still inside the freshness window — see the next section.)
The interesting re-scan behavior is in the **diff** and in **expiry**, which compare "this run"
against "what the baseline remembered".

## Incremental scans and the freshness window

By default `scan` runs **incrementally**: before crawling, it skips every **directory** company whose
`last_seen_at` is within the freshness window (the `scanFreshnessHours` setting, default **24 hours**),
crawling only the companies that have gone stale. This keeps routine scans fast when most of the
directory hasn't changed. Companies you **track yourself are always crawled**, freshness ignored — a
company you just added is scanned now.

Forcing a full re-visit:

- **CLI** — `scan --all` (ignore the window entirely) or `scan --freshness-hours N` (override the
  window for that run; `0` rescans everything).
- **Dashboard** — tick **Rescan all** beside **Scan now**.
- **Setting** — `scanFreshnessHours = 0` makes every normal scan a full scan.

An incremental scan skips only the **crawl** for fresh companies. Expiry still runs, but it never
touches a skipped company's postings: they weren't looked at, so not seeing them says nothing. The
companies it did crawl are judged the same way as on a full scan, so routine incremental refreshes
(the dashboard's scheduled auto-refresh among them) expire roles that have closed. The directory's
"no longer listed" diff is computed on full scans only.

## How companies diff against the baseline

Each company is keyed by its careers URL and remembers the first and last scan that saw it. On a
re-scan the tool reports two deltas, relative to the **immediately preceding** scan:

| Delta | Meaning |
|---|---|
| **New companies** | In this run's directory, never recorded before. |
| **No longer listed** | Seen in the *previous* scan, absent from this one. |

The company itself is never removed, and nothing of its expires because of it: its postings are
re-checked one by one (see below). "No longer listed" fires **once**, the first time a company disappears — a company that's been absent for several
scans is not re-reported every run. On the very first scan both deltas are empty (there's no baseline
to diff against).

## How postings are matched across scans

A posting's identity is a stable hash of its job URL (`makePostingId` in
`src/discovery/posting-id.ts`). The same job discovered on scan 1 and scan 50 gets the **same ID**,
which is what lets the tool recognize a posting it has seen before instead of treating it as new.

The URL is put in a canonical form first: https, a lower-case host without `www.`, no fragment or
trailing slash, no tracking parameters (`utm_*`, `gh_src`, …), and Greenhouse's two board hosts
treated as one. The path keeps its case, since some boards' job ids are case-sensitive. Workday,
SmartRecruiters and Breezy URLs carry the job's title, so they're cut down to the job's own id.
The title and company aren't part of the id, so a job whose title is edited, or that one source
spells the company differently, stays one posting with its score and saved/applied state. The one
exception is sources whose URL can be shared by several jobs, a rendered careers page (`browser`)
and RSS/Atom board feeds, and a link that isn't an http(s) URL: those also hash the title (trimmed,
case and spacing evened out).

When the id scheme changes, opening the database moves stored postings onto the new ids once
(`postingIdVersion` setting), after copying the database to `jobhunter.db.before-posting-ids-v2`
next to it; the hosted scanner does the same at the start of each run. If two
stored rows turn out to be the same job, the newer (or live) one is kept under the new id and
takes over the other's Claude score, saved/applied state and application where it has none. The
other row stays under its old id, marked expired. No posting is deleted.

The client computes ids for hosted-feed rows itself rather than trusting the feed's, so it lines
up with its own scans whichever version wrote the feed. A client older than this change trusts the
feed's ids; once the hosted scanner moves to the new ids, its feed postings show up as new rows
until it's upgraded, and upgrading merges them back (the step above).

On save:

- **New ID** → inserted, marked seen this scan, not expired.
- **Existing ID** (a re-scan hit) → all fields refreshed, marked seen this scan, and **un-expired**
  if it had previously been expired. This is the revival path.

The prior **heuristic score is not preserved**: it's refreshed in the very next step, because scoring
always re-runs (see below). Claude scores are kept.

## Scoring on a re-scan

`scan` **re-applies the heuristic score** to every posting discovered this run, with two exceptions:

- A posting **Claude already scored** keeps its Claude score. The scan doesn't touch it.
- A posting whose title **triage rejected** gets the fresh heuristic score but stays marked as
  rejected, so `score` doesn't pay to triage it again. Changing your skills or role keywords clears
  these marks, since they were judged against the old profile.

There's no per-posting heuristic cache, but the heuristic is free, so re-scan cost is just CPU.

Claude deep-scoring is the separate **`score`** command, and it *does* cache. It ranks stored
postings by heuristic score, skips postings already Claude-scored and titles triage already
rejected (unless you pass `--rescore`), triages up to `--triage-limit` titles, and deep-scores up to
`--limit` of the survivors. So running `scan` on a tight auto-refresh schedule never re-charges your
API budget. Only an explicit `score` spends, and only on postings it hasn't seen before. Preview the
cost first with `score --dry-run`.

## The posting lifecycle

A posting moves through these states across scans. `last_seen_scan` records the most recent scan
that saw it; there's no miss counter, and missing scans never expire a posting by themselves.

```mermaid
stateDiagram-v2
    [*] --> New: discovered first time
    New --> Scored: scored against your profile

    Scored --> SeenAgain: appears in a later scan
    SeenAgain --> SeenAgain: re-scored, last_seen advances

    SeenAgain --> Unseen: not in this run's results
    Scored --> Unseen: not in this run's results

    Unseen --> Expired: its board was read in full and no longer lists it
    Unseen --> Expired: re-check confirms gone<br/>(404 / 410 / absent from a full ATS read / the page says it closed)
    Unseen --> SeenAgain: reappears in a later scan
    Unseen --> Unseen: read failed, cut short or inconclusive → stays open

    Expired --> SeenAgain: reappears → un-expired (revived)
    Expired --> [*]: stays expired, hidden by default
```

### Why a posting expires

When a posting isn't in a run's results, the tool doesn't assume it's gone. It expires it only on
evidence:

- **Its company's board was read in full this run** and the posting isn't on it. "In full" means the
  read succeeded and wasn't cut short: a later page that failed, or a board bigger than the
  connector's page cap, makes the read `partial`, and nothing absent from a partial read expires.
  Only an ATS board counts, including one reached through a company's own careers page (a redirect,
  an embed, a Phenom site). A rendered careers page never does, since it may show only its first
  jobs or have failed to render.
- **A liveness re-check confirms it's gone**, for a posting whose company wasn't crawled this run
  (it left the directory, or it came from a feed that dropped it), or that a rendered careers page
  no longer shows:
  - **ATS-backed postings** (Greenhouse, Lever, Ashby, …): the connector re-reads the whole board. If
    the read is complete and the posting isn't on it, it's **expired**. A failed or partial read is
    **inconclusive**.
  - **Other postings** (browser-scraped, job-board and pack feeds): an HTTP GET to the posting URL.
    A `404`/`410`, a body matching a known "this job has closed" marker, or a `validThrough` that has
    passed means **expired**. A Workday job page answers `200` with the same shell whether the job is
    open or closed, so its own `postingAvailable` flag decides: `false` is **expired**, `true` is
    **still live** (if at least 20 of those pages load and none carries the flag, the scan warns).
    Any other healthy `2xx` means **still live**. Anything else is **inconclusive**. Postings read through a
    company's sitemap are re-checked politely (robots.txt, spacing, stopping at a block; see
    [sitemap-jobs.md](sitemap-jobs.md#liveness)), and one we're told not to read is inconclusive. So is a
    rendered careers page's posting on a site that refused this scan.

Inconclusive postings stay open. A company crawled this run whose board read failed or was cut short
has its postings left alone when the board itself is what a re-check would read (Greenhouse, Lever,
Ashby, …). Workday, UKG and Phenom postings, and rendered careers-page postings, get the per-URL
re-check instead. A company an incremental scan skipped is left alone.

**Known limits.** Because nothing expires without evidence, a few postings can stay open longer than
the job does:

- A company whose Greenhouse, Lever, Ashby (or similar) board keeps failing, or keeps getting cut
  short, keeps its postings until a read succeeds in full. The scan warns about the board each time.
- A paged board read ends early ("listed 40 of 60") when a page comes back empty before the total
  the first page reported. Nothing missing from it expires off that read. A board whose reported
  total over-counts (or a Phenom site whose shifting search order hides some jobs, when it has no
  sitemap) therefore never reads as complete, and its postings expire only through a re-check. The
  same goes for a list where a job showed up on two pages (the order shifted, so another was missed)
  and an Ashby board with a job that couldn't be read.
- A company that moved off an ATS onto its own careers page keeps its old ATS postings while the old
  board can't be read.
- A company whose careers page leads to a board that now lists no jobs at all keeps its old postings:
  an empty answer through a careers page isn't trusted as a full read.
- A board can still hide a job from a read in a rare race: one job closes on a page already read
  while another is posted on a page not yet read, so the count still adds up. The hidden job is
  expired, and revived on the next scan that lists it.
- A closed job whose URL redirects to a healthy page (often the careers listing) reads as live.
- A posting that a re-check confirms live is re-checked again on the next scan.

**Source outages.** When a posting feed (a job-board feed or a field pack's feed), the directory, or
(in hybrid mode) the shared feed fails to load, the postings it would have covered aren't re-checked
that scan. Each job-board feed has its own `source` (`job-board-feed:<host>:<hash>`), so one broken
feed never holds another's roles. The hold covers only postings actually fetched within the last
`FEED_OUTAGE_GRACE_DAYS` (7) days: past that, they're re-checked like any other unseen posting, and
expire only if the re-check confirms it. If the feed comes back, a role still listed is revived. The
hosted scanner fails its run when the directory can't be read, so the outage is visible.

## Re-scan reconciliation, end to end

This is what one re-scan does to the existing baseline, from opening the scan unit to closing it.

```mermaid
sequenceDiagram
    participant U as You
    participant S as Scan pipeline
    participant D as Discovery
    participant Sc as Scorer
    participant DB as Local DB (baseline)

    U->>S: scan
    S->>DB: open scan unit (scanId)
    S->>D: discover companies + postings
    D-->>S: postings + company list
    S->>DB: diff companies → new / no longer listed
    loop every discovered posting
        S->>DB: upsert (mark seen this scan, un-expire if needed)
        S->>Sc: re-score against profile
        Sc-->>DB: overwrite score
    end
    S->>DB: list live postings NOT seen this run
    loop each unseen posting
        alt its board was read in full this run
            S->>DB: expire now
        else company not crawled, source not down
            S->>D: re-check liveness
            alt confirmed gone
                S->>DB: expire now
            else live or inconclusive
                Note over S,DB: stays open
            end
        end
    end
    S->>DB: close scan unit (totals + diff)
    S-->>U: "+N new, -N gone, expired N"
```

## What you see after a re-scan

### CLI

The scan summary line reports the directory diff and expiries, e.g. `+3 new companies, -1 gone,
expired 5 posting(s)`. The `list` command then shows currently-live matches, highest score first;
expired and dismissed postings are hidden. There is **no per-posting "new this run" label** in the
CLI — the diff totals are the signal.

A full scan also warns about any source (an ATS such as `greenhouse`, the browser fallback, a feed)
that found no postings, or under half of its best count over the last 3 full scans. Sources whose
best count is under 10 aren't judged, and a scan whose directory or shared feed couldn't be read
neither compares nor records counts. Incremental and retry scans aren't compared, because each crawls a
different subset of companies. The counts are kept per scan
(`scans.source_counts`), and a scan that stops on an error records why (`scans.error`).

### Web dashboard

- **Overview** tab shows the latest scan's directory diff — companies that are *N new* and *N no
  longer listed*, each expandable.
- **Matches** hides expired postings by default. A **Show expired** toggle reveals them, rendered
  dimmed with an "expired" badge — so a posting you applied to that later closed is still findable,
  not silently dropped.
- **Companies** tab's **Failing** filter lists every company whose last read failed, longest
  failure streak first, with a plain-language reason on each row (the raw error is in the tooltip).
  Companies that have failed 5+ scans in a row are no longer retried within a run (they're still
  scanned normally); a **Rescan** button there retries just those (the same as
  `scan --retry-failed`).
- During a scan, a live progress indicator reports the current phase (reading the directory, scoring,
  re-checking open roles).

Like the CLI, individual matches aren't tagged "new since last scan" — newness surfaces through the
Overview diff, not a per-posting badge.

## FAQ

**Does a re-scan delete my old data?** No. Postings are never deleted — they're marked expired and
hidden by default. Scores are overwritten (no history), but the posting row and your dismiss/apply
actions persist.

**A posting I applied to vanished — where is it?** It was expired (the role closed or dropped from
its board). Use **Show expired** in the dashboard to find it.

**Why was a posting expired when the role is clearly still open?** Its board no longer listed it on
a complete read, or its page answered 404 or showed a "this job has closed" marker. Boards sometimes
take a role down and repost it under a new title or URL, which the tool sees as a new posting. A scan
that sees the original again will **revive** it automatically.

**Can I avoid re-paying for Claude scoring on every scan?** Not currently — re-scoring is
unconditional. Scan deliberately rather than on a frequent auto-refresh if API cost is a concern, or
use the free offline scorer (no API key).

**Why do some companies show "unexpected status 429"?** The job board is throttling us. Workday
rate-limits by client IP across every `*.myworkdayjobs.com` tenant. A scan crawls companies in
parallel lanes, one per board type (Greenhouse, Lever, Ashby, …, plus the browser fallback), each
with its own cap; the Workday and browser lanes run at most two companies at once. A throttled
request is retried up to three times with backoff (2s, 5s, 10s) before
giving up with that warning. The next scan retries the company. Each run's warnings, with their
careers URLs, are in the run log under `~/.job-hunter/logs/`.

**Does a scan re-download every Workday job description?** No. Workday's job list leaves out the
description, so each one costs an extra request, and those requests are most of what Workday
throttles. A scan caches each description by the job's URL and reuses it while the job's title and
location are unchanged. A new job, or one whose title or location changed, is always fetched fresh.
To catch edits to the description text alone, a cached description older than 7 days is refetched,
oldest first and at most `max(10, jobs ÷ 14)` per board per scan (sized for two scans a day), so a
big board's refreshes spread across the week. A job that disappears from the list is handled by expiry as usual, and a description
that failed to load (title + location shown instead) is never cached. Cache entries untouched for 30
days are pruned.

**What does "response failed schema validation at …" mean?** The board's feed didn't match the shape
we expect; the path names the field (e.g. `jobs[3].workplaceType`). For Ashby boards a malformed
job is skipped rather than failing the whole board, so this warning means the feed as a whole is off.

**What do the `[scoring]` and `[scan-history]` warnings mean?** They come from after discovery.
`[scoring] Failed to score N of M posting(s): …` means the scorer threw for those postings. They were
still saved from sourcing but have no new score this run. It is one summary line with the first error;
the run log lists each posting. `[scan-history] Failed to record scan-failure history: …` means the
scan finished but the needs-attention bookkeeping wasn't updated, so that list may be one run stale.

**Does "no longer listed" mean the company is deleted?** No. It means the company left the
directory (or you untracked it). Companies are never removed, and its postings stay open until a
re-check confirms each one has closed.

---

> This doc is engineering-oriented — it explains re-scan *behavior*. For friendlier, task-oriented
> guides (getting started, "why is my match list empty?", scoring explained, FAQ), see the
> **[user guide wiki](https://github.com/jdelgadoperez/job-hunter/wiki)**.
