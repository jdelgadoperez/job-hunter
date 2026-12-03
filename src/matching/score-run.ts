import type { ScoreProgressEvent } from "@app/domain/score-progress";
import type { JobPosting, MatchResult, Scorer, SkillProfile, Warning } from "@app/domain/types";
import { errorMessage } from "@app/net/error-message";
import type { ScorerTag, ScoringCandidate } from "@app/storage/repository";
import pLimit from "p-limit";
import { type CostEstimate, estimateCost } from "./cost-estimate";
import { applyRemotePenalty } from "./heuristic-scorer";
import type { LlmTriager } from "./llm-triager";
import { isOffCountryNonStarter } from "./location-filter";
import { resolvePostingRemote } from "./remote-filter";
import type { TriageItem } from "./triage-prompt";
import { isUsageLimitError } from "./usage-limit-error";

export { isUsageLimitError } from "./usage-limit-error";

const WARNING_SOURCE = "score";

// Deep scores are independent network-bound LLM calls, so a small concurrency cap turns the serial
// wait into parallel throughput without hammering the provider (mirrors runScan's SCORE_CONCURRENCY).
const DEEP_SCORE_CONCURRENCY = 4;

export type ScoreOptions = {
  minHeuristic: number;
  /** Max postings to deep-score this run (taken from the triage survivors, best heuristic first). */
  limit: number;
  /** Max not-yet-triaged titles to send to triage this run (never below `limit`; defaults to it). */
  triageLimit?: number;
  remoteOnly: boolean;
  rescore: boolean;
  dryRun: boolean;
  batchSize: number;
  cost: { perTriageTitleUsd: number; perDeepScoreUsd: number };
  // When set, known-foreign non-remote roles are excluded from the LLM and penalized.
  homeCountry?: string;
};

export type ScoreStageCounts = {
  inDb: number;
  afterRemote: number;
  afterHeuristic: number;
  afterCap: number;
  alreadyScoredSkipped: number;
  triageTitles: number;
  /** Titles triage rejected this run (remembered, so later runs skip them). */
  triageDropped: number;
  /** Postings skipped because an earlier run's triage already rejected their title. */
  previouslyDropped: number;
  deepScored: number;
  /** Non-remote postings saved a penalized heuristic score this run (only under remoteOnly). */
  remotePenalized: number;
  /** Known-foreign non-remote postings saved a penalized heuristic score this run (only with homeCountry). */
  locationPenalized: number;
};

export type ScoreOutcome = {
  counts: ScoreStageCounts;
  estimate: CostEstimate;
  warnings: Warning[];
  abortedOnLimit: boolean;
};

/** Structural repo subset score-run needs — keeps the orchestrator unit-testable without SQLite. */
export type ScoreRepo = {
  countLivePostings(): number;
  listPostingsForScoring(opts: { minHeuristic: number }): ScoringCandidate[];
  saveMatchResult(id: string, result: MatchResult, scorer: ScorerTag): void;
};

/**
 * Run the `score` pipeline over postings already in the DB: heuristic gate → remote filter (the
 * repo query applies the floor) → cap → skip-already-scored → batch title-triage → deep score.
 * Dry-run computes the plan + estimate and returns before any LLM call. Deep-scoring aborts on the
 * first usage-limit error (no point hammering a hard limit). Never throws; warnings are collected.
 */
