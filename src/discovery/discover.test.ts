import { normalizeCareersUrl } from "@app/domain/normalize";
import type { ScanProgressEvent } from "@app/domain/scan-progress";
import type { Fetcher, FetchResponse } from "@app/net/fetcher";
import { describe, expect, it } from "vitest";
import { makeCompanyId } from "./company-id";
import type { PageRenderer } from "./connectors/browser";
import { discover, emptyBoardNote, laneKey, noPostingsNote } from "./discover";
import { FakeSharedViewReader } from "./sources/airtable";
import { AirtableSource } from "./sources/airtable-source";
import type { LeadSource } from "./sources/types";

const SHARE_URL = "https://airtable.com/appX/shrX/tblX";
/** Careers-site requests without their politeness waits, so tests don't sleep. */
const QUICK = { sleep: async () => {} };

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Tracks how many fetch/render calls overlap so the test can assert the cap. */
class Gauge {
  active = 0;
  max = 0;
  async track<T>(fn: () => Promise<T>): Promise<T> {
    this.active += 1;
    this.max = Math.max(this.max, this.active);
    try {
      await sleep(5);
      return await fn();
    } finally {
      this.active -= 1;
    }
  }
}

function greenhouseFeed(token: string): string {
  return JSON.stringify({
    jobs: [
      {
        title: `Engineer at ${token}`,
        absolute_url: `https://boards.greenhouse.io/${token}/jobs/1`,
        content: "TypeScript role",
        location: { name: "Remote" },
      },
    ],
  });
}

/** Builds an Airtable readSharedViewData payload from a list of company → careers-URL pairs. */
function airtableData(companies: { name: string; url: string }[]): unknown {
  return {
    data: {
      table: {
        columns: [
          { id: "c1", name: "™" },
          { id: "c2", name: "Jobs Page" },
        ],
        rows: companies.map((c, i) => ({
          id: `rec${i}`,
          cellValuesByColumnId: { c1: c.name, c2: c.url },
        })),
      },
    },
  };
}

class GaugedFetcher implements Fetcher {
  constructor(
    private readonly routes: Record<string, string>,
    private readonly gauge: Gauge,
  ) {}
  async fetch(url: string): Promise<FetchResponse> {
    return this.gauge.track(async () => {
      const body = this.routes[url];
      return body === undefined
        ? { statusCode: 404, finalUrl: url, bodyText: "" }
        : { statusCode: 200, finalUrl: url, bodyText: body };
    });
  }
}

class GaugedRenderer implements PageRenderer {
  constructor(
    private readonly html: string,
    private readonly throwFor: string,
    private readonly gauge: Gauge,
  ) {}
  async render(url: string): Promise<string> {
    return this.gauge.track(async () => {
      if (url === this.throwFor) {
        throw new Error("render crashed");
      }
      return this.html;
    });
  }
}

const JSONLD_HTML = `<script type="application/ld+json">${JSON.stringify({
  "@type": "JobPosting",
  title: "Operations Lead",
  url: "https://initech.com/careers/ops",
  description: "Run the office.",
})}</script>`;

