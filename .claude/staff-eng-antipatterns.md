# Staff-Eng Anti-Pattern Catalog: job-hunter

Proven misses in this repo, each from a fix PR (`#n` is a pull request in jdelgadoperez/job-hunter). Read by the `staff-eng-pre-flight` skill (dimension 0). For
each diff, ask the **Check** question of every entry whose **Tell** matches. A "no" is a `FIX`. Add an entry
whenever something slips past review here, so the same class never slips twice. This file is the repo's own:
the review-gate installer doesn't overwrite it.

---

## AP-1 — Detached async callbacks crash the scan

**Lesson:** A callback handed to a library (Playwright `page.route`, event emitters, timers) runs on its own
promise, outside the caller's try/catch and outside `withTimeout`'s race. If it can reject, an unhandled
rejection kills the whole process, breaking "failures degrade, never crash".

**Concrete:** Two scheduled scan-worker runs died mid-crawl because a route handler's `route.fetch()` rejected
after the page closed (#124) and on a flaky ad-tracker iframe (#160).

**Tell:** New or changed `page.route`, `page.on`, `.on(...)`, `setTimeout`/`setInterval` callbacks, or any
`async` function passed somewhere that doesn't await it.

**Check:** Does every rejection inside this callback get caught inside the callback itself?

---

## AP-2 — A failure that looks like success

**Lesson:** An error is only handled if the user can see it: in the scan's `Warning`s, the run log, the
dashboard, or a non-zero exit code. Logging it to a logger the CLI hides, or ending a crashed job green, is
the same as dropping it.

**Concrete:** A scan-worker crash at company 147 of 1,119 reported `conclusion: success` in CI (#124). Scoring
and failure-history errors went only to a hidden logger, so a scan where every posting failed to score looked
clean (#198).

**Tell:** A new `catch`, `logger.warn/error`, fallback value, or CI/worker exit path.

**Check:** If this path fails, does the failure show up in the scan's warnings or the exit status?

---

## AP-3 — A migration that existing data breaks

**Lesson:** `migrate()` runs against databases written by every older version. A new constraint or index has
to hold for that data, not just for what the current code writes, or the app can't start.

**Concrete:** A UNIQUE index on `companies.id` failed on databases written before careers-URL normalization:
550 of 1,678 companies collided and `serve` crashed on startup (#90).

**Tell:** A change to `schema.ts`, `migrate()` or a new `supabase/migrations/*.sql`: new index, constraint,
NOT NULL, key change or backfill.

**Check:** Does the migration succeed on a database populated by older versions, including duplicates and
un-normalized rows?

---

## AP-4 — Normalized in memory, raw on write

**Lesson:** A normalization (URL, skill name, host) must be applied where the value is stored and looked up,
not only where it is compared in memory.

**Concrete:** Careers URLs and skill names were de-duplicated during a scan but written raw, so case and
trailing-slash variants landed as separate primary-key rows (#83).

**Tell:** A key or identifier column written or deleted through `Repository`, or a new normalizer.

**Check:** Does every write, delete and lookup of this key go through the same normalizer?

---

## AP-5 — SQLite and Postgres drift apart

**Lesson:** The local SQLite `Repository` and the hosted `PostgresScanStore` (schema in `supabase/migrations/`)
are two implementations of one contract; a change to one is a change to both, and the hosted database has to
actually receive the schema change.

**Concrete:** `PostgresScanStore` lagged the SQLite repository (missing `scans.kind`, `ScanScope`,
`computeRemoved`) (#95), and the live Postgres schema drifted behind `schema.sql`, failing the worker's first
query (#98). Postgres schema has since moved to versioned `supabase/migrations/` (#99).

**Tell:** A change to `Repository`, `schema.ts`, scan or posting storage semantics, or `supabase/migrations/`.

**Check:** Did both stores change together, with a migration under `supabase/migrations/`?

**Check:** Is there a test covering the Postgres side, and does the hosted database get the migration without
a manual step?

---

## AP-6 — A new write that a web page can trigger

**Lesson:** The local server binds to loopback and rejects non-loopback `Host` headers, but any web page can
still send a "simple" cross-site write (a `text/plain` POST) to it. Every state-changing route must sit behind
the Origin check.

**Concrete:** A cross-site POST could add companies or feeds, start scans and edit applications; fixed with an
`/api/*` Origin check (#214), after the Host check for DNS rebinding (#23).

**Tell:** A new or changed non-GET route in `src/server/app.ts`, a change to its middleware order, or a new
listener.

**Check:** Is this write refused when `Origin` isn't the server's own origin?

---

## AP-7 — An outbound fetch that skips the SSRF guard

**Lesson:** Every outbound request, including redirects, browser navigations and the DNS answer used to
connect, has to be validated by `ssrf-guard` and pinned to the validated addresses.

**Concrete:** Discovery fetches originally reached non-public addresses (#25); then DNS re-resolution after
validation (rebinding) and Playwright redirects to loopback slipped through (#100); then the pinned lookup's
`ttl: 0` made requests fail at random (#232).

**Tell:** A new `fetch`/undici/Playwright call, a new connector or feed source, a redirect setting, or a change
to `fetcher.ts`, `playwright-renderer.ts` or `ssrf-guard.ts`.

**Check:** Does this request (and every hop it follows) go through `ssrf-guard` with the connection pinned to
the validated addresses?

**Check:** If pinning or DNS handling changed, does a pinned lookup still resolve every time (no expiry or TTL
that can drop the only address)?

---

## AP-8 — A hold that's too broad or never ends

**Lesson:** When a failure pauses something (expiry, retries, re-checks), key the pause to the exact source
that failed and give it an end.

**Concrete:** One broken board feed held off expiry for every board feed's postings, and the hold never ended,
so a feed gone for good kept its postings alive forever (#233).

**Tell:** A "skip expiry", "mark seen", back-off, or retry-later path keyed by a shared source or with no
deadline.

**Check:** Is the hold per source, and does it end after a bounded outage?
