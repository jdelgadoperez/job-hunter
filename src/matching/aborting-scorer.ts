import type { JobPosting, MatchResult, Scorer, SkillProfile } from "@app/domain/types";
import type { LlmClient } from "./llm-client";
import { MatchPayloadSchema } from "./llm-schema";
import { buildScorePrompt, toMatchResult } from "./score-prompt";

/**
 * A `Scorer` for the deep-score pass (`runScoreRun`). Unlike `LlmScorer`, it never falls back to the
 * heuristic: any failure (a usage-limit error, a network blip, a reply that doesn't match the schema)
 * throws. `runScoreRun` then aborts the run on a usage limit, and otherwise warns and leaves the
 * posting's keyword score in place, so it is picked up again by the next run. A fallback here would
 * be saved as a Claude score and never retried.
 *
 * Shared by the CLI (`score` command) and the web server (`createScoreRunner`) so the abort
 * semantics can't drift between the two entry points.
 */
export function createAbortingScorer(deps: { client: LlmClient; remoteOnly: boolean }): Scorer {
  const { client, remoteOnly } = deps;
  return {
    score: async (profile: SkillProfile, posting: JobPosting): Promise<MatchResult> => {
      const payload = await client.score(buildScorePrompt(profile, posting, remoteOnly));
      const parsed = MatchPayloadSchema.safeParse(payload);
      if (!parsed.success) throw new Error("the reply didn't match the expected score format");
      return toMatchResult(parsed.data);
    },
  };
}
