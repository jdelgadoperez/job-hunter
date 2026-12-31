# Phenom career sites

Phenom runs career sites on employers' own domains (`careers.example.com/us/en/`), so no host rule
recognizes them, and it has no public jobs API. Its pages do server-render their data: one script
holds `var phApp = phApp || {config}; phApp.ddo = {data};`, and both objects are plain JSON.
`connectors/phenom.ts` reads them.

## How a site is found

- **Known sites:** base URLs in `connectors/data/phenom-sites.json` resolve straight to the Phenom
  connector in `resolve-ats.ts` (any careers URL under a base counts). Field-pack employers on
  Phenom must be listed there.
- **Any other careers page** that no host rule recognizes gets one plain GET before the browser
  fallback renders it (`careers-page.ts`), if the site's robots.txt allows the page. If the page's
  config has a `baseUrl` on the same host, the Phenom connector reads the site instead of rendering.
  The same GET also catches pages that redirect to, or embed, a board on another connected ATS (see
  `embedded-board.ts`). These leads stay in the browser crawl lane; list a site in
  `phenom-sites.json` to give it its own lane. The Companies view shows a probed site as "Phenom"
  once it has open postings (it reads their source).
- **One crawl per site:** several directory leads can lead to the same site (a subsidiary's page
  that is a filtered view of its parent's site). The site is crawled once per pass and every such
  lead gets the result. The jobs (and any partial-list warning) are filed under the last of those
  leads in directory order, whichever crawl finished first; the others show 0 open roles and the
  "Browser" method. If the crawl fails, every lead that reached it records the failure and the
  retry pass crawls the site again. On an incremental scan that skips the usual owner, the jobs
  move to another of those leads until the next full scan.

## What it reads

- **Jobs:** `<base>search-results?from=N&s=1`, `ddo.eagerLoadRefineSearch.data.jobs`, 10 per page,
  until `totalHits`, an empty page or three pages in a row with nothing new (at most 300 pages).
  Each job has `jobId`, `title`, `location`/`cityStateCountry`, `postedDate`, `descriptionTeaser`
  and `ml_skills`; no description or job-page URL. Keys vary a little between sites, so only those
  fields are read.
- **The order shifts.** Jobs posted the same day swap places between requests (even the same page
  twice), so one pass repeats some jobs and never shows others: live runs saw 76 to 86% of jobs.
  Sort and page-size URL parameters are ignored. So the connector also reads the site's sitemap
  (`<base>sitemap.xml`, else `<base>sitemap_index.xml` and its same-host children), which lists
  every job id (an index with more than 20 files is skipped, since a partial list would hide
  missing jobs). While more jobs are missing than a pass costs in pages, it pages again (at most 3
  passes, and none after a pass that finds nothing new); the rest it fetches from their job pages,
  which hold the whole job. Job pages answering 410 are closed jobs the sitemap still lists. Jobs it still couldn't read make the result partial,
  which the scan shows as a warning. Without a sitemap, one pass is all it can do.
- **Dropped connections.** Large sites drop the odd connection partway through a pass. Search
  pages retry network errors as well as 429s, then a page that still fails is skipped (its jobs
  usually come back through the sitemap); three failed pages in a row end the pass.
  The search API behind the page's own sort control is a session-bound POST that needs the page's
  CSRF token; job-hunter doesn't use it.
- **Descriptions:** the job page, `<base>job/<jobId>/<slug>` (the slug is cosmetic; the id selects
  the job), `ddo.jobDetail.data.job.description` (HTML). Cached by URL like Workday's
  (`description-cache.ts`), so only new or changed jobs cost a request, and at most 200 job pages
  are fetched per site per scan: sitemap-only jobs take up to half of that, the rest go to listed
jobs' descriptions (a first scan of a large site fills in over several scans). Until
  then, or when a page can't be read, the description is title, location, teaser and skills.
- **Company:** postings carry the lead's company name; their ids hash the site's host.
- **Dates:** use the ddo `postedDate`. The job page's JSON-LD `datePosted` is stamped at render
  time.
- **Liveness:** a closed or unknown job page answers HTTP 410, which the generic liveness re-check
  already treats as expired. `postingStatus` is not reliable (some sites leave it empty for open
  jobs).

## Limits

- Robots rules on Phenom sites allow job and search-results pages and disallow apply, sign-in,
  chatbot and tracking paths. Job-page URLs never contain "apply" (such a slug is swapped).
- Some Phenom sites sit behind a Cloudflare bot challenge. They answer 403 and fall back to the
  browser connector as before; job-hunter does not try to get past a challenge.
- Postings usually apply through the ATS behind Phenom (often Workday). job-hunter links the Phenom
  job page, not the apply URL.