describe("discover", () => {
  it("aggregates ATS + browser postings, records per-company failures, and caps concurrency", async () => {
    const gauge = new Gauge();
    const reader = new FakeSharedViewReader(
      airtableData([
        { name: "Acme", url: "https://boards.greenhouse.io/acme" },
        { name: "Globex", url: "https://boards.greenhouse.io/globex" },
        { name: "Initech", url: "https://initech.com/careers" },
        { name: "Boom", url: "https://boom.com/careers" },
      ]),
    );
    const fetcher = new GaugedFetcher(
      {
        "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true": greenhouseFeed("acme"),
        "https://boards-api.greenhouse.io/v1/boards/globex/jobs?content=true":
          greenhouseFeed("globex"),
      },
      gauge,
    );
    const renderer = new GaugedRenderer(JSONLD_HTML, "https://boom.com/careers", gauge);

    const { postings, warnings } = await discover({
      pacing: QUICK,
      fetcher,
      renderer,
      sharedViewReader: reader,
      shareUrl: SHARE_URL,
      concurrency: 2,
      delayMs: 0,
      settings: { getSetting: () => undefined },
      sources: [new AirtableSource()],
    });

    const titles = postings.map((p) => p.title).sort();
    expect(titles).toEqual(["Engineer at acme", "Engineer at globex", "Operations Lead"]);

    // The crashing company surfaces as a warning, but the others still return postings.
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.source).toBe("Boom");

    // Each lane (Greenhouse, browser) stays within the cap of 2, and the lanes run side by side.
    expect(gauge.max).toBeLessThanOrEqual(4);
    expect(gauge.max).toBeGreaterThan(2);
  });

  it("caps the Workday lane at 2 while other board types keep running", async () => {
    const workday = Array.from({ length: 5 }, (_, i) => ({
      name: `Wd${i}`,
      url: `https://wd${i}.wd1.myworkdayjobs.com/Site`,
    }));
    const greenhouse = Array.from({ length: 4 }, (_, i) => ({
      name: `Gh${i}`,
      url: `https://boards.greenhouse.io/gh${i}`,
    }));
    const inFlight = { workday: 0, greenhouse: 0 };
    const peak = { workday: 0, greenhouse: 0, total: 0 };
    const fetcher: Fetcher = {
      async fetch(url) {
        const lane = url.includes("myworkdayjobs.com") ? "workday" : "greenhouse";
        inFlight[lane] += 1;
        peak[lane] = Math.max(peak[lane], inFlight[lane]);
        peak.total = Math.max(peak.total, inFlight.workday + inFlight.greenhouse);
        await sleep(10);
        inFlight[lane] -= 1;
        const body =
          lane === "workday"
            ? JSON.stringify({ total: 0, jobPostings: [] })
            : JSON.stringify({ jobs: [] });
        return { statusCode: 200, finalUrl: url, bodyText: body };
      },
    };

    const { warnings } = await discover({
      pacing: QUICK,
      fetcher,
      renderer: { render: async () => "" },
      sharedViewReader: new FakeSharedViewReader(airtableData([...workday, ...greenhouse])),
      shareUrl: SHARE_URL,
      concurrency: 4,
      delayMs: 0,
      settings: { getSetting: () => undefined },
      sources: [new AirtableSource()],
    });

    expect(warnings).toHaveLength(0);
    expect(peak.workday).toBe(2);
    expect(peak.greenhouse).toBe(4);
    // Greenhouse leads (listed after every Workday lead) ran alongside Workday, not behind it.
    expect(peak.total).toBe(6);
  });

  it("assigns each careers URL to its board type's lane", () => {
    expect(laneKey("https://acme.wd1.myworkdayjobs.com/Site")).toBe("workday");
    expect(laneKey("https://boards.greenhouse.io/acme")).toBe("greenhouse");
    expect(laneKey("https://acme.com/careers")).toBe("browser");
    expect(laneKey("https://www.linkedin.com/company/acme/jobs")).toBe("unscrapable");
  });

  it("routes a Phenom careers page to the Phenom connector instead of rendering it", async () => {
    const base = "https://careers.acme.example/us/en/";
    const html = (ddo: unknown) =>
      `<script>var phApp = phApp || ${JSON.stringify({ baseUrl: base })}; phApp.ddo = ${JSON.stringify(ddo)}; phApp.x = {};</script>`;
    const pages: Record<string, string> = {
      "https://careers.acme.example/": html({}),
      [`${base}search-results?from=0&s=1`]: html({
        eagerLoadRefineSearch: {
          totalHits: 20,
          data: { jobs: [{ jobId: "R1", title: "Vet Tech", location: "Remote" }] },
        },
      }),
      [`${base}job/R1/Vet-Tech`]: html({ jobDetail: { data: { job: { description: "Full" } } } }),
    };
    const fetcher: Fetcher = {
      fetch: async (url: string): Promise<FetchResponse> => {
        const bodyText = pages[url];
        return bodyText === undefined
          ? { statusCode: 404, finalUrl: url, bodyText: "" }
          : { statusCode: 200, finalUrl: url, bodyText };
      },
    };
    let rendered = 0;
    const { postings, warnings } = await discover({
      pacing: QUICK,
      fetcher,
      renderer: {
        render: async () => {
          rendered += 1;
          return "";
        },
      },
      sharedViewReader: new FakeSharedViewReader(
        airtableData([
          { name: "Acme", url: "https://careers.acme.example/" },
          { name: "Plain", url: "https://plain.example/careers" },
        ]),
      ),
      shareUrl: SHARE_URL,
      delayMs: 0,
      settings: { getSetting: () => undefined },
      sources: [new AirtableSource()],
    });
    // Later search pages failed and there's no sitemap, so the list is partial and the scan says so.
    // The plain page yields nothing from any reader, which is reported rather than silent.
    expect(warnings).toEqual([
      { source: "Plain", message: noPostingsNote(undefined) },
      { source: "Acme", message: "3 search pages failed (unexpected status 404)" },
    ]);
    expect(postings.map((p) => [p.source, p.title, p.company, p.description])).toEqual([
      ["phenom", "Vet Tech", "Acme", "Full"],
    ]);
    // Only the page that isn't Phenom was rendered.
    expect(rendered).toBe(1);
  });

  it("reads the board a careers page embeds or redirects to instead of rendering it", async () => {
    const pages: Record<string, FetchResponse> = {
      "https://embeds.example/careers": {
        statusCode: 200,
        finalUrl: "https://embeds.example/careers",
        bodyText: `<script src="https://boards.greenhouse.io/embed/job_board/js?for=embedco"></script>`,
      },
      "https://moved.example/jobs": {
        statusCode: 200,
        finalUrl: "https://boards.greenhouse.io/movedco",
        bodyText: "<html></html>",
      },
      "https://two.example/careers": {
        statusCode: 200,
        finalUrl: "https://two.example/careers",
        bodyText: `<a href="https://jobs.lever.co/one"></a><a href="https://jobs.lever.co/two"></a>`,
      },
      "https://boards-api.greenhouse.io/v1/boards/embedco/jobs?content=true": {
        statusCode: 200,
        finalUrl: "",
        bodyText: greenhouseFeed("embedco"),
      },
      "https://boards-api.greenhouse.io/v1/boards/movedco/jobs?content=true": {
        statusCode: 200,
        finalUrl: "",
        bodyText: greenhouseFeed("movedco"),
      },
      "https://empty.example/careers": {
        statusCode: 200,
        finalUrl: "https://empty.example/careers",
        bodyText: `<a href="https://jobs.lever.co/emptyco/old-job">Old</a>`,
      },
      "https://api.lever.co/v0/postings/emptyco?mode=json": {
        statusCode: 200,
        finalUrl: "",
        bodyText: "[]",
      },
      "https://rescued.example/careers": {
        statusCode: 200,
        finalUrl: "https://rescued.example/careers",
        bodyText: `<a href="https://jobs.lever.co/rescuedco">Jobs</a>`,
      },
      "https://broken.example/careers": {
        statusCode: 200,
        finalUrl: "https://broken.example/careers",
        bodyText: `<a href="https://jobs.lever.co/brokenco">Jobs</a>`,
      },
      "https://listed.example/careers": {
        statusCode: 200,
        finalUrl: "https://listed.example/careers",
        bodyText: `<a href="https://boards.greenhouse.io/listedco/jobs/1">Job</a>`,
      },
      "https://boards-api.greenhouse.io/v1/boards/listedco/jobs?content=true": {
        statusCode: 200,
        finalUrl: "",
        bodyText: greenhouseFeed("listedco"),
      },
    };
    const requested: string[] = [];
    const fetcher: Fetcher = {
      fetch: async (url: string): Promise<FetchResponse> => {
        requested.push(url);
        return pages[url] ?? { statusCode: 404, finalUrl: url, bodyText: "" };
      },
    };
    const rendered: string[] = [];
    const { postings, warnings } = await discover({
      pacing: QUICK,
      fetcher,
      renderer: {
        render: async (url) => {
          rendered.push(url);
          return url === "https://rescued.example/careers"
            ? `<script type="application/ld+json">${JSON.stringify({
                "@type": "JobPosting",
                title: "Rendered Role",
                url: "https://rescued.example/careers/1",
              })}</script>`
            : "";
        },
      },
      sharedViewReader: new FakeSharedViewReader(
        airtableData([
          { name: "Embed Co", url: "https://embeds.example/careers" },
          { name: "Moved Co", url: "https://moved.example/jobs" },
          { name: "Two Boards", url: "https://two.example/careers" },
          { name: "Gone", url: "https://gone.example/careers" },
          { name: "Empty Embed", url: "https://empty.example/careers" },
          { name: "Listed Co", url: "https://listed.example/careers" },
          { name: "Broken Embed", url: "https://broken.example/careers" },
          { name: "Rescued", url: "https://rescued.example/careers" },
          { name: "Listed Board", url: "https://boards.greenhouse.io/listedco" },
        ]),
      ),
      shareUrl: SHARE_URL,
      delayMs: 0,
      settings: { getSetting: () => undefined },
      sources: [new AirtableSource()],
    });
    // An embedded board that fails, on a page the render finds nothing on either, keeps its warning.
    // When the render finds jobs instead, the broken board is still reported.
    expect(warnings.map((w) => [w.source, w.message])).toEqual([
      ["Two Boards", noPostingsNote(undefined)],
      ["Gone", noPostingsNote(undefined)],
      ["Rescued", "embedded lever board failed: unexpected status 404"],
      ["Broken Embed", "unexpected status 404"],
    ]);
    // Named by the board, as when the directory lists the board itself; filed under the lead.
    expect(postings.map((p) => [p.source, p.title, p.company, p.companyId])).toEqual([
      [
        "greenhouse",
        "Engineer at embedco",
        "embedco",
        makeCompanyId("https://embeds.example/careers"),
      ],
      ["greenhouse", "Engineer at movedco", "movedco", makeCompanyId("https://moved.example/jobs")],
      ["browser", "Rendered Role", "Rescued", makeCompanyId("https://rescued.example/careers")],
      [
        "greenhouse",
        "Engineer at listedco",
        "listedco",
        makeCompanyId("https://boards.greenhouse.io/listedco"),
      ],
    ]);
    // A board the directory lists itself is crawled once, through that lead.
    expect(requested.filter((url) => url.includes("/boards/listedco/"))).toEqual([
      "https://boards-api.greenhouse.io/v1/boards/listedco/jobs?content=true",
    ]);
    // A page naming two boards, a page that didn't load, and a page whose board is empty, broken
    // or crawled through another lead still go to the browser (the broken one twice: it failed, so
    // the retry pass ran it again).
    expect(rendered.sort()).toEqual([
      "https://broken.example/careers",
      "https://broken.example/careers",
      "https://empty.example/careers",
      "https://gone.example/careers",
      "https://listed.example/careers",
      "https://rescued.example/careers",
      "https://two.example/careers",
    ]);
  });

  it("crawls a Phenom site once when several leads lead to it", async () => {
    const base = "https://careers.parent.example/us/en/";
    const html = (ddo: unknown) =>
      `<script>var phApp = phApp || ${JSON.stringify({ baseUrl: base })}; phApp.ddo = ${JSON.stringify(ddo)}; phApp.x = {};</script>`;
    const firstPage = `${base}search-results?from=0&s=1`;
    const pages: Record<string, string> = {
      "https://careers.parent.example/": html({}),
      "https://careers.parent.example/subsidiary": html({}),
      [firstPage]: html({
        eagerLoadRefineSearch: {
          totalHits: 1,
          data: { jobs: [{ jobId: "R1", title: "Vet Tech", location: "Remote" }] },
        },
      }),
      [`${base}job/R1/Vet-Tech`]: html({ jobDetail: { data: { job: { description: "Full" } } } }),
    };
    const fetched: string[] = [];
    const fetcher: Fetcher = {
      fetch: async (url: string): Promise<FetchResponse> => {
        fetched.push(url);
        const bodyText = pages[url];
        return bodyText === undefined
          ? { statusCode: 404, finalUrl: url, bodyText: "" }
          : { statusCode: 200, finalUrl: url, bodyText };
      },
    };
    const { postings, warnings } = await discover({
      pacing: QUICK,
      fetcher,
      renderer: { render: async () => "" },
      sharedViewReader: new FakeSharedViewReader(
        airtableData([
          { name: "Parent", url: "https://careers.parent.example/" },
          { name: "Subsidiary", url: "https://careers.parent.example/subsidiary" },
        ]),
      ),
      shareUrl: SHARE_URL,
      delayMs: 0,
      settings: { getSetting: () => undefined },
      sources: [new AirtableSource()],
    });
    expect(warnings).toEqual([]);
    expect(fetched.filter((url) => url === firstPage)).toHaveLength(1);
    // Filed under the later lead in directory order, whichever crawl finished first.
    expect(postings.map((p) => [p.title, p.company, p.companyId])).toEqual([
      ["Vet Tech", "Subsidiary", makeCompanyId("https://careers.parent.example/subsidiary")],
    ]);
  });

  it("shares a failed Phenom crawl with every lead and crawls the site again on retry", async () => {
    const base = "https://careers.parent.example/us/en/";
    const html = (ddo: unknown) =>
      `<script>var phApp = phApp || ${JSON.stringify({ baseUrl: base })}; phApp.ddo = ${JSON.stringify(ddo)}; phApp.x = {};</script>`;
    const firstPage = `${base}search-results?from=0&s=1`;
    let listCalls = 0;
    const fetcher: Fetcher = {
      fetch: async (url: string): Promise<FetchResponse> => {
        if (url === firstPage) {
          listCalls += 1;
          // The first crawl fails outright; the retry pass's crawl succeeds.
          if (listCalls === 1) return { statusCode: 404, finalUrl: url, bodyText: "" };
          const ddo = {
            eagerLoadRefineSearch: {
              totalHits: 1,
              data: { jobs: [{ jobId: "R1", title: "Vet Tech", location: "Remote" }] },
            },
          };
          return { statusCode: 200, finalUrl: url, bodyText: html(ddo) };
        }
        if (url.startsWith("https://careers.parent.example/") && !url.startsWith(base)) {
          return { statusCode: 200, finalUrl: url, bodyText: html({}) };
        }
        return { statusCode: 404, finalUrl: url, bodyText: "" };
      },
    };
    const progress: ScanProgressEvent[] = [];
    const { postings, warnings } = await discover({
      pacing: QUICK,
      onProgress: (event) => progress.push(event),
      fetcher,
      renderer: { render: async () => "" },
      sharedViewReader: new FakeSharedViewReader(
        airtableData([
          { name: "Parent", url: "https://careers.parent.example/" },
          { name: "Subsidiary", url: "https://careers.parent.example/subsidiary" },
        ]),
      ),
      shareUrl: SHARE_URL,
      delayMs: 0,
      settings: { getSetting: () => undefined },
      sources: [new AirtableSource()],
    });
    // Both leads failed the main pass (one shared crawl) and were retried; one crawl per pass.
    expect(progress.filter((e) => e.kind === "company")).toHaveLength(4);
    expect(listCalls).toBe(2);
    expect(warnings).toEqual([]);
    expect(postings.map((p) => [p.title, p.company])).toEqual([["Vet Tech", "Subsidiary"]]);
  });

  it("reuses a Phenom site's successful crawl when a lead reaches it on retry", async () => {
    const base = "https://careers.parent.example/us/en/";
    const html = (ddo: unknown) =>
      `<script>var phApp = phApp || ${JSON.stringify({ baseUrl: base })}; phApp.ddo = ${JSON.stringify(ddo)}; phApp.x = {};</script>`;
    const firstPage = `${base}search-results?from=0&s=1`;
    const late = "https://careers.parent.example/late";
    let listCalls = 0;
    let lateProbes = 0;
    const fetcher: Fetcher = {
      fetch: async (url: string): Promise<FetchResponse> => {
        if (url === firstPage) {
          listCalls += 1;
          const ddo = {
            eagerLoadRefineSearch: {
              totalHits: 1,
              data: { jobs: [{ jobId: "R1", title: "Vet Tech", location: "Remote" }] },
            },
          };
          return { statusCode: 200, finalUrl: url, bodyText: html(ddo) };
        }
        // The late lead's page isn't recognized the first time (so it's rendered, and that fails).
        if (url === late) lateProbes += 1;
        if (url === late && lateProbes === 1) {
          return { statusCode: 200, finalUrl: url, bodyText: "<html></html>" };
        }
        if (url.startsWith("https://careers.parent.example/") && !url.startsWith(base)) {
          return { statusCode: 200, finalUrl: url, bodyText: html({}) };
        }
        return { statusCode: 404, finalUrl: url, bodyText: "" };
      },
    };
    const { postings, warnings } = await discover({
      pacing: QUICK,
      fetcher,
      renderer: {
        render: async () => {
          throw new Error("render timed out");
        },
      },
      sharedViewReader: new FakeSharedViewReader(
        airtableData([
          { name: "Parent", url: "https://careers.parent.example/" },
          { name: "Late", url: late },
        ]),
      ),
      shareUrl: SHARE_URL,
      delayMs: 0,
      settings: { getSetting: () => undefined },
      sources: [new AirtableSource()],
    });
    expect(listCalls).toBe(1);
    expect(warnings).toEqual([]);
    // Late got the site's jobs on retry and is later in directory order, so it owns them.
    expect(postings.map((p) => [p.title, p.company])).toEqual([["Vet Tech", "Late"]]);
  });

  it("stamps each posting with its company's companyId", async () => {
    const reader = new FakeSharedViewReader(
      airtableData([{ name: "Acme", url: "https://boards.greenhouse.io/acme" }]),
    );
    const fetcher = new GaugedFetcher(
      {
        "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true": greenhouseFeed("acme"),
      },
      new Gauge(),
    );

    const { postings } = await discover({
      pacing: QUICK,
      fetcher,
      renderer: new GaugedRenderer("", "", new Gauge()),
      sharedViewReader: reader,
      shareUrl: SHARE_URL,
      delayMs: 0,
      settings: { getSetting: () => undefined },
      sources: [new AirtableSource()],
    });

    const posting = postings[0];
    expect(posting?.companyId).toBe(makeCompanyId("https://boards.greenhouse.io/acme"));
  });

  it("disposes the renderer once after the run, even when a render throws", async () => {
    let disposeCount = 0;
    const renderer: PageRenderer = {
      async render(url) {
        if (url === "https://boom.com/careers") throw new Error("render crashed");
        return JSONLD_HTML;
      },
      async dispose() {
        disposeCount += 1;
      },
    };
    const reader = new FakeSharedViewReader(
      airtableData([
        { name: "Initech", url: "https://initech.com/careers" },
        { name: "Boom", url: "https://boom.com/careers" },
      ]),
    );

    await discover({
      pacing: QUICK,
      fetcher: new GaugedFetcher({}, new Gauge()),
      renderer,
      sharedViewReader: reader,
      shareUrl: SHARE_URL,
      delayMs: 0,
      settings: { getSetting: () => undefined },
      sources: [new AirtableSource()],
    });

    expect(disposeCount).toBe(1);
  });

  it("degrades a failing browser teardown to a warning without aborting the run", async () => {
    const renderer: PageRenderer = {
      async render() {
        return JSONLD_HTML;
      },
      async dispose() {
        throw new Error("browser stuck");
      },
    };
    const reader = new FakeSharedViewReader(
      airtableData([{ name: "Initech", url: "https://initech.com/careers" }]),
    );

    const { postings, warnings } = await discover({
      pacing: QUICK,
      fetcher: new GaugedFetcher({}, new Gauge()),
      renderer,
      sharedViewReader: reader,
      shareUrl: SHARE_URL,
      delayMs: 0,
      settings: { getSetting: () => undefined },
      sources: [new AirtableSource()],
    });

    // The crawled posting still comes through despite the teardown failure...
    expect(postings.map((p) => p.title)).toEqual(["Operations Lead"]);
    // ...and the failure surfaces as a warning rather than crashing discover.
    expect(warnings.some((w) => w.message.includes("Browser cleanup"))).toBe(true);
  });

  it("skips un-scrapable hosts (LinkedIn) without rendering, and surfaces them for review", async () => {
    const rendered: string[] = [];
    const renderer: PageRenderer = {
      async render(url) {
        rendered.push(url);
        return JSONLD_HTML;
      },
    };
    const reader = new FakeSharedViewReader(
      airtableData([
        { name: "Acme", url: "https://boards.greenhouse.io/acme" },
        { name: "BigCo", url: "https://www.linkedin.com/company/bigco/jobs/" },
        { name: "Initech", url: "https://initech.com/careers" },
      ]),
    );
    const fetcher = new GaugedFetcher(
      {
        "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true": greenhouseFeed("acme"),
      },
      new Gauge(),
    );

    const { skipped, warnings, companies } = await discover({
      pacing: QUICK,
      fetcher,
      renderer,
      sharedViewReader: reader,
      shareUrl: SHARE_URL,
      delayMs: 0,
      settings: { getSetting: () => undefined },
      sources: [new AirtableSource()],
    });

    // The LinkedIn company is never rendered; the real company site still is.
    expect(rendered).toContain("https://initech.com/careers");
    expect(rendered).not.toContain("https://www.linkedin.com/company/bigco/jobs/");
    // It's surfaced for manual review and noted in a summary warning, but still counted as a company.
    expect(skipped.map((c) => c.company)).toEqual(["BigCo"]);
    expect(companies.map((c) => c.company)).toContain("BigCo");
    expect(warnings.some((w) => w.message.includes("Skipped 1"))).toBe(true);
  });

  it("merges tracked companies with the Airtable directory, de-duplicating by URL", async () => {
    const gauge = new Gauge();
    const reader = new FakeSharedViewReader(
      airtableData([{ name: "Acme", url: "https://boards.greenhouse.io/acme" }]),
    );
    const fetcher = new GaugedFetcher(
      {
        "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true": greenhouseFeed("acme"),
        "https://boards-api.greenhouse.io/v1/boards/zeta/jobs?content=true": greenhouseFeed("zeta"),
      },
      gauge,
    );
    const renderer = new GaugedRenderer("", "", gauge);

    const { postings } = await discover({
      pacing: QUICK,
      fetcher,
      renderer,
      sharedViewReader: reader,
      shareUrl: SHARE_URL,
      trackedCompanies: [
        { careersUrl: "https://boards.greenhouse.io/zeta", name: "Zeta" },
        // Duplicate of the Airtable lead (trailing slash) — must not double-fetch.
        { careersUrl: "https://boards.greenhouse.io/acme/" },
      ],
      delayMs: 0,
      settings: { getSetting: () => undefined },
      sources: [new AirtableSource()],
    });

    expect(postings.map((p) => p.title).sort()).toEqual(["Engineer at acme", "Engineer at zeta"]);
  });

  it("skips directory leads in skipCareersUrls but keeps tracked companies", async () => {
    const gauge = new Gauge();
    // The directory URL for Fresh Co carries a trailing slash and mixed case; the skip-set entry
    // below is a plain string literal in already-normalized form. The two are byte-distinct but
    // must normalize equal, so the membership check only matches if it actually normalizes the
    // lead's URL before comparing (a raw `skip.has(lead.careersUrl)` check would miss this and
    // fail to skip Fresh Co).
    const reader = new FakeSharedViewReader(
      airtableData([
        { name: "Fresh Co", url: "https://Fresh.co/careers/" },
        { name: "Stale Co", url: "https://stale.co/careers" },
      ]),
    );

    const { companies } = await discover({
      pacing: QUICK,
      fetcher: new GaugedFetcher({}, gauge),
      renderer: new GaugedRenderer("", "", gauge),
      sharedViewReader: reader,
      shareUrl: SHARE_URL,
      trackedCompanies: [{ careersUrl: "https://tracked.co/careers", name: "Tracked Co" }],
      skipCareersUrls: new Set(["https://fresh.co/careers"]),
      concurrency: 2,
      delayMs: 0,
      settings: { getSetting: () => undefined },
      sources: [new AirtableSource()],
    });

    const crawledUrls = new Set(companies.map((c) => normalizeCareersUrl(c.careersUrl)));
    expect(crawledUrls.has(normalizeCareersUrl("https://stale.co/careers"))).toBe(true);
    expect(crawledUrls.has(normalizeCareersUrl("https://tracked.co/careers"))).toBe(true);
    expect(crawledUrls.has(normalizeCareersUrl("https://Fresh.co/careers/"))).toBe(false);
  });

  it("degrades to tracked-only with a warning when the Airtable read fails", async () => {
    const reader = new FakeSharedViewReader(new Error("airtable offline"));
    const fetcher = new GaugedFetcher(
      {
        "https://boards-api.greenhouse.io/v1/boards/zeta/jobs?content=true": greenhouseFeed("zeta"),
      },
      new Gauge(),
    );
    const renderer = new GaugedRenderer("", "", new Gauge());

    const { postings, warnings } = await discover({
      pacing: QUICK,
      fetcher,
      renderer,
      sharedViewReader: reader,
      shareUrl: SHARE_URL,
      trackedCompanies: [{ careersUrl: "https://boards.greenhouse.io/zeta", name: "Zeta" }],
      delayMs: 0,
      settings: { getSetting: () => undefined },
      sources: [new AirtableSource()],
    });

    expect(postings.map((p) => p.title)).toEqual(["Engineer at zeta"]);
    expect(warnings.some((w) => w.source === "airtable" && w.message.includes("offline"))).toBe(
      true,
    );
  });

  it("records a warning when a connector feed fails, keeping other postings", async () => {
    const gauge = new Gauge();
    const reader = new FakeSharedViewReader(
      airtableData([
        { name: "Acme", url: "https://boards.greenhouse.io/acme" },
        { name: "Failco", url: "https://boards.greenhouse.io/failco" },
      ]),
    );
    const fetcher = new GaugedFetcher(
      {
        "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true": greenhouseFeed("acme"),
      },
      gauge,
    );
    const renderer = new GaugedRenderer("", "", gauge);

    const { postings, warnings } = await discover({
      pacing: QUICK,
      fetcher,
      renderer,
      sharedViewReader: reader,
      shareUrl: SHARE_URL,
      delayMs: 0,
      settings: { getSetting: () => undefined },
      sources: [new AirtableSource()],
    });
    expect(postings.map((p) => p.title)).toEqual(["Engineer at acme"]);
    expect(warnings.some((w) => w.source === "Failco")).toBe(true);
  });

  it("emits progress events: directory read, lead count, and one per company", async () => {
    const reader = new FakeSharedViewReader(
      airtableData([
        { name: "Acme", url: "https://boards.greenhouse.io/acme" },
        { name: "Globex", url: "https://boards.greenhouse.io/globex" },
      ]),
    );
    const fetcher = new GaugedFetcher(
      {
        "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true": greenhouseFeed("acme"),
        "https://boards-api.greenhouse.io/v1/boards/globex/jobs?content=true":
          greenhouseFeed("globex"),
      },
      new Gauge(),
    );

    const events: ScanProgressEvent[] = [];
    await discover({
      pacing: QUICK,
      fetcher,
      renderer: new GaugedRenderer("", "", new Gauge()),
      sharedViewReader: reader,
      shareUrl: SHARE_URL,
      delayMs: 0,
      onProgress: (e) => events.push(e),
      settings: { getSetting: () => undefined },
      sources: [new AirtableSource()],
    });

    expect(events[0]).toEqual({ kind: "directory" });
    expect(events.find((e) => e.kind === "leads")).toEqual({ kind: "leads", total: 2 });
    const companyEvents = events.filter((e) => e.kind === "company");
    expect(companyEvents).toHaveLength(2);
    // Each company event carries a 1-based index and the correct total.
    expect(companyEvents.map((e) => (e.kind === "company" ? e.index : 0)).sort()).toEqual([1, 2]);
  });

  it("floors concurrency at 1 instead of crashing on 0", async () => {
    const gauge = new Gauge();
    const reader = new FakeSharedViewReader(
      airtableData([
        { name: "Acme", url: "https://boards.greenhouse.io/acme" },
        { name: "Globex", url: "https://boards.greenhouse.io/globex" },
      ]),
    );
    const fetcher = new GaugedFetcher(
      {
        "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true": greenhouseFeed("acme"),
        "https://boards-api.greenhouse.io/v1/boards/globex/jobs?content=true":
          greenhouseFeed("globex"),
      },
      gauge,
    );
    const renderer = new GaugedRenderer("", "", gauge);

    const { postings } = await discover({
      pacing: QUICK,
      fetcher,
      renderer,
      sharedViewReader: reader,
      shareUrl: SHARE_URL,
      concurrency: 0,
      delayMs: 0,
      settings: { getSetting: () => undefined },
      sources: [new AirtableSource()],
    });
    expect(postings.length).toBeGreaterThan(0);
    expect(gauge.max).toBe(1);
  });
});

