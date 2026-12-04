import { extractSkills, type SkillAliases } from "@app/domain/extract-skills";
import { normalizeSkill } from "@app/domain/normalize";
import { titleKeywordHits } from "@app/domain/title-keywords";
import type { JobPosting, MatchResult, Scorer, SkillProfile } from "@app/domain/types";

/** Share of the score that comes from the title when the profile has role keywords. */
const TITLE_WEIGHT = 0.4;

/**
 * Matched skills needed for full skill credit. Below this the skill fit is scaled down, so a
 * posting that names a single skill you have (often a stray word like "rest" or "python" in an
 * unrelated role) can't score as high as one that matches several.
 */
export const FULL_EVIDENCE_SKILLS = 3;

/** Role-keyword hits in a title needed for full title credit (each hit earns a share). */
export const TITLE_HITS_FOR_FULL_CREDIT = 2;

/**
 * A dictionary category counts as one of "your skill areas" once the profile has at least this
 * many skills in it. Posting skills outside your areas (benefits boilerplate like "onboarding" or
 * "tax", or another field's tools) are ignored instead of counting as skills you're missing.
 */
export const MIN_SKILLS_PER_AREA = 2;

/**
 * The multiplier applied to a non-remote posting's heuristic score when the user prefers remote.
 * A 40% reduction keeps a strong on-site match ranked above a weak one, but below remote matches.
 * Named constant — never an inline literal.
 */
export const REMOTE_PENALTY_FACTOR = 0.6;

/**
 * Apply the remote penalty to a heuristic MatchResult. Pure: returns a new object with the
 * score scaled by REMOTE_PENALTY_FACTOR and clamped to ≥ 0. Only called by score-run.ts
 * for non-remote postings when the user prefers remote-only.
 */
export function applyRemotePenalty(result: MatchResult): MatchResult {
  return {
    ...result,
    score: Math.max(0, Math.round(result.score * REMOTE_PENALTY_FACTOR)),
  };
}

/** The repo subset the factory reads: the skill dictionary with each skill's category. */
export type SkillCatalog = {
  listSkills(): { name: string; category: string }[];
  getSkillAliasMap?(): ReadonlyMap<string, string>;
};

/**
 * Free keyword scorer, used for every posting at scan time and as the deep-score gate/ordering.
 *
 * score = 100 × (skillWeight × skillFit × evidence + titleWeight × titleFit), where
 * - skillFit = matched ÷ posting skills in your skill areas (see MIN_SKILLS_PER_AREA),
 * - evidence = min(1, matched ÷ FULL_EVIDENCE_SKILLS),
 * - titleFit = min(1, role-keyword hits in the title ÷ TITLE_HITS_FOR_FULL_CREDIT).
 * With no role keywords the title term is dropped and skills carry the whole score.
 * Without category data (the offline default dictionary) every posting skill counts.
 */
export class HeuristicScorer implements Scorer {
  private readonly categories: ReadonlyMap<string, string>;

  constructor(
    private readonly dictionary?: string[],
    categories?: ReadonlyMap<string, string>,
    private readonly aliases?: SkillAliases,
  ) {
    this.categories = categories ?? new Map();
  }

  /** Build from the repository's dictionary (names + categories); falls back to the default list. */
  static fromCatalog(catalog: SkillCatalog): HeuristicScorer {
    const skills = catalog.listSkills();
    if (skills.length === 0) return new HeuristicScorer();
    return new HeuristicScorer(
      skills.map((s) => s.name),
      new Map(skills.map((s) => [normalizeSkill(s.name), s.category])),
      catalog.getSkillAliasMap?.(),
    );
  }

  score(profile: SkillProfile, posting: JobPosting): MatchResult {
    const text = `${posting.title}\n${posting.description}`;
    const profileSkills = new Set(profile.skills);
    const areas = this.skillAreas(profile.skills);
    // Skills you have always count; other skills count only when they're in one of your areas.
    const postingSkills = extractSkills(text, this.dictionary, this.aliases).filter(
      (skill) =>
        areas === undefined ||
        profileSkills.has(skill) ||
        areas.has(this.categories.get(skill) ?? ""),
    );

    const matchedSkills = postingSkills.filter((skill) => profileSkills.has(skill));
    const missingSkills = postingSkills.filter((skill) => !profileSkills.has(skill));

    const skillFit = postingSkills.length === 0 ? 0 : matchedSkills.length / postingSkills.length;
    const evidence = Math.min(1, matchedSkills.length / FULL_EVIDENCE_SKILLS);
    const skillScore = skillFit * evidence;

    const score =
      profile.roleKeywords.length === 0
        ? skillScore
        : skillScore * (1 - TITLE_WEIGHT) +
          titleFit(profile.roleKeywords, posting.title) * TITLE_WEIGHT;

    return { score: Math.round(score * 100), matchedSkills, missingSkills };
  }

  /**
   * The categories the profile covers, or `undefined` (count everything) when there's no category
   * data or the profile has no skills in any known category.
   */
  private skillAreas(skills: string[]): Set<string> | undefined {
    if (this.categories.size === 0) return undefined;
    const counts = new Map<string, number>();
    for (const skill of skills) {
      const category = this.categories.get(skill);
      if (category !== undefined) counts.set(category, (counts.get(category) ?? 0) + 1);
    }
    const areas = new Set([...counts].filter(([, n]) => n >= MIN_SKILLS_PER_AREA).map(([c]) => c));
    return areas.size === 0 ? undefined : areas;
  }
}

function titleFit(roleKeywords: string[], title: string): number {
  const hits = titleKeywordHits(title, roleKeywords);
  return Math.min(1, hits / TITLE_HITS_FOR_FULL_CREDIT);
}
