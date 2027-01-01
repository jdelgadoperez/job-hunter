import { MemoryDescriptionCache } from "@app/discovery/description-cache";
import type { Fetcher, FetchInit, FetchResponse } from "@app/net/fetcher";
import { describe, expect, it } from "vitest";
import { IDENTIFYING_USER_AGENT } from "../robots";
import {
  careersScope,
  decodeCachedPage,
  encodeCachedPage,
  SitemapJobsConnector,
} from "./sitemap-jobs";

const ORIGIN = "https://acme.example";
const CAREERS = `${ORIGIN}/careers`;
const now = () => new Date("2026-12-10T00:00:00Z");

function jobPage(title: string, extra: Record<string, unknown> = {}): string {
  const node = {
    "@context": "https://schema.org",
    "@type": "JobPosting",
    title,
    description: `<p>${title} description</p>`,
    datePosted: "2026-12-01",
    hiringOrganization: { "@type": "Organization", name: "Acme Inc" },
    jobLocation: {
      "@type": "Place",
      address: { addressLocality: "Austin", addressRegion: "TX", addressCountry: "US" },
    },
    ...extra,
  };
  return `<html><head><script type="application/ld+json">${JSON.stringify(node)}</script></head></html>`;
}

const urlset = (urls: { loc: string; lastmod?: string }[]) =>
  `<urlset>${urls
    .map(
      (u) => `<url><loc>${u.loc}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ""}</url>`,
    )
    .join("")}</urlset>`;

const ok = (bodyText: string): FetchResponse => ({ statusCode: 200, finalUrl: "", bodyText });
const status = (statusCode: number, bodyText = ""): FetchResponse => ({
  statusCode,
  finalUrl: "",
  bodyText,
});

class SiteFetcher implements Fetcher {
  readonly calls: string[] = [];
  readonly agents: (string | undefined)[] = [];
  constructor(private readonly routes: Record<string, FetchResponse>) {}
  async fetch(url: string, init?: FetchInit): Promise<FetchResponse> {
    this.calls.push(url);
    this.agents.push(init?.headers?.["user-agent"]);
    return this.routes[url] ?? status(404);
  }
}

function connector() {
  const waits: number[] = [];
  let clockMs = 0;
  const instance = new SitemapJobsConnector({
    sleep: async (ms) => {
      waits.push(ms);
      clockMs += ms;
    },
    clock: () => clockMs,
  });
  return { instance, waits };
}

const page = (html = "") => ({ html, finalUrl: CAREERS });

describe("careersScope", () => {
  it("is the directory the careers page sits in", () => {
    expect(careersScope(new URL("https://a.example/careers"))).toBe("/careers/");
    expect(careersScope(new URL("https://a.example/careers/"))).toBe("/careers/");
    expect(careersScope(new URL("https://a.example/careers/index.html"))).toBe("/careers/");
    expect(careersScope(new URL("https://a.example/"))).toBe("/");
  });
});

describe("cached pages", () => {
  it("round-trip the mapped posting, and reject anything else", () => {
    const data = {
      title: "Engineer",
      description: "d",
      location: "Austin",
      remote: false,
      postedAt: new Date("2026-12-01T00:00:00Z"),
      validThrough: new Date("2027-01-01T00:00:00Z"),
    };
    expect(decodeCachedPage(encodeCachedPage(data))).toEqual(data);
    expect(decodeCachedPage(encodeCachedPage({ none: true }))).toEqual({ none: true });
    expect(decodeCachedPage("<p>a plain Workday description</p>")).toBeUndefined();
    expect(decodeCachedPage("job-hunter:jobposting:v1:{broken")).toBeUndefined();
  });
});

