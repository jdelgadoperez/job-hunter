import { FIELD_PACKS } from "@app/domain/field-packs";
import { describe, expect, it } from "vitest";
import {
  buildSearchLinks,
  countryName,
  markSearchLinkOpened,
  SEARCH_BOARDS,
  SEARCH_LINKS_OPENED_SETTING,
  type SearchBoardList,
  searchLinksOpened,
} from "./search-links";
import { USER_BOARD_ID_PREFIX } from "./user-search-boards";

const list: SearchBoardList = {
  version: 1,
  boards: [
    {
      id: "general",
      name: "General",
      packs: "all",
      url: "https://general.example/jobs",
      keyword: "q",
      location: "where",
      remote: { remote: "1" },
      recent: { days: "7" },
    },
    {
      id: "us-only",
      name: "US only",
      packs: "all",
      countries: ["United States"],
      url: "https://us.example/search",
      keyword: "k",
      remoteLocation: { l: "Remote" },
    },
    {
      id: "vet",
      name: "Vet board",
      packs: ["veterinary"],
      url: "https://vet.example/jobs/",
      keyword: "keywords",
    },
    {
      id: "vet-plain",
      name: "Vet board without URL filters",
      packs: ["veterinary"],
      url: "https://vet-plain.example/jobs/",
    },
  ],
};

const params = (url: string) => Object.fromEntries(new URL(url).searchParams);
const none = new Set<string>();

describe("buildSearchLinks", () => {
  it("fills each board's own parameters and says which filters applied", () => {
    const links = buildSearchLinks(
      { keyword: " vet tech ", remote: true, country: "US", packAreas: none },
      list,
    );
    expect(links.map((l) => l.id)).toEqual(["general", "us-only"]);
    const [general, us] = links;
    expect(params(general?.url ?? "")).toEqual({
      q: "vet tech",
      remote: "1",
      where: "United States",
      days: "7",
    });
    expect(general?.applied).toEqual(["keyword", "remote", "location", "last week"]);
    expect(params(us?.url ?? "")).toEqual({ k: "vet tech", l: "Remote" });
    expect(us?.applied).toEqual(["keyword", "remote"]);
  });

  it("shows pack boards only in the user's pack areas, and country boards only where they serve", () => {
    const vet = buildSearchLinks(
      { keyword: "", remote: false, country: "Canada", packAreas: new Set(["veterinary"]) },
      list,
    );
    expect(vet.map((l) => l.id)).toEqual(["general", "vet", "vet-plain"]);
    // No keyword and no filters the board supports: the plain search page.
    expect(vet[1]).toMatchObject({ url: "https://vet.example/jobs/", applied: [] });
    // A board that keeps its filters out of the URL ignores the keyword.
    const plain = buildSearchLinks(
      { keyword: "vet tech", remote: true, packAreas: new Set(["veterinary"]) },
      list,
    ).find((l) => l.id === "vet-plain");
    expect(plain).toMatchObject({ url: "https://vet-plain.example/jobs/", applied: [] });
    // Unknown country: country-limited boards are still offered.
    const anywhere = buildSearchLinks({ keyword: "x", remote: false, packAreas: none }, list);
    expect(anywhere.map((l) => l.id)).toEqual(["general", "us-only"]);
    expect(params(anywhere[0]?.url ?? "")).not.toHaveProperty("where");
  });
});

describe("countryName", () => {
  it("names ISO codes and passes names through", () => {
    expect(countryName("us")).toBe("United States");
    expect(countryName("Canada")).toBe("Canada");
    expect(countryName("ZZ")).toBe("ZZ");
  });
});

describe("last opened", () => {
  const store = (initial?: string) => {
    const values = new Map<string, string>(initial ? [[SEARCH_LINKS_OPENED_SETTING, initial]] : []);
    return {
      values,
      getSetting: (key: string) => values.get(key),
      setSetting: (key: string, value: string) => void values.set(key, value),
    };
  };

  it("records opens for known boards only, and ignores malformed data", () => {
    const s = store("not json");
    expect(searchLinksOpened(s)).toEqual({});
    const at = new Date("2026-12-05T03:00:00Z");
    expect(markSearchLinkOpened(s, "vet", list, at)).toBe(true);
    expect(markSearchLinkOpened(s, "nope", list, at)).toBe(false);
    expect(searchLinksOpened(s)).toEqual({ vet: at.toISOString() });
    expect(searchLinksOpened(store('{"a":"2026-12-01T00:00:00Z","b":5,"c":"x"}'))).toEqual({
      a: "2026-12-01T00:00:00Z",
    });
    expect(searchLinksOpened(store("[1]"))).toEqual({});
  });
});

describe("bundled search boards", () => {
  const known = new Set(FIELD_PACKS.map((p) => p.id));

  it("fill in Google Jobs, ZipRecruiter, Monster and Idealist", () => {
    const urls = (remote: boolean) =>
      Object.fromEntries(
        buildSearchLinks({ keyword: "grant writer", remote, country: "US", packAreas: known }).map(
          (l) => [l.id, l.url],
        ),
      );
    expect(urls(true)).toMatchObject({
      "google-jobs": "https://www.google.com/search?udm=8&q=grant+writer",
      ziprecruiter: "https://www.ziprecruiter.com/jobs-search?search=grant+writer&location=Remote",
      monster: "https://www.monster.com/jobs/search?q=grant+writer&where=remote",
      idealist: "https://www.idealist.org/en/jobs?q=grant+writer&locationType=REMOTE",
    });
    expect(urls(false)).toMatchObject({
      ziprecruiter: "https://www.ziprecruiter.com/jobs-search?search=grant+writer",
      idealist: "https://www.idealist.org/en/jobs?q=grant+writer",
    });
  });

  it("have unique ids, https search pages and known packs", () => {
    const ids = SEARCH_BOARDS.boards.map((b) => b.id);
    expect(new Set(ids).size).toBe(ids.length);
    // That prefix is reserved for the boards users add.
    expect(ids.filter((id) => id.startsWith(USER_BOARD_ID_PREFIX))).toEqual([]);
    for (const board of SEARCH_BOARDS.boards) {
      expect(new URL(board.url).protocol, board.id).toBe("https:");
      if (board.packs !== "all") for (const p of board.packs) expect(known.has(p), p).toBe(true);
      // Each builds a valid URL with every filter on.
      const [link] = buildSearchLinks(
        { keyword: "nurse", remote: true, packAreas: known },
        { version: 1, boards: [board] },
      );
      expect(() => new URL(link?.url ?? "")).not.toThrow();
    }
  });
});
