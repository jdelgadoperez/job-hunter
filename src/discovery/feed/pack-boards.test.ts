import { SitemapJobsConnector } from "@app/discovery/connectors/sitemap-jobs";
import { MemoryDescriptionCache } from "@app/discovery/description-cache";
import type { Fetcher, FetchResponse } from "@app/net/fetcher";
import { describe, expect, it } from "vitest";
import {
  PACK_BOARDS,
  type PackBoard,
  PackBoardFeed,
  packBoardSource,
  resolvePackBoards,
  slugMatchesRoles,
} from "./pack-boards";

const ORIGIN = "https://board.example";

const board: PackBoard = {
  name: "Example Board",
  url: `${ORIGIN}/jobs/`,
  sitemaps: [`${ORIGIN}/sitemap_jobs.xml`],
  maxJobPages: 2,
  terms: { url: `${ORIGIN}/terms`, readOn: "2026-12-11", republish: false },
};

function jobPage(title: string, employer: string): string {
  const node = {
    "@context": "https://schema.org",
    "@type": "JobPosting",
    title,
    description: `<p>${title}</p>`,
    hiringOrganization: { "@type": "Organization", name: employer },
  };
  return `<script type="application/ld+json">${JSON.stringify(node)}</script>`;
}

const urlset = (locs: string[]) =>
  `<urlset>${locs.map((loc) => `<url><loc>${loc}</loc></url>`).join("")}</urlset>`;
const ok = (bodyText: string): FetchResponse => ({ statusCode: 200, finalUrl: "", bodyText });

class RouteFetcher implements Fetcher {
  readonly calls: string[] = [];
  constructor(private readonly routes: Record<string, FetchResponse>) {}
  async fetch(url: string): Promise<FetchResponse> {
    this.calls.push(url);
    return this.routes[url] ?? { statusCode: 404, finalUrl: "", bodyText: "" };
  }
}

const quickReader = () => new SitemapJobsConnector({ sleep: async () => {} });

describe("slugMatchesRoles", () => {
  const url = new URL(`${ORIGIN}/jobs/123/registered-nurse-icu-night-shift/`);
  it("matches when every word of a role keyword is in the path", () => {
    expect(slugMatchesRoles(url, ["Registered Nurse"])).toBe(true);
    expect(slugMatchesRoles(url, ["surgeon", "ICU nurse"])).toBe(true);
  });
  it("leaves the board's job directory out of the words", () => {
    const board = new URL(`${ORIGIN}/job/1/nurse-manager/`);
    expect(slugMatchesRoles(board, ["job"], "/job/")).toBe(false);
    expect(slugMatchesRoles(board, ["nurse manager"], "/job/")).toBe(true);
  });

  it("doesn't match on part of a keyword, a part-word or no keywords", () => {
    expect(slugMatchesRoles(url, ["nurse practitioner"])).toBe(false);
    expect(slugMatchesRoles(url, ["nur"])).toBe(false);
    expect(slugMatchesRoles(url, [])).toBe(false);
    expect(slugMatchesRoles(url, [" - "])).toBe(false);
  });
});

