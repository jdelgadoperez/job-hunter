import { MemoryDescriptionCache } from "@app/discovery/description-cache";
import type { Fetcher, FetchResponse } from "@app/net/fetcher";
import { describe, expect, it } from "vitest";
import {
  detectPhenomSite,
  PhenomConnector,
  phenomJobUrl,
  phenomSlug,
  probePhenomSite,
} from "./phenom";

const BASE = "https://careers.example.com/us/en/";

/** A Phenom page as served: one script holding the config and the ddo (shapes from real sites). */
function page(ddo: unknown, config: Record<string, unknown> = { baseUrl: BASE }): string {
  return `<html><head><script type="text/javascript">/*&lt;!--*/ var phApp = phApp || ${JSON.stringify(
    { widgetApiEndpoint: "https://careers.example.com/widgets", locale: "en_us", ...config },
  )}; phApp.ddo = ${JSON.stringify(ddo)}; phApp.experimentData = {}; phApp.inlinePreview = false; /*--&gt;*/</script></head><body></body></html>`;
}

function job(id: string, title: string, extra: Record<string, unknown> = {}) {
  return {
    jobId: id,
    reqId: id,
    title,
    location: "Belton, MO",
    cityStateCountry: "Belton, Missouri, United States of America",
    postedDate: "2026-11-09T00:00:00.000+0000",
    descriptionTeaser: `Teaser for ${title} with {braces} and "quotes"`,
    ml_skills: ["patient care", "radiography"],
    applyUrl: `https://wd5.myworkdaysite.com/recruiting/example/External/job/${id}/apply`,
    ...extra,
  };
}

function searchPage(jobs: unknown[], totalHits: number): string {
  return page({
    siteConfig: { status: "success", data: { note: "a } in a string" } },
    eagerLoadRefineSearch: { status: 200, hits: jobs.length, totalHits, data: { jobs } },
  });
}

function detailPage(description: string | undefined): string {
  return page({
    jobDetail: {
      status: 200,
      hits: description === undefined ? 0 : 1,
      data: description === undefined ? {} : { job: { description, postingStatus: "" } },
    },
  });
}

const ok = (bodyText: string, url = ""): FetchResponse => ({
  statusCode: 200,
  finalUrl: url,
  bodyText,
});

class RouteFetcher implements Fetcher {
  readonly calls: string[] = [];
  constructor(private readonly routes: Record<string, FetchResponse>) {}
  async fetch(url: string): Promise<FetchResponse> {
    this.calls.push(url);
    return this.routes[url] ?? { statusCode: 410, finalUrl: url, bodyText: detailPage(undefined) };
  }
}

const search = (from: number) => `${BASE}search-results?from=${from}&s=1`;

describe("detectPhenomSite", () => {
  it("reads the base URL from the page config, on the page's own host only", () => {
    expect(detectPhenomSite(page({}), "https://careers.example.com/us/en/home")).toBe(BASE);
    expect(
      detectPhenomSite(
        page({}, { baseUrl: "https://careers.example.com/us/en" }),
        "https://careers.example.com/",
      ),
    ).toBe(BASE);
    expect(detectPhenomSite(page({}), "https://other.example/us/en/")).toBeNull();
    expect(detectPhenomSite(page({}, { baseUrl: "http://careers.example.com/" }), BASE)).toBeNull();
    expect(detectPhenomSite(page({}, { baseUrl: "not a url" }), BASE)).toBeNull();
    expect(detectPhenomSite("<html>no phenom here</html>", BASE)).toBeNull();
    expect(detectPhenomSite("var phApp = phApp || {broken", BASE)).toBeNull();
  });

  it("drops a query or fragment from the base", () => {
    expect(
      detectPhenomSite(
        page({}, { baseUrl: "https://careers.example.com/us/en?locale=en_US#top" }),
        BASE,
      ),
    ).toBe(BASE);
  });
});

