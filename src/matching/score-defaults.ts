/**
 * Default options for the deep-score pipeline, shared by the CLI `score` command (via `parse.ts`)
 * and the server's score-runner so the two entry points can't drift.
 */

/**
 * Heuristic-score floor for gating which postings reach title triage. Kept low on purpose: the
 * keyword score is a coarse filter, and the cheap title triage is better at dropping mismatches
 * than a high keyword cutoff (which mostly hid real matches with sparse descriptions).
 */
export const DEFAULT_MIN_HEURISTIC = 20;

/**
 * Cap on how many not-yet-triaged titles a single run sends to title triage (best heuristic first).
 * Separate from the deep-score cap so triage can look past the top slice. Titles triage drops are
 * remembered (`triage-dropped`), so later runs only pay for new postings.
 */
export const DEFAULT_TRIAGE_LIMIT = 500;

/** Cap on how many postings a single deep-score run will LLM-score. */
export const DEFAULT_SCORE_LIMIT = 100;
