import { buildSearchLinks, type SearchLink, searchLinksOpened } from "@app/discovery/search-links";
import {
  allSearchBoards,
  listUserSearchBoards,
  type UserSearchBoardInput,
} from "@app/discovery/user-search-boards";
import type { SkillProfile } from "@app/domain/types";
import { profilePackAreas } from "./field-pack-settings";
import { resolveRemoteOnly } from "./resolve-remote";
import { resolveHomeCountry, type SettingsReader } from "./resolve-settings";

export type SearchLinkView = SearchLink & {
  lastOpened?: string;
  /** Set on boards the user added: what they entered, for editing. */
  custom?: UserSearchBoardInput;
};

export type SearchLinksView = {
  /** The profile's role keywords, offered as the search keyword. */
  keywords: string[];
  keyword: string;
  remote: boolean;
  links: SearchLinkView[];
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
  const packAreas = profilePackAreas(settings, profile);
  const country = resolveHomeCountry(settings);
  const opened = searchLinksOpened(settings);
  const custom = new Map(listUserSearchBoards(settings).map(({ id, ...input }) => [id, input]));
  const links = buildSearchLinks(
    { keyword, remote, packAreas, ...(country ? { country } : {}) },
    allSearchBoards(settings),
  ).map((link): SearchLinkView => {
    const lastOpened = opened[link.id];
    const input = custom.get(link.id);
    return {
      ...link,
      ...(lastOpened ? { lastOpened } : {}),
      ...(input ? { custom: input } : {}),
    };
  });
  return { keywords, keyword, remote, links };
}
