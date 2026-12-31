# Resume parsing

How an uploaded resume becomes the skill profile that every posting is scored against. The code is
`src/profile/resume-profile.ts` (entry point for the server and CLI), `build-profile.ts`,
`skills-section.ts` and `enrich-with-ai.ts`.

## Keyword parser (always runs)

1. **Dictionary match.** `extractSkills` finds each skill in the dictionary (`skills` table) as a
   whole word. The dictionary is the seeded taxonomy, plus curated additions, plus anything the
   user adds on the Skills page.
2. **Aliases.** `skill_aliases` maps other spellings to a dictionary skill (`k8s` → kubernetes,
   `tailwind` → tailwind css). An alias hit counts as the canonical skill. The same map is used when
   scoring postings, so an alias in a job description matches too. Deleting a skill drops its
   aliases; adding a skill whose name is an alias drops that alias.
3. **Skills-section harvest.** `harvestSkillListItems` reads the resume's skills lists ("Skills:
   a, b, c" lines, and list lines under a Skills-style heading). Items the dictionary doesn't
   recognize come back on the profile as `unknownSkills`, and the Skills page offers each one as an
   "add to dictionary" chip. Nothing is added automatically.
4. **Role-keyword suggestions** come from the resume's title lines (`suggest-role-keywords.ts`).
   The title vocabulary covers several job families (engineering, product, design, data,
   marketing, sales, recruiting, customer success, operations), because every user shares it.
   Each suggested keyword must match the title it came from under `titleHasKeyword`; add a
   `TITLE_ALIASES` entry in `src/domain/title-keywords.ts` when a suggestion maps several title
   spellings to one keyword (e.g. "Product Lead" and "Product Management" → `product manager`).

The profile records `parsedWith: "keywords"`.

## Curated additions

`src/domain/data/skill-additions.json` holds dictionary skills and aliases added after the original
seed, each tagged with the version that introduced it. On startup (`serve` and the CLI),
`ensureSkillDictionary` first seeds the bundled dictionary if it's empty (a fresh install that
skipped setup). Then, as in setup, `topUpSkillDictionary` inserts entries newer than the
database's `skillAdditionsVersion` setting and records the new version. Existing rows are left alone, so a user's category edits survive, and a
skill the user deleted only comes back if a later version re-introduces it. To ship more: add
entries with `since` set to a new version number and bump `version`.

Version 3 adds product-management skills and aliases (PRDs, experimentation, A/B-test spellings,
roadmaps, customer interviews, product analytics tools). `heuristic-scorer.roles.integration.test.ts` scores a
PM profile and an engineering profile against the shipped dictionary and checks that the
engineering scores are identical before and after the new version: run it whenever you add
entries for one field, so the addition can't quietly reshuffle another field's results. Skip bare
words that appear in most postings' boilerplate ("growth", "pricing", "retention", "heap"), and
one-word aliases that engineers write too ("roadmap", "prioritization", "experiments"): an alias
like that can give a non-PM profile a product skill area and lift PM postings in its results.

Version 5 adds the opt-in nonprofit pack (fundraising, grants, donor and volunteer work, program
evaluation, donor databases). It works like the version 4 pack below.

Version 4 adds the opt-in veterinary pack (credentials such as CVT/RVT/LVT, the VTNE, clinical and
practice-software skills). Opt-in packs stay out of the parser's dictionary until the user includes
them, and a resume with enough of their skills gets a suggestion instead. See
[field-packs.md](field-packs.md).

## Claude pass (optional)

Settings → **Resume parsing** → *Keywords + Claude* stores `resumeParser = "ai"`. With that set and
an Anthropic key available, uploads run the keyword parser first and then one structured Claude call
(`resume-ai.ts`, the scorer model at low effort). Claude returns skills with a verbatim quote from
the resume as evidence, and title keywords. `enrichProfileWithAi` keeps a claim only if the quote is
really in the resume and mentions the skill; others are dropped with a warning. Kept skills the
dictionary knows join the profile; new ones become `unknownSkills` carrying Claude's category. Title
keywords join the suggestions only if they appear in the resume.

If the call fails or times out (60 s, one retry), the keyword profile is saved unchanged with `parsedWith: "ai-fallback"` and a
warning, so an upload never fails because of Claude. A successful pass records `parsedWith: "ai"`.
The Skills page shows which parser ran, which makes it easy to compare the two on the same resume.
