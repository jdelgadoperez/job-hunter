/**
 * Field packs: the skill dictionary grouped by field, so a user can turn whole vocabularies on or
 * off. A pack is a dictionary category (`skills.category`); this module names the known ones and
 * decides, from the user's per-pack setting, which skills the parser and scorer use.
 *
 * Modes, per pack:
 * - `auto` (default): core packs are in the dictionary and count as one of "your areas" once your
 *   profile has MIN_SKILLS_PER_AREA of their skills. Opt-in (specialist) packs are left out.
 * - `include`: in the dictionary and always one of your areas.
 * - `exclude`: left out of the dictionary entirely, so its skills never match a resume or posting.
 *
 * Pure: callers pass the dictionary and the stored modes (see `resolveFieldPackModes`).
 */

import { normalizeSkill } from "./normalize";

export type PackMode = "auto" | "include" | "exclude";

export const PACK_MODES: readonly PackMode[] = ["auto", "include", "exclude"];

export type FieldPack = {
  /** The dictionary category this pack groups. */
  id: string;
  label: string;
  /**
   * Opt-in packs are specialist vocabularies that stay out of the dictionary until the user turns
   * them on, so adding one never changes anyone else's scores.
   */
  optIn: boolean;
};

/**
 * The packs the shipped dictionary uses. A category not listed here (one a user typed when adding
 * a skill) is treated as a core pack labeled with its own name.
 */
export const FIELD_PACKS: readonly FieldPack[] = [
  { id: "engineering", label: "Software engineering", optIn: false },
  { id: "data", label: "Data and analytics", optIn: false },
  { id: "security", label: "Security", optIn: false },
  { id: "product", label: "Product management", optIn: false },
  { id: "design", label: "Design", optIn: false },
  { id: "customer", label: "Customer success and support", optIn: false },
  { id: "sales", label: "Sales", optIn: false },
  { id: "marketing", label: "Marketing", optIn: false },
  { id: "content", label: "Content and writing", optIn: false },
  { id: "people", label: "People and recruiting", optIn: false },
  { id: "operations", label: "Operations", optIn: false },
  { id: "finance", label: "Finance", optIn: false },
  { id: "legal", label: "Legal", optIn: false },
  { id: "education", label: "Education", optIn: false },
  { id: "healthcare", label: "Healthcare", optIn: false },
  { id: "veterinary", label: "Veterinary medicine", optIn: true },
  { id: "nonprofit", label: "Nonprofit and fundraising", optIn: true },
  { id: "other", label: "Other", optIn: false },
];

/**
 * A dictionary category counts as one of "your skill areas" once the profile has at least this
 * many skills in it. Posting skills outside your areas (benefits boilerplate like "onboarding" or
 * "tax", or another field's tools) are ignored instead of counting as skills you're missing.
 */
export const MIN_SKILLS_PER_AREA = 2;

/** Per-pack modes the user set; a pack that isn't listed is `auto`. */
export type PackModes = Readonly<Record<string, PackMode>>;

const BY_ID = new Map(FIELD_PACKS.map((pack) => [pack.id, pack]));

/** The pack for a category: a known one, or a core pack named after the category. */
export function fieldPack(id: string): FieldPack {
  return BY_ID.get(id) ?? { id, label: id, optIn: false };
}

export function isPackMode(value: unknown): value is PackMode {
  return typeof value === "string" && (PACK_MODES as readonly string[]).includes(value);
}

/**
 * Parse the stored setting (a JSON object of pack id → mode). Anything malformed is ignored rather
 * than thrown, and `auto` entries are dropped since they're the default.
 */
export function parsePackModes(raw: string | undefined): PackModes {
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
  const modes: Record<string, PackMode> = {};
  for (const [id, mode] of Object.entries(parsed)) {
    if (isPackMode(mode) && mode !== "auto") modes[id] = mode;
  }
  return modes;
}

/** Serialize modes for storage, with `auto` entries dropped and keys sorted (stable output). */
export function serializePackModes(modes: PackModes): string {
  const entries = Object.entries(modes)
    .filter(([, mode]) => mode !== "auto")
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(Object.fromEntries(entries));
}

export function packMode(id: string, modes: PackModes): PackMode {
  return modes[id] ?? "auto";
}

/** Whether a pack's skills are in the dictionary the parser and scorer use. */
export function isPackActive(id: string, modes: PackModes): boolean {
  const mode = packMode(id, modes);
  if (mode === "exclude") return false;
  if (mode === "include") return true;
  return !fieldPack(id).optIn;
}

/** The dictionary skills whose pack is active. Aliases need no filtering: an alias only matches while its skill is in the dictionary. */
export function activeSkills<T extends { category: string }>(skills: T[], modes: PackModes): T[] {
  return skills.filter((skill) => isPackActive(skill.category, modes));
}

/** Pack ids the user set to `include` (always counted as one of their areas). */
export function includedPacks(modes: PackModes): Set<string> {
  return new Set(
    Object.entries(modes)
      .filter(([, mode]) => mode === "include")
      .map(([id]) => id),
  );
}

