import type { Fetcher, FetchInit, FetchResponse } from "@app/net/fetcher";
import { describe, expect, it } from "vitest";
import { UsaJobsFeed } from "./usajobs";

class RecordingFetcher implements Fetcher {
  readonly calls: { url: string; init?: FetchInit }[] = [];
  constructor(private readonly response: { status: number; body: unknown }) {}
  async fetch(url: string, init?: FetchInit): Promise<FetchResponse> {
    this.calls.push({ url, ...(init ? { init } : {}) });
    return {
      statusCode: this.response.status,
      finalUrl: url,
      bodyText: JSON.stringify(this.response.body),
    };
  }
}

const credentials = { apiKey: "test-key", email: "dev@example.com" };

describe("UsaJobsFeed", () => {
  it("queries by occupational series with the required headers and maps announcements", async () => {
    const fetcher = new RecordingFetcher({
      status: 200,
      body: {
        SearchResult: {
          SearchResultItems: [
            {
              MatchedObjectDescriptor: {
                PositionTitle: "Animal Health Technician",
                PositionURI: "https://www.usajobs.gov/job/111",
                OrganizationName: "Example Agency",
                PositionLocationDisplay: "Columbus, Ohio",
                PublicationStartDate: "2026-12-01T00:00:00.0000",
                QualificationSummary: "One year of experience.",
                UserArea: { Details: { JobSummary: "Care for animals.", RemoteIndicator: false } },
              },
            },
            {
              MatchedObjectDescriptor: {
                PositionTitle: "Veterinary Medical Officer",
                PositionURI: "https://www.usajobs.gov/job/222",
                DepartmentName: "Example Department",
                PositionLocationDisplay: "Anywhere in the U.S. (remote job)",
                UserArea: { Details: { RemoteIndicator: true } },
              },
            },
            {
              MatchedObjectDescriptor: {
                PositionTitle: "Technician",
                PositionURI: "https://www.usajobs.gov/job/333",
              },
            },
          ],
        },
      },
    });
    const feed = new UsaJobsFeed("usajobs:veterinary", ["0701", "0704"], credentials, fetcher);
    const { postings, warnings } = await feed.fetch();

    expect(warnings).toEqual([]);
    expect(fetcher.calls).toHaveLength(1);
    expect(fetcher.calls[0]?.url).toBe(
      "https://data.usajobs.gov/api/search?JobCategoryCode=0701%3B0704&ResultsPerPage=500&Page=1",
    );
    expect(fetcher.calls[0]?.init?.headers).toEqual({
      "User-Agent": "dev@example.com",
      "Authorization-Key": "test-key",
    });
    expect(postings[0]).toMatchObject({
      company: "Example Agency",
      title: "Animal Health Technician",
      url: "https://www.usajobs.gov/job/111",
      source: "usajobs:veterinary",
      description: "Care for animals.\n\nOne year of experience.",
      location: "Columbus, Ohio",
      remote: false,
    });
    expect(postings[0]?.postedAt).toBeInstanceOf(Date);
    expect(postings[1]).toMatchObject({ company: "Example Department", remote: true });
    expect(postings[2]).toMatchObject({ company: "US federal government", remote: false });
    expect(postings[2]?.location).toBeUndefined();
  });

  it("degrades to a warning naming the source", async () => {
    const fetcher = new RecordingFetcher({ status: 401, body: {} });
    const result = await new UsaJobsFeed("usajobs:legal", ["0905"], credentials, fetcher).fetch();
    expect(result).toEqual({
      postings: [],
      warnings: [{ source: "usajobs:legal", message: "USAJobs: unexpected status 401" }],
    });
  });

  it("pages through large series up to the cap, keeping pages read before a failure", async () => {
    const item = (n: number) => ({
      MatchedObjectDescriptor: { PositionTitle: `Role ${n}`, PositionURI: `https://x.test/${n}` },
    });
    const full = Array.from({ length: 500 }, (_, i) => item(i));
    const pages: Array<{ status: number; body: unknown }> = [
      {
        status: 200,
        body: { SearchResult: { SearchResultItems: full, SearchResultCountAll: "1600" } },
      },
      {
        status: 200,
        body: { SearchResult: { SearchResultItems: full, SearchResultCountAll: 1600 } },
      },
      { status: 503, body: {} },
    ];
    const calls: string[] = [];
    const fetcher: Fetcher = {
      fetch: async (url) => {
        calls.push(url);
        const next = pages.shift() ?? { status: 404, body: {} };
        return { statusCode: next.status, finalUrl: url, bodyText: JSON.stringify(next.body) };
      },
    };
    const { postings, warnings } = await new UsaJobsFeed(
      "usajobs:engineering",
      ["2210"],
      credentials,
      fetcher,
    ).fetch();
    expect(calls.map((u) => new URL(u).searchParams.get("Page"))).toEqual(["1", "2", "3"]);
    expect(postings).toHaveLength(1000);
    expect(warnings).toEqual([
      { source: "usajobs:engineering", message: "USAJobs: unexpected status 503" },
    ]);

    const capped: string[] = [];
    const always: Fetcher = {
      fetch: async (url) => {
        capped.push(url);
        const body = { SearchResult: { SearchResultItems: full, SearchResultCountAll: 9000 } };
        return { statusCode: 200, finalUrl: url, bodyText: JSON.stringify(body) };
      },
    };
    await new UsaJobsFeed("usajobs:engineering", ["2210"], credentials, always, 2).fetch();
    expect(capped).toHaveLength(2);
  });
});
