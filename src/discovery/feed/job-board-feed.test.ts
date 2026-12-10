import { readFileSync } from "node:fs";
import { FakeFetcher } from "@app/net/fetcher";
import { describe, expect, it } from "vitest";
import {
  boardFeedSource,
  isBoardFeedSource,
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

  it("skips self-closing tags when reading an element's text", () => {
    const xml = `<rss><channel><item><title>T</title>
      <atom:link href="https://x.test/self" rel="self"/><link>https://x.test/job/1</link>
    </item></channel></rss>`;
    expect(parseJobFeed(xml, "https://x.test/rss").items[0]?.url).toBe("https://x.test/job/1");
  });

  it("uses a guid as the link only when it is an absolute URL", () => {
    const item = (guid: string) =>
      `<rss><channel><item><title>T</title><guid isPermaLink="false">${guid}</guid></item></channel></rss>`;
    expect(parseJobFeed(item("8812"), "https://x.test/jobs/rss").items).toEqual([]);
    expect(
      parseJobFeed(item("https://x.test/job/8812"), "https://x.test/jobs/rss").items[0]?.url,
    ).toBe("https://x.test/job/8812");
  });

  it("reads an Atom author's name, not another element's", () => {
    const xml = `<feed><entry><title>T</title><link href="https://x.test/1"/>
      <contributor><name>Recruiter Bot</name></contributor><author><name>Acme Health</name></author>
    </entry></feed>`;
    expect(parseJobFeed(xml, "https://x.test/").items[0]?.company).toBe("Acme Health");
  });
});

describe("parseJobFeed escaping (#230)", () => {
  const rssItem = (fields: string) =>
    `<rss><channel><title>Board</title><item><link>https://x.test/1</link>${fields}</item></channel></rss>`;
  const first = (fields: string) => parseJobFeed(rssItem(fields), "https://x.test/").items[0];

  it("decodes plain-text fields once and never tag-strips them", () => {
    expect(first("<title>Docs for &amp;lt;table&amp;gt; elements</title>")?.title).toBe(
      "Docs for &lt;table&gt; elements",
    );
    expect(first("<title>R&amp;D Lead &lt;Remote&gt;</title>")?.title).toBe("R&D Lead <Remote>");
    expect(first("<title>T</title><location>Austin &lt;TX&gt;</location>")?.location).toBe(
      "Austin <TX>",
    );
    expect(first("<title>T</title><company>A &lt;B&gt; Co</company>")?.company).toBe("A <B> Co");
    const xml =
      "<rss><channel><title>Jobs &lt;US&gt;</title><item><title>T</title><link>https://x.test/1</link></item></channel></rss>";
    expect(parseJobFeed(xml, "https://x.test/").title).toBe("Jobs <US>");
  });

  it("still turns an escaped-HTML description into plain text", () => {
    expect(
      first("<title>T</title><description>&lt;p&gt;Pay &amp;amp; perks&lt;/p&gt;</description>")
        ?.description,
    ).toBe("Pay & perks");
  });

  it("keeps treating CDATA plain-text fields as HTML, as before", () => {
    expect(first("<title><![CDATA[R&amp;D <b>Lead</b>]]></title>")?.title).toBe("R&D Lead");
  });

  it('reads an Atom type="html" title as HTML', () => {
    const xml = `<feed><entry><title type="html">R&amp;amp;D &lt;b&gt;Lead&lt;/b&gt;</title>
      <link href="https://x.test/1"/></entry></feed>`;
    expect(parseJobFeed(xml, "https://x.test/").items[0]?.title).toBe("R&D Lead");
  });

  it("tolerates double-escaped text, except it never invents angle brackets", () => {
    expect(first("<title>R&amp;amp;D &amp;#8211; Lead</title>")?.title).toBe("R&D – Lead");
    expect(first("<title>A &amp;lt;b&amp;gt;</title>")?.title).toBe("A &lt;b&gt;");
    expect(first("<title>A &amp;#60;b&amp;#x3E;</title>")?.title).toBe("A &#60;b&#x3E;");
  });

  it("normalizes whitespace in plain-text fields", () => {
    expect(first("<title>  Senior\n\t  Nurse  </title>")?.title).toBe("Senior Nurse");
  });
});

describe("boardFeedSource", () => {
  it("keys a feed's source on its host plus a hash of its URL, never the URL itself", () => {
    const source = boardFeedSource("https://www.jobs.example.org/rss?token=secret");
    expect(source).toMatch(/^job-board-feed:jobs\.example\.org:[0-9a-f]{8}$/);
    expect(source).not.toContain("secret");
    // Two saved searches on the same board are still two sources.
    expect(boardFeedSource("https://jobs.example.org/rss?q=a")).not.toBe(
      boardFeedSource("https://jobs.example.org/rss?q=b"),
    );
    expect(boardFeedSource(RSS_URL)).toBe(boardFeedSource(RSS_URL));
  });

  it("is recognised by isBoardFeedSource, unlike the bare prefix or other sources", () => {
    expect(isBoardFeedSource(boardFeedSource(RSS_URL))).toBe(true);
    expect(isBoardFeedSource(JOB_BOARD_FEED_SOURCE)).toBe(false);
    expect(isBoardFeedSource("jobicy:data")).toBe(false);
  });

  it("falls back to the hash alone for a URL it can't parse", () => {
    expect(boardFeedSource("not a url?token=secret")).toMatch(/^job-board-feed:[0-9a-f]{8}$/);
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
      ["Example Pet Health", boardFeedSource(RSS_URL), true],
      ["Example Insurance Co", boardFeedSource(RSS_URL), false],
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

  it("keeps posting ids when the feed is renamed", async () => {
    const xml =
      "<rss><channel><title>Old title</title><item><title>Role</title><link>https://b.test/1</link></item></channel></rss>";
    const fetcher = new FakeFetcher({ [RSS_URL]: ok(RSS_URL, xml) });
    const before = await new JobBoardFeed({ url: RSS_URL }, fetcher).fetch();
    const after = await new JobBoardFeed({ url: RSS_URL, name: "Renamed" }, fetcher).fetch();
    expect(after.postings[0]?.company).toBe("Renamed");
    expect(after.postings[0]?.id).toBe(before.postings[0]?.id);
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