describe("discover retry pass", () => {
  it("retries a company that failed the main pass, and it succeeds this time", async () => {
    let renderCalls = 0;
    const renderer: PageRenderer = {
      async render(url) {
        if (url === "https://boom.com/careers") {
          renderCalls += 1;
          if (renderCalls === 1) throw new Error("render crashed");
          return JSONLD_HTML;
        }
        return JSONLD_HTML;
      },
    };
    const reader = new FakeSharedViewReader(
      airtableData([{ name: "Boom", url: "https://boom.com/careers" }]),
    );

    const { postings, warnings } = await discover({
      pacing: QUICK,
      fetcher: new GaugedFetcher({}, new Gauge()),
      renderer,
      sharedViewReader: reader,
      shareUrl: SHARE_URL,
      delayMs: 0,
      settings: { getSetting: () => undefined },
      sources: [new AirtableSource()],
    });

    // Failed once, succeeded on retry — no warning, and the posting made it through.
    expect(renderCalls).toBe(2);
    expect(warnings).toHaveLength(0);
    expect(postings.map((p) => p.title)).toEqual(["Operations Lead"]);
  });

  it("keeps a per-company warning (with careersUrl) when a company fails both the main pass and the retry", async () => {
    const renderer: PageRenderer = {
      async render(url) {
        if (url === "https://boom.com/careers") throw new Error("render crashed");
        return JSONLD_HTML;
      },
    };
    const reader = new FakeSharedViewReader(
      airtableData([
        { name: "Boom", url: "https://boom.com/careers" },
        { name: "Initech", url: "https://initech.com/careers" },
      ]),
    );

    const { postings, warnings } = await discover({
      pacing: QUICK,
      fetcher: new GaugedFetcher({}, new Gauge()),
      renderer,
      sharedViewReader: reader,
      shareUrl: SHARE_URL,
      delayMs: 0,
      settings: { getSetting: () => undefined },
      sources: [new AirtableSource()],
    });

    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.source).toBe("Boom");
    expect(warnings[0]?.careersUrl).toBe("https://boom.com/careers");
    // The other company's posting still comes through despite Boom's persistent failure.
    expect(postings.map((p) => p.title)).toEqual(["Operations Lead"]);
  });

  it("does not retry source-level failures or the unscrapable-host skip notice", async () => {
    const bad: LeadSource = {
      name: "bad-source",
      fetch: async () => ({ leads: [], warnings: [{ source: "bad-source", message: "boom" }] }),
    };
    const rendered: string[] = [];
    const renderer: PageRenderer = {
      async render(url) {
        rendered.push(url);
        return JSONLD_HTML;
      },
    };
    const reader = new FakeSharedViewReader(
      airtableData([
        { name: "BigCo", url: "https://www.linkedin.com/company/bigco/jobs/" },
        { name: "Initech", url: "https://initech.com/careers" },
      ]),
    );

    const { warnings } = await discover({
      pacing: QUICK,
      fetcher: new GaugedFetcher({}, new Gauge()),
      renderer,
      sharedViewReader: reader,
      shareUrl: SHARE_URL,
      delayMs: 0,
      settings: { getSetting: () => undefined },
      sources: [bad, new AirtableSource()],
    });

    // Source-level failure has no careersUrl — never retried.
    const sourceWarning = warnings.find((w) => w.source === "bad-source");
    expect(sourceWarning?.careersUrl).toBeUndefined();
    // The unscrapable-host summary warning also has no careersUrl.
    const skipWarning = warnings.find((w) => w.source === "directory");
    expect(skipWarning?.careersUrl).toBeUndefined();
    // LinkedIn is never rendered (skip, not a failure) — only Initech's careers page renders once.
    expect(rendered).toEqual(["https://initech.com/careers"]);
  });

  it("bounds concurrency in the retry pass", async () => {
    const companies = Array.from({ length: 6 }, (_, i) => ({
      name: `Company${i}`,
      url: `https://company${i}.example.com/careers`,
    }));
    const attempts = new Map<string, number>();
    let inFlight = 0;
    let peak = 0;
    const renderer: PageRenderer = {
      async render(url) {
        const attempt = (attempts.get(url) ?? 0) + 1;
        attempts.set(url, attempt);
        // First attempt (main pass) fails immediately, forcing every lead into the retry pass.
        if (attempt === 1) throw new Error("render crashed");
        // Second attempt (retry pass) is observed for concurrency.
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        try {
          await sleep(5);
          return JSONLD_HTML;
        } finally {
          inFlight -= 1;
        }
      },
    };
    const reader = new FakeSharedViewReader(airtableData(companies));

    const { warnings } = await discover({
      pacing: QUICK,
      fetcher: new GaugedFetcher({}, new Gauge()),
      renderer,
      sharedViewReader: reader,
      shareUrl: SHARE_URL,
      concurrency: 2,
      delayMs: 0,
      settings: { getSetting: () => undefined },
      sources: [new AirtableSource()],
    });

    // All six leads failed the main pass and succeeded on retry — no warnings left over.
    expect(warnings).toHaveLength(0);
    expect(peak).toBeLessThanOrEqual(2);
  });

  it("skips the retry pass for a company in skipRetryFor, but still attempts it on the main pass", async () => {
    let renderCalls = 0;
    const renderer: PageRenderer = {
      async render(url) {
        if (url === "https://boom.com/careers") {
          renderCalls += 1;
          throw new Error("render crashed");
        }
        return JSONLD_HTML;
      },
    };
    const reader = new FakeSharedViewReader(
      airtableData([{ name: "Boom", url: "https://boom.com/careers" }]),
    );

    const { warnings } = await discover({
      pacing: QUICK,
      fetcher: new GaugedFetcher({}, new Gauge()),
      renderer,
      sharedViewReader: reader,
      shareUrl: SHARE_URL,
      delayMs: 0,
      settings: { getSetting: () => undefined },
      sources: [new AirtableSource()],
      skipRetryFor: new Set(["https://boom.com/careers"]),
    });

    // Attempted once (main pass) — the retry pass skipped it, so renderCalls stops at 1.
    expect(renderCalls).toBe(1);
    expect(warnings[0]?.careersUrl).toBe("https://boom.com/careers");
  });
});