/**
 * How many of `skills` fall in each category (skills without a known category are skipped).
 * `categories` maps a normalized skill name to its category.
 */
export function countByCategory(
  skills: Iterable<string>,
  categories: ReadonlyMap<string, string>,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const skill of skills) {
    const category = categories.get(skill);
    if (category !== undefined) counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  return counts;
}

/**
 * The user's skill areas: categories with at least MIN_SKILLS_PER_AREA profile skills, plus every
 * included pack. `undefined` means "count every posting skill": no category data, or no areas.
 */
export function skillAreas(
  profileSkills: Iterable<string>,
  categories: ReadonlyMap<string, string>,
  included: ReadonlySet<string> = new Set(),
): Set<string> | undefined {
  if (categories.size === 0) return undefined;
  const counts = countByCategory(profileSkills, categories);
  const areas = new Set([...counts].filter(([, n]) => n >= MIN_SKILLS_PER_AREA).map(([c]) => c));
  for (const id of included) areas.add(id);
  return areas.size === 0 ? undefined : areas;
}

export type PackStatusReason =
  /** You set it to include. */
  | "included"
  /** You set it to exclude. */
  | "excluded"
  /** Auto, and your profile has enough of its skills. */
  | "inferred"
  /** Auto, in the dictionary, but your profile doesn't have enough of its skills. */
  | "available"
  /** Auto, opt-in, so not in the dictionary until you include it. */
  | "off";

export type PackStatus = FieldPack & {
  mode: PackMode;
  /** Whether its skills are in the dictionary the parser and scorer use. */
  active: boolean;
  /** Whether it counts as one of your areas (its posting skills count toward the score). */
  area: boolean;
  reason: PackStatusReason;
  /** Dictionary skills in this pack. */
  skillCount: number;
  /** Profile skills in this pack. */
  profileSkillCount: number;
};

/**
 * Every pack in the dictionary (and every known pack, even if empty), with its mode and why it
 * does or doesn't count. Known packs come first in registry order, then other categories by name.
 */
export function packStatuses(input: {
  skills: { name: string; category: string }[];
  profileSkills: string[];
  modes: PackModes;
}): PackStatus[] {
  const { skills, profileSkills, modes } = input;
  const skillCounts = new Map<string, number>();
  for (const skill of skills) {
    skillCounts.set(skill.category, (skillCounts.get(skill.category) ?? 0) + 1);
  }
  const categories = new Map(
    activeSkills(skills, modes).map((s) => [normalizeSkill(s.name), s.category]),
  );
  const profileCounts = countByCategory(profileSkills, categories);
  const areas = skillAreas(profileSkills, categories, includedPacks(modes)) ?? new Set<string>();

  const extra = [...skillCounts.keys()].filter((id) => !BY_ID.has(id)).sort();
  return [...FIELD_PACKS.map((p) => p.id), ...extra].map((id) => {
    const pack = fieldPack(id);
    const mode = packMode(id, modes);
    const active = isPackActive(id, modes);
    const reason: PackStatusReason =
      mode === "include"
        ? "included"
        : mode === "exclude"
          ? "excluded"
          : !active
            ? "off"
            : areas.has(id)
              ? "inferred"
              : "available";
    return {
      ...pack,
      mode,
      active,
      area: areas.has(id),
      reason,
      skillCount: skillCounts.get(id) ?? 0,
      profileSkillCount: profileCounts.get(id) ?? 0,
    };
  });
}

/** An opt-in pack the resume has enough skills for, with the skills it found. */
export type PackSuggestion = { pack: string; skills: string[] };

/**
 * Opt-in packs worth suggesting for a resume: packs that are off (auto, opt-in) where the resume
 * mentions at least MIN_SKILLS_PER_AREA of their skills. `resumeSkills` must be extracted with the
 * full dictionary (every pack), since off packs aren't in the active one.
 */
export function suggestPacks(
  resumeSkills: string[],
  categories: ReadonlyMap<string, string>,
  modes: PackModes,
): PackSuggestion[] {
  const byPack = new Map<string, string[]>();
  for (const skill of resumeSkills) {
    const category = categories.get(skill);
    if (category === undefined || isPackActive(category, modes)) continue;
    if (packMode(category, modes) === "exclude") continue;
    byPack.set(category, [...(byPack.get(category) ?? []), skill]);
  }
  return [...byPack]
    .filter(([, found]) => found.length >= MIN_SKILLS_PER_AREA)
    .map(([pack, found]) => ({ pack, skills: [...found].sort() }))
    .sort((a, b) => a.pack.localeCompare(b.pack));
}

/** Labels of the user's areas and of the packs they excluded, for the Claude prompts. */
export function packPromptFields(statuses: PackStatus[]): { areas: string[]; excluded: string[] } {
  return {
    areas: statuses.filter((s) => s.area).map((s) => s.label),
    excluded: statuses.filter((s) => s.mode === "exclude").map((s) => s.label),
  };
}
