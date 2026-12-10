import { FakeFetcher } from "@app/net/fetcher";
import { describe, expect, it } from "vitest";
import { MemoryDescriptionCache } from "../description-cache";
import { makePostingId } from "../posting-id";
import { parseWorkdayUrl, WorkdayConnector } from "./workday";

const CAREERS = "https://genesys.wd1.myworkdayjobs.com/Genesys";
const API = "https://genesys.wd1.myworkdayjobs.com/wday/cxs/genesys/Genesys/jobs";
// Per-job detail endpoints (CXS path = jobs path minus "/jobs", plus the job's externalPath).
const DETAIL_1 =
  "https://genesys.wd1.myworkdayjobs.com/wday/cxs/genesys/Genesys/job/Remote/Senior-Software-Engineer_JR-100";
const DETAIL_1_BODY = JSON.stringify({
  jobPostingInfo: { jobDescription: "<p>We need strong TypeScript and React skills.</p>" },
});

const FEED = JSON.stringify({
  total: 2,
  jobPostings: [
    {
      title: "Senior Software Engineer",
      externalPath: "/job/Remote/Senior-Software-Engineer_JR-100",
      locationsText: "Remote, US",
    },
    { title: "Product Manager", externalPath: "/job/NYC/Product-Manager_JR-101" },
  ],
});

describe("parseWorkdayUrl", () => {
  it("extracts host/tenant/site, ignoring a locale prefix", () => {
    expect(parseWorkdayUrl(CAREERS)).toEqual({
      host: "genesys.wd1.myworkdayjobs.com",
      tenant: "genesys",
      site: "Genesys",
    });
    expect(
      parseWorkdayUrl("https://paloaltonetworks.wd5.myworkdayjobs.com/en-US/panwexternalcareers"),
    ).toEqual({
      host: "paloaltonetworks.wd5.myworkdayjobs.com",
      tenant: "paloaltonetworks",
      site: "panwexternalcareers",
    });
  });

  it("returns null for non-Workday or unparseable URLs", () => {
    expect(parseWorkdayUrl("https://boards.greenhouse.io/acme")).toBeNull();
    expect(parseWorkdayUrl("not a url")).toBeNull();
  });
});