export async function runScoreRun(deps: {
  repo: ScoreRepo;
  profile: SkillProfile;
  triager: LlmTriager;
  scorer: Scorer;
  options: ScoreOptions;
  onWarning?: (warning: Warning) => void;
  onProgress?: (event: ScoreProgressEvent) => void;
}): Promise<ScoreOutcome> {
  const { repo, profile, triager, scorer, options, onWarning, onProgress } = deps;
  const warnings: Warning[] = [];
  const warn = (message: string) => {
    const warning = { source: WARNING_SOURCE, message };
    warnings.push(warning);
    onWarning?.(warning);
  };

  // True total of non-expired postings in the DB, before any filtering.
  const inDb = repo.countLivePostings();

  // Heuristic gate is applied by the query (score >= minHeuristic).
  const gated = repo.listPostingsForScoring({ minHeuristic: options.minHeuristic });

  // When remoteOnly is on, partition rather than filter:
  //   - Remote candidates proceed through the full pipeline (triage → LLM deep-score).
  //   - Non-remote candidates skip the LLM but are saved with a penalized heuristic score,
  //     so they appear in Matches ranked low rather than being absent.
  // When remoteOnly is off, no partition and no penalty — same pipeline as before.
  let afterRemote: ScoringCandidate[];
  let nonRemotePenalized: ScoringCandidate[];

  if (options.remoteOnly) {
    afterRemote = gated.filter((c) => resolvePostingRemote(c.posting));
    nonRemotePenalized = gated.filter((c) => !resolvePostingRemote(c.posting));
  } else {
    afterRemote = gated;
    nonRemotePenalized = [];
  }

  // Second, independent gate: with a home country set, roles that are KNOWN-foreign and not remote
  // are non-starters — keep them out of the LLM (saves tokens) and penalize them like non-remote
  // roles. Derived from afterRemote, so a role already excluded by remoteOnly can't also land here
  // (no double penalty by construction). location tag takes precedence when both would apply.
  const offCountry = options.homeCountry
    ? afterRemote.filter((c) => isOffCountryNonStarter(c.posting, options.homeCountry))
    : [];
  const inCountryOrKept = options.homeCountry
    ? afterRemote.filter((c) => !isOffCountryNonStarter(c.posting, options.homeCountry))
    : afterRemote;

  // Drop already-LLM-scored postings BEFORE applying the cap (unless --rescore). Order matters:
  // the query returns rows best-heuristic-first, and already-scored rows cluster at the top (they
  // were the best matches, scored on a prior run). Capping first would spend the limit re-covering
  // that already-scored top slice, so a larger --limit could score FEWER new postings. Filtering
  // first makes `limit` mean "up to N postings not yet scored", which is what the user expects.
  const notYetScored = options.rescore
    ? inCountryOrKept
    : inCountryOrKept.filter((c) => !c.alreadyLlmScored);
  // Post-location-filter: off-country roles are penalized (below), not counted as skipped here.
  const alreadyScoredSkipped = inCountryOrKept.length - notYetScored.length;
  // Titles an earlier triage rejected stay rejected (no point paying again) unless --rescore.
  const notYetTriaged = options.rescore
    ? notYetScored
    : notYetScored.filter((c) => c.scorer !== "triage-dropped");
  const previouslyDropped = notYetScored.length - notYetTriaged.length;
  // Two caps: triage looks at up to `triageLimit` titles (cheap), and deep-scoring takes up to
  // `limit` of the survivors (expensive). Both keep the query's best-heuristic-first order.
  // The triage cap never undercuts the deep-score cap.
  const triageCap = Math.max(options.triageLimit ?? options.limit, options.limit);
  const eligible = notYetTriaged.slice(0, triageCap);
  const maxDeepScores = Math.min(options.limit, eligible.length);

  // Determine which non-remote postings get a penalized heuristic score (the actual save happens
  // after the dry-run gate). These never reach the triager or LLM, so there's no cost and no
  // usage-limit risk. The penalty is applied to the posting's EXISTING result — preserving its
  // matched/missing skills and rationale — and exactly ONCE: a row already tagged
  // `heuristic-remote-penalized` is skipped so repeated remote-only runs don't compound the penalty.
  // Already-LLM-scored rows are skipped too (unless --rescore), matching the remote path. The cap is
  // respected so a remote-only run doesn't do unbounded writes.
  // A remembered triage drop is left alone: re-tagging it would forget the drop.
  const nonRemoteToPenalize = nonRemotePenalized
    .filter((c) => c.scorer !== "heuristic-remote-penalized" && c.scorer !== "triage-dropped")
    .filter((c) => options.rescore || !c.alreadyLlmScored)
    .slice(0, options.limit);

  // Same shape as nonRemoteToPenalize, but for known-foreign non-remote roles. Idempotency is
  // guarded on the LOCATION tag so repeated runs don't compound the penalty.
  const offCountryToPenalize = offCountry
    .filter((c) => c.scorer !== "heuristic-location-penalized" && c.scorer !== "triage-dropped")
    .filter((c) => options.rescore || !c.alreadyLlmScored)
    .slice(0, options.limit);

  const counts: ScoreStageCounts = {
    inDb,
    afterRemote: afterRemote.length,
    afterHeuristic: gated.length,
    // Postings selected for triage this run (already-scored and already-dropped removed, then capped).
    afterCap: eligible.length,
    alreadyScoredSkipped,
    triageTitles: eligible.length,
    triageDropped: 0,
    previouslyDropped,
    deepScored: 0,
    remotePenalized: nonRemoteToPenalize.length,
    locationPenalized: offCountryToPenalize.length,
  };

  const estimate = estimateCost({
    triageTitles: eligible.length,
    deepScores: maxDeepScores,
    batchSize: options.batchSize,
    cost: options.cost,
  });

  if (options.dryRun) {
    return { counts, estimate, warnings, abortedOnLimit: false };
  }

  onProgress?.({ kind: "planning" });

  for (const c of nonRemoteToPenalize) {
    repo.saveMatchResult(c.posting.id, applyRemotePenalty(c.current), "heuristic-remote-penalized");
  }

  for (const c of offCountryToPenalize) {
    repo.saveMatchResult(
      c.posting.id,
      applyRemotePenalty(c.current),
      "heuristic-location-penalized",
    );
  }

  // Stage 4 — batch title triage (fail-open inside the triager for ordinary errors), one batch at a
  // time, best heuristic first, stopping once `limit` titles are kept: triaging further would pay
  // for kept titles this run can't deep-score (they'd just be triaged again next run).
  // A usage-limit error from triage propagates out of the triager (it does NOT fail-open those);
  // catch it here so we can abort cleanly without entering the deep-score loop.
  onProgress?.({ kind: "triaging", total: eligible.length });

  const kept: ScoringCandidate[] = [];
  let triaged = 0;
  for (let start = 0; start < eligible.length && kept.length < options.limit; ) {
    const batch = eligible.slice(start, start + options.batchSize);
    start += batch.length;
    const items: TriageItem[] = batch.map((c) => ({
      id: c.posting.id,
      title: c.posting.title,
      ...(c.posting.location ? { location: c.posting.location } : {}),
    }));

    let keptIds: Set<string>;
    try {
      ({ keptIds } = await triager.triage(profile, items));
    } catch (error) {
      if (isUsageLimitError(error)) {
        counts.triageTitles = triaged;
        warn("hit the provider usage limit during triage; no postings were deep-scored");
        return { counts, estimate, warnings, abortedOnLimit: true };
      }
      throw error; // unexpected: let it bubble (triager should not throw non-limit errors)
    }
    triaged += batch.length;

    for (const c of batch) {
      if (keptIds.has(c.posting.id)) {
        kept.push(c);
      } else if (c.scorer === "heuristic" || c.scorer === "triage-dropped") {
        // Remember the rejection on its plain heuristic result. A Claude score (under --rescore) or
        // a penalized score is left as it is, so neither is lost or penalized twice later.
        repo.saveMatchResult(c.posting.id, c.current, "triage-dropped");
        counts.triageDropped += 1;
      }
    }
  }
  counts.triageTitles = triaged;
  const survivors = kept.slice(0, options.limit);
  onProgress?.({ kind: "triaged", kept: kept.length, total: triaged });

  // Stage 5 — deep score concurrently (bounded). Once a usage-limit error surfaces we stop launching
  // new work; scores already in flight are allowed to finish (no point discarding completed work).
  // JS is single-threaded, so the `counts.deepScored += 1` and synchronous `saveMatchResult` after
  // each await can't interleave mid-statement.
  const limit = pLimit(DEEP_SCORE_CONCURRENCY);
  let abortedOnLimit = false;
  await Promise.all(
    survivors.map((candidate) =>
      limit(async () => {
        if (abortedOnLimit) return; // a prior task hit the hard limit — don't start new ones.
        try {
          const result = await scoreOne(scorer, profile, candidate.posting);
          repo.saveMatchResult(candidate.posting.id, result, "llm");
          counts.deepScored += 1;
          // Concurrent loop: `index` is the completion count (how many are done), not launch order,
          // so the counter rises monotonically 1..survivors.length as scores land.
          onProgress?.({
            kind: "scoring",
            index: counts.deepScored,
            total: survivors.length,
            title: candidate.posting.title,
          });
        } catch (error) {
          if (isUsageLimitError(error)) {
            abortedOnLimit = true;
            return;
          }
          warn(`deep score failed for ${candidate.posting.title}: ${errorMessage(error)}`);
        }
      }),
    ),
  );
  if (abortedOnLimit) {
    warn(
      `hit the provider usage limit after ${counts.deepScored} deep score(s); ` +
        `${survivors.length - counts.deepScored} remaining were not scored`,
    );
  }

  onProgress?.({ kind: "done", deepScored: counts.deepScored });

  return { counts, estimate, warnings, abortedOnLimit };
}

/** Await a `Scorer.score` whether it returns a value or a promise. */
async function scoreOne(
  scorer: Scorer,
  profile: SkillProfile,
  posting: JobPosting,
): Promise<MatchResult> {
  return scorer.score(profile, posting);
}
