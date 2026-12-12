import {
  type PackMode,
  type PackStatus,
  packPromptFields,
  packStatuses,
  serializePackModes,
} from "@app/domain/field-packs";
import type { SkillProfile } from "@app/domain/types";
import { catalogPackModes } from "./heuristic-scorer";
import { FIELD_PACKS_SETTING } from "./settings-keys";

/** The repo subset field-pack settings read and write (satisfied by `Repository`). */
export type FieldPackRepo = {
  listSkills(): { name: string; category: string }[];
  getSetting(key: string): string | undefined;
  setSetting(key: string, value: string): void;
  getLatestProfile(): SkillProfile | undefined;
  saveProfile(profile: SkillProfile): number;
  clearTriageDropped(): void;
  transaction<T>(fn: () => T): T;
};

/** Every field pack with its mode and why it does or doesn't count, for the current profile. */
export function fieldPackStatuses(
  repo: Pick<FieldPackRepo, "listSkills" | "getSetting" | "getLatestProfile">,
): PackStatus[] {
  return statusesFor(repo, repo.getLatestProfile());
}

function statusesFor(
  repo: Pick<FieldPackRepo, "listSkills" | "getSetting">,
  profile: SkillProfile | undefined,
): PackStatus[] {
  return packStatuses({
    skills: repo.listSkills(),
    profileSkills: profile?.skills ?? [],
    modes: catalogPackModes(repo),
  });
}

/** The user's field-pack areas: packs they included, or whose skills their profile has. */
export function fieldPackAreas(
  repo: Pick<FieldPackRepo, "listSkills" | "getSetting" | "getLatestProfile">,
): Set<string> {
  return profilePackAreas(repo, repo.getLatestProfile());
}

/** `fieldPackAreas` for a profile the caller already has. */
export function profilePackAreas(
  repo: Pick<FieldPackRepo, "listSkills" | "getSetting">,
  profile: SkillProfile | undefined,
): Set<string> {
  return new Set(
    statusesFor(repo, profile)
      .filter((status) => status.area)
      .map((status) => status.id),
  );
}

/**
 * Set one pack's mode. Earlier triage rejections are cleared (they were judged with the old packs);
 * Claude scores are kept. Turning a pack on adds the skills the last resume had for it (saved as a
 * suggestion, since the parser skipped the pack while it was off). Throws on an unknown pack id.
 */
export function setFieldPackMode(repo: FieldPackRepo, id: string, mode: PackMode): PackStatus[] {
  if (!fieldPackStatuses(repo).some((status) => status.id === id)) {
    throw new UnknownFieldPackError(id);
  }
  repo.transaction(() => {
    const modes = { ...catalogPackModes(repo), [id]: mode };
    repo.setSetting(FIELD_PACKS_SETTING, serializePackModes(modes));
    repo.clearTriageDropped();

    const profile = repo.getLatestProfile();
    const suggestion = profile?.fieldPackSuggestions?.find((s) => s.pack === id);
    if (profile && suggestion && mode === "include") {
      const remaining = (profile.fieldPackSuggestions ?? []).filter((s) => s.pack !== id);
      const { fieldPackSuggestions: _dropped, ...rest } = profile;
      repo.saveProfile({
        ...rest,
        skills: [...new Set([...profile.skills, ...suggestion.skills])],
        ...(remaining.length > 0 ? { fieldPackSuggestions: remaining } : {}),
      });
    }
  });
  return fieldPackStatuses(repo);
}

export class UnknownFieldPackError extends Error {
  constructor(id: string) {
    super(`unknown field pack: ${id}`);
    this.name = "UnknownFieldPackError";
  }
}

/**
 * The profile as the Claude prompts see it: `categories` lists the user's areas by pack label, and
 * `excludedFields` the packs they excluded. Without category data the profile is returned as is.
 * The user's own categories are kept, followed by the area labels.
 */
export function profileForPrompts(
  repo: Pick<FieldPackRepo, "listSkills" | "getSetting">,
  profile: SkillProfile,
): SkillProfile {
  if (repo.listSkills().length === 0) return profile;
  const { areas, excluded } = packPromptFields(
    packStatuses({
      skills: repo.listSkills(),
      profileSkills: profile.skills,
      modes: catalogPackModes(repo),
    }),
  );
  return {
    ...profile,
    categories: [...new Set([...profile.categories, ...areas])],
    ...(excluded.length > 0 ? { excludedFields: excluded } : {}),
  };
}