describe("PackBoardFeed", () => {
  const routes = {
    [`${ORIGIN}/robots.txt`]: ok("User-agent: *\nDisallow: /account/"),
    [`${ORIGIN}/sitemap_jobs.xml`]: ok(
      urlset([
        `${ORIGIN}/jobs/1/registered-nurse-er/`,
        `${ORIGIN}/jobs/2/physical-therapist/`,
        `${ORIGIN}/jobs/3/registered-nurse-icu/`,
        `${ORIGIN}/jobs/4/registered-nurse-or/`,
        `${ORIGIN}/about/registered-nurse-careers/`,
      ]),
    ),
    [`${ORIGIN}/jobs/1/registered-nurse-er/`]: ok(jobPage("RN, ER", "Mercy Hospital")),
    [`${ORIGIN}/jobs/3/registered-nurse-icu/`]: ok(jobPage("RN, ICU", "Baptist Health")),
    [`${ORIGIN}/jobs/4/registered-nurse-or/`]: ok(jobPage("RN, OR", "Mercy Hospital")),
  };

  it("fetches only job pages whose slug names a role, up to the board's cap", async () => {
    const fetcher = new RouteFetcher(routes);
    const feed = new PackBoardFeed(
      board,
      "healthcare",
      ["registered nurse"],
      fetcher,
      new MemoryDescriptionCache(),
      quickReader(),
    );
    const result = await feed.fetch();
    expect(fetcher.calls).toEqual([
      `${ORIGIN}/robots.txt`,
      `${ORIGIN}/sitemap_jobs.xml`,
      `${ORIGIN}/jobs/1/registered-nurse-er/`,
      `${ORIGIN}/jobs/3/registered-nurse-icu/`,
    ]);
    // Each posting is the hiring employer's, stamped with the pack's board source.
    expect(result.postings.map((p) => [p.title, p.company, p.source])).toEqual([
      ["RN, ER", "Mercy Hospital", "pack-board:healthcare:example-board"],
      ["RN, ICU", "Baptist Health", "pack-board:healthcare:example-board"],
    ]);
    // The page left for a later scan is routine backlog, not a failure: no warning.
    expect(result.warnings).toEqual([]);
    expect(feed.source).toBe(packBoardSource("healthcare", "Example Board"));
  });

  it("stops at the board's own sitemap when none of its jobs match, and filters before any cap", async () => {
    const many = Array.from({ length: 5_001 }, (_, i) => `${ORIGIN}/jobs/${i}/physical-therapist/`);
    const fetcher = new RouteFetcher({
      ...routes,
      [`${ORIGIN}/robots.txt`]: ok(`Sitemap: ${ORIGIN}/sitemap.xml`),
      [`${ORIGIN}/sitemap_jobs.xml`]: ok(urlset([...many, `${ORIGIN}/jobs/9/registered-nurse/`])),
      [`${ORIGIN}/sitemap.xml`]: ok(urlset([`${ORIGIN}/jobs/1/registered-nurse-er/`])),
      [`${ORIGIN}/jobs/9/registered-nurse/`]: ok(jobPage("RN", "Mercy Hospital")),
    });
    const feed = (roles: string[]) =>
      new PackBoardFeed(board, "healthcare", roles, fetcher, undefined, quickReader());

    // The one match comes after 5,001 others: the filter runs before the candidate cap.
    expect((await feed(["registered nurse"]).fetch()).postings.map((p) => p.title)).toEqual(["RN"]);

    fetcher.calls.length = 0;
    const none = await feed(["surgeon"]).fetch();
    expect(none).toEqual({ postings: [], warnings: [] });
    // Nothing after the board's own sitemap: not robots' other sitemaps, not the usual names.
    expect(fetcher.calls).toEqual([`${ORIGIN}/robots.txt`, `${ORIGIN}/sitemap_jobs.xml`]);
  });

  it("warns when the board's own sitemap can't be read, rather than reporting no jobs", async () => {
    // The sitemap times out (a 503 would close the site instead).
    const fetcher = new (class extends RouteFetcher {
      override async fetch(url: string): Promise<FetchResponse> {
        if (url.endsWith("/sitemap_jobs.xml")) {
          this.calls.push(url);
          throw new Error("timed out");
        }
        return super.fetch(url);
      }
    })(routes);
    const result = await new PackBoardFeed(
      board,
      "healthcare",
      ["registered nurse"],
      fetcher,
      undefined,
      quickReader(),
    ).fetch();
    expect(result).toEqual({
      postings: [],
      warnings: [{ source: "Example Board", message: "job sitemap couldn't be read" }],
    });
    // No fallback to the site's other sitemaps or its page links.
    expect(fetcher.calls).toEqual([`${ORIGIN}/robots.txt`, `${ORIGIN}/sitemap_jobs.xml`]);
  });

  it("treats a page that lists no jobs in place of the board's sitemap as unreadable", async () => {
    const fetcher = new RouteFetcher({
      ...routes,
      [`${ORIGIN}/sitemap_jobs.xml`]: ok("<html><body>Down for maintenance</body></html>"),
    });
    const result = await new PackBoardFeed(
      board,
      "healthcare",
      ["registered nurse"],
      fetcher,
      undefined,
      quickReader(),
    ).fetch();
    expect(result.warnings).toEqual([
      { source: "Example Board", message: "job sitemap couldn't be read" },
    ]);
  });

  it("still warns when the board refuses a job page partway", async () => {
    const fetcher = new RouteFetcher({
      ...routes,
      [`${ORIGIN}/jobs/3/registered-nurse-icu/`]: { ...ok(""), statusCode: 429 },
    });
    const result = await new PackBoardFeed(
      board,
      "healthcare",
      ["registered nurse"],
      fetcher,
      undefined,
      quickReader(),
    ).fetch();
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]?.message).toMatch(/stopped reading job pages/);
  });

  it("isn't read without role keywords", async () => {
    const fetcher = new RouteFetcher(routes);
    const result = await new PackBoardFeed(board, "healthcare", [], fetcher).fetch();
    expect(fetcher.calls).toEqual([]);
    expect(result.postings).toEqual([]);
    expect(result.warnings[0]?.message).toMatch(/add role keywords/);
  });

  it("turns a closed or failing board into a warning", async () => {
    const blocked = new RouteFetcher({ [`${ORIGIN}/robots.txt`]: { ...ok(""), statusCode: 403 } });
    const closed = await new PackBoardFeed(
      board,
      "healthcare",
      ["nurse"],
      blocked,
      undefined,
      quickReader(),
    ).fetch();
    expect(closed).toEqual({
      postings: [],
      warnings: [{ source: "Example Board", message: "robots.txt answered 403; site not read" }],
    });

    const throwing: Fetcher = {
      fetch: () => Promise.reject(new Error("boom")),
    };
    const reader = { fetchPostings: () => Promise.reject(new Error("reader broke")) };
    const failed = await new PackBoardFeed(
      board,
      "healthcare",
      ["nurse"],
      throwing,
      undefined,
      reader as unknown as SitemapJobsConnector,
    ).fetch();
    expect(failed.warnings).toEqual([{ source: "Example Board", message: "reader broke" }]);
  });
});

