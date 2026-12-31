# Career-page & ATS resources — where leads can come from

job-hunter discovers open roles by collecting **company leads** — a company name plus its careers
URL — and resolving each one to an ATS connector (or a browser fallback). Today there is exactly one
directory source plus your own tracked companies. This doc catalogues **other resources you could
add** to widen the funnel, and explains how each fits the existing architecture.

Some of these are now wired up — the **Remotive** and (personal, local-only) **The Muse** lead sources and a
**Workable** connector all shipped (called out below). The rest remain a reference: the goal is to
make the tradeoffs explicit so adding a source stays a small, well-understood change.

## How a lead enters the pipeline today

Discovery is a two-step seam (`src/discovery/`):

1. **Sources** produce `CompanyLead`s — `{ company, careersUrl, categories }` (see
   `src/discovery/sources/types.ts`). Production sources today: `airtable.ts` (the community
   **stillhiring.today** directory, a public Airtable shared view), `remotive.ts`, and
   `themuse.ts` — each a `LeadSource` run by `discover.ts` (`collectLeads`). User-tracked companies
   are merged in too, de-duplicated by normalized careers URL.

   A source can be **shared** (the default: its leads may be published to the hosted feed) or
   **personal** (`readonly personal = true`). Personal sources run only on a user's own local scans:
   the hosted worker drops them (`sharedOnly` in `runScannerOnce`), and hybrid remote mode crawls
   them locally next to tracked companies (`personalOnly`), since the feed can't contain them. The
   Muse is personal.
2. **Connectors** resolve each lead's careers URL to a known ATS and fetch its postings
   (`resolve-ats.ts` → `connectors/`). A careers page on the company's own domain gets robots.txt
   and then one plain GET first (`polite-site.ts`): when it redirects to, or embeds, exactly one board on a connected ATS (a Greenhouse embed
   script, an Ashby iframe, links to `jobs.lever.co/<company>`), that connector reads the board
   (`embedded-board.ts`, #240). Anything else is read through its sitemap or falls back to a
   headless browser render, unless the site says not to ([sitemap-jobs.md](sitemap-jobs.md)), skipping
   hosts we don't scrape (`unscrapable.ts`).

So **adding a resource = adding a new Source** that returns `CompanyLead[]`, merged alongside
Airtable in `collectLeads`. Anything a source emits flows through the *existing* ATS resolver and
fingerprint detection for free — a new source only has to produce `{ company, careersUrl }`, not
understand ATS platforms.

Connectors currently implemented: Greenhouse, Lever, Ashby, Workday, Rippling, Recruitee,
SmartRecruiters, BambooHR, UKG, Breezy, Workable, Phenom (`connectors/registry.ts`), plus a
JSON-LD/`schema.org` JobPosting fallback and host-fingerprint detection (`detect-ats-fingerprint.ts`).

What every connector's postings have in common once discovery returns them:

- **Plain-text descriptions.** Boards send HTML, sometimes entity-escaped HTML (Greenhouse's
  `&lt;p&gt;`). `discover` runs every description through `descriptionText`
  (`src/domain/plain-text.ts`): it decodes the escaping, turns block tags into line breaks, drops
  the rest of the markup, and decodes every named and numeric entity. Job-board RSS/Atom feeds and
  Jobicy, which don't go through `discover`, use the same `plainText` helper. Descriptions already
  stored are cleaned the next time a scan reads their board.
- **Posted dates where the board gives one.** `postedAt` comes from Greenhouse `first_published`,
  Lever `createdAt`, Ashby `publishedAt`, Recruitee `published_at`, SmartRecruiters `releasedDate`
  and JSON-LD `datePosted`. A missing or unparseable date leaves it unset; nothing is guessed.
- **One bad job doesn't sink a board.** Greenhouse, Lever, Ashby and Recruitee check each job on its
  own. Jobs that can't be read are skipped and the read is marked partial: a scan warning says how
  many, and a posting the partial read lacks counts as unknown, not gone, so it isn't expired (see
  [re-scan-behavior.md](re-scan-behavior.md)). Only a response where no job can be read fails the
  board.

---

## 1. ATS-native public APIs

These platforms expose **public, unauthenticated** JSON endpoints keyed by a board token. We already
*resolve and fetch* most of them per-company; the untapped value is **enumerating which companies
use them** so they become leads in the first place. Useful when you have a board token (or company
slug) but no directory listing it.

| Platform | Public endpoint (per board) | Connector exists? |
| --- | --- | --- |
| Greenhouse | `https://boards-api.greenhouse.io/v1/boards/{token}/jobs` | yes |
| Lever | `https://api.lever.co/v0/postings/{company}?mode=json` | yes |
| Ashby | `https://api.ashbyhq.com/posting-api/job-board/{token}` | yes |
| Rippling | `https://api.rippling.com/platform/api/ats/v2/board/{slug}/jobs?groupJobsByLocation=true` (descriptions: `/v1/board/{slug}/jobs/{id}`; `ats.rippling.com/api` is behind a bot challenge) | yes |
| SmartRecruiters | `https://api.smartrecruiters.com/v1/companies/{company}/postings` | yes |
| Recruitee | `https://{company}.recruitee.com/api/offers/` | yes |
| BambooHR | `https://{company}.bamboohr.com/careers/list` | yes |
| Breezy | `https://{company}.breezy.hr/json` | yes |
| Workable | `https://apply.workable.com/api/v3/accounts/{token}/jobs` | yes |