describe("discover careers-site sitemap", () => {
  it("reads a careers site's sitemap and JobPosting pages before rendering, and warns on nothing", async () => {
    const job = `<script type="application/ld+json">${JSON.stringify({
      "@type": "JobPosting",
      title: "Vet Tech",
      description: "Care for animals",
    })}</script>`;
    const pages: Record<string, FetchResponse> = {
      "https://clinic.example/careers": { statusCode: 200, finalUrl: "", bodyText: "<p>Jobs</p>" },
      "https://clinic.example/sitemap.xml": {
        statusCode: 200,
        finalUrl: "",
        bodyText: "<urlset><url><loc>https://clinic.example/careers/vet-tech</loc></url></urlset>",
      },
      "https://clinic.example/careers/vet-tech": { statusCode: 200, finalUrl: "", bodyText: job },
      "https://closed.example/careers": { statusCode: 200, finalUrl: "", bodyText: "" },
      "https://closed.example/robots.txt": {
        statusCode: 200,
        finalUrl: "",
        bodyText: "User-agent: *\nDisallow: /",
      },
    };
    const fetcher: Fetcher = {
      fetch: async (url) => pages[url] ?? { statusCode: 404, finalUrl: url, bodyText: "" },
    };
    const rendered: string[] = [];
    const { postings, warnings } = await discover({
      pacing: QUICK,
      fetcher,
      renderer: {
        render: async (url) => {
          rendered.push(url);
          return "";
        },
      },
      sharedViewReader: new FakeSharedViewReader(
        airtableData([
          { name: "Clinic", url: "https://clinic.example/careers" },
          { name: "Closed", url: "https://closed.example/careers" },
        ]),
      ),
      shareUrl: SHARE_URL,
      delayMs: 0,
      settings: { getSetting: () => undefined },
      sources: [new AirtableSource()],
    });
    expect(postings.map((p) => [p.source, p.title, p.company, p.companyId])).toEqual([
      ["sitemap", "Vet Tech", "Clinic", makeCompanyId("https://clinic.example/careers")],
    ]);
    // Neither is rendered: one was read through its sitemap, and robots.txt closes the other.
    expect(rendered).toEqual([]);
    expect(warnings).toEqual([
      {
        source: "Closed",
        message: noPostingsNote("robots.txt disallows the careers page; not read"),
      },
    ]);
  });
});