describe("resolvePackBoards", () => {
  const list = {
    version: 1,
    packs: { healthcare: [board], nonprofit: [{ ...board, name: "Other" }] },
  };
  const fetcher = new RouteFetcher({});

  it("reads only the user's packs' boards", () => {
    const feeds = resolvePackBoards({
      packs: new Set(["healthcare"]),
      roleKeywords: ["nurse"],
      fetcher,
      list,
    });
    expect(feeds.map((f) => f.source)).toEqual(["pack-board:healthcare:example-board"]);
    expect(resolvePackBoards({ packs: new Set(), roleKeywords: [], fetcher, list })).toEqual([]);
  });
});

describe("the bundled board list", () => {
  const boards = Object.entries(PACK_BOARDS.packs).flatMap(([packId, list]) =>
    list.map((b) => ({ packId, ...b })),
  );

  it("records a terms read for every board, and keeps job URLs on the board's host", () => {
    expect(boards.length).toBeGreaterThan(0);
    for (const b of boards) {
      const host = new URL(b.url).hostname;
      expect(new URL(b.url).protocol).toBe("https:");
      expect(new URL(b.terms.url).hostname).toBe(host);
      expect(b.terms.readOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(b.maxJobPages).toBeGreaterThan(0);
      expect(b.maxJobPages).toBeLessThanOrEqual(100);
      for (const sitemap of b.sitemaps ?? []) expect(new URL(sitemap).hostname).toBe(host);
    }
  });
});
