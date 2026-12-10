import skillAdditions from "@app/domain/data/skill-additions.json";
import skillSeed from "@app/domain/data/skill-seed.json";
import { ANTHROPIC_KEY_SETTING } from "@app/matching/settings-keys";
import { buildProfile } from "@app/profile/build-profile";
import { resumeDictionary, withoutOffPackUnknowns } from "@app/profile/resume-dictionary";
import type { Repository } from "@app/storage/repository";

export type SetupAnswers = {
  /** Anthropic API key. Blank/omitted → LLM scoring degrades to the heuristic. */
  apiKey?: string;
  /** Resume text (already read from disk by the caller). Blank/omitted → no profile built. */
  resumeText?: string;
};

export type SetupResult = {
  savedApiKey: boolean;
  /** Number of skills extracted, or null when no resume was provided. */
  profileSkills: number | null;
};

/** Settings key recording which curated dictionary additions this database already has. */
export const SKILL_ADDITIONS_VERSION_SETTING = "skillAdditionsVersion";

export type SkillAdditions = {
  version: number;
  skills: { name: string; category: string; since: number }[];
  aliases: { alias: string; skill: string; since: number }[];
};

/**
 * Add curated dictionary entries and aliases that are newer than this database's recorded version
 * (see `skill-additions.json`). Existing rows and the user's edits are left alone, and a skill the
 * user deleted is only re-added if it's new in a later version. Skipped while the dictionary is
 * unseeded (setup seeds everything). Returns how many additions were applied.
 */
export function topUpSkillDictionary(
  repo: Repository,
  additions: SkillAdditions = skillAdditions,
): number {
  if (repo.getSkillDictionary().length === 0) return 0;
  const stored = Number(repo.getSetting(SKILL_ADDITIONS_VERSION_SETTING) ?? "1") || 1;
  if (stored >= additions.version) return 0;
  const skills = additions.skills.filter((s) => s.since > stored);
  const aliases = additions.aliases.filter((a) => a.since > stored);
  repo.insertMissingSkills(skills, aliases);
  repo.setSetting(SKILL_ADDITIONS_VERSION_SETTING, String(additions.version));
  return skills.length + aliases.length;
}

/** Seed the skill dictionary into the repository; returns the resulting dictionary size. */
export function seedSkillDictionary(
  repo: Repository,
  skills: { name: string; category: string }[],
): number {
  repo.seedSkills(skills);
  return repo.getSkillDictionary().length;
}

/**
 * Make sure the skill dictionary is ready before anything reads it: seed it from the bundled
 * `skill-seed.json` when it's empty (a fresh install that hasn't run setup, which would otherwise
 * parse resumes against the small engineering-only fallback), then apply any newer curated
 * additions. Idempotent: a dictionary with any skills is never re-seeded, so the user's edits stay
 * (an emptied one counts as unseeded and gets the bundled seed back). Returns how many skills were
 * seeded (0 when the dictionary already had some). Unlike setup, which upserts the whole seed,
 * this never touches existing rows.
 */
export function ensureSkillDictionary(
  repo: Repository,
  seed: { name: string; category: string }[] = skillSeed.skills,
  additions: SkillAdditions = skillAdditions,
): number {
  const seeded = repo.getSkillDictionary().length === 0 ? seedSkillDictionary(repo, seed) : 0;
  topUpSkillDictionary(repo, additions);
  return seeded;
}

/**
 * Persist first-run configuration: the API key (if any) and a profile built from the resume text
 * (if any). The Airtable directory is a fixed community resource (see `resolveShareUrl`), so it is
 * not configured here. Pure with respect to I/O — the caller reads the resume file and passes the
 * text — so it is unit-tested directly.
 */
export function applyConfig(repo: Repository, answers: SetupAnswers): SetupResult {
  const apiKey = answers.apiKey?.trim();
  if (apiKey) repo.setSetting(ANTHROPIC_KEY_SETTING, apiKey);

  let profileSkills: number | null = null;
  const resumeText = answers.resumeText?.trim();
  if (resumeText) {
    const { dictionary, aliases, isKnown, suggestPacks } = resumeDictionary(repo);
    // Role keywords and categories aren't in the resume: keep whatever the user already set.
    const current = repo.getLatestProfile();
    const built = buildProfile({
      resumeText,
      dictionary,
      aliases,
      roleKeywords: current?.roleKeywords,
      categories: current?.categories,
      credentials: current?.credentials,
    });
    const suggestions = suggestPacks(resumeText);
    const profile = withoutOffPackUnknowns(
      suggestions.length > 0 ? { ...built, fieldPackSuggestions: suggestions } : built,
      isKnown,
    );
    repo.saveProfile(profile);
    profileSkills = profile.skills.length;
  }

  return { savedApiKey: Boolean(apiKey), profileSkills };
}
