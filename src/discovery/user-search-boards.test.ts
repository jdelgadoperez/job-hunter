import { describe, expect, it } from "vitest";
import {
  buildSearchLinks,
  markSearchLinkOpened,
  SEARCH_BOARDS,
  searchLinksOpened,
} from "./search-links";
import {
  addUserSearchBoard,
  allSearchBoards,
  findUserSearchBoard,
  listUserSearchBoards,
  normalizeUserSearchBoard,
  removeUserSearchBoard,
  USER_SEARCH_BOARDS_SETTING,
  updateUserSearchBoard,
} from "./user-search-boards";

const store = (boards?: string) => {
  const values = new Map<string, string>(boards ? [[USER_SEARCH_BOARDS_SETTING, boards]] : []);
  return {
    getSetting: (key: string) => values.get(key),
    setSetting: (key: string, value: string) => void values.set(key, value),
  };
};
const url = "https://jobs.example.org/search";

describe("normalizeUserSearchBoard", () => {
  it("trims, drops blank filters, and strips the mapped parameters from a pasted URL", () => {
    expect(
      normalizeUserSearchBoard({
        name: " Example ",
        url: ` ${url}?q=nurse&remote=true&sort=date `,
        keyword: " q ",
        location: " ",
        remote: "?remote=true",
      }),
    ).toEqual({ name: "Example", url: `${url}?sort=date`, keyword: "q", remote: "remote=true" });
  });

  it("reads a percent-encoded parameter name as the browser does", () => {
    const board = { name: "X", url: `${url}?search%5Bq%5D=nurse`, keyword: "search%5Bq%5D" };
    expect(normalizeUserSearchBoard(board)).toEqual({ name: "X", url, keyword: "search[q]" });
  });

  it("refuses a filter that sits after the #, but keeps such an address without it", () => {
    for (const hash of ["#/search?q=nurse", "#q=nurse", "#!q=nurse"]) {
      const board = { name: "X", url: url + hash };
      expect(() => normalizeUserSearchBoard({ ...board, keyword: "q" }), hash).toThrow(
        "after the #",
      );
      expect(normalizeUserSearchBoard(board).url).toBe(url + hash);
    }
  });

  it("accepts http(s) only", () => {
    expect(normalizeUserSearchBoard({ name: "X", url: "http://x.test/" }).url).toBe(
      "http://x.test/",
    );
    for (const bad of ["javascript:alert(1)", "file:///etc/passwd", "ftp://x.test", "x.test"]) {
      expect(() => normalizeUserSearchBoard({ name: "X", url: bad }), bad).toThrow();
    }
  });

  it("explains bad names and parameters", () => {
    const bad = (extra: object) => () => normalizeUserSearchBoard({ name: "X", url, ...extra });
    expect(bad({ name: "  " })).toThrow("needs a name");
    expect(bad({ keyword: "q=nurse" })).toThrow("just its name");
    for (const keyword of ["job title", "job+title", "job%20title", "a%26b", "a%2525b", "a%2Bb"]) {
      expect(bad({ keyword }), keyword).toThrow("just its name");
    }
    expect(bad({ remote: "remote" })).toThrow("a parameter and a value");
    expect(bad({ remote: "t=1&t=2" })).toThrow("same parameter twice");
    expect(bad({ keyword: "q", location: "q" })).toThrow("can't hold both");
    expect(bad({ keyword: "q", remote: "q=remote" })).toThrow("can't hold both");
  });
});

describe("the user's search boards", () => {
  it("follow the bundled ones, with filters filled in and the rest of the query kept", () => {
    const s = store();
    const { id } = addUserSearchBoard(s, {
      name: "Example",
      url: `${url}?sort=date`,
      keyword: "q",
      location: "l",
      remote: "l=Remote",
    });
    const boards = allSearchBoards(s);
    expect(boards.boards.map((b) => b.id)).toEqual([...SEARCH_BOARDS.boards.map((b) => b.id), id]);
    const link = (remote: boolean) =>
      buildSearchLinks(
        { keyword: "nurse", remote, country: "US", packAreas: new Set() },
        boards,
      ).at(-1);
    // Remote and location share a parameter here: the remote filter wins, and only it is claimed.
    expect(link(true)).toMatchObject({
      url: `${url}?sort=date&q=nurse&l=Remote`,
      applied: ["keyword", "remote"],
    });
    expect(link(false)).toMatchObject({
      url: `${url}?sort=date&q=nurse&l=United+States`,
      applied: ["keyword", "location"],
    });
  });

  it("read back exactly as they were saved", () => {
    const s = store();
    const added = [
      { keyword: "search%5Bq%5D", location: "loc[name]", remote: "type%5B%5D=a+b%26c&r=1%2B1" },
      { keyword: "q" },
      {},
    ].map((filters, i) => addUserSearchBoard(s, { name: `Board ${i}`, url, ...filters }));
    expect(listUserSearchBoards(s)).toEqual(added);
  });

  it("get distinct readable ids, and can't share a name", () => {
    const s = store();
    expect(addUserSearchBoard(s, { name: "Café Jobs!", url }).id).toBe("user-caf-jobs");
    expect(addUserSearchBoard(s, { name: "Caf Jobs", url }).id).toBe("user-caf-jobs-2");
    expect(addUserSearchBoard(s, { name: "求人", url }).id).toBe("user-board");
    expect(() => addUserSearchBoard(s, { name: "caf jobs", url })).toThrow("already have");
    expect(findUserSearchBoard(s, " CAF JOBS ")?.id).toBe("user-caf-jobs-2");
    expect(findUserSearchBoard(s, "user-board")?.name).toBe("求人");
    expect(findUserSearchBoard(s, "linkedin")).toBeUndefined();
  });

  it("keep their id and last-opened date through an edit, and lose both when removed", () => {
    const s = store();
    const { id } = addUserSearchBoard(s, { name: "Example", url });
    addUserSearchBoard(s, { name: "Other", url });
    markSearchLinkOpened(s, "linkedin", allSearchBoards(s));
    expect(markSearchLinkOpened(s, id, allSearchBoards(s))).toBe(true);
    expect(updateUserSearchBoard(s, id, { name: "EXAMPLE", url, keyword: "k" })).toMatchObject({
      id,
      name: "EXAMPLE",
      keyword: "k",
    });
    expect(() => updateUserSearchBoard(s, id, { name: "other", url })).toThrow("already have");
    expect(updateUserSearchBoard(s, "linkedin", { name: "X", url })).toBeUndefined();
    expect(Object.keys(searchLinksOpened(s))).toEqual(["linkedin", id]);

    expect(removeUserSearchBoard(s, id)).toBe(true);
    expect(removeUserSearchBoard(s, id)).toBe(false);
    expect(Object.keys(searchLinksOpened(s))).toEqual(["linkedin"]);
    expect(listUserSearchBoards(s).map((b) => b.name)).toEqual(["Other"]);
  });

  it("ignore malformed stored entries", () => {
    expect(listUserSearchBoards(store("not json"))).toEqual([]);
    expect(listUserSearchBoards(store('{"a":1}'))).toEqual([]);
    const entries = [
      null,
      { id: "linkedin", name: "X", url },
      { id: "user-a", name: "A" },
      { id: "user-b", name: "B", url: "javascript:alert(1)" },
      { id: "user-c", name: "C", url, keyword: 5 },
    ];
    expect(listUserSearchBoards(store(JSON.stringify(entries)))).toEqual([
      { id: "user-c", name: "C", url },
    ]);
  });
});
