# Careers sites read through their sitemap and JobPosting data

Many employers run their own careers site with no ATS board job-hunter connects to. Most of these
sites still publish their jobs for search engines: a `sitemap.xml` that lists each job page (often
with `lastmod`), and schema.org `JobPosting` JSON-LD on each job page for Google for Jobs.
`connectors/sitemap-jobs.ts` reads that, over plain HTTP. It's the approach researched in #218.

## When it runs

A careers page that no host rule recognizes gets one plain GET (`careers-page.ts`). If that page is
a Phenom site or redirects to or embeds a connected board, those readers take it. Otherwise this
reader runs, before the browser fallback. When it finds postings, the page isn't rendered.

When neither this reader nor the render finds anything, the scan warns ("no postings found…")
instead of failing silently. If robots.txt closes the site, or the site blocks or challenges the
reader, the page is not rendered either: that would work around the site's answer.

## Politeness

- **robots.txt first.** It's the first request to the host. `Disallow`/`Allow` rules (for the
  `job-hunter` agent, else `*`), `Crawl-delay` and `Sitemap:` lines are honored. A missing file
  (404, 410 or another 4xx) allows everything, except 401, 403 and 429, which count as a block. A
  5xx or unreachable file means the site isn't read.
- **Identifying User-Agent:** `job-hunter/1 (+https://github.com/jdelgadoperez/job-hunter)`.
- **Spacing and per-site caps:** at least 1 second between requests to a site (longer when
  `Crawl-delay` says so), and at most 80 requests and 50 job pages per site per scan (a field pack's
  board sets its own page cap, plus 30 requests for robots.txt and sitemaps). A long
  `Crawl-delay` lowers the request cap so one site doesn't hold its lane for more than a few
  minutes. Pages over a cap are read on later scans. The scan itself has no time limit.
- **Blocks:** a 401, 403, 429 or 503, or a bot-challenge page, ends the site's crawl with a warning.
  It's never retried or worked around.

## What it reads

- **Sitemaps:** robots `Sitemap:` lines on the same host, then `/sitemap.xml`, then
  `/sitemap_index.xml`, following one index level (`sitemap.ts`, shared with the Phenom connector).
  An index with more than 20 children reads only the ones whose name says they list jobs.
- **Job URLs:** on the careers page's host and under its directory (`/careers` → `/careers/…`).
  When the careers page is the site root, only paths with a jobs word (`jobs`, `careers`,
  `positions`, `openings`, `vacancies`, …) count. With no sitemap listing any, the careers page's
  own links are followed instead.
- **Job pages:** the first titled `JobPosting` (`jsonld.ts`): title, description, hiring
  organization, job locations (or, for a remote job, where applicants may live), `datePosted`,
  `validThrough` and `identifier`. After five job pages in a row without one, the site is left
  alone for the scan.
- **Caching:** a job page is fetched only when it's new, its `lastmod` changed, or its cached copy is
  due for its weekly refresh. The description cache holds the whole mapped posting (or the fact
  that the page had none), so unchanged jobs cost no request.

## Liveness

A job whose page answers 404 or 410, or whose `validThrough` has passed, isn't posted. After a scan,
postings not seen are re-checked by fetching their page: a 404/410, an expired-job page, or a
`JobPosting` past its `validThrough` expires the posting at once. A job that only leaves the
sitemap while its page stays up expires through the usual two-missed-scans rule.

## Measuring it

`npm run analyze:sitemap-jobs` runs the reader over the leads a scan would render (the stillhiring
directory, or `LEADS_FILE=leads.tsv`), and `SITE=<careers url>` runs it on one site and prints its
postings. Both are network-bound and change nothing.
