import { FakeFetcher, type Fetcher, type FetchInit, type FetchResponse } from "@app/net/fetcher";
import { describe, expect, it } from "vitest";
import { MemoryDescriptionCache } from "../description-cache";
import { makePostingId } from "../posting-id";
import { parseWorkdayUrl, WorkdayConnector, workdayPostingAvailable } from "./workday";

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
      makePostingId({ source: "workday", title: first?.title ?? "", url: first?.url ?? "" }),
    );
    // Job 2's detail 404s, so it falls back to a title-based description.
    expect(second?.description).toBe("Product Manager");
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

  describe("cut-short lists", () => {
    // Serves `total` jobs, 20 per page, failing (503) from page `failFrom` on.
    const pagedFetcher = (
      total: number,
      failFrom = Number.POSITIVE_INFINITY,
      laterTotal?: number,
    ): Fetcher => ({
      async fetch(url: string, init?: FetchInit): Promise<FetchResponse> {
        if (url !== API) return { statusCode: 404, finalUrl: url, bodyText: "" };
        const { offset } = JSON.parse(init?.body ?? "{}") as { offset: number };
        if (offset / 20 + 1 >= failFrom) return { statusCode: 503, finalUrl: url, bodyText: "" };
        const count = Math.max(0, Math.min(20, total - offset));
        const jobPostings = Array.from({ length: count }, (_, i) => ({
          title: `Role ${offset + i}`,
          externalPath: `/job/Remote/Role_${offset + i}`,
        }));
        // Workday reports the real total only on the first page; later pages can say 0.
        const reported = offset > 0 && laterTotal !== undefined ? laterTotal : total;
        const body = JSON.stringify({ total: reported, jobPostings });
        return { statusCode: 200, finalUrl: url, bodyText: body };
      },
    });

    it("reports a later page failing as a partial list", async () => {
      const result = await new WorkdayConnector().fetchPostings(CAREERS, pagedFetcher(60, 2));
      if (!result.ok) throw new Error(result.warning);
      expect(result.postings).toHaveLength(20);
      expect(result.partial).toMatch(/page 2 failed/);
    });

    it("reports a board bigger than the page cap as a partial list", async () => {
      const result = await new WorkdayConnector().fetchPostings(CAREERS, pagedFetcher(1_100));
      if (!result.ok) throw new Error(result.warning);
      expect(result.postings).toHaveLength(1_000);
      expect(result.partial).toMatch(/stopped after 50 pages/);
    });

    it("reads past a full page that reaches the total, for a job posted mid-read", async () => {
      // The first page counted 40, but a job was posted since: 41 now, the last on page 3.
      const grown: Fetcher = {
        async fetch(url: string, init?: FetchInit): Promise<FetchResponse> {
          const { offset } = JSON.parse(init?.body ?? "{}") as { offset: number };
          if (url !== API) return { statusCode: 404, finalUrl: url, bodyText: "" };
          const count = Math.max(0, Math.min(20, 41 - offset));
          const jobPostings = Array.from({ length: count }, (_, i) => ({
            title: `Role ${offset + i}`,
            externalPath: `/job/Remote/Role_${offset + i}`,
          }));
          const body = JSON.stringify({ total: offset === 0 ? 40 : 0, jobPostings });
          return { statusCode: 200, finalUrl: url, bodyText: body };
        },
      };
      const result = await new WorkdayConnector().fetchPostings(CAREERS, grown);
      if (!result.ok) throw new Error(result.warning);
      expect(result.postings).toHaveLength(41);
      expect(result.partial).toBeUndefined();
    });

    it("stops when a full page repeats jobs already read (a board that ignores the offset)", async () => {
      let calls = 0;
      const stuck: Fetcher = {
        async fetch(url: string): Promise<FetchResponse> {
          if (url !== API) return { statusCode: 404, finalUrl: url, bodyText: "" };
          calls += 1;
          const jobPostings = Array.from({ length: 20 }, (_, i) => ({
            title: `Role ${i}`,
            externalPath: `/job/Remote/Role_${i}`,
          }));
          return {
            statusCode: 200,
            finalUrl: url,
            bodyText: JSON.stringify({ total: 60, jobPostings }),
          };
        },
      };
      const result = await new WorkdayConnector().fetchPostings(CAREERS, stuck);
      if (!result.ok) throw new Error(result.warning);
      expect(calls).toBe(2);
      expect(result.partial).toBe("listed 20 of 60");
    });

    it("keeps paging when later pages report a total of 0", async () => {
      const result = await new WorkdayConnector().fetchPostings(
        CAREERS,
        pagedFetcher(65, Infinity, 0),
      );
      if (!result.ok) throw new Error(result.warning);
      expect(result.postings).toHaveLength(65);
      expect(result.partial).toBeUndefined();
    });

    it("reads a whole board as complete", async () => {
      const result = await new WorkdayConnector().fetchPostings(CAREERS, pagedFetcher(45));
      if (!result.ok) throw new Error(result.warning);
      expect(result.postings).toHaveLength(45);
      expect(result.partial).toBeUndefined();
    });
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

describe("workdayPostingAvailable", () => {
  const page = (config: string) =>
    `<script>window.workday = window.workday || {${config}};</script>`;

  it("reads the flag from the page's own config", () => {
    expect(workdayPostingAvailable(page(" postingAvailable: true, "))).toBe(true);
    expect(workdayPostingAvailable(page('\n appName: "cxs",\n postingAvailable: false,\n'))).toBe(
      false,
    );
  });

  it("reads a quoted key too", () => {
    expect(workdayPostingAvailable(page('"postingAvailable": false'))).toBe(false);
  });

  it("says nothing when the config doesn't, whatever else is on the page", () => {
    const other = "<script>app = { postingAvailable: false };</script>";
    expect(workdayPostingAvailable(page(" postingAvailable: null ") + other)).toBeUndefined();
    expect(workdayPostingAvailable(page(' appName: "cxs" ') + other)).toBeUndefined();
    expect(workdayPostingAvailable(other)).toBeUndefined();
    expect(workdayPostingAvailable("")).toBeUndefined();
  });
});
