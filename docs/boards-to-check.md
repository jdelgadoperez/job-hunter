# Boards to check (search links)

Some of the best boards for a field can't be read by job-hunter:

- **LinkedIn, Indeed, Glassdoor** forbid automated access, so job-hunter never scrapes them
  (`src/discovery/unscrapable.ts`).
- **Many association career centers** (veterinary associations, for example) run on a hosted
  platform behind a Cloudflare bot challenge that blocks every automated request, even
  `robots.txt` and the sitemap (see #218). Getting past it would mean evading their protection, so
  job-hunter doesn't try.
- **Some boards forbid automated access, or offer nothing to read** (see #266). The
  higher-education boards on the Madgex platform publish per-search RSS, but The Chronicle of
  Higher Education's terms ban robots and automated gathering and allow personal use only, Inside
  Higher Ed's terms ban bots and allow non-commercial use only, and THE Unijobs blocks its feed in
  `robots.txt`. jobs.ac.uk isn't a Madgex site and offers no `/jobsrss/` feed. The education pack
  links to all four instead.

Instead of reading these boards, job-hunter **links** to them. It builds a search URL for each
board with the user's filters filled in, and the user's own browser opens it. **job-hunter never
sends a request to these boards**, not even to check a link.

## Where it shows

- **Dashboard:** Companies → **Other sources** → **Boards to check** (below the companies
  table). Pick a keyword (your role keywords are offered) and the remote filter; each board's link
  says which filters it applied and when you last opened it. The same card lists directory
  companies that only post on those boards.
- **CLI:** `job-hunter boards [-k <keyword>] [--remote | --no-remote]`. A scan ends with a pointer
  to it.
- **API:** `GET /api/search-links?keyword=&remote=`, `POST /api/search-links/:id/opened`
  (see [api.md](api.md)).

## Filters

From the user's profile and settings: the keyword (first role keyword unless overridden), the
remote-only setting, and the home country. Each board only gets the filters it supports, and the
link lists them (`keyword`, `remote`, `location`, `last week`), so an unsupported filter never
breaks a link. Boards limited to one country (Indeed's US site, USAJobs, jobs.ac.uk) only show for
users in that country, or with no country set.

## The list

`src/discovery/sources/data/search-links.json`. Each board has an `id`, `name`, `packs` (`"all"`
or field-pack ids, shown only when one of them is among the user's pack areas: packs they included,
or whose skills their profile has), optional `countries`, the search `url`,
and the parameter names it uses: `keyword` (leave it out for boards whose search keeps filters
out of the URL; the link then opens the plain search page and says "no filters"), `location`, `remote` (parameters for a remote filter),
`remoteLocation` (for boards that take "Remote" as a location instead), and `recent` (posted in the
last week).

To add a board, run a search on it in a browser with each filter you want, copy the URL, and map
its parameters into an entry. Test the generated link in a browser before submitting. Field-pack
boards should serve the whole field, not one employer; a national board sets `countries`.
