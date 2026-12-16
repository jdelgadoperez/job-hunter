# Job-board feeds (RSS/Atom)

Many fields don't hire mainly through company career pages on the ATSs job-hunter already reads.
Nursing, allied health, veterinary medicine, law, education, trades, nonprofits and many others
post through niche boards, often a professional association's career center. Many of those boards
publish an RSS or Atom feed, usually for a saved search or a job alert. A user can add those feed
URLs, and each local scan reads them alongside tracked companies.

## Using it

- **Dashboard:** Companies → **Other sources** → **Job-board feeds**. Paste the feed URL, give it an optional name.
- **CLI:** `job-hunter feeds add <url> [--name <name>]`, `job-hunter feeds list`,
  `job-hunter feeds remove <url>`.
- **API:** `GET|POST /api/job-board-feeds`, `DELETE /api/job-board-feeds?url=` (see [api.md](api.md)).

Only add feeds a board publishes, and follow the board's terms. This is not a scraper: job-hunter
fetches the feed URL the user gave it and nothing else on that site.

## How it works

- **Storage:** the `jobBoardFeeds` setting holds a JSON array of `{ url, name? }`. URLs must be
  http(s), and hosts on the don't-scrape list (`unscrapable.ts`: LinkedIn, Indeed, Glassdoor) are
  refused on add and skipped on scans. Malformed entries are skipped, never thrown.
- **Reading:** `src/discovery/feed/job-board-feed.ts`. `JobBoardFeed` is a `PostingFeed` that
  fetches the URL and parses it with `parseJobFeed`, a small dependency-free RSS 2.0 / RSS 1.0 (RDF)
  / Atom reader. It handles CDATA, entities, HTML descriptions (converted to text), Atom alternate
  links, and common job extension fields (`company`, `employer`, `hiringOrganization`, `location`,
  `city`, `region`). With no company field it falls back to `author`/`dc:creator`, then the feed's
  name, then its title, then its host. An RSS `<guid>` stands in for a missing link only when it is
  already an absolute URL. Items without a title or a usable http(s) link are dropped. At most `MAX_FEED_ITEMS` (500) items are read per feed.
- **Postings:** `source` is `job-board-feed:<host>:<hash>`: the feed URL's host plus a short hash
  of the full URL (`boardFeedSource`), so each feed's postings can be told apart without storing
  the URL, which may carry a private token. `remote` is set only from a stated location or
  "remote" in the title; a missing location never counts as remote. Ids come from `makePostingId`
  over the item's link and title (a feed may point several items at one page), never the feed's
  display name, so renaming a feed keeps every posting's row, actions and scores.
- **Scans:** `runSourcing` merges board-feed postings with the hosted feed and lead sources,
  de-duplicated by posting id. Board feeds run on full local scans only. They are skipped for
  "retry failed companies" and are never passed to the hosted worker, so a user's feeds are never
  published to the shared feed.
- **Failures degrade:** an HTTP error, a page that isn't a feed, or a thrown fetch error becomes a
  `Warning` naming the feed. The rest of the scan goes on.
- **Liveness:** a role that drops out of a feed that loaded gets an HTTP re-check of its URL and
  expires only if that check confirms it is gone (see [re-scan-behavior.md](re-scan-behavior.md)).
  When a board feed fails to load in a scan, its open postings are held, not re-checked, so a short
  outage doesn't expire its roles. The hold is per feed: another feed's closed roles still expire.
  It is also bounded: postings last fetched more than `FEED_OUTAGE_GRACE_DAYS` (7) days ago get the
  URL re-check instead, so a feed that stays broken (a removed saved search, a board that dropped
  RSS) doesn't keep closed roles forever. Postings saved before sources were per feed carry the bare
  `job-board-feed` source until their feed is next read; any failing board feed holds those too,
  within the same window. Warnings keep the bare `job-board-feed` source and name the feed in the
  message.

## Research notes (issue #207)

The question was whether association career centers expose feeds at all. What we found, and what
is still unverified:

- Many association career centers run on a handful of hosted platforms rather than their own code.
  One large allied-health association's board has job URLs shaped `/job/{slug}/{id}/`, and its
  sitemap references Momentive Software, which suggests the YM Careers platform. That is an
  inference from the sitemap, not a confirmed fact.
- Whether those platforms offer RSS per search is **unverified**: the development sandbox could not
  reach the boards (proxy refusals). Checking from a normal browser is the next step: look for an
  RSS icon or "job alerts" link on a search results page, or try appending `/rss` or `?format=rss`.
- Because availability varies by board, the feature takes any feed URL the user supplies rather
  than shipping a list of boards.

Update (#218): the veterinary association boards checked (three, all on the same hosted platform)
answer every automated request, including `robots.txt` and the sitemap, with a Cloudflare bot
challenge. They can't be read; [boards-to-check.md](boards-to-check.md) links to them instead.

Update (#266): Madgex boards (a common platform for higher-education and science boards) serve
per-search RSS at `/jobsrss/?keywords=…`, 20 items a page, titled `Employer: Job title`, with the
location only in the description. Checked 2026-12-12: The Chronicle of Higher Education and Inside
Higher Ed allow the feed in `robots.txt`, but their terms ban robots and automated access: The
Chronicle allows personal use only, Inside Higher Ed non-commercial use only. Science Careers'
terms sit behind a bot challenge and couldn't be read. Nature Careers and THE Unijobs disallow
`/jobsrss/` in `robots.txt`. Guardian Jobs and New Scientist Jobs have closed. jobs.ac.uk and
APHA's CareerMart aren't Madgex sites and have no `/jobsrss/` feed. So no Madgex board ships as a
pack feed; the education pack links to the higher-education boards under
[boards-to-check.md](boards-to-check.md) instead.

Possible follow-ups, not built: a board-specific connector where a platform has a stable JSON API,
and reading schema.org `JobPosting` JSON-LD from board pages that offer no feed (this would need
the same terms-of-use care as any page read).
