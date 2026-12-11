import { makeCompanyId } from "@app/discovery/company-id";
import type { PageRenderer } from "@app/discovery/connectors/browser";
import { FakePostingFeed } from "@app/discovery/feed/posting-feed";
import type { ScanStore } from "@app/discovery/scan-store";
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
 * `onListLivePostingsNotSeen` / `onExpireStalePostings` are spies a test can pass in to observe
 * whether the retry-scope path skips the liveness recheck and expiry calls.
 */
function fakeStore(
  opts: {
    batched?: boolean;
    onListLivePostingsNotSeen?: () => void;
    onExpireStalePostings?: () => void;
    /** Postings the liveness re-check is handed as not seen this scan. */
    notSeen?: JobPosting[];
  } = {},
): {
  store: ScanStore;
  saved: JobPosting[];
  batchCalls: JobPosting[][];
  finished: { postingsSeen: number; companiesSeen: number }[];
} {
  const saved: JobPosting[] = [];
  const batchCalls: JobPosting[][] = [];
  const finished: { postingsSeen: number; companiesSeen: number }[] = [];
  const store: ScanStore = {
    startScan: () => 1,
    recordDirectory: (_id: number, _companies: CompanyRef[]) => ({
      newCompanies: [],
      removedCompanies: [],
    }),
    savePosting: (posting) => {
      saved.push(posting);
    },
    listLivePostingsNotSeen: () => {
      opts.onListLivePostingsNotSeen?.();
      return opts.notSeen ?? [];
    },
    listFreshCompanyUrls: () => [],
    markPostingExpired: () => false,
    expireStalePostings: () => {
      opts.onExpireStalePostings?.();
      return 0;
    },
    finishScan: (_id, summary) => {
      finished.push({ postingsSeen: summary.postingsSeen, companiesSeen: summary.companiesSeen });
    },
  };
  if (opts.batched) {
    store.savePostings = (postings) => {
      batchCalls.push([...postings]);
      saved.push(...postings);
    };
  }
  return { store, saved, batchCalls, finished };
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

  it("keeps board-feed postings alive when a feed fails to load, not when all load", async () => {
    const seen: [string, number][] = [];
    const run = async (boardFeeds: FakePostingFeed[]) => {
      const { store } = fakeStore();
      store.markSourceSeen = (source, scanId) => {
        seen.push([source, scanId]);
        return 0;
      };
      await runSourcing({ repo: store, discoverDeps: deps(), boardFeeds });
    };
    await run([new FakePostingFeed({ postings: [boardPosting("b1")], warnings: [] })]);
    expect(seen).toEqual([]);
    await run([
      new FakePostingFeed({ postings: [boardPosting("b1")], warnings: [] }),
      new FakePostingFeed({
        postings: [],
        warnings: [{ source: "job-board-feed", message: "Board: HTTP 503" }],
      }),
    ]);
    expect(seen).toEqual([["job-board-feed", 1]]);
  });

  it("keeps a failed pack feed's own postings alive, by its source", async () => {
    const seen: string[] = [];
    const { store } = fakeStore();
    store.markSourceSeen = (source) => {
      seen.push(source);
      return 0;
    };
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
        failing("usajobs:legal"),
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
        new FakePostingFeed({ postings: [boardPosting("b1")], warnings: [] }),
      ],
    });
    expect(seen.sort()).toEqual([
      "jobicy:data",
      "jobicy:engineering",
      "jobicy:veterinary",
      "usajobs:legal",
    ]);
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
    expect(finished).toEqual([{ postingsSeen: 1, companiesSeen: 1 }]);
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

  it("re-checks unseen postings over HTTP, but never a pack board's", async () => {
    const unseen = (id: string, source: string): JobPosting => ({
      id,
      company: "Mercy Hospital",
      title: "Registered Nurse",
      url: `https://jobs.example.org/${id}`,
      source,
      description: "",
      fetchedAt: new Date("2026-06-26T00:00:00Z"),
    });
    const { store } = fakeStore({
      notSeen: [
        unseen("site-1", "sitemap"),
        unseen("board-1", "pack-board:healthcare:example-board"),
      ],
    });
    const requested: string[] = [];
    const deps = discoverDeps({}, []);
    const fetcher: Fetcher = {
      fetch: (url) => {
        requested.push(url);
        return deps.fetcher.fetch(url);
      },
    };

    await runSourcing({ repo: store, discoverDeps: { ...deps, fetcher } });

    expect(requested).toContain("https://jobs.example.org/site-1");
    expect(requested).not.toContain("https://jobs.example.org/board-1");
  });

  it("skips liveness re-check and expiry on a retry-scope sourcing run", async () => {
    const calls: string[] = [];
    const { store } = fakeStore({
      onListLivePostingsNotSeen: () => calls.push("recheck"),
      onExpireStalePostings: () => calls.push("expire"),
    });

    const outcome = await runSourcing({
      repo: store,
      scope: "retry",
      discoverDeps: discoverDeps({}, []),
    });

    expect(calls).not.toContain("recheck");
    expect(calls).not.toContain("expire");
    expect(outcome.expired).toBe(0);
    expect(outcome.removedCompanies).toEqual([]);
  });
});

// Compile-time guarantee: the production SQLite Repository satisfies the ScanStore seam, so the same
// runSourcing drives both it and the future Postgres store. (Type-only — never constructed here.)
type _RepositoryIsAScanStore = Repository extends ScanStore ? true : never;
const _assertRepositorySatisfiesScanStore: _RepositoryIsAScanStore = true;
void _assertRepositorySatisfiesScanStore;
