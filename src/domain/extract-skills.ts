import { normalizeSkill } from "./normalize";
import { DEFAULT_SKILL_DICTIONARY } from "./skill-dictionary";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Compiling a word-boundary regex per skill is the hot inner step of every scan (dictionary ×
// postings), and the patterns are immutable, so memoize them across calls.
const patternCache = new Map<string, RegExp>();

function skillPattern(skill: string): RegExp {
  let pattern = patternCache.get(skill);
  if (!pattern) {
    pattern = new RegExp(`(?<![a-z0-9])${escapeRegExp(skill.toLowerCase())}(?![a-z0-9])`, "i");
    patternCache.set(skill, pattern);
  }
  return pattern;
}

// The normalized dictionary as a set, per dictionary array: the scorer reuses one array for every
// posting, so this keeps alias checks off the scan's hot path.
const knownCache = new WeakMap<string[], Set<string>>();

function knownSkills(dictionary: string[]): Set<string> {
  let known = knownCache.get(dictionary);
  if (!known) {
    known = new Set(dictionary.map(normalizeSkill));
    knownCache.set(dictionary, known);
  }
  return known;
}

/** Alias → canonical skill name (both normalized), e.g. "tailwind" → "tailwind css". */
export type SkillAliases = ReadonlyMap<string, string>;

/**
 * Dictionary skills found in `text` as whole words, normalized. An alias match counts as its
 * canonical skill, but only while that skill is still in the dictionary (deleting a skill retires
 * its aliases too).
 */
export function extractSkills(
  text: string,
  dictionary: string[] = DEFAULT_SKILL_DICTIONARY,
  aliases?: SkillAliases,
): string[] {
  const found = new Set<string>();
  for (const skill of dictionary) {
    if (skillPattern(skill).test(text)) {
      found.add(normalizeSkill(skill));
    }
  }
  if (aliases && aliases.size > 0) {
    const known = knownSkills(dictionary);
    for (const [alias, skill] of aliases) {
      if (!found.has(skill) && known.has(skill) && skillPattern(alias).test(text)) {
        found.add(skill);
      }
    }
  }
  return [...found];
}
