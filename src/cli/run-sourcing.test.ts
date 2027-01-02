import { makeCompanyId } from "@app/discovery/company-id";
import type { PageRenderer } from "@app/discovery/connectors/browser";
import { FakePostingFeed } from "@app/discovery/feed/posting-feed";
import { makePostingId } from "@app/discovery/posting-id";
import type { ScanStore } from "@app/discovery/scan-store";
import type { SourceCounts } from "@app/discovery/source-yield";
import { FakeSharedViewReader } from "@app/discovery/sources/airtable";
import { AirtableSource } from "@app/discovery/sources/airtable-source";
import { PACK_EMPLOYERS } from "@app/discovery/sources/field-pack-employers";
import type { LeadSource } from "@app/discovery/sources/types";
import type { ScanProgressEvent } from "@app/domain/scan-progress";
import type { JobPosting } from "@app/domain/types";
import type { Fetcher, FetchResponse } from "@app/net/fetcher";
import type { CompanyRef, Repository } from "@app/storage/repository";
import { describe, expect, it } from "vitest";
import { runSourcing } from "./commands";

class RouteFetcher implements Fetcher {
  constructor(private readonly routes: Record<string, string>) {}
  async fetch(url: string): Promise<FetchResponse> {
    const body = this.routes[url];
    return body === undefined
      ? { statusCode: 404, finalUrl: url, bodyText: "" }
      : { statusCode: 200, finalUrl: url, bodyText: body };
  }
}

class NullRenderer implements PageRenderer {
  async render(): Promise<string> {
    return "";
  }
}

