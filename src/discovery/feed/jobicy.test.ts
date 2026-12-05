import type { Fetcher, FetchResponse } from "@app/net/fetcher";
import { describe, expect, it } from "vitest";
import { JobicyFeed } from "./jobicy";

/** Answers each URL from a queue of bodies and records the URLs asked for. */
class PagedFetcher implements Fetcher {
  readonly urls: string[] = [];
  constructor(private readonly responses: Array<{ status: number; body: unknown }>) {}
  async fetch(url: string): Promise<FetchResponse> {
    this.urls.push(url);
    const next = this.responses.shift() ?? { status: 404, body: "" };
    return { statusCode: next.status, finalUrl: url, bodyText: JSON.stringify(next.body) };
  }
}

const job = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  url: `https://jobicy.com/jobs/${id}-role`,
  jobTitle: `Role ${id}`,
  companyName: "Example Co",
  jobGeo: "USA",
  jobDescription: "<p>Do things</p><ul><li>Well</li></ul>",
  pubDate: "2026-12-01 10:00:00",
  ...extra,
});

describe("JobicyFeed", () => {
  it("pages with the cursor and maps jobs to remote postings under the pack source", async () => {
    const fetcher = new PagedFetcher([
      { status: 200, body: { jobs: [job(1)], nextCursor: "abc", hasMore: true } },
      { status: 200, body: { jobs: [job(2, { jobGeo: null })], nextCursor: null, hasMore: false } },
    ]);
    const feed = new JobicyFeed(
      "jobicy:data",
      { industry: ["data-science", "engineering"] },
      fetcher,
    );
    const { postings, warnings } = await feed.fetch();

    expect(warnings).toEqual([]);
    expect(fetcher.urls).toEqual([
      "https://jobicy.com/api/jobs?count=100&industry=data-science%2Cengineering",
      "https://jobicy.com/api/jobs?count=100&industry=data-science%2Cengineering&cursor=abc",
    ]);
    expect(postings).toHaveLength(2);
    expect(postings[0]).toMatchObject({
      company: "Example Co",
      title: "Role 1",
      url: "https://jobicy.com/jobs/1-role",
      source: "jobicy:data",
      description: "Do things\nWell",
      location: "USA",
      remote: true,
    });
    expect(postings[0]?.postedAt).toBeInstanceOf(Date);
    expect(postings[1]?.location).toBeUndefined();
  });

  it("sends tags and stops at the page cap", async () => {
    const page = { status: 200, body: { jobs: [job(1)], nextCursor: "more", hasMore: true } };
    const fetcher = new PagedFetcher([page, page, page]);
    const feed = new JobicyFeed(
      "jobicy:veterinary",
      { tag: ["veterinary", '"vet tech"'] },
      fetcher,
      2,
    );
    await feed.fetch();
    expect(fetcher.urls).toHaveLength(2);
    expect(fetcher.urls[0]).toBe(
      "https://jobicy.com/api/jobs?count=100&tag=veterinary%2C%22vet+tech%22",
    );
  });

  it("degrades to a warning naming the source, keeping pages already read", async () => {
    const fetcher = new PagedFetcher([
      { status: 200, body: { jobs: [job(1, { pubDate: "not a date" })], nextCursor: "x" } },
      { status: 500, body: "" },
    ]);
    const { postings, warnings } = await new JobicyFeed("jobicy:legal", {}, fetcher).fetch();
    expect(postings).toHaveLength(1);
    expect(postings[0]?.postedAt).toBeUndefined();
    expect(warnings).toEqual([
      { source: "jobicy:legal", message: "Jobicy: unexpected status 500" },
    ]);
  });
});
