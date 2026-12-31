# Field packs

The skill dictionary is shared by every user, whatever their field. Field packs group it by field
so a user can decide which vocabularies count for them, and so a specialist vocabulary can ship
without changing anyone else's scores.

## What a pack is

A pack is a dictionary category (`skills.category`). `src/domain/field-packs.ts` names the known
ones (`FIELD_PACKS`): engineering, data, security, product, design, customer, sales, marketing,
content, people, operations, finance, legal, education, healthcare, other, and the opt-in
`veterinary` and `nonprofit` packs. A category a user types when adding a skill is treated as a core pack labeled with
its own name.

- **Core packs** are in the dictionary by default.
- **Opt-in packs** (`optIn: true`) are specialist vocabularies. They're left out of the dictionary
  until the user includes them, so their skills and aliases never match anyone else's resume or
  postings. Even so, keep a pack's aliases specific to its field: once a user includes it, an alias
  like `triage` or `pet insurance` would also match bug triage or a benefits list in an unrelated
  posting. Use `veterinary triage` and `pet insurance claims` instead.

## Modes

Stored in the `fieldPacks` setting as a JSON object of pack id → mode; a missing pack is `auto`.

| Mode | Dictionary (parser + scorer) | Counts as one of your areas |
|---|---|---|
| `auto`, core pack | yes | once the profile has `MIN_SKILLS_PER_AREA` (2) of its skills |
| `auto`, opt-in pack | no | no |
| `include` | yes | always |
| `exclude` | no | no |

"Your areas" is the existing step 1 rule: a posting skill only counts toward fit if you have it or
it's in one of your areas (see `skillAreas`). Excluding a pack goes further: its skills are removed
from the dictionary, so they aren't parsed from your resume, aren't matched in postings, and don't
count even if they're already on your profile.

## Where packs apply

- **Scorer:** `HeuristicScorer.fromCatalog` filters the catalog with `activeSkills` and passes the
  included packs as forced areas. Every caller already passes the repository, so no call site
  changed.
- **Resume parsing:** `resumeDictionary` (`src/profile/resume-dictionary.ts`) parses against the
  active dictionary. It also extracts with the full dictionary to find off opt-in packs the resume
  has at least two skills for; those are saved on the profile as `fieldPackSuggestions`, and the
  Skills page offers to include them. Including a suggested pack adds the skills it found
  (`setFieldPackMode`), so the user doesn't have to re-upload. Skills in a pack that's off are never
  offered as "unknown" dictionary additions (`withoutOffPackUnknowns`). If every pack with skills is
  off, the parser recognizes nothing rather than falling back to the built-in list.
- **Claude prompts:** `profileForPrompts` appends the labels of the user's areas to the profile's
  `categories` and adds `excludedFields` ("Fields to ignore: …") when any pack is excluded. Both
  prompt builders print that line only when it's non-empty.
- **Triage:** changing a pack clears `triage-dropped` (`Repository.clearTriageDropped`), the same as
  a skills or role-keyword change. Claude scores are kept; use Re-score.

API: `GET /api/field-packs` and `PUT /api/field-packs/:id` with `{ "mode": "auto" | "include" |
"exclude" }` (see [api.md](api.md)). Dashboard: the Fields card on the Skills page.

## Employers per pack

The company directory is mostly tech, so fields like veterinary medicine and nonprofit work would
get few roles from it alone. Each pack can list employers that hire for that field in
`src/discovery/sources/data/field-pack-employers.json` (pack id → `{ company, careersUrl }`). The
`field-pack-employers` lead source turns them into company leads:

- **Hosted scanner:** crawls every pack's employers (`hostedLeadSources`), so the shared feed
  carries every field.
- **Local full scan:** crawls only packs active in the user's config: core packs unless
  excluded, opt-in packs (veterinary, nonprofit) only once included.
- **Hybrid scan:** keeps every pack employer's postings from the shared feed. Their other roles
  (an engineer at a pet insurer) still matter to users outside the pack, and scoring ranks roles
  from a field the user doesn't work in low. Only the pack job feeds below are filtered by pack.

To add an employer, add it to its pack's list (kept sorted by company) with a careers URL on a
supported ATS (Greenhouse, Lever, Ashby, Breezy, Rippling, SmartRecruiters, Workable, Recruitee,
BambooHR, Workday, UKG, or a Phenom site listed in `connectors/data/phenom-sites.json`). Tests reject URLs that would fall back to the browser connector, unknown
pack ids and duplicates. Check the board actually lists roles before adding it. If a listed board
later answers with 0 postings, the scan warns about it by name, since the employer has probably
moved to another board. Employers should be
national or multi-site employers that hire for the field broadly, not single local clinics or ones
picked for any one person (the hosted scanner crawls every list for every user). Users add local
employers as tracked companies.

## Job feeds per pack

Packs also pull roles from multi-company job APIs, mapped per pack in
`src/discovery/sources/data/field-pack-feeds.json`. Each posting's source is `<provider>:<pack>`
(for example `jobicy:data`), so scans can tell which pack it came from.