function airtableData(companies: { name: string; url: string }[]): unknown {
  return {
    data: {
      table: {
        columns: [
          { id: "c1", name: "Company" },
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

/**
 * A ScanStore with no real DB — captures what sourcing writes. Crucially has NO saveMatchResult.
 * `batched: true` adds the optional `savePostings` so sourcing takes the bulk-write path; `batchCalls`
 * records each batch (so a test can assert one call per chunk rather than one per posting).
 * `notSeen` is what `listLivePostingsNotSeen` returns (the live postings this scan didn't see), and
 * `expired` records every posting id the scan expires.
 */
function fakeStore(
  opts: { batched?: boolean; notSeen?: JobPosting[]; lastCounts?: SourceCounts } = {},
): {
  store: ScanStore;
  saved: JobPosting[];
  batchCalls: JobPosting[][];
  expired: string[];
  finished: { postingsSeen: number; companiesSeen: number; sourceCounts?: SourceCounts }[];
  failed: string[];
} {
  const saved: JobPosting[] = [];
  const batchCalls: JobPosting[][] = [];
  const expired: string[] = [];
  const finished: { postingsSeen: number; companiesSeen: number; sourceCounts?: SourceCounts }[] =
    [];
  const failed: string[] = [];
  const store: ScanStore = {
    startScan: () => 1,
    recordDirectory: (_id: number, _companies: CompanyRef[]) => ({
      newCompanies: [],
      removedCompanies: [],
    }),
    getPostingDescriptions: () => new Map(),
    savePosting: (posting) => {
      saved.push(posting);
    },
    listLivePostingsNotSeen: () => opts.notSeen ?? [],
    listFreshCompanyUrls: () => [],
    markPostingExpired: (id) => {
      expired.push(id);
      return true;
    },
    finishScan: (_id, summary) => {
      finished.push({
        postingsSeen: summary.postingsSeen,
        companiesSeen: summary.companiesSeen,
        ...(summary.sourceCounts ? { sourceCounts: summary.sourceCounts } : {}),
      });
    },
    recentSourceCounts: () => (opts.lastCounts ? [opts.lastCounts] : []),
    failScan: (_id, reason) => {
      failed.push(reason);
    },
  };
  if (opts.batched) {
    store.savePostings = (postings) => {
      batchCalls.push([...postings]);
      saved.push(...postings);
    };
  }
  return { store, saved, batchCalls, expired, finished, failed };
}

function discoverDeps(routes: Record<string, string>, companies: { name: string; url: string }[]) {
  return {
    fetcher: new RouteFetcher(routes),
    renderer: new NullRenderer(),
    sharedViewReader: new FakeSharedViewReader(airtableData(companies)),
    shareUrl: "https://airtable.com/appX/shrX/tblX",
    delayMs: 0,
    settings: { getSetting: () => undefined },
    sources: [new AirtableSource()],
  };
}

describe("runSourcing — job-board feeds", () => {
  const boardPosting = (id: string): JobPosting => ({
    id,
    company: "Board Co",
    title: "Virtual Care Technician",
    url: `https://jobs.example.org/${id}`,
    source: "job-board-feed",
    description: "from a board feed",
    fetchedAt: new Date("2026-06-26T00:00:00Z"),
  });
  const deps = () => discoverDeps({}, []);

  it("adds board-feed postings and warnings to a scan", async () => {
    const { store, saved } = fakeStore();
    const outcome = await runSourcing({
      repo: store,
      discoverDeps: deps(),
      boardFeeds: [
        new FakePostingFeed({ postings: [boardPosting("b1")], warnings: [] }),
        new FakePostingFeed({
          postings: [boardPosting("b1"), boardPosting("b2")],
          warnings: [{ source: "job-board-feed", message: "Board: HTTP 500" }],
        }),
        {
          fetch: async () => {
            throw new Error("boom");
          },
        },
      ],
    });
    expect(outcome.postings.map((p) => p.id)).toEqual(["b1", "b2"]);
    expect(saved.map((p) => p.id)).toEqual(["b1", "b2"]);
    expect(outcome.warnings).toEqual(
      expect.arrayContaining([
        { source: "job-board-feed", message: "Board: HTTP 500" },
        { source: "job-board-feed", message: "boom" },
      ]),
    );
  });

  it("warns under the bare board-feed source when a per-feed board feed throws", async () => {
    const { store } = fakeStore();
    const outcome = await runSourcing({
      repo: store,
      discoverDeps: deps(),
      boardFeeds: [
        {
          source: "job-board-feed:jobs.example.org:1a2b3c4d",
          fetch: async () => {
            throw new Error("boom");
          },
        },
      ],
    });
    expect(outcome.warnings).toContainEqual({ source: "job-board-feed", message: "boom" });
  });

  it("holds an unseen board-feed posting while its feed is down, and re-checks it otherwise", async () => {
    // The posting's own URL answers 404, so a re-check would confirm it closed.
    const stale = { ...boardPosting("gone"), fetchedAt: new Date() };
    const run = async (boardFeeds: FakePostingFeed[]) => {
      const { store, expired } = fakeStore({ notSeen: [stale] });
      await runSourcing({ repo: store, discoverDeps: deps(), boardFeeds });
      return expired;
    };
    expect(
      await run([new FakePostingFeed({ postings: [boardPosting("b1")], warnings: [] })]),
    ).toEqual(["gone"]);
    expect(
      await run([
        new FakePostingFeed({
          postings: [],
          warnings: [{ source: "job-board-feed", message: "Board: HTTP 503" }],
        }),
      ]),
    ).toEqual([]);
  });

  it("stops holding a failed feed's postings once they are older than the grace window", async () => {
    const old = { ...boardPosting("old"), fetchedAt: new Date("2020-01-01T00:00:00Z") };
    const { store, expired } = fakeStore({ notSeen: [old] });
    await runSourcing({
      repo: store,
      discoverDeps: deps(),
      boardFeeds: [
        new FakePostingFeed({
          postings: [],
          warnings: [{ source: "job-board-feed", message: "Board: HTTP 503" }],
        }),
      ],
    });
    expect(expired).toEqual(["old"]);
  });

  it("holds a failed pack feed's own postings, by its source", async () => {
    const posting = (id: string, source: string): JobPosting => ({
      ...boardPosting(id),
      source,
      fetchedAt: new Date(),
    });
    const { store, expired } = fakeStore({
      notSeen: [
        posting("vet", "jobicy:veterinary"),
        posting("eng", "jobicy:engineering"),
        posting("data", "jobicy:data"),
        posting("ok", "jobicy:legal"),
      ],
    });
    const failing = (source: string) =>
      Object.assign(
        new FakePostingFeed({ postings: [], warnings: [{ source, message: "down" }] }),
        {
          source,
        },
      );
    await runSourcing({
      repo: store,
      discoverDeps: deps(),
      boardFeeds: [
        failing("jobicy:veterinary"),
        // Failed after its first page: some roles may be missing, so it counts as failed too.
        Object.assign(
          new FakePostingFeed({
            postings: [boardPosting("p1")],
            warnings: [{ source: "jobicy:engineering", message: "page 2: HTTP 500" }],
          }),
          { source: "jobicy:engineering" },
        ),
        {
          source: "jobicy:data",
          fetch: async () => {
            throw new Error("boom");
          },
        },
        Object.assign(new FakePostingFeed({ postings: [], warnings: [] }), {
          source: "jobicy:legal",
        }),
      ],
    });
    // Only the loaded feed's dropped posting was re-checked (and its URL 404s).
    expect(expired).toEqual(["ok"]);
  });

  it("skips board feeds on a scoped retry", async () => {
    const { store } = fakeStore();
    const outcome = await runSourcing({
      repo: store,
      discoverDeps: deps(),
      scope: "retry",
      boardFeeds: [new FakePostingFeed({ postings: [boardPosting("b1")], warnings: [] })],
    });
    expect(outcome.postings).toEqual([]);
  });
});

describe("runSourcing", () => {
  it("persists discovered postings and records the directory, writing no match results", async () => {
    const greenhouse = JSON.stringify({
      jobs: [
        {
          title: "Senior TypeScript Engineer",
          absolute_url: "https://boards.greenhouse.io/acme/jobs/1",
          content: "TypeScript and React.",
          location: { name: "Remote" },
        },
      ],
    });
    const { store, saved, finished } = fakeStore();

    const outcome = await runSourcing({
      repo: store,
      discoverDeps: discoverDeps(
        {
          "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true": greenhouse,
        },
        [{ name: "Acme", url: "https://boards.greenhouse.io/acme" }],
      ),
    });

    // Sourcing returns and persists exactly the discovered postings...
    expect(outcome.postings).toHaveLength(1);
    expect(saved.map((p) => p.id)).toEqual(outcome.postings.map((p) => p.id));
    // ...records the scan's seen counts...
    expect(finished).toEqual([
      { postingsSeen: 1, companiesSeen: 1, sourceCounts: { greenhouse: 1 } },
    ]);
    // ...and the fake store — which has NO saveMatchResult — is a complete dependency, proving
    // sourcing never scores. (If it scored, this would not typecheck / would throw.)
    expect(outcome.expired).toBe(0);
  });

  it("hybrid remote mode drops pack-feed postings from packs the user hasn't turned on", async () => {
    const vetUrl = PACK_EMPLOYERS.packs.veterinary?.[0]?.careersUrl ?? "";
    const posting = (id: string, careersUrl?: string, source = "greenhouse"): JobPosting => ({
      id,
      company: "Co",
      title: "Role",
      url: `https://example.test/${id}`,
      source,
      description: "",
      fetchedAt: new Date("2026-06-26T00:00:00Z"),
      ...(careersUrl ? { companyId: makeCompanyId(careersUrl) } : {}),
    });
    const run = async (fieldPacks?: string, packAreas?: ReadonlySet<string>) => {
      const { store } = fakeStore();
      const outcome = await runSourcing({
        repo: store,
        ...(packAreas ? { packAreas } : {}),
        feed: new FakePostingFeed({
          postings: [
            posting("vet", vetUrl),
            posting("other", "https://jobs.lever.co/x"),
            posting("bare"),
            posting("vet-feed", undefined, "jobicy:veterinary"),
            posting("eng-feed", undefined, "usajobs:engineering"),
          ],
          warnings: [],
        }),
        discoverDeps: {
          ...discoverDeps({}, []),
          settings: { getSetting: (key) => (key === "fieldPacks" ? fieldPacks : undefined) },
          sources: [],
        },
      });
      return outcome.postings.map((p) => p.id).sort();
    };
    // Pack employers' postings are kept whatever the packs: scoring ranks them.
    expect(await run()).toEqual(["bare", "eng-feed", "other", "vet"]);
    expect(await run(JSON.stringify({ veterinary: "include", engineering: "exclude" }))).toEqual([
      "bare",
      "other",
      "vet",
      "vet-feed",
    ]);

    // With the user's areas known, only those packs' feed postings are kept.
    expect(await run(undefined, new Set(["veterinary"]))).toEqual([
      "bare",
      "other",
      "vet",
      "vet-feed",
    ]);

    // A scoped retry keeps the needs-attention companies' postings (a tracked pack employer can
    // still recover) and nothing else.
    const { store } = fakeStore();
    const retry = await runSourcing({
      repo: store,
      scope: "retry",
      companyIdFilter: new Set([makeCompanyId(vetUrl)]),
      needsAttention: [{ careersUrl: vetUrl, name: "Vet" }],
      feed: new FakePostingFeed({
        postings: [
          posting("vet", vetUrl),
          posting("other", "https://jobs.lever.co/x"),
          posting("vet-feed", undefined, "jobicy:veterinary"),
        ],
        warnings: [],
      }),
      discoverDeps: { ...discoverDeps({}, []), sources: [] },
    });
    expect(retry.postings.map((p) => p.id)).toEqual(["vet"]);
    expect(retry.recoveredFromFeed?.map((c) => c.careersUrl)).toEqual([vetUrl]);
  });

  it("hybrid remote mode merges the feed with a local crawl of tracked companies only", async () => {
    const feedPosting: JobPosting = {
      id: "feed:1",
      company: "FeedCo",
      title: "Remote Platform Engineer",
      url: "https://example.test/feed/1",
      source: "greenhouse",
      description: "from the shared feed",
      fetchedAt: new Date("2026-06-26T00:00:00Z"),
    };
    const feed = new FakePostingFeed({ postings: [feedPosting], warnings: [] });
    const greenhouse = JSON.stringify({
      jobs: [
        {
          title: "Backend Engineer",
          absolute_url: "https://boards.greenhouse.io/acme/jobs/1",
          content: "TypeScript and React.",
        },
      ],
    });
    const { store, saved } = fakeStore();

    const outcome = await runSourcing({
      repo: store,
      feed,
      discoverDeps: {
        fetcher: new RouteFetcher({
          "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true": greenhouse,
        }),
        renderer: new NullRenderer(),
        // Not consulted in remote mode (only personal sources + tracked companies crawl locally).
        sharedViewReader: new FakeSharedViewReader({}),
        shareUrl: "",
        settings: { getSetting: () => undefined },
        trackedCompanies: [{ careersUrl: "https://boards.greenhouse.io/acme", name: "Acme" }],
        delayMs: 0,
      },
    });

    // Feed posting + the one tracked-company crawl posting, merged and persisted.
    expect(outcome.postings.map((p) => p.id)).toContain("feed:1");
    expect(outcome.postings).toHaveLength(2);
    expect(saved.map((p) => p.id).sort()).toEqual(outcome.postings.map((p) => p.id).sort());
    // The companies snapshot is just the tracked company — the shared directory is the cloud's job.
    expect(outcome.companies.map((c) => c.careersUrl)).toEqual([
      "https://boards.greenhouse.io/acme",
    ]);
  });

  // The board lists the job, but its page 404s; the shared feed has its full text.
  it.each([
    ["nothing", undefined, "The full text, from the feed"],
    ["only the title and location", "Engineer — Berlin", "The full text, from the feed"],
    ["an empty description", "", "The full text, from the feed"],
    ["real text", "Stored text", "Stored text"],
  ])(
    "hybrid remote mode, local description unread: with %s stored, saves the best text",
    async (_label, storedText, expected) => {
      const url = "https://acme.breezy.hr/p/abc123-engineer";
      const feedPosting: JobPosting = {
        id: makePostingId({ source: "breezy", title: "Engineer", url }),
        company: "acme",
        title: "Engineer",
        url,
        source: "breezy",
        description: "The full text, from the feed",
        fetchedAt: new Date("2026-06-26T00:00:00Z"),
      };
      const { store, saved } = fakeStore();
      if (storedText !== undefined)
        store.getPostingDescriptions = () => new Map([[feedPosting.id, storedText]]);
      await runSourcing({
        repo: store,
        feed: new FakePostingFeed({ postings: [feedPosting], warnings: [] }),
        discoverDeps: {
          fetcher: new RouteFetcher({
            "https://acme.breezy.hr/json": JSON.stringify([
              { id: "abc123", name: "Engineer", url, location: { name: "Berlin" } },
            ]),
          }),
          renderer: new NullRenderer(),
          sharedViewReader: new FakeSharedViewReader({}),
          shareUrl: "",
          settings: { getSetting: () => undefined },
          trackedCompanies: [{ careersUrl: "https://acme.breezy.hr", name: "Acme" }],
          delayMs: 0,
        },
      });
      expect(saved.map((p) => p.description)).toEqual([expected]);
    },
  );

  it("persists postings in one batch call when the store supports savePostings", async () => {
    const greenhouse = JSON.stringify({
      jobs: [
        {
          title: "Senior TypeScript Engineer",
          absolute_url: "https://boards.greenhouse.io/acme/jobs/1",
          content: "TypeScript and React.",
        },
        {
          title: "Staff Backend Engineer",
          absolute_url: "https://boards.greenhouse.io/acme/jobs/2",
          content: "TypeScript and Node.",
        },
      ],
    });
    const { store, saved, batchCalls } = fakeStore({ batched: true });

    const outcome = await runSourcing({
      repo: store,
      discoverDeps: discoverDeps(
        { "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true": greenhouse },
        [{ name: "Acme", url: "https://boards.greenhouse.io/acme" }],
      ),
    });

    // Two postings written as a single batch round-trip, not two serial savePosting calls.
    expect(outcome.postings).toHaveLength(2);
    expect(batchCalls).toHaveLength(1);
    expect(batchCalls[0]?.map((p) => p.id).sort()).toEqual(saved.map((p) => p.id).sort());
  });

  it("emits a persisting progress event with the posting total before the write phase", async () => {
    const greenhouse = JSON.stringify({
      jobs: [
        {
          title: "Senior TypeScript Engineer",
          absolute_url: "https://boards.greenhouse.io/acme/jobs/1",
          content: "TypeScript and React.",
        },
      ],
    });
    const { store } = fakeStore();
    const events: ScanProgressEvent[] = [];

    const outcome = await runSourcing({
      repo: store,
      onProgress: (event) => events.push(event),
      discoverDeps: discoverDeps(
        { "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true": greenhouse },
        [{ name: "Acme", url: "https://boards.greenhouse.io/acme" }],
      ),
    });

    expect(events).toContainEqual({ kind: "persisting", total: outcome.postings.length });
  });

  it("hybrid remote mode still crawls personal lead sources locally, but not shared ones", async () => {
    const feed = new FakePostingFeed({ postings: [], warnings: [] });
    const greenhouse = JSON.stringify({
      jobs: [
        {
          title: "Platform Engineer",
          absolute_url: "https://boards.greenhouse.io/musey/jobs/1",
          content: "Node and AWS.",
        },
      ],
    });
    const called: string[] = [];
    const shared: LeadSource = {
      name: "shared-dir",
      fetch: async () => {
        called.push("shared-dir");
        return { leads: [], warnings: [] };
      },
    };
    const personal: LeadSource = {
      name: "personal-agg",
      personal: true,
      fetch: async () => {
        called.push("personal-agg");
        return {
          leads: [
            { company: "Musey", careersUrl: "https://boards.greenhouse.io/musey", categories: [] },
          ],
          warnings: [],
        };
      },
    };
    const { store } = fakeStore();

    const outcome = await runSourcing({
      repo: store,
      feed,
      discoverDeps: {
        fetcher: new RouteFetcher({
          "https://boards-api.greenhouse.io/v1/boards/musey/jobs?content=true": greenhouse,
        }),
        renderer: new NullRenderer(),
        sharedViewReader: new FakeSharedViewReader({}),
        shareUrl: "",
        settings: { getSetting: () => undefined },
        sources: [shared, personal],
        delayMs: 0,
      },
    });

    // The cloud worker covers the shared directory; the personal source is ours to crawl.
    expect(called).toEqual(["personal-agg"]);
    expect(outcome.postings.map((p) => p.url)).toEqual([
      "https://boards.greenhouse.io/musey/jobs/1",
    ]);
  });

  it("doesn't re-check anything on a retry-scope sourcing run", async () => {
    const stale: JobPosting = {
      id: "elsewhere",
      company: "acme",
      title: "Engineer",
      url: "https://jobs.example.org/gone",
      source: "job-board-feed",
      description: "",
      fetchedAt: new Date("2020-01-01T00:00:00Z"),
    };
    const { store, expired } = fakeStore({ notSeen: [stale] });

    const outcome = await runSourcing({
      repo: store,
      scope: "retry",
      discoverDeps: discoverDeps({}, []),
    });

    expect(expired).toEqual([]);
    expect(outcome.expired).toBe(0);
    expect(outcome.removedCompanies).toEqual([]);
  });
});

describe("runSourcing — expiry", () => {
  const ghFeed = (jobs: { id: number; title: string }[]) =>
    JSON.stringify({
      jobs: jobs.map((j) => ({
        id: j.id,
        title: j.title,
        absolute_url: `https://boards.greenhouse.io/acme/jobs/${j.id}`,
        location: { name: "Remote" },
        content: "desc",
        updated_at: "2026-06-01T00:00:00Z",
      })),
    });
  const ACME = { name: "Acme", url: "https://boards.greenhouse.io/acme" };
  const API = "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true";
  const stored = (id: string, overrides: Partial<JobPosting> = {}): JobPosting => ({
    id,
    company: "acme",
    title: "Old role",
    url: `https://boards.greenhouse.io/acme/jobs/${id}`,
    source: "greenhouse",
    description: "",
    fetchedAt: new Date(),
    companyId: makeCompanyId(ACME.url),
    ...overrides,
  });

  it("expires a posting its company's board no longer lists after a full read", async () => {
    const { store, expired } = fakeStore({ notSeen: [stored("closed")] });
    const outcome = await runSourcing({
      repo: store,
      discoverDeps: discoverDeps({ [API]: ghFeed([{ id: 1, title: "Engineer" }]) }, [ACME]),
    });
    expect(expired).toEqual(["closed"]);
    expect(outcome.expired).toBe(1);
  });

  it.each([
    { tracked: false, title: "leaves alone a company it skipped" },
    { tracked: true, title: "re-checks a recently crawled company the user tracks" },
  ])("on an incremental scan, $title", async ({ tracked }) => {
    const url = "https://clinic.example/careers";
    const companyId = makeCompanyId(url);
    const { store, expired } = fakeStore({
      notSeen: ["sitemap", "browser"].map((source) =>
        stored(source, { source, url: `${url}/${source}`, companyId }),
      ),
    });
    store.listFreshCompanyUrls = () => [url];
    const calls: string[] = [];
    await runSourcing({
      repo: store,
      scope: "incremental",
      discoverDeps: {
        ...discoverDeps({}, [{ name: "Clinic", url }]),
        ...(tracked ? { trackedCompanies: [{ careersUrl: url, name: "Clinic" }] } : {}),
        pacing: { sleep: async () => {} },
        // Every page is gone, so a re-check expires its posting.
        fetcher: {
          fetch: async (requested) => {
            calls.push(requested);
            return { statusCode: 404, finalUrl: requested, bodyText: "" };
          },
        },
      },
    });
    expect(calls.length > 0).toBe(tracked);
    expect(expired.sort()).toEqual(tracked ? ["browser", "sitemap"] : []);
  });

  it("leaves a company alone when its careers site says not to read it", async () => {
    const CLINIC = { name: "Clinic", url: "https://clinic.example/careers" };
    const ROBOTS = "https://clinic.example/robots.txt";
    const notSeen = ["sitemap", "browser"].map((source) =>
      stored(source, {
        source,
        url: `${CLINIC.url}/${source}`,
        companyId: makeCompanyId(CLINIC.url),
      }),
    );
    for (const [robots, careersStatus, expectedCalls] of [
      ["User-agent: *\nDisallow: /", 200, [ROBOTS]],
      ["", 429, [ROBOTS, CLINIC.url]],
    ] as const) {
      const { store, expired } = fakeStore({ notSeen });
      const calls: string[] = [];
      const outcome = await runSourcing({
        repo: store,
        discoverDeps: {
          ...discoverDeps({}, [CLINIC]),
          pacing: { sleep: async () => {} },
          // Every job page would answer 404, so any re-check would expire its posting.
          fetcher: {
            fetch: async (url) => {
              calls.push(url);
              if (url === ROBOTS) return { statusCode: 200, finalUrl: url, bodyText: robots };
              const statusCode = url === CLINIC.url ? careersStatus : 404;
              return { statusCode, finalUrl: url, bodyText: "" };
            },
          },
        },
      });
      // The re-checks share the crawl's answer: no second robots.txt, no job page.
      expect(calls).toEqual(expectedCalls);
      expect(expired).toEqual([]);
      expect(outcome.companies.map((c) => c.company)).toEqual(["Clinic"]);
      expect(outcome.warnings.map((w) => w.source)).toEqual(["Clinic"]);
    }
  });

  it("expires off a full read whichever ATS the posting came from, re-checkable or not", async () => {
    // Workday postings can't be re-checked by board, but a full read of the company still shows
    // what's no longer listed (here the company's board read stands in for it).
    const { store, expired } = fakeStore({ notSeen: [stored("wd", { source: "workday" })] });
    await runSourcing({
      repo: store,
      discoverDeps: discoverDeps({ [API]: ghFeed([{ id: 1, title: "Engineer" }]) }, [ACME]),
    });
    expect(expired).toEqual(["wd"]);
  });

  it("re-checks a Workday posting by URL when its company's read didn't finish", async () => {
    // Workday has no board re-check, so holding it would keep it open for as long as the board
    // read keeps failing. Its own URL is checked instead (here a 404: gone).
    const { store, expired } = fakeStore({ notSeen: [stored("wd", { source: "workday" })] });
    await runSourcing({ repo: store, discoverDeps: discoverDeps({}, [ACME]) });
    expect(expired).toEqual(["wd"]);
  });

  it("expires a closed Workday posting whose page still answers 200, and keeps an open one", async () => {
    // Workday serves the same page shell for a closed job; only its `postingAvailable` flag differs.
    const jobUrl = (id: string) => `https://acme.wd5.myworkdayjobs.com/Careers/job/Remote/${id}`;
    const shell = (available: boolean) =>
      `<script>window.workday = { appName: "cxs", postingAvailable: ${available} };</script>`;
    const { store, expired } = fakeStore({
      notSeen: ["closed", "open"].map((id) => stored(id, { source: "workday", url: jobUrl(id) })),
    });
    const routes = { [jobUrl("closed")]: shell(false), [jobUrl("open")]: shell(true) };
    const outcome = await runSourcing({ repo: store, discoverDeps: discoverDeps(routes, [ACME]) });
    expect(expired).toEqual(["closed"]);
    expect(outcome.expired).toBe(1);
  });

  it.each([
    { title: "warns when no Workday page says whether its job is posted", pages: 20, flagged: 0 },
    { title: "doesn't warn when one does", pages: 20, flagged: 1 },
    { title: "doesn't warn over a few pages", pages: 19, flagged: 0 },
  ])("$title", async ({ pages, flagged }) => {
    const jobUrl = (i: number) => `https://acme.wd5.myworkdayjobs.com/Careers/job/Remote/R-${i}`;
    const indexes = Array.from({ length: pages }, (_, i) => i);
    const { store, expired } = fakeStore({
      notSeen: indexes.map((i) => stored(`R-${i}`, { source: "workday", url: jobUrl(i) })),
    });
    const flag = (i: number) => (i < flagged ? "postingAvailable: true" : "");
    const routes = Object.fromEntries(
      indexes.map((i) => [jobUrl(i), `<script>window.workday = { ${flag(i)} };</script>`]),
    );
    const outcome = await runSourcing({ repo: store, discoverDeps: discoverDeps(routes, [ACME]) });
    expect(expired).toEqual([]);
    const warnings = outcome.warnings.filter((w) => w.source === "workday");
    expect(warnings).toHaveLength(pages >= 20 && flagged === 0 ? 1 : 0);
  });

  it("keeps a company's postings when its board can't be read this scan", async () => {
    const { store, expired } = fakeStore({ notSeen: [stored("maybe")] });
    await runSourcing({ repo: store, discoverDeps: discoverDeps({}, [ACME]) });
    expect(expired).toEqual([]);
  });

  it("keeps everything when the directory can't be read, and reports the source", async () => {
    const { store, expired } = fakeStore({ notSeen: [stored("a"), stored("b")] });
    const deps = {
      ...discoverDeps({}, [ACME]),
      sharedViewReader: {
        read: async () => {
          throw new Error("Airtable directory capture failed: timeout");
        },
      },
    };
    const directoryOpts: unknown[] = [];
    store.recordDirectory = (_id, _companies, opts) => {
      directoryOpts.push(opts);
      return { newCompanies: [], removedCompanies: [] };
    };
    const outcome = await runSourcing({ repo: store, discoverDeps: deps });
    expect(expired).toEqual([]);
    expect(outcome.failedLeadSources).toEqual(["airtable"]);
    // Nor does it report every company as removed.
    expect(directoryOpts).toEqual([{ computeRemoved: false }]);
  });

  it("re-checks a missing rendered-page posting instead of expiring it off the page", async () => {
    const OWN = { name: "Own", url: "https://own.example.com/careers" };
    const gone = stored("gone", {
      company: "own",
      url: "https://own.example.com/jobs/9",
      source: "browser",
      companyId: makeCompanyId(OWN.url),
    });
    const kept = stored("kept", {
      company: "own",
      url: "https://own.example.com/jobs/8",
      source: "browser",
      companyId: makeCompanyId(OWN.url),
    });
    const { store, expired } = fakeStore({ notSeen: [gone, kept] });
    // The page itself renders nothing; job 8's own page still answers, job 9's is a 404.
    const routes = { "https://own.example.com/jobs/8": "<html><body>Apply now</body></html>" };
    await runSourcing({ repo: store, discoverDeps: discoverDeps(routes, [OWN]) });
    expect(expired).toEqual(["gone"]);
  });

  it("re-checks a posting of a company no longer in the directory, expiring it only when confirmed", async () => {
    const other = "https://boards.greenhouse.io/other";
    const otherApi = "https://boards-api.greenhouse.io/v1/boards/other/jobs?content=true";
    const openUrl = "https://boards.greenhouse.io/other/jobs/2";
    const open = stored(makePostingId({ source: "greenhouse", title: "Engineer", url: openUrl }), {
      company: "other",
      title: "Engineer",
      url: openUrl,
      companyId: makeCompanyId(other),
    });
    const closed = stored("closed", { company: "other", companyId: makeCompanyId(other) });
    const { store, expired } = fakeStore({ notSeen: [open, closed] });
    // Other is no longer in the directory; the re-check reads its board, which still lists "open".
    const routes = {
      [API]: ghFeed([]),
      [otherApi]: JSON.stringify({
        jobs: [{ id: 2, title: "Engineer", absolute_url: openUrl, content: "desc" }],
      }),
    };
    await runSourcing({ repo: store, discoverDeps: discoverDeps(routes, [ACME]) });
    expect(expired).toEqual(["closed"]);
  });

  it("re-checks a pack board's postings one at a time, across employers", async () => {
    const board = (id: string, company: string) =>
      stored(id, {
        company,
        url: `https://board.example/job/${id}/registered-nurse/`,
        source: "pack-board:healthcare:example-board",
        companyId: undefined,
      });
    const { store, expired } = fakeStore({
      notSeen: [board("1", "Mercy Hospital"), board("2", "Baptist Health")],
    });
    // Job 1's page still answers; job 2's is a 404: gone.
    const deps = discoverDeps(
      { "https://board.example/job/1/registered-nurse/": "<html>Apply</html>" },
      [],
    );
    const inFlight: string[] = [];
    let overlapped = false;
    const fetcher: Fetcher = {
      fetch: async (url) => {
        if (url.startsWith("https://board.example/")) {
          if (inFlight.length > 0) overlapped = true;
          inFlight.push(url);
          await new Promise((resolve) => setTimeout(resolve, 5));
          inFlight.pop();
        }
        return deps.fetcher.fetch(url);
      },
    };

    await runSourcing({ repo: store, discoverDeps: { ...deps, fetcher } });

    expect(expired).toEqual(["2"]);
    expect(overlapped).toBe(false);
  });

  it("stops re-checking a pack board for this scan when it answers 429", async () => {
    const board = (id: string) =>
      stored(id, {
        url: `https://board.example/job/${id}/`,
        source: "pack-board:healthcare:example-board",
        companyId: undefined,
      });
    const { store, expired } = fakeStore({ notSeen: [board("1"), board("2")] });
    const deps = discoverDeps({}, []);
    const requested: string[] = [];
    const fetcher: Fetcher = {
      fetch: async (url) => {
        if (!url.startsWith("https://board.example/")) return deps.fetcher.fetch(url);
        requested.push(url);
        return { statusCode: 429, finalUrl: url, bodyText: "" };
      },
    };

    await runSourcing({ repo: store, discoverDeps: { ...deps, fetcher } });

    expect(requested).toEqual(["https://board.example/job/1/"]);
    expect(expired).toEqual([]);
  });

  it("leaves an incremental scan's recently crawled companies alone", async () => {
    const { store, expired } = fakeStore({ notSeen: [stored("recent")] });
    store.listFreshCompanyUrls = () => [ACME.url];
    await runSourcing({
      repo: store,
      scope: "incremental",
      freshnessHours: 24,
      discoverDeps: discoverDeps({}, [ACME]),
    });
    expect(expired).toEqual([]);
  });
});

// Compile-time guarantee: the production SQLite Repository satisfies the ScanStore seam, so the same
// runSourcing drives both it and the future Postgres store. (Type-only — never constructed here.)
type _RepositoryIsAScanStore = Repository extends ScanStore ? true : never;
const _assertRepositorySatisfiesScanStore: _RepositoryIsAScanStore = true;
void _assertRepositorySatisfiesScanStore;

describe("runSourcing — source health", () => {
  const boardPosting = (id: string): JobPosting => ({
    id,
    company: "Board Co",
    title: "Engineer",
    url: `https://jobs.example.org/${id}`,
    source: "job-board-feed",
    description: "",
    fetchedAt: new Date("2026-06-26T00:00:00Z"),
  });
  const feed = (count: number) =>
    new FakePostingFeed({
      postings: Array.from({ length: count }, (_, i) => boardPosting(`b${i}`)),
      warnings: [],
    });

  it("records postings per source and warns when a source finds far fewer than last time", async () => {
    const { store, finished } = fakeStore({
      lastCounts: { "job-board-feed": 30, greenhouse: 50 },
    });
    const outcome = await runSourcing({
      repo: store,
      discoverDeps: discoverDeps({}, []),
      boardFeeds: [feed(12)],
    });

    expect(finished[0]?.sourceCounts).toEqual({ "job-board-feed": 12 });
    expect(outcome.yieldDrops).toEqual(["greenhouse", "job-board-feed"]);
    expect(outcome.warnings).toEqual(
      expect.arrayContaining([
        {
          source: "greenhouse",
          message: "found no postings this scan, down from 50 in recent scans",
        },
        {
          source: "job-board-feed",
          message: "found 12 postings this scan, down from 30 in recent scans",
        },
      ]),
    );
  });

  it("neither compares nor records counts when the directory couldn't be read", async () => {
    const { store, finished } = fakeStore({ lastCounts: { greenhouse: 50 } });
    const broken: LeadSource = {
      name: "directory",
      fetch: async () => ({
        leads: [],
        warnings: [{ source: "directory", message: "down" }],
        failed: true,
      }),
    };
    const outcome = await runSourcing({
      repo: store,
      discoverDeps: { ...discoverDeps({}, []), sources: [broken] },
    });
    expect(outcome.failedLeadSources.length).toBeGreaterThan(0);
    expect(outcome.yieldDrops).toEqual([]);
    expect(finished[0]?.sourceCounts).toBeUndefined();
  });

  it("doesn't compare incremental or retry scans", async () => {
    const { store } = fakeStore({ lastCounts: { "job-board-feed": 30 } });
    const outcome = await runSourcing({
      repo: store,
      discoverDeps: discoverDeps({}, []),
      boardFeeds: [feed(2)],
      scope: "incremental",
    });
    expect(outcome.yieldDrops).toEqual([]);
  });

  it("says nothing when sources hold steady", async () => {
    const { store } = fakeStore({ lastCounts: { "job-board-feed": 12 } });
    const outcome = await runSourcing({
      repo: store,
      discoverDeps: discoverDeps({}, []),
      boardFeeds: [feed(11)],
    });
    expect(outcome.yieldDrops).toEqual([]);
  });

  it("records why a scan stopped, and still throws", async () => {
    const { store, failed } = fakeStore();
    store.listLivePostingsNotSeen = () => {
      throw new Error("database is locked");
    };
    await expect(runSourcing({ repo: store, discoverDeps: discoverDeps({}, []) })).rejects.toThrow(
      "database is locked",
    );
    expect(failed).toEqual(["database is locked"]);
  });
});
