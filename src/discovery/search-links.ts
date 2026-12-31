import searchLinks from "./sources/data/search-links.json";

/**
 * A job board job-hunter can't read (no feed or API, or it blocks automated access), described
 * by how to build a search URL on it. The user's own browser opens the link: job-hunter makes no
 * request to the board.
 */
export type SearchBoard = {
  id: string;
  name: string;
  /** Field packs this board is for (shown in those pack areas), or `"all"` for general boards. */
  packs: string[] | "all";
  /** Countries (English names) the board serves; absent means any. */
  countries?: string[];
  /** The search page. */
  url: string;
  /**
   * Query parameter for the keyword. Absent for boards whose search keeps its filters out of the
   * URL: their link opens the plain search page and lists no filters.
   */
  keyword?: string;
  /** Query parameter for the location (country name), when the board takes one. */
  location?: string;
  /** Parameters that limit results to remote roles. */
  remote?: Record<string, string>;
  /** For boards without a remote filter: parameters that ask for "Remote" as the location. */
  remoteLocation?: Record<string, string>;
  /** Parameters that limit results to roles posted in the last week. */
  recent?: Record<string, string>;
};

export type SearchBoardList = { version: number; boards: SearchBoard[] };

export const SEARCH_BOARDS: SearchBoardList = searchLinks as SearchBoardList;

/** A ready-to-open search, plus which of the user's filters the board could apply. */
export type SearchLink = { id: string; name: string; url: string; applied: string[] };

export type SearchLinkInput = {
  keyword: string;
  remote: boolean;
  /** Home country: an ISO code ("US") or an English name ("Canada"). */
  country?: string;
  /** The user's field-pack areas: packs they included, or whose skills their profile has. */
  packAreas: ReadonlySet<string>;
};

/** An English country name from a code ("US" → "United States"); names pass through. */
export function countryName(country: string): string {
  if (/^[A-Za-z]{2}$/.test(country)) {
    try {
      const name = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" }).of(
        country.toUpperCase(),
      );
      return name && !name.startsWith("Unknown") ? name : country;
    } catch {
      return country;
    }
  }
  return country;
}

/** `url` with `params` set in its query, keeping whatever else the query holds. */
function withParams(url: string, params: ReadonlyMap<string, string>): string {
  if (params.size === 0) return url;
  const full = new URL(url);
  for (const [name, value] of params) full.searchParams.set(name, value);
  return full.toString();
}

/**
 * Search links for the boards that fit the user: general boards plus the boards of their pack areas,
 * limited to boards that serve their country. Each link carries only the filters that board
 * supports, and `applied` says which, so the dashboard can be honest about what it filtered.
 */
export function buildSearchLinks(
  input: SearchLinkInput,
  list: SearchBoardList = SEARCH_BOARDS,
): SearchLink[] {
  const keyword = input.keyword.trim();
  const country = input.country ? countryName(input.country) : undefined;
  return list.boards
    .filter((board) => board.packs === "all" || board.packs.some((p) => input.packAreas.has(p)))
    .filter((board) => !board.countries || !country || board.countries.includes(country))
    .map((board) => {
      const params = new Map<string, string>();
      const applied: string[] = [];
      if (keyword && board.keyword) {
        params.set(board.keyword, keyword);
        applied.push("keyword");
      }
      if (input.remote && board.remote) {
        for (const [k, v] of Object.entries(board.remote)) params.set(k, v);
        applied.push("remote");
      } else if (input.remote && board.remoteLocation) {
        for (const [k, v] of Object.entries(board.remoteLocation)) params.set(k, v);
        applied.push("remote");
      }
      // On a board where "Remote" goes in the location itself, the remote filter keeps that slot.
      if (country && board.location && !params.has(board.location)) {
        params.set(board.location, country);
        applied.push("location");
      }
      if (board.recent) {
        for (const [k, v] of Object.entries(board.recent)) params.set(k, v);
        applied.push("last week");
      }
      return {
        id: board.id,
        name: board.name,
        url: withParams(board.url, params),
        applied,
      };
    });
}

/** Settings key: a JSON object of board id → ISO time the user last opened its search link. */
export const SEARCH_LINKS_OPENED_SETTING = "searchLinksOpened";

export type SettingsStore = {
  getSetting(key: string): string | undefined;
  setSetting(key: string, value: string): void;
};

/** When the user last opened each board's search link (malformed entries are ignored). */
export function searchLinksOpened(
  settings: Pick<SettingsStore, "getSetting">,
): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(settings.getSetting(SEARCH_LINKS_OPENED_SETTING) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] =>
          typeof entry[1] === "string" && !Number.isNaN(Date.parse(entry[1])),
      ),
    );
  } catch {
    return {};
  }
}

/** Record that the user opened a board's search link. Returns false for a board not in `list`. */
export function markSearchLinkOpened(
  settings: SettingsStore,
  boardId: string,
  list: SearchBoardList,
  at: Date = new Date(),
): boolean {
  if (!list.boards.some((board) => board.id === boardId)) return false;
  const opened = { ...searchLinksOpened(settings), [boardId]: at.toISOString() };
  settings.setSetting(SEARCH_LINKS_OPENED_SETTING, JSON.stringify(opened));
  return true;
}