describe("WorkdayConnector", () => {
  it("maps the CXS jobs feed and pulls each posting's full description", async () => {
    const fetcher = new FakeFetcher({
      [API]: { statusCode: 200, finalUrl: API, bodyText: FEED },
      // Job 1 has a detail page; job 2's is missing (404) to exercise the fallback.
      [DETAIL_1]: { statusCode: 200, finalUrl: DETAIL_1, bodyText: DETAIL_1_BODY },
    });

    const result = await new WorkdayConnector().fetchPostings(CAREERS, fetcher);
    if (!result.ok) throw new Error(`expected ok, got: ${result.warning}`);

    expect(result.postings).toHaveLength(2);
    const [first, second] = result.postings;
    expect(first?.source).toBe("workday");
    expect(first?.company).toBe("genesys");
    expect(first?.title).toBe("Senior Software Engineer");
    expect(first?.url).toBe(
      "https://genesys.wd1.myworkdayjobs.com/Genesys/job/Remote/Senior-Software-Engineer_JR-100",
    );
    expect(first?.location).toBe("Remote, US");
    // Description now comes from the detail endpoint, not just title/location.
    expect(first?.description).toContain("TypeScript");
    expect(first?.id).toBe(
      makePostingId({ company: "genesys", title: first?.title ?? "", url: first?.url ?? "" }),
    );
    // Job 2's detail 404s, so it falls back to a title-based description.
    expect(second?.description).toBe("Product Manager");
  });

  it("stops paging and skips detail fetches at the scan's deadline, flagged partial", async () => {
    const calls: string[] = [];
    const page = (offset: number) =>
      JSON.stringify({
        total: 100,
        jobPostings: Array.from({ length: 20 }, (_, i) => ({
          title: `Role ${offset + i}`,
          externalPath: `/job/Remote/Role_${offset + i}`,
        })),
      });
    const fetcher = {
      async fetch(url: string, init?: { body?: string }) {
        calls.push(url);
        if (url === API) {
          const { offset } = JSON.parse(init?.body ?? "{}") as { offset: number };
          return { statusCode: 200, finalUrl: url, bodyText: page(offset) };
        }
        return { statusCode: 200, finalUrl: url, bodyText: DETAIL_1_BODY };
      },
    };
    // The deadline passes after the second list page.
    const pastDeadline = () => calls.filter((u) => u === API).length >= 2;
    const result = await new WorkdayConnector().fetchPostings(CAREERS, fetcher, { pastDeadline });
    if (!result.ok) throw new Error(result.warning);
    expect(result.postings).toHaveLength(40);
    expect(calls).toHaveLength(2); // two list pages, no detail fetches
    expect(result.postings[0]?.description).toBe("Role 0");
    expect(result.partial).toBe("stopped at the scan's time budget");
    expect(result.timedOut).toBe(true);
  });

  it("flags a later list page that fails at the deadline as cut, not complete", async () => {
    let past = false;
    const fetcher = {
      async fetch(url: string, init?: { body?: string }) {
        const { offset } = JSON.parse(init?.body ?? "{}") as { offset?: number };
        if (url === API && offset === 0) {
          past = true; // the deadline passes while the first page is read
          const jobPostings = Array.from({ length: 20 }, (_, i) => ({
            title: `Role ${i}`,
            externalPath: `/job/Remote/Role_${i}`,
          }));
          return {
            statusCode: 200,
            finalUrl: url,
            bodyText: JSON.stringify({ total: 40, jobPostings }),
          };
        }
        return { statusCode: 429, finalUrl: url, bodyText: "" };
      },
    };
    // The check before page 2 is still inside the budget; the 429 on it isn't retried past it.
    let checks = 0;
    const pastDeadline = () => {
      if (!past) return false;
      checks += 1;
      return checks > 1;
    };
    const result = await new WorkdayConnector().fetchPostings(CAREERS, fetcher, { pastDeadline });
    if (!result.ok) throw new Error(result.warning);
    expect(result.postings).toHaveLength(20);
    expect(result.timedOut).toBe(true);
  });

  it("warns for an unrecognized Workday URL", async () => {
    const result = await new WorkdayConnector().fetchPostings(
      "https://x.com/y",
      new FakeFetcher({}),
    );
    expect(result.ok).toBe(false);
  });

  it("fails (not empty) for a malformed feed", async () => {
    const fetcher = new FakeFetcher({
      [API]: { statusCode: 200, finalUrl: API, bodyText: '{"jobPostings":[{"nope":true}]}' },
    });
    expect(await new WorkdayConnector().fetchPostings(CAREERS, fetcher)).toEqual({
      ok: false,
      warning: "response failed schema validation at jobPostings[0].title",
    });
  });

  it("fails for a non-200 status", async () => {
    const fetcher = new FakeFetcher({
      [API]: { statusCode: 500, finalUrl: API, bodyText: "" },
    });
    expect((await new WorkdayConnector().fetchPostings(CAREERS, fetcher)).ok).toBe(false);
  });

  describe("description cache", () => {
    const DETAIL_2 =
      "https://genesys.wd1.myworkdayjobs.com/wday/cxs/genesys/Genesys/job/NYC/Product-Manager_JR-101";
    const DETAIL_2_BODY = JSON.stringify({
      jobPostingInfo: { jobDescription: "<p>Own the roadmap.</p>" },
    });
    const NOW = new Date("2026-12-03T12:00:00Z");

    /** A fetcher over the feed + both detail pages that records which URLs were requested. */
    function countingFetcher(feed = FEED) {
      const calls: string[] = [];
      const routes: Record<string, string> = {
        [API]: feed,
        [DETAIL_1]: DETAIL_1_BODY,
        [DETAIL_2]: DETAIL_2_BODY,
      };
      return {
        calls,
        fetch: async (url: string) => {
          calls.push(url);
          const body = routes[url];
          return body === undefined
            ? { statusCode: 404, finalUrl: url, bodyText: "" }
            : { statusCode: 200, finalUrl: url, bodyText: body };
        },
      };
    }

    it("reuses cached descriptions on the next scan instead of refetching", async () => {
      const cache = new MemoryDescriptionCache();
      const connector = new WorkdayConnector();
      const first = countingFetcher();
      const r1 = await connector.fetchPostings(CAREERS, first, {
        descriptionCache: cache,
        now: () => NOW,
      });
      expect(first.calls).toEqual(expect.arrayContaining([DETAIL_1, DETAIL_2]));
      expect(cache.entries.size).toBe(2);

      const second = countingFetcher();
      const later = new Date(NOW.getTime() + 86_400_000);
      const r2 = await connector.fetchPostings(CAREERS, second, {
        descriptionCache: cache,
        now: () => later,
      });
      expect(second.calls).toEqual([API]); // list only, no detail requests
      if (!r1.ok || !r2.ok) throw new Error("expected ok");
      expect(r2.postings.map((p) => p.description)).toEqual(r1.postings.map((p) => p.description));
      expect(r2.postings[0]?.fetchedAt).toEqual(later);
    });

    it("refetches a job whose title changed in the list", async () => {
      const cache = new MemoryDescriptionCache();
      const connector = new WorkdayConnector();
      await connector.fetchPostings(CAREERS, countingFetcher(), {
        descriptionCache: cache,
        now: () => NOW,
      });

      const renamed = FEED.replace("Senior Software Engineer", "Staff Software Engineer");
      const fetcher = countingFetcher(renamed);
      await connector.fetchPostings(CAREERS, fetcher, { descriptionCache: cache, now: () => NOW });
      expect(fetcher.calls).toEqual([API, DETAIL_1]);
    });

    it("never caches the title-only fallback, so a failed detail is retried next scan", async () => {
      const cache = new MemoryDescriptionCache();
      const fetcher = new FakeFetcher({
        [API]: { statusCode: 200, finalUrl: API, bodyText: FEED },
        [DETAIL_1]: { statusCode: 200, finalUrl: DETAIL_1, bodyText: DETAIL_1_BODY },
      });
      const result = await new WorkdayConnector().fetchPostings(CAREERS, fetcher, {
        descriptionCache: cache,
        now: () => NOW,
      });
      if (!result.ok) throw new Error(result.warning);
      expect(result.postings[1]?.description).toBe("Product Manager");
      expect([...cache.entries.keys()]).toEqual([result.postings[0]?.url]);
    });

    it("keeps the cached description when a due refresh fails", async () => {
      const cache = new MemoryDescriptionCache();
      const connector = new WorkdayConnector();
      const first = await connector.fetchPostings(CAREERS, countingFetcher(), {
        descriptionCache: cache,
        now: () => NOW,
      });
      if (!first.ok) throw new Error(first.warning);

      // Eight days on, both entries are due; the details now fail (e.g. a 429 that outlasts retries).
      const later = new Date(NOW.getTime() + 8 * 86_400_000);
      const fetcher = new FakeFetcher({
        [API]: { statusCode: 200, finalUrl: API, bodyText: FEED },
      });
      const result = await connector.fetchPostings(CAREERS, fetcher, {
        descriptionCache: cache,
        now: () => later,
      });
      if (!result.ok) throw new Error(result.warning);
      expect(result.postings.map((p) => p.description)).toEqual(
        first.postings.map((p) => p.description),
      );
    });

    it("fetches, caches, and posts a job listed twice only once", async () => {
      const parsed = JSON.parse(FEED) as { total: number; jobPostings: unknown[] };
      const doubled = JSON.stringify({
        total: 3,
        jobPostings: [...parsed.jobPostings, parsed.jobPostings[0]],
      });
      const cache = new MemoryDescriptionCache();
      const puts: number[] = [];
      const spy = {
        getDescriptions: (urls: readonly string[]) => cache.getDescriptions(urls),
        putDescriptions: (entries: Parameters<typeof cache.putDescriptions>[0]) => {
          puts.push(entries.length);
          cache.putDescriptions(entries);
        },
      };
      const fetcher = countingFetcher(doubled);
      const result = await new WorkdayConnector().fetchPostings(CAREERS, fetcher, {
        descriptionCache: spy,
        now: () => NOW,
      });
      if (!result.ok) throw new Error(result.warning);
      expect(result.postings).toHaveLength(2);
      expect(fetcher.calls.filter((url) => url === DETAIL_1)).toHaveLength(1);
      expect(puts).toEqual([2]);
    });

    it("falls back to fetching everything when the cache errors", async () => {
      const broken = {
        getDescriptions: () => {
          throw new Error("db down");
        },
        putDescriptions: async () => {
          throw new Error("db down");
        },
      };
      const fetcher = countingFetcher();
      const result = await new WorkdayConnector().fetchPostings(CAREERS, fetcher, {
        descriptionCache: broken,
      });
      expect(result.ok).toBe(true);
      expect(fetcher.calls).toEqual(expect.arrayContaining([DETAIL_1, DETAIL_2]));
    });
  });
});