- **[Jobicy](https://jobicy.com)** (remote jobs, free, no key): one query per pack by Jobicy
  industry slug. Postings link to the job on Jobicy, which is the credit its terms ask for. It
  only lists the last 7 days, so a role drops out of later scans after that and expires like any
  other unseen posting. There's no veterinary query: Jobicy's keyword search matches text anywhere
  in a listing (benefits included), so "veterinary" returned no real vet roles.
- **[USAJobs](https://developer.usajobs.gov)** (US federal jobs, free key): one query per pack by
  OPM occupational series (for example 0704, Animal Health Technician). Read only when both
  `JOB_HUNTER_USAJOBS_API_KEY` and `JOB_HUNTER_USAJOBS_EMAIL` (the email the key was issued to,
  which USAJobs requires as the User-Agent) are set.

Where they run:

- **Hosted scanner:** every pack's feeds (Jobicy always, USAJobs when the worker has a key).
- **Local full scan:** only the feeds of the user's areas: packs they included, or whose skills
  their profile has (the "Your area" packs in Settings). A broad feed for a field they don't work
  in would only add roles that score low.
- **Hybrid scan:** Jobicy comes from the shared feed, filtered to the user's areas; USAJobs is also
  read locally when the user set a key.

The same areas pick which field-pack boards show under Boards to check
([boards-to-check.md](boards-to-check.md)).

A feed that fails to load, even partway through its pages, keeps its own earlier postings alive for
that scan instead of expiring them, as long as they were last fetched within the outage grace
window (7 days, see [re-scan-behavior.md](re-scan-behavior.md)). A role listed under two packs is kept once, under the first
pack in the file, so a hybrid user who has only the second pack won't see it.

Not included: Himalayas (its API terms forbid passing jobs on through feeds, which the hosted feed
does) and Arbeitnow (EU-only, and commercial use needs a paid agreement).

To add a query, keep Jobicy to at most 6 values per pack (it ignores a filter with too many values
and returns everything) and check the query returns relevant roles first.

## Job boards per pack

Packs can also bring field-specific job boards that publish no feed or API, read like a careers
site: robots.txt first, then the board's job sitemap, then the schema.org `JobPosting` data on each
job page ([sitemap-jobs.md](sitemap-jobs.md)). They're listed in
`src/discovery/sources/data/field-pack-boards.json` (pack id → boards). Each posting's source is
`pack-board:<pack>:<board>`, and its company is the hiring employer the job page names.

- **Role pre-filter:** a board lists thousands of jobs, so only job URLs whose slug contains every
  word of one of the profile's role keywords are considered, before any job page is fetched. With
  no role keywords the board isn't read, and the scan says so.
- **Per-board cap:** `maxJobPages` job pages per scan (plus up to 30 requests for robots.txt and
  sitemaps), spaced at least a second apart. The rest come on later scans; pages already read come
  from the description cache until their `lastmod` changes.
- **Expiry:** a role the scan no longer finds is re-checked at its own job page and expires only
  when that page says it's gone (404/410, a closed-posting notice, or past its `validThrough`).
  Dropping out of the sitemap alone isn't proof. A board's re-checks run one at a time, a second
  apart, at most 50 per scan (oldest first), and stop for that scan at a 403 or 429. Pages left for
  later scans aren't a warning. A warning (a sitemap that can't be read, or no role keywords to search with) holds that
  board's postings for up to a week, as for any feed that fails.
- **Local scans only:** boards are read for the user's areas on local and hybrid scans. The hosted
  scanner never reads them, so their listings aren't republished in the shared feed.

A board is added only after someone reads its terms of use and finds nothing against automated
reading; `terms` records the page, the date it was read and whether republishing is allowed. Boards
whose terms forbid it stay out, as do boards behind a bot challenge. Checked so far (2026-12):

| Board | Field | Outcome |
| --- | --- | --- |
| HospitalRecruiting | Healthcare | Added: terms say nothing against automated reading; robots.txt allows job pages |
| Health eCareers | Healthcare | Not added: terms forbid crawling, scraping and redistributing listings |
| Idealist | Nonprofit | Not added: terms forbid bots, scraping and republishing. The nonprofit pack links to its search instead ([boards-to-check.md](boards-to-check.md)) |

## Adding a pack

1. Add the pack to `FIELD_PACKS`. Make it `optIn: true` unless most users should have it.
2. Add its skills and aliases to `skill-additions.json` under a new `version`, with `category` set
   to the pack id. Prefer specific names ("veterinary anesthesia") and put generic words in aliases.
3. Extend `heuristic-scorer.roles.integration.test.ts`: the engineering and PM profiles' skills and
   scores must be identical before and after the new version, and a profile from the new field
   should rank its roles above other fields once the pack is included.
4. Keep everything field-neutral and person-neutral: test resumes and postings are fictional.
