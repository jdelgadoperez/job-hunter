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
- **CLI:** `job-hunter boards [-k <keyword>] [--remote | --no-remote]`, and `boards add`, `edit` and
  `remove` for your own boards. A scan ends with a pointer to it.
- **API:** `GET /api/search-links?keyword=&remote=`, `POST /api/search-links/:id/opened`,
  and `POST`, `PUT` and `DELETE` for the user's own boards (see [api.md](api.md)).

## Your own boards

Add any board you check by hand; it shows after the built-in ones, with its own "last opened"
date. In the dashboard, use **Add a board**; your boards also get **Edit** and **Remove**. From the
CLI:

```bash
job-hunter boards add "https://jobs.example.org/search" --name "Example Jobs" \
  --keyword-param q --location-param where --remote-param remote=true
job-hunter boards edit "Example Jobs" --location-param ""   # an empty value clears a filter
job-hunter boards remove "Example Jobs"
```

To find the parameters, run a search on the board and look at the address of the results page. In
`https://jobs.example.org/search?q=nurse&where=Canada&remote=true&sort=date`, the keyword parameter
is `q`, the location parameter is `where`, and the remote filter is `remote=true` (a parameter
with its value). You can paste that whole address: the values of the parameters you name are
dropped and filled in from your filters each time, and the rest (`sort=date`) stays. If the address
doesn't show a filter, or shows it after a `#`, leave it out.

- The location filled in is your home country's name. If a board takes "Remote" as a location, use
  the same parameter for both (`--location-param l --remote-param l=Remote`); the remote filter
  wins when it's on.
- Only `http://` and `https://` addresses are accepted. The address is checked as text only;
  job-hunter doesn't open it, so try the link once yourself.
- Your boards are stored in the local database (the `userSearchBoards` setting) and never leave
  your computer.

## Filters

From the user's profile and settings: the keyword (first role keyword unless overridden), the
remote-only setting, and the home country. Each board only gets the filters it supports, and the
link lists them (`keyword`, `remote`, `location`, `last week`), so an unsupported filter never
breaks a link. Boards limited to one country (Indeed's US site, ZipRecruiter, Monster, USAJobs, jobs.ac.uk) only show for
users in that country, or with no country set.

## The built-in list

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

Google Jobs gets the keyword only: the parameter it had for remote roles is retired. ZipRecruiter
and Monster take "Remote" as the location. ZipRecruiter has no last-week filter (it offers 1, 5, 10
or 30 days), so its link doesn't set one, and no last-week parameter has been confirmed for Monster.

Cornell's veterinary job board blocks automated requests like the AVMA, NAVTA and AAHA career
centers do (#218). Its link opens the plain search page, as theirs do; no URL filters have been
confirmed for it.