describe("discover careers-page politeness", () => {
  const CAREERS = "https://acme.example/careers";
  const ROBOTS = "https://acme.example/robots.txt";
  const SITEMAP = "https://acme.example/sitemap.xml";
  type Route = { status?: number; body?: string; finalUrl?: string };

  async function scan(routes: Record<string, Route>, careersUrl = CAREERS) {
    const fetched: string[] = [];
    const rendered: string[] = [];
    const result = await discover({
      pacing: QUICK,
      fetcher: {
        fetch: async (url) => {
          fetched.push(url);
          const route = routes[url] ?? { status: 404 };
          return {
            statusCode: route.status ?? 200,
            finalUrl: route.finalUrl ?? url,
            bodyText: route.body ?? "",
          };
        },
      },
      renderer: {
        render: async (url) => {
          rendered.push(url);
          return "";
        },
      },
      sharedViewReader: new FakeSharedViewReader({}),
      shareUrl: "",
      delayMs: 0,
      settings: { getSetting: () => undefined },
      sources: [staticSource("a", [{ company: "Acme", careersUrl }])],
    });
    return { ...result, fetched, rendered };
  }

  it("reads robots.txt once, before the careers page, and shares it with the sitemap reader", async () => {
    const { fetched, rendered } = await scan({ [CAREERS]: { body: "<p>Jobs</p>" } });
    expect(fetched.slice(0, 3)).toEqual([ROBOTS, CAREERS, SITEMAP]);
    expect(fetched.filter((url) => url === ROBOTS)).toHaveLength(1);
    expect(rendered).toEqual([CAREERS]);
  });

  it("neither fetches nor renders a page robots.txt disallows", async () => {
    const run = await scan({
      [ROBOTS]: { body: "User-agent: *\nDisallow: /careers" },
      [CAREERS]: {},
    });
    expect(run.fetched).toEqual([ROBOTS]);
    expect(run.rendered).toEqual([]);
    expect(run.warnings).toEqual([
      {
        source: "Acme",
        message: noPostingsNote("robots.txt disallows the careers page; not read"),
      },
    ]);
    // Still listed, and not read in full, so nothing of its is removed or expired.
    expect(run.companies.map((c) => c.company)).toEqual(["Acme"]);
    expect(run.completeCompanyIds.size).toBe(0);
  });

  it.each([429, 503])("ends the site's read when the careers page answers %i", async (status) => {
    const run = await scan({ [CAREERS]: { status } });
    expect(run.fetched).toEqual([ROBOTS, CAREERS]);
    expect(run.rendered).toEqual([]);
    expect(run.warnings).toEqual([
      { source: "Acme", message: noPostingsNote(`careers page answered ${status}; not read`) },
    ]);
    expect(run.companies.map((c) => c.company)).toEqual(["Acme"]);
    expect(run.completeCompanyIds.size).toBe(0);
  });

  it.each([401, 403, 404, 500])("renders a careers page that answers %i", async (status) => {
    expect((await scan({ [CAREERS]: { status } })).rendered).toEqual([CAREERS]);
  });

  it.each([401, 403])("renders a refused page whose robots.txt answers %i too", async (status) => {
    const run = await scan({ [ROBOTS]: { status }, [CAREERS]: { status: 403 } });
    expect(run.rendered).toEqual([CAREERS]);
  });

  it.each([429, 503])("stops at a robots.txt that answers %i", async (status) => {
    const run = await scan({ [ROBOTS]: { status }, [CAREERS]: { status: 403 } });
    expect(run.fetched).toEqual([ROBOTS]);
    expect(run.rendered).toEqual([]);
  });

  it("reports an unreachable robots.txt as a failure, after asking once more", async () => {
    const run = await scan({ [ROBOTS]: { status: 500 }, [CAREERS]: { status: 403 } });
    expect(run.fetched).toEqual([ROBOTS, ROBOTS]);
    expect(run.rendered).toEqual([]);
    expect(run.warnings).toEqual([
      {
        source: "Acme",
        message: "robots.txt unreachable (unexpected status 500); site not read",
        careersUrl: CAREERS,
      },
    ]);
  });

  it("retries an unreachable robots.txt on the host a careers page redirects to", async () => {
    const run = await scan({
      [CAREERS]: { finalUrl: "https://www.acme.example/careers" },
      "https://www.acme.example/robots.txt": { status: 500 },
    });
    expect(run.rendered).toEqual([]);
    expect(run.fetched.filter((u) => u === "https://www.acme.example/robots.txt")).toHaveLength(2);
    expect(run.warnings[0]?.careersUrl).toBe(CAREERS);
  });

  it("reads the site on the retry when robots.txt was only down for a moment", async () => {
    const routes: Record<string, Route> = {
      get [ROBOTS]() {
        robotsReads += 1;
        return robotsReads === 1 ? { status: 500 } : { status: 404 };
      },
      [CAREERS]: { status: 403 },
    };
    let robotsReads = 0;
    const run = await scan(routes);
    expect(run.fetched).toEqual([ROBOTS, ROBOTS, CAREERS]);
    expect(run.rendered).toEqual([CAREERS]);
  });

  it("doesn't render a page that redirects to a site whose robots.txt disallows it", async () => {
    const run = await scan({
      [CAREERS]: { status: 403, finalUrl: "https://jobs.acme.example/list" },
      "https://jobs.acme.example/robots.txt": { body: "User-agent: *\nDisallow: /" },
    });
    expect(run.rendered).toEqual([]);
  });

  it("doesn't render a site that blocks the sitemap reader before any posting is read", async () => {
    const run = await scan({
      [CAREERS]: {},
      [SITEMAP]: { body: `<urlset><url><loc>${CAREERS}/1</loc></url></urlset>` },
      [`${CAREERS}/1`]: { status: 403 },
    });
    expect(run.rendered).toEqual([]);
    expect(run.warnings[0]?.message).toContain("site answered 403");
  });
});

