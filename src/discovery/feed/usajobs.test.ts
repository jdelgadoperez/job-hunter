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
    expect(fetcher.calls[0]?.url).toBe(
      "https://data.usajobs.gov/api/search?JobCategoryCode=0701%3B0704&ResultsPerPage=500",
    );
    expect(fetcher.calls[0]?.init?.headers).toEqual({
      Host: "data.usajobs.gov",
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
});
