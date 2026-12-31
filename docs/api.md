# Local HTTP API

`job-hunter serve` starts a [Hono](https://hono.dev) server (default port 48373) that serves the
dashboard's static build and the JSON API it reads from. The app is built in
[`src/server/app.ts`](../src/server/app.ts); the client-side contract (zod schemas) is in
[`web/src/api.ts`](../web/src/api.ts).

The server binds to loopback only and rejects requests whose `Host` header isn't a loopback name
(a DNS-rebinding guard). Writes (any method but GET/HEAD/OPTIONS) are refused with `403` when the
browser marks them as coming from elsewhere: an `Origin` other than the server's own (another site,
another local app on a different port, or `null`) or `Sec-Fetch-Site: cross-site`. Requests without those headers, like the CLI or curl, are
unaffected. Secret settings are write-only: `GET /api/settings` reports whether a key is
set, never its value. Domain validation errors (`ApplicationError`) come back as `400`.

## Health

| Endpoint | Purpose |
| --- | --- |
| `GET /api/health` | liveness check |
| `GET /api/version` | installed version and whether an update is available |
| `POST /api/update` · `GET /api/update/status` | update job-hunter in place (runs `update.sh` / `update.ps1`), then poll `idle` / `running` / `restarting` / `done` / `error` with the current step and a log tail. `409` while a scan or deep-score runs (or an update already is), `400` when the install isn't a git checkout |

## Matches, profile, skills

| Endpoint | Purpose |
| --- | --- |
| `GET /api/matches?minScore=` | one page of ranked matches: `{ items, total, countries, unknownLocation }`. `limit` (default 50, max 500) and `offset` pick the page; `sort` is `score` (default), `posted` or `company`. Items leave out the posting's description. Each carries `license` when its posting states a license requirement, and `hideUnlicensed=true` drops ones the user isn't licensed for |
| `PUT\|DELETE /api/matches/:id/action` | save / dismiss / mark-applied a match (or clear the action) |
| `GET /api/profile` | the skill profile (with suggested role keywords, skills-list items the dictionary doesn't know, and which parser ran) |
| `POST /api/profile` | upload a resume (`.txt`/`.md`/`.pdf`/`.docx`) or post `{ "resumeText": … }`; adds a Claude pass when the `resumeParser` setting is `ai` and a key is set |
| `PUT /api/profile/skills` | replace the profile's skill list |
| `PUT /api/profile/credentials` | replace the profile's licenses: `{ "credentials": [{ "name": "RN", "jurisdictions": ["Texas", "compact"] }] }` ([licenses.md](licenses.md)) |
| `PUT /api/profile/role-keywords` | replace the profile's role (title) keywords |
| `GET\|POST /api/skills` · `DELETE /api/skills/:name` | the skill dictionary |
| `GET /api/field-packs` · `PUT /api/field-packs/:id` | the dictionary grouped by field, with each field's mode (`auto` / `include` / `exclude`) and whether it counts; PUT `{ "mode": … }` returns the updated list ([field-packs.md](field-packs.md)) |
| `GET\|POST /api/skills/aliases` · `DELETE /api/skills/aliases/:alias` | other spellings of dictionary skills (`{ "alias": "k8s", "skill": "kubernetes" }`) |
| `GET\|PUT /api/settings` | settings (secret keys are write-only) |

## Companies

| Endpoint | Purpose |
| --- | --- |
| `GET\|POST /api/companies` · `DELETE /api/companies?url=` | tracked companies (add/remove) |
| `GET /api/companies/all` | every known company with its scan method, open roles, last-checked time, and latest failure |
| `GET /api/companies/needs-attention` | companies failing on several consecutive scans |
| `GET /api/companies/manual-review` | directory companies on hosts we don't auto-scan (LinkedIn/Indeed/…) |
| `GET /api/search-links?keyword=&remote=` · `POST /api/search-links/:id/opened` | search links for boards job-hunter can't read, filled from the profile; `opened` records when the user last opened one (see [boards-to-check.md](boards-to-check.md)) |
| `POST /api/search-links` · `PUT\|DELETE /api/search-links/:id` | add, replace or remove a search board of the user's own (`{ "name": "…", "url": "https://…", "keyword": "q", "location": "where", "remote": "remote=true" }`; only `name` and `url` are required). Built-in boards can't be changed |
| `GET\|POST /api/job-board-feeds` · `DELETE /api/job-board-feeds?url=` | RSS/Atom job-board feeds read on local scans (`{ "url": "https://…", "name": "…" }`; see [job-board-feeds.md](job-board-feeds.md)) |

## Scans and scoring

Scans and deep-scores run as background jobs; start one, then poll its status. While an update
is running (or waiting on a restart), starting one returns `503`.

| Endpoint | Purpose |
| --- | --- |
| `POST /api/scan` · `GET /api/scan/status` | start a background scan, then poll its live status |
| `POST /api/scan/retry-failed` | rescan only the needs-attention companies |
| `GET /api/scans/latest` | the most recent scan's summary (directory delta, counts) |
| `POST /api/score/preview` | the deep-score plan and estimated cost (no spend) |
| `POST /api/score` · `GET /api/score/status` | start a deep-score run, then poll its progress |

## Applications and documents

Local-only; never part of the hosted feed.

| Endpoint | Purpose |
| --- | --- |
| `GET\|POST /api/applications` · `GET /api/applications/stats` | list / add applications, counts by status |
| `GET\|PATCH\|DELETE /api/applications/:id` | one application (with notes); edit; delete |
| `POST /api/applications/:id/notes` | add a dated note |
| `POST /api/applications/:id/archive` · `…/unarchive` | archive a closed application, or restore it |
| `GET\|POST /api/applications/:id/documents` | list / attach documents |
| `GET\|PUT\|DELETE /api/applications/:id/documents/:docId` | read / edit (notes only) / delete a document |
| `GET /api/applications/:id/documents/:docId/raw` | the file itself (inert types inline, everything else as a sandboxed download) |
