import { extractSkills } from "@app/domain/extract-skills";
import { activeSkills, type PackSuggestion, suggestPacks } from "@app/domain/field-packs";
import { normalizeSkill } from "@app/domain/normalize";
import type { SkillProfile } from "@app/domain/types";
import { catalogPackModes } from "@app/matching/heuristic-scorer";

/** The repo subset resume parsing reads. `listSkills`/`getSetting` enable field packs. */
export type ResumeDictionaryRepo = {
  getSkillDictionary(): string[];
  getSkillAliasMap(): ReadonlyMap<string, string>;
  listSkills?(): { name: string; category: string }[];
  getSetting?(key: string): string | undefined;
};

export type ResumeDictionary = {
  /**
   * The skills the parser recognizes: the dictionary limited to active field packs. `undefined`
   * only when the dictionary is unseeded (the parser then uses its built-in list); an empty array
   * means every pack with skills is off, so nothing is recognized.
   */
  dictionary: string[] | undefined;
  aliases: ReadonlyMap<string, string>;
  /** Whether a name is in the full dictionary, active or not (so not an unknown skill). */
  isKnown(name: string): boolean;
  /** Opt-in packs this resume has enough skills for (they're off, so the parser skipped them). */
  suggestPacks(resumeText: string): PackSuggestion[];
};

/**
 * The dictionary a resume is parsed against. Skills in packs that are off (opt-in packs not yet
 * turned on, or packs the user excluded) aren't recognized, so they never reach the profile; a
 * resume that clearly belongs to an opt-in pack gets a suggestion to turn it on instead.
 */
export function resumeDictionary(repo: ResumeDictionaryRepo): ResumeDictionary {
  const aliases = repo.getSkillAliasMap();
  const all = repo.listSkills?.() ?? [];
  if (all.length === 0) {
    const dictionary = repo.getSkillDictionary();
    const known = new Set(dictionary);
    return {
      dictionary: dictionary.length > 0 ? dictionary : undefined,
      aliases,
      isKnown: (name) => known.has(normalizeSkill(name)),
      suggestPacks: () => [],
    };
  }
  const modes = catalogPackModes(repo);
  const fullNames = all.map((s) => normalizeSkill(s.name));
  const categories = new Map(all.map((s) => [normalizeSkill(s.name), s.category]));
  const known = new Set(fullNames);
  return {
    dictionary: activeSkills(all, modes).map((s) => normalizeSkill(s.name)),
    aliases,
    isKnown: (name) => known.has(normalizeSkill(name)),
    suggestPacks: (resumeText) =>
      suggestPacks(extractSkills(resumeText, fullNames, aliases), categories, modes),
  };
}

/**
 * Drop "unknown" skills that are really dictionary skills in a pack that's off: the parser didn't
 * recognize them only because the pack is off, so offering to add them to the dictionary would be
 * wrong (including the pack is how to count them).
 */
export function withoutOffPackUnknowns(
  profile: SkillProfile,
  isKnown: (name: string) => boolean,
): SkillProfile {
  if (!profile.unknownSkills) return profile;
  const unknownSkills = profile.unknownSkills.filter((u) => !isKnown(u.name));
  const { unknownSkills: _all, ...rest } = profile;
  return unknownSkills.length > 0 ? { ...rest, unknownSkills } : rest;
}