/** Minimal deps for the fan-out tests — no real network/browser needed. */
function baseDeps() {
  const fetcher: Fetcher = {
    async fetch(url) {
      return { statusCode: 404, finalUrl: url, bodyText: "" };
    },
  };
  const renderer: PageRenderer = {
    async render() {
      return "";
    },
  };
  return {
    fetcher,
    renderer,
    sharedViewReader: new FakeSharedViewReader({}),
    shareUrl: "",
    settings: { getSetting: () => undefined as string | undefined },
  };
}

/** A source returning fixed leads (and optional warnings), for fan-out tests. */
function staticSource(name: string, leads: { company: string; careersUrl: string }[]): LeadSource {
  return {
    name,
    fetch: async () => ({
      leads: leads.map((l) => ({ ...l, categories: [] })),
      warnings: [],
    }),
  };
}

describe("collectLeads fan-out", () => {
  it("merges leads from all sources and dedups by normalized careers URL (first wins)", async () => {
    const a = staticSource("a", [{ company: "Acme-A", careersUrl: "https://x.test/acme" }]);
    const b = staticSource("b", [
      { company: "Acme-B", careersUrl: "https://x.test/acme/" }, // same URL, trailing slash
      { company: "Globex", careersUrl: "https://x.test/globex" },
    ]);

    const result = await discover({
      pacing: QUICK,
      ...baseDeps(),
      sources: [a, b],
      trackedCompanies: [],
    });

    const urls = result.companies.map((c) => c.careersUrl);
    expect(urls).toContain("https://x.test/acme"); // a's lead wins the collision
    expect(urls).not.toContain("https://x.test/acme/");
    expect(result.companies.find((c) => c.careersUrl === "https://x.test/acme")?.company).toBe(
      "Acme-A",
    );
    expect(urls).toContain("https://x.test/globex");
  });

  it("a failing source contributes a warning but does not abort the others", async () => {
    const ok = staticSource("ok", [{ company: "Globex", careersUrl: "https://x.test/globex" }]);
    const bad: LeadSource = {
      name: "bad",
      fetch: async () => ({ leads: [], warnings: [{ source: "bad", message: "boom" }] }),
    };

    const result = await discover({
      pacing: QUICK,
      ...baseDeps(),
      sources: [bad, ok],
      trackedCompanies: [],
    });

    expect(result.companies.map((c) => c.careersUrl)).toContain("https://x.test/globex");
    expect(result.warnings.some((w) => w.source === "bad" && w.message === "boom")).toBe(true);
  });

  it("a source that throws degrades to a warning without aborting discovery", async () => {
    const throwing: LeadSource = {
      name: "throwing",
      fetch: async () => {
        throw new Error("kaboom");
      },
    };
    const ok = staticSource("ok", [{ company: "Globex", careersUrl: "https://x.test/globex" }]);

    const result = await discover({
      pacing: QUICK,
      ...baseDeps(),
      sources: [throwing, ok],
      trackedCompanies: [],
    });

    // The good source's lead still arrives; the throwing source becomes a warning, not a crash.
    expect(result.companies.map((c) => c.careersUrl)).toContain("https://x.test/globex");
    expect(
      result.warnings.some((w) => w.source === "throwing" && w.message.includes("kaboom")),
    ).toBe(true);
  });
});