describe("phenomJobUrl", () => {
  it("builds the job page from id and title, never with 'apply' in the path", () => {
    expect(phenomSlug("Associate Veterinarian - Roanoke, VA")).toBe(
      "Associate-Veterinarian-Roanoke-VA",
    );
    expect(phenomSlug("!!!")).toBe("job");
    expect(phenomJobUrl(BASE, { jobId: "R-1", title: "Area Manager" })).toBe(
      `${BASE}job/R-1/Area-Manager`,
    );
    expect(phenomJobUrl(BASE, { jobId: "R-2", title: "apply today: tech" })).toBe(
      `${BASE}job/R-2/job`,
    );
    expect(phenomJobUrl(BASE, { jobId: "R-3", title: "Apply Now" })).toBe(`${BASE}job/R-3/job`);
  });
});

describe("PhenomConnector", () => {
  const connector = new PhenomConnector({ sleep: async () => {} });
  const now = () => new Date("2026-12-06T00:00:00Z");

  it("pages through search results and reads each job's description", async () => {
    const fetcher = new RouteFetcher({
      [search(0)]: ok(
        searchPage(
          [
            ...Array.from({ length: 9 }, (_, i) => job(`R-${i}`, `Role ${i}`)),
            { title: "missing id" },
          ],
          12,
        ),
      ),
      [search(10)]: ok(searchPage([job("R-10", "Vet Tech"), job("R-0", "Role 0")], 12)),
      [`${BASE}job/R-10/Vet-Tech`]: ok(detailPage("<p>Full description</p>")),
    });
    const result = await connector.fetchPostings(BASE, fetcher, { now });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // 9 + 1 new (the duplicate R-0 and the job without an id are dropped); stopped at totalHits.
    expect(result.postings).toHaveLength(10);
    expect(fetcher.calls).not.toContain(search(20));
    const tech = result.postings.find((p) => p.title === "Vet Tech");
    expect(tech).toMatchObject({
      company: "careers.example.com",
      source: "phenom",
      url: `${BASE}job/R-10/Vet-Tech`,
      description: "<p>Full description</p>",
      location: "Belton, Missouri, United States of America",
      postedAt: new Date("2026-11-09T00:00:00Z"),
    });
    // A job page that can't be read falls back to the list's teaser and skills.
    const other = result.postings.find((p) => p.title === "Role 1");
    expect(other?.description).toContain("Teaser for Role 1");
    expect(other?.description).toContain("Skills: patient care, radiography");
  });

  it("stops on an empty page, and skips a later page that fails", async () => {
    const empty = new RouteFetcher({
      [search(0)]: ok(searchPage([job("A", "A role", { postedDate: "garbage" })], 50)),
      [search(10)]: ok(searchPage([], 50)),
    });
    const a = await connector.fetchPostings(BASE, empty, { now });
    expect(a.ok && a.postings.map((p) => p.title)).toEqual(["A role"]);
    expect(a.ok && a.postings[0]?.postedAt).toBeUndefined();

    const failing = new RouteFetcher({
      [search(0)]: ok(
        searchPage(
          Array.from({ length: 10 }, (_, i) =>
            job(`J${i}`, `Job ${i}`, { cityStateCountry: undefined }),
          ),
          30,
        ),
      ),
      [search(10)]: { statusCode: 500, finalUrl: "", bodyText: "" },
      [search(20)]: ok(searchPage([job("K", "Kept after the gap")], 21)),
    });
    const b = await connector.fetchPostings(BASE, failing, { now });
    // The failed page is skipped, not the end of the list.
    expect(b.ok && b.postings).toHaveLength(11);
    expect(b.ok && b.partial).toBe("1 search page failed (unexpected status 500)");
    expect(a.ok && a.partial).toBeUndefined();
    expect(b.ok && b.postings[0]?.location).toBe("Belton, MO");
  });

  it("stops when a page adds no new jobs (a site that ignores `from`)", async () => {
    const same = ok(searchPage([job("R-1", "Vet Tech")], 999));
    const fetcher: RouteFetcher = new RouteFetcher({});
    fetcher.fetch = async (url: string) => {
      fetcher.calls.push(url);
      return url.includes("search-results") ? same : ok(detailPage("<p>x</p>"));
    };
    const result = await connector.fetchPostings(BASE, fetcher, { now });
    expect(result.ok && result.postings).toHaveLength(1);
    // The first page, then three pages in a row with nothing new.
    expect(fetcher.calls.filter((u) => u.includes("search-results"))).toHaveLength(4);
    expect(result.ok && result.partial).toBe("stopped after 4 of 100 search pages");
  });

  it("says so when it hits the page limit", async () => {
    const fetcher = new RouteFetcher({});
    fetcher.fetch = async (url: string) => {
      const from = Number(new URL(url).searchParams.get("from") ?? "-1");
      if (from >= 0) return ok(searchPage([job(`R-${from}`, `Role ${from}`)], 1_000_000));
      return { statusCode: 404, finalUrl: url, bodyText: "" };
    };
    const result = await connector.fetchPostings(BASE, fetcher, { now });
    expect(result.ok && result.postings).toHaveLength(300);
    expect(result.ok && result.partial).toBe("stopped after 300 search pages");
  });

  it("names postings after the lead's company and caps job-page fetches per scan", async () => {
    const all = Array.from({ length: 205 }, (_, i) => job(`R-${i}`, `Role ${i}`));
    const fetcher = new RouteFetcher({});
    fetcher.fetch = async (url: string) => {
      fetcher.calls.push(url);
      const from = Number(new URL(url).searchParams.get("from") ?? "-1");
      if (from >= 0) return ok(searchPage(all.slice(from, from + 10), all.length));
      return ok(detailPage("<p>Full</p>"));
    };
    const result = await connector.fetchPostings(BASE, fetcher, {
      now,
      companyName: " Acme Vets ",
    });
    expect(result.ok && result.postings).toHaveLength(205);
    expect(fetcher.calls.filter((u) => u.includes("/job/"))).toHaveLength(200);
    if (!result.ok) return;
    expect(result.postings[0]?.company).toBe("Acme Vets");
    expect(result.postings.filter((p) => p.description === "<p>Full</p>")).toHaveLength(200);
  });

  it("stops paging at the scan's deadline and returns what it read, flagged partial", async () => {
    const fetcher = new RouteFetcher({});
    fetcher.fetch = async (url: string) => {
      fetcher.calls.push(url);
      const from = Number(new URL(url).searchParams.get("from") ?? "-1");
      if (from >= 0) return ok(searchPage([job(`R-${from}`, `Role ${from}`)], 1_000_000));
      return ok(detailPage("<p>Full</p>"));
    };
    // The deadline passes once three search pages have been requested.
    const pastDeadline = () =>
      fetcher.calls.filter((u) => u.includes("search-results")).length >= 3;
    const result = await connector.fetchPostings(BASE, fetcher, { now, pastDeadline });
    if (!result.ok) throw new Error(result.warning);
    expect(result.postings).toHaveLength(3);
    expect(result.partial).toBe("stopped at the scan's time budget");
    expect(result.timedOut).toBe(true);
    // No sitemap read and no job pages once the deadline has passed.
    expect(fetcher.calls).toHaveLength(3);
    expect(result.postings[0]?.description).toContain("Teaser for Role 0");
  });

  it("skips job pages once the deadline passes mid-fetch", async () => {
    const jobs = Array.from({ length: 6 }, (_, i) => job(`R-${i}`, `Role ${i}`));
    const fetcher = new RouteFetcher({
      [search(0)]: ok(searchPage(jobs, 6)),
      ...Object.fromEntries(
        jobs.map((j) => [
          `${BASE}job/${j.jobId}/${j.title.replace(" ", "-")}`,
          ok(detailPage("<p>Full</p>")),
        ]),
      ),
    });
    let detailBudget = 2;
    const pastDeadline = () => {
      const pages = fetcher.calls.filter((u) => u.includes("/job/")).length;
      return pages >= detailBudget;
    };
    const cut = await connector.fetchPostings(BASE, fetcher, { now, pastDeadline });
    if (!cut.ok) throw new Error(cut.warning);
    expect(cut.postings).toHaveLength(6);
    expect(fetcher.calls.filter((u) => u.includes("/job/"))).toHaveLength(2);
    expect(cut.postings.filter((p) => p.description === "<p>Full</p>")).toHaveLength(2);
    expect(cut.partial).toBe("stopped at the scan's time budget");
    // Every listed job is still posted, so the scan isn't truncated by this.
    expect(cut.timedOut).toBeUndefined();

    // Without a deadline in reach, the same site is read whole and nothing is flagged.
    detailBudget = Number.POSITIVE_INFINITY;
    const whole = await connector.fetchPostings(BASE, fetcher, { now, pastDeadline });
    if (!whole.ok) throw new Error(whole.warning);
    expect(whole.partial).toBeUndefined();
    expect(whole.timedOut).toBeUndefined();
  });

  it("reads jobs whose optional fields are null", async () => {
    const fetcher = new RouteFetcher({
      [search(0)]: ok(
        searchPage(
          [
            job("N-1", "Null Fields", {
              location: null,
              cityStateCountry: null,
              postedDate: null,
              descriptionTeaser: null,
              ml_skills: null,
            }),
          ],
          1,
        ),
      ),
      [`${BASE}job/N-1/Null-Fields`]: ok(
        page({ jobDetail: { data: { job: { description: null } } } }),
      ),
    });
    const result = await connector.fetchPostings(BASE, fetcher, { now });
    expect(result.ok && result.postings.map((p) => [p.title, p.location])).toEqual([
      ["Null Fields", undefined],
    ]);
  });

  describe("with a sitemap", () => {
    const sitemap = (ids: string[]) =>
      `<?xml version="1.0"?><urlset>${ids
        .map((id) => `<url><loc>${BASE}job/${id}/Some-Title</loc></url>`)
        .join("")}<url><loc>${BASE}c/other-jobs</loc></url></urlset>`;
    const fullDetail = (id: string, title: string) =>
      ok(
        page({
          jobDetail: {
            data: { job: { ...job(id, title), description: `<p>${title} full</p>` } },
          },
        }),
      );

    it("fetches the jobs the search pages skipped, and skips closed ones", async () => {
      const fetcher = new RouteFetcher({
        [search(0)]: ok(searchPage([job("A", "Alpha")], 1)),
        [`${BASE}sitemap.xml`]: ok(sitemap(["A", "B", "C"])),
        [`${BASE}job/B/job`]: fullDetail("B", "Beta"),
        // C answers 410 (the fetcher's default): closed, so not reported missing.
      });
      const result = await connector.fetchPostings(BASE, fetcher, { now });
      expect(result.ok && result.postings.map((p) => [p.title, p.url, p.description])).toEqual([
        [
          "Alpha",
          `${BASE}job/A/Alpha`,
          'Alpha — Belton, Missouri, United States of America\nTeaser for Alpha with {braces} and "quotes"\nSkills: patient care, radiography',
        ],
        ["Beta", `${BASE}job/B/Beta`, "<p>Beta full</p>"],
      ]);
      expect(result.ok && result.partial).toBeUndefined();
    });

    it("re-pages while that's cheaper, and reports jobs it still couldn't read", async () => {
      let pass = 0;
      const fetcher = new RouteFetcher({});
      fetcher.fetch = async (url: string) => {
        fetcher.calls.push(url);
        if (url === search(0)) {
          pass += 1;
          // Each pass shows a different slice, like the live sites' shifting order.
          return ok(searchPage([job(`P${pass}`, `Pass ${pass}`)], 1));
        }
        if (url === `${BASE}sitemap_index.xml`) {
          return ok(
            `<sitemapindex><sitemap><loc>${BASE}sitemap1.xml</loc></sitemap><sitemap><loc>https://elsewhere.example/s.xml</loc></sitemap></sitemapindex>`,
          );
        }
        if (url === `${BASE}sitemap1.xml`) {
          return ok(sitemap(["P1", "P2", "P3", "Q%201", "Q2", "Q3"]));
        }
        if (url.includes("/job/Q")) return { statusCode: 500, finalUrl: url, bodyText: "" };
        return { statusCode: 404, finalUrl: url, bodyText: "" };
      };
      const result = await connector.fetchPostings(BASE, fetcher, { now });
      expect(result.ok && result.postings.map((p) => p.title)).toEqual([
        "Pass 1",
        "Pass 2",
        "Pass 3",
      ]);
      expect(pass).toBe(3);
      expect(fetcher.calls).not.toContain("https://elsewhere.example/s.xml");
      expect(fetcher.calls).toContain(`${BASE}job/Q%201/job`);
      expect(result.ok && result.partial).toBe("3 of the sitemap's 6 jobs weren't read this scan");
    });

    it("counts what the sitemap says is missing when search pages fail", async () => {
      const fetcher = new RouteFetcher({
        [search(0)]: ok(searchPage([job("A", "Alpha")], 40)),
        [`${BASE}sitemap.xml`]: ok(sitemap(["A", "Z"])),
        [`${BASE}job/Z/job`]: { statusCode: 500, finalUrl: "", bodyText: "" },
      });
      const result = await connector.fetchPostings(BASE, fetcher, { now });
      expect(result.ok && result.partial).toBe(
        "1 of the sitemap's 2 jobs weren't read this scan (3 search pages failed (unexpected status 410))",
      );
    });

    it("stops re-paging when a pass finds nothing new (closed jobs the sitemap still lists)", async () => {
      const fetcher = new RouteFetcher({
        [search(0)]: ok(searchPage([job("A", "Alpha")], 1)),
        [`${BASE}sitemap.xml`]: ok(sitemap(["A", "X", "Y"])),
        // X and Y answer 410 (the fetcher's default): closed.
      });
      const result = await connector.fetchPostings(BASE, fetcher, { now });
      expect(fetcher.calls.filter((url) => url === search(0))).toHaveLength(2);
      expect(result.ok && result.postings.map((p) => p.title)).toEqual(["Alpha"]);
      expect(result.ok && result.partial).toBeUndefined();
    });

    it("doesn't trust a sitemap index with more files than it reads", async () => {
      const children = Array.from(
        { length: 21 },
        (_, i) => `<sitemap><loc>${BASE}sitemap${i}.xml</loc></sitemap>`,
      ).join("");
      const fetcher = new RouteFetcher({
        [search(0)]: ok(searchPage([job("A", "Alpha")], 1)),
        [`${BASE}sitemap.xml`]: ok(`<sitemapindex>${children}</sitemapindex>`),
      });
      const result = await connector.fetchPostings(BASE, fetcher, { now });
      expect(result.ok && result.postings).toHaveLength(1);
      expect(fetcher.calls).not.toContain(`${BASE}sitemap0.xml`);
    });

    it("tries the sitemap index when sitemap.xml lists no jobs", async () => {
      const fetcher = new RouteFetcher({
        [search(0)]: ok(searchPage([job("A", "Alpha")], 1)),
        [`${BASE}sitemap.xml`]: ok(sitemap([])),
        [`${BASE}sitemap_index.xml`]: ok(sitemap(["A", "B"])),
        [`${BASE}job/B/job`]: fullDetail("B", "Beta"),
      });
      const result = await connector.fetchPostings(BASE, fetcher, { now });
      expect(result.ok && result.postings.map((p) => p.title)).toEqual(["Alpha", "Beta"]);
    });

    it("ignores a sitemap index whose child can't be read", async () => {
      const fetcher = new RouteFetcher({
        [search(0)]: ok(searchPage([job("A", "Alpha")], 1)),
        [`${BASE}sitemap.xml`]: ok(
          `<sitemapindex><sitemap><loc>${BASE}sitemap1.xml</loc></sitemap></sitemapindex>`,
        ),
      });
      const result = await connector.fetchPostings(BASE, fetcher, { now });
      expect(result.ok && result.postings).toHaveLength(1);
      expect(result.ok && result.partial).toBeUndefined();
      expect(fetcher.calls).not.toContain(`${BASE}sitemap_index.xml`);
    });
  });

  it("retries a search page whose connection drops", async () => {
    let drops = 1;
    const fetcher = new RouteFetcher({
      [search(0)]: ok(searchPage([job("A", "Alpha")], 1)),
    });
    const inner = fetcher.fetch.bind(fetcher);
    fetcher.fetch = async (url: string) => {
      if (url === search(0) && drops > 0) {
        drops -= 1;
        throw new Error("fetch failed");
      }
      return inner(url);
    };
    const result = await connector.fetchPostings(BASE, fetcher, { now });
    expect(result.ok && result.postings.map((p) => p.title)).toEqual(["Alpha"]);
  });

  it("warns when the first page can't be read", async () => {
    const down = new RouteFetcher({ [search(0)]: { statusCode: 503, finalUrl: "", bodyText: "" } });
    expect(await connector.fetchPostings(BASE, down)).toMatchObject({
      ok: false,
      warning: "unexpected status 503",
    });
    const notPhenom = new RouteFetcher({ [search(0)]: ok("<html></html>") });
    expect(await connector.fetchPostings(BASE, notPhenom)).toEqual({
      ok: false,
      warning: "page had no Phenom job data (phApp.ddo)",
    });
    const throwing: Fetcher = {
      fetch: () => Promise.reject(new Error("boom")),
    };
    expect(await connector.fetchPostings(BASE, throwing)).toEqual({
      ok: false,
      warning: "request failed: boom",
    });
    expect(await connector.fetchPostings("not a url", throwing)).toMatchObject({ ok: false });
  });

  it("reuses cached descriptions for unchanged jobs", async () => {
    const routes = {
      [search(0)]: ok(searchPage([job("R-1", "Vet Tech")], 1)),
      [`${BASE}job/R-1/Vet-Tech`]: ok(detailPage("<p>Fresh</p>")),
    };
    const cache = new MemoryDescriptionCache();
    const first = new RouteFetcher(routes);
    await connector.fetchPostings(BASE, first, { now, descriptionCache: cache });
    expect(first.calls).toContain(`${BASE}job/R-1/Vet-Tech`);

    const second = new RouteFetcher(routes);
    const again = await connector.fetchPostings(BASE, second, { now, descriptionCache: cache });
    expect(second.calls.filter((u) => u.includes("/job/"))).toEqual([]);
    expect(again.ok && again.postings[0]?.description).toBe("<p>Fresh</p>");
  });

  it("degrades when the description cache errors", async () => {
    const broken = {
      getDescriptions: () => Promise.reject(new Error("db down")),
      putDescriptions: () => Promise.reject(new Error("db down")),
    };
    const fetcher = new RouteFetcher({
      [search(0)]: ok(searchPage([job("R-1", "Vet Tech")], 1)),
      [`${BASE}job/R-1/Vet-Tech`]: ok(detailPage("<p>Fresh</p>")),
    });
    const result = await connector.fetchPostings(BASE, fetcher, {
      now,
      descriptionCache: broken,
    });
    expect(result.ok && result.postings[0]?.description).toBe("<p>Fresh</p>");
  });
});

describe("probePhenomSite", () => {
  it("returns the site base for a Phenom page, else null", async () => {
    const fetcher = new RouteFetcher({
      "https://jobs.example.org/": ok(
        page({}, { baseUrl: "https://careers.example.com/us/en/" }),
        BASE,
      ),
      "https://plain.example.org/": ok("<html></html>"),
    });
    expect(await probePhenomSite("https://jobs.example.org/", fetcher)).toBe(BASE);
    expect(await probePhenomSite("https://plain.example.org/", fetcher)).toBeNull();
    expect(await probePhenomSite("https://gone.example.org/", fetcher)).toBeNull();
    const throwing: Fetcher = { fetch: () => Promise.reject(new Error("dns")) };
    expect(await probePhenomSite("https://x.example.org/", throwing)).toBeNull();
  });
});