describe("SitemapJobsConnector", () => {
  it("reads robots.txt first, then the sitemap's job pages under the careers path", async () => {
    const fetcher = new SiteFetcher({
      [`${ORIGIN}/robots.txt`]: ok(
        `User-agent: *\nDisallow: /careers/internal\nSitemap: ${ORIGIN}/jobs-sitemap.xml`,
      ),
      [`${ORIGIN}/jobs-sitemap.xml`]: ok(
        urlset([
          { loc: `${ORIGIN}/careers/engineer`, lastmod: "2026-12-01" },
          { loc: `${ORIGIN}/careers/internal/secret` },
          { loc: `${ORIGIN}/blog/hello` },
          { loc: "https://elsewhere.example/careers/x" },
          { loc: `${ORIGIN}/careers/designer` },
          { loc: CAREERS },
        ]),
      ),
      [`${ORIGIN}/careers/engineer`]: ok(jobPage("Engineer")),
      [`${ORIGIN}/careers/designer`]: ok(
        jobPage("Designer", {
          jobLocationType: "TELECOMMUTE",
          jobLocation: undefined,
          applicantLocationRequirements: { "@type": "Country", name: "USA" },
        }),
      ),
    });
    const { instance, waits } = connector();
    const result = await instance.fetchPostings(page(), fetcher, { now, companyName: "Acme" });
    if (!result.ok) throw new Error(result.warning);

    expect(fetcher.calls).toEqual([
      `${ORIGIN}/robots.txt`,
      `${ORIGIN}/jobs-sitemap.xml`,
      `${ORIGIN}/careers/engineer`,
      `${ORIGIN}/careers/designer`,
    ]);
    expect(new Set(fetcher.agents)).toEqual(new Set([IDENTIFYING_USER_AGENT]));
    // One second between requests to the site.
    expect(waits).toEqual([1_000, 1_000, 1_000]);
    expect(result.partial).toBeUndefined();
    expect(result.postings.map((p) => [p.title, p.location, p.remote, p.source])).toEqual([
      ["Engineer", "Austin, TX, US", undefined, "sitemap"],
      ["Designer", "Remote (USA)", true, "sitemap"],
    ]);
    expect(result.postings[0]).toMatchObject({
      company: "Acme",
      url: `${ORIGIN}/careers/engineer`,
      description: "<p>Engineer description</p>",
      postedAt: new Date("2026-12-01T00:00:00Z"),
    });
  });

  it("honors a Crawl-delay longer than its own spacing", async () => {
    const fetcher = new SiteFetcher({
      [`${ORIGIN}/robots.txt`]: ok("User-agent: *\nCrawl-delay: 4"),
      [`${ORIGIN}/sitemap.xml`]: ok(urlset([{ loc: `${ORIGIN}/careers/1` }])),
      [`${ORIGIN}/careers/1`]: ok(jobPage("One")),
    });
    const { instance, waits } = connector();
    await instance.fetchPostings(page(), fetcher, { now });
    expect(waits).toEqual([4_000, 4_000]);
  });

  it("doesn't read a site whose robots.txt disallows the careers page", async () => {
    const fetcher = new SiteFetcher({
      [`${ORIGIN}/robots.txt`]: ok("User-agent: *\nDisallow: /"),
    });
    const result = await connector().instance.fetchPostings(page(), fetcher, { now });
    expect(result).toEqual({
      ok: false,
      warning: "robots.txt disallows the careers page; not read",
      closed: true,
    });
    expect(fetcher.calls).toEqual([`${ORIGIN}/robots.txt`]);
  });

  it("stops at a block or challenge with a warning, and never retries it", async () => {
    const blocked = new SiteFetcher({ [`${ORIGIN}/robots.txt`]: status(403) });
    expect(await connector().instance.fetchPostings(page(), blocked, { now })).toEqual({
      ok: false,
      warning: "robots.txt answered 403; site not read",
      closed: true,
    });
    expect(blocked.calls).toHaveLength(1);

    const challenged = new SiteFetcher({
      [`${ORIGIN}/robots.txt`]: ok(""),
      [`${ORIGIN}/sitemap.xml`]: ok(
        urlset([{ loc: `${ORIGIN}/careers/1` }, { loc: `${ORIGIN}/careers/2` }]),
      ),
      [`${ORIGIN}/careers/1`]: ok(jobPage("One")),
      [`${ORIGIN}/careers/2`]: status(503, "<title>Just a moment...</title>"),
    });
    const cut = await connector().instance.fetchPostings(page(), challenged, { now });
    if (!cut.ok) throw new Error(cut.warning);
    expect(cut.postings.map((p) => p.title)).toEqual(["One"]);
    expect(cut.partial).toBe("site answered 503; stopped reading job pages");

    // A robots.txt that's down (5xx) means the site isn't read.
    const down = new SiteFetcher({ [`${ORIGIN}/robots.txt`]: status(500) });
    const result = await connector().instance.fetchPostings(page(), down, { now });
    expect(result.ok).toBe(false);
  });

  it("skips job pages whose lastmod hasn't changed, using the cached posting", async () => {
    const cache = new MemoryDescriptionCache();
    const routes: Record<string, FetchResponse> = {
      [`${ORIGIN}/robots.txt`]: status(404),
      [`${ORIGIN}/sitemap.xml`]: ok(
        urlset([
          { loc: `${ORIGIN}/careers/1`, lastmod: "2026-12-01" },
          { loc: `${ORIGIN}/careers/2`, lastmod: "2026-12-01" },
        ]),
      ),
      [`${ORIGIN}/careers/1`]: ok(jobPage("One")),
      [`${ORIGIN}/careers/2`]: ok(jobPage("Two")),
    };
    const first = new SiteFetcher(routes);
    await connector().instance.fetchPostings(page(), first, { now, descriptionCache: cache });
    expect(first.calls.filter((u) => u.includes("/careers/"))).toHaveLength(2);
    // Postgres text columns reject NUL, so one would keep the hosted cache from saving anything.
    for (const entry of cache.entries.values()) expect(entry.fingerprint).not.toContain("\0");

    // Job 2 changed; job 1 didn't.
    routes[`${ORIGIN}/sitemap.xml`] = ok(
      urlset([
        { loc: `${ORIGIN}/careers/1`, lastmod: "2026-12-01" },
        { loc: `${ORIGIN}/careers/2`, lastmod: "2026-12-05" },
      ]),
    );
    routes[`${ORIGIN}/careers/2`] = ok(jobPage("Two, retitled"));
    const second = new SiteFetcher(routes);
    const result = await connector().instance.fetchPostings(page(), second, {
      now,
      descriptionCache: cache,
    });
    expect(second.calls.filter((u) => u.includes("/careers/"))).toEqual([`${ORIGIN}/careers/2`]);
    expect(result.ok && result.postings.map((p) => p.title)).toEqual(["One", "Two, retitled"]);
  });

  it("drops a removed job page even when its cached copy is due for a refresh", async () => {
    const cache = new MemoryDescriptionCache();
    const routes: Record<string, FetchResponse> = {
      [`${ORIGIN}/robots.txt`]: status(404),
      [`${ORIGIN}/sitemap.xml`]: ok(
        urlset([{ loc: `${ORIGIN}/careers/1`, lastmod: "2026-12-01" }]),
      ),
      [`${ORIGIN}/careers/1`]: ok(jobPage("One")),
    };
    await connector().instance.fetchPostings(page(), new SiteFetcher(routes), {
      now,
      descriptionCache: cache,
    });
    // Its lastmod changes, so it's refetched, and now it's gone.
    routes[`${ORIGIN}/sitemap.xml`] = ok(
      urlset([{ loc: `${ORIGIN}/careers/1`, lastmod: "2026-12-05" }]),
    );
    routes[`${ORIGIN}/careers/1`] = status(410);
    const result = await connector().instance.fetchPostings(page(), new SiteFetcher(routes), {
      now,
      descriptionCache: cache,
    });
    expect(result.ok && result.postings).toEqual([]);

    // A later scan that hits the page cap before reaching it doesn't bring the old copy back.
    const newer = Array.from({ length: 50 }, (_, i) => ({ loc: `${ORIGIN}/careers/new-${i}` }));
    for (const { loc } of newer) routes[loc] = ok(jobPage(`New ${loc.split("-").at(-1)}`));
    routes[`${ORIGIN}/sitemap.xml`] = ok(
      urlset([...newer, { loc: `${ORIGIN}/careers/1`, lastmod: "2026-12-09" }]),
    );
    const later = await connector().instance.fetchPostings(page(), new SiteFetcher(routes), {
      now,
      descriptionCache: cache,
    });
    expect(later.ok && later.partial).toBe("1 job pages left for later scans");
    expect(later.ok && later.postings.map((p) => p.title)).not.toContain("One");
  });

  it("leaves out closed and removed jobs", async () => {
    const fetcher = new SiteFetcher({
      [`${ORIGIN}/robots.txt`]: status(404),
      [`${ORIGIN}/sitemap.xml`]: ok(
        urlset([
          { loc: `${ORIGIN}/careers/open` },
          { loc: `${ORIGIN}/careers/closed` },
          { loc: `${ORIGIN}/careers/removed` },
        ]),
      ),
      [`${ORIGIN}/careers/open`]: ok(jobPage("Open", { validThrough: "2027-01-01" })),
      [`${ORIGIN}/careers/closed`]: ok(jobPage("Closed", { validThrough: "2026-11-01" })),
      [`${ORIGIN}/careers/removed`]: status(410),
    });
    const result = await connector().instance.fetchPostings(page(), fetcher, { now });
    expect(result.ok && result.postings.map((p) => p.title)).toEqual(["Open"]);
  });

  it("drops empty tracking params, so one job keeps one URL", async () => {
    const fetcher = new SiteFetcher({
      [`${ORIGIN}/robots.txt`]: status(404),
      [`${ORIGIN}/sitemap.xml`]: ok(
        urlset([
          { loc: `${ORIGIN}/careers/1?ccuid=&amp;gh_src=` },
          { loc: `${ORIGIN}/careers/1` },
          { loc: `${ORIGIN}/careers/2?gh_jid=7&amp;src=` },
        ]),
      ),
      [`${ORIGIN}/careers/1`]: ok(jobPage("One")),
      [`${ORIGIN}/careers/2?gh_jid=7`]: ok(jobPage("Two")),
    });
    const result = await connector().instance.fetchPostings(page(), fetcher, { now });
    expect(result.ok && result.postings.map((p) => p.url)).toEqual([
      `${ORIGIN}/careers/1`,
      `${ORIGIN}/careers/2?gh_jid=7`,
    ]);
  });

  it("follows the careers page's job links when no sitemap lists any", async () => {
    const fetcher = new SiteFetcher({
      [`${ORIGIN}/robots.txt`]: status(404),
      [`${ORIGIN}/careers/42-engineer`]: ok(jobPage("Engineer")),
    });
    const html = `<a href="/careers/42-engineer">Engineer</a><a href="/careers/42-engineer#apply">again</a>
      <a href="https://other.example/careers/1">off-site</a><a href="/about">About</a><a href="mailto:x@y">m</a>`;
    const result = await connector().instance.fetchPostings(page(html), fetcher, { now });
    expect(result.ok && result.postings.map((p) => p.url)).toEqual([
      `${ORIGIN}/careers/42-engineer`,
    ]);
    expect(fetcher.calls).not.toContain("https://other.example/careers/1");
  });

  it("at the site root, only reads paths that name jobs", async () => {
    const fetcher = new SiteFetcher({
      [`${ORIGIN}/robots.txt`]: status(404),
      [`${ORIGIN}/sitemap.xml`]: ok(
        urlset([{ loc: `${ORIGIN}/about-us` }, { loc: `${ORIGIN}/jobs/7-nurse` }]),
      ),
      [`${ORIGIN}/jobs/7-nurse`]: ok(jobPage("Nurse")),
    });
    const result = await connector().instance.fetchPostings(
      { html: "", finalUrl: `${ORIGIN}/` },
      fetcher,
      { now },
    );
    expect(result.ok && result.postings.map((p) => p.title)).toEqual(["Nurse"]);
    expect(fetcher.calls).not.toContain(`${ORIGIN}/about-us`);
  });

  it("gives up on a site whose job pages carry no JobPosting data", async () => {
    const urls = Array.from({ length: 12 }, (_, i) => ({ loc: `${ORIGIN}/careers/${i}` }));
    const routes: Record<string, FetchResponse> = {
      [`${ORIGIN}/robots.txt`]: status(404),
      [`${ORIGIN}/sitemap.xml`]: ok(urlset(urls)),
    };
    for (const { loc } of urls) routes[loc] = ok("<html>no data</html>");
    const fetcher = new SiteFetcher(routes);
    const result = await connector().instance.fetchPostings(page(), fetcher, { now });
    expect(result).toEqual({
      ok: true,
      postings: [],
      partial: "job pages carry no JobPosting data",
    });
    expect(fetcher.calls.filter((u) => u.includes("/careers/"))).toHaveLength(5);
  });

  it("caps job pages per scan and says how many wait for later scans", async () => {
    const urls = Array.from({ length: 53 }, (_, i) => ({ loc: `${ORIGIN}/careers/${i}` }));
    const fetcher = new SiteFetcher({
      [`${ORIGIN}/robots.txt`]: status(404),
      [`${ORIGIN}/sitemap.xml`]: ok(urlset(urls)),
    });
    fetcher.fetch = async (url: string) => {
      fetcher.calls.push(url);
      if (url.endsWith("robots.txt")) return status(404);
      if (url.endsWith("sitemap.xml")) return ok(urlset(urls));
      return ok(jobPage(`Job ${url.split("/").at(-1)}`));
    };
    const result = await connector().instance.fetchPostings(page(), fetcher, { now });
    if (!result.ok) throw new Error(result.warning);
    expect(result.postings).toHaveLength(50);
    expect(result.partial).toBe("3 job pages left for later scans");
  });
});
