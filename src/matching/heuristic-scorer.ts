import { extractSkills, type SkillAliases } from "@app/domain/extract-skills";
import {
  activeSkills,
  includedPacks,
  type PackModes,
  parsePackModes,
  skillAreas,
} from "@app/domain/field-packs";
import { normalizeSkill } from "@app/domain/normalize";
import { titleKeywordHits } from "@app/domain/title-keywords";
import type { JobPosting, MatchResult, Scorer, SkillProfile } from "@app/domain/types";
import { FIELD_PACKS_SETTING } from "./settings-keys";

// Re-exported: the area rule lives with the field packs now, but scorer callers and tests read it here.
export { MIN_SKILLS_PER_AREA } from "@app/domain/field-packs";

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

/**
 * The repo subset the factory reads: the skill dictionary with each skill's category, plus the
 * settings (for the field-pack modes) when available.
 */
export type SkillCatalog = {
  listSkills(): { name: string; category: string }[];
  getSkillAliasMap?(): ReadonlyMap<string, string>;
  getSetting?(key: string): string | undefined;
};

/** The field-pack modes stored in settings (all `auto` when unset or unreadable). */
export function catalogPackModes(catalog: Pick<SkillCatalog, "getSetting">): PackModes {
  return parsePackModes(catalog.getSetting?.(FIELD_PACKS_SETTING));
}

/** The dictionary skills in active field packs (see `field-packs.ts`). */
export function activeCatalogSkills(catalog: SkillCatalog): { name: string; category: string }[] {
  return activeSkills(catalog.listSkills(), catalogPackModes(catalog));
}

/**
 * Free keyword scorer, used for every posting at scan time and as the deep-score gate/ordering.
 *
 * score = 100 × (skillWeight × skillFit × evidence + titleWeight × titleFit), where
 * - skillFit = matched ÷ posting skills in your skill areas (see MIN_SKILLS_PER_AREA),
 * - evidence = min(1, matched ÷ FULL_EVIDENCE_SKILLS),
 * - titleFit = min(1, role-keyword hits in the title ÷ TITLE_HITS_FOR_FULL_CREDIT).
 * With no role keywords the title term is dropped and skills carry the whole score.
 * Without category data (the offline default dictionary) every posting skill counts.
 * `includedAreas` are field packs the user set to "include": always counted as their areas.
 */
export class HeuristicScorer implements Scorer {
  private readonly categories: ReadonlyMap<string, string>;
  private readonly includedAreas: ReadonlySet<string>;

  constructor(
    private readonly dictionary?: string[],
    categories?: ReadonlyMap<string, string>,
    private readonly aliases?: SkillAliases,
    includedAreas?: ReadonlySet<string>,
  ) {
    this.categories = categories ?? new Map();
    this.includedAreas = includedAreas ?? new Set();
  }

  /**
   * Build from the repository's dictionary (names + categories), keeping only active field packs;
   * falls back to the default list when the dictionary is unseeded.
   */
  static fromCatalog(catalog: SkillCatalog): HeuristicScorer {
    if (catalog.listSkills().length === 0) return new HeuristicScorer();
    const skills = activeCatalogSkills(catalog);
    return new HeuristicScorer(
      skills.map((s) => s.name),
      new Map(skills.map((s) => [normalizeSkill(s.name), s.category])),
      catalog.getSkillAliasMap?.(),
      includedPacks(catalogPackModes(catalog)),
    );
  }

  score(profile: SkillProfile, posting: JobPosting): MatchResult {
    const text = `${posting.title}\n${posting.description}`;
    const profileSkills = new Set(profile.skills);
    const areas = skillAreas(profile.skills, this.categories, this.includedAreas);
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
}

function titleFit(roleKeywords: string[], title: string): number {
  const hits = titleKeywordHits(title, roleKeywords);
  return Math.min(1, hits / TITLE_HITS_FOR_FULL_CREDIT);
}
