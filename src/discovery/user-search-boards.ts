import {
  SEARCH_BOARDS,
  SEARCH_LINKS_OPENED_SETTING,
  type SearchBoard,
  type SearchBoardList,
  type SettingsStore,
  searchLinksOpened,
} from "./search-links";

/** Settings key: a JSON array of the search boards the user added (`UserSearchBoard`). */
export const USER_SEARCH_BOARDS_SETTING = "userSearchBoards";

/** User board ids start with this, so they never collide with a bundled board's id. */
export const USER_BOARD_ID_PREFIX = "user-";

/** What the user tells us about a board. Blank filters mean "this board doesn't take one". */
export type UserSearchBoardInput = {
  name: string;
  /** The board's search page. Only ever opened by the user's browser, never requested here. */
  url: string;
  /** Query parameter that holds the keyword, e.g. `q`. */
  keyword?: string;
  /** Query parameter that holds the location, e.g. `location`. */
  location?: string;
  /** What the board adds to its URL for remote roles, e.g. `remote=true`. */
  remote?: string;
};

export type UserSearchBoard = UserSearchBoardInput & { id: string };

/**
 * A single parameter's name, trimmed; undefined when blank. Throws when it isn't just a name.
 * Names copied from an address bar can be percent-encoded ("search%5Bq%5D"), so they're decoded.
 * Stored names pass through here again on every read, so a decoded name may not hold anything that
 * would decode or split a second time ("%", "+", a space, "&"…).
 */
