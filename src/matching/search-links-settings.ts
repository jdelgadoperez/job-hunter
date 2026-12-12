import { buildSearchLinks, type SearchLink, searchLinksOpened } from "@app/discovery/search-links";
import { packStatuses, parsePackModes } from "@app/domain/field-packs";
import type { SkillProfile } from "@app/domain/types";
import { resolveRemoteOnly } from "./resolve-remote";
import { resolveHomeCountry, type SettingsReader } from "./resolve-settings";
import { FIELD_PACKS_SETTING } from "./settings-keys";

export type SearchLinksView = {
  /** The profile's role keywords, offered as the search keyword. */
  keywords: string[];
  keyword: string;
  remote: boolean;
  links: (SearchLink & { lastOpened?: string })[];
};

/**
 * The user's "boards to check": search links filled from their profile and settings. `keyword`
 * and `remote` override the defaults (the first role keyword, and the remote-only setting).
 */
export function searchLinksView(
  settings: SettingsReader & { listSkills(): { name: string; category: string }[] },
  profile: SkillProfile | undefined,
  overrides: { keyword?: string; remote?: boolean } = {},
): SearchLinksView {
  const keywords = profile?.roleKeywords ?? [];
  // An explicit keyword wins, even an empty one (the user cleared the box: search without one).
  const keyword = overrides.keyword !== undefined ? overrides.keyword.trim() : (keywords[0] ?? "");
  const remote = resolveRemoteOnly(settings, overrides.remote);
  // Pack boards show in the user's pack areas, not every active pack: core packs are active for
  // everyone, and a nurse has no use for a higher-education board.
  const packAreas = new Set(
    packStatuses({
      skills: settings.listSkills(),
      profileSkills: profile?.skills ?? [],
      modes: parsePackModes(settings.getSetting(FIELD_PACKS_SETTING)),
    })
      .filter((status) => status.area)
      .map((status) => status.id),
  );
  const country = resolveHomeCountry(settings);
  const opened = searchLinksOpened(settings);
  const links = buildSearchLinks({
    keyword,
    remote,
    packAreas,
    ...(country ? { country } : {}),
  }).map((link) => (opened[link.id] ? { ...link, lastOpened: opened[link.id] } : link));
  return { keywords, keyword, remote, links };
}
