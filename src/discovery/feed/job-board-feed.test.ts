import { readFileSync } from "node:fs";
import { FakeFetcher } from "@app/net/fetcher";
import { describe, expect, it } from "vitest";
import {
  JOB_BOARD_FEED_SOURCE,
  JobBoardFeed,
  MAX_FEED_ITEMS,
  parseJobFeed,
} from "./job-board-feed";

const fixture = (name: string) =>
  readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8");

const RSS_URL = "https://jobs.example.org/jobs/rss/";
const ATOM_URL = "https://board.example.com/feed.atom";

const ok = (url: string, bodyText: string) => ({ statusCode: 200, finalUrl: url, bodyText });

describe("parseJobFeed", () => {
  it("reads RSS items: CDATA and escaped HTML, extension fields, relative links", () => {
    const { title, items } = parseJobFeed(fixture("board-rss.xml"), RSS_URL);
    expect(title).toBe("Example Association Career Center");
    expect(items).toHaveLength(2);
    expect(items[0]).toEqual({
      title: "Virtual Care Technician (Remote)",
      url: "https://jobs.example.org/job/virtual-care-technician/123/",
      description: "Help pet owners by phone & video.\nTriage\nClient education",
      company: "Example Pet Health",
      location: "Remote, US",
      postedAt: new Date("2026-12-01T10:00:00Z"),
    });
    expect(items[1]).toMatchObject({
      title: "Claims Specialist & Reviewer",
      url: "https://jobs.example.org/job/claims-specialist/456/",
      description: "Review claims.",
      company: "Example Insurance Co",
    });
  });

  it("reads Atom entries, preferring the alternate link and the author name", () => {
    const { items } = parseJobFeed(fixture("board-atom.xml"), ATOM_URL);
    expect(items).toEqual([
      {
        title: "Staff Accountant",
        url: "https://board.example.com/jobs/9",
        description: "CPA preferred. Hybrid in Austin, Texas.",
        company: "Example Firm LLP",
        postedAt: new Date("2026-11-30T12:00:00Z"),
      },
    ]);
  });

  it("caps the number of items read", () => {
    const item = "<item><title>T</title><link>https://x.test/1</link></item>";
    const xml = `<rss><channel>${item.repeat(MAX_FEED_ITEMS + 5)}</channel></rss>`;
    expect(parseJobFeed(xml, "https://x.test/").items).toHaveLength(MAX_FEED_ITEMS);
  });

  it("decodes numeric entities", () => {
    const xml =
      "<rss><channel><item><title>Caf&#233; &#x2014; Manager</title><link>https://x.test/1</link></item></channel></rss>";
    expect(parseJobFeed(xml, "https://x.test/").items[0]?.title).toBe("Café — Manager");
  });
});

describe("JobBoardFeed", () => {
  it("maps items to postings, using the feed name or title when an item has no company", async () => {
    const feed = new JobBoardFeed(
      { url: RSS_URL },
      new FakeFetcher({ [RSS_URL]: ok(RSS_URL, fixture("board-rss.xml")) }),
    );
    const { postings, warnings } = await feed.fetch();
    expect(warnings).toEqual([]);
    expect(postings.map((p) => [p.company, p.source, p.remote])).toEqual([
      ["Example Pet Health", JOB_BOARD_FEED_SOURCE, true],
      ["Example Insurance Co", JOB_BOARD_FEED_SOURCE, undefined],
    ]);
    expect(new Set(postings.map((p) => p.id)).size).toBe(2);

    const atom = new JobBoardFeed(
      { url: ATOM_URL, name: "My board" },
      new FakeFetcher({
        [ATOM_URL]: ok(
          ATOM_URL,
          "<feed><entry><title>Role</title><link href='https://b.test/1'/></entry></feed>",
        ),
      }),
    );
    expect((await atom.fetch()).postings[0]?.company).toBe("My board");
  });

  it("degrades to a warning on HTTP errors, non-feeds and fetch failures", async () => {
    const notFound = await new JobBoardFeed({ url: RSS_URL }, new FakeFetcher({})).fetch();
    expect(notFound).toEqual({
      postings: [],
      warnings: [{ source: JOB_BOARD_FEED_SOURCE, message: "jobs.example.org: HTTP 404" }],
    });

    const html = await new JobBoardFeed(
      { url: RSS_URL, name: "Board" },
      new FakeFetcher({ [RSS_URL]: ok(RSS_URL, "<html><body>Jobs</body></html>") }),
    ).fetch();
    expect(html.warnings[0]?.message).toBe("Board: not an RSS or Atom feed");

    const throwing = await new JobBoardFeed(
      { url: RSS_URL },
      {
        fetch: async () => {
          throw new Error("blocked");
        },
      },
    ).fetch();
    expect(throwing.warnings[0]?.message).toBe("jobs.example.org: blocked");
  });
});