function paramName(value: string | undefined, label: string): string | undefined {
  const raw = value?.trim();
  if (!raw) return undefined;
  const name = /[=&?#]/.test(raw) ? undefined : [...new URLSearchParams(raw).keys()][0];
  if (!name || /[\s=&?#%+]/.test(name)) {
    throw new Error(`the ${label} parameter should be just its name, like "q" (got "${raw}")`);
  }
  return name;
}

/** The remote filter's parameters. Throws unless each has a name and a value. */
function remoteParams(value: string | undefined): Record<string, string> | undefined {
  const raw = value?.trim();
  if (!raw) return undefined;
  const entries = [...new URLSearchParams(raw)];
  if (entries.length === 0 || entries.some(([k, v]) => !k || !v)) {
    throw new Error(`the remote filter needs a parameter and a value, like "remote=true"`);
  }
  if (new Set(entries.map(([k]) => k)).size < entries.length) {
    throw new Error("the remote filter can't use the same parameter twice");
  }
  return Object.fromEntries(entries);
}

/**
 * A board as stored. Accepts http(s) URLs only and checks the text alone: nothing is requested.
 * Values the pasted URL already has for a mapped parameter are dropped, so a leftover search
 * ("q=nurse") can't stay in the link once the user clears or changes that filter. A mapped
 * parameter that sits after the "#" is refused.
 */
export function normalizeUserSearchBoard(input: UserSearchBoardInput): UserSearchBoardInput {
  const name = input.name.trim();
  if (!name) throw new Error("the board needs a name");
  let url: URL;
  try {
    url = new URL(input.url.trim());
  } catch {
    throw new Error(`not a URL: ${input.url}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("search URLs must start with http:// or https://");
  }
  const keyword = paramName(input.keyword, "keyword");
  const location = paramName(input.location, "location");
  const remote = remoteParams(input.remote);
  if (keyword && (keyword === location || (remote && Object.hasOwn(remote, keyword)))) {
    throw new Error(`"${keyword}" can't hold both the keyword and another filter`);
  }
  // Some sites keep their search after the "#", which a query parameter wouldn't change.
  const hashParams = new URLSearchParams(url.hash.replace(/^#[^?]*\?|^#!?/, ""));
  for (const param of [keyword, location, ...Object.keys(remote ?? {})]) {
    if (!param) continue;
    if (hashParams.has(param)) {
      throw new Error(
        `"${param}" comes after the # in this address, where it can't be filled in; leave that filter blank`,
      );
    }
    if (url.searchParams.has(param)) url.searchParams.delete(param);
  }
  return {
    name,
    url: url.toString(),
    ...(keyword ? { keyword } : {}),
    ...(location ? { location } : {}),
    ...(remote ? { remote: new URLSearchParams(remote).toString() } : {}),
  };
}

const optionalString = (value: unknown) => (typeof value === "string" ? value : undefined);

/** The user's boards; malformed entries (or a malformed setting) are ignored, never thrown. */
export function listUserSearchBoards(
  settings: Pick<SettingsStore, "getSetting">,
): UserSearchBoard[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(settings.getSetting(USER_SEARCH_BOARDS_SETTING) ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((entry: Record<string, unknown> | null): UserSearchBoard[] => {
    if (typeof entry?.id !== "string" || !entry.id.startsWith(USER_BOARD_ID_PREFIX)) return [];
    if (typeof entry.name !== "string" || typeof entry.url !== "string") return [];
    try {
      const board = normalizeUserSearchBoard({
        name: entry.name,
        url: entry.url,
        keyword: optionalString(entry.keyword),
        location: optionalString(entry.location),
        remote: optionalString(entry.remote),
      });
      return [{ id: entry.id, ...board }];
    } catch {
      return [];
    }
  });
}

function save(settings: SettingsStore, boards: UserSearchBoard[]): void {
  settings.setSetting(USER_SEARCH_BOARDS_SETTING, JSON.stringify(boards));
}

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Names are how the CLI picks a board, so two of the user's boards can't share one. */
function assertNameFree(boards: UserSearchBoard[], name: string): void {
  if (boards.some((b) => sameName(b.name, name))) {
    throw new Error(`you already have a board named "${name}"`);
  }
}

/** A readable id from the name ("Example Jobs" → "user-example-jobs"), numbered when taken. */
function newId(name: string, boards: UserSearchBoard[]): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  const base = `${USER_BOARD_ID_PREFIX}${slug || "board"}`;
  let id = base;
  for (let n = 2; boards.some((b) => b.id === id); n += 1) id = `${base}-${n}`;
  return id;
}

/** Add a board. Throws a readable error when the input isn't valid. */
export function addUserSearchBoard(
  settings: SettingsStore,
  input: UserSearchBoardInput,
): UserSearchBoard {
  const boards = listUserSearchBoards(settings);
  const board = normalizeUserSearchBoard(input);
  assertNameFree(boards, board.name);
  const added = { id: newId(board.name, boards), ...board };
  save(settings, [...boards, added]);
  return added;
}

/**
 * Replace a board's details, keeping its id and "last opened" date. Returns undefined when the id
 * isn't one of the user's boards; throws a readable error when the input isn't valid.
 */
export function updateUserSearchBoard(
  settings: SettingsStore,
  id: string,
  input: UserSearchBoardInput,
): UserSearchBoard | undefined {
  const boards = listUserSearchBoards(settings);
  if (!boards.some((b) => b.id === id)) return undefined;
  const board = normalizeUserSearchBoard(input);
  assertNameFree(
    boards.filter((b) => b.id !== id),
    board.name,
  );
  const updated = { id, ...board };
  save(
    settings,
    boards.map((b) => (b.id === id ? updated : b)),
  );
  return updated;
}

/** Remove one of the user's boards and its "last opened" date. Returns whether one was removed. */
export function removeUserSearchBoard(settings: SettingsStore, id: string): boolean {
  const boards = listUserSearchBoards(settings);
  const kept = boards.filter((b) => b.id !== id);
  if (kept.length === boards.length) return false;
  save(settings, kept);
  // Ids come from names, so a later board could reuse this one and inherit its date.
  const { [id]: _removed, ...opened } = searchLinksOpened(settings);
  settings.setSetting(SEARCH_LINKS_OPENED_SETTING, JSON.stringify(opened));
  return true;
}

/** One of the user's boards by id or name (any case), for the CLI. */
export function findUserSearchBoard(
  settings: Pick<SettingsStore, "getSetting">,
  idOrName: string,
): UserSearchBoard | undefined {
  const wanted = idOrName.trim();
  const boards = listUserSearchBoards(settings);
  return boards.find((b) => b.id === wanted) ?? boards.find((b) => sameName(b.name, wanted));
}

function toSearchBoard(board: UserSearchBoard): SearchBoard {
  const { remote, ...rest } = board;
  return {
    ...rest,
    packs: "all",
    ...(remote ? { remote: Object.fromEntries(new URLSearchParams(remote)) } : {}),
  };
}

/** Every board to offer: the bundled list, then the user's own. */
export function allSearchBoards(settings: Pick<SettingsStore, "getSetting">): SearchBoardList {
  return {
    ...SEARCH_BOARDS,
    boards: [...SEARCH_BOARDS.boards, ...listUserSearchBoards(settings).map(toSearchBoard)],
  };
}
