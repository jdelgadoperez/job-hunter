import { extractSkills } from "@app/domain/extract-skills";
import { activeSkills, type PackSuggestion, suggestPacks } from "@app/domain/field-packs";
import { normalizeSkill } from "@app/domain/normalize";
import { catalogPackModes } from "@app/matching/heuristic-scorer";

/** The repo subset resume parsing reads. `listSkills`/`getSetting` enable field packs. */
export type ResumeDictionaryRepo = {
  getSkillDictionary(): string[];
  getSkillAliasMap(): ReadonlyMap<string, string>;
  listSkills?(): { name: string; category: string }[];
  getSetting?(key: string): string | undefined;
};

export type ResumeDictionary = {
  /** The skills the parser recognizes: the dictionary limited to active field packs. */
  dictionary: string[];
  aliases: ReadonlyMap<string, string>;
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
    return { dictionary: repo.getSkillDictionary(), aliases, suggestPacks: () => [] };
  }
  const modes = catalogPackModes(repo);
  const fullNames = all.map((s) => normalizeSkill(s.name));
  const categories = new Map(all.map((s) => [normalizeSkill(s.name), s.category]));
  return {
    dictionary: activeSkills(all, modes).map((s) => normalizeSkill(s.name)),
    aliases,
    suggestPacks: (resumeText) =>
      suggestPacks(extractSkills(resumeText, fullNames, aliases), categories, modes),
  };
}
