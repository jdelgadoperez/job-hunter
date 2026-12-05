import { FakeFetcher } from "@app/net/fetcher";
import { describe, expect, it } from "vitest";
import {
  addBoardFeed,
  BOARD_FEEDS_SETTING,
  listBoardFeeds,
  normalizeBoardFeedUrl,
  removeBoardFeed,
  resolveBoardFeeds,
} from "./board-feed-settings";
import { JobBoardFeed } from "./job-board-feed";

function store(initial?: string) {
  const values = new Map<string, string>(initial ? [[BOARD_FEEDS_SETTING, initial]] : []);
  return {
    getSetting: (key: string) => values.get(key),
    setSetting: (key: string, value: string) => void values.set(key, value),
  };
}

describe("board feed settings", () => {
  it("adds, renames, lists and removes feeds", () => {
    const s = store();
    addBoardFeed(s, { url: " https://jobs.example.org/rss " });
    addBoardFeed(s, { url: "https://b.example.com/feed", name: "B" });
    addBoardFeed(s, { url: "https://jobs.example.org/rss", name: "Renamed" });
    expect(listBoardFeeds(s)).toEqual([
      { url: "https://b.example.com/feed", name: "B" },
      { url: "https://jobs.example.org/rss", name: "Renamed" },
    ]);
    expect(removeBoardFeed(s, "https://b.example.com/feed")).toBe(true);
    expect(removeBoardFeed(s, "https://b.example.com/feed")).toBe(false);
    expect(removeBoardFeed(s, "not a url")).toBe(false);
    expect(listBoardFeeds(s)).toHaveLength(1);
  });

  it("rejects non-http URLs", () => {
    expect(() => normalizeBoardFeedUrl("ftp://x.test/feed")).toThrow("http:// or https://");
    expect(() => normalizeBoardFeedUrl("nope")).toThrow("not a URL");
  });

  it("refuses hosts job-hunter doesn't scrape, but can still remove a stored one", () => {
    expect(() => normalizeBoardFeedUrl("https://rss.indeed.com/rss?q=nurse")).toThrow(
      "doesn't read rss.indeed.com",
    );
    const s = store(JSON.stringify([{ url: "https://www.linkedin.com/jobs/rss" }]));
    expect(resolveBoardFeeds(s, new FakeFetcher({}))).toEqual([]);
    expect(removeBoardFeed(s, "https://www.linkedin.com/jobs/rss")).toBe(true);
  });

  it.each(["not json", "{}", '[{"name":"x"}, 3]'])("ignores a malformed setting %j", (raw) => {
    expect(listBoardFeeds(store(raw))).toEqual([]);
  });

  it("builds one feed reader per stored feed", () => {
    const s = store(JSON.stringify([{ url: "https://a.test/rss" }, { url: "https://b.test/rss" }]));
    const feeds = resolveBoardFeeds(s, new FakeFetcher({}));
    expect(feeds).toHaveLength(2);
    expect(feeds[0]).toBeInstanceOf(JobBoardFeed);
  });
});
