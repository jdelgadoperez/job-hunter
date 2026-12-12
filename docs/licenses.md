# Licenses

Many roles, remote ones included, can only be filled by someone licensed in a particular place:
"licensed in California", "an active RN license in any state", "multistate compact license". This
covers any licensed field (healthcare, veterinary, nursing, pharmacy, accounting, law, engineering,
teaching, real estate, insurance) and US states, DC, Canadian provinces and territories.

## The user's licenses

`SkillProfile.credentials` is a list of `{ name, jurisdictions }`. Names are free text ("CVT",
"RN"); jurisdictions are canonical full names from `src/domain/jurisdictions.ts`, or
`Multistate compact`. Input accepts names, `US-OH`/`CA-ON` codes, bare US codes and "compact"
(`normalizeCredentials`); anything else is a 400.

- **Resume suggestions:** `buildProfile` calls `suggestCredentials`, which looks for the credentials
  in `src/domain/data/credentials.json` (several fields; short all-caps names like `RN` and `PE`
  match only in caps) and takes jurisdictions spelled out in full on the same line (never bare
  codes, which on a resume line are usually an address or part of the credential, as in "PA-C"). They're saved as
  `suggestedCredentials` and nothing is added until the user confirms on the Skills page. Confirmed
  credentials carry over across resume uploads, like role keywords.
- **Prompts:** triage and deep-score prompts get a `Licenses:` line when the user has any.
- **Triage:** changing credentials clears `triage-dropped`, like a skills change.

## Posting requirements

`extractLicenseRequirement` (`src/domain/licenses.ts`) reads the posting's title and description.
It's conservative: it only reads explicit phrasing, and a posting it can't read gets no tag.

- "licensed / license / licensure / credentialed … in|by|from|within (the state of) X": the clause
  after it is scanned for jurisdictions, so "licensed in Texas or Oklahoma" yields both. Up to four
  words may sit in between ("Licensed Veterinary Technician in Oregon").
- "X licensed", "X-licensed", "an active X license", "X registered".
- "license in any (U.S.) state" sets `anyJurisdiction`; "multistate/compact license", "licensure
  compact" or "NLC" sets `compact`.
- Sentences about the employer's own licensing ("We are licensed in…", "Acme is licensed by the New
  York DFS") and about driver's or commercial driving licenses are skipped.
- Licensing as a business, product or legal activity is blanked out before the scan, so a
  requirement elsewhere in the same sentence still counts:
  - a commercial modifier before any license noun ("software licensing", "SaaS license", "IP
    licensing", "enterprise license");
  - a broader set only before "licensing" ("product licensing", "content licensing", "technology
    licensing", "patent licensing"), since "<word> license" is often a credential ("radiologic
    technology license", "vendor license");
  - a business noun after "licensing" ("licensing revenue", "licensing fees", "licensing and
    royalty agreements"), or a software-only noun after "license" ("license keys", "license
    servers");
  - "license management", unless a jurisdiction or a qualifier like "active", "valid" or "state"
    sits right before it ("Active Ohio license management experience" still reads).

  Only the nouns license / licenses / licensing are touched, never "licensed" or "licensure".
  "Licensing Manager" and "licenses and software licensing in California" are ambiguous and still
  read as a requirement.
- Bare two-letter codes count only in capitals and only as a list right after the license phrase
  ("licensed in CA", "licensed in TX, OK or NM"). Elsewhere words like "OR", "IN" or "PA" are too
  often not states.
- Postings that never mention licensing skip the scan entirely (a cheap pre-check), since the
  matches endpoint runs it on every listed posting.

`licenseStatus` compares the requirement with the user's credentials:

| Status | When |
|---|---|
| `unknown` | the user listed no credentials (or none with a jurisdiction), or the posting only mentions a compact |
| `met` | any-state, a compact the user holds, or any named jurisdiction the user holds |
| `unmet` | the posting names jurisdictions and the user holds none of them |

The check matches on jurisdiction only, not on which credential: someone licensed as an RN in
Texas isn't flagged on a "CPA licensed in Texas" role. Their skills already keep such roles low.

## Where it shows

`GET /api/matches` adds `license: { requirement, status, description }` to each match in `items`
whose posting states a requirement, and `?hideUnlicensed=true` drops `unmet` ones. The dashboard tags
unmet matches "Needs a license in …" and shows a "Hide roles I'm not licensed for" toggle once the
user has listed a license. Nothing is ever hidden by default, and the step 1 score is unchanged:
eligibility is shown, not folded into the score.

## Out of scope

Verifying licenses against registries, reciprocity/endorsement between jurisdictions, compact
membership lists, and countries outside the US and Canada.