describe("discover — description text", () => {
  it("stores a board's escaped-HTML description as plain text", async () => {
    const api = "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true";
    const body = JSON.stringify({
      jobs: [
        {
          title: "Engineer",
          absolute_url: "https://boards.greenhouse.io/acme/jobs/1",
          content: "&lt;p&gt;Build &amp;amp; ship&amp;nbsp;caf&amp;eacute; tools.&lt;/p&gt;",
        },
      ],
    });
    const fetcher: Fetcher = {
      async fetch(url: string): Promise<FetchResponse> {
        return url === api
          ? { statusCode: 200, finalUrl: url, bodyText: body }
          : { statusCode: 404, finalUrl: url, bodyText: "" };
      },
    };
    const { postings } = await discover({
      fetcher,
      renderer: { render: async () => "<html></html>" },
      sharedViewReader: new FakeSharedViewReader(
        airtableData([{ name: "Acme", url: "https://boards.greenhouse.io/acme" }]),
      ),
      shareUrl: SHARE_URL,
      delayMs: 0,
      settings: { getSetting: () => undefined },
      sources: [new AirtableSource()],
    });
    expect(postings.map((p) => p.description)).toEqual(["Build & ship café tools."]);
  });
});

describe("discover — descriptions that couldn't be read", () => {
  it("keeps the text one lead read when another lead's read of the same job fails", async () => {
    const url = "https://acme.breezy.hr/p/abc123-engineer";
    const page = `<script type="application/ld+json">${JSON.stringify({
      "@type": "JobPosting",
      title: "Engineer",
      description: "The full text",
    })}</script>`;
    let pageReads = 0;
    const result = await discover({
      fetcher: {
        async fetch(requested: string): Promise<FetchResponse> {
          if (requested === "https://acme.breezy.hr/json") {
            const bodyText = JSON.stringify([{ id: "abc123", name: "Engineer", url }]);
            return { statusCode: 200, finalUrl: requested, bodyText };
          }
          // Only the first read of the job's page works.
          pageReads += 1;
          return pageReads === 1
            ? { statusCode: 200, finalUrl: requested, bodyText: page }
            : { statusCode: 500, finalUrl: requested, bodyText: "" };
        },
      },
      renderer: { render: async () => "" },
      sharedViewReader: new FakeSharedViewReader({}),
      shareUrl: SHARE_URL,
      concurrency: 1,
      delayMs: 0,
      settings: { getSetting: () => undefined },
      sources: [],
      trackedCompanies: [
        { careersUrl: "https://acme.breezy.hr", name: "Acme" },
        { careersUrl: "https://acme.breezy.hr/p/other", name: "Acme again" },
      ],
    });
    expect(pageReads).toBe(2);
    expect(result.postings.map((p) => p.description)).toEqual(["The full text"]);
    expect(result.postings[0]?.descriptionUnread).toBeUndefined();
    expect(result.warnings).toEqual([
      { source: "Acme again", message: "1 of 1 jobs had no readable description" },
    ]);
  });
});