**Fit:** these aren't directory sources on their own (they need a token); pair them with an
enumeration technique (§4) or a curated token list (§3). Every platform in this table now has a
connector (Workable was the last, added via the expandable-lead-sources work).

---

## 2. Aggregator APIs — the best drop-in sources

These publish **company + careers/listing URL** as structured JSON, which maps almost directly to
`CompanyLead`. All are free and ToS-friendly (unlike scraping LinkedIn/Indeed/Glassdoor, which are
anti-bot and against ToS — keep those on the `unscrapable` list). Each is a new file under
`src/discovery/sources/` returning `CompanyLead[]`.

| Source | Endpoint | Notes |
| --- | --- | --- |
| **The Muse** | `https://api-v2.themuse.com/jobs` | Works keyless (500 req/hour); an optional key raises it to 3600. Companies + listings, paginated. **✅ shipped** (`themuse.ts`, personal/local-only). |
| **Remotive** | `https://remotive.com/api/remote-jobs` | Free, no auth; remote roles with company name + URL. **✅ shipped** (`remotive.ts`). |
| **RemoteOK** | `https://remoteok.com/api` | Free JSON; first element is metadata. Attribution required. |
| **Arbeitnow** | `https://www.arbeitnow.com/api/job-board-api` | Free, no auth; EU-heavy. Commercial use needs a paid agreement, so not used. |
| **Jobicy** | `https://jobicy.com/api/jobs` | Free remote-jobs API, cursor-paged, last 7 days. **✅ shipped** as a field-pack job feed (`feed/jobicy.ts`, see `field-packs.md`). |
| **Himalayas** | `https://himalayas.app/jobs/api` | Free remote-jobs API. Its terms forbid passing jobs on through feeds, which the hosted feed does, so not used. |
| **Hacker News "Who is Hiring"** | Algolia HN API (`https://hn.algolia.com/api/v1/...`) | Monthly threads; comments are dense with direct careers/ATS links — needs link extraction. |
| **Adzuna** | `https://api.adzuna.com/v1/api/jobs/...` | Free tier, needs app id/key. |
| **USAJobs** | `https://data.usajobs.gov/api/search` | US federal; free, needs a key + email header. **✅ shipped** as a field-pack job feed when a key is set (`feed/usajobs.ts`). |

**Status / recommendation:** **The Muse** and **Remotive** are now shipped (the recommended starting
pair — clean structured feeds). The next candidate is **HN "Who is Hiring"** — noisier, but it yields
lots of direct ATS board links the resolver picks up automatically. The pattern that worked: each
source emits a careers URL and lets `resolve-ats` + `detect-ats-fingerprint` classify it — the source
stays dumb.

