import { extractSkills, type SkillAliases } from "@app/domain/extract-skills";
import { type Credential, suggestCredentials } from "@app/domain/licenses";
import { normalizeSkill } from "@app/domain/normalize";
import type { SkillProfile, UnknownSkill } from "@app/domain/types";
import { harvestSkillListItems } from "./skills-section";
import { suggestRoleKeywords } from "./suggest-role-keywords";

export type BuildProfileInput = {
  resumeText?: string;
  manualSkills?: string[];
  roleKeywords?: string[];
  categories?: string[];
  yearsExperience?: number;
  dictionary?: string[];
  /** Other spellings of dictionary skills ("tailwind" → "tailwind css"). */
  aliases?: SkillAliases;
  /** Licenses the user already confirmed (they aren't re-read from the resume). */
  credentials?: Credential[];
};

export function buildProfile(input: BuildProfileInput): SkillProfile {
  const fromResume = input.resumeText
    ? extractSkills(input.resumeText, input.dictionary, input.aliases)
    : [];
  const fromManual = (input.manualSkills ?? []).map(normalizeSkill);
  const skills = [...new Set([...fromResume, ...fromManual])];
  const roleKeywords = [...new Set((input.roleKeywords ?? []).map(normalizeSkill))];
  const suggested = input.resumeText ? suggestRoleKeywords(input.resumeText) : [];
  const unknown = input.resumeText
    ? unknownSkillsFromLists(input.resumeText, input.dictionary, input.aliases)
    : [];
  const held = new Set((input.credentials ?? []).map((c) => c.name));
  const suggestedCredentials = input.resumeText
    ? suggestCredentials(input.resumeText).filter((c) => !held.has(c.name))
    : [];

  return {
    skills,
    roleKeywords,
    ...(suggested.length > 0 ? { suggestedRoleKeywords: suggested } : {}),
    ...(unknown.length > 0 ? { unknownSkills: unknown } : {}),
    ...(input.resumeText ? { parsedWith: "keywords" as const } : {}),
    categories: input.categories ?? [],
    yearsExperience: input.yearsExperience,
    ...(input.credentials && input.credentials.length > 0
      ? { credentials: input.credentials }
      : {}),
    ...(suggestedCredentials.length > 0 ? { suggestedCredentials } : {}),
  };
}

/**
 * Items from the resume's skills lists that the dictionary doesn't recognize, offered to the user
 * as "add to dictionary?" candidates. An item counts as known when the extractor finds any
 * dictionary skill in it ("REST APIs" → rest).
 */
function unknownSkillsFromLists(
  resumeText: string,
  dictionary: string[] | undefined,
  aliases: SkillAliases | undefined,
): UnknownSkill[] {
  return harvestSkillListItems(resumeText)
    .filter((item) => extractSkills(item, dictionary, aliases).length === 0)
    .map((item) => ({ name: normalizeSkill(item) }));
}