describe("discover — complete reads and failed sources", () => {
  const routeFetcher = (routes: Record<string, string>): Fetcher => ({
    async fetch(url: string): Promise<FetchResponse> {
      const body = routes[url];
      return body === undefined
        ? { statusCode: 404, finalUrl: url, bodyText: "" }
        : { statusCode: 200, finalUrl: url, bodyText: body };
    },
  });
  const emptyRenderer: PageRenderer = { render: async () => "<html><body></body></html>" };
  const deps = (
    companies: { name: string; url: string }[],
    routes: Record<string, string>,
    reader = new FakeSharedViewReader(airtableData(companies)),
  ) => ({
    fetcher: routeFetcher(routes),
    renderer: emptyRenderer,
    sharedViewReader: reader,
    shareUrl: SHARE_URL,
    delayMs: 0,
    settings: { getSetting: () => undefined },
    sources: [new AirtableSource()],
  });
  const gh = (token: string) =>
    `https://boards-api.greenhouse.io/v1/boards/${token}/jobs?content=true`;

  it("counts a board that answered in full, even with no jobs, as a complete read", async () => {
    const result = await discover(
      deps(
        [
          { name: "Full", url: "https://boards.greenhouse.io/full" },
          { name: "Empty", url: "https://boards.greenhouse.io/empty" },
          { name: "Down", url: "https://boards.greenhouse.io/down" },
        ],
        { [gh("full")]: greenhouseFeed("full"), [gh("empty")]: JSON.stringify({ jobs: [] }) },
      ),
    );
    expect([...result.completeCompanyIds].sort()).toEqual(
      [
        makeCompanyId("https://boards.greenhouse.io/full"),
        makeCompanyId("https://boards.greenhouse.io/empty"),
      ].sort(),
    );
    expect(result.failedLeadSources).toEqual([]);
  });

  it("warns when a curated employer's board answers with no jobs, whichever source listed it first", async () => {
    const url = (token: string) => `https://boards.greenhouse.io/${token}`;
    const curated: LeadSource = {
      name: "curated",
      fetch: async () => ({
        leads: ["hiring", "moved", "shared"].map((token) => ({
          company: token,
          careersUrl: url(token),
          categories: [],
          expectsPostings: true,
        })),
        warnings: [],
      }),
    };
    const empty = JSON.stringify({ jobs: [] });
    const result = await discover({
      ...deps(
        [
          { name: "Plain", url: url("plain") },
          { name: "Shared", url: url("shared") },
        ],
        {
          [gh("hiring")]: greenhouseFeed("hiring"),
          [gh("moved")]: empty,
          [gh("plain")]: empty,
          [gh("shared")]: empty,
        },
      ),
      sources: [new AirtableSource(), curated],
    });
    // No careersUrl on the warnings: the reads succeeded, so they aren't company failures.
    expect(result.warnings).toEqual([
      { source: "Shared", message: emptyBoardNote(url("shared")) },
      { source: "moved", message: emptyBoardNote(url("moved")) },
    ]);
  });

  it("doesn't call a cut-short Phenom read an empty board", async () => {
    const base = "https://careers.chewy.com/us/en/";
    const ddo = { eagerLoadRefineSearch: { totalHits: 30, data: { jobs: [] } } };
    const html = `<script>var phApp = phApp || ${JSON.stringify({ baseUrl: base })}; phApp.ddo = ${JSON.stringify(ddo)}; phApp.x = {};</script>`;
    const curated: LeadSource = {
      name: "curated",
      fetch: async () => ({
        leads: [{ company: "Chewy", careersUrl: base, categories: [], expectsPostings: true }],
        warnings: [],
      }),
    };
    const { warnings } = await discover({
      ...deps([], { [`${base}search-results?from=0&s=1`]: html }),
      sources: [curated],
    });
    expect(warnings).toEqual([{ source: "Chewy", message: "listed 0 of 30 jobs" }]);
  });

  it("doesn't count a rendered careers page that found nothing as a complete read", async () => {
    const result = await discover(
      deps([{ name: "Own", url: "https://own.example.com/careers" }], {}),
    );
    expect(result.completeCompanyIds.size).toBe(0);
  });

  it("counts a board reached through a careers-page embed as a complete read", async () => {
    const result = await discover(
      deps([{ name: "Embed Co", url: "https://embeds.example/careers" }], {
        "https://embeds.example/careers": `<script src="https://boards.greenhouse.io/embed/job_board/js?for=embedco"></script>`,
        [gh("embedco")]: greenhouseFeed("embedco"),
      }),
    );
    expect(result.postings.length).toBeGreaterThan(0);
    expect([...result.completeCompanyIds]).toEqual([
      makeCompanyId("https://embeds.example/careers"),
    ]);
  });

  it("doesn't count a rendered careers page as a complete read even when it lists jobs", async () => {
    // A rendered page may show only its first jobs ("load more", paging).
    const result = await discover({
      ...deps([{ name: "Own", url: "https://own.example.com/careers" }], {}),
      renderer: { render: async () => JSONLD_HTML },
    });
    expect(result.postings.length).toBeGreaterThan(0);
    expect(result.completeCompanyIds.size).toBe(0);
  });

  it("reports a directory that couldn't be read as a failed lead source", async () => {
    const reader = {
      read: async () => {
        throw new Error("timeout");
      },
    };
    const result = await discover(deps([], {}, reader as never));
    expect(result.failedLeadSources).toEqual(["airtable"]);
  });
});
