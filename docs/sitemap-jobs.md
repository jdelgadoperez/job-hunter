# Careers sites read through their sitemap and JobPosting data

Many employers run their own careers site with no ATS board job-hunter connects to. Most of these
sites still publish their jobs for search engines: a `sitemap.xml` that lists each job page (often
with `lastmod`), and schema.org `JobPosting` JSON-LD on each job page for Google for Jobs.
`connectors/sitemap-jobs.ts` reads that, over plain HTTP. It's the approach researched in #218.

## When it runs

A careers page that no host rule recognizes is handled in this order:

1. **robots.txt.** If it disallows the careers page, or it answers 429 or 5xx or can't be reached, the
   page is neither fetched nor rendered. A robots.txt that itself answers 401 or 403 (or a bot
   challenge) doesn't count as disallowing the page.
2. **One plain GET of the careers page** (`careers-page.ts`), with a desktop browser's User-Agent,
   since some sites serve unknown clients a stub. If it's a Phenom site or redirects to or embeds a
   connected board, those readers take it.
3. **This reader**, reusing the robots.txt read in step 1. When it finds postings, the page isn't
   rendered.
4. **The browser render**, when nothing above found postings.

What stops the render:

| Where | Answer | Rendered? |
| --- | --- | --- |
| Careers page | 429 or 503 | No: the site's read ends, with a warning that names the status |
| Careers page | 401 or 403 | Yes, unless robots.txt disallows the page: some sites refuse plain HTTP but serve browsers |
| Careers page | Another error, or no answer | Yes, unless robots.txt disallows the page |
| robots.txt | Disallows the page, 429, 503 | No |
| robots.txt | Another 5xx, or unreachable | No: it's a failure, so the scan asks once more at the end and reports it if that fails too |
| Sitemap or job page | 401, 403, 429, 503 or a bot challenge | No: this reader's own blocks end the site |
| robots.txt | 401, 403 or a bot challenge | Yes, except when this reader gets the page (it answered 2xx and holds no connected board): the reader stops at a robots.txt block |

If the careers page redirects to another host, the GET follows it there, and that host's robots.txt
then decides whether it's rendered.

When neither this reader nor the render finds anything, the scan warns ("no postings found…")
instead of failing silently. A company stopped by these rules stays in the list, and none of its
postings expire because of it.

## Politeness

`polite-site.ts` keeps one record per host for the whole scan, shared by the careers-page GET, this
reader and the re-checks of its postings. So robots.txt is read once per host, those requests are
spaced from one another, and once a host blocks this reader, neither it nor the re-checks ask again
that scan, whichever company on the host they're for. A 429 or 503 also ends careers-page GETs and
renders there. A field pack's board keeps its own record and re-check rules
([field-packs.md](field-packs.md)). Browser renders and connector requests (Phenom, say) aren't
spaced by it.

- **robots.txt first.** It's the first request to the host, unless a careers page redirects there.
  `Disallow`/`Allow` rules (for the `job-hunter` agent, else `*`), `Crawl-delay` and `Sitemap:`
  lines are honored. A redirect is followed, even to another host. A missing file (404, 410 or
  another 4xx) allows everything, except 401, 403 and 429, which count as a block for this reader
  and the re-checks. A 5xx or unreachable file means the site isn't read.
- **Identifying User-Agent:** `job-hunter/1 (+https://github.com/jdelgadoperez/job-hunter)`, on
  robots.txt, sitemaps, job pages and their re-checks.
- **Spacing and per-site caps:** at least 1 second between requests to a site (longer when
  `Crawl-delay` says so), and at most 80 requests and 50 job pages per company read (a field pack's
  board sets its own page cap, plus 30 requests for robots.txt and sitemaps). A long
  `Crawl-delay` lowers the request cap so one site doesn't hold its lane for more than a few
  minutes. Pages over a cap are read on later scans. The scan itself has no time limit.
- **Blocks:** a 401, 403, 429 or 503, or a bot-challenge page, ends the site's crawl with a warning.
  (A 404 or 410 is never a challenge: the page is gone.) It's never retried or worked around.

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
sitemap while its page stays up stays open.

These re-checks follow the same rules as the reader: the identifying User-Agent, robots.txt, the
spacing, and stopping at a block. At most three minutes' worth of spaced requests go to one site per
scan (180, fewer with a long `Crawl-delay`); the rest wait for later scans. A re-check that
robots.txt or a block prevents is inconclusive, and never expires the posting. The same goes for a
rendered careers page's postings when robots.txt disallows them or the site answered 429 or 503.

## Measuring it

`npm run analyze:sitemap-jobs` runs the reader over the leads a scan would render (the stillhiring
directory, or `LEADS_FILE=leads.tsv`), and `SITE=<careers url>` runs it on one site and prints its
postings. Both are network-bound and change nothing.