**Field-pack employers:** each field pack can ship a list of employers that hire for that field
(see [field-packs.md](field-packs.md#employers-per-pack)), which fills in fields the directory
barely covers.

**Niche job boards** (association career centers and the like) are covered differently: users add
the board's own RSS/Atom feed, and each local scan reads it. See
[job-board-feeds.md](job-board-feeds.md).

### Worked example: an optional-key, personal source (The Muse)

> **Now implemented** in `src/discovery/sources/themuse.ts` along these lines. For a source whose
> key is *required* (Adzuna, USAJobs), self-skip with a warning when the key is unset instead —
> mirroring the LLM scorer's no-key fallback.

- **Endpoint:** `https://api-v2.themuse.com/jobs?[api_key={key}&]page={n}` — paginated, returns
  `{ results: [{ company: { name }, refs: { landing_page }, categories, levels }], page_count }`.
- **Key (optional):** read from `LeadSourceDeps.settings` under a `theMuseApiKey` setting (the
  dashboard's Settings, or the `JOB_HUNTER_THE_MUSE_API_KEY` env var via `settingsWithEnvKey`). With
  no key the request just omits `api_key`; The Muse allows that at a lower rate limit.
- **Personal:** `readonly personal = true`, so it runs on local scans only and never feeds the
  hosted worker's public database.
- **Mapping:** one `CompanyLead` per listing — `company ← results[].company.name`,
  `careersUrl ← results[].refs.landing_page`, `categories ← results[].categories[].name`. Stay dumb
  about ATS specifics; let `resolve-ats` classify the landing page.
- **Pagination:** follow `page` up to `page_count` (cap it, like the Workable connector's `MAX_PAGES`).
- **Attribution / ToS:** The Muse API key is tied to their terms — honor rate limits and attribution.

This is the template for Adzuna and USAJobs too (both key-gated): a new file under
`src/discovery/sources/`, a settings key, registration in `LEAD_SOURCES`, and a self-skip guard
when the key is required.

---

## 3. Directories of companies-by-ATS (analogous to stillhiring.today)

Curated lists you transform into leads — the same shape as the current Airtable source, so the
existing `SharedViewReader` seam already handles any Airtable-backed one.

- **Y Combinator / Work at a Startup** (`workatastartup.com`) — startups whose job pages are mostly
  Ashby/Greenhouse/Lever; high hit-rate against existing connectors.
- **layoffs.fyi** maintains a companion *hiring* list; **trueup.io** and **Wellfound (AngelList)** are
  similar company directories.
- **GitHub curated lists** — several "awesome jobs" / YC-board repos publish maintained
  Greenhouse/Lever/Ashby token lists you can pair with §1 endpoints.
- **Other community Notion/Airtable "still hiring" boards** — same shape as the current source;
  an Airtable share drops straight into the Playwright reader (`AIRTABLE_SHARE_URL` already overrides
  the share for dev/testing).

**Fit:** lowest-effort *content* additions; some are just a different `shareUrl` or a static token
list, not new code.

---

## 4. Programmatic enumeration (no fixed list)

Discover boards at scale instead of from a directory. Higher effort and more care needed around rate
limits and ToS, but uncovers companies no curated list has.

- **Search APIs** (Brave Search API, SerpAPI, Bing Web Search) with ATS dorks:
  `site:boards.greenhouse.io`, `site:jobs.lever.co`, `site:jobs.ashbyhq.com`,
  `site:apply.workable.com`, `site:*.myworkdayjobs.com` → each result host is a board token for §1.
- **Common Crawl index** — query the URL index for hostnames matching ATS domains to harvest board
  tokens in bulk, free.
- **Certificate Transparency** (`crt.sh`) — enumerate subdomains for subdomain-keyed platforms
  (`*.recruitee.com`, `*.bamboohr.com`, `*.breezy.hr`).

**Fit:** these feed §1 — they produce tokens/hosts, which a thin source turns into careers URLs and
hands to the existing resolver. Gate them behind opt-in config and conservative rate limits.

---

## 5. Recovering the skipped (LinkedIn/Indeed) companies

The directory often lists a company's **LinkedIn/Indeed/Glassdoor** page as its careers URL. Those
hosts are on the `unscrapable` list (login-walled + ToS-hostile), so today the scan skips them and
they yield nothing — even though most of those employers *also* run a public ATS board (§1) we
already scrape within terms.

`resolveCareersUrl` (`src/discovery/resolve-careers-url.ts`) recovers that subset **without** touching
the aggregator: it derives candidate board slugs from the company name (`candidateSlugs`, e.g.
"Khan Academy" → `khanacademy`, `khan-academy`) and probes the slug-keyed ATS public APIs by calling
the existing connectors with each candidate token, accepting the first live board (≥1 posting). No
API key, no search engine, no browser, no login; it never throws and every canonical board URL it
returns round-trips through `resolve-ats`.

- **Precision caveat.** ATS slugs collide across unrelated companies, so a bare "slug 200s" is not
  proof of identity. The full-name slug (`candidateRank` 0) is high-confidence; looser first-word
  slugs are not. Before this is wired into the scan to auto-rewrite a lead's careers URL, harden the
  guard with an **independent** identity signal (e.g. fingerprint the company homepage via
  `detect-ats-fingerprint` and confirm it embeds the same board).
- **Size it first.** `npm run analyze:unscrapable` (`scripts/probe-unscrapable.ts`) live-probes the
  skipped companies and reports how many are recoverable, via which ATS, split by confidence — the
  same size-it-before-you-build-it approach `analyze:custom-domains` took for the browser-fallback
  domains. It does **not** change scan behavior.
- **Fit when wired in:** resolve early (rewrite `lead.careersUrl` to the board URL before the crawl in
  `discover.ts`), so scoring/storage/liveness treat it as a normal ATS company and it drops out of
  `/api/companies/manual-review` on its own. Keep it behind opt-in config.

---

## Choosing what to add

| If you want… | Add |
| --- | --- |
| Most coverage for least code | An aggregator source from §2 (The Muse / Remotive) |
| More companies on connectors you already have | A curated token list (§3) + §1 endpoints |
| A new platform you can fully parse | A Workable connector (§1) |
| Breadth beyond any curated list | A search/Common-Crawl enumerator (§4) feeding §1 |

Whatever the source, the contract is the same: return `CompanyLead[]` and merge it in
`discover.ts`'s `collectLeads`. Keep sources "dumb" about ATS specifics — emit a careers URL and let
`resolve-ats` / `detect-ats-fingerprint` classify it. Add anti-bot/ToS-hostile hosts to
`unscrapable.ts` rather than special-casing them in a source.

### Caveats

- **Respect ToS and robots.** The aggregator APIs in §2 are sanctioned; scraping LinkedIn, Indeed,
  Glassdoor, or ZipRecruiter is not — those belong on the `unscrapable` list.
- **Rate-limit and cache.** Several free APIs throttle aggressively; honor their limits and the
  existing inter-request delay/concurrency cap in `discover.ts`.
- **Attribution.** Some sources (RemoteOK, The Muse) require attribution or an API key tied to terms.
- **De-duplication is handled** by `collectLeads` (normalized careers URL), so overlapping sources
  are safe to combine.
